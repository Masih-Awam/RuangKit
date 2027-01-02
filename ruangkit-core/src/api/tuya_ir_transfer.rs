//! Privileged Local IR library export/import endpoints. Export is the sole
//! deliberate raw IR response path (admin scope, attachment, no-store);
//! import validates strictly before transactional writes and emits metadata-
//! only summaries. No handler here performs network or IR transmission.

use super::tuya_ir_helpers::{bad_request, ensure_local_ir_capable};
use crate::api::auth::TraceContext;
use crate::api::util::{now_iso, problem_typed};
use crate::registry::{self, IrImportMode};
use crate::runtime::ir_transfer::{
    build_library_document, parse_library_bytes, IrTransferError, MAX_IR_IMPORT_FILE_BYTES,
};
use crate::AppState;
use axum::{
    body::Bytes,
    extract::{Extension, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Map, Value};
use std::collections::HashMap;

fn transfer_failure(error: &IrTransferError, trace: &str) -> Response {
    let status = StatusCode::from_u16(error.status).unwrap_or(StatusCode::UNPROCESSABLE_ENTITY);
    problem_typed(
        status,
        "Invalid IR library",
        &error.detail,
        trace,
        error.code,
        "validate",
        false,
    )
}

fn selection_list(
    body: &Map<String, Value>,
    key: &str,
    trace: &str,
) -> Result<Option<Vec<String>>, Response> {
    let Some(value) = body.get(key) else {
        return Ok(None);
    };
    if value.is_null() {
        return Ok(None);
    }
    let Some(items) = value.as_array() else {
        return Err(bad_request(
            &format!("{key} must be an array of strings"),
            trace,
            "TUYA_INVALID_REQUEST",
        ));
    };
    if items.is_empty() {
        return Err(bad_request(
            &format!("{key} selection must not be empty; omit the field to export all"),
            trace,
            "TUYA_INVALID_REQUEST",
        ));
    }
    if items.len() > 256 {
        return Err(bad_request(
            &format!("{key} selection is too large"),
            trace,
            "TUYA_INVALID_REQUEST",
        ));
    }
    let mut output = Vec::with_capacity(items.len());
    for item in items {
        let Some(text) = item.as_str().filter(|text| registry::valid_ir_name(text)) else {
            return Err(bad_request(
                &format!("{key} contains an invalid IR name"),
                trace,
                "TUYA_INVALID_REQUEST",
            ));
        };
        if !output.iter().any(|existing| existing == text) {
            output.push(text.to_owned());
        }
    }
    Ok(if output.is_empty() {
        None
    } else {
        Some(output)
    })
}

pub(crate) async fn export(
    State(state): State<AppState>,
    Extension(_auth): Extension<crate::api::auth::AuthContext>,
    Extension(trace): Extension<TraceContext>,
    body: Result<Json<Value>, axum::extract::rejection::JsonRejection>,
) -> Response {
    let traceparent = trace.traceparent.clone();
    let Json(body) = match body {
        Ok(body) => body,
        Err(_) => {
            return bad_request(
                "Request body must be a JSON object",
                &traceparent,
                "TUYA_INVALID_REQUEST",
            )
        }
    };
    let Some(object) = body.as_object() else {
        return bad_request(
            "Request body must be a JSON object",
            &traceparent,
            "TUYA_INVALID_REQUEST",
        );
    };
    let Some(device_id) = object.get("deviceId").and_then(Value::as_str) else {
        return bad_request("deviceId is required", &traceparent, "TUYA_INVALID_REQUEST");
    };
    let remotes = match selection_list(object, "remotes", &traceparent) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let commands = match selection_list(object, "commands", &traceparent) {
        Ok(value) => value,
        Err(response) => return response,
    };
    if let Err(response) = ensure_local_ir_capable(&state, device_id, &traceparent).await {
        return response;
    }
    let exported = {
        let db = state.db.lock().await;
        registry::export_ir_library(&db, device_id, remotes.as_deref(), commands.as_deref())
    };
    let remotes = match exported {
        Ok(remotes) => remotes,
        Err(error) => {
            let status = if error.contains("not found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::UNPROCESSABLE_ENTITY
            };
            return problem_typed(
                status,
                "IR library export failed",
                &error,
                &traceparent,
                if error.contains("Selected") {
                    "TUYA_IR_SELECTION_NOT_FOUND"
                } else {
                    "TUYA_IR_EXPORT_FAILED"
                },
                "export",
                false,
            );
        }
    };
    let document = build_library_document(now_iso(), &remotes);
    let bytes = match serde_json::to_vec_pretty(&document) {
        Ok(bytes) => bytes,
        Err(_) => {
            return problem_typed(
                StatusCode::INTERNAL_SERVER_ERROR,
                "IR library export failed",
                "Could not serialize IR library",
                &traceparent,
                "TUYA_STORAGE_ERROR",
                "export",
                false,
            )
        }
    };
    if let Err(error) = parse_library_bytes(&bytes) {
        let (status, code, title, detail): (StatusCode, &str, &str, &str) = if error.status == 413 {
            (
                StatusCode::PAYLOAD_TOO_LARGE,
                "TUYA_IR_EXPORT_TOO_LARGE",
                "IR library export too large",
                "IR library export exceeds the portable bounded size; export selected remotes or commands in smaller batches",
            )
        } else if error.status == 422 {
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                "TUYA_IR_EXPORT_UNSUPPORTED",
                "IR library export not portable",
                error.detail.as_str(),
            )
        } else {
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                "TUYA_IR_EXPORT_INVALID",
                "IR library export invalid",
                error.detail.as_str(),
            )
        };
        return problem_typed(status, title, detail, &traceparent, code, "export", false);
    }
    let mut response = Response::new(axum::body::Body::from(bytes));
    *response.status_mut() = StatusCode::OK;
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    headers.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_static("attachment; filename=\"ruangkit-ir-library.ruangkit-ir.json\""),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::PRAGMA, HeaderValue::from_static("no-cache"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response
}

