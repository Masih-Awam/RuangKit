use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};

use super::util::unsupported;

pub(crate) async fn permit_join(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Response {
    let seconds = body.get("seconds").and_then(Value::as_i64).unwrap_or(-1);
    if !(0..=254).contains(&seconds) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"seconds must be between 0 and 254"})),
        )
            .into_response();
    }
    let base = match zigbee_base_topic(&state).await {
        Ok(base) => base,
        Err(message) => return unsupported(&message).into_response(),
    };
    match publish_configured_mqtt(
        &state,
        true,
        &format!("{base}/bridge/request/permit_join"),
        json!({"time":seconds}),
    )
    .await
    {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(message) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({"ok":false,"error":message})),
        )
            .into_response(),
    }
}
pub(crate) async fn mqtt_publish(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Response {
    let topic = body.get("topic").and_then(Value::as_str).unwrap_or("");
    if topic.is_empty() || topic.contains('#') || topic.contains('+') || topic.contains('\0') {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Invalid MQTT topic"})),
        )
            .into_response();
    }
    let payload = body.get("payload").cloned().unwrap_or(Value::Null);
    match publish_configured_mqtt(&state, false, topic, payload).await {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(message) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({"ok":false,"error":message})),
        )
            .into_response(),
    }
}
pub(crate) async fn zigbee_command(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Response {
    let device = body.get("device").and_then(Value::as_str).unwrap_or("");
    if device.is_empty()
        || device.contains('#')
        || device.contains('+')
        || device
            .split('/')
            .any(|part| matches!(part, "bridge" | "request" | "response"))
        || device.split('/').any(|s| s == "..")
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Invalid Zigbee device/topic"})),
        )
            .into_response();
    }
    let base = match zigbee_base_topic(&state).await {
        Ok(base) => base,
        Err(message) => return unsupported(&message).into_response(),
    };
    let payload = body.get("payload").cloned().unwrap_or(Value::Null);
    match publish_configured_mqtt(&state, true, &format!("{base}/{device}/set"), payload).await {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(message) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({"ok":false,"error":message})),
        )
            .into_response(),
    }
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
