//! Namespaced Tuya Local IR REST API: async learn operations, transactional
//! remote/code library CRUD and canonical action playback through the shared
//! command journal. Raw IR payloads are accepted on write only and never
//! returned by list/get metadata endpoints.

use crate::api::auth::{AuthContext, TraceContext};
use crate::api::util::{now_iso, problem_typed};
use crate::domain::{CommandRequest, CommandStatus};
use crate::registry::{
    self, canonicalize_climate_state, ir_capability_id, ClimateIrState, IrCodeView,
    IrOperationView, IrRemoteView,
};
use crate::runtime::ir::{cancel_operation, remediate_operation, start_learn_with_climate};
use crate::tuya_ir::{
    parse_learned_report, IR_ENCODING_WIFI_SYSTEM_BASE64, IR_PROFILE_WIFI_SYSTEM,
};
use crate::AppState;
use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::collections::HashMap;

use super::tuya_ir_helpers::{
    bad_request, ensure_local_ir_capable, runtime_failure, valid_canonical,
};

pub(crate) async fn learn(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    let traceparent = trace.traceparent.clone();
    let Some(device_id) = body.get("deviceId").and_then(Value::as_str) else {
        return bad_request("deviceId is required", &traceparent, "TUYA_INVALID_REQUEST");
    };
    let Some(remote) = body.get("remote").and_then(Value::as_str) else {
        return bad_request(
            "remote name is required",
            &traceparent,
            "TUYA_INVALID_REQUEST",
        );
    };
    let Some(command) = body.get("command").and_then(Value::as_str) else {
        return bad_request(
            "command name is required",
            &traceparent,
            "TUYA_INVALID_REQUEST",
        );
    };
    let timeout = body.get("timeoutSeconds").and_then(Value::as_u64);
    if let Some(timeout) = timeout {
        if !(5..=120).contains(&timeout) {
            return bad_request(
                "timeoutSeconds must be within 5..120",
                &traceparent,
                "TUYA_INVALID_REQUEST",
            );
        }
    }
    let overwrite = body
        .get("overwrite")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let request_id = match body.get("requestId") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) if !value.is_empty() && value.len() <= 128 => {
            Some(value.as_str())
        }
        Some(_) => {
            return bad_request(
                "requestId must be a non-empty string of at most 128 characters",
                &traceparent,
                "TUYA_INVALID_REQUEST",
            )
        }
    };
    let climate_state = match body.get("climateState") {
        None | Some(Value::Null) => None,
        Some(value) => {
            let parsed: ClimateIrState = match serde_json::from_value(value.clone()) {
                Ok(parsed) => parsed,
                Err(_) => {
                    return bad_request(
                        "climateState must be a valid AC state object",
                        &traceparent,
                        "TUYA_INVALID_REQUEST",
                    )
                }
            };
            match canonicalize_climate_state(&parsed) {
                Ok((canonical, _, _)) => Some(canonical),
                Err(error) => {
                    return bad_request(&error, &traceparent, "TUYA_INVALID_REQUEST");
                }
            }
        }
    };
    if let Err(response) = ensure_local_ir_capable(&state, device_id, &traceparent).await {
        return response;
    }
    match start_learn_with_climate(
        state,
        device_id,
        remote,
        command,
        timeout,
        overwrite,
        request_id,
        climate_state,
    )
    .await
    {
        Ok(operation) => (StatusCode::ACCEPTED, Json(operation)).into_response(),
        Err(error) => runtime_failure(error, &traceparent),
    }
}

pub(crate) async fn list_operations(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let limit = query
        .get("limit")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(50)
        .clamp(1, 100);
    let device_id = query.get("deviceId").map(String::as_str);
    if let Some(device_id) = device_id {
        if !valid_canonical(device_id) {
            return bad_request("Invalid canonical device ID", "", "TUYA_INVALID_REQUEST");
        }
    }
    let db = state.db.lock().await;
    match registry::list_ir_operations(&db, device_id, limit) {
        Ok(operations) => Json(json!({"operations": operations})).into_response(),
        Err(error) => problem_typed(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            &error,
            "",
            "TUYA_STORAGE_ERROR",
            "query",
            true,
        ),
    }
}