fn summary_to_json(
    dry_run: bool,
    mode: IrImportMode,
    device_id: &str,
    summary: &registry::IrImportSummary,
) -> Value {
    json!({
        "ok": true,
        "dryRun": dry_run,
        "mode": mode.as_str(),
        "deviceId": device_id,
        "createdRemotes": summary.created_remotes,
        "reusedRemotes": summary.reused_remotes,
        "createdCommands": summary.created_commands,
        "updatedCommands": summary.updated_commands,
        "skippedCommands": summary.skipped_commands,
        "conflictCount": summary.conflicts.len(),
        "conflicts": summary.conflicts.iter().map(|conflict| json!({
            "remote": conflict.remote,
            "command": conflict.command,
            "kind": conflict.kind,
        })).collect::<Vec<_>>(),
        "rawIncluded": false,
        "transmitted": false,
    })
}

fn parse_mode(value: Option<&str>, trace: &str) -> Result<IrImportMode, Response> {
    match value.unwrap_or("reject") {
        "reject" => Ok(IrImportMode::Reject),
        "skip" => Ok(IrImportMode::Skip),
        "overwrite" => Ok(IrImportMode::Overwrite),
        _ => Err(bad_request(
            "onConflict must be reject, skip or overwrite",
            trace,
            "TUYA_INVALID_REQUEST",
        )),
    }
}

fn parse_bool(value: Option<&str>, default: bool) -> bool {
    match value {
        Some("1") | Some("true") | Some("yes") => true,
        Some("0") | Some("false") | Some("no") => false,
        _ => default,
    }
}

struct ImportInput {
    device_id: String,
    dry_run: bool,
    mode: IrImportMode,
    raw_document: Vec<u8>,
}

