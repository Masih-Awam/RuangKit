//! Bounded, Core-local Tuya Cloud request accounting and manual-policy state.
//! Counters describe actual attempts made by this Core only; they are never an
//! official vendor quota estimate.

use super::*;

#[derive(Clone, Debug)]
pub struct CloudUsageEvent {
    pub identity: String,
    pub day: String,
    pub month: String,
    pub category: String,
    pub attempted: bool,
    pub failed: bool,
    pub blocked: bool,
    pub coalesced: bool,
    pub at: String,
}

#[derive(Clone, Debug, Default)]
pub struct CloudPolicyStateRow {
    pub identity: String,
    pub retry_after_until: Option<String>,
    pub exhausted_code: Option<String>,
    pub blocked_reason: Option<String>,
    pub last_refresh_at: Option<String>,
    pub last_successful_refresh_at: Option<String>,
    pub last_refresh_error_code: Option<String>,
    pub last_refresh_error_at: Option<String>,
}

pub fn record_cloud_usage_events(
    db: &Connection,
    events: &[CloudUsageEvent],
) -> Result<(), String> {
    if events.is_empty() {
        return Ok(());
    }
    let prune_date = crate::time_util::now_utc().date() - time::Duration::days(400);
    let prune_before = format!(
        "{:04}-{:02}-{:02}",
        prune_date.year(),
        u8::from(prune_date.month()),
        prune_date.day()
    );
    db.execute_batch("SAVEPOINT cloud_usage_events")
        .map_err(|error| error.to_string())?;
    let result = (|| -> Result<(), String> {
        for event in events {
            db.execute(
                "INSERT INTO tuya_cloud_usage(config_identity,period_day,period_month,category,attempts,failures,blocked,coalesced,last_attempt_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,CASE WHEN ?5>0 THEN ?9 ELSE NULL END) ON CONFLICT(config_identity,period_day,period_month,category) DO UPDATE SET attempts=attempts+excluded.attempts,failures=failures+excluded.failures,blocked=blocked+excluded.blocked,coalesced=coalesced+excluded.coalesced,last_attempt_at=CASE WHEN excluded.attempts>0 THEN excluded.last_attempt_at ELSE tuya_cloud_usage.last_attempt_at END",
                params![
                    event.identity,
                    event.day,
                    event.month,
                    event.category,
                    event.attempted as i64,
                    event.failed as i64,
                    event.blocked as i64,
                    event.coalesced as i64,
                    event.at
                ],
            )
            .map_err(|error| error.to_string())?;
        }
        db.execute(
            "DELETE FROM tuya_cloud_usage WHERE period_day < ?1",
            [&prune_before],
        )
        .map_err(|error| error.to_string())?;
        Ok(())
    })();
    match result {
        Ok(()) => {
            db.execute_batch("RELEASE cloud_usage_events")
                .map_err(|error| error.to_string())?;
            Ok(())
        }
        Err(error) => {
            let _ = db.execute_batch("ROLLBACK TO cloud_usage_events; RELEASE cloud_usage_events");
            Err(error)
        }
    }
}

pub fn cloud_usage_attempts_for_day(
    db: &Connection,
    identity: &str,
    day: &str,
) -> Result<i64, String> {
    db.query_row(
        "SELECT COALESCE(SUM(attempts),0) FROM tuya_cloud_usage WHERE config_identity=?1 AND period_day=?2",
        params![identity, day],
        |row| row.get(0),
    )
    .map_err(|error| error.to_string())
}

fn usage_snapshot(
    db: &Connection,
    identity: &str,
    period_column: &str,
    period: &str,
) -> Result<Value, String> {
    let sql = format!(
        "SELECT COALESCE(SUM(attempts),0),COALESCE(SUM(failures),0),COALESCE(SUM(blocked),0),COALESCE(SUM(coalesced),0),MAX(last_attempt_at) FROM tuya_cloud_usage WHERE config_identity=?1 AND {period_column}=?2"
    );
    let (attempts, failures, blocked, coalesced, last_at): (i64, i64, i64, i64, Option<String>) =
        db.query_row(&sql, params![identity, period], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    let mut by_category = Map::new();
    let mut statement = db
        .prepare(&format!(
            "SELECT category,attempts,failures,blocked,coalesced,last_attempt_at FROM tuya_cloud_usage WHERE config_identity=?1 AND {period_column}=?2 ORDER BY category"
        ))
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![identity, period], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, Option<String>>(5)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    for row in rows {
        let (category, attempts, failures, blocked, coalesced, last_attempt_at) =
            row.map_err(|error| error.to_string())?;
        by_category.insert(
            category,
            json!({
                "attempts": attempts,
                "failures": failures,
                "blocked": blocked,
                "coalesced": coalesced,
                "lastAttemptAt": last_attempt_at,
            }),
        );
    }
    Ok(json!({
        "attempts": attempts,
        "failures": failures,
        "blocked": blocked,
        "coalesced": coalesced,
        "lastAttemptAt": last_at,
        "byCategory": by_category,
    }))
}

pub fn cloud_usage_window(
    db: &Connection,
    identity: &str,
    day: &str,
    month: &str,
) -> Result<(Value, Value), String> {
    Ok((
        usage_snapshot(db, identity, "period_day", day)?,
        usage_snapshot(db, identity, "period_month", month)?,
    ))
}

pub fn load_cloud_policy_state(
    db: &Connection,
    identity: &str,
) -> Result<Option<CloudPolicyStateRow>, String> {
    db.query_row(
        "SELECT retry_after_until,exhausted_code,blocked_reason,last_refresh_at,last_successful_refresh_at,last_refresh_error_code,last_refresh_error_at FROM tuya_cloud_policy_state WHERE config_identity=?1",
        [identity],
        |row| {
            Ok(CloudPolicyStateRow {
                identity: identity.to_owned(),
                retry_after_until: row.get(0)?,
                exhausted_code: row.get(1)?,
                blocked_reason: row.get(2)?,
                last_refresh_at: row.get(3)?,
                last_successful_refresh_at: row.get(4)?,
                last_refresh_error_code: row.get(5)?,
                last_refresh_error_at: row.get(6)?,
            })
        },
    )
    .optional()
    .map_err(|error| error.to_string())
}

pub fn save_cloud_policy_state(db: &Connection, state: &CloudPolicyStateRow) -> Result<(), String> {
    db.execute(
        "INSERT INTO tuya_cloud_policy_state(config_identity,retry_after_until,exhausted_code,blocked_reason,last_refresh_at,last_successful_refresh_at,last_refresh_error_code,last_refresh_error_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9) ON CONFLICT(config_identity) DO UPDATE SET retry_after_until=excluded.retry_after_until,exhausted_code=excluded.exhausted_code,blocked_reason=excluded.blocked_reason,last_refresh_at=excluded.last_refresh_at,last_successful_refresh_at=excluded.last_successful_refresh_at,last_refresh_error_code=excluded.last_refresh_error_code,last_refresh_error_at=excluded.last_refresh_error_at,updated_at=excluded.updated_at",
        params![
            state.identity,
            state.retry_after_until,
            state.exhausted_code,
            state.blocked_reason,
            state.last_refresh_at,
            state.last_successful_refresh_at,
            state.last_refresh_error_code,
            state.last_refresh_error_at,
            now_iso()
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn clear_cloud_policy_state(db: &Connection) -> Result<usize, String> {
    db.execute("DELETE FROM tuya_cloud_policy_state", [])
        .map_err(|error| error.to_string())
}
