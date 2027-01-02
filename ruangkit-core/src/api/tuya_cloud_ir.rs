//! Tuya Cloud IR REST API: cache-only list/get endpoints, manual-only refresh
//! and lazy key loading, single-flight Cloud DIY learning, and explicit command
//! dispatch through `cloud_policy`. Raw vendor codes stay inside Core.

use super::auth::TraceContext;
use super::tuya_cloud_manual::{active_identity, failure_response};
use super::util::{now_iso, problem_typed};
use crate::diagnostics::{log_diagnostic, sanitize_identifier, DiagnosticEvent};
use crate::registry::{self, CloudIrKeyRecord, CloudIrRemoteRecord};
use crate::runtime::tuya_cloud_policy::{flush_usage, CloudFailure};
use crate::tuya_cloud::{TuyaCloudError, TuyaCloudIrRemote};
use crate::AppState;
use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;

pub(super) fn bad_request(detail: &str, trace: &str) -> Response {
    problem_typed(
        StatusCode::BAD_REQUEST,
        "Invalid Cloud IR request",
        detail,
        trace,
        "TUYA_INVALID_REQUEST",
        "validate",
        false,
    )
}

fn valid_remote_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && !value
            .chars()
            .any(|c| c.is_control() || c == '/' || c == '\\')
}

pub(super) async fn resolve_cloud_hub(
    state: &AppState,
    device_id: &str,
) -> Result<String, CloudFailure> {
    if !crate::domain::valid_device_id(device_id) {
        return Err(CloudFailure::new(
            400,
            "Invalid device ID",
            "TUYA_INVALID_REQUEST",
            "Device IDs are opaque d_<hex> identifiers",
            "validate",
            false,
        ));
    }
    let db = state.db.lock().await;
    registry::ensure_device_isolation(&db, device_id).map_err(|msg| {
        CloudFailure::new(
            409,
            "Binding conflict",
            "TUYA_BINDING_CONFLICT",
            msg,
            "validate",
            false,
        )
    })?;
    if !registry::device_exists(&db, device_id).unwrap_or(false) {
        return Err(CloudFailure::new(
            404,
            "Cloud hub not found",
            "TUYA_CLOUD_DEVICE_NOT_FOUND",
            "No active Cloud device with this ID exists",
            "lookup",
            false,
        ));
    }
    let binding = registry::load_device_bindings(&db, device_id)
        .ok()
        .and_then(|rows| {
            rows.into_iter()
                .find(|r| r.0 == registry::ADAPTER_TUYA_CLOUD)
        })
        .ok_or_else(|| {
            CloudFailure::new(
                404,
                "Cloud hub not found",
                "TUYA_CLOUD_DEVICE_NOT_FOUND",
                "Device is not bound to the Tuya Cloud adapter",
                "lookup",
                false,
            )
        })?;
    Ok(binding.1)
}

pub(super) fn map_vendor_failure(error: &TuyaCloudError, stage: &'static str) -> CloudFailure {
    let status = match error {
        TuyaCloudError::RateLimited { .. } | TuyaCloudError::PolicyBlocked(_) => 429,
        TuyaCloudError::Region => 400,
        TuyaCloudError::Api { classification, .. }
            if *classification == "permission_denied"
                || *classification == "subscription_expired"
                || *classification == "auth_failed" =>
        {
            403
        }
        TuyaCloudError::Api { classification, .. } if *classification == "command_rejected" => 422,
        _ => 502,
    };
    let mut failure = CloudFailure::new(
        status,
        "Tuya Cloud IR request failed",
        error.code(),
        error.to_string(),
        stage,
        error.retryable(),
    );
    failure.retry_after_seconds = error.retry_after_secs();
    failure
}

