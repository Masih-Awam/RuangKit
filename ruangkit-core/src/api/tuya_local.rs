//! Legacy and namespaced Tuya Local API orchestration. All runtime traffic is
//! delegated to the persistent session owner; raw operations share the same
//! serialized owner and never write optimistic observed state.

use crate::api::auth::TraceContext;
use crate::api::util::now_iso;
use crate::diagnostics::{log_diagnostic, DiagnosticEvent};
use crate::runtime::sessions::{acquire_tuya_lifecycle, stop_tuya_session_locked};
use crate::tuya_local_error::TuyaLocalErrorCode;
use crate::AppState;
use axum::{
    extract::{Extension, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::time::Duration;

use rusqlite::OptionalExtension;

use super::tuya_local_auth::{invalid, legacy_dps_failure, ApiFailure};

pub(crate) fn resolve_version_candidates(
    raw: &str,
) -> std::io::Result<Vec<(&'static str, crate::tuya::TuyaProtocolVersion)>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("auto") {
        return Ok(vec![
            ("3.5", crate::tuya::TuyaProtocolVersion::V35),
            ("3.4", crate::tuya::TuyaProtocolVersion::V34),
            ("3.3", crate::tuya::TuyaProtocolVersion::V33),
        ]);
    }
    let version = crate::tuya_local::parse_version(trimmed)?;
    let label = match version {
        crate::tuya::TuyaProtocolVersion::V33 => "3.3",
        crate::tuya::TuyaProtocolVersion::V34 => "3.4",
        crate::tuya::TuyaProtocolVersion::V35 => "3.5",
    };
    Ok(vec![(label, version)])
}

#[path = "tuya_local_connect.rs"]
mod connect_impl;
pub(crate) use connect_impl::connect;

pub(crate) async fn tuya_dps(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    let traceparent = trace.traceparent.clone();
    match raw_dps_inner(&state, &body, &traceparent).await {
        Ok(value) => Json(value).into_response(),
        Err((status, failure)) => {
            log_diagnostic(
                &state,
                DiagnosticEvent {
                    level: "warn",
                    module: "tuya_local",
                    device_ref: failure.stage,
                    traceparent: &traceparent,
                    error_code: failure.code,
                    stage: failure.stage,
                    message: &failure.detail,
                },
            )
            .await;
            legacy_dps_failure(status, &failure, &traceparent)
        }
    }
}

async fn raw_dps_inner(
    state: &AppState,
    body: &Value,
    _trace: &str,
) -> Result<Value, (StatusCode, ApiFailure)> {
    let device_id = body
        .get("deviceId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| (StatusCode::BAD_REQUEST, invalid("deviceId is required")))?;
    let dp_index = body
        .get("dpIndex")
        .and_then(Value::as_u64)
        .filter(|index| *index > 0 && *index <= u32::MAX as u64)
        .ok_or_else(|| {
            (
                StatusCode::BAD_REQUEST,
                invalid("dpIndex must be a positive integer"),
            )
        })? as u32;
    let value = body
        .get("value")
        .cloned()
        .ok_or_else(|| (StatusCode::BAD_REQUEST, invalid("value is required")))?;
    let (native_id, canonical_id, enabled) = {
        let db = state.db.lock().await;
        match local_row_locked(&db, device_id) {
            Some((_, _, _, enabled, _)) => {
                let canonical = crate::runtime::tuya_observation::canonical_for_native(
                    &db,
                    crate::registry::ADAPTER_TUYA_LOCAL,
                    device_id,
                )
                .ok()
                .flatten();
                (device_id.to_owned(), canonical, enabled)
            }
            None if crate::domain::valid_device_id(device_id) => {
                let bindings =
                    crate::registry::load_device_bindings(&db, device_id).unwrap_or_default();
                let local = bindings
                    .iter()
                    .find(|binding| binding.0 == crate::registry::ADAPTER_TUYA_LOCAL);
                let Some(local) = local else {
                    return Err((
                        StatusCode::NOT_FOUND,
                        ApiFailure::new(
                            StatusCode::NOT_FOUND,
                            "Tuya Local device not found",
                            "TUYA_LOCAL_DEVICE_NOT_FOUND",
                            "lookup",
                            "Tuya device has no saved local session",
                            false,
                        ),
                    ));
                };
                let Some(row) = local_row_locked(&db, &local.1) else {
                    return Err((
                        StatusCode::NOT_FOUND,
                        ApiFailure::new(
                            StatusCode::NOT_FOUND,
                            "Tuya Local device not found",
                            "TUYA_LOCAL_DEVICE_NOT_FOUND",
                            "lookup",
                            "Tuya device has no saved local session",
                            false,
                        ),
                    ));
                };
                (local.1.clone(), Some(device_id.to_owned()), row.3)
            }
            None => {
                return Err((
                    StatusCode::NOT_FOUND,
                    ApiFailure::new(
                        StatusCode::NOT_FOUND,
                        "Tuya Local device not found",
                        "TUYA_LOCAL_DEVICE_NOT_FOUND",
                        "lookup",
                        "Tuya device has no saved local session",
                        false,
                    ),
                ));
            }
        }
    };
    if enabled == 0 {
        return Err((
            StatusCode::CONFLICT,
            ApiFailure::new(
                StatusCode::CONFLICT,
                "Tuya Local device disabled",
                "TUYA_LOCAL_DEVICE_DISABLED",
                "validate",
                "Tuya Local device is explicitly disabled",
                false,
            ),
        ));
    }
    let lock_key = canonical_id
        .clone()
        .unwrap_or_else(|| format!("tuya-local:{native_id}"));
    let lock = state.command_locks.lock_for(&lock_key);
    let _guard = lock.lock().await;
    let Some(handle) = state.tuya_sessions.lock().await.get(&native_id).cloned() else {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            ApiFailure::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "Tuya Local session unavailable",
                "TUYA_LAN_UNREACHABLE",
                "session",
                "Tuya Local session is not running",
                true,
            ),
        ));
    };
    if handle.status().state != crate::tuya_session::SessionState::Ready {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            ApiFailure::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "Tuya Local session unavailable",
                "TUYA_LAN_UNREACHABLE",
                "session_state",
                "Tuya Local session is not ready",
                true,
            ),
        ));
    }
    let _lease = state
        .device_arbiter
        .try_acquire(
            &lock_key,
            crate::runtime::operations::OperationKind::RawWrite,
            None,
        )
        .map_err(|busy| {
            (
                StatusCode::CONFLICT,
                ApiFailure::new(
                    StatusCode::CONFLICT,
                    "Tuya device operation conflict",
                    busy.code(),
                    "arbiter",
                    "Device has an incompatible operation in progress",
                    true,
                ),
            )
        })?;
    {
        let db = state.db.lock().await;
        let still_enabled: i64 = db
            .query_row(
                "SELECT enabled FROM tuya_local_devices WHERE device_id=?1",
                [&native_id],
                |row| row.get(0),
            )
            .optional()
            .ok()
            .flatten()
            .unwrap_or(0);
        let binding_ok = match canonical_id.as_deref() {
            Some(canonical) => {
                crate::registry::device_exists(&db, canonical).unwrap_or(false)
                    && crate::registry::ensure_device_isolation(&db, canonical).is_ok()
                    && crate::runtime::tuya_observation::canonical_for_native(
                        &db,
                        crate::registry::ADAPTER_TUYA_LOCAL,
                        &native_id,
                    )
                    .ok()
                    .flatten()
                    .as_deref()
                        == Some(canonical)
            }
            None => true,
        };
        if still_enabled == 0 || !binding_ok {
            return Err((
                StatusCode::CONFLICT,
                ApiFailure::new(
                    StatusCode::CONFLICT,
                    "Tuya Local device disabled or rebound",
                    "TUYA_LOCAL_DEVICE_DISABLED",
                    "validate",
                    "Tuya Local device ownership changed before dispatch",
                    false,
                ),
            ));
        }
        if let Some(canonical) = canonical_id.as_deref() {
            if crate::registry::has_pending_ir_cleanup(&db, canonical).unwrap_or(false) {
                return Err((
                    StatusCode::CONFLICT,
                    ApiFailure::new(
                        StatusCode::CONFLICT,
                        "IR cleanup remediation required",
                        "TUYA_IR_CLEANUP_REQUIRED",
                        "validate_cleanup",
                        "Persistent IR cleanup must be remediated before raw writes",
                        false,
                    ),
                ));
            }
        }
    }
    match tokio::time::timeout(Duration::from_secs(5), handle.set_dp(dp_index, value)).await {
        Ok(Ok(())) => Ok(json!({
            "ok": true,
            "deviceId": device_id,
            "dpIndex": dp_index,
            "acknowledged": true,
            "outcome": "accepted",
            "stateUpdated": false,
        })),
        Ok(Err(error)) => {
            if error.write_may_be_sent {
                return Err((
                    StatusCode::BAD_GATEWAY,
                    ApiFailure::new(
                        StatusCode::BAD_GATEWAY,
                        "Tuya device write outcome unknown",
                        "TUYA_UNKNOWN_OUTCOME",
                        "write_ack",
                        format!(
                            "{}: write may have been transmitted; outcome is unknown and was not retried",
                            error.detail
                        ),
                        false,
                    ),
                ));
            }
            let status = if error.code == TuyaLocalErrorCode::LanTimeout {
                StatusCode::GATEWAY_TIMEOUT
            } else {
                StatusCode::BAD_GATEWAY
            };
            Err((
                status,
                ApiFailure::new(
                    status,
                    "Tuya device write failed",
                    error.code_str(),
                    error.stage,
                    error.detail,
                    error.retryable,
                ),
            ))
        }
        Err(_) => Err((
            StatusCode::GATEWAY_TIMEOUT,
            ApiFailure::new(
                StatusCode::GATEWAY_TIMEOUT,
                "Tuya device write outcome unknown",
                "TUYA_UNKNOWN_OUTCOME",
                "write_ack",
                "Tuya device write acknowledgement timed out; outcome is uncertain and was not retried",
                false,
            ),
        )),
    }
}

