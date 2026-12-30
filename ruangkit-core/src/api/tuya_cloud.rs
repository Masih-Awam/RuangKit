//! Tuya Cloud API: independent credentials, inventory sync, specification
//! cache and explicit mapping. Cloud sync mutates only Cloud rows and never
//! falls back to or rewrites Local enrollment/credentials.

use crate::api::auth::TraceContext;
use crate::api::util::{now_iso, problem_typed};
use crate::diagnostics::{log_diagnostic, sanitize_identifier, DiagnosticEvent};
use crate::tuya_cloud::{TuyaCloudClient, TuyaCloudError, TuyaCloudSpecification};
use crate::tuya_cloud_mapping::build_cloud_profile;
use crate::AppState;
use axum::{
    extract::{Extension, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use rusqlite::OptionalExtension;
use secrecy::SecretString;
use serde_json::{json, Value};

use super::cloud::{parse_tuya_commands, tuya_cloud_client};
use super::util::resync_registry_and_emit;

fn cloud_failure(status: StatusCode, title: &str, error: &TuyaCloudError, trace: &str) -> Response {
    let response = problem_typed(
        status,
        title,
        &error.safe_message(),
        trace,
        error.code(),
        error.stage(),
        error.retryable(),
    );
    if let Some(code) = error.vendor_code() {
        let _ = code;
    }
    response
}

pub(crate) async fn tuya_cloud_configure(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    let traceparent = trace.traceparent.clone();
    let region = body.get("region").and_then(Value::as_str).unwrap_or("sg");
    let client_id = body
        .get("clientId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let client_secret = body
        .get("clientSecret")
        .and_then(Value::as_str)
        .unwrap_or("");
    if client_id.is_empty() || client_secret.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "ok": false,
                "devices": [],
                "error": "Tuya Access ID and Secret are required",
                "errorCode": "TUYA_CLOUD_CREDENTIALS_REQUIRED",
                "tuyaCloudStatus": {
                    "cloudStatus": "needs_credentials",
                    "region": region,
                    "pulsarStatus": "disconnected",
                    "clientIdSet": false
                }
            })),
        )
            .into_response();
    }
    if TuyaCloudClient::new(
        region,
        client_id.to_owned(),
        SecretString::new(client_secret.to_owned().into()),
    )
    .is_err()
    {
        return problem_typed(
            StatusCode::BAD_REQUEST,
            "Unsupported Tuya region",
            "Unsupported Tuya Cloud region",
            &traceparent,
            "TUYA_CLOUD_UNSUPPORTED_REGION",
            "configure",
            false,
        );
    }
    let encrypted_secret = match state.secrets.encrypt(client_secret) {
        Ok(secret) => secret,
        Err(_) => {
            return problem_typed(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Persistence failed",
                "Could not protect Tuya Cloud credentials",
                &traceparent,
                "TUYA_STORAGE_ERROR",
                "configure",
                false,
            )
        }
    };
    let enabled = body.get("enabled").and_then(Value::as_bool).unwrap_or(true) as i64;
    let db = state.db.lock().await;
    if db
        .execute(
            "INSERT INTO tuya_cloud_config(id,region,client_id,client_secret,uid,enabled,last_sync_status,updated_at) VALUES('default',?1,?2,?3,?4,?5,'configured',?6) ON CONFLICT(id) DO UPDATE SET region=excluded.region,client_id=excluded.client_id,client_secret=excluded.client_secret,uid=excluded.uid,enabled=excluded.enabled,last_sync_status=CASE WHEN tuya_cloud_config.last_sync_status='ready' THEN 'ready' ELSE 'configured' END,last_error_code=NULL,last_error_message=NULL,updated_at=excluded.updated_at",
            rusqlite::params![
                region,
                client_id,
                encrypted_secret,
                body.get("uid").and_then(Value::as_str).unwrap_or(""),
                enabled,
                now_iso()
            ],
        )
        .is_err()
    {
        return problem_typed(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Persistence failed",
            "Could not persist Tuya Cloud configuration",
            &traceparent,
            "TUYA_STORAGE_ERROR",
            "configure",
            false,
        );
    }
    Json(json!({
        "ok": true,
        "devices": [],
        "tuyaCloudStatus": {
            "cloudStatus": if enabled != 0 { "configured" } else { "disabled" },
            "region": region,
            "pulsarStatus": "disconnected",
            "clientIdSet": true,
            "enabled": enabled != 0
        },
        "diagnostic": {"traceId": traceparent.get(3..11).unwrap_or("--------")}
    }))
    .into_response()
}