pub(crate) async fn list_remotes(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let Some(device_id) = query.get("deviceId").map(String::as_str) else {
        return bad_request("deviceId query parameter is required", &trace.traceparent);
    };
    let identity = match active_identity(&state, &trace.traceparent).await {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    if let Err(failure) = resolve_cloud_hub(&state, device_id).await {
        return failure_response(&failure, &trace.traceparent);
    }
    let db = state.db.lock().await;
    match registry::list_cloud_ir_remotes(&db, device_id, &identity.0) {
        Ok(remotes) => Json(json!({
            "remotes": remotes,
            "remoteCount": remotes.len(),
            "cached": true,
        }))
        .into_response(),
        Err(err) => problem_typed(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Storage error",
            &err,
            &trace.traceparent,
            "TUYA_STORAGE_ERROR",
            "storage",
            true,
        ),
    }
}

pub(crate) async fn refresh_remotes(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    let Some(device_id) = body.get("deviceId").and_then(Value::as_str) else {
        return bad_request("deviceId is required", &trace.traceparent);
    };
    let force = body.get("force").and_then(Value::as_bool).unwrap_or(false);
    let identity = match active_identity(&state, &trace.traceparent).await {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let key = format!("ir-remotes:{}:{}:{}", identity.0, identity.1, device_id);
    let policy = state.cloud_policy.clone();
    let st = state.clone();
    let dev = device_id.to_owned();
    let ident = identity.0.clone();
    let rev = identity.1;
    let result = policy
        .coalesced(key, "ir_inventory", ident.clone(), move || {
            let st = st.clone();
            async move { run_refresh_remotes(&st, &dev, &ident, rev, force).await }
        })
        .await;
    let _ = flush_usage(&state).await;
    match result {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
        Err(failure) => failure_response(&failure, &trace.traceparent),
    }
}

async fn run_refresh_remotes(
    state: &AppState,
    device_id: &str,
    identity: &str,
    expected_rev: i64,
    force: bool,
) -> Result<Value, CloudFailure> {
    let handle = state.cloud_policy.client(state).await.map_err(|msg| {
        CloudFailure::new(
            409,
            "Tuya Cloud unavailable",
            "TUYA_CLOUD_UNAVAILABLE",
            msg,
            "config",
            false,
        )
    })?;
    if handle.identity != identity || handle.revision != expected_rev {
        return Err(CloudFailure::new(
            409,
            "Tuya Cloud configuration changed",
            "TUYA_CLOUD_CONFIG_CHANGED",
            "Tuya Cloud configuration changed before refresh",
            "validate",
            true,
        ));
    }
    if force {
        state.cloud_policy.clear_exhausted_guard(state).await;
    }
    state.cloud_policy.check_refresh_cooldown(&handle, force)?;
    let native_id = resolve_cloud_hub(state, device_id).await?;
    let vendor_result = tokio::time::timeout(
        Duration::from_secs(20),
        handle.client.list_ir_remotes(&native_id),
    )
    .await
    .map_err(|_| {
        CloudFailure::new(
            503,
            "Tuya Cloud IR request timed out",
            "TUYA_CLOUD_UNREACHABLE",
            "Timed out fetching Cloud IR remotes",
            "network",
            true,
        )
    })?;
    let remotes: Vec<TuyaCloudIrRemote> = match vendor_result {
        Ok(list) => list,
        Err(err) => {
            state
                .cloud_policy
                .note_tuya_error(state, &handle, &err)
                .await;
            let db = state.db.lock().await;
            let _ = registry::mark_cloud_ir_remotes_stale(&db, device_id, &handle.identity);
            return Err(map_vendor_failure(&err, "ir_inventory"));
        }
    };
    let now = now_iso();
    let stored = {
        let mut db = state.db.lock().await;
        let records: Vec<CloudIrRemoteRecord<'_>> = remotes
            .iter()
            .map(|r| CloudIrRemoteRecord {
                remote_id: &r.remote_id,
                remote_name: if r.remote_name.trim().is_empty() {
                    &r.remote_id
                } else {
                    &r.remote_name
                },
                category_id: r.category_id,
                brand_id: r.brand_id,
                brand_name: &r.brand_name,
                remote_index: r.remote_index,
                is_diy: r.resolved_is_diy(),
                remote_kind: r.remote_kind(),
            })
            .collect();
        registry::replace_cloud_ir_remotes(&mut db, device_id, &handle.identity, &records, &now)
            .map_err(|e| {
                CloudFailure::new(
                    500,
                    "Storage error",
                    "TUYA_STORAGE_ERROR",
                    e,
                    "storage",
                    true,
                )
            })?;
        registry::list_cloud_ir_remotes(&db, device_id, &handle.identity).map_err(|e| {
            CloudFailure::new(
                500,
                "Storage error",
                "TUYA_STORAGE_ERROR",
                e,
                "storage",
                true,
            )
        })?
    };
    state
        .cloud_policy
        .mark_refresh_result(&handle.identity, handle.revision, true, None);
    state
        .cloud_policy
        .persist_state(state, &handle.identity, handle.revision)
        .await;
    Ok(json!({
        "remotes": stored,
        "remoteCount": stored.len(),
        "cached": false,
        "refreshedAt": now,
    }))
}

pub(crate) async fn list_keys(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Path(remote_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let Some(device_id) = query.get("deviceId").map(String::as_str) else {
        return bad_request("deviceId query parameter is required", &trace.traceparent);
    };
    if !valid_remote_id(&remote_id) {
        return bad_request("Invalid remoteId", &trace.traceparent);
    }
    let identity = match active_identity(&state, &trace.traceparent).await {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    if let Err(failure) = resolve_cloud_hub(&state, device_id).await {
        return failure_response(&failure, &trace.traceparent);
    }
    let db = state.db.lock().await;
    let Ok(Some(remote)) = registry::get_cloud_ir_remote(&db, device_id, &identity.0, &remote_id)
    else {
        return problem_typed(
            StatusCode::NOT_FOUND,
            "Cloud IR remote not found",
            "Remote not found in cached inventory for this hub",
            &trace.traceparent,
            "TUYA_IR_NOT_FOUND",
            "lookup",
            false,
        );
    };
    match registry::list_cloud_ir_keys(&db, device_id, &remote_id) {
        Ok(keys) => Json(json!({ "remote": remote, "keys": keys, "cached": true })).into_response(),
        Err(err) => problem_typed(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Storage error",
            &err,
            &trace.traceparent,
            "TUYA_STORAGE_ERROR",
            "storage",
            true,
        ),
    }
}

pub(crate) async fn refresh_keys(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Path(remote_id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let Some(device_id) = body.get("deviceId").and_then(Value::as_str) else {
        return bad_request("deviceId is required", &trace.traceparent);
    };
    if !valid_remote_id(&remote_id) {
        return bad_request("Invalid remoteId", &trace.traceparent);
    }
    let identity = match active_identity(&state, &trace.traceparent).await {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let key = format!(
        "ir-keys:{}:{}:{}:{}",
        identity.0, identity.1, device_id, remote_id
    );
    let policy = state.cloud_policy.clone();
    let st = state.clone();
    let dev = device_id.to_owned();
    let rid = remote_id.clone();
    let ident = identity.0.clone();
    let result = policy
        .coalesced(key, "ir_inventory", ident.clone(), move || {
            let st = st.clone();
            async move { run_refresh_keys(&st, &dev, &rid, &ident).await }
        })
        .await;
    let _ = flush_usage(&state).await;
    match result {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
        Err(failure) => failure_response(&failure, &trace.traceparent),
    }
}

async fn run_refresh_keys(
    state: &AppState,
    device_id: &str,
    remote_id: &str,
    identity: &str,
) -> Result<Value, CloudFailure> {
    let handle = state.cloud_policy.client(state).await.map_err(|msg| {
        CloudFailure::new(
            409,
            "Tuya Cloud unavailable",
            "TUYA_CLOUD_UNAVAILABLE",
            msg,
            "config",
            false,
        )
    })?;
    let native_id = resolve_cloud_hub(state, device_id).await?;
    let remote = {
        let db = state.db.lock().await;
        registry::get_cloud_ir_remote(&db, device_id, identity, remote_id)
            .map_err(|e| {
                CloudFailure::new(
                    500,
                    "Storage error",
                    "TUYA_STORAGE_ERROR",
                    e,
                    "storage",
                    true,
                )
            })?
            .ok_or_else(|| {
                CloudFailure::new(
                    404,
                    "Cloud IR remote not found",
                    "TUYA_IR_NOT_FOUND",
                    "Refresh remote inventory before loading keys",
                    "lookup",
                    false,
                )
            })?
    };
    let now = now_iso();
    if remote.is_diy {
        let learned = tokio::time::timeout(
            Duration::from_secs(20),
            handle.client.list_ir_learning_codes(&native_id, remote_id),
        )
        .await
        .map_err(|_| {
            CloudFailure::new(
                503,
                "Timed out",
                "TUYA_CLOUD_UNREACHABLE",
                "Timed out loading DIY keys",
                "network",
                true,
            )
        })?
        .map_err(|e| map_vendor_failure(&e, "ir_inventory"))?;
        let mut db = state.db.lock().await;
        let records: Vec<CloudIrKeyRecord<'_>> = learned
            .iter()
            .map(|item| CloudIrKeyRecord {
                key_id: if item.id.is_empty() {
                    &item.key_name
                } else {
                    &item.id
                },
                key_code: &item.key_name,
                key_name: &item.key_name,
                standard_key: false,
                opaque_code: &item.code,
                climate_state_json: None,
            })
            .collect();
        registry::replace_cloud_ir_keys(&mut db, device_id, remote_id, None, None, &records, &now)
            .map_err(|e| {
                CloudFailure::new(
                    500,
                    "Storage error",
                    "TUYA_STORAGE_ERROR",
                    e,
                    "storage",
                    true,
                )
            })?;
    } else {
        let res = tokio::time::timeout(
            Duration::from_secs(20),
            handle.client.list_ir_remote_keys(&native_id, remote_id),
        )
        .await
        .map_err(|_| {
            CloudFailure::new(
                503,
                "Timed out",
                "TUYA_CLOUD_UNREACHABLE",
                "Timed out loading remote keys",
                "network",
                true,
            )
        })?
        .map_err(|e| map_vendor_failure(&e, "ir_inventory"))?;
        let id_strings: Vec<String> = res.key_list.iter().map(|k| k.key_id.to_string()).collect();
        let records: Vec<CloudIrKeyRecord<'_>> = res
            .key_list
            .iter()
            .zip(id_strings.iter())
            .map(|(k, kid)| CloudIrKeyRecord {
                key_id: kid.as_str(),
                key_code: &k.key,
                key_name: if k.key_name.is_empty() {
                    &k.key
                } else {
                    &k.key_name
                },
                standard_key: k.standard_key,
                opaque_code: "",
                climate_state_json: None,
            })
            .collect();
        let mut db = state.db.lock().await;
        registry::replace_cloud_ir_keys(
            &mut db,
            device_id,
            remote_id,
            Some(res.single_air),
            Some(res.duplicate_power),
            &records,
            &now,
        )
        .map_err(|e| {
            CloudFailure::new(
                500,
                "Storage error",
                "TUYA_STORAGE_ERROR",
                e,
                "storage",
                true,
            )
        })?;
    }
    let db = state.db.lock().await;
    let keys = registry::list_cloud_ir_keys(&db, device_id, remote_id).map_err(|e| {
        CloudFailure::new(
            500,
            "Storage error",
            "TUYA_STORAGE_ERROR",
            e,
            "storage",
            true,
        )
    })?;
    let updated_remote = registry::get_cloud_ir_remote(&db, device_id, identity, remote_id)
        .map_err(|e| {
            CloudFailure::new(
                500,
                "Storage error",
                "TUYA_STORAGE_ERROR",
                e,
                "storage",
                true,
            )
        })?;
    Ok(json!({ "remote": updated_remote, "keys": keys, "cached": false, "refreshedAt": now }))
}

pub(crate) async fn send_command(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Path(remote_id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let Some(device_id) = body.get("deviceId").and_then(Value::as_str) else {
        return bad_request("deviceId is required", &trace.traceparent);
    };
    if !valid_remote_id(&remote_id) {
        return bad_request("Invalid remoteId", &trace.traceparent);
    }
    let identity = match active_identity(&state, &trace.traceparent).await {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let native_id = match resolve_cloud_hub(&state, device_id).await {
        Ok(id) => id,
        Err(failure) => return failure_response(&failure, &trace.traceparent),
    };
    let handle = match state.cloud_policy.client(&state).await {
        Ok(h) => h,
        Err(msg) => {
            return failure_response(
                &CloudFailure::new(
                    409,
                    "Tuya Cloud unavailable",
                    "TUYA_CLOUD_UNAVAILABLE",
                    msg,
                    "config",
                    false,
                ),
                &trace.traceparent,
            )
        }
    };
    let remote = {
        let db = state.db.lock().await;
        match registry::get_cloud_ir_remote(&db, device_id, &identity.0, &remote_id) {
            Ok(Some(r)) => r,
            Ok(None) => {
                return problem_typed(
                    StatusCode::NOT_FOUND,
                    "Cloud IR remote not found",
                    "Remote not found in cached inventory for this hub",
                    &trace.traceparent,
                    "TUYA_IR_NOT_FOUND",
                    "lookup",
                    false,
                )
            }
            Err(err) => {
                return problem_typed(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Storage error",
                    &err,
                    &trace.traceparent,
                    "TUYA_STORAGE_ERROR",
                    "storage",
                    true,
                )
            }
        }
    };
    if remote.remote_kind == "unknown" {
        return problem_typed(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Unsupported remote classification",
            "Remote classification is unknown; verify remote type before sending commands",
            &trace.traceparent,
            "TUYA_IR_UNSUPPORTED",
            "validate",
            false,
        );
    }
    let send_res = if let Some(ac) = body.get("acCommand").and_then(Value::as_object) {
        if remote.remote_kind != "preset" || remote.category_id != 5 {
            return bad_request(
                "Preset AC commands are only supported on preset AC remotes (category_id=5)",
                &trace.traceparent,
            );
        }
        if remote.keys_fetched_at.is_none() {
            return problem_typed(
                StatusCode::CONFLICT,
                "Remote keys not loaded",
                "Load remote keys before sending AC commands so capability flags are verified",
                &trace.traceparent,
                "TUYA_IR_KEYS_REQUIRED",
                "validate",
                false,
            );
        }
        let Some(power) = ac
            .get("power")
            .and_then(Value::as_i64)
            .filter(|v| matches!(v, 0 | 1))
        else {
            return bad_request("acCommand.power must be 0 or 1", &trace.traceparent);
        };
        let has_scene_fields =
            ac.contains_key("mode") || ac.contains_key("temp") || ac.contains_key("wind");
        if remote.single_air == Some(true) && has_scene_fields {
            return problem_typed(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Unsupported multi-key AC scene",
                "This remote reports single_air=true and does not support multi-key AC scene commands",
                &trace.traceparent,
                "TUYA_IR_UNSUPPORTED",
                "validate",
                false,
            );
        }
        if let Some(mode) = ac.get("mode").and_then(Value::as_i64) {
            if !(0..=4).contains(&mode) {
                return bad_request("acCommand.mode must be between 0 and 4", &trace.traceparent);
            }
        }
        if let Some(temp) = ac.get("temp").and_then(Value::as_i64) {
            if !(16..=30).contains(&temp) {
                return bad_request(
                    "acCommand.temp must be between 16 and 30",
                    &trace.traceparent,
                );
            }
        }
        if let Some(wind) = ac.get("wind").and_then(Value::as_i64) {
            if !(0..=3).contains(&wind) {
                return bad_request("acCommand.wind must be between 0 and 3", &trace.traceparent);
            }
        }
        let scene = power == 1 && has_scene_fields;
        let payload = Value::Object(ac.clone());
        handle
            .client
            .send_ir_ac_command(&native_id, &remote_id, &payload, scene)
            .await
    } else if remote.remote_kind == "diy" {
        let Some(key_id) = body.get("keyId").and_then(Value::as_str) else {
            return bad_request(
                "keyId is required for DIY Cloud IR send",
                &trace.traceparent,
            );
        };
        let lookup = {
            let db = state.db.lock().await;
            registry::lookup_cloud_ir_diy_code(&db, device_id, &remote_id, key_id)
        };
        let Ok(Some((key_name, opaque_code))) = lookup else {
            return bad_request(
                "DIY keyId not found in remote cache; refresh keys first",
                &trace.traceparent,
            );
        };
        let payload = if opaque_code.is_empty() {
            json!({ "key_name": key_name, "id": key_id })
        } else {
            json!({ "code": opaque_code, "key_name": key_name })
        };
        handle
            .client
            .send_ir_learning_code(&native_id, &remote_id, &payload)
            .await
    } else {
        if remote.keys_fetched_at.is_none() {
            return problem_typed(
                StatusCode::CONFLICT,
                "Remote keys not loaded",
                "Load remote keys before sending preset key commands",
                &trace.traceparent,
                "TUYA_IR_KEYS_REQUIRED",
                "validate",
                false,
            );
        }
        let req_key = body.get("key").and_then(Value::as_str).unwrap_or("");
        let req_key_id = body.get("keyId").and_then(Value::as_i64);
        if req_key.is_empty() && req_key_id.is_none() {
            return bad_request(
                "key or keyId is required for preset IR send",
                &trace.traceparent,
            );
        }
        let cached_keys = {
            let db = state.db.lock().await;
            registry::list_cloud_ir_keys(&db, device_id, &remote_id).unwrap_or_default()
        };
        let Some(matched) = cached_keys.iter().find(|k| {
            (!req_key.is_empty() && k.key == req_key)
                || req_key_id.is_some_and(|id| k.key_id == id.to_string())
        }) else {
            return bad_request(
                "Requested key is not in this remote's verified key list",
                &trace.traceparent,
            );
        };
        let parsed_key_id = matched.key_id.parse::<i64>().ok();
        let payload = if matched.standard_key {
            json!({ "category_id": remote.category_id, "key": matched.key, "key_id": parsed_key_id })
        } else {
            json!({ "raw_key": matched.key, "key_id": parsed_key_id })
        };
        handle
            .client
            .send_ir_preset_key(&native_id, &remote_id, &payload, !matched.standard_key)
            .await
    };
    let _ = flush_usage(&state).await;
    match send_res {
        Ok(()) => {
            log_diagnostic(
                &state,
                DiagnosticEvent {
                    level: "info",
                    module: "tuya_cloud_ir",
                    device_ref: &sanitize_identifier(device_id),
                    traceparent: &trace.traceparent,
                    error_code: "",
                    stage: "command",
                    message: "Cloud IR command accepted by vendor",
                },
            )
            .await;
            Json(json!({ "ok": true, "status": "accepted_by_vendor", "remoteId": remote_id }))
                .into_response()
        }
        Err(err) => {
            state
                .cloud_policy
                .note_tuya_error(&state, &handle, &err)
                .await;
            let failure = map_vendor_failure(&err, "command");
            failure_response(&failure, &trace.traceparent)
        }
    }
}

#[cfg(test)]
#[path = "../../test/api/tuya_cloud_ir.rs"]
mod tests;
