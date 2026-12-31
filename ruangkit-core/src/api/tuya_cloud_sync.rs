//! Bounded Tuya Cloud inventory/specification synchronization with whole-sync
//! deadline, cache TTL, config-change detection and transactional commit.
use crate::api::util::{now_iso, problem_typed};
use crate::diagnostics::{log_diagnostic, DiagnosticEvent};
use crate::domain::Availability;
use crate::runtime::tuya_observation::filter_cloud_status;
use crate::tuya_cloud::{TuyaCloudError, TuyaCloudSpecification};
use crate::tuya_cloud_mapping::build_cloud_profile;
use crate::AppState;
use axum::{http::StatusCode, response::Response};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

struct CommitError {
    status: StatusCode,
    code: &'static str,
    stage: &'static str,
    detail: String,
    retryable: bool,
}

impl CommitError {
    fn storage(stage: &'static str, detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "TUYA_STORAGE_ERROR",
            stage,
            detail: detail.into(),
            retryable: true,
        }
    }
    fn profile(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "TUYA_CLOUD_PROFILE_FAILED",
            stage: "profile",
            detail: detail.into(),
            retryable: true,
        }
    }
    fn into_response(self, trace: &str, title: &'static str) -> Response {
        problem_typed(
            self.status,
            title,
            &self.detail,
            trace,
            self.code,
            self.stage,
            self.retryable,
        )
    }
}

enum SpecFetch {
    Fresh(TuyaCloudSpecification),
    Cached,
    Failed {
        code: String,
        stage: &'static str,
        retryable: bool,
        detail: String,
    },
}

fn env_secs(name: &str, default: u64, min: u64, max: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(default)
        .clamp(min, max)
}

async fn fail_sync(
    state: &AppState,
    trace: &str,
    error: TuyaCloudError,
    title: &str,
    revision: i64,
) -> Response {
    {
        let db = state.db.lock().await;
        if sync_still_current(&db, revision) {
            let _ = crate::registry::update_cloud_sync_result(
                &db,
                false,
                Some(error.code()),
                Some(&error.safe_message()),
            );
        }
    }
    let response = lens_cloud_failure(&error, trace, title);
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
    response
}

fn lens_cloud_failure(error: &TuyaCloudError, trace: &str, title: &str) -> Response {
    let status = match error {
        TuyaCloudError::RateLimited { .. } | TuyaCloudError::PolicyBlocked(_) => {
            StatusCode::TOO_MANY_REQUESTS
        }
        TuyaCloudError::Transport | TuyaCloudError::Status | TuyaCloudError::Response => {
            StatusCode::BAD_GATEWAY
        }
        TuyaCloudError::Api { .. } => StatusCode::BAD_GATEWAY,
        _ => StatusCode::BAD_REQUEST,
    };
    problem_typed(
        status,
        title,
        &error.safe_message(),
        trace,
        error.code(),
        error.stage(),
        error.retryable(),
    )
}

struct SyncConfig {
    enabled: i64,
    revision: i64,
}

fn read_sync_config(db: &rusqlite::Connection) -> Option<SyncConfig> {
    db.query_row(
        "SELECT enabled,config_revision FROM tuya_cloud_config WHERE id='default'",
        [],
        |row| {
            Ok(SyncConfig {
                enabled: row.get(0)?,
                revision: row.get(1)?,
            })
        },
    )
    .ok()
}

fn sync_still_current(db: &rusqlite::Connection, revision: i64) -> bool {
    read_sync_config(db).is_some_and(|cfg| cfg.revision == revision)
}

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct SyncOptions {
    pub force: bool,
    pub refresh_specifications: bool,
}

pub(crate) struct SyncOutcome {
    pub(crate) diagnostics: Vec<Value>,
    pub(crate) specification_calls: Value,
}

