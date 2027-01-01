//! Async admission/completion hooks for the manual-only Tuya Cloud policy.
//! Admission reserves and durably records an attempt before network I/O;
//! known vendor guards are recorded at the response boundary.

use super::tuya_cloud_policy::{
    config_identity, day_key, month_key, state_row, CloudPolicyInner, RuntimeState,
};
use super::tuya_cloud_usage::persist_usage_events;
use crate::registry::{self, CloudUsageEvent};
use crate::tuya_cloud::{CloudRequestEventKind, CloudRequestHooks, TuyaCloudError};
use rusqlite::OptionalExtension;
use std::sync::{Arc, Weak};
use time::{Duration as TimeDuration, OffsetDateTime};
use tokio::sync::Mutex as AsyncMutex;

type CloudConfigSnapshot = (String, String, String, i64, i64);

pub(super) fn apply_error_guard(
    runtime: &mut RuntimeState,
    error: &TuyaCloudError,
    now: OffsetDateTime,
) {
    match error {
        TuyaCloudError::RateLimited { retry_after_secs } => match retry_after_secs {
            Some(seconds) => {
                runtime.retry_after_until = Some(now + TimeDuration::seconds(*seconds as i64));
            }
            None => {
                runtime.exhausted_code = Some("TUYA_CLOUD_RATE_LIMITED");
                runtime.blocked_reason = Some("TUYA_CLOUD_RATE_LIMITED");
            }
        },
        TuyaCloudError::Api { classification, .. } if *classification == "subscription_expired" => {
            runtime.exhausted_code = Some("TUYA_CLOUD_SUBSCRIPTION_EXPIRED");
            runtime.blocked_reason = Some("TUYA_CLOUD_SUBSCRIPTION_EXPIRED");
        }
        TuyaCloudError::Api { classification, .. } if *classification == "permission_denied" => {
            runtime.exhausted_code = Some("TUYA_CLOUD_PERMISSION_DENIED");
            runtime.blocked_reason = Some("TUYA_CLOUD_PERMISSION_DENIED");
        }
        _ => {}
    }
}

fn event_at(now: OffsetDateTime) -> String {
    crate::time_util::format_iso_millis(now)
}

