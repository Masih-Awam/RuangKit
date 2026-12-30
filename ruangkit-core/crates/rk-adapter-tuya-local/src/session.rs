//! Persistent, single-socket Local Tuya session actor.
//!
//! One task owns the transport and continuous frame reader per enrolled Local
//! device. Requests are serialized through a bounded channel; unsolicited
//! status frames are decoded and emitted without being swallowed while another
//! request is pending. The actor never uses a second socket and performs fresh
//! handshakes for every reconnect.

use crate::error::{TuyaLocalError, TuyaLocalErrorCode};
use crate::session_transport::{
    connect_and_handshake, control_command, extract_dps_from_frame, query_command, read_raw_frame,
    send_raw, Connected, Disconnect,
};
use crate::tuya::{
    decode_frame, encode_application_payload, encode_frame, TuyaFrameDecoder, TuyaProtocolVersion,
};
use crate::tuya_local::validate_target;
use bytes::BytesMut;
use rand::{rngs::OsRng, RngCore};
use serde_json::{json, Value};
use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant as StdInstant};
use tokio::sync::{broadcast, mpsc, oneshot, watch, Mutex};
use tokio::task::JoinHandle;
use tokio::time::{sleep_until, Instant};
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
    pub updated_at: String,
}

impl SessionStatus {
    pub fn initial() -> Self {
        Self {
            state: SessionState::Disconnected,
            generation: 0,
            reconnect_attempt: 0,
            last_error_code: None,
            updated_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        }
    }
}

#[derive(Clone, Debug)]
pub enum SessionEventKind {
    Dps(Value),
    State(SessionStatus),
}

