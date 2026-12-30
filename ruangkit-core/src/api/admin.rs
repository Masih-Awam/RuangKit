use super::devices::{json_body, trace_of};

use crate::registry::{self, now_iso};
use crate::AppState;
use axum::{
    extract::rejection::JsonRejection,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Extension, Json,
};
use serde_json::{json, Value};

use super::auth::TraceContext;
use super::util::problem;

pub(super) async fn put_device_profile(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Extension(trace): Extension<TraceContext>,
    body: Result<Json<Value>, JsonRejection>,
) -> Response {
    if !crate::domain::valid_device_id(&id) {
        return problem(
            StatusCode::BAD_REQUEST,
            "Invalid device ID",
            "Device IDs are opaque d_<hex> identifiers.",
            trace_of(&trace),
        );
    }
    let profile = match json_body(body, trace_of(&trace)) {
        Ok(profile) => profile,
        Err(response) => return response,
    };
    let db = state.db.lock().await;
    match registry::set_device_profile(&db, &state.core_id, &id, &profile) {
        Ok(view) => {
            let _ = state.events.send(crate::domain::CanonicalEvent {
                event_type: "device_updated".into(),
                core_id: state.core_id.clone(),
                device_id: id,
                payload: json!({"updatedAt": now_iso()}),
                timestamp: now_iso(),
            });
            Json(view).into_response()
        }
        Err(message) => {
            let status = if message.contains("not found") || message.contains("removed") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            problem(status, "Invalid device profile", &message, trace_of(&trace))
        }
    }
}

pub(super) async fn remove_device(
    State(state): State<AppState>,
    Path(id): Path<String>,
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
    let outcome = {
        let db = state.db.lock().await;
        let bindings = registry::load_device_bindings(&db, &id).unwrap_or_default();
        match registry::remove_device(&db, &id) {
            Ok(true) => {
                let topic_root = crate::northbound::load_mqtt_config(&db, &state.secrets)
                    .map(|config| config.topic_root)
                    .unwrap_or_else(|_| crate::northbound::DEFAULT_TOPIC_ROOT.to_owned());
                let _ = crate::northbound::enqueue_device_cleanup(
                    &db,
                    &state.core_id,
                    &topic_root,
                    &id,
                );
                Ok(bindings)
            }
            Ok(false) => Err(StatusCode::NOT_FOUND),
            Err(_) => Err(StatusCode::INTERNAL_SERVER_ERROR),
        }
    };
    match outcome {
        Ok(bindings) => {
            for (adapter, native_id, _, _) in &bindings {
                if adapter == registry::ADAPTER_TUYA_LOCAL {
                    if let Some(token) = state.tuya_sessions.lock().await.remove(native_id) {
                        token.cancel();
                    }
                }
            }
            let removed_at = now_iso();
            let _ = state.events.send(crate::domain::CanonicalEvent {
                event_type: "device_removed".into(),
                core_id: state.core_id.clone(),
                device_id: id.clone(),
                payload: json!({"removedAt": removed_at}),
                timestamp: now_iso(),
            });
            Json(json!({"ok": true, "id": id, "removed": true, "removedAt": removed_at}))
                .into_response()
        }
        Err(StatusCode::NOT_FOUND) => problem(
            StatusCode::NOT_FOUND,
            "Device not found",
            "No active device with this ID exists.",
            trace_of(&trace),
        ),
        Err(_) => problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            "Could not remove the device.",
            trace_of(&trace),
        ),
    }
}

pub(super) async fn restore_device(
    State(state): State<AppState>,
    Path(id): Path<String>,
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
    match registry::restore_device(&db, &id) {
        Ok(true) => {
            let _ = registry::refresh_legacy_state(&db, &state.core_id, &id);
            let _ = state.events.send(crate::domain::CanonicalEvent {
                event_type: "device_updated".into(),
                core_id: state.core_id.clone(),
                device_id: id.clone(),
                payload: json!({"restored": true}),
                timestamp: now_iso(),
            });
            match registry::device_view(&db, &state.core_id, &id) {
                Ok(Some(view)) => Json(view).into_response(),
                _ => problem(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Database error",
                    "Could not read restored device.",
                    trace_of(&trace),
                ),
            }
        }
        Ok(false) => problem(
            StatusCode::NOT_FOUND,
            "Device not found",
            "No removed device with this ID exists.",
            trace_of(&trace),
        ),
        Err(_) => problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            "Could not restore the device.",
            trace_of(&trace),
        ),
    }
}

