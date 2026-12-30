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
use rusqlite::OptionalExtension;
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
            } else if message.contains("TUYA_BINDING_CONFLICT") {
                StatusCode::CONFLICT
            } else {
                StatusCode::BAD_REQUEST
            };
            let body = json!({
                "type": format!("https://ruangkit.io/problems/{}", if status == StatusCode::CONFLICT { "tuya-binding-conflict" } else { "invalid-device-profile" }),
                "title": if status == StatusCode::CONFLICT { "Adapter binding conflict" } else { "Invalid device profile" },
                "status": status.as_u16(),
                "detail": message,
                "traceId": trace_of(&trace).get(3..11).unwrap_or("--------"),
                "errorCode": if status == StatusCode::CONFLICT { "TUYA_BINDING_CONFLICT" } else { "INVALID_PROFILE" },
                "stage": "profile",
                "retryable": false
            });
            (
                status,
                [(axum::http::header::CONTENT_TYPE, "application/problem+json")],
                Json(body),
            )
                .into_response()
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
    let local_bindings: Vec<String> = {
        let db = state.db.lock().await;
        registry::load_device_bindings(&db, &id)
            .unwrap_or_default()
            .into_iter()
            .filter(|(adapter, _, _, _)| adapter == registry::ADAPTER_TUYA_LOCAL)
            .map(|(_, native_id, _, _)| native_id)
            .collect()
    };
    let mut guards = Vec::new();
    for native_id in &local_bindings {
        match crate::runtime::sessions::acquire_tuya_lifecycle(&state, native_id).await {
            Ok(guard) => guards.push(guard),
            Err(message) => {
                return problem(
                    StatusCode::CONFLICT,
                    "Tuya device busy",
                    &format!("Could not remove device while operation is active: {message}"),
                    trace_of(&trace),
                );
            }
        }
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
                    crate::runtime::sessions::stop_tuya_session_locked(&state, native_id).await;
                }
            }
            drop(guards);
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
            let local_restore = {
                let bindings = registry::load_device_bindings(&db, &id).unwrap_or_default();
                bindings.into_iter().find_map(|(adapter, native_id, _, _)| {
                    if adapter != registry::ADAPTER_TUYA_LOCAL {
                        return None;
                    }
                    let row: Option<(String, String, String, i64)> = db
                        .query_row(
                            "SELECT local_key,ip,version,enabled FROM tuya_local_devices WHERE device_id=?1",
                            [&native_id],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                        )
                        .optional()
                        .ok()
                        .flatten();
                    row.filter(|(_, _, _, enabled)| *enabled != 0)
                        .map(|(key, ip, version, _)| (native_id, key, ip, version))
                })
            };
            drop(db);
            if let Some((native_id, encrypted, ip, version)) = local_restore {
                if let Ok(key_text) = state.secrets.decrypt(&encrypted) {
                    if let (Some(key), Ok(version)) = (
                        crate::tuya_local::decode_local_key(&key_text),
                        crate::tuya_local::parse_version(&version),
                    ) {
                        let _ = crate::runtime::sessions::start_tuya_session(
                            &state, native_id, ip, key, version,
                        )
                        .await;
                    }
                }
            }
            let db = state.db.lock().await;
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
        Err(message) => {
            let status = if message.contains("TUYA_BINDING_CONFLICT") {
                StatusCode::CONFLICT
            } else {
                StatusCode::BAD_REQUEST
            };
            let body = json!({
                "type": format!("https://ruangkit.io/problems/{}", if status == StatusCode::CONFLICT { "tuya-binding-conflict" } else { "invalid-association" }),
                "title": if status == StatusCode::CONFLICT { "Adapter binding conflict" } else { "Invalid association" },
                "status": status.as_u16(),
                "detail": message,
                "traceId": trace_of(&trace).get(3..11).unwrap_or("--------"),
                "errorCode": if status == StatusCode::CONFLICT { "TUYA_BINDING_CONFLICT" } else { "INVALID_ASSOCIATION" },
                "stage": "association",
                "retryable": false
            });
            (
                status,
                [(axum::http::header::CONTENT_TYPE, "application/problem+json")],
                Json(body),
            )
                .into_response()
        }
    }
}