pub(crate) async fn sync_inner_options(
    state: &AppState,
    trace: &str,
    options: SyncOptions,
) -> Result<SyncOutcome, Response> {
    let initial = {
        let db = state.db.lock().await;
        read_sync_config(&db)
    };
    let Some(initial) = initial else {
        return Err(problem_typed(
            StatusCode::BAD_REQUEST,
            "Tuya Cloud not configured",
            "Tuya Cloud credentials are not configured",
            trace,
            "TUYA_CLOUD_NOT_CONFIGURED",
            "sync",
            false,
        ));
    };
    if initial.enabled == 0 {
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
    let identity = {
        let db = state.db.lock().await;
        db.query_row(
            "SELECT region,client_id,uid FROM tuya_cloud_config WHERE id='default'",
            [],
            |row| {
                Ok(crate::runtime::tuya_cloud_policy::config_identity(
                    &row.get::<_, String>(0)?,
                    &row.get::<_, String>(1)?,
                    &row.get::<_, String>(2)?,
                ))
            },
        )
        .unwrap_or_default()
    };
    let _scope_guard = state
        .cloud_policy
        .try_scope(
            &format!("sync:{}:{}", identity, initial.revision),
            "inventory",
            &identity,
        )
        .map_err(|failure| super::tuya_cloud_manual::failure_response(&failure, trace))?;
    let _sync_guard = state
        .command_locks
        .lock_for("tuya-cloud-sync")
        .lock_owned()
        .await;
    let deadline_secs = env_secs("CORE_TUYA_CLOUD_SYNC_DEADLINE_SECONDS", 30, 5, 120);
    let deadline = tokio::time::Instant::now() + Duration::from_secs(deadline_secs);
    let handle = match state.cloud_policy.client(state).await {
        Ok(value) => value,
        Err(error) => {
            {
                let db = state.db.lock().await;
                if sync_still_current(&db, initial.revision) {
                    let _ = crate::registry::update_cloud_sync_result(
                        &db,
                        false,
                        Some("TUYA_CLOUD_NOT_CONFIGURED"),
                        Some("Tuya Cloud credentials are not configured"),
                    );
                }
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
    if handle.revision != initial.revision || handle.identity != identity {
        return Err(problem_typed(
            StatusCode::CONFLICT,
            "Tuya Cloud configuration changed",
            "Tuya Cloud configuration changed before sync; retry with the current configuration",
            trace,
            "TUYA_CLOUD_CONFIG_CHANGED",
            "sync",
            true,
        ));
    }
    if options.force {
        state.cloud_policy.clear_exhausted_guard(state).await;
    }
    let client = std::sync::Arc::clone(&handle.client);
    let uid = handle.uid.clone();
    let inventory_read_started = now_iso();
    let devices = match tokio::time::timeout_at(
        deadline,
        client.sync_devices(if uid.is_empty() { None } else { Some(&uid) }),
    )
    .await
    {
        Ok(Ok(devices)) => devices,
        Ok(Err(error)) => {
            state
                .cloud_policy
                .note_tuya_error(state, &handle, &error)
                .await;
            let _ = crate::runtime::tuya_cloud_policy::flush_usage(state).await;
            return Err(fail_sync(
                state,
                trace,
                error,
                "Tuya Cloud sync failed",
                initial.revision,
            )
            .await);
        }
        Err(_) => {
            let _ = crate::runtime::tuya_cloud_policy::flush_usage(state).await;
            {
                let db = state.db.lock().await;
                if sync_still_current(&db, initial.revision) {
                    let _ = crate::registry::update_cloud_sync_result(
                        &db,
                        false,
                        Some("TUYA_CLOUD_TIMEOUT"),
                        Some("Cloud inventory sync exceeded the whole-sync deadline"),
                    );
                }
            }
            return Err(problem_typed(
                StatusCode::GATEWAY_TIMEOUT,
                "Tuya Cloud sync timed out",
                "Cloud inventory sync exceeded the whole-sync deadline",
                trace,
                "TUYA_CLOUD_TIMEOUT",
                "inventory",
                true,
            ));
        }
    };
    let ttl = env_secs("CORE_TUYA_CLOUD_SPEC_TTL_SECONDS", 86_400, 60, 30 * 86_400) as i64;
    let fresh_cache: HashMap<String, bool> = {
        let db = state.db.lock().await;
        devices
            .iter()
            .map(|device| {
                let fresh = !options.refresh_specifications
                    && crate::registry::cloud_specification_fresh(
                        &db,
                        &device.id,
                        &device.product_id,
                        ttl,
                    )
                    .unwrap_or(false);
                (device.id.clone(), fresh)
            })
            .collect()
    };
    // Specification requests are admitted one at a time through the durable
    // policy gate. Once a guard/rate-limit result is known, no further
    // unadmitted specification request is issued; cached specifications stay
    // intact and earlier partial outcomes are preserved.
    let cached_specs = fresh_cache.values().filter(|fresh| **fresh).count();
    let planned_spec_calls = devices.len().saturating_sub(cached_specs);
    let mut executed_spec_calls = 0usize;
    let mut not_sent_spec_calls = 0usize;
    let mut fetches = BTreeMap::new();
    let mut stopped: Option<(String, &'static str, bool, String)> = None;
    for device in &devices {
        if fresh_cache.get(&device.id).copied().unwrap_or(false) {
            fetches.insert(device.id.clone(), SpecFetch::Cached);
            continue;
        }
        if let Some((code, stage, retryable, detail)) = stopped.clone() {
            not_sent_spec_calls += 1;
            fetches.insert(
                device.id.clone(),
                SpecFetch::Failed {
                    code,
                    stage,
                    retryable,
                    detail,
                },
            );
            continue;
        }
        executed_spec_calls += 1;
        let outcome =
            tokio::time::timeout_at(deadline, client.fetch_specification(&device.id)).await;
        let result = match outcome {
            Ok(Ok(spec)) => SpecFetch::Fresh(spec),
            Ok(Err(error)) => {
                let guard = matches!(
                    error,
                    TuyaCloudError::RateLimited { .. } | TuyaCloudError::PolicyBlocked(_)
                ) || matches!(
                    &error,
                    TuyaCloudError::Api { classification, .. }
                        if *classification == "subscription_expired"
                            || *classification == "permission_denied"
                );
                let failure = SpecFetch::Failed {
                    code: error.code().to_owned(),
                    stage: error.stage(),
                    retryable: error.retryable(),
                    detail: error.safe_message(),
                };
                if guard {
                    if let SpecFetch::Failed {
                        code,
                        stage,
                        retryable,
                        detail,
                    } = &failure
                    {
                        stopped = Some((code.clone(), stage, *retryable, detail.clone()));
                    }
                }
                failure
            }
            Err(_) => SpecFetch::Failed {
                code: "TUYA_CLOUD_TIMEOUT".to_owned(),
                stage: "spec",
                retryable: true,
                detail: "specification fetch exceeded the whole-sync deadline".into(),
            },
        };
        fetches.insert(device.id.clone(), result);
    }
    let _ = crate::runtime::tuya_cloud_policy::flush_usage(state).await;

    let now = now_iso();
    let mut events_to_emit = Vec::new();
    let mut diagnostics = Vec::new();
    let mut telemetry_items: Vec<Value> = Vec::new();
    {
        let db = state.db.lock().await;
        let current = read_sync_config(&db);
        if current.as_ref().map(|cfg| (cfg.enabled, cfg.revision)) != Some((1, initial.revision)) {
            return Err(problem_typed(
                StatusCode::CONFLICT,
                "Tuya Cloud configuration changed",
                "Tuya Cloud configuration changed during sync; retry with the current configuration",
                trace,
                "TUYA_CLOUD_CONFIG_CHANGED",
                "sync",
                true,
            ));
        }
        let commit = (|| -> Result<Vec<Value>, CommitError> {
            db.execute_batch("SAVEPOINT cloud_sync")
                .map_err(|error| CommitError::storage("sync", error.to_string()))?;
            for device in &devices {
                let encrypted_key = if device.local_key().is_empty() {
                    String::new()
                } else {
                    state.secrets.encrypt(device.local_key()).map_err(|_| {
                        CommitError::storage(
                            "encrypt_key",
                            "Could not protect Tuya device local key",
                        )
                    })?
                };
                let filtered_status = filter_cloud_status(&device.status);
                let has_status = !filtered_status.is_empty();
                let status =
                    serde_json::to_string(&filtered_status).unwrap_or_else(|_| "[]".into());
                let updated_at = if has_status { now.as_str() } else { "" };
                let spec_version = match fetches.get(&device.id) {
                    Some(SpecFetch::Fresh(spec)) => format!(
                        "{}:{}",
                        spec.category,
                        spec.functions.len() + spec.status.len()
                    ),
                    _ => String::new(),
                };
                db.execute(
                    "INSERT INTO tuya_cloud_devices(id,name,category,product_name,product_id,spec_version,online,ip,status_json,local_key,account_revision,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12) ON CONFLICT(id) DO UPDATE SET name=excluded.name,category=excluded.category,product_name=excluded.product_name,product_id=CASE WHEN excluded.product_id!='' THEN excluded.product_id ELSE tuya_cloud_devices.product_id END,spec_version=CASE WHEN excluded.spec_version!='' THEN excluded.spec_version ELSE tuya_cloud_devices.spec_version END,online=excluded.online,ip=excluded.ip,status_json=CASE WHEN ?13 THEN excluded.status_json ELSE tuya_cloud_devices.status_json END,local_key=CASE WHEN excluded.local_key!='' THEN excluded.local_key ELSE tuya_cloud_devices.local_key END,account_revision=excluded.account_revision,updated_at=CASE WHEN ?13 THEN excluded.updated_at ELSE tuya_cloud_devices.updated_at END",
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
                        initial.revision,
                        updated_at,
                        has_status as i64
                    ],
                )
                .map_err(|error| CommitError::storage("persist_inventory", error.to_string()))?;
            }
            for device in &devices {
                match fetches.get(&device.id) {
                    Some(SpecFetch::Fresh(spec)) => {
                        let value = serde_json::to_value(spec).map_err(|_| {
                            CommitError::storage(
                                "specification",
                                "Could not encode Cloud specification",
                            )
                        })?;
                        crate::registry::save_cloud_specification_versioned(
                            &db,
                            &device.id,
                            &value,
                            "tuya_cloud_openapi_specification",
                            &spec.category,
                            &device.product_id,
                        )
                        .map_err(|error| CommitError::storage("specification", error))?;
                    }
                    Some(SpecFetch::Cached) => {}
                    Some(SpecFetch::Failed {
                        code,
                        stage,
                        retryable,
                        detail,
                    }) => {
                        crate::registry::mark_cloud_specification_stale(&db, &device.id)
                            .map_err(|error| CommitError::storage("specification_stale", error))?;
                        diagnostics.push(json!({
                            "deviceId": device.id,
                            "errorCode": code,
                            "stage": stage,
                            "retryable": retryable,
                            "detail": detail,
                        }));
                    }
                    None => {}
                }
            }
            crate::registry::sync_legacy_devices(&db, &state.core_id)
                .map_err(|error| CommitError::storage("sync_registry", error))?;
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
                if !crate::registry::device_exists(&db, &canonical).unwrap_or(false) {
                    continue;
                }
                let filtered_status = filter_cloud_status(&device.status);
                if !filtered_status.is_empty() {
                    let availability = Some(if device.online {
                        Availability::Online
                    } else {
                        Availability::Offline
                    });
                    let (_, events) =
                        crate::runtime::tuya_observation::observe_cloud_status_locked(
                            &db,
                            &state.core_id,
                            &device.id,
                            &filtered_status,
                            availability,
                            &inventory_read_started,
                            "cloud_sync",
                            Some(initial.revision),
                        )
                        .map_err(|error| CommitError::storage("observe", error))?;
                    events_to_emit.extend(events);
                }
                let fresh_spec = matches!(
                    fetches.get(&device.id),
                    Some(SpecFetch::Fresh(_) | SpecFetch::Cached)
                );
                if fresh_spec {
                    if let Ok(Some((spec_value, _provenance, _stale, _fetched))) =
                        crate::registry::get_cloud_specification(&db, &device.id)
                    {
                        if let Ok(spec) =
                            serde_json::from_value::<TuyaCloudSpecification>(spec_value)
                        {
                            let build = build_cloud_profile(&spec);
                            if let Some(profile) = build.profile {
                                crate::registry::apply_auto_profile(
                                    &db,
                                    &state.core_id,
                                    &canonical,
                                    &profile,
                                    "cloud_spec",
                                )
                                .map_err(CommitError::profile)?;
                            }
                        }
                    }
                }
            }
            if let Some(first) = diagnostics.first() {
                let code = first
                    .get("errorCode")
                    .and_then(Value::as_str)
                    .unwrap_or("TUYA_CLOUD_SPEC_PARTIAL");
                let detail = first
                    .get("detail")
                    .and_then(Value::as_str)
                    .unwrap_or("Some Cloud specifications could not be refreshed");
                crate::registry::update_cloud_sync_result(&db, false, Some(code), Some(detail))
                    .map_err(|error| CommitError::storage("sync_status", error))?;
            } else {
                crate::registry::update_cloud_sync_result(&db, true, None, None)
                    .map_err(|error| CommitError::storage("sync_status", error))?;
            }
            db.execute_batch("RELEASE cloud_sync")
                .map_err(|error| CommitError::storage("commit", error.to_string()))?;
            Ok(diagnostics.clone())
        })();
        match commit {
            Ok(diagnostics) => {
                // Prepare sanitized telemetry only after the transaction commits.
                for device in &devices {
                    let filtered_status = filter_cloud_status(&device.status);
                    if filtered_status.is_empty() {
                        continue;
                    }
                    let metrics: serde_json::Map<String, Value> = filtered_status
                        .into_iter()
                        .map(|status| (status.code, status.value))
                        .collect();
                    telemetry_items.push(json!({
                        "kind":"tuya_conn",
                        "deviceId":device.id,
                        "metrics":metrics,
                        "online":device.online,
                        "receivedAtIso":now
                    }));
                }
                let _ = diagnostics;
            }
            Err(error) => {
                let _ = db.execute_batch("ROLLBACK TO cloud_sync; RELEASE cloud_sync");
                if sync_still_current(&db, initial.revision) {
                    let _ = crate::registry::update_cloud_sync_result(
                        &db,
                        false,
                        Some(error.code),
                        Some(&error.detail),
                    );
                }
                return Err(error.into_response(trace, "Tuya Cloud sync failed"));
            }
        }
    }
    for event in events_to_emit {
        let _ = state.events.send(event);
    }
    if let Some(sender) = state.telemetry.lock().await.clone() {
        for item in telemetry_items {
            let device_id = item
                .get("deviceId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let _ = sender.try_send(format!("tuya_conn::{}:", device_id), item);
        }
    }
    crate::api::util::resync_registry_and_emit(state).await;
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
    let _ = crate::runtime::tuya_cloud_policy::flush_usage(state).await;
    Ok(SyncOutcome {
        diagnostics,
        specification_calls: json!({
            "planned": planned_spec_calls,
            "executed": executed_spec_calls,
            "cached": cached_specs,
            "notSent": not_sent_spec_calls,
        }),
    })
}