pub(crate) async fn get_operation(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> Response {
    let db = state.db.lock().await;
    match registry::get_ir_operation(&db, &id) {
        Ok(Some(operation)) => Json(operation).into_response(),
        Ok(None) => problem_typed(
            StatusCode::NOT_FOUND,
            "IR operation not found",
            "No retained IR operation with this ID exists",
            "",
            "TUYA_IR_NOT_FOUND",
            "lookup",
            false,
        ),
        Err(error) => problem_typed(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            &error,
            "",
            "TUYA_STORAGE_ERROR",
            "query",
            true,
        ),
    }
}

pub(crate) async fn cancel(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
    Path(id): Path<String>,
) -> Response {
    match cancel_operation(&state, &id).await {
        Ok(operation) => Json(operation).into_response(),
        Err(error) => runtime_failure(error, &trace.traceparent),
    }
}

pub(crate) async fn remediate_operation_handler(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
    Path(id): Path<String>,
) -> Response {
    match remediate_operation(&state, &id).await {
        Ok(operation) => Json(operation).into_response(),
        Err(error) => runtime_failure(error, &trace.traceparent),
    }
}

pub(crate) async fn list_remotes(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let Some(device_id) = query.get("deviceId").map(String::as_str) else {
        return bad_request(
            "deviceId query parameter is required",
            "",
            "TUYA_INVALID_REQUEST",
        );
    };
    let db = state.db.lock().await;
    match registry::list_ir_remotes(&db, device_id) {
        Ok(remotes) => {
            Json(json!({"remoteCount": remotes.len(), "remotes": remotes})).into_response()
        }
        Err(error) => {
            let status = if error.contains("not found") || error.contains("removed") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            problem_typed(
                status,
                "Invalid IR remote query",
                &error,
                "",
                "TUYA_INVALID_REQUEST",
                "query",
                false,
            )
        }
    }
}

pub(crate) async fn create_remote(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    let traceparent = trace.traceparent.clone();
    let Some(device_id) = body.get("deviceId").and_then(Value::as_str) else {
        return bad_request("deviceId is required", &traceparent, "TUYA_INVALID_REQUEST");
    };
    let Some(name) = body.get("name").and_then(Value::as_str) else {
        return bad_request(
            "remote name is required",
            &traceparent,
            "TUYA_INVALID_REQUEST",
        );
    };
    let remote_type = match body.get("remoteType") {
        None | Some(Value::Null) => "generic",
        Some(Value::String(value)) if registry::valid_remote_type(value) => value.as_str(),
        Some(_) => {
            return bad_request(
                "remoteType must be 'generic' or 'ac'",
                &traceparent,
                "TUYA_INVALID_REQUEST",
            )
        }
    };
    if let Err(response) = ensure_local_ir_capable(&state, device_id, &traceparent).await {
        return response;
    }
    let db = state.db.lock().await;
    match registry::create_ir_remote_with_type(&db, device_id, name, remote_type) {
        Ok(remote) => {
            drop(db);
            emit_library_event(&state, device_id).await;
            (StatusCode::CREATED, Json(remote)).into_response()
        }
        Err(error) => {
            let status = if error.contains("already exists") {
                StatusCode::CONFLICT
            } else {
                StatusCode::BAD_REQUEST
            };
            problem_typed(
                status,
                "Invalid IR remote",
                &error,
                &traceparent,
                "TUYA_IR_INVALID_NAME",
                "create",
                false,
            )
        }
    }
}

pub(crate) async fn get_remote(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> Response {
    let db = state.db.lock().await;
    match registry::get_ir_remote(&db, &id) {
        Ok(Some(remote)) => Json(remote).into_response(),
        Ok(None) => problem_typed(
            StatusCode::NOT_FOUND,
            "IR remote not found",
            "No IR remote with this ID exists",
            "",
            "TUYA_IR_NOT_FOUND",
            "lookup",
            false,
        ),
        Err(error) => problem_typed(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            &error,
            "",
            "TUYA_STORAGE_ERROR",
            "query",
            true,
        ),
    }
}

pub(crate) async fn rename_remote(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let traceparent = trace.traceparent.clone();
    let Some(name) = body.get("name").and_then(Value::as_str) else {
        return bad_request("name is required", &traceparent, "TUYA_INVALID_REQUEST");
    };
    let db = state.db.lock().await;
    match registry::rename_ir_remote(&db, &id, name) {
        Ok(remote) => {
            drop(db);
            emit_library_event(&state, &remote.device_id).await;
            Json(remote).into_response()
        }
        Err(error) => {
            let status = if error.contains("not found") {
                StatusCode::NOT_FOUND
            } else if error.contains("already exists") {
                StatusCode::CONFLICT
            } else {
                StatusCode::BAD_REQUEST
            };
            problem_typed(
                status,
                "Invalid IR remote rename",
                &error,
                &traceparent,
                "TUYA_INVALID_REQUEST",
                "rename",
                false,
            )
        }
    }
}

pub(crate) async fn delete_remote(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> Response {
    let db = state.db.lock().await;
    match registry::delete_ir_remote(&db, &id) {
        Ok(remote) => {
            drop(db);
            emit_library_event(&state, &remote.device_id).await;
            Json(json!({"ok": true, "id": id, "removed": true})).into_response()
        }
        Err(error) => {
            let status = if error.contains("not found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            problem_typed(
                status,
                "Invalid IR remote delete",
                &error,
                "",
                "TUYA_INVALID_REQUEST",
                "delete",
                false,
            )
        }
    }
}

pub(crate) async fn list_codes(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Path(remote_id): Path<String>,
) -> Response {
    let db = state.db.lock().await;
    match registry::list_ir_codes(&db, &remote_id) {
        Ok(codes) => Json(json!({"codes": codes})).into_response(),
        Err(error) => {
            let status = if error.contains("not found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            problem_typed(
                status,
                "Invalid IR code query",
                &error,
                "",
                "TUYA_INVALID_REQUEST",
                "query",
                false,
            )
        }
    }
}

pub(crate) async fn create_code(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
    Path(remote_id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let traceparent = trace.traceparent.clone();
    let Some(command_name) = body.get("commandName").and_then(Value::as_str) else {
        return bad_request(
            "commandName is required",
            &traceparent,
            "TUYA_INVALID_REQUEST",
        );
    };
    let Some(raw_code) = body.get("rawCode").and_then(Value::as_str) else {
        return bad_request(
            "rawCode is required on write",
            &traceparent,
            "TUYA_INVALID_REQUEST",
        );
    };
    let report = match parse_learned_report(&Value::String(raw_code.to_owned())) {
        Ok(report) => report,
        Err(error) => {
            return problem_typed(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Invalid IR code payload",
                &error.to_string(),
                &traceparent,
                error.code_str(),
                error.stage,
                false,
            )
        }
    };
    let overwrite = body
        .get("overwrite")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let head = body
        .get("head")
        .and_then(Value::as_str)
        .or(report.head.as_deref());
    let device_id = {
        let db = state.db.lock().await;
        let Some(remote) = registry::get_ir_remote(&db, &remote_id).ok().flatten() else {
            return problem_typed(
                StatusCode::NOT_FOUND,
                "IR remote not found",
                "No IR remote with this ID exists",
                &traceparent,
                "TUYA_IR_NOT_FOUND",
                "lookup",
                false,
            );
        };
        remote.device_id
    };
    if let Err(response) = ensure_local_ir_capable(&state, &device_id, &traceparent).await {
        return response;
    }
    let code = {
        let db = state.db.lock().await;
        match registry::upsert_ir_code(
            &db,
            &remote_id,
            command_name,
            IR_ENCODING_WIFI_SYSTEM_BASE64,
            &report.raw_base64,
            head,
            IR_PROFILE_WIFI_SYSTEM,
            overwrite,
        ) {
            Ok(view) => view,
            Err(error) => {
                let status = if error.contains("TUYA_IR_COMMAND_EXISTS") {
                    StatusCode::CONFLICT
                } else if error.contains("not found") {
                    StatusCode::NOT_FOUND
                } else {
                    StatusCode::UNPROCESSABLE_ENTITY
                };
                return problem_typed(
                    status,
                    "Invalid IR code",
                    &error,
                    &traceparent,
                    if error.contains("TUYA_IR_COMMAND_EXISTS") {
                        "TUYA_IR_COMMAND_EXISTS"
                    } else {
                        "TUYA_IR_INVALID_CODE"
                    },
                    "create",
                    false,
                );
            }
        }
    };
    emit_library_event(&state, &device_id).await;
    (StatusCode::CREATED, Json(code)).into_response()
}

pub(crate) async fn rename_code(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let traceparent = trace.traceparent.clone();
    let Some(command_name) = body.get("commandName").and_then(Value::as_str) else {
        return bad_request(
            "commandName is required",
            &traceparent,
            "TUYA_INVALID_REQUEST",
        );
    };
    let code = {
        let db = state.db.lock().await;
        registry::rename_ir_code(&db, &id, command_name)
    };
    match code {
        Ok(view) => {
            let device_id = {
                let db = state.db.lock().await;
                registry::get_ir_remote(&db, &view.remote_id)
                    .ok()
                    .flatten()
                    .map(|remote| remote.device_id)
            };
            if let Some(device_id) = device_id {
                emit_library_event(&state, &device_id).await;
            }
            Json(view).into_response()
        }
        Err(error) => {
            let status = if error.contains("not found") {
                StatusCode::NOT_FOUND
            } else if error.contains("already exists") {
                StatusCode::CONFLICT
            } else {
                StatusCode::UNPROCESSABLE_ENTITY
            };
            problem_typed(
                status,
                "Invalid IR command rename",
                &error,
                &traceparent,
                "TUYA_INVALID_REQUEST",
                "rename",
                false,
            )
        }
    }
}

pub(crate) async fn delete_code(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
    Path(id): Path<String>,
) -> Response {
    let db = state.db.lock().await;
    let remote_id = registry::get_ir_code(&db, &id)
        .ok()
        .flatten()
        .map(|record| record.view.remote_id);
    match registry::delete_ir_code(&db, &id) {
        Ok(_) => {
            let device_id = remote_id.and_then(|remote_id| {
                registry::get_ir_remote(&db, &remote_id)
                    .ok()
                    .flatten()
                    .map(|remote| remote.device_id)
            });
            drop(db);
            if let Some(device_id) = device_id {
                emit_library_event(&state, &device_id).await;
            }
            Json(json!({"ok": true, "id": id, "removed": true})).into_response()
        }
        Err(error) => {
            let status = if error.contains("not found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            };
            problem_typed(
                status,
                "Invalid IR code delete",
                &error,
                "",
                "TUYA_INVALID_REQUEST",
                "delete",
                false,
            )
        }
    }
}

pub(crate) async fn send_code(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
    Extension(trace): Extension<TraceContext>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let traceparent = trace.traceparent.clone();
    let device_id = {
        let db = state.db.lock().await;
        let record = match registry::get_ir_code(&db, &id) {
            Ok(Some(record)) => record,
            Ok(None) => {
                return problem_typed(
                    StatusCode::NOT_FOUND,
                    "IR code not found",
                    "No IR code with this ID exists",
                    &traceparent,
                    "TUYA_IR_NOT_FOUND",
                    "lookup",
                    false,
                );
            }
            Err(error) => {
                return problem_typed(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Database error",
                    &error,
                    &traceparent,
                    "TUYA_STORAGE_ERROR",
                    "lookup",
                    true,
                )
            }
        };
        let Some(remote) = registry::get_ir_remote(&db, &record.view.remote_id)
            .ok()
            .flatten()
        else {
            return problem_typed(
                StatusCode::NOT_FOUND,
                "IR remote not found",
                "No IR remote with this ID exists",
                &traceparent,
                "TUYA_IR_NOT_FOUND",
                "lookup",
                false,
            );
        };
        remote.device_id
    };
    let capability = ir_capability_id(&id);
    let request_id = body
        .get("requestId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("ir_{}", uuid::Uuid::new_v4().simple()));
    let value = body
        .get("value")
        .cloned()
        .unwrap_or_else(|| Value::String("press".into()));
    if value.as_str() != Some("press") {
        return bad_request(
            "IR action value must be exactly the string \"press\"",
            &traceparent,
            "TUYA_IR_UNSUPPORTED_ACTION",
        );
    }
    let request = CommandRequest {
        request_id,
        capability,
        value,
        endpoint: None,
        expires_at: body
            .get("expiresAt")
            .and_then(Value::as_str)
            .map(str::to_owned),
    };
    match crate::command::submit_command(&state, &device_id, &auth.principal, request).await {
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
                    (StatusCode::CONFLICT, "Command conflict", message)
                }
                crate::command::CommandError::Unavailable(message) => (
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Adapter unavailable",
                    message,
                ),
            };
            problem_typed(
                status,
                title,
                &message,
                &traceparent,
                "TUYA_COMMAND_REJECTED",
                "send",
                false,
            )
        }
    }
}

async fn emit_library_event(state: &AppState, device_id: &str) {
    let event = crate::domain::CanonicalEvent {
        event_type: "device_updated".into(),
        core_id: state.core_id.clone(),
        device_id: device_id.to_owned(),
        payload: json!({"irLibraryChanged": true}),
        timestamp: now_iso(),
    };
    let _ = state.events.send(event);
}

// Keep DTO types referenced for schema generation/compatibility checks.
#[allow(dead_code)]
fn _dto_markers(_a: IrRemoteView, _b: IrCodeView, _c: IrOperationView, _d: CommandStatus) {}
