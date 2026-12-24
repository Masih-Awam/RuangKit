use futures_util::future::BoxFuture;
use hmac::{Hmac, Mac};
use rumqttc::{
    AsyncClient, Event, EventLoop, Incoming, LastWill, MqttOptions, QoS, TlsConfiguration,
    Transport,
};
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
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key.expose_secret().as_bytes())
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
/// QoS 0, matching the Go implementation; queue saturation is observable via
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
    let sent_at = chrono::Utc::now().to_rfc3339();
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

pub fn parse_cloud_broker(url: &str) -> Result<BrokerSettings, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "invalid broker URL")?;
    if parsed.scheme() != "mqtts" && parsed.scheme() != "wss" {
        return Err("cloud broker requires mqtts:// or wss:// TLS transport".into());
    }
    let host = parsed.host_str().ok_or("missing broker host")?.to_owned();
    let websocket_path = if parsed.scheme() == "wss" {
        let mut path = parsed.path().to_owned();
        if let Some(query) = parsed.query() {
            path.push('?');
            path.push_str(query);
        }
        Some(path)
    } else {
        None
    };
    let private_literal = host.parse::<std::net::IpAddr>().is_ok_and(|ip| match ip {
        std::net::IpAddr::V4(v) => {
            v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_unspecified()
                || v.is_multicast()
        }
        std::net::IpAddr::V6(v) => {
            v.is_loopback()
                || v.is_unspecified()
                || v.is_unique_local()
                || v.is_unicast_link_local()
                || v.is_multicast()
        }
    });
    if host.eq_ignore_ascii_case("localhost") || private_literal {
        return Err("broker address must be public".into());
    }
    Ok(BrokerSettings {
        host,
        port: parsed.port().unwrap_or(if parsed.scheme() == "mqtts" {
            8883
        } else {
            443
        }),
        tls: true,
        client_id: format!("ruangkit-{}", uuid::Uuid::new_v4()),
        websocket_path,
    })
}

pub async fn validate_public_broker(
    settings: &BrokerSettings,
) -> Result<Vec<std::net::SocketAddr>, String> {
    let addresses: Vec<_> = tokio::net::lookup_host((settings.host.as_str(), settings.port))
        .await
        .map_err(|_| "broker host lookup failed")?
        .collect();
    validate_public_answers(addresses)
}

fn validate_public_answers(
    addresses: Vec<std::net::SocketAddr>,
) -> Result<Vec<std::net::SocketAddr>, String> {
    if addresses.is_empty() || addresses.iter().any(|address| !public_ip(address.ip())) {
        return Err("broker DNS must resolve only to public addresses".into());
    }
    let mut unique = addresses;
    unique.sort_unstable();
    unique.dedup();
    Ok(unique)
}

fn public_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v) => {
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_unspecified()
                || v.is_multicast()
                || v.is_broadcast()
                || (v.octets()[0] == 100 && (64..=127).contains(&v.octets()[1])))
        }
        std::net::IpAddr::V6(v) => {
            !(v.is_loopback()
                || v.is_unspecified()
                || v.is_unique_local()
                || v.is_unicast_link_local()
                || v.is_multicast()
                || v.to_ipv4_mapped()
                    .is_some_and(|mapped| !public_ip(mapped.into())))
        }
    }
}

pub fn client(
    settings: &BrokerSettings,
    username: Option<&str>,
    password: Option<&str>,
    core_key: &str,
) -> (AsyncClient, EventLoop) {
    client_inner(settings, username, password, core_key, None)
        .expect("unpinned MQTT client configuration is valid")
}

pub fn client_with_pinned_addresses(
    settings: &BrokerSettings,
    approved_addresses: &[std::net::SocketAddr],
    username: Option<&str>,
    password: Option<&str>,
    core_key: &str,
) -> Result<(AsyncClient, EventLoop), String> {
    if approved_addresses.is_empty() {
        return Err("approved broker address list must not be empty".into());
    }
    if approved_addresses
        .iter()
        .any(|address| address.port() != settings.port || !public_ip(address.ip()))
    {
        return Err("approved broker address is not public or has the wrong port".into());
    }
    client_inner(
        settings,
        username,
        password,
        core_key,
        Some(approved_addresses),
    )
}

