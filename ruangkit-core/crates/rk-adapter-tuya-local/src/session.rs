//! Persistent, single-socket Local Tuya session actor.
//!
//! One task owns the transport and continuous frame reader per enrolled Local
//! device. Requests are serialized through a bounded channel; unsolicited
//! status frames are decoded and emitted without being swallowed while another
//! request is pending. The actor never uses a second socket and performs fresh
//! handshakes for every reconnect.

use crate::error::{TuyaLocalError, TuyaLocalErrorCode};
use crate::session_transport::connect_and_handshake;
use crate::tuya::TuyaProtocolVersion;
use crate::tuya_local::validate_target;
use rand::{rngs::OsRng, RngCore};
use serde_json::Value;
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant as StdInstant};
use tokio::sync::{broadcast, mpsc, oneshot, watch, Mutex};
use tokio::task::JoinHandle;
use tokio::time::Instant;

#[path = "session_actor.rs"]
mod session_actor;
use zeroize::Zeroize;

const CMD_STATUS: u32 = 0x08;
const CMD_HEARTBEAT: u32 = 0x09;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionState {
    Disabled,
    Disconnected,
    Connecting,
    Negotiating,
    Ready,
    Reconnecting,
    AuthError,
    ConfigError,
    Stopped,
}

impl SessionState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Disabled => "disabled",
            Self::Disconnected => "disconnected",
            Self::Connecting => "connecting",
            Self::Negotiating => "negotiating",
            Self::Ready => "ready",
            Self::Reconnecting => "reconnecting",
            Self::AuthError => "auth_error",
            Self::ConfigError => "config_error",
            Self::Stopped => "stopped",
        }
    }
}

#[derive(Clone, Debug)]
pub struct SessionStatus {
    pub state: SessionState,
    pub generation: u64,
    pub reconnect_attempt: u32,
    pub last_error_code: Option<String>,
    pub last_inbound_at: Option<String>,
    pub updated_at: String,
}

impl SessionStatus {
    pub fn initial() -> Self {
        Self {
            state: SessionState::Disconnected,
            generation: 0,
            reconnect_attempt: 0,
            last_error_code: None,
            last_inbound_at: None,
            updated_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        }
    }
}

#[derive(Clone, Debug)]
pub enum SessionEventKind {
    Dps(Value),
    State(SessionStatus),
    /// Actual actor send boundary emitted immediately after a write reached
    /// the socket, before subsequent response/status frames are decoded.
    SendBoundary {
        request_sequence: u32,
    },
    /// Validated heartbeat acknowledgement proving live session activity
    /// without contributing property/command observation evidence.
    Liveness,
}

/// Where a session event originated. Only `UnsolicitedStatus` frames are
/// device-initiated state changes; query responses and status transitions are
/// never treated as unsolicited study results or fresh acceptance evidence.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionEventSource {
    Session,
    UnsolicitedStatus,
    QueryResponse,
}

#[derive(Clone, Debug)]
pub struct SessionEvent {
    pub generation: u64,
    /// Monotonic per-session event ordinal used as a causal boundary by
    /// callers (for example IR study starts) without relying on wall clocks.
    pub sequence: u64,
    pub timestamp: String,
    pub source: SessionEventSource,
    pub kind: SessionEventKind,
}

#[derive(Clone, Debug)]
pub struct SessionConfig {
    pub device_id: String,
    pub ip: String,
    pub local_key: [u8; 16],
    pub version: TuyaProtocolVersion,
    pub port: u16,
    pub connect_timeout: Duration,
    pub request_timeout: Duration,
    pub heartbeat_interval: Duration,
    pub reconcile_interval: Duration,
    pub backoff_base: Duration,
    pub backoff_max: Duration,
    pub stable_after: Duration,
    pub max_queue: usize,
    pub allow_loopback_test: bool,
}

