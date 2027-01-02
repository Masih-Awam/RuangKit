//! Tuya Cloud IR DIY learning handlers: single-flight arm/check/save/cancel.

use super::auth::TraceContext;
use super::tuya_cloud_ir::{bad_request, map_vendor_failure, resolve_cloud_hub};
use super::tuya_cloud_manual::{active_identity, failure_response};
use super::util::{now_iso, problem_typed};
use crate::registry::{self, canonicalize_climate_state, ClimateIrState};
use crate::runtime::tuya_cloud_policy::{flush_usage, CloudFailure};
use crate::AppState;
use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use time::OffsetDateTime;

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
    {
        let db = state.db.lock().await;
        if let Some(rid) = remote_id {
            match registry::get_cloud_ir_remote(&db, device_id, &identity.0, rid) {
                Ok(Some(r)) if !r.is_diy => {
                    return bad_request(
                        "Cannot learn into a vendor preset remote",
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
        if matches!(
            registry::active_cloud_ir_operation(&db, device_id),
            Ok(Some(_))
        ) {
            return problem_typed(
                StatusCode::CONFLICT,
                "Cloud IR session busy",
                "A Cloud IR learn operation is already active on this hub",
                &trace.traceparent,
                "TUYA_IR_SESSION_BUSY",
                "learn",
                false,
            );
        }
    }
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
    let learning_time = match handle.client.set_ir_learning_state(&native_id, true).await {
        Ok(ts) => ts.unwrap_or_else(|| OffsetDateTime::now_utc().unix_timestamp() * 1000),
        Err(err) => {
            let _ = flush_usage(&state).await;
            return failure_response(&map_vendor_failure(&err, "ir_learn"), &trace.traceparent);
        }
    };
    let _ = flush_usage(&state).await;
    let op_id = format!("cirop_{}", uuid::Uuid::new_v4().simple());
    let now = now_iso();
    let deadline = crate::time_util::format_iso_millis(
        OffsetDateTime::now_utc() + time::Duration::seconds(60),
    );
    let db = state.db.lock().await;
    if let Err(err) = registry::insert_cloud_ir_operation(
        &db,
        &op_id,
        device_id,
        &identity.0,
        remote_id,
        remote_name,
        category_id,
        key_name,
        climate_json.as_deref(),
        Some(learning_time),
        request_id,
        &now,
        &deadline,
    ) {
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
    let op = ops.into_iter().find(|o| o.id == op_id);
    Json(json!({ "operation": op })).into_response()
}

pub(crate) async fn learn_check(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    let Some(op_id) = body.get("operationId").and_then(Value::as_str) else {
        return bad_request("operationId is required", &trace.traceparent);
    };
    let (op, identity, _) = {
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
    if op.state != "waiting" {
        return Json(json!({ "operation": op })).into_response();
    }
    let native_id = match resolve_cloud_hub(&state, &op.device_id).await {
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
    let ts = op.learning_time.unwrap_or(0);
    let captured = match handle.client.get_ir_learned_code(&native_id, ts).await {
        Ok(code) => code,
        Err(err) => {
            let _ = flush_usage(&state).await;
            return failure_response(&map_vendor_failure(&err, "ir_learn"), &trace.traceparent);
        }
    };
    if let Some(code) = captured {
        let _ = handle.client.set_ir_learning_state(&native_id, false).await;
        let _ = flush_usage(&state).await;
        let now = now_iso();
        let db = state.db.lock().await;
        let _ = registry::update_cloud_ir_operation_state(
            &db,
            op_id,
            "captured",
            Some(&code),
            None,
            None,
            false,
            &now,
        );
        let ops =
            registry::list_cloud_ir_operations(&db, &op.device_id, &identity).unwrap_or_default();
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
    let (op, identity, captured) = {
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
    let Some(code) = captured.filter(|c| !c.is_empty()) else {
        return bad_request("No captured IR signal to save yet", &trace.traceparent);
    };
    let native_id = match resolve_cloud_hub(&state, &op.device_id).await {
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
    let now = now_iso();
    let saved_remote_id = if let Some(ref rid) = op.remote_id {
        let payload = json!({ "code": code, "key_name": op.key_name });
        if let Err(err) = handle
            .client
            .update_ir_learning_code(&native_id, rid, &payload)
            .await
        {
            let _ = flush_usage(&state).await;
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
                return problem_typed(StatusCode::BAD_GATEWAY, "Ambiguous save outcome", "Vendor accepted save without returning remote_id; refresh remote list to reconcile", &trace.traceparent, "TUYA_CLOUD_PROTOCOL_ERROR", "ir_learn", true);
            }
            Err(err) => {
                let _ = flush_usage(&state).await;
                return failure_response(&map_vendor_failure(&err, "ir_learn"), &trace.traceparent);
            }
        }
    };
    let _ = flush_usage(&state).await;
    let db = state.db.lock().await;
    let _ = registry::update_cloud_ir_operation_state(
        &db,
        op_id,
        "saved",
        None,
        Some(&saved_remote_id),
        None,
        false,
        &now,
    );
    let ops = registry::list_cloud_ir_operations(&db, &op.device_id, &identity).unwrap_or_default();
    Json(json!({ "operation": ops.into_iter().find(|o| o.id == op_id), "remoteId": saved_remote_id })).into_response()
}

pub(crate) async fn cancel_operation(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Path(op_id): Path<String>,
) -> Response {
    let (op, identity, _) = {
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
    let mut cleanup_required = op.cleanup_required;
    if op.state == "waiting" {
        if let (Ok(native_id), Ok(handle)) = (
            resolve_cloud_hub(&state, &op.device_id).await,
            state.cloud_policy.client(&state).await,
        ) {
            if handle
                .client
                .set_ir_learning_state(&native_id, false)
                .await
                .is_ok()
            {
                cleanup_required = false;
            }
            let _ = flush_usage(&state).await;
        }
    } else {
        cleanup_required = false;
    }
    let now = now_iso();
    let db = state.db.lock().await;
    let _ = registry::update_cloud_ir_operation_state(
        &db,
        &op_id,
        "cancelled",
        None,
        None,
        None,
        cleanup_required,
        &now,
    );
    let ops = registry::list_cloud_ir_operations(&db, &op.device_id, &identity).unwrap_or_default();
    Json(json!({ "operation": ops.into_iter().find(|o| o.id == op_id) })).into_response()
}