fn local_row_locked(
    db: &rusqlite::Connection,
    device_id: &str,
) -> Option<(String, String, String, i64, String)> {
    db.query_row(
        "SELECT local_key,ip,version,enabled,ir_profile FROM tuya_local_devices WHERE device_id=?1",
        [device_id],
        |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        },
    )
    .optional()
    .ok()
    .flatten()
}

pub(crate) async fn disconnect(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Path(id): Path<String>,
) -> Response {
    let traceparent = trace.traceparent.clone();
    if id.is_empty() || id.len() > 128 || id.contains(['/', '\\', '\0']) {
        return legacy_dps_failure(
            StatusCode::BAD_REQUEST,
            &invalid("Invalid Tuya device ID"),
            &traceparent,
        );
    }
    let (native_id, canonical_id) = {
        let db = state.db.lock().await;
        if local_row_locked(&db, &id).is_some() {
            let canonical = crate::runtime::tuya_observation::canonical_for_native(
                &db,
                crate::registry::ADAPTER_TUYA_LOCAL,
                &id,
            )
            .ok()
            .flatten();
            (Some(id.clone()), canonical)
        } else if crate::domain::valid_device_id(&id) {
            let native = crate::registry::load_device_bindings(&db, &id)
                .ok()
                .and_then(|bindings| {
                    bindings
                        .into_iter()
                        .find(|binding| binding.0 == crate::registry::ADAPTER_TUYA_LOCAL)
                        .map(|binding| binding.1)
                });
            (native, Some(id.clone()))
        } else {
            (None, None)
        }
    };
    let Some(native_id) = native_id else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"ok":false,"error":"Tuya session not found","errorCode":"TUYA_LOCAL_DEVICE_NOT_FOUND"})),
        )
            .into_response();
    };
    let _guard = match acquire_tuya_lifecycle(&state, &native_id).await {
        Ok(guard) => guard,
        Err(message) => {
            return legacy_dps_failure(
                StatusCode::CONFLICT,
                &ApiFailure::new(
                    StatusCode::CONFLICT,
                    "Tuya lifecycle busy",
                    "TUYA_DEVICE_BUSY",
                    "lifecycle",
                    message,
                    true,
                ),
                &traceparent,
            );
        }
    };
    stop_tuya_session_locked(&state, &native_id).await;
    let mut events = Vec::new();
    {
        let db = state.db.lock().await;
        let persisted = db.execute(
            "UPDATE tuya_local_devices SET enabled=0,online=0,connection_state='disabled',last_error_code=NULL,updated_at=?2 WHERE device_id=?1",
            rusqlite::params![native_id, now_iso()],
        );
        if persisted.is_err() {
            return legacy_dps_failure(
                StatusCode::INTERNAL_SERVER_ERROR,
                &ApiFailure::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Persistence failed",
                    "TUYA_STORAGE_ERROR",
                    "persist",
                    "Could not persist Tuya disconnect",
                    true,
                ),
                &traceparent,
            );
        }
        if canonical_id.is_some() {
            if let Ok(list) = crate::runtime::tuya_observation::observe_local_availability_locked(
                &db,
                &state.core_id,
                &native_id,
                crate::domain::Availability::Offline,
            ) {
                events.extend(list);
            }
        }
    }
    for event in events {
        let _ = state.events.send(event);
    }
    crate::api::util::resync_registry_and_emit(&state).await;
    Json(json!({
        "ok": true,
        "deviceId": id,
        "nativeId": native_id,
        "enabled": false,
        "connectionState": "disabled",
    }))
    .into_response()
}

#[cfg(test)]
pub(crate) fn decode_tuya_local_key(value: &str) -> Option<[u8; 16]> {
    crate::tuya_local::decode_local_key(value)
}

#[cfg(test)]
#[path = "../../test/api/tuya_local.rs"]
mod tests;