fn client_inner(
    settings: &BrokerSettings,
    username: Option<&str>,
    password: Option<&str>,
    core_key: &str,
    pinned_addresses: Option<&[std::net::SocketAddr]>,
) -> Result<(AsyncClient, EventLoop), String> {
    let broker_address = if let Some(path) = &settings.websocket_path {
        let host = if settings.host.contains(':') {
            format!("[{}]", settings.host)
        } else {
            settings.host.clone()
        };
        format!("wss://{host}:{}{path}", settings.port)
    } else {
        settings.host.clone()
    };
    let mut options = MqttOptions::new(&settings.client_id, broker_address, settings.port);
    if let Some(addresses) = pinned_addresses {
        options
            .set_pinned_broker_addrs(addresses.to_vec())
            .map_err(str::to_owned)?;
    }
    if let Some(user) = username {
        options.set_credentials(user, password.unwrap_or(""));
    }
    if settings.websocket_path.is_some() {
        options.set_transport(Transport::Wss(TlsConfiguration::default()));
    } else if settings.tls {
        options.set_transport(Transport::Tls(TlsConfiguration::default()));
    }
    if let Ok(topics) = core_topics(core_key) {
        options.set_last_will(LastWill::new(
            topics[0].clone(),
            serde_json::json!({"online":false,"coreKey":core_key,"timestamp":chrono::Utc::now().to_rfc3339()}).to_string(),
            QoS::AtLeastOnce,
            true,
        ));
    }
    options.set_keep_alive(Duration::from_secs(30));
    Ok(AsyncClient::new(options, 512))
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
    core_name: String,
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
                        let state=serde_json::json!({"online":true,"coreKey":core_key,"coreName":core_name,"timestamp":chrono::Utc::now().to_rfc3339(),"snapshot":{"version":env!("CARGO_PKG_VERSION"),"coreName":core_name,"coreKey":core_key,"uptimeSec":0,"mqttStatus":{"status":"disconnected","brokerUrl":"","protocolVersion":5,"messageCount":0,"topicsSeen":[]},"cloudMqttStatus":{"status":"connected","coreKey":core_key,"brokerUrl":"","usernameSet":false,"coalesceMs":120,"bridgedCount":0,"droppedCount":0,"commandsCount":0},"tuyaCloudStatus":{"cloudStatus":"needs_credentials","region":"sg","pulsarStatus":"disconnected","clientIdSet":false},"tuyaCloudDevices":[],"tuyaLocalOnline":0,"discoveredLan":[],"tuyaDevices":[],"zigbeeOnline":false,"zigbeePermitJoinSeconds":0,"zigbeeDevices":[],"logs":[]}}).to_string();
                        let _=client.publish(topics[0].clone(),QoS::AtLeastOnce,true,state).await;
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
                    let ack=serde_json::json!({"requestId":request_id,"coreKey":core_key,"action":action,"ok":result.is_ok(),"error":result.err().unwrap_or_default(),"traceId":trace_id,"timestamp":chrono::Utc::now().to_rfc3339()}).to_string();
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
        let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(self.key.expose_secret().as_bytes())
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
            <Hmac<Sha256> as Mac>::new_from_slice(self.key.expose_secret().as_bytes())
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
    let Ok(timestamp) = chrono::DateTime::parse_from_rfc3339(timestamp) else {
        return false;
    };
    (chrono::Utc::now() - timestamp.with_timezone(&chrono::Utc))
        .num_seconds()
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
mod tests {
    use super::*;
    #[test]
    fn cloud_mqtt_rejects_plaintext_and_private_targets() {
        assert!(parse_cloud_broker("mqtt://broker.example:1883").is_err());
        assert!(parse_cloud_broker("mqtts://127.0.0.1:8883").is_err());
        assert!(parse_cloud_broker("wss://[").is_err());
        assert!(parse_cloud_broker("mqtts://broker.example:8883").is_ok());
        assert!(parse_cloud_broker("wss://broker.example/mqtt").is_ok());
    }

    #[test]
    fn wss_broker_settings_preserve_path_without_userinfo() {
        let settings =
            parse_cloud_broker("wss://user:password@broker.example:9443/mqtt/edge?tenant=room")
                .unwrap();
        assert_eq!(settings.host, "broker.example");
        assert_eq!(settings.port, 9443);
        assert_eq!(
            settings.websocket_path.as_deref(),
            Some("/mqtt/edge?tenant=room")
        );
        assert!(!format!("{settings:?}").contains("password"));
    }

    #[test]
    fn signature_hex_decoder_rejects_unicode_and_wrong_lengths_without_panicking() {
        assert!(decode_hex(&"0".repeat(64)).is_some());
        assert!(decode_hex(&"0".repeat(63)).is_none());
        assert!(decode_hex(&format!("{}é", "0".repeat(62))).is_none());
        assert!(decode_hex(&format!("{}🙂", "0".repeat(60))).is_none());
    }

    #[test]
    fn approved_dns_answers_reject_mixed_public_private_rebind_sets() {
        let public = "8.8.8.8:8883".parse().unwrap();
        let private = "127.0.0.1:8883".parse().unwrap();
        assert_eq!(validate_public_answers(vec![public]).unwrap(), vec![public]);
        assert!(validate_public_answers(vec![public, private]).is_err());
        assert!(validate_public_answers(Vec::new()).is_err());
    }

    #[test]
    fn pinned_client_requires_nonempty_validated_same_port_addresses() {
        let settings = BrokerSettings {
            host: "broker.example".into(),
            port: 8883,
            tls: true,
            client_id: "pin-test".into(),
            websocket_path: None,
        };
        assert!(client_with_pinned_addresses(
            &settings,
            &[],
            None,
            None,
            "core_0123456789abcdef0123456789abcdef"
        )
        .is_err());
        let private = vec!["127.0.0.1:8883".parse().unwrap()];
        assert!(client_with_pinned_addresses(
            &settings,
            &private,
            None,
            None,
            "core_0123456789abcdef0123456789abcdef"
        )
        .is_err());
        let wrong_port = vec!["8.8.8.8:443".parse().unwrap()];
        assert!(client_with_pinned_addresses(
            &settings,
            &wrong_port,
            None,
            None,
            "core_0123456789abcdef0123456789abcdef"
        )
        .is_err());
        let public = vec!["8.8.8.8:8883".parse().unwrap()];
        assert!(client_with_pinned_addresses(
            &settings,
            &public,
            None,
            None,
            "core_0123456789abcdef0123456789abcdef"
        )
        .is_ok());
    }

    #[test]
    fn topics_keep_contract_and_signed_commands_reject_replay() {
        let topics = core_topics("core_0123456789abcdef0123456789abcdef").unwrap();
        assert_eq!(
            topics[0],
            "ruangkit/v1/cores/core_0123456789abcdef0123456789abcdef/state"
        );
        assert_eq!(
            topics[1],
            "ruangkit/v1/cores/core_0123456789abcdef0123456789abcdef/telemetry"
        );
        assert_eq!(
            topics[2],
            "ruangkit/v1/cores/core_0123456789abcdef0123456789abcdef/cmd"
        );
        assert_eq!(
            topics[3],
            "ruangkit/v1/cores/core_0123456789abcdef0123456789abcdef/ack"
        );
        let guard = CommandReplayGuard::new(SecretString::new(
            "test command key at least 32 bytes".into(),
        ));
        let sent_at = chrono::Utc::now().to_rfc3339();
        let signature = guard.sign(
            "request-1",
            "core_0123456789abcdef0123456789abcdef",
            "mqtt:publish",
            "{\"topic\":\"sensors/a\"}",
            &sent_at,
        );
        assert!(guard.verify_and_mark(
            "request-1",
            "core_0123456789abcdef0123456789abcdef",
            "mqtt:publish",
            "{\"topic\":\"sensors/a\"}",
            &sent_at,
            &signature
        ));
        assert!(!guard.verify_and_mark(
            "request-1",
            "core_0123456789abcdef0123456789abcdef",
            "mqtt:publish",
            "{\"topic\":\"sensors/a\"}",
            &sent_at,
            &signature
        ));
        assert!(!guard.verify_and_mark(
            "request-2",
            "core_0123456789abcdef0123456789abcdef",
            "mqtt:publish",
            "{}",
            "2026-01-01T00:00:00Z",
            "bad"
        ));
    }

    fn command_envelope(
        request_id: &str,
        core_key: &str,
        action: &str,
        payload: serde_json::Value,
        sent_at: &str,
        signature: &str,
    ) -> serde_json::Value {
        serde_json::json!({
            "requestId":request_id,
            "coreKey":core_key,
            "action":action,
            "payload":payload,
            "traceparent":"00-0123456789abcdef0123456789abcdef-0123456789abcdef-01",
            "sentAtIso":sent_at,
            "signature":signature,
        })
    }

    #[test]
    fn signed_node_style_envelope_is_verified_and_replay_is_rejected() {
        let core_key = "core_0123456789abcdef0123456789abcdef";
        let key = SecretString::new("command secret at least 32 bytes long".into());
        let guard = CommandReplayGuard::new(key.clone());
        let payload = serde_json::json!({"topic":"sensors/a","payload":{"value":3}});
        let sent_at = chrono::Utc::now().to_rfc3339();
        let signature =
            sign_cloud_command(&key, "r1", core_key, "mqtt:publish", &payload, &sent_at);
        let envelope = command_envelope(
            "r1",
            core_key,
            "mqtt:publish",
            payload,
            &sent_at,
            &signature,
        );
        let command = parse_command(&envelope, core_key, Some(&guard)).unwrap();
        assert_eq!(command.action, "mqtt:publish");
        assert_eq!(command.traceparent.len(), 55);
        assert_eq!(
            parse_command(&envelope, core_key, Some(&guard))
                .unwrap_err()
                .3,
            "Invalid signature or replay"
        );
    }

    #[test]
    fn command_signature_matches_cross_language_canonical_vector() {
        let key = SecretString::new("0123456789abcdef0123456789abcdef".into());
        let payload = serde_json::json!({"z":"x","a":1});
        assert_eq!(
            sign_cloud_command(
                &key,
                "req-1",
                "core_0123456789abcdef0123456789abcdef",
                "state:sync",
                &payload,
                "2025-01-02T03:04:05Z"
            ),
            "d9b42b3eb83bb523fd6eeb58ae416256225becdb61c800d675bcb3e5399c9a5b"
        );
        let guard = CommandReplayGuard::new(key.clone());
        let signature = sign_cloud_command(
            &key,
            "req-target",
            "core_A",
            "state:sync",
            &payload,
            "2025-01-02T03:04:05Z",
        );
        assert!(!guard.verify_and_mark(
            "req-target",
            "core_B",
            "state:sync",
            &payload.to_string(),
            "2025-01-02T03:04:05Z",
            &signature
        ));
    }

    #[test]
    fn rejects_bad_signature_stale_timestamp_and_wrong_core_key() {
        let core_key = "core_0123456789abcdef0123456789abcdef";
        let guard = CommandReplayGuard::new(SecretString::new(
            "command secret at least 32 bytes long".into(),
        ));
        let current = chrono::Utc::now().to_rfc3339();
        let base = command_envelope(
            "r2",
            core_key,
            "state:sync",
            serde_json::json!({}),
            &current,
            "00".repeat(32).as_str(),
        );
        assert_eq!(
            parse_command(&base, core_key, Some(&guard)).unwrap_err().3,
            "Invalid signature or replay"
        );
        let stale = command_envelope(
            "r3",
            core_key,
            "state:sync",
            serde_json::json!({}),
            "2020-01-01T00:00:00Z",
            "",
        );
        assert_eq!(
            parse_command(&stale, core_key, None).unwrap_err().3,
            "Invalid or expired command envelope"
        );
        let mismatch = command_envelope(
            "r4",
            "core_other0123456789abcdef0123456789",
            "state:sync",
            serde_json::json!({}),
            &current,
            "",
        );
        assert_eq!(
            parse_command(&mismatch, core_key, None).unwrap_err().3,
            "Core key mismatch"
        );
    }

    #[test]
    fn unsigned_commands_fail_closed_when_key_is_missing_or_configured() {
        let key = "core_0123456789abcdef0123456789abcdef";
        let envelope = command_envelope(
            "r5",
            key,
            "state:sync",
            serde_json::json!({}),
            &chrono::Utc::now().to_rfc3339(),
            "",
        );
        assert_eq!(
            parse_command(&envelope, key, None).unwrap_err().3,
            "Cloud command signing key is not configured"
        );
        let guard = CommandReplayGuard::new(SecretString::new(
            "configured command key at least 32 bytes long".into(),
        ));
        assert_eq!(
            parse_command(&envelope, key, Some(&guard)).unwrap_err().3,
            "Invalid signature or replay"
        );
    }

    #[test]
    fn telemetry_coalescing_is_bounded_and_replaces_stale_values() {
        let mut queue = TelemetryCoalescer::new(2);
        queue.push("a".into(), serde_json::json!({"v":1}));
        queue.push("a".into(), serde_json::json!({"v":2}));
        queue.push("b".into(), serde_json::json!({"v":3}));
        queue.push("c".into(), serde_json::json!({"v":4}));
        assert_eq!(queue.dropped(), 1);
        assert_eq!(queue.drain_batch(1), vec![serde_json::json!({"v":3})]);
        assert_eq!(queue.drain_batch(10), vec![serde_json::json!({"v":4})]);
    }

    #[test]
    fn telemetry_batches_preserve_order_and_obey_packet_and_byte_caps() {
        let key = "core_0123456789abcdef0123456789abcdef";
        let packets: Vec<_> = (0..34).map(|seq| serde_json::json!({"seq":seq})).collect();
        let batches = telemetry_batch_payloads(key, packets);
        assert_eq!(batches.len(), 3);
        let mut sequences = Vec::new();
        for bytes in batches {
            assert!(bytes.len() <= TELEMETRY_MAX_BATCH_BYTES);
            let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(body["coreKey"], key);
            assert!(body["sentAtIso"].as_str().is_some());
            let packets = body["packets"].as_array().unwrap();
            assert!(packets.len() <= TELEMETRY_MAX_BATCH_PACKETS);
            sequences.extend(packets.iter().map(|packet| packet["seq"].as_u64().unwrap()));
        }
        assert_eq!(sequences, (0..34).collect::<Vec<_>>());
    }

    #[test]
    fn telemetry_batch_byte_cap_splits_large_payloads() {
        let key = "core_0123456789abcdef0123456789abcdef";
        let large = serde_json::json!({"data":"x".repeat(600_000)});
        let batches = telemetry_batch_payloads(key, vec![large.clone(), large.clone(), large]);
        assert_eq!(batches.len(), 3);
        assert!(batches
            .iter()
            .all(|batch| batch.len() <= TELEMETRY_MAX_BATCH_BYTES));
    }

    #[test]
    fn telemetry_coalescing_time_is_bounded() {
        assert_eq!(
            bounded_coalesce_interval(Duration::ZERO),
            Duration::from_millis(10)
        );
        assert_eq!(
            bounded_coalesce_interval(Duration::from_secs(60)),
            Duration::from_secs(5)
        );
    }

    #[test]
    fn telemetry_try_send_reports_full_queue_and_counts_drop() {
        let (tx, _rx) = mpsc::channel(1);
        let sender = TelemetrySender {
            tx,
            dropped: Arc::new(AtomicU64::new(0)),
        };
        sender
            .try_send("mqtt:a".into(), serde_json::json!({"n":1}))
            .unwrap();
        assert_eq!(
            sender.try_send("mqtt:b".into(), serde_json::json!({"n":2})),
            Err(TelemetrySendError::Full)
        );
        assert_eq!(sender.dropped_packets(), 1);
    }

    #[tokio::test]
    async fn telemetry_publisher_cancellation_discards_buffered_packets_promptly() {
        let settings = BrokerSettings {
            host: "127.0.0.1".into(),
            port: 1,
            tls: false,
            client_id: "telemetry-cancel-test".into(),
            websocket_path: None,
        };
        let (client, _event_loop) = client(
            &settings,
            None,
            None,
            "core_0123456789abcdef0123456789abcdef",
        );
        let stop = CancellationToken::new();
        let sender = start_telemetry_publisher(
            client,
            "core_0123456789abcdef0123456789abcdef".into(),
            stop.clone(),
            1,
            Duration::from_secs(5),
        );
        sender
            .send("test".into(), serde_json::json!({"value":1}))
            .await
            .unwrap();
        stop.cancel();
        tokio::time::timeout(Duration::from_secs(1), async {
            while sender.dropped_packets() == 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("publisher should account for buffered telemetry on cancellation");
    }

    #[tokio::test]
    async fn core_event_loop_cancellation_stops_without_waiting_for_reconnect() {
        let settings = BrokerSettings {
            host: "127.0.0.1".into(),
            port: 1,
            tls: false,
            client_id: "mqtt-cancel-test".into(),
            websocket_path: None,
        };
        let (client, event_loop) = client(
            &settings,
            None,
            None,
            "core_0123456789abcdef0123456789abcdef",
        );
        let stop = CancellationToken::new();
        stop.cancel();
        let run = run_core_event_loop(
            event_loop,
            client,
            stop,
            "core_0123456789abcdef0123456789abcdef".into(),
            "test core".into(),
            None,
        );
        tokio::time::timeout(Duration::from_secs(1), run)
            .await
            .expect("cancelled event loop should stop promptly");
    }
}
