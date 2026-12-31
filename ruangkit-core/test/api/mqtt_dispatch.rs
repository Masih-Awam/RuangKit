use super::*;
use rk_application::{CommandDispatcher, DispatchFailureKind};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

struct FakeBroker {
    url: String,
    publishes: Arc<AtomicUsize>,
    connections: Arc<AtomicUsize>,
}

async fn read_packet(stream: &mut tokio::net::TcpStream) -> std::io::Result<Option<(u8, Vec<u8>)>> {
    let mut first = [0u8; 1];
    if stream.read(&mut first).await? == 0 {
        return Ok(None);
    }
    let mut remaining = 0usize;
    let mut multiplier = 1usize;
    loop {
        let mut byte = [0u8; 1];
        stream.read_exact(&mut byte).await?;
        remaining += usize::from(byte[0] & 0x7f) * multiplier;
        if byte[0] & 0x80 == 0 {
            break;
        }
        multiplier = multiplier.saturating_mul(128);
        if multiplier > 128 * 128 * 128 || remaining > 1024 * 1024 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "oversized packet",
            ));
        }
    }
    let mut body = vec![0u8; remaining];
    stream.read_exact(&mut body).await?;
    Ok(Some((first[0], body)))
}

async fn start_broker(connack_delay: Duration, ack_publish: bool) -> FakeBroker {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let publishes = Arc::new(AtomicUsize::new(0));
    let connections = Arc::new(AtomicUsize::new(0));
    let publishes_task = publishes.clone();
    let connections_task = connections.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            connections_task.fetch_add(1, Ordering::SeqCst);
            let publishes = publishes_task.clone();
            tokio::spawn(async move {
                let Ok(Some((kind, _))) = read_packet(&mut stream).await else {
                    return;
                };
                if kind >> 4 != 1 {
                    return;
                }
                if !connack_delay.is_zero() {
                    tokio::time::sleep(connack_delay).await;
                }
                if stream.write_all(&[0x20, 0x02, 0x00, 0x00]).await.is_err() {
                    return;
                }
                loop {
                    let Ok(Some((kind, body))) = read_packet(&mut stream).await else {
                        return;
                    };
                    if kind >> 4 != 3 {
                        continue;
                    }
                    publishes.fetch_add(1, Ordering::SeqCst);
                    if !ack_publish {
                        tokio::time::sleep(Duration::from_secs(3)).await;
                        return;
                    }
                    let qos = (kind >> 1) & 0x03;
                    if qos > 0 && body.len() >= 4 {
                        let topic_len = usize::from(u16::from_be_bytes([body[0], body[1]]));
                        let id_at = 2 + topic_len;
                        if body.len() >= id_at + 2 {
                            let ack = [0x40, 0x02, body[id_at], body[id_at + 1]];
                            let _ = stream.write_all(&ack).await;
                        }
                    }
                    continue;
                }
            });
        }
    });
    FakeBroker {
        url: format!("mqtt://{address}"),
        publishes,
        connections,
    }
}

async fn configure_broker(state: &AppState, zigbee: bool, url: &str) {
    let username = state.secrets.encrypt("broker-user").unwrap();
    let password = state.secrets.encrypt("broker-pass").unwrap();
    let db = state.db.lock().await;
    if zigbee {
        db.execute(
            "INSERT OR REPLACE INTO zigbee_config(id,broker_url,username,password,base_topic,updated_at) VALUES('default',?1,?2,?3,'zigbee2mqtt','2026-01-01T00:00:00Z')",
            rusqlite::params![url, username, password],
        )
        .unwrap();
    } else {
        db.execute(
            "INSERT OR REPLACE INTO mqtt_config(id,broker_url,username,password,updated_at) VALUES('default',?1,?2,?3,'2026-01-01T00:00:00Z')",
            rusqlite::params![url, username, password],
        )
        .unwrap();
    }
}

fn deadline_in(ms: i64) -> String {
    (chrono::Utc::now() + chrono::Duration::milliseconds(ms))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn binding_for(adapter: &str) -> rk_application::DispatchBinding {
    match adapter {
        "zigbee" => rk_application::DispatchBinding {
            adapter: "zigbee".into(),
            native_id: "0x1".into(),
            mapping: json!({"property": "state"}),
        },
        _ => rk_application::DispatchBinding {
            adapter: "generic_mqtt".into(),
            native_id: "gen-1".into(),
            mapping: json!({"commandTopic": "home/test/set"}),
        },
    }
}

fn power_capability() -> crate::domain::Capability {
    crate::domain::Capability::simple(
        "power",
        crate::domain::CapabilityKind::Property,
        crate::domain::CapabilityAccess::ReadWrite,
        crate::domain::ValueType::Boolean,
    )
}

#[tokio::test]
async fn mqtt_dispatch_deadline_during_connack_sends_zero_publish_for_both_adapters() {
    for adapter in ["zigbee", "generic_mqtt"] {
        let state = test_state();
        let broker = start_broker(Duration::from_millis(500), true).await;
        configure_broker(&state, adapter == "zigbee", &broker.url).await;
        let failure = CommandDispatcher::dispatch(
            &state,
            &binding_for(adapter),
            "d_mqtt_deadline",
            &power_capability(),
            &json!(true),
            &deadline_in(180),
        )
        .await
        .unwrap_err();
        assert_eq!(failure.kind, DispatchFailureKind::NotSent, "{adapter}");
        assert_eq!(failure.code, "MQTT_DEADLINE_EXPIRED", "{adapter}");
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(broker.connections.load(Ordering::SeqCst), 1, "{adapter}");
        assert_eq!(broker.publishes.load(Ordering::SeqCst), 0, "{adapter}");
        state.shutdown_workers().await;
    }
}

#[tokio::test]
async fn mqtt_dispatch_deadline_after_publish_is_conservative_unknown_without_replay() {
    for adapter in ["zigbee", "generic_mqtt"] {
        let state = test_state();
        let broker = start_broker(Duration::ZERO, false).await;
        configure_broker(&state, adapter == "zigbee", &broker.url).await;
        let failure = CommandDispatcher::dispatch(
            &state,
            &binding_for(adapter),
            "d_mqtt_unknown",
            &power_capability(),
            &json!(true),
            &deadline_in(600),
        )
        .await
        .unwrap_err();
        assert_eq!(
            failure.kind,
            DispatchFailureKind::UnknownOutcome,
            "{adapter}"
        );
        assert_eq!(failure.code, "MQTT_UNKNOWN_OUTCOME", "{adapter}");
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(broker.connections.load(Ordering::SeqCst), 1, "{adapter}");
        assert_eq!(broker.publishes.load(Ordering::SeqCst), 1, "{adapter}");
        state.shutdown_workers().await;
    }
}

#[tokio::test]
async fn raw_admin_publish_default_contract_still_completes_without_expiry() {
    let state = test_state();
    let broker = start_broker(Duration::ZERO, true).await;
    configure_broker(&state, false, &broker.url).await;
    crate::runtime::adapters::publish_configured_mqtt(
        &state,
        false,
        "home/admin/set",
        json!({"ok": true}),
    )
    .await
    .unwrap();
    assert_eq!(broker.publishes.load(Ordering::SeqCst), 1);
    state.shutdown_workers().await;
}
