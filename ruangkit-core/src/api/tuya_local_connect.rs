use crate::api::auth::TraceContext;
use crate::api::util::now_iso;
use crate::diagnostics::{log_diagnostic, DiagnosticEvent};
use crate::runtime::sessions::{
    acquire_tuya_lifecycle, start_tuya_session_locked, stop_tuya_session_locked, tuya_test_seams,
};
use crate::tuya_local_error::TuyaLocalErrorCode;
use crate::AppState;
use axum::{
    extract::{Extension, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::time::Duration;

use crate::api::tuya_local::resolve_version_candidates;
use crate::api::tuya_local_auth::{
    filter_visible_dps, invalid, legacy_problem, load_previous_local, masked,
    resolve_enrollment_identity, resolve_local_key, restore_previous_local, validate_name,
    ApiFailure, PreviousLocal,
};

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
    // Serialize the whole lifecycle: resolve saved secrets, stop/join the old
    // session and probe with no competing socket/owner, mutate config, start.
    let _guard = acquire_tuya_lifecycle(state, &device_id)
        .await
        .map_err(|message| {
            ApiFailure::new(
                StatusCode::CONFLICT,
                "Tuya lifecycle busy",
                "TUYA_DEVICE_BUSY",
                "lifecycle",
                message,
                true,
            )
        })?;
    let key_text = resolve_local_key(state, &device_id, body).await?;
    let Some(local_key) = crate::tuya_local::decode_local_key(&key_text) else {
        return Err(invalid("Tuya local key must decode to exactly 16 bytes"));
    };
    let previous = {
        let db = state.db.lock().await;
        load_previous_local(&db, &device_id).map_err(|_| {
            ApiFailure::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Persistence failed",
                "TUYA_STORAGE_ERROR",
                "load",
                "Could not read previous Tuya Local session",
                true,
            )
        })?
    };
    let had_session = state.tuya_sessions.lock().await.contains_key(&device_id);
    stop_tuya_session_locked(state, &device_id).await;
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
        if had_session {
            if let Some(previous) = previous.as_ref() {
                restart_previous_session(state, previous).await;
            }
        }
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
    let effective_profile = ir_profile
        .clone()
        .or_else(|| previous.as_ref().map(|item| item.ir_profile.clone()))
        .unwrap_or_default();
    let visible_dps = filter_visible_dps(&effective_profile, &dps);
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
    let dps_json = serde_json::to_string(&visible_dps).unwrap_or_else(|_| "{}".to_owned());
    let now = now_iso();
    let product_key = body.get("productKey").and_then(Value::as_str).unwrap_or("");
    let product_id = body.get("productId").and_then(Value::as_str).unwrap_or("");
    let firmware = body.get("firmware").and_then(Value::as_str).unwrap_or("");
    let profile_id = body.get("profileId").and_then(Value::as_str).unwrap_or("");
    let dp_index = body.get("dpIndex").and_then(Value::as_i64).unwrap_or(0);
    let dp_code = body.get("dpCode").and_then(Value::as_str).unwrap_or("");
    let canonical_id = {
        let db = state.db.lock().await;
        let mutation = (|| -> Result<Option<String>, String> {
            db.execute_batch("SAVEPOINT connect_enroll")
                .map_err(|error| error.to_string())?;
            db.execute(
                "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,dp_index,dp_code,dps_json,online,enabled,connection_state,last_success_at,last_error_code,product_key,product_id,firmware,profile_id,ir_profile,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,0,1,'connecting',?9,NULL,?10,?11,?12,?13,?14,?9) ON CONFLICT(device_id) DO UPDATE SET local_key=excluded.local_key,ip=excluded.ip,version=excluded.version,name=CASE WHEN excluded.name!='' THEN excluded.name ELSE tuya_local_devices.name END,dp_index=excluded.dp_index,dp_code=excluded.dp_code,dps_json=CASE WHEN excluded.dps_json!='{}' THEN excluded.dps_json ELSE tuya_local_devices.dps_json END,online=0,enabled=1,connection_state='connecting',last_success_at=excluded.last_success_at,last_error_code=NULL,product_key=CASE WHEN excluded.product_key!='' THEN excluded.product_key ELSE tuya_local_devices.product_key END,product_id=CASE WHEN excluded.product_id!='' THEN excluded.product_id ELSE tuya_local_devices.product_id END,firmware=CASE WHEN excluded.firmware!='' THEN excluded.firmware ELSE tuya_local_devices.firmware END,profile_id=CASE WHEN excluded.profile_id!='' THEN excluded.profile_id ELSE tuya_local_devices.profile_id END,ir_profile=CASE WHEN excluded.ir_profile!='' THEN excluded.ir_profile ELSE tuya_local_devices.ir_profile END,updated_at=excluded.updated_at",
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
                    effective_profile
                ],
            )
            .map_err(|error| error.to_string())?;
            crate::registry::sync_legacy_devices(&db, &state.core_id)?;
            crate::registry::device_id_for_binding(
                &db,
                crate::registry::ADAPTER_TUYA_LOCAL,
                &device_id,
                "",
            )
        })();
        match mutation {
            Ok(canonical) => {
                if db.execute_batch("RELEASE connect_enroll").is_err() {
                    let _ = db.execute_batch("ROLLBACK TO connect_enroll; RELEASE connect_enroll");
                    let _ = restore_previous_local(&db, previous.as_ref(), &device_id);
                    let _ = crate::registry::sync_legacy_devices(&db, &state.core_id);
                    drop(db);
                    if had_session {
                        if let Some(previous) = previous.as_ref() {
                            restart_previous_session(state, previous).await;
                        }
                    }
                    return Err(ApiFailure::new(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Persistence failed",
                        "TUYA_STORAGE_ERROR",
                        "commit",
                        "Could not commit Tuya Local enrollment",
                        true,
                    ));
                }
                canonical
            }
            Err(_) => {
                let _ = db.execute_batch("ROLLBACK TO connect_enroll; RELEASE connect_enroll");
                let _ = restore_previous_local(&db, previous.as_ref(), &device_id);
                let _ = crate::registry::sync_legacy_devices(&db, &state.core_id);
                drop(db);
                if had_session {
                    if let Some(previous) = previous.as_ref() {
                        restart_previous_session(state, previous).await;
                    }
                }
                return Err(ApiFailure::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Persistence failed",
                    "TUYA_STORAGE_ERROR",
                    "persist",
                    "Could not persist Tuya Local session",
                    true,
                ));
            }
        }
    };
    if start_tuya_session_locked(state, device_id.clone(), ip.clone(), local_key, version)
        .await
        .is_err()
    {
        {
            let db = state.db.lock().await;
            let _ = restore_previous_local(&db, previous.as_ref(), &device_id);
            let _ = crate::registry::sync_legacy_devices(&db, &state.core_id);
        }
        if had_session {
            if let Some(previous) = previous.as_ref() {
                restart_previous_session(state, previous).await;
            }
        }
        return Err(ApiFailure::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Tuya session failed to start",
            "TUYA_STORAGE_ERROR",
            "session_start",
            "Tuya Local session could not be started; previous configuration restored",
            true,
        ));
    }
    if let Some(sender) = state.telemetry.lock().await.clone() {
        let packet = json!({
            "kind":"tuya_local",
            "deviceId":device_id,
            "dps":visible_dps,
            "online":false,
            "receivedAtIso":now
        });
        let _ = sender.try_send(format!("tuya_local:::{}:", device_id), packet);
    }
    crate::api::util::resync_registry_and_emit(state).await;
    let capabilities = if let Some(canonical) = canonical_id.as_deref() {
        let db = state.db.lock().await;
        crate::registry::mapped_capabilities(&db, canonical, crate::registry::ADAPTER_TUYA_LOCAL)
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    Ok(json!({
        "ok": true,
        "deviceId": device_id,
        "canonicalDeviceId": canonical_id,
        "capabilities": capabilities,
        "adapter": "tuya_local",
        "version": resolved_version,
        "dps": visible_dps,
        "connectionState": "connecting",
        "diagnostic": {"traceId": trace.get(3..11).unwrap_or("--------")},
    }))
}

async fn restart_previous_session(state: &AppState, previous: &PreviousLocal) {
    if previous.enabled == 0 {
        return;
    }
    let Ok(key_text) = state.secrets.decrypt(&previous.local_key) else {
        return;
    };
    let Some(key) = crate::tuya_local::decode_local_key(&key_text) else {
        return;
    };
    let Ok(version) = crate::tuya_local::parse_version(&previous.version) else {
        return;
    };
    let _ = start_tuya_session_locked(
        state,
        previous.device_id.clone(),
        previous.ip.clone(),
        key,
        version,
    )
    .await;
}