impl SessionConfig {
    pub fn new(
        device_id: impl Into<String>,
        ip: impl Into<String>,
        local_key: [u8; 16],
        version: TuyaProtocolVersion,
    ) -> Self {
        Self {
            device_id: device_id.into(),
            ip: ip.into(),
            local_key,
            version,
            port: 6668,
            connect_timeout: Duration::from_secs(3),
            request_timeout: Duration::from_secs(5),
            heartbeat_interval: Duration::from_secs(25),
            reconcile_interval: Duration::from_secs(60),
            backoff_base: Duration::from_millis(250),
            backoff_max: Duration::from_secs(30),
            stable_after: Duration::from_secs(5),
            max_queue: 64,
            allow_loopback_test: false,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct SetDpOptions {
    pub expected_generation: Option<u64>,
    pub deadline: Option<Instant>,
    pub cancel: Option<tokio_util::sync::CancellationToken>,
}

#[derive(Clone, Debug, Default)]
pub struct SendReceipt {
    pub generation: u64,
    pub boundary_sequence: u64,
    pub sent_at: String,
}

enum SessionRequest {
    Query {
        reply: oneshot::Sender<Result<Value, TuyaLocalError>>,
    },
    SetDp {
        dp: u32,
        value: Value,
        options: SetDpOptions,
        reply: oneshot::Sender<Result<SendReceipt, TuyaLocalError>>,
    },
}

static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_SESSION_GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Clone)]
pub struct LocalSession {
    instance_id: u64,
    tx: mpsc::Sender<SessionRequest>,
    status: watch::Receiver<SessionStatus>,
    events: broadcast::Sender<SessionEvent>,
    shutdown: tokio_util::sync::CancellationToken,
    join: Arc<Mutex<Option<JoinHandle<()>>>>,
    request_timeout: Duration,
    event_seq: Arc<AtomicU64>,
    ir_active: Arc<AtomicBool>,
}

impl LocalSession {
    pub fn spawn(config: SessionConfig) -> Result<Self, TuyaLocalError> {
        if config.device_id.is_empty()
            || config.device_id.len() > 128
            || config.device_id.chars().any(char::is_control)
        {
            return Err(TuyaLocalError::new(
                TuyaLocalErrorCode::InvalidRequest,
                "session_config",
                "invalid Tuya device identity",
            ));
        }
        let target: IpAddr = config.ip.parse().map_err(|_| {
            TuyaLocalError::new(
                TuyaLocalErrorCode::InvalidRequest,
                "session_config",
                "invalid Tuya Local IP address",
            )
        })?;
        if config.allow_loopback_test && target.is_loopback() {
            // test seam only
        } else if validate_target(&config.ip).is_err() {
            return Err(TuyaLocalError::new(
                TuyaLocalErrorCode::InvalidRequest,
                "session_config",
                "Tuya Local IP must be a private IPv4/ULA address",
            ));
        }
        if config.type_port_invalid() {
            return Err(TuyaLocalError::new(
                TuyaLocalErrorCode::InvalidRequest,
                "session_config",
                "invalid Tuya Local port",
            ));
        }
        let request_timeout = config.request_timeout;
        let (tx, rx) = mpsc::channel(config.max_queue.clamp(1, 1024));
        let (status_tx, status_rx) = watch::channel(SessionStatus::initial());
        let (events_tx, _) = broadcast::channel(128);
        let shutdown = tokio_util::sync::CancellationToken::new();
        let event_seq = Arc::new(AtomicU64::new(0));
        let ir_active = Arc::new(AtomicBool::new(false));
        let task = SessionTask {
            config,
            rx,
            status_tx,
            events: events_tx.clone(),
            shutdown: shutdown.clone(),
            event_seq: Arc::clone(&event_seq),
            ir_active: Arc::clone(&ir_active),
            last_inbound: Arc::new(std::sync::Mutex::new(None)),
        };
        let handle = tokio::spawn(task.run());
        Ok(Self {
            instance_id: NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed),
            tx,
            status: status_rx,
            events: events_tx,
            shutdown,
            join: Arc::new(Mutex::new(Some(handle))),
            request_timeout,
            event_seq,
            ir_active,
        })
    }

    pub fn instance_id(&self) -> u64 {
        self.instance_id
    }

    pub fn status(&self) -> SessionStatus {
        self.status.borrow().clone()
    }

    pub fn subscribe(&self) -> broadcast::Receiver<SessionEvent> {
        self.events.subscribe()
    }

    /// Current monotonic event cursor. Events with `sequence > cursor` were
    /// produced after the boundary was taken.
    pub fn event_cursor(&self) -> u64 {
        self.event_seq.load(Ordering::Acquire)
    }

    /// Suppress periodic reconcile queries while an IR study session owns the
    /// link; heartbeats and user requests remain active.
    pub fn set_ir_active(&self, active: bool) {
        self.ir_active.store(active, Ordering::Release);
    }

    pub fn is_ir_active(&self) -> bool {
        self.ir_active.load(Ordering::Acquire)
    }

    pub async fn query_dps(&self) -> Result<Value, TuyaLocalError> {
        let (reply, response) = oneshot::channel();
        self.tx
            .try_send(SessionRequest::Query { reply })
            .map_err(|error| match error {
                mpsc::error::TrySendError::Full(_) => TuyaLocalError::new(
                    TuyaLocalErrorCode::Backpressure,
                    "session_queue",
                    "Tuya Local request queue is full",
                ),
                mpsc::error::TrySendError::Closed(_) => TuyaLocalError::new(
                    TuyaLocalErrorCode::LanUnreachable,
                    "session_queue",
                    "Tuya Local session is stopped",
                ),
            })?;
        tokio::time::timeout(self.request_timeout, response)
            .await
            .map_err(|_| {
                TuyaLocalError::new(
                    TuyaLocalErrorCode::LanTimeout,
                    "request_deadline",
                    "Tuya Local request deadline (including queue time) elapsed",
                )
            })?
            .map_err(|_| {
                TuyaLocalError::new(
                    TuyaLocalErrorCode::LanUnreachable,
                    "session_response",
                    "Tuya Local session ended before replying",
                )
            })?
    }

