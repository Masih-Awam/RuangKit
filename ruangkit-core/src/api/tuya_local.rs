//! Legacy and namespaced Tuya Local API orchestration. All runtime traffic is
//! delegated to the persistent session owner; raw operations share the same
//! serialized owner and never write optimistic observed state.

use crate::api::auth::TraceContext;
use crate::api::util::now_iso;
use crate::diagnostics::{log_diagnostic, DiagnosticEvent};
use crate::runtime::sessions::{start_tuya_session, stop_tuya_session, tuya_test_seams};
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

use super::tuya_local_auth::{
    invalid, legacy_dps_failure, legacy_problem, masked, resolve_enrollment_identity,
    resolve_local_key, validate_name, ApiFailure,
};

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

pub(crate) async fn connect(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    let traceparent = trace.traceparent.clone();
    match connect_inner(&state, &body, &traceparent).await {
        Ok(value) => (StatusCode::OK, Json(value)).into_response(),
        Err(failure) => {
            log_diagnostic(
                &state,
                DiagnosticEvent {
                    level: if failure.status.is_server_error() {
                        "warn"
                    } else {
                        "info"
                    },
                    module: "tuya_local",
                    device_ref: "tuya_local",
                    traceparent: &traceparent,
                    error_code: failure.code,
                    stage: failure.stage,
                    message: &failure.detail,
                },
            )
            .await;
            legacy_problem(&failure, &traceparent)
        }
    }
}

