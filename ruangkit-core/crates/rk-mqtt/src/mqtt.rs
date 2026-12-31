use futures_util::future::BoxFuture;
use hmac::{Hmac, KeyInit, Mac};
use rumqttc::{AsyncClient, Event, EventLoop, Incoming, QoS};
use secrecy::{ExposeSecret, SecretString};
use sha2::Sha256;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

mod broker;

pub use broker::{
    client, client_with_pinned_addresses, parse_cloud_broker, validate_public_broker,
};

#[derive(Clone)]
pub struct BrokerSettings {
    pub host: String,
    pub port: u16,
    pub tls: bool,
    pub client_id: String,
    pub websocket_path: Option<String>,
}

impl std::fmt::Debug for BrokerSettings {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("BrokerSettings")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("tls", &self.tls)
            .field("client_id", &self.client_id)
            .field(
                "websocket_path",
                &self.websocket_path.as_ref().map(|_| "[set]"),
            )
            .finish()
    }
}

pub struct CloudMqttSession {
    pub client: AsyncClient,
    pub stop: CancellationToken,
}

/// Cloud topic kinds accepted by the core publisher. Command subscriptions are
/// deliberately excluded so application data cannot publish to its own queue.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CorePublishKind {
    State,
    Telemetry,
    Ack,
}

pub async fn publish_core_topic(
    client: &AsyncClient,
    core_key: &str,
    kind: CorePublishKind,
    payload: Vec<u8>,
    retained: bool,
) -> Result<(), String> {
    let topics = core_topics(core_key)?;
    let index = match kind {
        CorePublishKind::State => 0,
        CorePublishKind::Telemetry => 1,
        CorePublishKind::Ack => 3,
    };
    if payload.len() > 1024 * 1024 {
        return Err("cloud MQTT payload exceeds 1 MiB".into());
    }
    let retain = kind == CorePublishKind::State && retained;
    let qos = if kind == CorePublishKind::Telemetry {
        QoS::AtMostOnce
    } else {
        QoS::AtLeastOnce
    };
    client
        .publish(topics[index].clone(), qos, retain, payload)
        .await
        .map_err(|e| e.to_string())
}