pub(super) async fn register_generic_mqtt_device(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    body: Result<Json<Value>, JsonRejection>,
) -> Response {
    let body = match json_body(body, trace_of(&trace)) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let db = state.db.lock().await;
    match registry::register_generic_mqtt_device(&db, &state.core_id, &body) {
        Ok(view) => {
            let _ = state.events.send(crate::domain::CanonicalEvent {
                event_type: "device_updated".into(),
                core_id: state.core_id.clone(),
                device_id: view.id.clone(),
                payload: json!({"registered": true}),
                timestamp: now_iso(),
            });
            (StatusCode::CREATED, Json(view)).into_response()
        }
        Err(message) => problem(
            StatusCode::BAD_REQUEST,
            "Invalid generic MQTT device",
            &message,
            trace_of(&trace),
        ),
    }
}

pub(super) async fn set_ha_export(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Extension(trace): Extension<TraceContext>,
    body: Result<Json<Value>, JsonRejection>,
) -> Response {
    if !crate::domain::valid_device_id(&id) {
        return problem(
            StatusCode::BAD_REQUEST,
            "Invalid device ID",
            "Device IDs are opaque d_<hex> identifiers.",
            trace_of(&trace),
        );
    }
    let body = match json_body(body, trace_of(&trace)) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let enabled = match body.get("enabled") {
        Some(Value::Bool(value)) => Some(*value),
        Some(Value::Null) | None => None,
        _ => {
            return problem(
                StatusCode::BAD_REQUEST,
                "Invalid request",
                "enabled must be a boolean or null.",
                trace_of(&trace),
            )
        }
    };
    let db = state.db.lock().await;
    match registry::set_ha_export(&db, &id, enabled) {
        Ok(true) => {
            let _ = state.events.send(crate::domain::CanonicalEvent {
                event_type: "device_updated".into(),
                core_id: state.core_id.clone(),
                device_id: id.clone(),
                payload: json!({"haExport": enabled}),
                timestamp: now_iso(),
            });
            match registry::device_view(&db, &state.core_id, &id) {
                Ok(Some(view)) => Json(view).into_response(),
                _ => problem(
                    StatusCode::NOT_FOUND,
                    "Device not found",
                    "No device with this ID exists.",
                    trace_of(&trace),
                ),
            }
        }
        Ok(false) => problem(
            StatusCode::NOT_FOUND,
            "Device not found",
            "No device with this ID exists.",
            trace_of(&trace),
        ),
        Err(_) => problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            "Could not update Home Assistant export setting.",
            trace_of(&trace),
        ),
    }
}

pub(super) async fn associate_device(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    body: Result<Json<Value>, JsonRejection>,
) -> Response {
    let body = match json_body(body, trace_of(&trace)) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let device_id = body.get("deviceId").and_then(Value::as_str).unwrap_or("");
    let adapter = body.get("adapter").and_then(Value::as_str).unwrap_or("");
    let native_id = body.get("nativeId").and_then(Value::as_str).unwrap_or("");
    let endpoint = body.get("endpoint").and_then(Value::as_str).unwrap_or("");
    let priority = body.get("priority").and_then(Value::as_i64);
    let db = state.db.lock().await;
    match registry::associate_binding(&db, device_id, adapter, native_id, endpoint, priority) {
        Ok(()) => {
            let _ = state.events.send(crate::domain::CanonicalEvent {
                event_type: "device_updated".into(),
                core_id: state.core_id.clone(),
                device_id: device_id.to_owned(),
                payload: json!({"associated": true}),
                timestamp: now_iso(),
            });
            match registry::device_view(&db, &state.core_id, device_id) {
                Ok(Some(view)) => Json(view).into_response(),
                _ => problem(
                    StatusCode::NOT_FOUND,
                    "Device not found",
                    "No device with this ID exists.",
                    trace_of(&trace),
                ),
            }
        }
        Err(message) => problem(
            StatusCode::BAD_REQUEST,
            "Invalid association",
            &message,
            trace_of(&trace),
        ),
    }
}
