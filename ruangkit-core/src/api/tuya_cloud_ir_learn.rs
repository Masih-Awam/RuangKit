//! Tuya Cloud IR DIY learning handlers: atomic reservation, single-flight arm/check/save/cancel,
//! deadline enforcement, and explicit disarm remediation.

use super::auth::TraceContext;
use super::tuya_cloud_ir::{bad_request, map_vendor_failure, resolve_cloud_hub};
use super::tuya_cloud_manual::{active_identity, failure_response};
use super::util::{now_iso, problem_typed};
use crate::registry::{self, canonicalize_climate_state, ClimateIrState};
use crate::runtime::tuya_cloud_policy::{flush_usage, CloudFailure};
use crate::tuya_cloud::TuyaCloudError;
use crate::AppState;
use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

pub(crate) async fn list_operations(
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
    match registry::list_cloud_ir_operations(&db, device_id, &identity.0) {
        Ok(operations) => Json(json!({ "operations": operations })).into_response(),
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

pub(crate) async fn learn_start(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    let Some(device_id) = body.get("deviceId").and_then(Value::as_str) else {
        return bad_request("deviceId is required", &trace.traceparent);
    };
    let Some(remote_name) = body
        .get("remoteName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 64)
    else {
        return bad_request("remoteName (1..64 chars) is required", &trace.traceparent);
    };
    let Some(key_name) = body
        .get("keyName")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 64)
    else {
        return bad_request("keyName (1..64 chars) is required", &trace.traceparent);
    };
    let category_id = body.get("categoryId").and_then(Value::as_i64).unwrap_or(11);
    let remote_id = body
        .get("remoteId")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let request_id = body.get("requestId").and_then(Value::as_str).unwrap_or("");
    let climate_json = match body.get("climateState") {
        None | Some(Value::Null) => None,
        Some(val) => {
            let parsed: ClimateIrState = match serde_json::from_value(val.clone()) {
                Ok(c) => c,
                Err(_) => return bad_request("Invalid climateState", &trace.traceparent),
            };
            match canonicalize_climate_state(&parsed) {
                Ok((_, _, json)) => Some(json),
                Err(msg) => return bad_request(&msg, &trace.traceparent),
            }
        }
    };
    let identity = match active_identity(&state, &trace.traceparent).await {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let native_id = match resolve_cloud_hub(&state, device_id).await {
        Ok(id) => id,
        Err(failure) => return failure_response(&failure, &trace.traceparent),
    };
    let handle = match state.cloud_policy.client(&state).await {
        Ok(h) if h.identity == identity.0 => h,
        Ok(_) => {
            return problem_typed(
                StatusCode::CONFLICT,
                "Tuya Cloud configuration changed",
                "Active Cloud configuration changed",
                &trace.traceparent,
                "TUYA_CLOUD_CONFIG_CHANGED",
                "validate",
                true,
            )
        }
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
    let op_id = format!("cirop_{}", uuid::Uuid::new_v4().simple());
    let now = now_iso();
    let deadline = crate::time_util::format_iso_millis(
        OffsetDateTime::now_utc() + time::Duration::seconds(60),
    );
    {
        let mut db = state.db.lock().await;
        if let Some(rid) = remote_id {
            match registry::get_cloud_ir_remote(&db, device_id, &identity.0, rid) {
                Ok(Some(r)) if r.remote_kind != "diy" => {
                    return bad_request(
                        "Only verified DIY remotes support learning new buttons",
                        &trace.traceparent,
                    );
                }
                Ok(Some(_)) => {}
                Ok(None) => {
                    return bad_request(
                        "Target DIY remoteId not found in cache",
                        &trace.traceparent,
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
                    );
                }
            }
        }
        if let Err(err) = registry::reserve_cloud_ir_operation(
            &mut db,
            &op_id,
            device_id,
            &identity.0,
            remote_id,
            remote_name,
            category_id,
            key_name,
            climate_json.as_deref(),
            request_id,
            &now,
            &deadline,
        ) {
            if err == "TUYA_IR_SESSION_BUSY" {
                return problem_typed(
                    StatusCode::CONFLICT,
                    "Cloud IR session busy",
                    "A Cloud IR learn operation or pending disarm cleanup is already active on this hub",
                    &trace.traceparent,
                    "TUYA_IR_SESSION_BUSY",
                    "learn",
                    false,
                );
            }
            return problem_typed(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Storage error",
                &err,
                &trace.traceparent,
                "TUYA_STORAGE_ERROR",
                "storage",
                true,
            );
        }
    }
    let learning_time = match handle.client.set_ir_learning_state(&native_id, true).await {
        Ok(Some(ts)) if ts > 0 => ts,
        Ok(_) => {
            let _ = handle.client.set_ir_learning_state(&native_id, false).await;
            let _ = flush_usage(&state).await;
            let db = state.db.lock().await;
            let _ = registry::delete_cloud_ir_operation(&db, &op_id);
            return problem_typed(
                StatusCode::BAD_GATEWAY,
                "Missing learning timestamp",
                "Tuya Cloud did not return a valid learning_time correlation timestamp",
                &trace.traceparent,
                "TUYA_CLOUD_PROTOCOL_ERROR",
                "ir_learn",
                false,
            );
        }
        Err(err) => {
            let _ = flush_usage(&state).await;
            let db = state.db.lock().await;
            let _ = registry::delete_cloud_ir_operation(&db, &op_id);
            return failure_response(&map_vendor_failure(&err, "ir_learn"), &trace.traceparent);
        }
    };
    let _ = flush_usage(&state).await;
    let armed_now = now_iso();
    let db = state.db.lock().await;
    if let Err(err) =
        registry::mark_cloud_ir_operation_armed(&db, &op_id, learning_time, &armed_now)
    {
        return problem_typed(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Storage error",
            &err,
            &trace.traceparent,
            "TUYA_STORAGE_ERROR",
            "storage",
            true,
        );
    }
    let ops = registry::list_cloud_ir_operations(&db, device_id, &identity.0).unwrap_or_default();
    Json(json!({ "operation": ops.into_iter().find(|o| o.id == op_id) })).into_response()
}

pub(crate) async fn learn_check(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    let Some(op_id) = body.get("operationId").and_then(Value::as_str) else {
        return bad_request("operationId is required", &trace.traceparent);
    };
    let active = match active_identity(&state, &trace.traceparent).await {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let (op, op_identity, _) = {
        let db = state.db.lock().await;
        match registry::get_cloud_ir_operation_with_secret(&db, op_id) {
            Ok(Some(row)) => row,
            Ok(None) => {
                return problem_typed(
                    StatusCode::NOT_FOUND,
                    "Not found",
                    "Cloud IR operation not found",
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
    if op_identity != active.0 {
        return problem_typed(
            StatusCode::CONFLICT,
            "Configuration changed",
            "Operation belongs to a different Cloud configuration",
            &trace.traceparent,
            "TUYA_CLOUD_CONFIG_CHANGED",
            "validate",
            false,
        );
    }
    let native_id = match resolve_cloud_hub(&state, &op.device_id).await {
        Ok(id) => id,
        Err(failure) => return failure_response(&failure, &trace.traceparent),
    };
    if op.state != "waiting" {
        return Json(json!({ "operation": op })).into_response();
    }
    let handle = match state.cloud_policy.client(&state).await {
        Ok(h) if h.identity == op_identity => h,
        Ok(_) => {
            return problem_typed(
                StatusCode::CONFLICT,
                "Configuration changed",
                "Active Cloud configuration changed",
                &trace.traceparent,
                "TUYA_CLOUD_CONFIG_CHANGED",
                "validate",
                false,
            )
        }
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
    let expired = OffsetDateTime::parse(&op.deadline_at, &Rfc3339)
        .map(|dl| OffsetDateTime::now_utc() > dl)
        .unwrap_or(false);
    if expired {
        let disarm_ok = handle
            .client
            .set_ir_learning_state(&native_id, false)
            .await
            .is_ok();
        let _ = flush_usage(&state).await;
        let now = now_iso();
        let err_code = if disarm_ok {
            None
        } else {
            Some("TUYA_CLOUD_DISARM_FAILED")
        };
        let db = state.db.lock().await;
        let _ = registry::update_cloud_ir_operation_state(
            &db,
            op_id,
            "timed_out",
            None,
            None,
            err_code,
            !disarm_ok,
            &now,
        );
        let ops = registry::list_cloud_ir_operations(&db, &op.device_id, &op_identity)
            .unwrap_or_default();
        return Json(json!({ "operation": ops.into_iter().find(|o| o.id == op_id) }))
            .into_response();
    }
    let Some(ts) = op.learning_time.filter(|t| *t > 0) else {
        return problem_typed(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Missing learning timestamp",
            "Operation has no valid learning_time correlation timestamp",
            &trace.traceparent,
            "TUYA_CLOUD_PROTOCOL_ERROR",
            "ir_learn",
            false,
        );
    };
    let captured = match handle.client.get_ir_learned_code(&native_id, ts).await {
        Ok(code) => code,
        Err(err) => {
            let _ = flush_usage(&state).await;
            return failure_response(&map_vendor_failure(&err, "ir_learn"), &trace.traceparent);
        }
    };
    if let Some(code) = captured {
        let disarm_ok = handle
            .client
            .set_ir_learning_state(&native_id, false)
            .await
            .is_ok();
        let _ = flush_usage(&state).await;
        let now = now_iso();
        let err_code = if disarm_ok {
            None
        } else {
            Some("TUYA_CLOUD_DISARM_FAILED")
        };
        let db = state.db.lock().await;
        let _ = registry::update_cloud_ir_operation_state(
            &db,
            op_id,
            "captured",
            Some(&code),
            None,
            err_code,
            !disarm_ok,
            &now,
        );
        let ops = registry::list_cloud_ir_operations(&db, &op.device_id, &op_identity)
            .unwrap_or_default();
        return Json(json!({ "operation": ops.into_iter().find(|o| o.id == op_id) }))
            .into_response();
    }
    let _ = flush_usage(&state).await;
    Json(json!({ "operation": op })).into_response()
}

pub(crate) async fn learn_save(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    let Some(op_id) = body.get("operationId").and_then(Value::as_str) else {
        return bad_request("operationId is required", &trace.traceparent);
    };
    let active = match active_identity(&state, &trace.traceparent).await {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let (op, op_identity, captured) = {
        let db = state.db.lock().await;
        match registry::get_cloud_ir_operation_with_secret(&db, op_id) {
            Ok(Some(row)) => row,
            Ok(None) => {
                return problem_typed(
                    StatusCode::NOT_FOUND,
                    "Not found",
                    "Cloud IR operation not found",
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
    if op_identity != active.0 {
        return problem_typed(
            StatusCode::CONFLICT,
            "Configuration changed",
            "Operation belongs to a different Cloud configuration",
            &trace.traceparent,
            "TUYA_CLOUD_CONFIG_CHANGED",
            "validate",
            false,
        );
    }
    let native_id = match resolve_cloud_hub(&state, &op.device_id).await {
        Ok(id) => id,
        Err(failure) => return failure_response(&failure, &trace.traceparent),
    };
    if op.state == "saved" {
        return Json(json!({ "operation": op, "remoteId": op.remote_id })).into_response();
    }
    let Some(code) = captured.filter(|c| !c.is_empty()) else {
        return bad_request("No captured IR signal to save yet", &trace.traceparent);
    };
    let handle = match state.cloud_policy.client(&state).await {
        Ok(h) if h.identity == op_identity => h,
        Ok(_) => {
            return problem_typed(
                StatusCode::CONFLICT,
                "Configuration changed",
                "Active Cloud configuration changed",
                &trace.traceparent,
                "TUYA_CLOUD_CONFIG_CHANGED",
                "validate",
                false,
            )
        }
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
    let now = now_iso();
    {
        let db = state.db.lock().await;
        match registry::try_begin_cloud_ir_save(&db, op_id, &now) {
            Ok(true) => {}
            Ok(false) => {
                return problem_typed(
                    StatusCode::CONFLICT,
                    "Save conflict",
                    "Operation is already saving or not in captured state",
                    &trace.traceparent,
                    "TUYA_IR_SESSION_BUSY",
                    "save",
                    false,
                );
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
    }
    let saved_remote_id = if let Some(ref rid) = op.remote_id {
        let payload = json!({ "code": code, "key_name": op.key_name });
        if let Err(err) = handle
            .client
            .update_ir_learning_code(&native_id, rid, &payload)
            .await
        {
            let _ = flush_usage(&state).await;
            let next_state = if matches!(err, TuyaCloudError::Transport) {
                "unknown"
            } else {
                "captured"
            };
            let db = state.db.lock().await;
            let _ = registry::update_cloud_ir_operation_state(
                &db,
                op_id,
                next_state,
                None,
                None,
                Some(err.code()),
                op.cleanup_required,
                &now_iso(),
            );
            return failure_response(&map_vendor_failure(&err, "ir_learn"), &trace.traceparent);
        }
        rid.clone()
    } else {
        let payload = json!({ "remote_name": op.remote_name, "category_id": op.category_id, "code": code, "key_name": op.key_name });
        match handle
            .client
            .save_ir_learning_code(&native_id, &payload)
            .await
        {
            Ok(Some(rid)) => rid,
            Ok(None) => {
                let _ = flush_usage(&state).await;
                let db = state.db.lock().await;
                let _ = registry::update_cloud_ir_operation_state(
                    &db,
                    op_id,
                    "unknown",
                    None,
                    None,
                    Some("TUYA_CLOUD_SAVE_AMBIGUOUS"),
                    op.cleanup_required,
                    &now_iso(),
                );
                return problem_typed(StatusCode::BAD_GATEWAY, "Ambiguous save outcome", "Vendor accepted save without returning remote_id; refresh remote list to reconcile", &trace.traceparent, "TUYA_CLOUD_PROTOCOL_ERROR", "ir_learn", true);
            }
            Err(err) => {
                let _ = flush_usage(&state).await;
                let next_state = if matches!(err, TuyaCloudError::Transport) {
                    "unknown"
                } else {
                    "captured"
                };
                let db = state.db.lock().await;
                let _ = registry::update_cloud_ir_operation_state(
                    &db,
                    op_id,
                    next_state,
                    None,
                    None,
                    Some(err.code()),
                    op.cleanup_required,
                    &now_iso(),
                );
                return failure_response(&map_vendor_failure(&err, "ir_learn"), &trace.traceparent);
            }
        }
    };
    let _ = flush_usage(&state).await;
    let done_now = now_iso();
    let db = state.db.lock().await;
    let _ = registry::update_cloud_ir_operation_state(
        &db,
        op_id,
        "saved",
        None,
        Some(&saved_remote_id),
        None,
        op.cleanup_required,
        &done_now,
    );
    let ops =
        registry::list_cloud_ir_operations(&db, &op.device_id, &op_identity).unwrap_or_default();
    Json(json!({ "operation": ops.into_iter().find(|o| o.id == op_id), "remoteId": saved_remote_id })).into_response()
}

pub(crate) async fn cancel_operation(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Path(op_id): Path<String>,
) -> Response {
    let active = match active_identity(&state, &trace.traceparent).await {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let (op, op_identity, _) = {
        let db = state.db.lock().await;
        match registry::get_cloud_ir_operation_with_secret(&db, &op_id) {
            Ok(Some(row)) => row,
            Ok(None) => {
                return problem_typed(
                    StatusCode::NOT_FOUND,
                    "Not found",
                    "Cloud IR operation not found",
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
    if op_identity != active.0 {
        return problem_typed(
            StatusCode::CONFLICT,
            "Configuration changed",
            "Operation belongs to a different Cloud configuration",
            &trace.traceparent,
            "TUYA_CLOUD_CONFIG_CHANGED",
            "validate",
            false,
        );
    }
    let native_id = match resolve_cloud_hub(&state, &op.device_id).await {
        Ok(id) => id,
        Err(failure) => return failure_response(&failure, &trace.traceparent),
    };
    let mut cleanup_required = op.cleanup_required;
    let mut error_code = None;
    if op.state == "waiting" || op.cleanup_required {
        match state.cloud_policy.client(&state).await {
            Ok(handle) if handle.identity == op_identity => {
                let disarm_ok = handle
                    .client
                    .set_ir_learning_state(&native_id, false)
                    .await
                    .is_ok();
                let _ = flush_usage(&state).await;
                cleanup_required = !disarm_ok;
                if !disarm_ok {
                    error_code = Some("TUYA_CLOUD_DISARM_FAILED");
                }
            }
            _ => {
                cleanup_required = true;
                error_code = Some("TUYA_CLOUD_DISARM_FAILED");
            }
        }
    }
    let now = now_iso();
    let db = state.db.lock().await;
    let _ = registry::update_cloud_ir_operation_state(
        &db,
        &op_id,
        "cancelled",
        None,
        None,
        error_code,
        cleanup_required,
        &now,
    );
    let ops =
        registry::list_cloud_ir_operations(&db, &op.device_id, &op_identity).unwrap_or_default();
    Json(json!({ "operation": ops.into_iter().find(|o| o.id == op_id) })).into_response()
}

pub(crate) async fn remediate_operation(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Path(op_id): Path<String>,
) -> Response {
    let active = match active_identity(&state, &trace.traceparent).await {
        Ok(id) => id,
        Err(resp) => return resp,
    };
    let (op, op_identity, _) = {
        let db = state.db.lock().await;
        match registry::get_cloud_ir_operation_with_secret(&db, &op_id) {
            Ok(Some(row)) => row,
            Ok(None) => {
                return problem_typed(
                    StatusCode::NOT_FOUND,
                    "Not found",
                    "Cloud IR operation not found",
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
    if op_identity != active.0 {
        return problem_typed(
            StatusCode::CONFLICT,
            "Configuration changed",
            "Operation belongs to a different Cloud configuration",
            &trace.traceparent,
            "TUYA_CLOUD_CONFIG_CHANGED",
            "validate",
            false,
        );
    }
    let native_id = match resolve_cloud_hub(&state, &op.device_id).await {
        Ok(id) => id,
        Err(failure) => return failure_response(&failure, &trace.traceparent),
    };
    if !op.cleanup_required {
        return Json(json!({ "operation": op })).into_response();
    }
    let handle = match state.cloud_policy.client(&state).await {
        Ok(h) if h.identity == op_identity => h,
        Ok(_) => {
            return problem_typed(
                StatusCode::CONFLICT,
                "Configuration changed",
                "Active Cloud configuration changed",
                &trace.traceparent,
                "TUYA_CLOUD_CONFIG_CHANGED",
                "validate",
                false,
            )
        }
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
    if let Err(err) = handle.client.set_ir_learning_state(&native_id, false).await {
        let _ = flush_usage(&state).await;
        return failure_response(&map_vendor_failure(&err, "ir_learn"), &trace.traceparent);
    }
    let _ = flush_usage(&state).await;
    let now = now_iso();
    let db = state.db.lock().await;
    let _ = registry::update_cloud_ir_operation_state(
        &db, &op_id, &op.state, None, None, None, false, &now,
    );
    let ops =
        registry::list_cloud_ir_operations(&db, &op.device_id, &op_identity).unwrap_or_default();
    Json(json!({ "operation": ops.into_iter().find(|o| o.id == op_id) })).into_response()
}