fn decode_import_body(
    query: &HashMap<String, String>,
    raw: &[u8],
    trace: &str,
    force_dry_run: bool,
) -> Result<ImportInput, Response> {
    if raw.is_empty() {
        return Err(bad_request(
            "IR library body is required",
            trace,
            "TUYA_IR_IMPORT_INVALID_JSON",
        ));
    }
    if raw.len() > 1024 * 1024 {
        return Err(problem_typed(
            StatusCode::PAYLOAD_TOO_LARGE,
            "IR library too large",
            "IR library request body exceeds the bounded limit",
            trace,
            "TUYA_IR_IMPORT_TOO_LARGE",
            "validate",
            false,
        ));
    }
    let mut wrapper_device: Option<String> = None;
    let mut wrapper_base64: Option<String> = None;
    let mut wrapper_dry_run = false;
    let mut wrapper_mode: Option<String> = None;
    if raw.iter().find(|byte| !byte.is_ascii_whitespace()) == Some(&b'{') {
        if let Ok(value) = serde_json::from_slice::<Value>(raw) {
            if let Some(object) = value.as_object() {
                if let Some(encoded) = object.get("libraryBase64").and_then(Value::as_str) {
                    let allowed = ["deviceId", "libraryBase64", "dryRun", "onConflict"];
                    if let Some(unknown) =
                        object.keys().find(|key| !allowed.contains(&key.as_str()))
                    {
                        return Err(bad_request(
                            &format!("Unsupported import wrapper field: {unknown}"),
                            trace,
                            "TUYA_INVALID_REQUEST",
                        ));
                    }
                    wrapper_device = object
                        .get("deviceId")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    wrapper_base64 = Some(encoded.to_owned());
                    wrapper_dry_run = object
                        .get("dryRun")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    wrapper_mode = object
                        .get("onConflict")
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                }
            }
        }
    }
    let (device_id, document_bytes) = match wrapper_base64 {
        Some(encoded) => {
            if encoded.len() > (MAX_IR_IMPORT_FILE_BYTES * 4 / 3) + 8 {
                return Err(problem_typed(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "IR library too large",
                    "IR library file exceeds the bounded size limit",
                    trace,
                    "TUYA_IR_IMPORT_TOO_LARGE",
                    "validate",
                    false,
                ));
            }
            let decoded = STANDARD.decode(encoded.as_bytes()).map_err(|_| {
                bad_request(
                    "libraryBase64 must be valid base64",
                    trace,
                    "TUYA_IR_IMPORT_INVALID_JSON",
                )
            })?;
            let device = query
                .get("deviceId")
                .cloned()
                .or(wrapper_device)
                .ok_or_else(|| {
                    bad_request("deviceId is required", trace, "TUYA_INVALID_REQUEST")
                })?;
            (device, decoded)
        }
        None => {
            let device = query.get("deviceId").cloned().ok_or_else(|| {
                bad_request("deviceId is required", trace, "TUYA_INVALID_REQUEST")
            })?;
            (device, raw.to_vec())
        }
    };
    let dry_run =
        force_dry_run || parse_bool(query.get("dryRun").map(String::as_str), wrapper_dry_run);
    let mode = parse_mode(
        query
            .get("onConflict")
            .map(String::as_str)
            .or(wrapper_mode.as_deref()),
        trace,
    )?;
    Ok(ImportInput {
        device_id,
        dry_run,
        mode,
        raw_document: document_bytes,
    })
}

async fn run_import(
    state: AppState,
    trace: String,
    headers: HeaderMap,
    query: HashMap<String, String>,
    raw: Bytes,
    force_dry_run: bool,
) -> Response {
    let _ = headers;
    let input = match decode_import_body(&query, &raw, &trace, force_dry_run) {
        Ok(input) => input,
        Err(response) => return response,
    };
    let document = match parse_library_bytes(&input.raw_document) {
        Ok(document) => document,
        Err(error) => return transfer_failure(&error, &trace),
    };
    if let Err(response) = ensure_local_ir_capable(&state, &input.device_id, &trace).await {
        return response;
    }
    if input.dry_run {
        let db = state.db.lock().await;
        match registry::preview_ir_import(&db, &input.device_id, &document.remotes, input.mode) {
            Ok(summary) => Json(summary_to_json(
                true,
                input.mode,
                &input.device_id,
                &summary,
            ))
            .into_response(),
            Err(error) => import_failure(&error, &trace),
        }
    } else {
        let lock = state.command_locks.lock_for(&input.device_id);
        let _command_guard = lock.lock().await;
        let _lease = match state.device_arbiter.try_acquire(
            &input.device_id,
            crate::runtime::operations::OperationKind::RawWrite,
            None,
        ) {
            Ok(lease) => lease,
            Err(busy) => {
                return problem_typed(
                    StatusCode::CONFLICT,
                    "IR device busy",
                    busy.code(),
                    &trace,
                    busy.code(),
                    "arbiter",
                    true,
                )
            }
        };
        let summary = {
            let db = state.db.lock().await;
            if let Err(error) = registry::ensure_device_isolation(&db, &input.device_id) {
                return problem_typed(
                    StatusCode::CONFLICT,
                    "Adapter binding conflict",
                    &error,
                    &trace,
                    "TUYA_BINDING_CONFLICT",
                    "isolation",
                    false,
                );
            }
            match registry::import_ir_library(&db, &input.device_id, &document.remotes, input.mode)
            {
                Ok(summary) => summary,
                Err(error) => return import_failure(&error, &trace),
            }
        };
        let event = crate::domain::CanonicalEvent {
            event_type: "device_updated".into(),
            core_id: state.core_id.clone(),
            device_id: input.device_id.clone(),
            payload: json!({"irLibraryChanged": true, "source": "import"}),
            timestamp: now_iso(),
        };
        let _ = state.events.send(event);
        Json(summary_to_json(
            false,
            input.mode,
            &input.device_id,
            &summary,
        ))
        .into_response()
    }
}