    pub async fn set_dp(&self, dp: u32, value: Value) -> Result<(), TuyaLocalError> {
        // Safe default for legacy callers: fence to the current generation and
        // bound the whole request by the session request timeout.
        let options = SetDpOptions {
            expected_generation: Some(self.status().generation),
            deadline: Some(Instant::now() + self.request_timeout),
            cancel: None,
        };
        self.set_dp_fenced(dp, value, options).await.map(|_| ())
    }

    pub async fn set_dp_fenced(
        &self,
        dp: u32,
        value: Value,
        options: SetDpOptions,
    ) -> Result<SendReceipt, TuyaLocalError> {
        if dp == 0 {
            return Err(TuyaLocalError::new(
                TuyaLocalErrorCode::InvalidRequest,
                "session_request",
                "invalid Tuya DP index",
            ));
        }
        let wait = match options.deadline {
            Some(deadline) => {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return Err(TuyaLocalError::new(
                        TuyaLocalErrorCode::LanTimeout,
                        "deadline_before_send",
                        "Tuya write deadline elapsed before queueing",
                    ));
                }
                remaining.saturating_add(Duration::from_millis(100))
            }
            None => self.request_timeout,
        };
        let (reply, response) = oneshot::channel();
        self.tx
            .try_send(SessionRequest::SetDp {
                dp,
                value,
                options,
                reply,
            })
            .map_err(|error| match error {
                mpsc::error::TrySendError::Full(_) => TuyaLocalError::new(
                    TuyaLocalErrorCode::Backpressure,
                    "session_queue",
                    "Tuya Local request queue is full",
                ),
                mpsc::error::TrySendError::Closed(_) => TuyaLocalError::new(
                    TuyaLocalErrorCode::LanUnreachable,
                    "session_queue",
                    "Tuya Local session is stopped",
                ),
            })?;
        tokio::time::timeout(wait, response)
            .await
            .map_err(|_| {
                TuyaLocalError::new(
                    TuyaLocalErrorCode::LanTimeout,
                    "request_deadline",
                    "Tuya Local request deadline (including queue time) elapsed",
                )
                .with_write_uncertain()
            })?
            .map_err(|_| {
                TuyaLocalError::new(
                    TuyaLocalErrorCode::SessionBusy,
                    "session_response",
                    "Tuya Local session ended before replying",
                )
                .with_write_uncertain()
            })?
    }

    pub async fn shutdown(&self) {
        self.shutdown.cancel();
        let handle = self.join.lock().await.take();
        if let Some(handle) = handle {
            let _ = handle.await;
        }
    }
}

impl SessionConfig {
    fn type_port_invalid(&self) -> bool {
        self.port == 0
            || self.max_queue == 0
            || self.connect_timeout.is_zero()
            || self.request_timeout.is_zero()
            || self.heartbeat_interval.is_zero()
            || self.reconcile_interval.is_zero()
    }
}

enum PendingKind {
    Query {
        expected_command: u32,
        readiness: bool,
    },
    SetDp {
        expected_command: u32,
    },
}

struct Pending {
    kind: PendingKind,
    sequence: u32,
    deadline: Instant,
    write_sent: bool,
    reply: Option<oneshot::Sender<Result<Value, TuyaLocalError>>>,
    set_reply: Option<oneshot::Sender<Result<SendReceipt, TuyaLocalError>>>,
    receipt: Option<SendReceipt>,
    cancel: Option<tokio_util::sync::CancellationToken>,
}

impl Pending {
    fn fail(self, error: TuyaLocalError) {
        if let Some(reply) = self.reply {
            let _ = reply.send(Err(error.clone()));
        }
        if let Some(reply) = self.set_reply {
            let _ = reply.send(Err(error));
        }
    }
}

struct SessionTask {
    config: SessionConfig,
    rx: mpsc::Receiver<SessionRequest>,
    status_tx: watch::Sender<SessionStatus>,
    events: broadcast::Sender<SessionEvent>,
    shutdown: tokio_util::sync::CancellationToken,
    event_seq: Arc<AtomicU64>,
    ir_active: Arc<AtomicBool>,
    last_inbound: Arc<std::sync::Mutex<Option<String>>>,
}

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn allocate_event_sequence(counter: &AtomicU64) -> u64 {
    counter
        .fetch_add(1, Ordering::AcqRel)
        .wrapping_add(1)
        .max(1)
}

