use hmac::{Hmac, Mac};
use rumqttc::{
    AsyncClient, Event, EventLoop, Incoming, LastWill, MqttOptions, QoS, TlsConfiguration,
    Transport,
};
use secrecy::{ExposeSecret, SecretString};
use sha2::Sha256;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Debug)]
pub struct BrokerSettings {
    pub host: String,
    pub port: u16,
    pub tls: bool,
    pub client_id: String,
}

pub struct CloudMqttSession {
    pub client: AsyncClient,
    pub stop: CancellationToken,
}

pub fn parse_cloud_broker(url: &str) -> Result<BrokerSettings, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "invalid broker URL")?;
    if parsed.scheme() != "mqtts" && parsed.scheme() != "wss" {
        return Err("cloud broker requires TLS (mqtts:// or wss://)".into());
    }
    let host = parsed.host_str().ok_or("missing broker host")?.to_owned();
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
    })
}

pub async fn validate_public_broker(settings: &BrokerSettings) -> Result<(), String> {
    let addresses: Vec<_> = tokio::net::lookup_host((settings.host.as_str(), settings.port))
        .await
        .map_err(|_| "broker host lookup failed")?
        .collect();
    if addresses.is_empty() || addresses.iter().any(|address| !public_ip(address.ip())) {
        return Err("broker DNS must resolve only to public addresses".into());
    }
    Ok(())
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
    let mut options = MqttOptions::new(&settings.client_id, &settings.host, settings.port);
    if let Some(user) = username {
        options.set_credentials(user, password.unwrap_or(""));
    }
    if settings.tls {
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
    AsyncClient::new(options, 512)
}

pub async fn run_core_event_loop(
    mut event_loop: EventLoop,
    client: AsyncClient,
    stop: CancellationToken,
    core_key: String,
    core_name: String,
    command_key: Option<SecretString>,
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
                    if let Ok(value)=serde_json::from_slice::<serde_json::Value>(&packet.payload) {
                        let request_id=value.get("requestId").and_then(serde_json::Value::as_str).unwrap_or("");
                        let action=value.get("action").and_then(serde_json::Value::as_str).unwrap_or("");
                        let sent_at=value.get("sentAtIso").and_then(serde_json::Value::as_str).unwrap_or("");
                        let canonical=value.get("payload").cloned().unwrap_or(serde_json::Value::Null).to_string();
                        let signature=value.get("signature").and_then(serde_json::Value::as_str).unwrap_or("");
                        let verified=if let Some(guard)=replay_guard.as_ref(){guard.verify_and_mark(request_id,action,&canonical,sent_at,signature)}else{true};
                        let supported=action=="state:sync";
                        let ack=serde_json::json!({"requestId":request_id,"coreKey":core_key,"action":action,"ok":verified&&supported,"error":if !verified{"Invalid signature or replay"}else if !supported{"Command handler is not configured"}else{""},"traceId":"--------","timestamp":chrono::Utc::now().to_rfc3339()}).to_string();
                        let _=client.publish(topics[3].clone(),QoS::AtLeastOnce,false,ack).await;
                    }
                }
                Ok(_)=>{},
                Err(_)=>{tokio::select!{_=stop.cancelled()=>break,_=tokio::time::sleep(backoff)=>{}};backoff=(backoff*2).min(Duration::from_secs(30));}
            }
        }
    }
    let _ = client.disconnect().await;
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
        action: &str,
        canonical_payload: &str,
        sent_at: &str,
    ) -> String {
        let message = format!("{request_id}\n{action}\n{canonical_payload}\n{sent_at}");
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
        action: &str,
        canonical_payload: &str,
        sent_at: &str,
        signature: &str,
    ) -> bool {
        if request_id.is_empty()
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
        let message = format!("{request_id}\n{action}\n{canonical_payload}\n{sent_at}");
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
    if value.len() != 64 {
        return None;
    }
    (0..value.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&value[index..index + 2], 16).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cloud_mqtt_rejects_plaintext_and_private_targets() {
        assert!(parse_cloud_broker("mqtt://broker.example:1883").is_err());
        assert!(parse_cloud_broker("mqtts://127.0.0.1:8883").is_err());
        assert!(parse_cloud_broker("mqtts://broker.example:8883").is_ok());
    }

    #[test]
    fn topics_keep_contract_and_signed_commands_reject_replay() {
        let topics = core_topics("core_0123456789abcdef0123456789abcdef").unwrap();
        assert_eq!(
            topics[0],
            "ruangkit/v1/cores/core_0123456789abcdef0123456789abcdef/state"
        );
        let guard = CommandReplayGuard::new(SecretString::new("test command key".into()));
        let sent_at = chrono::Utc::now().to_rfc3339();
        let signature = guard.sign(
            "request-1",
            "mqtt:publish",
            "{\"topic\":\"sensors/a\"}",
            &sent_at,
        );
        assert!(guard.verify_and_mark(
            "request-1",
            "mqtt:publish",
            "{\"topic\":\"sensors/a\"}",
            &sent_at,
            &signature
        ));
        assert!(!guard.verify_and_mark(
            "request-1",
            "mqtt:publish",
            "{\"topic\":\"sensors/a\"}",
            &sent_at,
            &signature
        ));
        assert!(!guard.verify_and_mark(
            "request-2",
            "mqtt:publish",
            "{}",
            "2026-01-01T00:00:00Z",
            "bad"
        ));
    }
}
