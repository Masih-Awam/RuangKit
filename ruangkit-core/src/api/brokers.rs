use crate::AppState;
use axum::{
    extract::{OriginalUri, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};

use super::util::{now_iso, problem};

use super::zigbee::valid_zigbee_base_topic;
pub(crate) async fn configure(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    Json(body): Json<Value>,
) -> Response {
    let broker = body
        .get("brokerUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if broker.is_empty() || !(broker.starts_with("mqtt://") || broker.starts_with("mqtts://")) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Valid MQTT broker URL required"})),
        )
            .into_response();
    }
    let Ok(parsed_broker) = reqwest::Url::parse(broker) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Valid MQTT broker URL required"})),
        )
            .into_response();
    };
    if parsed_broker.host_str().is_none()
        || !matches!(parsed_broker.scheme(), "mqtt" | "mqtts")
        || !parsed_broker.username().is_empty()
        || parsed_broker.password().is_some()
    {
        return (StatusCode::BAD_REQUEST, Json(
            json!({"ok":false,"error":"MQTT broker URL must contain a host and no embedded credentials"}),
        )).into_response();
    }
    let username = body.get("username").and_then(Value::as_str).unwrap_or("");
    let password = body.get("password").and_then(Value::as_str).unwrap_or("");
    let encrypted_username = match state.secrets.encrypt(username) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"ok":false,"error":"Could not protect MQTT credentials"})),
            )
                .into_response()
        }
    };
    let encrypted_password = match state.secrets.encrypt(password) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"ok":false,"error":"Could not protect MQTT credentials"})),
            )
                .into_response()
        }
    };
    let now = now_iso();
    let db = state.db.lock().await;
    let is_zigbee = uri.path().contains("zigbee");
    let topic = body
        .get("baseTopic")
        .and_then(Value::as_str)
        .unwrap_or("zigbee2mqtt");
    if is_zigbee && !valid_zigbee_base_topic(topic) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Invalid or reserved Zigbee base topic"})),
        )
            .into_response();
    }
    let persist_result = if is_zigbee {
        db.execute("INSERT INTO zigbee_config(id,broker_url,username,password,base_topic,updated_at) VALUES('default',?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET username=CASE WHEN excluded.broker_url != zigbee_config.broker_url THEN excluded.username WHEN excluded.username!='' THEN excluded.username ELSE zigbee_config.username END,password=CASE WHEN excluded.broker_url != zigbee_config.broker_url THEN excluded.password WHEN excluded.password!='' THEN excluded.password ELSE zigbee_config.password END,broker_url=excluded.broker_url,base_topic=excluded.base_topic,updated_at=excluded.updated_at",rusqlite::params![broker,encrypted_username,encrypted_password,topic,now])
    } else {
        db.execute("INSERT INTO mqtt_config(id,broker_url,username,password,updated_at) VALUES('default',?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET username=CASE WHEN excluded.broker_url != mqtt_config.broker_url THEN excluded.username WHEN excluded.username!='' THEN excluded.username ELSE mqtt_config.username END,password=CASE WHEN excluded.broker_url != mqtt_config.broker_url THEN excluded.password WHEN excluded.password!='' THEN excluded.password ELSE mqtt_config.password END,broker_url=excluded.broker_url,updated_at=excluded.updated_at",rusqlite::params![broker,encrypted_username,encrypted_password,now])
    };
    if persist_result.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"ok":false,"error":"Could not persist broker configuration"})),
        )
            .into_response();
    }
    drop(db);
    let zigbee_filter = if is_zigbee {
        body.get("baseTopic")
            .and_then(Value::as_str)
            .unwrap_or("zigbee2mqtt")
            .to_owned()
            + "/#"
    } else {
        "#".to_owned()
    };
    if let Err(error) = start_local_telemetry(&state, is_zigbee, &zigbee_filter).await {
        return problem(StatusCode::BAD_GATEWAY, "Broker unavailable", &error, "");
    }
    if is_zigbee {
        Json(
            json!({"ok":true,"zigbeeStatus":{"status":"connecting","brokerUrl":broker,"baseTopic":body.get("baseTopic").and_then(Value::as_str).unwrap_or("zigbee2mqtt")}}),
        ).into_response()
    } else {
        Json(
            json!({"ok":true,"mqttStatus":{"status":"connecting","brokerUrl":broker,"usernameSet":!username.is_empty(),"protocolVersion":5,"messageCount":0,"topicsSeen":[]}}),
        ).into_response()
    }
}

#[cfg(test)]
pub(crate) use crate::runtime::sessions::restore_saved_sessions;
pub(crate) use crate::runtime::sessions::{insert_core_log, start_local_telemetry};

#[cfg(test)]
pub(crate) fn persist_zigbee_packet(
    db: &rusqlite::Connection,
    base_topic: &str,
    topic: &str,
    payload: &str,
) -> rusqlite::Result<()> {
    let Some(rest) = topic
        .strip_prefix(base_topic)
        .and_then(|rest| rest.strip_prefix('/'))
    else {
        return Ok(());
    };
    let Some(ieee) = rest
        .split('/')
        .next()
        .filter(|device| !device.is_empty() && *device != "bridge")
    else {
        return Ok(());
    };
    let parsed =
        serde_json::from_str::<Value>(payload).unwrap_or_else(|_| json!({"payloadText":payload}));
    let friendly_name = parsed
        .get("friendly_name")
        .and_then(Value::as_str)
        .unwrap_or(ieee)
        .to_owned();
    let model = parsed
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let metrics = parsed.get("values").cloned().unwrap_or(parsed);
    db.execute(
        "INSERT INTO zigbee_devices(ieee_address,friendly_name,online,metrics_json,model,updated_at) VALUES(?1,?2,1,?3,?4,?5) ON CONFLICT(ieee_address) DO UPDATE SET friendly_name=excluded.friendly_name,online=1,metrics_json=excluded.metrics_json,model=CASE WHEN excluded.model!='' THEN excluded.model ELSE zigbee_devices.model END,updated_at=excluded.updated_at",
        rusqlite::params![ieee, friendly_name, metrics.to_string(), model, now_iso()],
    )?;
    Ok(())
}

#[cfg(test)]
#[path = "../../test/api/brokers.rs"]
mod tests;