/// Build the lowercase hex HMAC used by the legacy Cloud MQTT envelope.
/// `serde_json::Value::to_string` provides compact JSON with lexical object
/// keys. Node must recursively sort object keys before stringifying.
pub fn sign_cloud_command(
    key: &SecretString,
    request_id: &str,
    core_key: &str,
    action: &str,
    payload: &serde_json::Value,
    sent_at_iso: &str,
) -> String {
    let canonical_payload = payload.to_string();
    let message = format!("{request_id}\n{core_key}\n{action}\n{canonical_payload}\n{sent_at_iso}");
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(key.expose_secret().as_bytes())
        .expect("HMAC accepts all key sizes");
    mac.update(message.as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[derive(Clone, Debug)]
pub struct CloudCommand {
    pub request_id: String,
    pub core_key: String,
    pub action: String,
    pub payload: serde_json::Value,
    pub traceparent: String,
    pub sent_at_iso: String,
}

pub type CloudCommandHandler =
    Arc<dyn Fn(CloudCommand) -> BoxFuture<'static, Result<(), String>> + Send + Sync>;

/// A compact bounded coalescer for telemetry packets. New packets with the
/// same stable key replace stale values; when full, the oldest key is evicted.
pub struct TelemetryCoalescer {
    pending: HashMap<String, serde_json::Value>,
    order: std::collections::VecDeque<String>,
    capacity: usize,
    dropped: u64,
}

const TELEMETRY_MAX_PACKET_BYTES: usize = 64 * 1024;
const TELEMETRY_MAX_BATCH_BYTES: usize = 1024 * 1024;
const TELEMETRY_MAX_BATCH_PACKETS: usize = 16;
const TELEMETRY_QUEUE_CAPACITY: usize = 1024;

#[derive(Clone)]
pub struct TelemetrySender {
    tx: mpsc::Sender<TelemetryInput>,
    dropped: Arc<AtomicU64>,
}

struct TelemetryInput {
    key: String,
    packet: serde_json::Value,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TelemetrySendError {
    InvalidKey,
    PacketTooLarge,
    Full,
    Closed,
}

impl std::fmt::Display for TelemetrySendError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let message = match self {
            Self::InvalidKey => "telemetry coalescing key is invalid",
            Self::PacketTooLarge => "telemetry packet exceeds 64 KiB",
            Self::Full => "telemetry queue is full",
            Self::Closed => "telemetry publisher is closed",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for TelemetrySendError {}

impl TelemetrySender {
    fn validate(key: &str, packet: &serde_json::Value) -> Result<(), TelemetrySendError> {
        if key.is_empty() || key.len() > 256 {
            return Err(TelemetrySendError::InvalidKey);
        }
        if packet.to_string().len() > TELEMETRY_MAX_PACKET_BYTES {
            return Err(TelemetrySendError::PacketTooLarge);
        }
        Ok(())
    }

    /// Enqueue with backpressure. Returns when the bounded queue accepts the
    /// packet; caller cancellation remains available through the async future.
    pub async fn send(
        &self,
        key: String,
        packet: serde_json::Value,
    ) -> Result<(), TelemetrySendError> {
        Self::validate(&key, &packet)?;
        self.tx
            .send(TelemetryInput { key, packet })
            .await
            .map_err(|_| TelemetrySendError::Closed)
    }

    /// Non-blocking enqueue for producers that prefer explicit drop handling.
    pub fn try_send(
        &self,
        key: String,
        packet: serde_json::Value,
    ) -> Result<(), TelemetrySendError> {
        Self::validate(&key, &packet)?;
        match self.tx.try_send(TelemetryInput { key, packet }) {
            Ok(()) => Ok(()),
            Err(mpsc::error::TrySendError::Full(_)) => {
                self.dropped.fetch_add(1, Ordering::Relaxed);
                Err(TelemetrySendError::Full)
            }
            Err(mpsc::error::TrySendError::Closed(_)) => Err(TelemetrySendError::Closed),
        }
    }

    /// Count of packets dropped through coalescer eviction, failed MQTT
    /// publication, or cancellation while buffered.
    pub fn dropped_packets(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }
}

/// Starts a bounded, coalescing Cloud MQTT telemetry publisher. Telemetry uses
/// QoS 0, matching the legacy contract; queue saturation is observable via
/// `try_send` and `dropped_packets`.
pub fn start_telemetry_publisher(
    client: AsyncClient,
    core_key: String,
    stop: CancellationToken,
    queue_capacity: usize,
    coalesce_interval: Duration,
) -> TelemetrySender {
    let (tx, rx) = mpsc::channel(queue_capacity.clamp(1, TELEMETRY_QUEUE_CAPACITY));
    let dropped = Arc::new(AtomicU64::new(0));
    tokio::spawn(run_telemetry_publisher(
        client,
        core_key,
        stop,
        rx,
        bounded_coalesce_interval(coalesce_interval),
        dropped.clone(),
    ));
    TelemetrySender { tx, dropped }
}

fn bounded_coalesce_interval(value: Duration) -> Duration {
    value.clamp(Duration::from_millis(10), Duration::from_secs(5))
}

impl Default for TelemetryCoalescer {
    fn default() -> Self {
        Self::new(4096)
    }
}

impl TelemetryCoalescer {
    pub fn new(capacity: usize) -> Self {
        Self {
            pending: HashMap::new(),
            order: std::collections::VecDeque::new(),
            capacity: capacity.max(1),
            dropped: 0,
        }
    }

    pub fn push(&mut self, key: String, packet: serde_json::Value) {
        if !self.pending.contains_key(&key) {
            if self.pending.len() >= self.capacity {
                if let Some(oldest) = self.order.pop_front() {
                    self.pending.remove(&oldest);
                    self.dropped += 1;
                }
            }
            self.order.push_back(key.clone());
        }
        self.pending.insert(key, packet);
    }

    pub fn drain_batch(&mut self, max_items: usize) -> Vec<serde_json::Value> {
        let count = max_items.min(self.order.len());
        let keys: Vec<_> = self.order.drain(..count).collect();
        keys.into_iter()
            .filter_map(|key| self.pending.remove(&key))
            .collect()
    }

    pub fn dropped(&self) -> u64 {
        self.dropped
    }
}

async fn run_telemetry_publisher(
    client: AsyncClient,
    core_key: String,
    stop: CancellationToken,
    mut rx: mpsc::Receiver<TelemetryInput>,
    coalesce_interval: Duration,
    dropped: Arc<AtomicU64>,
) {
    let Ok(topics) = core_topics(&core_key) else {
        dropped.fetch_add(rx.len() as u64, Ordering::Relaxed);
        return;
    };
    let mut coalescer = TelemetryCoalescer::default();
    let mut reported_evictions = 0;
    let mut ticker = tokio::time::interval_at(
        tokio::time::Instant::now() + coalesce_interval,
        coalesce_interval,
    );
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = stop.cancelled() => {
                dropped.fetch_add((coalescer.order.len() + rx.len()) as u64, Ordering::Relaxed);
                return;
            }
            input = rx.recv() => match input {
                Some(input) => {
                    coalescer.push(input.key, input.packet);
                    let evictions = coalescer.dropped();
                    dropped.fetch_add(evictions - reported_evictions, Ordering::Relaxed);
                    reported_evictions = evictions;
                    if coalescer.order.len() >= TELEMETRY_MAX_BATCH_PACKETS
                        && !publish_telemetry_pending(&client, &topics[1], &core_key, &stop, &mut coalescer, &dropped).await
                    {
                        dropped.fetch_add((coalescer.order.len() + rx.len()) as u64, Ordering::Relaxed);
                        return;
                    }
                }
                None => {
                    if !publish_telemetry_pending(&client, &topics[1], &core_key, &stop, &mut coalescer, &dropped).await {
                        dropped.fetch_add(coalescer.order.len() as u64, Ordering::Relaxed);
                    }
                    return;
                }
            },
            _ = ticker.tick() => {
                if !publish_telemetry_pending(&client, &topics[1], &core_key, &stop, &mut coalescer, &dropped).await {
                    dropped.fetch_add((coalescer.order.len() + rx.len()) as u64, Ordering::Relaxed);
                    return;
                }
            }
        }
    }
}

async fn publish_telemetry_pending(
    client: &AsyncClient,
    topic: &str,
    core_key: &str,
    stop: &CancellationToken,
    coalescer: &mut TelemetryCoalescer,
    dropped: &AtomicU64,
) -> bool {
    while !coalescer.order.is_empty() {
        let packets = coalescer.drain_batch(TELEMETRY_MAX_BATCH_PACKETS);
        let batches = telemetry_batch_payloads(core_key, packets);
        for batch in batches {
            let count = serde_json::from_slice::<serde_json::Value>(&batch)
                .ok()
                .and_then(|value| {
                    value
                        .get("packets")
                        .and_then(serde_json::Value::as_array)
                        .map(Vec::len)
                })
                .unwrap_or(0) as u64;
            let result = tokio::select! {
                _ = stop.cancelled() => {
                    dropped.fetch_add(count, Ordering::Relaxed);
                    return false;
                }
                result = client.publish(topic, QoS::AtMostOnce, false, batch) => result,
            };
            if result.is_err() {
                dropped.fetch_add(count, Ordering::Relaxed);
            }
        }
    }
    !stop.is_cancelled()
}

fn telemetry_batch_payloads(core_key: &str, packets: Vec<serde_json::Value>) -> Vec<Vec<u8>> {
    let sent_at = crate::time_util::now_iso();
    let mut result = Vec::new();
    let mut current = Vec::new();
    for packet in packets {
        let mut candidate = current.clone();
        candidate.push(packet.clone());
        let encoded =
            serde_json::json!({"coreKey":core_key,"sentAtIso":sent_at,"packets":candidate})
                .to_string();
        if !current.is_empty()
            && (candidate.len() > TELEMETRY_MAX_BATCH_PACKETS
                || encoded.len() > TELEMETRY_MAX_BATCH_BYTES)
        {
            result.push(
                serde_json::json!({"coreKey":core_key,"sentAtIso":sent_at,"packets":current})
                    .to_string()
                    .into_bytes(),
            );
            current = vec![packet];
        } else {
            current = candidate;
        }
    }
    if !current.is_empty() {
        result.push(
            serde_json::json!({"coreKey":core_key,"sentAtIso":sent_at,"packets":current})
                .to_string()
                .into_bytes(),
        );
    }
    result
}

pub async fn run_core_event_loop(
    event_loop: EventLoop,
    client: AsyncClient,
    stop: CancellationToken,
    core_key: String,
    core_name: String,
    command_key: Option<SecretString>,
) {
    let handler: CloudCommandHandler =
        Arc::new(|_command| Box::pin(async { Err("Command handler is not configured".into()) }));
    run_core_event_loop_with_handler(
        event_loop,
        client,
        stop,
        core_key,
        core_name,
        command_key,
        handler,
    )
    .await;
}

pub async fn run_core_event_loop_with_handler(
    mut event_loop: EventLoop,
    client: AsyncClient,
    stop: CancellationToken,
    core_key: String,
    _core_name: String,
    command_key: Option<SecretString>,
    handler: CloudCommandHandler,
) {
    let Ok(topics) = core_topics(&core_key) else {
        return;
    };
    let replay_guard = command_key.map(CommandReplayGuard::new);
    let mut backoff = Duration::from_secs(1);
    loop {
        tokio::select! {
            _=stop.cancelled()=>break,
            event=event_loop.poll()=>match event {
                Ok(Event::Incoming(Incoming::ConnAck(_))) => {
                    backoff=Duration::from_secs(1);
                    if client.subscribe(topics[2].clone(),QoS::AtLeastOnce).await.is_ok() {
                    }
                }
                Ok(Event::Incoming(Incoming::Publish(packet))) if packet.topic==topics[2] => {
                    if packet.payload.len() > 64 * 1024 {
                        continue;
                    }
                    let Ok(value)=serde_json::from_slice::<serde_json::Value>(&packet.payload) else { continue; };
                    let parsed = parse_command(&value, &core_key, replay_guard.as_ref());
                    let (request_id, action, trace_id, result) = match parsed {
                        Ok(command) => {
                            let request_id = command.request_id.clone();
                            let action = command.action.clone();
                            let trace_id = trace_id(&command.traceparent);
                            let result = handler(command).await;
                            (request_id, action, trace_id, result)
                        }
                        Err((request_id, action, trace_id, error)) => (request_id, action, trace_id, Err(error)),
                    };
                    let ack=serde_json::json!({"requestId":request_id,"coreKey":core_key,"action":action,"ok":result.is_ok(),"error":result.err().unwrap_or_default(),"traceId":trace_id,"timestamp":crate::time_util::now_iso()}).to_string();
                    let _=client.publish(topics[3].clone(),QoS::AtLeastOnce,false,ack).await;
                }
                Ok(_)=>{},
                Err(_)=>{tokio::select!{_=stop.cancelled()=>break,_=tokio::time::sleep(backoff)=>{}};backoff=(backoff*2).min(Duration::from_secs(30));}
            }
        }
    }
    let _ = client.disconnect().await;
}

fn trace_id(traceparent: &str) -> String {
    if traceparent.len() == 55
        && traceparent.starts_with("00-")
        && traceparent.as_bytes().get(35) == Some(&b'-')
    {
        traceparent[3..35].to_owned()
    } else {
        "--------".into()
    }
}

fn parse_command(
    value: &serde_json::Value,
    expected_core_key: &str,
    replay_guard: Option<&CommandReplayGuard>,
) -> Result<CloudCommand, (String, String, String, String)> {
    let request_id = value
        .get("requestId")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_owned();
    let action = value
        .get("action")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_owned();
    let traceparent = value
        .get("traceparent")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_owned();
    let err = |message: &str| {
        (
            request_id.clone(),
            action.clone(),
            trace_id(&traceparent),
            message.to_owned(),
        )
    };
    let envelope_key = value
        .get("coreKey")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if envelope_key != expected_core_key {
        return Err(err("Core key mismatch"));
    }
    let Some(payload) = value.get("payload") else {
        return Err(err("Command payload is missing"));
    };
    let sent_at_iso = value
        .get("sentAtIso")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .to_owned();
    if request_id.is_empty()
        || request_id.len() > 128
        || action.is_empty()
        || action.len() > 128
        || payload.to_string().len() > 64 * 1024
        || !timestamp_is_fresh(&sent_at_iso)
    {
        return Err(err("Invalid or expired command envelope"));
    }
    if let Some(guard) = replay_guard {
        if guard.key.expose_secret().len() < 32 {
            return Err(err("Cloud command signing key must be at least 32 bytes"));
        }
        let signature = value
            .get("signature")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("");
        if !guard.verify_and_mark(
            &request_id,
            expected_core_key,
            &action,
            &payload.to_string(),
            &sent_at_iso,
            signature,
        ) {
            return Err(err("Invalid signature or replay"));
        }
    } else {
        return Err(err("Cloud command signing key is not configured"));
    }
    Ok(CloudCommand {
        request_id,
        core_key: expected_core_key.to_owned(),
        action,
        payload: payload.clone(),
        traceparent,
        sent_at_iso,
    })
}

pub async fn run_event_loop(
    mut event_loop: EventLoop,
    stop: CancellationToken,
    on_event: Arc<dyn Fn(Event) + Send + Sync>,
) {
    let mut backoff = Duration::from_secs(1);
    loop {
        tokio::select! {
            _=stop.cancelled()=>break,
            event=event_loop.poll()=>match event {
                Ok(event)=>{ backoff=Duration::from_secs(1); on_event(event); },
                Err(_)=>{ tokio::select!{_=stop.cancelled()=>break,_=tokio::time::sleep(backoff)=>{}}; backoff=(backoff*2).min(Duration::from_secs(30)); }
            }
        }
    }
}

pub async fn publish(
    client: &AsyncClient,
    topic: &str,
    payload: Vec<u8>,
    retained: bool,
) -> Result<(), String> {
    if topic.is_empty() || topic.contains('#') || topic.contains('+') {
        return Err("invalid MQTT topic".into());
    }
    client
        .publish(topic, QoS::AtLeastOnce, retained, payload)
        .await
        .map_err(|e| e.to_string())
}

pub fn core_topics(core_key: &str) -> Result<[String; 4], String> {
    if core_key.len() < 32
        || core_key.len() > 48
        || !core_key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("Core key must contain at least 128 bits of key material".into());
    }
    let base = format!("ruangkit/v1/cores/{core_key}");
    Ok([
        format!("{base}/state"),
        format!("{base}/telemetry"),
        format!("{base}/cmd"),
        format!("{base}/ack"),
    ])
}

pub struct CommandReplayGuard {
    key: SecretString,
    seen: Mutex<HashMap<String, Instant>>,
    max_entries: usize,
    ttl: Duration,
}

impl CommandReplayGuard {
    pub fn new(key: SecretString) -> Self {
        Self {
            key,
            seen: Mutex::new(HashMap::new()),
            max_entries: 10_000,
            ttl: Duration::from_secs(300),
        }
    }

    pub fn sign(
        &self,
        request_id: &str,
        core_key: &str,
        action: &str,
        canonical_payload: &str,
        sent_at: &str,
    ) -> String {
        let message = format!("{request_id}\n{core_key}\n{action}\n{canonical_payload}\n{sent_at}");
        let mut mac =
            <Hmac<Sha256> as KeyInit>::new_from_slice(self.key.expose_secret().as_bytes())
                .expect("HMAC accepts all key sizes");
        mac.update(message.as_bytes());
        mac.finalize()
            .into_bytes()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    }

    pub fn verify_and_mark(
        &self,
        request_id: &str,
        core_key: &str,
        action: &str,
        canonical_payload: &str,
        sent_at: &str,
        signature: &str,
    ) -> bool {
        if self.key.expose_secret().len() < 32
            || request_id.is_empty()
            || request_id.len() > 128
            || action.is_empty()
            || action.len() > 128
            || canonical_payload.len() > 64 * 1024
            || !timestamp_is_fresh(sent_at)
        {
            return false;
        }
        let Some(signature_bytes) = decode_hex(signature) else {
            return false;
        };
        let message = format!("{request_id}\n{core_key}\n{action}\n{canonical_payload}\n{sent_at}");
        let Ok(mut mac) =
            <Hmac<Sha256> as KeyInit>::new_from_slice(self.key.expose_secret().as_bytes())
        else {
            return false;
        };
        mac.update(message.as_bytes());
        if mac.verify_slice(&signature_bytes).is_err() {
            return false;
        }
        let now = Instant::now();
        let mut seen = self.seen.lock().expect("replay cache poisoned");
        seen.retain(|_, at| now.duration_since(*at) < self.ttl);
        if seen.contains_key(request_id) || seen.len() >= self.max_entries {
            return false;
        }
        seen.insert(request_id.to_owned(), now);
        true
    }
}

fn timestamp_is_fresh(timestamp: &str) -> bool {
    let Some(timestamp) = crate::time_util::parse_rfc3339(timestamp) else {
        return false;
    };
    (time::OffsetDateTime::now_utc() - timestamp)
        .whole_seconds()
        .unsigned_abs()
        <= 300
}

fn decode_hex(value: &str) -> Option<Vec<u8>> {
    let bytes = value.as_bytes();
    if bytes.len() != 64 || !bytes.iter().all(u8::is_ascii_hexdigit) {
        return None;
    }
    let (pairs, remainder) = bytes.as_chunks::<2>();
    if !remainder.is_empty() {
        return None;
    }
    pairs
        .iter()
        .map(|pair| {
            let nibble = |byte: u8| match byte {
                b'0'..=b'9' => Some(byte - b'0'),
                b'a'..=b'f' => Some(byte - b'a' + 10),
                b'A'..=b'F' => Some(byte - b'A' + 10),
                _ => None,
            };
            Some((nibble(pair[0])? << 4) | nibble(pair[1])?)
        })
        .collect()
}

#[cfg(test)]
#[path = "../test/mqtt.rs"]
mod tests;