pub(super) fn hooks_for(
    inner: &Arc<CloudPolicyInner>,
    identity: String,
    revision: i64,
    db: Arc<AsyncMutex<rusqlite::Connection>>,
) -> Arc<CloudRequestHooks> {
    let admit_weak: Weak<CloudPolicyInner> = Arc::downgrade(inner);
    let admit_identity = identity.clone();
    let admit_db = Arc::clone(&db);
    let admit: crate::tuya_cloud::CloudRequestAdmission = Arc::new(move |category| {
        let weak = admit_weak.clone();
        let identity = admit_identity.clone();
        let db = Arc::clone(&admit_db);
        Box::pin(async move {
            let Some(inner) = weak.upgrade() else {
                return Err(TuyaCloudError::PolicyBlocked(
                    "TUYA_CLOUD_POLICY_UNAVAILABLE",
                ));
            };
            let _serial = inner.admission.lock().await;
            let now = OffsetDateTime::now_utc();
            let event = {
                let Ok(mut runtime) = inner.runtime.lock() else {
                    return Err(TuyaCloudError::PolicyBlocked(
                        "TUYA_CLOUD_POLICY_UNAVAILABLE",
                    ));
                };
                runtime.tick(now);
                if runtime.active_revision != Some(revision) || runtime.identity != identity {
                    return Err(TuyaCloudError::PolicyBlocked("TUYA_CLOUD_CONFIG_CHANGED"));
                }
                if runtime.retry_after_until.is_some() {
                    runtime.push(&identity, category.as_str(), false, false, true, false, now);
                    return Err(TuyaCloudError::PolicyBlocked("TUYA_CLOUD_RETRY_AFTER"));
                }
                if let Some(code) = runtime.exhausted_code {
                    runtime.push(&identity, category.as_str(), false, false, true, false, now);
                    return Err(TuyaCloudError::PolicyBlocked(code));
                }
                if runtime
                    .daily_budget
                    .is_some_and(|budget| runtime.daily_attempts >= budget)
                {
                    runtime.push(&identity, category.as_str(), false, false, true, false, now);
                    return Err(TuyaCloudError::PolicyBlocked(
                        "TUYA_CLOUD_LOCAL_BUDGET_EXHAUSTED",
                    ));
                }
                runtime.daily_attempts = runtime.daily_attempts.saturating_add(1);
                CloudUsageEvent {
                    identity: identity.clone(),
                    day: day_key(now),
                    month: month_key(now),
                    category: category.as_str().to_owned(),
                    attempted: true,
                    failed: false,
                    blocked: false,
                    coalesced: false,
                    at: event_at(now),
                }
            };
            enum AdmissionDb {
                Persisted,
                ConfigChanged,
                StorageError,
            }
            let outcome = {
                let guard = db.lock().await;
                let config: Result<Option<CloudConfigSnapshot>, _> = guard
                    .query_row(
                        "SELECT region,client_id,uid,enabled,config_revision FROM tuya_cloud_config WHERE id='default'",
                        [],
                        |row| {
                            Ok((
                                row.get(0)?,
                                row.get(1)?,
                                row.get(2)?,
                                row.get(3)?,
                                row.get(4)?,
                            ))
                        },
                    )
                    .optional();
                match config {
                    Ok(Some((region, client_id, uid, enabled, current_revision)))
                        if enabled != 0
                            && current_revision == revision
                            && config_identity(&region, &client_id, &uid) == identity =>
                    {
                        if persist_usage_events(&guard, &[event]).is_ok() {
                            AdmissionDb::Persisted
                        } else {
                            AdmissionDb::StorageError
                        }
                    }
                    Ok(_) => AdmissionDb::ConfigChanged,
                    Err(_) => AdmissionDb::StorageError,
                }
            };
            if !matches!(outcome, AdmissionDb::Persisted) {
                if let Ok(mut runtime) = inner.runtime.lock() {
                    runtime.daily_attempts = runtime.daily_attempts.saturating_sub(1);
                }
                return Err(match outcome {
                    AdmissionDb::ConfigChanged => {
                        TuyaCloudError::PolicyBlocked("TUYA_CLOUD_CONFIG_CHANGED")
                    }
                    _ => TuyaCloudError::PolicyBlocked("TUYA_CLOUD_POLICY_STORAGE_ERROR"),
                });
            }
            Ok(())
        })
    });
    let complete_weak: Weak<CloudPolicyInner> = Arc::downgrade(inner);
    let complete_identity = identity;
    let complete: crate::tuya_cloud::CloudRequestCompletion =
        Arc::new(move |category, kind, error| {
            let weak = complete_weak.clone();
            let identity = complete_identity.clone();
            let db = Arc::clone(&db);
            Box::pin(async move {
                let Some(inner) = weak.upgrade() else {
                    return;
                };
                let now = OffsetDateTime::now_utc();
                let row = {
                    let Ok(mut runtime) = inner.runtime.lock() else {
                        return;
                    };
                    runtime.tick(now);
                    let current =
                        runtime.identity == identity && runtime.active_revision == Some(revision);
                    match kind {
                        CloudRequestEventKind::Failed => {
                            if current {
                                if let Some(error) = &error {
                                    apply_error_guard(&mut runtime, error, now);
                                }
                            }
                            runtime.push(
                                &identity,
                                category.as_str(),
                                false,
                                true,
                                false,
                                false,
                                now,
                            );
                            current.then(|| state_row(&runtime))
                        }
                        _ => None,
                    }
                };
                if let Some(row) = row {
                    let guard = db.lock().await;
                    let _ = registry::save_cloud_policy_state(&guard, &row);
                }
            })
        });
    Arc::new(CloudRequestHooks { admit, complete })
}
