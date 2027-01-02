//! Explicit manual-only Tuya Cloud actions and local request accounting.
//! GET/read handlers here never call vendor endpoints; only the POST actions
//! named refresh/sync/verify admit outbound requests.

use super::tuya_cloud::run_cloud_sync_response;
use super::util::{now_iso, problem_typed};
use crate::api::auth::TraceContext;
use crate::api::tuya_cloud_sync::SyncOptions;
use crate::runtime::tuya_cloud_policy::CloudFailure;
use crate::AppState;
use axum::{
    body::Bytes,
    extract::{Extension, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::time::Duration;

pub(super) fn failure_response(failure: &CloudFailure, trace: &str) -> Response {
    let status = StatusCode::from_u16(failure.status).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut body = json!({
        "type": format!("https://ruangkit.io/problems/{}", failure.code.to_ascii_lowercase().replace('_', "-")),
        "title": failure.title,
        "status": failure.status,
        "detail": failure.detail,
        "errorCode": failure.code,
        "stage": failure.stage,
        "retryable": failure.retryable,
        "traceId": trace.get(3..11).unwrap_or("--------"),
    });
    if let Some(seconds) = failure.retry_after_seconds {
        body["retryAfterSeconds"] = json!(seconds);
    }
    if let Some(next) = &failure.next_allowed_at {
        body["nextAllowedAt"] = json!(next);
    }
    (status, Json(body)).into_response()
}

fn bad_request(detail: &str, code: &str, trace: &str) -> Response {
    problem_typed(
        StatusCode::BAD_REQUEST,
        "Invalid Cloud request",
        detail,
        trace,
        code,
        "validate",
        false,
    )
}

fn parse_action_body(bytes: &Bytes, trace: &str) -> Result<Value, Response> {
    if bytes.is_empty() {
        return Ok(json!({}));
    }
    let value: Value = serde_json::from_slice(bytes).map_err(|_| {
        bad_request(
            "Request body must be a JSON object",
            "TUYA_INVALID_REQUEST",
            trace,
        )
    })?;
    if !value.is_object() {
        return Err(bad_request(
            "Request body must be a JSON object",
            "TUYA_INVALID_REQUEST",
            trace,
        ));
    }
    Ok(value)
}

fn flag(body: &Value, key: &str) -> bool {
    body.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn timeout_failure(code: &'static str, title: &'static str, detail: &str) -> CloudFailure {
    CloudFailure::new(503, title, code, detail, "network", true)
}

pub(crate) async fn cloud_refresh_device(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Path(device_id): Path<String>,
    body: Bytes,
) -> Response {
    let body = match parse_action_body(&body, &trace.traceparent) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let force = flag(&body, "force");
    if !crate::domain::valid_device_id(&device_id) {
        return bad_request(
            "Device IDs are opaque d_<hex> identifiers",
            "TUYA_INVALID_REQUEST",
            &trace.traceparent,
        );
    }
    let identity = match active_identity(&state, &trace.traceparent).await {
        Ok(identity) => identity,
        Err(response) => return response,
    };
    let key = format!("refresh:{}:{}:{}", identity.0, identity.1, device_id);
    let policy = state.cloud_policy.clone();
    let state_action = state.clone();
    let canonical = device_id.clone();
    let identity_key = identity.0.clone();
    let expected_revision = identity.1;
    let result =
        policy
            .coalesced(key, "status", identity_key.clone(), move || {
                let state = state_action.clone();
                async move {
                    run_refresh(&state, &canonical, &identity_key, expected_revision, force).await
                }
            })
            .await;
    let _ = crate::runtime::tuya_cloud_policy::flush_usage(&state).await;
    match result {
        Ok(value) => (StatusCode::OK, Json(value)).into_response(),
        Err(failure) => failure_response(&failure, &trace.traceparent),
    }
}

pub(super) async fn active_identity(
    state: &AppState,
    trace: &str,
) -> Result<(String, i64), Response> {
    let db = state.db.lock().await;
    let row = db
        .query_row(
            "SELECT region,client_id,uid,enabled,config_revision FROM tuya_cloud_config WHERE id='default'",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            },
        )
        .ok();
    let Some((region, client_id, uid, enabled, revision)) = row else {
        return Err(problem_typed(
            StatusCode::CONFLICT,
            "Tuya Cloud not configured",
            "Tuya Cloud credentials are not configured",
            trace,
            "TUYA_CLOUD_NOT_CONFIGURED",
            "validate",
            false,
        ));
    };
    if enabled == 0 {
        return Err(problem_typed(
            StatusCode::CONFLICT,
            "Tuya Cloud disabled",
            "Tuya Cloud is explicitly disabled; enable it before manual refresh",
            trace,
            "TUYA_CLOUD_DISABLED",
            "validate",
            false,
        ));
    }
    Ok((
        crate::runtime::tuya_cloud_policy::config_identity(&region, &client_id, &uid),
        revision,
    ))
}

async fn run_refresh(
    state: &AppState,
    canonical_id: &str,
    identity: &str,
    expected_revision: i64,
    force: bool,
) -> Result<Value, CloudFailure> {
    let handle = state.cloud_policy.client(state).await.map_err(|message| {
        CloudFailure::new(
            409,
            "Tuya Cloud unavailable",
            "TUYA_CLOUD_UNAVAILABLE",
            message,
            "config",
            false,
        )
    })?;
    if handle.identity != identity || handle.revision != expected_revision {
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
    let config_guard = state
        .command_locks
        .lock_for("tuya-cloud-config")
        .lock_owned()
        .await;
    let native_id = {
        let db = state.db.lock().await;
        crate::registry::ensure_device_isolation(&db, canonical_id).map_err(|message| {
            CloudFailure::new(
                409,
                "Tuya Cloud binding conflict",
                "TUYA_BINDING_CONFLICT",
                message,
                "validate",
                false,
            )
        })?;
        if !crate::registry::device_exists(&db, canonical_id).unwrap_or(false) {
            return Err(CloudFailure::new(
                404,
                "Tuya Cloud device not found",
                "TUYA_CLOUD_DEVICE_NOT_FOUND",
                "No active Cloud device with this ID exists",
                "lookup",
                false,
            ));
        }
        let binding = crate::registry::load_device_bindings(&db, canonical_id)
            .ok()
            .and_then(|rows| {
                rows.into_iter()
                    .find(|row| row.0 == crate::registry::ADAPTER_TUYA_CLOUD)
            })
            .ok_or_else(|| {
                CloudFailure::new(
                    404,
                    "Tuya Cloud device not found",
                    "TUYA_CLOUD_DEVICE_NOT_FOUND",
                    "Device is not bound to the Tuya Cloud adapter",
                    "lookup",
                    false,
                )
            })?;
        let revision = crate::registry::cloud_config_revision(&db).ok().flatten();
        if revision != Some(handle.revision) {
            return Err(CloudFailure::new(
                409,
                "Tuya Cloud configuration changed",
                "TUYA_CLOUD_CONFIG_CHANGED",
                "Tuya Cloud configuration changed before refresh",
                "validate",
                true,
            ));
        }
        let synced: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM tuya_cloud_devices WHERE id=?1 AND account_revision=COALESCE(?2,0)",
                rusqlite::params![&binding.1, revision],
                |row| row.get(0),
            )
            .unwrap_or(0);
        if synced == 0 {
            return Err(CloudFailure::new(
                409,
                "Tuya Cloud inventory stale",
                "TUYA_CLOUD_INVENTORY_STALE",
                "Cloud inventory has not been synchronized for the active account configuration",
                "validate_inventory",
                false,
            ));
        }
        binding.1
    };
    drop(config_guard);
    let timeout_secs = std::env::var("CORE_TUYA_CLOUD_REFRESH_TIMEOUT_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(15)
        .clamp(1, 60);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(timeout_secs);
    let read_started = now_iso();
    let fetched = tokio::time::timeout_at(deadline, handle.client.fetch_status(&native_id)).await;
    let _ = crate::runtime::tuya_cloud_policy::flush_usage(state).await;
    match fetched {
        Ok(Ok(status)) => {
            let events = {
                let db = state.db.lock().await;
                if crate::registry::cloud_config_revision(&db).ok().flatten()
                    != Some(handle.revision)
                {
                    return Err(CloudFailure::new(409, "Tuya Cloud configuration changed", "TUYA_CLOUD_CONFIG_CHANGED", "Tuya Cloud configuration changed during refresh; cached data was not modified", "validate", true));
                }
                let (_, list) = crate::runtime::tuya_observation::observe_cloud_status_locked(
                    &db,
                    &state.core_id,
                    &native_id,
                    &status,
                    None,
                    &read_started,
                    "manual_refresh",
                    Some(handle.revision),
                )
                .map_err(|error| {
                    CloudFailure::new(
                        500,
                        "Tuya Cloud refresh failed",
                        "TUYA_STORAGE_ERROR",
                        error,
                        "observe",
                        true,
                    )
                })?;
                list
            };
            for event in events {
                let _ = state.events.send(event);
            }
            state
                .cloud_policy
                .mark_refresh_result(identity, handle.revision, true, None);
            state
                .cloud_policy
                .persist_state(state, identity, handle.revision)
                .await;
            Ok(json!({
                "ok": true,
                "deviceId": canonical_id,
                "observedAt": read_started,
                "refreshedAt": now_iso(),
                "cached": false,
                "manual": true,
                "vendorRequestMade": true,
            }))
        }
        Ok(Err(error)) => {
            state
                .cloud_policy
                .note_tuya_error(state, &handle, &error)
                .await;
            let failure = CloudFailure::from_tuya(&error);
            state.cloud_policy.mark_refresh_result(
                identity,
                handle.revision,
                false,
                Some(&failure),
            );
            state
                .cloud_policy
                .persist_state(state, identity, handle.revision)
                .await;
            Err(failure)
        }
        Err(_) => {
            let failure = timeout_failure(
                "TUYA_CLOUD_TIMEOUT",
                "Tuya Cloud refresh timed out",
                "Manual device refresh exceeded its bounded deadline; cached data was preserved",
            );
            state.cloud_policy.mark_refresh_result(
                identity,
                handle.revision,
                false,
                Some(&failure),
            );
            state
                .cloud_policy
                .persist_state(state, identity, handle.revision)
                .await;
            Err(failure)
        }
    }
}

pub(crate) async fn cloud_verify(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    body: Bytes,
) -> Response {
    let body = match parse_action_body(&body, &trace.traceparent) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let force = flag(&body, "force");
    let identity = match active_identity(&state, &trace.traceparent).await {
        Ok(identity) => identity,
        Err(response) => return response,
    };
    let key = format!("verify:{}:{}", identity.0, identity.1);
    let policy = state.cloud_policy.clone();
    let state_action = state.clone();
    let identity_key = identity.0.clone();
    let expected_revision = identity.1;
    let result = policy
        .coalesced(key, "auth", identity_key.clone(), move || {
            let state = state_action.clone();
            async move {
                let handle = state.cloud_policy.client(&state).await.map_err(|message| {
                    CloudFailure::new(
                        409,
                        "Tuya Cloud unavailable",
                        "TUYA_CLOUD_UNAVAILABLE",
                        message,
                        "config",
                        false,
                    )
                })?;
                if handle.identity != identity_key || handle.revision != expected_revision {
                    return Err(CloudFailure::new(
                        409,
                        "Tuya Cloud configuration changed",
                        "TUYA_CLOUD_CONFIG_CHANGED",
                        "Tuya Cloud configuration changed before verification",
                        "validate",
                        true,
                    ));
                }
                if force {
                    state.cloud_policy.clear_exhausted_guard(&state).await;
                }
                let timeout_secs = std::env::var("CORE_TUYA_CLOUD_VERIFY_TIMEOUT_SECONDS")
                    .ok()
                    .and_then(|value| value.parse::<u64>().ok())
                    .unwrap_or(15)
                    .clamp(1, 60);
                let deadline = tokio::time::Instant::now() + Duration::from_secs(timeout_secs);
                let outcome =
                    tokio::time::timeout_at(deadline, handle.client.verify_credentials()).await;
                let _ = crate::runtime::tuya_cloud_policy::flush_usage(&state).await;
                match outcome {
                    Ok(Ok(())) => {
                        state
                            .cloud_policy
                            .persist_state(&state, &identity_key, handle.revision)
                            .await;
                        Ok(json!({"ok": true, "verifiedAt": now_iso(), "manual": true}))
                    }
                    Ok(Err(error)) => {
                        state
                            .cloud_policy
                            .note_tuya_error(&state, &handle, &error)
                            .await;
                        Err(CloudFailure::from_tuya(&error))
                    }
                    Err(_) => Err(timeout_failure(
                        "TUYA_CLOUD_TIMEOUT",
                        "Tuya Cloud verification timed out",
                        "Credential verification exceeded its bounded deadline",
                    )),
                }
            }
        })
        .await;
    let _ = crate::runtime::tuya_cloud_policy::flush_usage(&state).await;
    match result {
        Ok(value) => (StatusCode::OK, Json(value)).into_response(),
        Err(failure) => failure_response(&failure, &trace.traceparent),
    }
}

pub(crate) async fn cloud_usage(
    State(state): State<AppState>,
    Extension(_auth): Extension<crate::api::auth::AuthContext>,
) -> Response {
    match crate::runtime::tuya_cloud_policy::usage_summary(&state).await {
        Ok(value) => Json(value).into_response(),
        Err(error) => problem_typed(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            &format!("Could not read Cloud request usage: {error}"),
            "",
            "TUYA_STORAGE_ERROR",
            "query",
            true,
        ),
    }
}

pub(crate) async fn cloud_sync_action(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    body: Bytes,
) -> Response {
    let body = match parse_action_body(&body, &trace.traceparent) {
        Ok(value) => value,
        Err(response) => return response,
    };
    let options = SyncOptions {
        force: flag(&body, "force"),
        refresh_specifications: flag(&body, "refreshSpecifications"),
    };
    run_cloud_sync_response(state, trace.traceparent, options).await
}
