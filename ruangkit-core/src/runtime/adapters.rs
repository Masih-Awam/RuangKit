//! Adapter configuration lookup, decryption, publish and registry resync
//! services used by API, command dispatch and session restore. These helpers
//! live outside the HTTP delivery layer.

use crate::AppState;
use secrecy::SecretString;
use serde_json::{json, Value};

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub(crate) async fn resync_registry_and_emit(state: &AppState) {
    let ids = {
        let db = state.db.lock().await;
        let _ = crate::registry::sync_legacy_devices(&db, &state.core_id);
        crate::registry::active_device_ids(&db).unwrap_or_default()
    };
    for id in ids.into_iter().take(1000) {
        let _ = state.events.send(crate::domain::CanonicalEvent {
            event_type: "device_updated".into(),
            core_id: state.core_id.clone(),
            device_id: id,
            payload: json!({"resyncedAt": now_iso()}),
            timestamp: now_iso(),
        });
    }
}

#[cfg(test)]
static TEST_CLOUD_BASE: std::sync::OnceLock<std::sync::Mutex<Option<String>>> =
    std::sync::OnceLock::new();

#[cfg(test)]
pub(crate) fn set_test_cloud_base(base_url: Option<String>) {
    let slot = TEST_CLOUD_BASE.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = base_url;
    }
}

#[cfg(test)]
fn test_cloud_base() -> Option<String> {
    TEST_CLOUD_BASE
        .get()
        .and_then(|slot| slot.lock().ok().and_then(|guard| guard.clone()))
}

pub(crate) async fn tuya_cloud_client(
    state: &AppState,
) -> Result<(crate::tuya_cloud::TuyaCloudClient, String, String), String> {
    let row = {
        let db = state.db.lock().await;
        db.query_row(
            "SELECT region,client_id,client_secret,uid FROM tuya_cloud_config WHERE id='default'",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .map_err(|_| "Tuya Cloud credentials are not configured".to_owned())?
    };
    let secret = state
        .secrets
        .decrypt(&row.2)
        .map_err(|_| "Tuya Cloud credential cannot be decrypted".to_owned())?;
    #[cfg(test)]
    let loopback = test_cloud_base();
    #[cfg(not(test))]
    let loopback: Option<String> = None;
    let client = match loopback {
        Some(base_url) => crate::tuya_cloud::TuyaCloudClient::with_loopback_base_url(
            row.1,
            SecretString::new(secret.into()),
            base_url,
        ),
        None => {
            crate::tuya_cloud::TuyaCloudClient::new(&row.0, row.1, SecretString::new(secret.into()))
        }
    }
    .map_err(|_| "Tuya Cloud region or credentials are invalid".to_owned())?;
    Ok((client, row.3, row.0))
}

#[derive(Clone, Debug)]
pub(crate) struct PublishFailure {
    pub code: &'static str,
    pub stage: &'static str,
    pub message: String,
    pub unknown: bool,
}

impl PublishFailure {
    fn not_sent(code: &'static str, stage: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            stage,
            message: message.into(),
            unknown: false,
        }
    }

    fn unknown(code: &'static str, stage: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            stage,
            message: message.into(),
            unknown: true,
        }
    }
}

pub(crate) async fn publish_configured_mqtt(
    state: &AppState,
    zigbee: bool,
    topic: &str,
    payload: Value,
) -> Result<(), String> {
    publish_configured_mqtt_until(state, zigbee, topic, payload, None)
        .await
        .map_err(|error| error.message)
}

