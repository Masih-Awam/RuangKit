use crate::domain::{
    CommandRequest, CommandView, DeviceStateView, DeviceView, CONTRACT_SCHEMA_VERSION,
};
use crate::registry::{self};
use crate::AppState;
use axum::{
    extract::rejection::JsonRejection,
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Extension, Json,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use utoipa::ToSchema;

use super::auth::{AuthContext, TraceContext};
use super::util::problem;

#[derive(Clone, Debug, serde::Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeviceListResponse {
    pub schema_version: u32,
    pub core_id: String,
    pub devices: Vec<DeviceView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, serde::Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct CapabilitiesResponse {
    pub schema_version: u32,
    pub capabilities: Vec<Value>,
}

pub(super) fn trace_of(extension: &TraceContext) -> &str {
    &extension.traceparent
}

pub(super) fn json_body<T>(
    body: Result<Json<T>, JsonRejection>,
    trace: &str,
) -> Result<T, Response> {
    match body {
        Ok(Json(value)) => Ok(value),
        Err(rejection) => {
            let status = rejection.status();
            let (code, title, detail) = if status == StatusCode::UNSUPPORTED_MEDIA_TYPE {
                (
                    StatusCode::UNSUPPORTED_MEDIA_TYPE,
                    "Unsupported Media Type",
                    "Content-Type must be application/json.",
                )
            } else {
                (
                    StatusCode::BAD_REQUEST,
                    "Malformed JSON request",
                    "Request body must be valid JSON matching the documented schema.",
                )
            };
            Err(problem(code, title, detail, trace))
        }
    }
}

fn valid_filter(value: &str) -> bool {
    !value.is_empty() && value.len() <= 64 && !value.chars().any(char::is_control)
}

pub(super) async fn list_devices(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
    Extension(_auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
) -> Response {
    let allowed = ["limit", "cursor", "adapter", "type", "availability"];
    if query.keys().any(|key| !allowed.contains(&key.as_str())) {
        return problem(
            StatusCode::BAD_REQUEST,
            "Invalid query",
            "Only limit, cursor, adapter, type and availability filters are supported.",
            trace_of(&trace),
        );
    }
    let limit = match query.get("limit") {
        None => 50usize,
        Some(value) => match value.parse::<usize>() {
            Ok(limit) if (1..=200).contains(&limit) => limit,
            _ => {
                return problem(
                    StatusCode::BAD_REQUEST,
                    "Invalid query",
                    "limit must be an integer between 1 and 200.",
                    trace_of(&trace),
                )
            }
        },
    };
    if let Some(cursor) = query.get("cursor") {
        if !crate::domain::valid_device_id(cursor) {
            return problem(
                StatusCode::BAD_REQUEST,
                "Invalid query",
                "cursor must be a valid device ID.",
                trace_of(&trace),
            );
        }
    }
    for key in ["adapter", "type", "availability"] {
        if let Some(value) = query.get(key) {
            if !valid_filter(value) {
                return problem(
                    StatusCode::BAD_REQUEST,
                    "Invalid query",
                    "Invalid filter value.",
                    trace_of(&trace),
                );
            }
        }
    }
    if let Some(availability) = query.get("availability") {
        if !matches!(
            availability.as_str(),
            "online" | "offline" | "unknown" | "stale"
        ) {
            return problem(
                StatusCode::BAD_REQUEST,
                "Invalid query",
                "availability must be online, offline, unknown or stale.",
                trace_of(&trace),
            );
        }
    }
    let db = state.db.lock().await;
    match registry::list_devices(
        &db,
        &state.core_id,
        query.get("adapter").map(String::as_str),
        query.get("type").map(String::as_str),
        query.get("availability").map(String::as_str),
        query.get("cursor").map(String::as_str),
        limit,
    ) {
        Ok((devices, next_cursor)) => Json(DeviceListResponse {
            schema_version: CONTRACT_SCHEMA_VERSION,
            core_id: state.core_id.clone(),
            devices,
            next_cursor,
        })
        .into_response(),
        Err(_) => problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            "Could not list the device registry.",
            trace_of(&trace),
        ),
    }
}

pub(super) async fn get_device(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Extension(_auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
) -> Response {
    if !crate::domain::valid_device_id(&id) {
        return problem(
            StatusCode::BAD_REQUEST,
            "Invalid device ID",
            "Device IDs are opaque d_<hex> identifiers.",
            trace_of(&trace),
        );
    }
    let db = state.db.lock().await;
    match registry::device_view(&db, &state.core_id, &id) {
        Ok(Some(view)) => Json(view).into_response(),
        Ok(None) => problem(
            StatusCode::NOT_FOUND,
            "Device not found",
            "No active device with this ID exists.",
            trace_of(&trace),
        ),
        Err(_) => problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            "Could not read the device registry.",
            trace_of(&trace),
        ),
    }
}

pub(super) async fn get_device_state(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Extension(_auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
) -> Response {
    if !crate::domain::valid_device_id(&id) {
        return problem(
            StatusCode::BAD_REQUEST,
            "Invalid device ID",
            "Device IDs are opaque d_<hex> identifiers.",
            trace_of(&trace),
        );
    }
    let db = state.db.lock().await;
    match registry::device_state_view(&db, &state.core_id, &id) {
        Ok(Some(view)) => Json::<DeviceStateView>(view).into_response(),
        Ok(None) => problem(
            StatusCode::NOT_FOUND,
            "Device not found",
            "No active device with this ID exists.",
            trace_of(&trace),
        ),
        Err(_) => problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            "Could not read device state.",
            trace_of(&trace),
        ),
    }
}

pub(super) async fn post_device_command(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Extension(auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
    body: Result<Json<CommandRequest>, JsonRejection>,
) -> Response {
    if !crate::domain::valid_device_id(&id) {
        return problem(
            StatusCode::BAD_REQUEST,
            "Invalid device ID",
            "Device IDs are opaque d_<hex> identifiers.",
            trace_of(&trace),
        );
    }
    let request = match json_body(body, trace_of(&trace)) {
        Ok(request) => request,
        Err(response) => return response,
    };
    match crate::command::submit_command(&state, &id, &auth.principal, request).await {
        Ok(outcome) => {
            let status = if outcome.replay {
                StatusCode::OK
            } else {
                StatusCode::ACCEPTED
            };
            let mut value = serde_json::to_value(&outcome.command).unwrap_or(Value::Null);
            if outcome.replay {
                value["idempotentReplay"] = Value::Bool(true);
            }
            (status, Json(value)).into_response()
        }
        Err(error) => {
            let (status, title, message) = match error {
                crate::command::CommandError::BadRequest(message) => {
                    (StatusCode::BAD_REQUEST, "Invalid command request", message)
                }
                crate::command::CommandError::Unprocessable(message) => (
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "Unsupported capability or value",
                    message,
                ),
                crate::command::CommandError::NotFound(message) => {
                    (StatusCode::NOT_FOUND, "Device not found", message)
                }
                crate::command::CommandError::Conflict(message) => {
                    (StatusCode::CONFLICT, "Request ID conflict", message)
                }
                crate::command::CommandError::Unavailable(message) => (
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Adapter unavailable",
                    message,
                ),
            };
            problem(status, title, &message, trace_of(&trace))
        }
    }
}

pub(super) async fn get_command(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Extension(_auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
) -> Response {
    if !id.starts_with("cmd_")
        || id.len() != 36
        || !id[4..].bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return problem(
            StatusCode::BAD_REQUEST,
            "Invalid command ID",
            "Command IDs are opaque cmd_<hex> identifiers.",
            trace_of(&trace),
        );
    }
    let db = state.db.lock().await;
    let _ = registry::cleanup_expired_commands(&db);
    match registry::get_command(&db, &id) {
        Ok(Some(command)) => Json::<CommandView>(command).into_response(),
        Ok(None) => problem(
            StatusCode::NOT_FOUND,
            "Command not found",
            "No retained command with this ID exists.",
            trace_of(&trace),
        ),
        Err(_) => problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            "Could not read the command journal.",
            trace_of(&trace),
        ),
    }
}

pub(super) async fn get_capabilities(
    Extension(_auth): Extension<AuthContext>,
) -> Json<CapabilitiesResponse> {
    Json(CapabilitiesResponse {
        schema_version: CONTRACT_SCHEMA_VERSION,
        capabilities: crate::domain::capability_catalog(),
    })
}

pub(super) async fn get_adapters(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
) -> Response {
    let live_states: HashMap<String, String> = state
        .tuya_sessions
        .lock()
        .await
        .iter()
        .map(|(id, handle)| (id.clone(), handle.status().state.as_str().to_owned()))
        .collect();
    let local_status = state.local_status.lock().await.clone();
    let db = state.db.lock().await;
    let local_rows = super::tuya_local_status::local_device_rows(&db);
    let (local_state, local_health, local_configured) =
        super::tuya_local_status::local_adapter_health(&local_rows, &live_states);
    let cloud_config = registry::cloud_config_status(&db).ok().flatten();
    let count = |sql: &str| -> i64 { db.query_row(sql, [], |row| row.get(0)).unwrap_or(0) };
    let tuya_local_devices = count("SELECT COUNT(*) FROM tuya_local_devices");
    let tuya_cloud_devices = count("SELECT COUNT(*) FROM tuya_cloud_devices");
    let zigbee_devices = count("SELECT COUNT(*) FROM zigbee_devices");
    let generic_devices = count("SELECT COUNT(*) FROM generic_mqtt_devices");
    let mqtt_configured =
        count("SELECT COUNT(*) FROM mqtt_config WHERE id='default' AND broker_url!=''") > 0;
    let zigbee_configured =
        count("SELECT COUNT(*) FROM zigbee_config WHERE id='default' AND broker_url!=''") > 0;
    let (cloud_state, cloud_health, cloud_configured) = match &cloud_config {
        None => ("not_configured", "unavailable", false),
        Some(config) if !config.configured => ("needs_credentials", "unavailable", false),
        Some(config) if !config.enabled => ("disabled", "unavailable", true),
        Some(config) if config.last_sync_status == "ready" => ("ready", "ready", true),
        Some(config) if config.last_sync_status == "error" => ("error", "degraded", true),
        Some(_) => ("configured", "degraded", true),
    };
    let zigbee_state: String = local_status.get("zigbee").cloned().unwrap_or_else(|| {
        if zigbee_configured {
            "disconnected"
        } else {
            "needs_credentials"
        }
        .to_owned()
    });
    let mqtt_state: String = local_status.get("mqtt").cloned().unwrap_or_else(|| {
        if mqtt_configured {
            "disconnected"
        } else {
            "needs_credentials"
        }
        .to_owned()
    });
    let integrations =
        crate::northbound::integration_status(&db, &state.secrets, &state.core_id, &local_status);
    drop(local_status);
    drop(db);
    let adapter = |kind: &str,
                   name: &str,
                   configured: bool,
                   supports: Value,
                   operations: Vec<&str>,
                   device_count: i64,
                   status: &str,
                   health: &str| {
        json!({
            "adapter": kind,
            "name": name,
            "configured": configured,
            "status": status,
            "health": health,
            "supports": supports,
            "supportedOperations": operations,
            "deviceCount": device_count,
        })
    };
    Json(json!({
        "schemaVersion": CONTRACT_SCHEMA_VERSION,
        "coreId": state.core_id,
        "adapters": [
            adapter(
                registry::ADAPTER_TUYA_LOCAL,
                "Tuya Local",
                local_configured,
                json!({"start": true, "stop": true, "inventory": true, "discovery": true, "capabilities": true, "observe": true, "execute": true, "health": true, "ir": true}),
                vec!["start", "stop", "inventory", "discovery", "capabilities", "observe", "execute", "health", "ir"],
                tuya_local_devices,
                local_state,
                local_health,
            ),
            adapter(
                registry::ADAPTER_TUYA_CLOUD,
                "Tuya Cloud (optional)",
                cloud_configured,
                json!({"start": false, "stop": true, "inventory": true, "discovery": true, "capabilities": true, "observe": true, "execute": true, "health": true}),
                vec!["stop", "inventory", "discovery", "capabilities", "observe", "execute", "health"],
                tuya_cloud_devices,
                cloud_state,
                cloud_health,
            ),
            adapter(
                registry::ADAPTER_ZIGBEE,
                "Zigbee2MQTT",
                zigbee_configured,
                json!({"start": true, "stop": true, "inventory": true, "discovery": true, "capabilities": true, "observe": true, "execute": true, "health": true}),
                vec!["start", "stop", "inventory", "discovery", "capabilities", "observe", "execute", "health"],
                zigbee_devices,
                &zigbee_state,
                if zigbee_configured { if zigbee_state == "error" { "degraded" } else { "ready" } } else { "unavailable" },
            ),
            adapter(
                registry::ADAPTER_GENERIC_MQTT,
                "Configured Generic MQTT",
                mqtt_configured,
                json!({"start": true, "stop": true, "inventory": true, "discovery": false, "capabilities": true, "observe": true, "execute": true, "health": true}),
                vec!["start", "stop", "inventory", "capabilities", "observe", "execute", "health"],
                generic_devices,
                &mqtt_state,
                if mqtt_configured { if mqtt_state == "error" { "degraded" } else { "ready" } } else { "unavailable" },
            ),
        ],
        "integrations": integrations,
        "traceId": trace.traceparent.get(3..11).unwrap_or("--------"),
    }))
    .into_response()
}