pub(crate) async fn tuya_cloud_sync(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
) -> Response {
    let traceparent = trace.traceparent.clone();
    let diagnostics = match sync_inner(&state, &traceparent).await {
        Ok(diagnostics) => diagnostics,
        Err(response) => return response,
    };
    match cloud_sync_result(&state, &traceparent).await {
        Ok(mut value) => {
            value["diagnostics"] = json!(diagnostics);
            value["specificationWarnings"] = json!(diagnostics.len());
            Json(value).into_response()
        }
        Err(response) => response,
    }
}

async fn cloud_sync_result(state: &AppState, trace: &str) -> Result<Value, Response> {
    let (region, last_sync_at, last_status, last_error) = {
        let db = state.db.lock().await;
        db.query_row(
            "SELECT region,last_sync_at,last_sync_status,last_error_code FROM tuya_cloud_config WHERE id='default'",
            [],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?, row.get::<_, String>(2)?, row.get::<_, Option<String>>(3)?)),
        )
        .map_err(|_| problem_typed(StatusCode::BAD_REQUEST, "Tuya Cloud not configured", "Tuya Cloud credentials are not configured", "", "TUYA_CLOUD_NOT_CONFIGURED", "status", false))?
    };
    let devices = {
        let db = state.db.lock().await;
        query_cloud_devices(&db)?
    };
    Ok(json!({
        "ok": last_status != "error",
        "devices": devices,
        "tuyaCloudStatus": {
            "cloudStatus": if last_status == "ready" { "connected" } else if last_status == "error" { "error" } else { "configured" },
            "region": region,
            "pulsarStatus": "disconnected",
            "clientIdSet": true,
            "lastSyncAt": last_sync_at,
            "lastErrorCode": last_error,
        },
        "diagnostic": {"traceId": trace.get(3..11).unwrap_or("--------")}
    }))
}

fn query_cloud_devices(db: &rusqlite::Connection) -> Result<Vec<Value>, Response> {
    let mut statement = db
        .prepare("SELECT id,name,category,product_name,online,status_json,updated_at,local_key FROM tuya_cloud_devices ORDER BY name,id LIMIT 1000")
        .map_err(|_| problem_typed(StatusCode::INTERNAL_SERVER_ERROR, "Database error", "Could not read Tuya Cloud inventory", "", "TUYA_STORAGE_ERROR", "query", true))?;
    let rows = statement
        .query_map([], |row| {
            let status: String = row.get(5)?;
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "name": row.get::<_, String>(1)?,
                "category": row.get::<_, String>(2)?,
                "productName": row.get::<_, String>(3)?,
                "online": row.get::<_, i64>(4)? != 0,
                "status": serde_json::from_str::<Value>(&status).unwrap_or_else(|_| json!([])),
                "updatedAtIso": row.get::<_, String>(6)?,
                "hasLocalKey": !row.get::<_, String>(7)?.is_empty(),
            }))
        })
        .map_err(|_| {
            problem_typed(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Database error",
                "Could not query Tuya Cloud inventory",
                "",
                "TUYA_STORAGE_ERROR",
                "query",
                true,
            )
        })?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|_| {
        problem_typed(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            "Could not decode Tuya Cloud inventory",
            "",
            "TUYA_STORAGE_ERROR",
            "query",
            true,
        )
    })
}