#[allow(clippy::too_many_arguments)]
fn publish_status(
    status_tx: &watch::Sender<SessionStatus>,
    events: &broadcast::Sender<SessionEvent>,
    event_seq: &AtomicU64,
    last_inbound: &std::sync::Mutex<Option<String>>,
    state: SessionState,
    generation: u64,
    attempt: u32,
    error_code: Option<&str>,
) {
    let status = SessionStatus {
        state,
        generation,
        reconnect_attempt: attempt,
        last_error_code: error_code.map(str::to_owned),
        last_inbound_at: last_inbound.lock().ok().and_then(|value| value.clone()),
        updated_at: now_iso(),
    };
    let _ = status_tx.send(status.clone());
    let _ = events.send(SessionEvent {
        generation,
        sequence: allocate_event_sequence(event_seq),
        timestamp: now_iso(),
        source: SessionEventSource::Session,
        kind: SessionEventKind::State(status),
    });
}

impl SessionTask {
    fn publish_status(
        &self,
        state: SessionState,
        generation: u64,
        attempt: u32,
        error_code: Option<&str>,
    ) {
        publish_status(
            &self.status_tx,
            &self.events,
            &self.event_seq,
            &self.last_inbound,
            state,
            generation,
            attempt,
            error_code,
        );
    }

    async fn run(mut self) {
        let mut generation = 0u64;
        let mut attempt = 0u32;
        let mut local_key = self.config.local_key;
        loop {
            if self.shutdown.is_cancelled() {
                break;
            }
            generation = NEXT_SESSION_GENERATION
                .fetch_add(1, Ordering::AcqRel)
                .wrapping_add(1)
                .max(1);
            self.publish_status(SessionState::Connecting, generation, attempt, None);
            let connected = match connect_and_handshake(&self.config).await {
                Ok(connected) => connected,
                Err(error) => {
                    let auth_like = matches!(
                        error.code,
                        TuyaLocalErrorCode::AuthFailed
                            | TuyaLocalErrorCode::UnsupportedVersion
                            | TuyaLocalErrorCode::LocalKeyMissing
                    );
                    if auth_like {
                        self.publish_status(
                            SessionState::AuthError,
                            generation,
                            attempt,
                            Some(error.code.as_str()),
                        );
                    } else {
                        self.publish_status(
                            SessionState::Reconnecting,
                            generation,
                            attempt,
                            Some(error.code.as_str()),
                        );
                    }
                    attempt = attempt.saturating_add(1);
                    if !wait_backoff(&self.config, attempt, &self.shutdown).await {
                        break;
                    }
                    continue;
                }
            };
            let ready_at = StdInstant::now();
            let mut ready_published = false;
            let stable = session_actor::run_connected(
                &self.config,
                &mut self.rx,
                &self.events,
                &self.status_tx,
                &self.event_seq,
                &self.last_inbound,
                &self.ir_active,
                &self.shutdown,
                generation,
                connected,
                &mut ready_published,
            )
            .await;
            if self.shutdown.is_cancelled() {
                break;
            }
            let was_stable = ready_published && ready_at.elapsed() >= self.config.stable_after;
            if was_stable {
                attempt = 1;
            } else {
                attempt = attempt.saturating_add(1);
            }
            let error_code = stable
                .last_error_code
                .as_deref()
                .unwrap_or("TUYA_LAN_UNREACHABLE");
            self.publish_status(
                SessionState::Reconnecting,
                generation,
                attempt,
                Some(error_code),
            );
            if !wait_backoff(&self.config, attempt, &self.shutdown).await {
                break;
            }
        }
        local_key.zeroize();
        self.publish_status(SessionState::Stopped, generation, attempt, None);
    }
}

async fn wait_backoff(
    config: &SessionConfig,
    attempt: u32,
    shutdown: &tokio_util::sync::CancellationToken,
) -> bool {
    let shift = attempt.saturating_sub(1).min(10);
    let base_ms = config.backoff_base.as_millis() as u64;
    let max_ms = config.backoff_max.as_millis().max(1) as u64;
    let mut jitter_bytes = [0u8; 1];
    let _ = OsRng.try_fill_bytes(&mut jitter_bytes);
    let jitter = (jitter_bytes[0] as u64) % (base_ms.max(1) + 1);
    let delay_ms = base_ms
        .saturating_mul(1u64 << shift)
        .saturating_add(jitter)
        .min(max_ms);
    tokio::select! {
        _ = shutdown.cancelled() => false,
        _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => true,
    }
}

#[cfg(test)]
#[path = "../test/session.rs"]
mod tests;

#[cfg(test)]
#[path = "../test/session_fencing.rs"]
mod fencing_tests;

#[cfg(test)]
#[path = "../test/session_versions.rs"]
mod versions_tests;
