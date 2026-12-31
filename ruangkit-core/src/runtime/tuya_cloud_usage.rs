//! Cloud request usage flush and local-estimate summary projection.

use super::tuya_cloud_policy::{config_identity, day_key, month_key, parse_time};
use crate::registry::{self, CloudUsageEvent};
use crate::AppState;
use serde_json::{json, Value};
#[cfg(test)]
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use time::OffsetDateTime;

#[cfg(test)]
static FAIL_USAGE_WRITES: AtomicBool = AtomicBool::new(false);

#[cfg(test)]
pub(crate) fn set_test_fail_usage_persistence(fail: bool) {
    FAIL_USAGE_WRITES.store(fail, Ordering::SeqCst);
}

pub(crate) fn persist_usage_events(
    db: &rusqlite::Connection,
    events: &[CloudUsageEvent],
) -> Result<(), String> {
    #[cfg(test)]
    if FAIL_USAGE_WRITES.load(Ordering::SeqCst) {
        return Err("injected usage persistence failure".to_owned());
    }
    registry::record_cloud_usage_events(db, events)
}

pub(crate) async fn flush_usage(state: &AppState) -> Result<(), String> {
    let inner = Arc::clone(&state.cloud_policy.inner);
    let _flush = inner.flush_lock.lock().await;
    let pending = {
        let Ok(mut runtime) = inner.runtime.lock() else {
            return Err("Cloud request policy state is unavailable".to_owned());
        };
        if runtime.pending.is_empty() {
            return Ok(());
        }
        std::mem::take(&mut runtime.pending)
    };
    let events: Vec<CloudUsageEvent> = pending
        .iter()
        .map(|item| {
            let parsed = parse_time(Some(&item.at)).unwrap_or_else(OffsetDateTime::now_utc);
            CloudUsageEvent {
                identity: item.identity.clone(),
                day: day_key(parsed),
                month: month_key(parsed),
                category: item.category.to_owned(),
                attempted: item.attempted,
                failed: item.failed,
                blocked: item.blocked,
                coalesced: item.coalesced,
                at: item.at.clone(),
            }
        })
        .collect();
    let result = {
        let db = state.db.lock().await;
        persist_usage_events(&db, &events)
    };
    if let Err(error) = result {
        if let Ok(mut runtime) = inner.runtime.lock() {
            let mut restored = pending;
            restored.append(&mut runtime.pending);
            runtime.pending = restored;
        }
        return Err(error);
    }
    Ok(())
}

pub(crate) async fn usage_summary(state: &AppState) -> Result<Value, String> {
    let db = state.db.lock().await;
    usage_summary_locked(&db)
}

pub(crate) fn usage_summary_locked(db: &rusqlite::Connection) -> Result<Value, String> {
    let row = db
        .query_row(
            "SELECT region,client_id,uid,enabled,config_revision,local_daily_budget,refresh_cooldown_seconds FROM tuya_cloud_config WHERE id='default'",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                    row.get::<_, i64>(6)?,
                ))
            },
        )
        .ok();
    let Some((region, client_id, uid, enabled, revision, local_budget, cooldown)) = row else {
        return Ok(json!({
            "configured": false,
            "manualOnly": true,
            "localEstimate": true,
            "note": "Core-local attempted vendor request counters only; not official Tuya quota usage",
            "today": null,
            "month": null,
            "budget": null,
        }));
    };
    let identity = config_identity(&region, &client_id, &uid);
    let now = OffsetDateTime::now_utc();
    let day = day_key(now);
    let month = month_key(now);
    let (today, monthly) = registry::cloud_usage_window(db, &identity, &day, &month)?;
    let policy = registry::load_cloud_policy_state(db, &identity).unwrap_or(None);
    let env_budget = std::env::var("CORE_TUYA_CLOUD_DAILY_BUDGET")
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok());
    let budget = local_budget
        .map(|value| value.max(0) as u64)
        .or(env_budget)
        .filter(|value| *value > 0);
    let used = today.get("attempts").and_then(Value::as_u64).unwrap_or(0);
    Ok(json!({
        "configured": enabled != 0,
        "configRevision": revision,
        "manualOnly": true,
        "localEstimate": true,
        "note": "Core-local attempted vendor request counters only; not official Tuya quota usage",
        "today": today,
        "month": monthly,
        "budget": budget.map(|limit| json!({
            "dailyLimit": limit,
            "used": used,
            "remaining": limit.saturating_sub(used),
            "exhausted": used >= limit,
        })),
        "refreshCooldownSeconds": cooldown.clamp(0, 3600),
        "retryAfterUntil": policy.as_ref().and_then(|value| value.retry_after_until.clone()),
        "exhaustedCode": policy.as_ref().and_then(|value| value.exhausted_code.clone()),
        "blockedReason": policy.as_ref().and_then(|value| value.blocked_reason.clone()),
        "lastRefreshAt": policy.as_ref().and_then(|value| value.last_refresh_at.clone()),
        "lastSuccessfulRefreshAt": policy.as_ref().and_then(|value| value.last_successful_refresh_at.clone()),
        "lastRefreshErrorCode": policy.as_ref().and_then(|value| value.last_refresh_error_code.clone()),
        "lastRefreshErrorAt": policy.as_ref().and_then(|value| value.last_refresh_error_at.clone()),
    }))
}