async fn sync_inner(state: &AppState, trace: &str) -> Result<Vec<Value>, Response> {
    let enabled: Option<i64> = {
        let db = state.db.lock().await;
        db.query_row(
            "SELECT enabled FROM tuya_cloud_config WHERE id='default'",
            [],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten()
    };
    if enabled == Some(0) {
        return Err(problem_typed(
            StatusCode::CONFLICT,
            "Tuya Cloud disabled",
            "Tuya Cloud is explicitly disabled; enable it before syncing",
            trace,
            "TUYA_CLOUD_DISABLED",
            "sync",
            false,
        ));
    }
    let (client, uid, _region) = match tuya_cloud_client(state).await {
        Ok(value) => value,
        Err(error) => {
            {
                let db = state.db.lock().await;
                let _ = crate::registry::update_cloud_sync_result(
                    &db,
                    false,
                    Some("TUYA_CLOUD_NOT_CONFIGURED"),
                    Some(&error),
                );
            }
            return Err(problem_typed(
                StatusCode::BAD_REQUEST,
                "Tuya Cloud not configured",
                &error,
                trace,
                "TUYA_CLOUD_NOT_CONFIGURED",
                "sync",
                false,
            ));
        }
    };
    let devices = match client
        .sync_devices(if uid.is_empty() { None } else { Some(&uid) })
        .await
    {
        Ok(devices) => devices,
        Err(error) => {
            {
                let db = state.db.lock().await;
                let _ = crate::registry::update_cloud_sync_result(
                    &db,
                    false,
                    Some(error.code()),
                    Some(&error.safe_message()),
                );
            }
            log_diagnostic(
                state,
                DiagnosticEvent {
                    level: "warn",
                    module: "tuya_cloud",
                    device_ref: "tuya_cloud",
                    traceparent: trace,
                    error_code: error.code(),
                    stage: error.stage(),
                    message: &error.safe_message(),
                },
            )
            .await;
            let status = match error {
                TuyaCloudError::RateLimited => StatusCode::TOO_MANY_REQUESTS,
                TuyaCloudError::Transport | TuyaCloudError::Status | TuyaCloudError::Response => {
                    StatusCode::BAD_GATEWAY
                }
                TuyaCloudError::Api { .. } => StatusCode::BAD_GATEWAY,
                _ => StatusCode::BAD_REQUEST,
            };
            return Err(cloud_failure(
                status,
                "Tuya Cloud sync failed",
                &error,
                trace,
            ));
        }
    };
    let mut previous_specs = std::collections::BTreeMap::new();
    {
        let db = state.db.lock().await;
        for device in &devices {
            if let Ok(Some(spec)) = crate::registry::get_cloud_specification(&db, &device.id) {
                previous_specs.insert(device.id.clone(), spec);
            }
        }
    }
    let mut spec_results: Vec<(String, Result<TuyaCloudSpecification, TuyaCloudError>)> =
        Vec::new();
    for device in &devices {
        let result = client.fetch_specification(&device.id).await;
        spec_results.push((device.id.clone(), result));
    }
    let mut diagnostics = Vec::new();
    let now = now_iso();
    let db = state.db.lock().await;
    for device in &devices {
        let status = serde_json::to_string(&device.status).unwrap_or_else(|_| "[]".into());
        let encrypted_key = if device.local_key().is_empty() {
            String::new()
        } else {
            match state.secrets.encrypt(device.local_key()) {
                Ok(value) => value,
                Err(_) => {
                    return Err(problem_typed(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Persistence failed",
                        "Could not protect Tuya device local key",
                        trace,
                        "TUYA_STORAGE_ERROR",
                        "sync",
                        false,
                    ))
                }
            }
        };
        let spec_version = spec_results
            .iter()
            .find(|(id, _)| id == &device.id)
            .and_then(|(_, result)| result.as_ref().ok())
            .map(|spec| {
                format!(
                    "{}:{}",
                    spec.category,
                    spec.functions.len() + spec.status.len()
                )
            })
            .unwrap_or_default();
        if db
            .execute(
                "INSERT INTO tuya_cloud_devices(id,name,category,product_name,product_id,spec_version,online,ip,status_json,local_key,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11) ON CONFLICT(id) DO UPDATE SET name=excluded.name,category=excluded.category,product_name=excluded.product_name,product_id=CASE WHEN excluded.product_id!='' THEN excluded.product_id ELSE tuya_cloud_devices.product_id END,spec_version=CASE WHEN excluded.spec_version!='' THEN excluded.spec_version ELSE tuya_cloud_devices.spec_version END,online=excluded.online,ip=excluded.ip,status_json=excluded.status_json,local_key=CASE WHEN excluded.local_key!='' THEN excluded.local_key ELSE tuya_cloud_devices.local_key END,updated_at=excluded.updated_at",
                rusqlite::params![
                    device.id,
                    device.name,
                    device.category,
                    device.product_name,
                    device.product_id,
                    spec_version,
                    device.online as i64,
                    device.ip,
                    status,
                    encrypted_key,
                    now
                ],
            )
            .is_err()
        {
            return Err(problem_typed(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Persistence failed",
                "Could not persist Tuya Cloud devices",
                trace,
                "TUYA_STORAGE_ERROR",
                "sync",
                true,
            ));
        }
    }
    // Specification cache: status-only entries remain free of credential data.
    for (device_id, result) in &spec_results {
        match result {
            Ok(spec) => {
                let value = serde_json::to_value(spec).unwrap_or(Value::Null);
                let _ = crate::registry::save_cloud_specification(
                    &db,
                    device_id,
                    &value,
                    "tuya_cloud_openapi_specification",
                );
            }
            Err(error) => {
                if previous_specs.contains_key(device_id) {
                    let _ = crate::registry::mark_cloud_specification_stale(&db, device_id);
                }
                diagnostics.push(json!({
                    "deviceId": device_id,
                    "errorCode": error.code(),
                    "stage": error.stage(),
                    "retryable": error.retryable(),
                    "detail": error.safe_message(),
                }));
            }
        }
    }
    crate::registry::sync_legacy_devices(&db, &state.core_id).map_err(|error| {
        problem_typed(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Registry sync failed",
            &error,
            trace,
            "TUYA_STORAGE_ERROR",
            "sync_registry",
            true,
        )
    })?;
    for device in &devices {
        let Some(canonical) = crate::registry::device_id_for_binding(
            &db,
            crate::registry::ADAPTER_TUYA_CLOUD,
            &device.id,
            "",
        )
        .ok()
        .flatten() else {
            continue;
        };
        if let Ok(Some((spec_value, _provenance, _stale, _fetched))) =
            crate::registry::get_cloud_specification(&db, &device.id)
        {
            if let Ok(spec) = serde_json::from_value::<TuyaCloudSpecification>(spec_value) {
                let build = build_cloud_profile(&spec);
                if let Some(profile) = build.profile {
                    let _ = crate::registry::apply_auto_profile(
                        &db,
                        &state.core_id,
                        &canonical,
                        &profile,
                        "cloud_spec",
                    );
                }
            }
        }
    }
    let _ = crate::registry::update_cloud_sync_result(&db, true, None, None);
    drop(db);
    // A successful Cloud sync never touches Local rows; however Cloud response
    // objects intentionally omit local_key (skip_serializing in the adapter).
    if let Some(sender) = state.telemetry.lock().await.clone() {
        for device in &devices {
            let metrics: serde_json::Map<String, Value> = device
                .status
                .iter()
                .map(|status| (status.code.clone(), status.value.clone()))
                .collect();
            let packet = json!({"kind":"tuya_conn","deviceId":device.id,"metrics":metrics,"online":device.online,"receivedAtIso":now});
            let _ = sender.try_send(format!("tuya_conn::{}:", device.id), packet);
        }
    }
    resync_registry_and_emit(state).await;
    log_diagnostic(
        state,
        DiagnosticEvent {
            level: if diagnostics.is_empty() {
                "info"
            } else {
                "warn"
            },
            module: "tuya_cloud",
            device_ref: "tuya_cloud",
            traceparent: trace,
            error_code: if diagnostics.is_empty() {
                "TUYA_CLOUD_SYNC_READY"
            } else {
                "TUYA_CLOUD_SPEC_PARTIAL"
            },
            stage: "sync",
            message: &format!(
                "synced {} Cloud devices; specification diagnostics {}",
                devices.len(),
                diagnostics.len()
            ),
        },
    )
    .await;
    Ok(diagnostics)
}

pub(crate) async fn tuya_cloud_command(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    let traceparent = trace.traceparent.clone();
    let device_id = body.get("deviceId").and_then(Value::as_str).unwrap_or("");
    let commands = body.get("commands").and_then(Value::as_array);
    if device_id.is_empty() || commands.is_none_or(|list| list.is_empty() || list.len() > 128) {
        return problem_typed(
            StatusCode::BAD_REQUEST,
            "Invalid Tuya Cloud command",
            "Device ID and 1-128 commands are required",
            &traceparent,
            "TUYA_INVALID_REQUEST",
            "validate",
            false,
        );
    }
    let commands: Vec<crate::tuya_cloud::TuyaCloudCommand> =
        match parse_tuya_commands(&Value::Array(commands.cloned().unwrap_or_default())) {
            Ok(commands) => commands,
            Err(_) => {
                return problem_typed(
                    StatusCode::BAD_REQUEST,
                    "Invalid Tuya Cloud command",
                    "Invalid Tuya commands",
                    &traceparent,
                    "TUYA_INVALID_REQUEST",
                    "validate",
                    false,
                )
            }
        };
    let (client, _, _) = match tuya_cloud_client(&state).await {
        Ok(value) => value,
        Err(error) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "ok": false,
                    "error": error,
                    "errorCode": "TUYA_CLOUD_NOT_CONFIGURED"
                })),
            )
                .into_response()
        }
    };
    match client.send_commands(device_id, &commands).await {
        Ok(()) => Json(json!({"ok": true})).into_response(),
        Err(error) => {
            log_diagnostic(
                &state,
                DiagnosticEvent {
                    level: "warn",
                    module: "tuya_cloud",
                    device_ref: &sanitize_identifier(device_id),
                    traceparent: &traceparent,
                    error_code: error.code(),
                    stage: error.stage(),
                    message: &error.safe_message(),
                },
            )
            .await;
            cloud_failure(
                if matches!(&error, TuyaCloudError::RateLimited) {
                    StatusCode::TOO_MANY_REQUESTS
                } else {
                    StatusCode::BAD_GATEWAY
                },
                "Tuya Cloud command failed",
                &error,
                &traceparent,
            )
        }
    }
}