async fn connect_inner(state: &AppState, body: &Value, trace: &str) -> Result<Value, ApiFailure> {
    if !body.is_object() {
        return Err(invalid("Request body must be a JSON object"));
    }
    let device_id = resolve_enrollment_identity(state, body).await?;
    let ip = body
        .get("ip")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("Tuya LAN IP is required"))?
        .to_owned();
    let name = validate_name(body.get("name").and_then(Value::as_str), "name")?;
    let ir_profile = match body.get("irProfile").and_then(Value::as_str) {
        None => None,
        Some("") => None,
        Some(crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM) => Some(crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM.to_owned()),
        Some(_) => {
            return Err(ApiFailure::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Unsupported Tuya IR profile",
                "TUYA_IR_UNSUPPORTED_PROFILE",
                "validate_profile",
                "Only an explicitly verified IR profile id is accepted; legacy DP1-13 and category guessing are unsupported",
                false,
            ))
        }
    };
    let version_candidates =
        resolve_version_candidates(body.get("version").and_then(Value::as_str).unwrap_or(""))
            .map_err(|_| invalid("Unsupported Tuya protocol version"))?;
    let (allow_loopback, port) = tuya_test_seams();
    let parsed_ip: std::net::IpAddr = ip.parse().map_err(|_| invalid("Invalid Tuya device IP"))?;
    if !(allow_loopback && parsed_ip.is_loopback())
        && crate::tuya_local::validate_target(&ip).is_err()
    {
        return Err(ApiFailure::new(
            StatusCode::BAD_REQUEST,
            "Invalid Tuya target",
            "TUYA_INVALID_REQUEST",
            "validate_target",
            "Tuya device IP must be an RFC1918 or IPv6 ULA address",
            false,
        ));
    }
    let key_text = resolve_local_key(state, &device_id, body).await?;
    let Some(local_key) = crate::tuya_local::decode_local_key(&key_text) else {
        return Err(invalid("Tuya local key must decode to exactly 16 bytes"));
    };
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    let mut connected: Option<(&'static str, crate::tuya::TuyaProtocolVersion, Value)> = None;
    let mut attempts = Vec::new();
    for (label, version) in &version_candidates {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            attempts.push(format!("{label}: deadline_exhausted"));
            break;
        }
        let attempt_timeout = remaining.min(Duration::from_secs(4));
        match tokio::time::timeout(
            attempt_timeout,
            crate::tuya_local::query_dps_with_options(
                &ip,
                port,
                allow_loopback,
                local_key,
                *version,
            ),
        )
        .await
        {
            Ok(Ok(dps)) => {
                connected = Some((label, *version, dps));
                break;
            }
            Ok(Err(error)) => {
                attempts.push(format!("{label}: {} at {}", error.code_str(), error.stage))
            }
            Err(_) => attempts.push(format!("{label}: TUYA_LAN_TIMEOUT")),
        }
    }
    let Some((resolved_version, version, dps)) = connected else {
        let all_timeout = !attempts.is_empty()
            && attempts
                .iter()
                .all(|item| item.contains("TIMEOUT") || item.contains("deadline"));
        let code = if all_timeout {
            TuyaLocalErrorCode::LanTimeout
        } else if version_candidates.len() > 1 {
            TuyaLocalErrorCode::HandshakeFailed
        } else {
            TuyaLocalErrorCode::LanUnreachable
        };
        let failure = ApiFailure::new(
            if all_timeout {
                StatusCode::GATEWAY_TIMEOUT
            } else {
                StatusCode::BAD_GATEWAY
            },
            "Tuya device unavailable",
            code.as_str(),
            if version_candidates.len() > 1 {
                "version_negotiation"
            } else {
                "connect"
            },
            format!(
                "Tuya Local exchange failed after bounded version attempts: {}",
                attempts.join("; ")
            ),
            true,
        );
        log_diagnostic(
            state,
            DiagnosticEvent {
                level: "warn",
                module: "tuya_local",
                device_ref: &masked(&device_id),
                traceparent: trace,
                error_code: failure.code,
                stage: failure.stage,
                message: &failure.detail,
            },
        )
        .await;
        return Err(failure);
    };
    let encrypted_key = state.secrets.encrypt(&key_text).map_err(|_| {
        ApiFailure::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Persistence failed",
            "TUYA_STORAGE_ERROR",
            "encrypt_key",
            "Could not protect Tuya local key",
            false,
        )
    })?;
    let dps_json = serde_json::to_string(&dps).unwrap_or_else(|_| "{}".to_owned());
    let now = now_iso();
    let product_key = body.get("productKey").and_then(Value::as_str).unwrap_or("");
    let product_id = body.get("productId").and_then(Value::as_str).unwrap_or("");
    let firmware = body.get("firmware").and_then(Value::as_str).unwrap_or("");
    let profile_id = body.get("profileId").and_then(Value::as_str).unwrap_or("");
    let dp_index = body.get("dpIndex").and_then(Value::as_i64).unwrap_or(1);
    let dp_code = body.get("dpCode").and_then(Value::as_str).unwrap_or("");
    let canonical_id = {
        let db = state.db.lock().await;
        let changed = db.execute(
            "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,dp_index,dp_code,dps_json,online,enabled,connection_state,last_success_at,last_error_code,product_key,product_id,firmware,profile_id,ir_profile,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,1,1,'connecting',?9,NULL,?10,?11,?12,?13,?14,?9) ON CONFLICT(device_id) DO UPDATE SET local_key=excluded.local_key,ip=excluded.ip,version=excluded.version,name=CASE WHEN excluded.name!='' THEN excluded.name ELSE tuya_local_devices.name END,dp_index=excluded.dp_index,dp_code=excluded.dp_code,dps_json=CASE WHEN excluded.dps_json!='{}' THEN excluded.dps_json ELSE tuya_local_devices.dps_json END,online=1,enabled=1,connection_state='connecting',last_success_at=excluded.last_success_at,last_error_code=NULL,product_key=CASE WHEN excluded.product_key!='' THEN excluded.product_key ELSE tuya_local_devices.product_key END,product_id=CASE WHEN excluded.product_id!='' THEN excluded.product_id ELSE tuya_local_devices.product_id END,firmware=CASE WHEN excluded.firmware!='' THEN excluded.firmware ELSE tuya_local_devices.firmware END,profile_id=CASE WHEN excluded.profile_id!='' THEN excluded.profile_id ELSE tuya_local_devices.profile_id END,ir_profile=CASE WHEN excluded.ir_profile!='' THEN excluded.ir_profile ELSE tuya_local_devices.ir_profile END,updated_at=excluded.updated_at",
            rusqlite::params![
                device_id,
                encrypted_key,
                ip,
                resolved_version,
                name.unwrap_or_default(),
                dp_index,
                dp_code,
                dps_json,
                now,
                product_key,
                product_id,
                firmware,
                profile_id,
                ir_profile.unwrap_or_default()
            ],
        );
        if changed.is_err() {
            return Err(ApiFailure::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Persistence failed",
                "TUYA_STORAGE_ERROR",
                "persist",
                "Could not persist Tuya Local session",
                true,
            ));
        }
        crate::registry::sync_legacy_devices(&db, &state.core_id).map_err(|_| {
            ApiFailure::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Persistence failed",
                "TUYA_STORAGE_ERROR",
                "sync_registry",
                "Could not synchronize Tuya Local device registry",
                true,
            )
        })?;
        crate::registry::device_id_for_binding(
            &db,
            crate::registry::ADAPTER_TUYA_LOCAL,
            &device_id,
            "",
        )
        .ok()
        .flatten()
    };
    start_tuya_session(state, device_id.clone(), ip.clone(), local_key, version).await;
    if let Some(sender) = state.telemetry.lock().await.clone() {
        let packet = json!({"kind":"tuya_local","deviceId":device_id,"dps":dps,"online":true,"receivedAtIso":now});
        let _ = sender.try_send(format!("tuya_local:::{}:", device_id), packet);
    }
    crate::api::util::resync_registry_and_emit(state).await;
    Ok(json!({
        "ok": true,
        "deviceId": device_id,
        "canonicalDeviceId": canonical_id,
        "adapter": "tuya_local",
        "version": resolved_version,
        "dps": dps,
        "connectionState": "connecting",
        "diagnostic": {"traceId": trace.get(3..11).unwrap_or("--------")},
    }))
}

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
                (device_id.to_owned(), Some(device_id.to_owned()), enabled)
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
    let lock_key = canonical_id.unwrap_or_else(|| native_id.clone());
    let lock = state.command_locks.lock_for(&lock_key);
    let _guard = lock.lock().await;
    match tokio::time::timeout(Duration::from_secs(5), handle.set_dp(dp_index, value)).await {
        Ok(Ok(())) => Ok(json!({
            "ok": true,
            "deviceId": device_id,
            "dpIndex": dp_index,
            "acknowledged": true,
            "stateUpdated": false,
        })),
        Ok(Err(error)) => {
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
                "Tuya device write timed out",
                "TUYA_LAN_TIMEOUT",
                "write_ack",
                "Tuya device write acknowledgement timed out; outcome is uncertain",
                true,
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
    let native_id = {
        let db = state.db.lock().await;
        if local_row_locked(&db, &id).is_some() {
            Some(id.clone())
        } else if crate::domain::valid_device_id(&id) {
            crate::registry::load_device_bindings(&db, &id)
                .ok()
                .and_then(|bindings| {
                    bindings
                        .into_iter()
                        .find(|binding| binding.0 == crate::registry::ADAPTER_TUYA_LOCAL)
                        .map(|binding| binding.1)
                })
        } else {
            None
        }
    };
    let Some(native_id) = native_id else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({"ok":false,"error":"Tuya session not found","errorCode":"TUYA_LOCAL_DEVICE_NOT_FOUND"})),
        )
            .into_response();
    };
    stop_tuya_session(&state, &native_id).await;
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