#[derive(Clone, Debug)]
pub struct SessionEvent {
    pub generation: u64,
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

enum SessionRequest {
    Query {
        reply: oneshot::Sender<Result<Value, TuyaLocalError>>,
    },
    SetDp {
        dp: u32,
        value: Value,
        reply: oneshot::Sender<Result<(), TuyaLocalError>>,
    },
}

static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Clone)]
pub struct LocalSession {
    instance_id: u64,
    tx: mpsc::Sender<SessionRequest>,
    status: watch::Receiver<SessionStatus>,
    events: broadcast::Sender<SessionEvent>,
    shutdown: tokio_util::sync::CancellationToken,
    join: Arc<Mutex<Option<JoinHandle<()>>>>,
    request_timeout: Duration,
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
        let task = SessionTask {
            config,
            rx,
            status_tx,
            events: events_tx.clone(),
            shutdown: shutdown.clone(),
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
        if dp == 0 {
            return Err(TuyaLocalError::new(
                TuyaLocalErrorCode::InvalidRequest,
                "session_request",
                "invalid Tuya DP index",
            ));
        }
        let (reply, response) = oneshot::channel();
        self.tx
            .try_send(SessionRequest::SetDp { dp, value, reply })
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
                .with_write_uncertain()
            })?
            .map_err(|_| {
                TuyaLocalError::new(
                    TuyaLocalErrorCode::LanUnreachable,
                    "session_response",
                    "Tuya Local session ended before replying",
                )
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
    Query { expected_command: u32 },
    SetDp { expected_command: u32 },
}

struct Pending {
    kind: PendingKind,
    sequence: u32,
    deadline: Instant,
    write_sent: bool,
    reply: Option<oneshot::Sender<Result<Value, TuyaLocalError>>>,
    set_reply: Option<oneshot::Sender<Result<(), TuyaLocalError>>>,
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
}

impl SessionTask {
    fn publish_status(
        &self,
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
            updated_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        };
        let _ = self.status_tx.send(status.clone());
        let _ = self.events.send(SessionEvent {
            generation,
            kind: SessionEventKind::State(status),
        });
    }

    async fn run(mut self) {
        let mut generation = 0u64;
        let mut attempt = 0u32;
        let mut local_key = self.config.local_key;
        loop {
            if self.shutdown.is_cancelled() {
                break;
            }
            generation = generation.wrapping_add(1).max(1);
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
            self.publish_status(SessionState::Ready, generation, 0, None);
            let ready_at = StdInstant::now();
            let stable = run_connected(
                &self.config,
                &mut self.rx,
                &self.events,
                &self.shutdown,
                generation,
                connected,
            )
            .await;
            if self.shutdown.is_cancelled() {
                break;
            }
            let was_stable = ready_at.elapsed() >= self.config.stable_after;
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

async fn run_connected(
    config: &SessionConfig,
    rx: &mut mpsc::Receiver<SessionRequest>,
    events: &broadcast::Sender<SessionEvent>,
    shutdown: &tokio_util::sync::CancellationToken,
    generation: u64,
    connected: Connected,
) -> Disconnect {
    let Connected {
        mut reader,
        mut writer,
        mut session_key,
        mut sequence,
    } = connected;
    let mut decoder = TuyaFrameDecoder::default();
    let mut read_buffer = BytesMut::new();
    let mut pending: Option<Pending> = None;
    let mut heartbeat = tokio::time::interval_at(
        Instant::now() + config.heartbeat_interval,
        config.heartbeat_interval,
    );
    let mut reconcile = tokio::time::interval_at(
        Instant::now() + config.reconcile_interval,
        config.reconcile_interval,
    );
    let disconnect = loop {
        let deadline = pending
            .as_ref()
            .map(|item| item.deadline)
            .unwrap_or_else(|| Instant::now() + Duration::from_secs(3600));
        tokio::select! {
            _ = shutdown.cancelled() => {
                if let Some(item) = pending.take() {
                    item.fail(TuyaLocalError::new(TuyaLocalErrorCode::Cancelled, "session", "session shutdown"));
                }
                break Disconnect { last_error_code: Some("TUYA_CANCELLED".into()) };
            }
            request = rx.recv(), if pending.is_none() => {
                let Some(request) = request else {
                    break Disconnect { last_error_code: Some("TUYA_DISCONNECTED".into()) };
                };
                match request {
                    SessionRequest::Query { reply } => {
                        if reply.is_closed() {
                            continue;
                        }
                        let command = query_command(config.version);
                        let payload = match encode_application_payload(config.version, command, b"{}", &session_key) {
                            Ok(payload) => payload,
                            Err(error) => {
                                let _ = reply.send(Err(TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "encode_query", error.to_string())));
                                continue;
                            }
                        };
                        let packet = match encode_frame(config.version, sequence, command, &payload, &session_key, None) {
                            Ok(packet) => packet,
                            Err(error) => {
                                let _ = reply.send(Err(TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "encode_query", error.to_string())));
                                continue;
                            }
                        };
                        let request_sequence = sequence;
                        sequence = sequence.wrapping_add(1);
                        let write_result = send_raw(&mut writer, config, packet).await;
                        if let Err(error) = write_result {
                            let _ = reply.send(Err(error));
                            break Disconnect { last_error_code: Some("TUYA_LAN_UNREACHABLE".into()) };
                        }
                        pending = Some(Pending {
                            kind: PendingKind::Query { expected_command: command },
                            sequence: request_sequence,
                            deadline: Instant::now() + config.request_timeout,
                            write_sent: true,
                            reply: Some(reply),
                            set_reply: None,
                        });
                    }
                    SessionRequest::SetDp { dp, value, reply } => {
                        if reply.is_closed() {
                            continue;
                        }
                        let command = control_command(config.version);
                        let dps = json!({dp.to_string(): value});
                        let body = if config.version == TuyaProtocolVersion::V33 {
                            json!({"gwId":config.device_id,"devId":config.device_id,"uid":config.device_id,"t":chrono::Utc::now().timestamp().to_string(),"dps":dps})
                        } else {
                            json!({"protocol":5,"t":chrono::Utc::now().timestamp(),"data":{"dps":dps}})
                        };
                        let plaintext = match serde_json::to_vec(&body) {
                            Ok(text) => text,
                            Err(error) => {
                                let _ = reply.send(Err(TuyaLocalError::new(TuyaLocalErrorCode::InvalidRequest, "encode_set", error.to_string())));
                                continue;
                            }
                        };
                        let payload = match encode_application_payload(config.version, command, &plaintext, &session_key) {
                            Ok(payload) => payload,
                            Err(error) => {
                                let _ = reply.send(Err(TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "encode_set", error.to_string())));
                                continue;
                            }
                        };
                        let packet = match encode_frame(config.version, sequence, command, &payload, &session_key, None) {
                            Ok(packet) => packet,
                            Err(error) => {
                                let _ = reply.send(Err(TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "encode_set", error.to_string())));
                                continue;
                            }
                        };
                        let request_sequence = sequence;
                        sequence = sequence.wrapping_add(1);
                        let write_result = send_raw(&mut writer, config, packet).await;
                        if let Err(error) = write_result {
                            let _ = reply.send(Err(error.with_write_uncertain()));
                            break Disconnect { last_error_code: Some("TUYA_UNKNOWN_OUTCOME".into()) };
                        }
                        pending = Some(Pending {
                            kind: PendingKind::SetDp { expected_command: command },
                            sequence: request_sequence,
                            deadline: Instant::now() + config.request_timeout,
                            write_sent: true,
                            reply: None,
                            set_reply: Some(reply),
                        });
                    }
                }
            }
            raw = read_raw_frame(&mut reader, &mut decoder, &mut read_buffer) => {
                let raw = match raw {
                    Ok(raw) => raw,
                    Err(error) => {
                        let code = if error.kind() == std::io::ErrorKind::InvalidData {
                            TuyaLocalErrorCode::ProtocolError
                        } else {
                            TuyaLocalErrorCode::LanUnreachable
                        };
                        if let Some(item) = pending.take() {
                            let mut failure = TuyaLocalError::new(code, "read", error.to_string());
                            if item.write_sent {
                                failure = failure.with_write_uncertain();
                            }
                            item.fail(failure);
                        }
                        break Disconnect { last_error_code: Some(code.as_str().into()) };
                    }
                };
                let frame = match decode_frame(config.version, &raw, &session_key, true) {
                    Ok(frame) => frame,
                    Err(error) => {
                        if let Some(item) = pending.take() {
                            item.fail(TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "decode_frame", error.to_string()));
                        }
                        break Disconnect { last_error_code: Some("TUYA_PROTOCOL_ERROR".into()) };
                    }
                };
                let sequence_matches = config.version == TuyaProtocolVersion::V35
                    || pending.as_ref().is_none_or(|item| item.sequence == frame.sequence);
                if frame.command == CMD_HEARTBEAT {
                    continue;
                }
                if frame.command == CMD_STATUS || frame.command == 0x12 {
                    if let Ok(Some(dps)) = extract_dps_from_frame(config.version, &frame, &session_key) {
                        let _ = events.send(SessionEvent { generation, kind: SessionEventKind::Dps(dps.clone()) });
                        let is_query = pending.as_ref().is_some_and(|item| matches!(item.kind, PendingKind::Query { .. }));
                        if is_query && sequence_matches {
                            if let Some(item) = pending.take() {
                                resolve_pending_query(item, dps);
                            }
                        }
                    }
                    continue;
                }
                let Some(current) = pending.as_ref() else {
                    continue;
                };
                let expected = match current.kind {
                    PendingKind::Query { expected_command, .. } | PendingKind::SetDp { expected_command } => expected_command,
                };
                if frame.command != expected || !sequence_matches {
                    continue;
                }
                let is_query = matches!(current.kind, PendingKind::Query { .. });
                if is_query && frame.retcode == Some(1) {
                    if let Ok(Some(dps)) = extract_dps_from_frame(config.version, &frame, &session_key) {
                        if let Some(item) = pending.take() {
                            let _ = events.send(SessionEvent { generation, kind: SessionEventKind::Dps(dps.clone()) });
                            if let Some(reply) = item.reply {
                                let _ = reply.send(Ok(dps));
                            }
                        }
                        continue;
                    }
                }
                if frame.retcode != Some(0) {
                    let code = frame.retcode.unwrap_or(0);
                    if let Some(item) = pending.take() {
                        let error = TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "device_retcode", format!("Tuya device returned retcode {code}")).with_vendor_code(code);
                        item.fail(error);
                        if is_query {
                            continue;
                        }
                        break Disconnect { last_error_code: Some("TUYA_PROTOCOL_ERROR".into()) };
                    }
                    continue;
                }
                if is_query {
                    match extract_dps_from_frame(config.version, &frame, &session_key) {
                        Ok(Some(dps)) => {
                            let _ = events.send(SessionEvent { generation, kind: SessionEventKind::Dps(dps.clone()) });
                            if let Some(item) = pending.take() {
                                if let Some(reply) = item.reply {
                                    let _ = reply.send(Ok(dps));
                                }
                            }
                        }
                        Ok(None) => {
                            // Empty acknowledgement; wait for the accompanying data frame.
                        }
                        Err(error) => {
                            if let Some(item) = pending.take() {
                                item.fail(error);
                            }
                            break Disconnect { last_error_code: Some("TUYA_PROTOCOL_ERROR".into()) };
                        }
                    }
                } else {
                    if !frame.payload.is_empty() {
                        if let Some(item) = pending.take() {
                            item.fail(TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "control_ack", "Tuya control acknowledgement contained unexpected payload"));
                            break Disconnect { last_error_code: Some("TUYA_PROTOCOL_ERROR".into()) };
                        }
                    }
                    if let Some(item) = pending.take() {
                        if let Some(reply) = item.set_reply {
                            let _ = reply.send(Ok(()));
                        }
                    }
                }
            }
            _ = heartbeat.tick(), if pending.is_none() => {
                let payload = encode_application_payload(config.version, CMD_HEARTBEAT, b"{}", &session_key).unwrap_or_default();
                if let Ok(packet) = encode_frame(config.version, sequence, CMD_HEARTBEAT, &payload, &session_key, None) {
                    sequence = sequence.wrapping_add(1);
                    if let Err(error) = send_raw(&mut writer, config, packet).await {
                        break Disconnect { last_error_code: Some(error.code.as_str().into()) };
                    }
                }
            }
            _ = reconcile.tick(), if pending.is_none() => {
                let command = query_command(config.version);
                if let Ok(payload) = encode_application_payload(config.version, command, b"{}", &session_key) {
                    if let Ok(packet) = encode_frame(config.version, sequence, command, &payload, &session_key, None) {
                        let request_sequence = sequence;
                        sequence = sequence.wrapping_add(1);
                        if let Err(error) = send_raw(&mut writer, config, packet).await {
                            break Disconnect { last_error_code: Some(error.code.as_str().into()) };
                        }
                        pending = Some(Pending {
                            kind: PendingKind::Query { expected_command: command },
                            sequence: request_sequence,
                            deadline: Instant::now() + config.request_timeout,
                            write_sent: true,
                            reply: None,
                            set_reply: None,
                        });
                    }
                }
            }
            _ = sleep_until(deadline), if pending.is_some() => {
                if let Some(item) = pending.take() {
                    let error = TuyaLocalError::new(
                        TuyaLocalErrorCode::LanTimeout,
                        "response_timeout",
                        "Tuya device response timed out",
                    )
                    .with_write_uncertain();
                    item.fail(error);
                    break Disconnect { last_error_code: Some("TUYA_LAN_TIMEOUT".into()) };
                }
            }
        }
    };
    session_key.zeroize();
    disconnect
}

fn resolve_pending_query(item: Pending, dps: Value) {
    if let Some(reply) = item.reply {
        let _ = reply.send(Ok(dps));
    }
    // SetDp requests are never resolved by status frames.
    if let Some(set_reply) = item.set_reply {
        let _ = set_reply.send(Err(TuyaLocalError::new(
            TuyaLocalErrorCode::ProtocolError,
            "status",
            "unexpected set request state",
        )));
    }
}

#[cfg(test)]
#[path = "../test/session.rs"]
mod tests;