pub(crate) async fn cloud_status(
    State(state): State<AppState>,
    Extension(_auth): Extension<crate::api::auth::AuthContext>,
) -> Response {
    let db = state.db.lock().await;
    let status = match crate::registry::cloud_config_status(&db) {
        Ok(status) => status,
        Err(_) => {
            return problem_typed(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Database error",
                "Could not read Tuya Cloud status",
                "",
                "TUYA_STORAGE_ERROR",
                "status",
                true,
            )
        }
    };
    let device_count: i64 = db
        .query_row("SELECT COUNT(*) FROM tuya_cloud_devices", [], |row| {
            row.get(0)
        })
        .unwrap_or(0);
    let spec_stale: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM tuya_cloud_specifications WHERE stale!=0",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);
    let spec_cached: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM tuya_cloud_specifications",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);
    let (health_status, cloud_status) = match &status {
        None => ("unavailable", "not_configured"),
        Some(status) if !status.configured => ("unavailable", "needs_credentials"),
        Some(status) if !status.enabled => ("disabled", "disabled"),
        Some(status) if status.last_sync_status == "ready" => ("ready", "connected"),
        Some(status) if status.last_sync_status == "error" => ("degraded", "error"),
        Some(_) => ("degraded", "configured"),
    };
    Json(json!({
        "adapter": "tuya_cloud",
        "configured": status.as_ref().is_some_and(|value| value.configured),
        "enabled": status.as_ref().is_some_and(|value| value.enabled),
        "health": health_status,
        "status": cloud_status,
        "region": status.as_ref().map(|value| value.region.as_str()).unwrap_or("sg"),
        "clientIdSet": status.as_ref().is_some_and(|value| value.configured),
        "lastSyncAt": status.as_ref().and_then(|value| value.last_sync_at.clone()),
        "lastSyncStatus": status.as_ref().map(|value| value.last_sync_status.clone()).unwrap_or_default(),
        "lastErrorCode": status.as_ref().and_then(|value| value.last_error_code.clone()),
        "lastErrorMessage": status.as_ref().and_then(|value| value.last_error_message.clone()),
        "deviceCount": device_count,
        "specificationCache": {"cached": spec_cached, "stale": spec_stale},
        "pulsarStatus": "disconnected",
    }))
    .into_response()
}

