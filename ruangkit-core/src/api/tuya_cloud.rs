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

use super::cloud::parse_tuya_commands;
use super::tuya_cloud_sync::{sync_inner_options, SyncOptions};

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
    let local_daily_budget = match body.get("localDailyBudget") {
        None => None,
        Some(value) => match value.as_u64() {
            Some(value) if value <= 1_000_000 => Some(value as i64),
            _ => return problem_typed(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Invalid local request budget",
                "localDailyBudget must be an integer between 0 and 1000000 (0 disables the cap)",
                &traceparent,
                "TUYA_INVALID_REQUEST",
                "configure",
                false,
            ),
        },
    };
    let refresh_cooldown_seconds = match body.get("refreshCooldownSeconds") {
        None => None,
        Some(value) => match value.as_u64() {
            Some(value) if value <= 3600 => Some(value as i64),
            _ => {
                return problem_typed(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "Invalid refresh cooldown",
                    "refreshCooldownSeconds must be an integer between 0 and 3600",
                    &traceparent,
                    "TUYA_INVALID_REQUEST",
                    "configure",
                    false,
                )
            }
        },
    };
    let _config_guard = state
        .command_locks
        .lock_for("tuya-cloud-config")
        .lock_owned()
        .await;
    let db = state.db.lock().await;
    let previous: Option<(String, String, String, String)> = db
        .query_row(
            "SELECT region,client_id,client_secret,uid FROM tuya_cloud_config WHERE id='default'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .ok()
        .flatten();
    let account_changed = match previous {
        Some((old_region, old_client, old_secret, old_uid)) => {
            old_region != region
                || old_client != client_id
                || old_uid != body.get("uid").and_then(Value::as_str).unwrap_or("")
                || state.secrets.decrypt(&old_secret).ok().as_deref() != Some(client_secret)
        }
        None => true,
    };
    if db.execute_batch("SAVEPOINT tuya_cloud_configure").is_err() {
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
    let persist = (|| -> Result<(), String> {
        db.execute(
            "INSERT INTO tuya_cloud_config(id,region,client_id,client_secret,uid,enabled,last_sync_status,config_revision,updated_at,local_daily_budget,refresh_cooldown_seconds) VALUES('default',?1,?2,?3,?4,?5,'configured',1,?6,NULLIF(?7,0),COALESCE(?8,5)) ON CONFLICT(id) DO UPDATE SET region=excluded.region,client_id=excluded.client_id,client_secret=excluded.client_secret,uid=excluded.uid,enabled=excluded.enabled,last_sync_status=CASE WHEN tuya_cloud_config.last_sync_status='ready' THEN 'ready' ELSE 'configured' END,last_error_code=NULL,last_error_message=NULL,config_revision=COALESCE(tuya_cloud_config.config_revision,0)+1,updated_at=excluded.updated_at,local_daily_budget=CASE WHEN ?7 IS NOT NULL THEN NULLIF(?7,0) ELSE tuya_cloud_config.local_daily_budget END,refresh_cooldown_seconds=CASE WHEN ?8 IS NOT NULL THEN ?8 ELSE tuya_cloud_config.refresh_cooldown_seconds END",
            rusqlite::params![
                region,
                client_id,
                encrypted_secret,
                body.get("uid").and_then(Value::as_str).unwrap_or(""),
                enabled,
                now_iso(),
                local_daily_budget,
                refresh_cooldown_seconds
            ],
        )
        .map_err(|error| error.to_string())?;
        if account_changed {
            db.execute(
                "UPDATE tuya_cloud_devices SET online=0,status_json='[]' WHERE 1=1",
                [],
            )
            .map_err(|error| error.to_string())?;
            db.execute("UPDATE tuya_cloud_specifications SET stale=1 WHERE 1=1", [])
                .map_err(|error| error.to_string())?;
            db.execute(
                "UPDATE tuya_cloud_config SET last_sync_at=NULL,last_sync_status='configured',last_error_code=NULL,last_error_message=NULL,last_command_at=NULL,last_command_status='',last_command_error_code=NULL WHERE id='default'",
                [],
            )
            .map_err(|error| error.to_string())?;
        }
        crate::registry::invalidate_cloud_config_change(&db)?;
        Ok(())
    })();
    if let Err(error) = persist {
        let _ = db.execute_batch("ROLLBACK TO tuya_cloud_configure; RELEASE tuya_cloud_configure");
        drop(db);
        drop(_config_guard);
        return problem_typed(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Persistence failed",
            &format!("Could not persist Tuya Cloud configuration: {error}"),
            &traceparent,
            "TUYA_STORAGE_ERROR",
            "configure",
            false,
        );
    }
    if db.execute_batch("RELEASE tuya_cloud_configure").is_err() {
        let _ = db.execute_batch("ROLLBACK TO tuya_cloud_configure; RELEASE tuya_cloud_configure");
        drop(db);
        drop(_config_guard);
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
    drop(db);
    state.cloud_policy.clear_for_config_change(&state).await;
    drop(_config_guard);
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
    run_cloud_sync_response(state, trace.traceparent, SyncOptions::default()).await
}

pub(crate) async fn run_cloud_sync_response(
    state: AppState,
    traceparent: String,
    options: SyncOptions,
) -> Response {
    let response = match sync_inner_options(&state, &traceparent, options).await {
        Ok(outcome) => match cloud_sync_result(&state, &traceparent).await {
            Ok(mut value) => {
                value["diagnostics"] = json!(outcome.diagnostics);
                value["specificationWarnings"] = json!(outcome.diagnostics.len());
                value["specificationCalls"] = outcome.specification_calls;
                Json(value).into_response()
            }
            Err(response) => response,
        },
        Err(response) => response,
    };
    let _ = crate::runtime::tuya_cloud_policy::flush_usage(&state).await;
    response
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

pub(crate) fn query_cloud_devices(db: &rusqlite::Connection) -> Result<Vec<Value>, Response> {
    let storage_error = || {
        problem_typed(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            "Could not read Tuya Cloud inventory",
            "",
            "TUYA_STORAGE_ERROR",
            "query",
            true,
        )
    };
    let mut statement = db
        .prepare("SELECT id,name,category,product_name,online,status_json,updated_at,local_key FROM tuya_cloud_devices ORDER BY name,id LIMIT 1000")
        .map_err(|_| storage_error())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
            ))
        })
        .map_err(|_| storage_error())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| storage_error())?;
    let mut devices = Vec::with_capacity(rows.len());
    for (id, name, category, product_name, online, status, updated_at, local_key) in rows {
        let items = serde_json::from_str::<Vec<crate::tuya_cloud::TuyaCloudStatusItem>>(&status)
            .unwrap_or_default();
        let status_value = serde_json::to_value(
            crate::runtime::tuya_observation::filter_cloud_status(&items),
        )
        .unwrap_or_else(|_| json!([]));
        let canonical = crate::registry::device_id_for_binding(
            db,
            crate::registry::ADAPTER_TUYA_CLOUD,
            &id,
            "",
        )
        .ok()
        .flatten();
        let capabilities = canonical
            .as_deref()
            .map(|canonical_id| {
                crate::registry::mapped_capabilities(
                    db,
                    canonical_id,
                    crate::registry::ADAPTER_TUYA_CLOUD,
                )
                .unwrap_or_default()
            })
            .unwrap_or_default();
        devices.push(json!({
            "id": id,
            "canonicalDeviceId": canonical,
            "name": name,
            "category": category,
            "productName": product_name,
            "online": online != 0,
            "status": status_value,
            "updatedAtIso": updated_at,
            "hasLocalKey": !local_key.is_empty(),
            "capabilities": capabilities,
        }));
    }
    Ok(devices)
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
    // Raw compatibility route must still honor active bindings, isolation,
    // serialization and config ownership; it is not an unchecked escape hatch.
    let canonical_id = {
        let db = state.db.lock().await;
        let Some(canonical) = crate::registry::device_id_for_binding(
            &db,
            crate::registry::ADAPTER_TUYA_CLOUD,
            device_id,
            "",
        )
        .ok()
        .flatten() else {
            return problem_typed(
                StatusCode::NOT_FOUND,
                "Tuya Cloud device not found",
                "No active Tuya Cloud binding exists for the supplied native device ID",
                &traceparent,
                "TUYA_CLOUD_DEVICE_NOT_FOUND",
                "lookup",
                false,
            );
        };
        if !crate::registry::device_exists(&db, &canonical).unwrap_or(false) {
            return problem_typed(
                StatusCode::NOT_FOUND,
                "Tuya Cloud device removed",
                "The canonical device is removed or unavailable",
                &traceparent,
                "TUYA_CLOUD_DEVICE_NOT_FOUND",
                "lookup",
                false,
            );
        }
        if let Err(message) = crate::registry::ensure_device_isolation(&db, &canonical) {
            return problem_typed(
                StatusCode::CONFLICT,
                "Adapter binding conflict",
                &message,
                &traceparent,
                "TUYA_BINDING_CONFLICT",
                "isolation",
                false,
            );
        }
        canonical
    };
    let lock = state.command_locks.lock_for(&canonical_id);
    let _guard = lock.lock().await;
    let _lease = match state.device_arbiter.try_acquire(
        &canonical_id,
        crate::runtime::operations::OperationKind::Command,
        None,
    ) {
        Ok(lease) => lease,
        Err(busy) => {
            return problem_typed(
                StatusCode::CONFLICT,
                "Tuya Cloud device busy",
                busy.code(),
                &traceparent,
                busy.code(),
                "arbiter",
                true,
            );
        }
    };
    let config_guard = state
        .command_locks
        .lock_for("tuya-cloud-config")
        .lock_owned()
        .await;
    let revision = {
        let db = state.db.lock().await;
        let enabled: i64 = db
            .query_row(
                "SELECT enabled FROM tuya_cloud_config WHERE id='default'",
                [],
                |row| row.get(0),
            )
            .optional()
            .ok()
            .flatten()
            .unwrap_or(0);
        if enabled == 0 {
            return problem_typed(
                StatusCode::CONFLICT,
                "Tuya Cloud disabled",
                "Tuya Cloud is explicitly disabled; no command was transmitted",
                &traceparent,
                "TUYA_CLOUD_DISABLED",
                "validate",
                false,
            );
        }
        let still_bound = crate::registry::device_id_for_binding(
            &db,
            crate::registry::ADAPTER_TUYA_CLOUD,
            device_id,
            "",
        )
        .ok()
        .flatten()
        .as_deref()
            == Some(canonical_id.as_str())
            && crate::registry::device_exists(&db, &canonical_id).unwrap_or(false)
            && crate::registry::ensure_device_isolation(&db, &canonical_id).is_ok();
        if !still_bound {
            return problem_typed(
                StatusCode::CONFLICT,
                "Tuya Cloud binding changed",
                "Device ownership changed before command dispatch",
                &traceparent,
                "TUYA_BINDING_CONFLICT",
                "validate",
                false,
            );
        }
        let revision = crate::registry::cloud_config_revision(&db).ok().flatten();
        let synced: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM tuya_cloud_devices WHERE id=?1 AND account_revision=COALESCE(?2,0)",
                rusqlite::params![device_id, revision],
                |row| row.get(0),
            )
            .unwrap_or(0);
        if synced == 0 {
            return problem_typed(
                StatusCode::CONFLICT,
                "Tuya Cloud inventory stale",
                "Cloud inventory has not been synchronized for the active account configuration",
                &traceparent,
                "TUYA_CLOUD_INVENTORY_STALE",
                "validate_inventory",
                false,
            );
        }
        revision
    };
    let handle = match state.cloud_policy.client(&state).await {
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
    if revision != Some(handle.revision) {
        return problem_typed(
            StatusCode::CONFLICT,
            "Tuya Cloud configuration changed",
            "Tuya Cloud configuration changed before command transmission",
            &traceparent,
            "TUYA_CLOUD_CONFIG_CHANGED",
            "validate",
            false,
        );
    }
    let client = std::sync::Arc::clone(&handle.client);
    {
        let db = state.db.lock().await;
        if crate::registry::cloud_config_revision(&db).ok().flatten() != revision {
            return problem_typed(
                StatusCode::CONFLICT,
                "Tuya Cloud configuration changed",
                "Tuya Cloud configuration changed before command transmission",
                &traceparent,
                "TUYA_CLOUD_CONFIG_CHANGED",
                "validate",
                false,
            );
        }
    }
    drop(config_guard);
    let send_result = client.send_commands(device_id, &commands).await;
    if let Err(error) = &send_result {
        state
            .cloud_policy
            .note_tuya_error(&state, &handle, error)
            .await;
    }
    let _ = crate::runtime::tuya_cloud_policy::flush_usage(&state).await;
    match send_result {
        Ok(()) => {
            {
                let db = state.db.lock().await;
                if crate::registry::cloud_config_revision(&db).ok().flatten() == revision {
                    let _ = crate::registry::update_cloud_command_result(&db, "accepted", None);
                }
            }
            Json(json!({"ok": true, "outcome": "accepted"})).into_response()
        }
        Err(error) => {
            let error_kind = if error.write_may_be_sent() {
                "unknown_outcome"
            } else if error.retryable() || matches!(error, TuyaCloudError::Region) {
                "not_sent"
            } else {
                "rejected"
            };
            {
                let db = state.db.lock().await;
                if crate::registry::cloud_config_revision(&db).ok().flatten() == revision {
                    let _ = crate::registry::update_cloud_command_result(
                        &db,
                        if error_kind == "unknown_outcome" {
                            "unknown"
                        } else {
                            "rejected"
                        },
                        Some(error.code()),
                    );
                }
            }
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
            let status = if matches!(
                &error,
                TuyaCloudError::RateLimited { .. } | TuyaCloudError::PolicyBlocked(_)
            ) {
                StatusCode::TOO_MANY_REQUESTS
            } else if matches!(&error, TuyaCloudError::Region) {
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::BAD_GATEWAY
            };
            (
                status,
                Json(json!({
                    "ok": false,
                    "error": error.safe_message(),
                    "errorCode": error.code(),
                    "errorKind": error_kind,
                    "outcome": if error_kind == "unknown_outcome" { "unknown" } else { "not_applied" },
                    "stage": error.stage(),
                    "retryable": error.retryable(),
                    "traceId": traceparent.get(3..11).unwrap_or("--------"),
                })),
            )
                .into_response()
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
        Some(status) if status.last_sync_status == "ready" && spec_stale > 0 => {
            ("degraded", "connected")
        }
        Some(status) if status.last_sync_status == "ready" => ("ready", "connected"),
        Some(status) if status.last_sync_status == "error" => ("degraded", "error"),
        Some(_) => ("degraded", "configured"),
    };
    drop(db);
    let usage = crate::runtime::tuya_cloud_policy::usage_summary(&state)
        .await
        .unwrap_or(Value::Null);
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
        "command": {
            "lastCommandAt": status.as_ref().and_then(|value| value.last_command_at.clone()),
            "lastCommandStatus": status.as_ref().map(|value| value.last_command_status.clone()).unwrap_or_default(),
            "lastCommandErrorCode": status.as_ref().and_then(|value| value.last_command_error_code.clone()),
        },
        "pulsarStatus": "disconnected",
        "requestUsage": usage.clone(),
        "lastRefreshAt": usage.get("lastRefreshAt").cloned().unwrap_or(Value::Null),
        "lastSuccessfulRefreshAt": usage.get("lastSuccessfulRefreshAt").cloned().unwrap_or(Value::Null),
        "lastRefreshErrorCode": usage.get("lastRefreshErrorCode").cloned().unwrap_or(Value::Null),
        "retryAfterUntil": usage.get("retryAfterUntil").cloned().unwrap_or(Value::Null),
        "exhaustedCode": usage.get("exhaustedCode").cloned().unwrap_or(Value::Null),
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
