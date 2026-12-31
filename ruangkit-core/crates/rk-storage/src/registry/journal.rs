use super::*;

fn command_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<CommandView> {
    let status_text: String = row.get(6)?;
    let endpoint: String = row.get(5)?;
    Ok(CommandView {
        id: row.get(0)?,
        device_id: row.get(1)?,
        request_id: row.get(2)?,
        capability: row.get(3)?,
        value: serde_json::from_str(&row.get::<_, String>(4)?).unwrap_or(Value::Null),
        endpoint: (!endpoint.is_empty()).then_some(endpoint),
        status: CommandStatus::parse(&status_text).unwrap_or(CommandStatus::Unknown),
        error: row.get(7)?,
        error_code: row.get(12)?,
        error_stage: row.get(13)?,
        error_kind: row.get(14)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        expires_at: row.get(10)?,
        execution_expires_at: row.get(15)?,
        idempotent_replay: None,
        principal: row.get(11)?,
    })
}

const COMMAND_COLUMNS: &str =
    "id,device_id,request_id,capability,value_json,endpoint,status,error,created_at,updated_at,expires_at,principal,error_code,error_stage,error_kind,execution_expires_at";

pub fn find_command_by_request(
    db: &Connection,
    principal: &str,
    request_id: &str,
) -> Result<Option<CommandView>, String> {
    let sql = format!(
        "SELECT {COMMAND_COLUMNS} FROM command_journal WHERE principal=?1 AND request_id=?2"
    );
    db.query_row(&sql, params![principal, request_id], command_from_row)
        .optional()
        .map_err(|error| error.to_string())
}

pub fn get_command(db: &Connection, id: &str) -> Result<Option<CommandView>, String> {
    let sql = format!("SELECT {COMMAND_COLUMNS} FROM command_journal WHERE id=?1");
    db.query_row(&sql, [id], command_from_row)
        .optional()
        .map_err(|error| error.to_string())
}

#[allow(clippy::too_many_arguments)]
pub fn insert_command(
    db: &Connection,
    device_id: &str,
    principal: &str,
    request_id: &str,
    capability: &str,
    endpoint: &str,
    value: &Value,
    ttl_seconds: i64,
    execution_expires_at: Option<&str>,
) -> Result<CommandView, String> {
    let id = format!("cmd_{}", uuid::Uuid::new_v4().simple());
    let created_at = now_iso();
    let expires_at = (chrono::Utc::now()
        + chrono::Duration::seconds(ttl_seconds.clamp(60, 86_400)))
    .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    db.execute(
        "INSERT INTO command_journal(id,device_id,principal,request_id,capability,endpoint,value_json,status,created_at,updated_at,expires_at,execution_expires_at) VALUES(?1,?2,?3,?4,?5,?6,?7,'accepted',?8,?8,?9,?10)",
        params![
            id,
            device_id,
            principal,
            request_id,
            capability,
            endpoint,
            value.to_string(),
            created_at,
            expires_at,
            execution_expires_at
        ],
    )
    .map_err(|error| format!("could not persist command: {error}"))?;
    get_command(db, &id)?.ok_or_else(|| "Command journal write failed".to_owned())
}

pub fn update_command_status(
    db: &Connection,
    id: &str,
    status: CommandStatus,
    error: Option<&str>,
) -> Result<Option<CommandView>, String> {
    update_command_outcome(
        db, id, status, error, None, None, None, None, None, None, None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn update_command_outcome(
    db: &Connection,
    id: &str,
    status: CommandStatus,
    error: Option<&str>,
    error_code: Option<&str>,
    error_stage: Option<&str>,
    error_kind: Option<&str>,
    dispatch_generation: Option<u64>,
    sent_at: Option<&str>,
    dispatch_config_revision: Option<i64>,
    dispatch_boundary_sequence: Option<u64>,
) -> Result<Option<CommandView>, String> {
    let now = now_iso();
    let next = status.as_str();
    db.execute(
        "UPDATE command_journal SET status=?2, error=?3, error_code=?5, error_stage=?6, error_kind=?7, updated_at=?4, dispatched_at=CASE WHEN ?2='dispatched' THEN COALESCE(dispatched_at,?9,?4) ELSE dispatched_at END, dispatch_generation=CASE WHEN ?2='dispatched' THEN COALESCE(?8,dispatch_generation) ELSE dispatch_generation END, dispatch_config_revision=CASE WHEN ?2='dispatched' THEN COALESCE(?10,dispatch_config_revision) ELSE dispatch_config_revision END, dispatch_boundary_sequence=CASE WHEN ?2='dispatched' THEN COALESCE(?11,dispatch_boundary_sequence) ELSE dispatch_boundary_sequence END WHERE id=?1 AND ((status='accepted' AND ?2 IN ('dispatched','confirmed','failed','timeout','unknown')) OR (status='dispatched' AND ?2 IN ('confirmed','failed','timeout','unknown')))",
        params![
            id,
            next,
            error,
            now,
            error_code,
            error_stage,
            error_kind,
            dispatch_generation.map(|value| value as i64),
            sent_at,
            dispatch_config_revision,
            dispatch_boundary_sequence.map(|value| value as i64)
        ],
    )
    .map_err(|error| error.to_string())?;
    get_command(db, id)
}

/// Recover journal entries interrupted by process restart conservatively as
/// unknown; no automatic replay is attempted.
pub fn recover_interrupted_commands(db: &Connection) -> Result<usize, String> {
    let now = now_iso();
    db.execute(
        "UPDATE command_journal SET status='unknown', error='Command interrupted by Core restart before completion', error_code='TUYA_DISPATCH_INTERRUPTED', error_stage='restart', error_kind='unknown_outcome', updated_at=?1 WHERE status IN ('accepted','dispatched')",
        [&now],
    )
    .map_err(|error| error.to_string())
}

/// Observation generations are boot-scoped; clear persisted Local generation
/// ownership so the first frame after restart is not rejected by a stale
/// high-water mark, while old-boot commands were already recovered above.
pub fn reset_local_observation_epoch(db: &Connection) -> Result<usize, String> {
    db.execute(
        "UPDATE devices SET observation_generation=NULL, observation_event_sequence=NULL WHERE observation_adapter LIKE 'tuya_local:%'",
        [],
    )
    .map_err(|error| error.to_string())
}

pub fn cleanup_expired_commands(db: &Connection) -> Result<usize, String> {
    let now = now_iso();
    let removed = db
        .execute(
            "DELETE FROM command_journal WHERE expires_at < ?1 AND status IN ('confirmed','failed','timeout','unknown')",
            [now],
        )
        .map_err(|error| error.to_string())?;
    db.execute(
        "DELETE FROM command_journal WHERE status IN ('confirmed','failed','timeout','unknown') AND rowid NOT IN (SELECT rowid FROM command_journal ORDER BY created_at DESC LIMIT 5000)",
        [],
    )
    .map_err(|error| error.to_string())?;
    Ok(removed)
}

pub use crate::domain::{parse_expiry, validate_command_identity};

#[cfg(test)]
#[path = "../../test/journal.rs"]
mod tests;