pub(crate) async fn cloud_devices(
    State(state): State<AppState>,
    Extension(_auth): Extension<crate::api::auth::AuthContext>,
) -> Response {
    let db = state.db.lock().await;
    match query_cloud_devices(&db) {
        Ok(devices) => Json(json!({"devices": devices})).into_response(),
        Err(response) => response,
    }
}

pub(crate) async fn cloud_diagnostics(
    State(state): State<AppState>,
    Extension(_auth): Extension<crate::api::auth::AuthContext>,
) -> Response {
    let db = state.db.lock().await;
    let mut statement = db
        .prepare("SELECT device_id,specification_json,provenance,fetched_at,stale FROM tuya_cloud_specifications ORDER BY device_id LIMIT 1000")
        .ok();
    let mut specs = Vec::new();
    if let Some(statement) = statement.as_mut() {
        if let Ok(rows) = statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ))
        }) {
            for (device_id, spec_json, provenance, fetched_at, stale) in rows.flatten() {
                let spec_value: Value = serde_json::from_str(&spec_json).unwrap_or(Value::Null);
                let build = serde_json::from_value::<TuyaCloudSpecification>(spec_value)
                    .map(|spec| build_cloud_profile(&spec))
                    .unwrap_or_default();
                specs.push(json!({
                    "deviceId": device_id,
                    "provenance": provenance,
                    "fetchedAt": fetched_at,
                    "stale": stale != 0,
                    "mapped": build.mapped,
                    "unmapped": build.unmapped,
                }));
            }
        }
    }
    Json(json!({"specifications": specs, "supportedSemanticCodes": ["switch", "switch_1..switch_8", "brightness", "temp_current", "humidity_value", "battery_percentage", "residual_electricity(confirmed)", "presence_state(enum)"]}))
        .into_response()
}