fn import_failure(error: &str, trace: &str) -> Response {
    let (status, code) = if error.contains("TUYA_IR_IMPORT_CONFLICT") {
        (StatusCode::CONFLICT, "TUYA_IR_IMPORT_CONFLICT")
    } else if error.contains("limit") || error.contains("exceeds") {
        (StatusCode::PAYLOAD_TOO_LARGE, "TUYA_IR_IMPORT_TOO_LARGE")
    } else if error.contains("not found") || error.contains("removed") {
        (StatusCode::NOT_FOUND, "TUYA_DEVICE_NOT_FOUND")
    } else {
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            "TUYA_IR_IMPORT_INVALID_FORMAT",
        )
    };
    let detail = if code == "TUYA_IR_IMPORT_CONFLICT" {
        "Import conflicts with existing IR library entries; choose skip or overwrite explicitly"
    } else {
        error
    };
    problem_typed(
        status,
        "IR library import failed",
        detail,
        trace,
        code,
        "import",
        false,
    )
}

pub(crate) async fn import(
    State(state): State<AppState>,
    Extension(_auth): Extension<crate::api::auth::AuthContext>,
    Extension(trace): Extension<TraceContext>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    raw: Bytes,
) -> Response {
    run_import(state, trace.traceparent, headers, query, raw, false).await
}

pub(crate) async fn import_preview(
    State(state): State<AppState>,
    Extension(_auth): Extension<crate::api::auth::AuthContext>,
    Extension(trace): Extension<TraceContext>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    raw: Bytes,
) -> Response {
    run_import(state, trace.traceparent, headers, query, raw, true).await
}

pub(crate) async fn copy(
    State(state): State<AppState>,
    Extension(_auth): Extension<crate::api::auth::AuthContext>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    run_copy(state, trace.traceparent, body, false).await
}

pub(crate) async fn copy_preview(
    State(state): State<AppState>,
    Extension(_auth): Extension<crate::api::auth::AuthContext>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    run_copy(state, trace.traceparent, body, true).await
}

async fn run_copy(state: AppState, trace: String, body: Value, preview_only: bool) -> Response {
    let Some(object) = body.as_object() else {
        return bad_request(
            "Request body must be a JSON object",
            &trace,
            "TUYA_INVALID_REQUEST",
        );
    };
    let Some(source_id) = object.get("sourceDeviceId").and_then(Value::as_str) else {
        return bad_request("sourceDeviceId is required", &trace, "TUYA_INVALID_REQUEST");
    };
    let Some(target_id) = object.get("targetDeviceId").and_then(Value::as_str) else {
        return bad_request("targetDeviceId is required", &trace, "TUYA_INVALID_REQUEST");
    };
    if source_id == target_id {
        return bad_request(
            "Source and target blasters must differ",
            &trace,
            "TUYA_INVALID_REQUEST",
        );
    }
    let mode_str = object
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("reject");
    let Some(mode) = IrImportMode::parse(mode_str) else {
        return bad_request(
            "mode must be reject, skip, or overwrite",
            &trace,
            "TUYA_INVALID_REQUEST",
        );
    };
    let remotes = match selection_list(object, "remotes", &trace) {
        Ok(value) => value,
        Err(resp) => return resp,
    };
    if let Err(resp) = ensure_local_ir_capable(&state, source_id, &trace).await {
        return resp;
    }
    if let Err(resp) = ensure_local_ir_capable(&state, target_id, &trace).await {
        return resp;
    }
    let db = state.db.lock().await;
    let exported = match registry::export_ir_library(&db, source_id, remotes.as_deref(), None) {
        Ok(list) => list,
        Err(err) => return import_failure(&err, &trace),
    };
    let result = if preview_only {
        registry::preview_ir_import(&db, target_id, &exported, mode)
    } else {
        registry::import_ir_library(&db, target_id, &exported, mode)
    };
    match result {
        Ok(summary) => Json(json!({
            "ok": true,
            "preview": preview_only,
            "sourceDeviceId": source_id,
            "targetDeviceId": target_id,
            "mode": mode.as_str(),
            "createdRemotes": summary.created_remotes,
            "reusedRemotes": summary.reused_remotes,
            "createdCommands": summary.created_commands,
            "updatedCommands": summary.updated_commands,
            "skippedCommands": summary.skipped_commands,
            "conflicts": summary.conflicts.iter().map(|c| json!({
                "remote": c.remote,
                "command": c.command,
                "kind": c.kind,
            })).collect::<Vec<_>>(),
        }))
        .into_response(),
        Err(err) => import_failure(&err, &trace),
    }
}