pub(crate) async fn publish_configured_mqtt_until(
    state: &AppState,
    zigbee: bool,
    topic: &str,
    payload: Value,
    deadline: Option<tokio::time::Instant>,
) -> Result<(), PublishFailure> {
    let deadline =
        deadline.unwrap_or_else(|| tokio::time::Instant::now() + std::time::Duration::from_secs(5));
    if tokio::time::Instant::now() >= deadline {
        return Err(PublishFailure::not_sent(
            "MQTT_DEADLINE_EXPIRED",
            "connect",
            "MQTT publish deadline elapsed before admission",
        ));
    }
    let table = if zigbee {
        "zigbee_config"
    } else {
        "mqtt_config"
    };
    let row = match tokio::time::timeout_at(deadline, async {
        let db = state.db.lock().await;
        db.query_row(
            &format!("SELECT broker_url,username,password FROM {table} WHERE id='default'"),
            [],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .map_err(|_| "MQTT broker is not configured".to_owned())
    })
    .await
    {
        Err(_) => {
            return Err(PublishFailure::not_sent(
                "MQTT_DEADLINE_EXPIRED",
                "adapter_config",
                "MQTT publish deadline elapsed while loading adapter configuration",
            ))
        }
        Ok(Err(error)) => {
            return Err(PublishFailure::not_sent(
                "MQTT_CONFIG_INVALID",
                "adapter_config",
                error,
            ))
        }
        Ok(Ok(row)) => row,
    };
    let username = state.secrets.decrypt(&row.1).map_err(|_| {
        PublishFailure::not_sent(
            "MQTT_CONFIG_INVALID",
            "adapter_config",
            "MQTT credentials cannot be decrypted",
        )
    })?;
    let password = state.secrets.decrypt(&row.2).map_err(|_| {
        PublishFailure::not_sent(
            "MQTT_CONFIG_INVALID",
            "adapter_config",
            "MQTT credentials cannot be decrypted",
        )
    })?;
    let parsed = reqwest::Url::parse(&row.0).map_err(|_| {
        PublishFailure::not_sent(
            "MQTT_CONFIG_INVALID",
            "adapter_config",
            "MQTT broker URL is invalid",
        )
    })?;
    if !matches!(parsed.scheme(), "mqtt" | "mqtts") {
        return Err(PublishFailure::not_sent(
            "MQTT_CONFIG_INVALID",
            "adapter_config",
            "MQTT broker must use mqtt:// or mqtts://",
        ));
    }
    let host = parsed.host_str().ok_or_else(|| {
        PublishFailure::not_sent(
            "MQTT_CONFIG_INVALID",
            "adapter_config",
            "MQTT broker host is missing",
        )
    })?;
    let settings = crate::mqtt::BrokerSettings {
        host: host.to_owned(),
        port: parsed.port().unwrap_or(if parsed.scheme() == "mqtts" {
            8883
        } else {
            1883
        }),
        tls: parsed.scheme() == "mqtts",
        websocket_path: None,
        client_id: format!("ruangkit-pub-{}", uuid::Uuid::new_v4()),
    };
    let (client, mut event_loop) = local_mqtt_client(&settings, &username, &password);
    let payload = if payload.is_string() {
        payload.as_str().unwrap_or_default().as_bytes().to_vec()
    } else {
        payload.to_string().into_bytes()
    };
    if payload.len() > 64 * 1024 {
        return Err(PublishFailure::not_sent(
            "MQTT_CONFIG_INVALID",
            "adapter_config",
            "MQTT payload exceeds 64 KiB",
        ));
    }
    if tokio::time::Instant::now() >= deadline {
        return Err(PublishFailure::not_sent(
            "MQTT_DEADLINE_EXPIRED",
            "connect",
            "MQTT publish deadline elapsed before connecting",
        ));
    }
    let mut published = false;
    loop {
        if tokio::time::Instant::now() >= deadline {
            return Err(if published {
                PublishFailure::unknown(
                    "MQTT_UNKNOWN_OUTCOME",
                    "publish",
                    "MQTT publish acknowledgement deadline elapsed after the PUBLISH was enqueued",
                )
            } else {
                PublishFailure::not_sent(
                    "MQTT_DEADLINE_EXPIRED",
                    "connect",
                    "MQTT publish deadline elapsed before PUBLISH was sent",
                )
            });
        }
        let event = match tokio::time::timeout_at(deadline, event_loop.poll()).await {
            Err(_) => {
                return Err(if published {
                    PublishFailure::unknown(
                        "MQTT_UNKNOWN_OUTCOME",
                        "publish",
                        "MQTT publish acknowledgement deadline elapsed after the PUBLISH was enqueued",
                    )
                } else {
                    PublishFailure::not_sent(
                        "MQTT_DEADLINE_EXPIRED",
                        "connect",
                        "MQTT publish deadline elapsed before PUBLISH was sent",
                    )
                })
            }
            Ok(Err(_)) => {
                return Err(if published {
                    PublishFailure::unknown(
                        "MQTT_UNKNOWN_OUTCOME",
                        "publish",
                        "MQTT connection closed after PUBLISH without acknowledgement",
                    )
                } else {
                    PublishFailure::not_sent(
                        "MQTT_CONNECTION_FAILED",
                        "connect",
                        "MQTT broker connection failed before PUBLISH was sent",
                    )
                })
            }
            Ok(Ok(event)) => event,
        };
        match event {
            rumqttc::Event::Incoming(rumqttc::Incoming::ConnAck(_)) if !published => {
                if tokio::time::Instant::now() >= deadline {
                    return Err(PublishFailure::not_sent(
                        "MQTT_DEADLINE_EXPIRED",
                        "connect",
                        "MQTT publish deadline elapsed after ConnAck before PUBLISH was sent",
                    ));
                }
                client
                    .publish(topic, rumqttc::QoS::AtLeastOnce, false, payload.clone())
                    .await
                    .map_err(|_| {
                        PublishFailure::unknown(
                            "MQTT_UNKNOWN_OUTCOME",
                            "publish",
                            "MQTT PUBLISH could not be confirmed as enqueued",
                        )
                    })?;
                published = true;
            }
            rumqttc::Event::Incoming(rumqttc::Incoming::PubAck(_)) if published => return Ok(()),
            _ => {}
        }
    }
}

pub(crate) fn local_mqtt_client(
    settings: &crate::mqtt::BrokerSettings,
    username: &str,
    password: &str,
) -> (rumqttc::AsyncClient, rumqttc::EventLoop) {
    let mut options = rumqttc::MqttOptions::new(&settings.client_id, &settings.host, settings.port);
    if !username.is_empty() {
        options.set_credentials(username, password);
    }
    if settings.tls {
        options.set_transport(rumqttc::Transport::Tls(rumqttc::TlsConfiguration::default()));
    }
    options.set_keep_alive(std::time::Duration::from_secs(30));
    rumqttc::AsyncClient::new(options, 128)
}

pub(crate) async fn zigbee_base_topic(state: &AppState) -> Result<String, String> {
    let db = state.db.lock().await;
    db.query_row(
        "SELECT base_topic FROM zigbee_config WHERE id='default'",
        [],
        |row| row.get(0),
    )
    .map_err(|_| "Zigbee coordinator is not configured".to_owned())
}

pub(crate) fn valid_zigbee_base_topic(topic: &str) -> bool {
    !topic.is_empty()
        && topic.len() <= 128
        && topic.split('/').all(|part| {
            !part.is_empty()
                && !matches!(part, "bridge" | "request" | "response")
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
        })
}
