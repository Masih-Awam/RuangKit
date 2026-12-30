use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};

use super::util::unsupported;
pub(crate) use crate::runtime::adapters::{
    publish_configured_mqtt, valid_zigbee_base_topic, zigbee_base_topic,
};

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
