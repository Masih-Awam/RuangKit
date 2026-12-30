//! Adapter configuration lookup, decryption, publish and registry resync
//! services used by API, command dispatch and session restore. These helpers
//! live outside the HTTP delivery layer.

use crate::AppState;
use rusqlite::OptionalExtension;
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
    let client =
        crate::tuya_cloud::TuyaCloudClient::new(&row.0, row.1, SecretString::new(secret.into()))
            .map_err(|_| "Tuya Cloud region or credentials are invalid".to_owned())?;
    Ok((client, row.3, row.0))
}

pub(crate) async fn publish_configured_mqtt(
    state: &AppState,
    zigbee: bool,
    topic: &str,
    payload: Value,
) -> Result<(), String> {
    let table = if zigbee {
        "zigbee_config"
    } else {
        "mqtt_config"
    };
    let row = {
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
        .map_err(|_| "MQTT broker is not configured".to_owned())?
    };
    let username = state
        .secrets
        .decrypt(&row.1)
        .map_err(|_| "MQTT credentials cannot be decrypted".to_owned())?;
    let password = state
        .secrets
        .decrypt(&row.2)
        .map_err(|_| "MQTT credentials cannot be decrypted".to_owned())?;
    let parsed =
        reqwest::Url::parse(&row.0).map_err(|_| "MQTT broker URL is invalid".to_owned())?;
    if !matches!(parsed.scheme(), "mqtt" | "mqtts") {
        return Err("MQTT broker must use mqtt:// or mqtts://".into());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "MQTT broker host is missing".to_owned())?;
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
        return Err("MQTT payload exceeds 64 KiB".into());
    }
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        let mut published = false;
        loop {
            match event_loop
                .poll()
                .await
                .map_err(|_| "MQTT broker connection failed".to_owned())?
            {
                rumqttc::Event::Incoming(rumqttc::Incoming::ConnAck(_)) if !published => {
                    client
                        .publish(topic, rumqttc::QoS::AtLeastOnce, false, payload.clone())
                        .await
                        .map_err(|_| "MQTT publish failed".to_owned())?;
                    published = true;
                }
                rumqttc::Event::Incoming(rumqttc::Incoming::PubAck(_)) if published => {
                    return Ok(())
                }
                _ => {}
            }
        }
    })
    .await
    .map_err(|_| "MQTT connection timed out".to_owned())?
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

pub(crate) async fn read_tuya_local_config(
    state: &AppState,
    native_id: &str,
) -> Result<Option<(String, String, String)>, String> {
    let db = state.db.lock().await;
    db.query_row(
        "SELECT local_key,ip,version FROM tuya_local_devices WHERE device_id=?1",
        [native_id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        },
    )
    .optional()
    .map_err(|_| "Could not load Tuya Local device".to_owned())
}
