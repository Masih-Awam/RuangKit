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
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        expires_at: row.get(10)?,
        idempotent_replay: None,
        principal: row.get(11)?,
    })
}

const COMMAND_COLUMNS: &str =
    "id,device_id,request_id,capability,value_json,endpoint,status,error,created_at,updated_at,expires_at,principal";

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
) -> Result<CommandView, String> {
    let id = format!("cmd_{}", uuid::Uuid::new_v4().simple());
    let created_at = now_iso();
    let expires_at = (chrono::Utc::now()
        + chrono::Duration::seconds(ttl_seconds.clamp(60, 86_400)))
    .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    db.execute(
        "INSERT INTO command_journal(id,device_id,principal,request_id,capability,endpoint,value_json,status,created_at,updated_at,expires_at) VALUES(?1,?2,?3,?4,?5,?6,?7,'accepted',?8,?8,?9)",
        params![
            id,
            device_id,
            principal,
            request_id,
            capability,
            endpoint,
            value.to_string(),
            created_at,
            expires_at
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
    db.execute(
        "UPDATE command_journal SET status=?2, error=?3, updated_at=?4 WHERE id=?1",
        params![id, status.as_str(), error, now_iso()],
    )
    .map_err(|error| error.to_string())?;
    get_command(db, id)
}

pub fn cleanup_expired_commands(db: &Connection) -> Result<usize, String> {
    let now = now_iso();
    let removed = db
        .execute("DELETE FROM command_journal WHERE expires_at < ?1", [now])
        .map_err(|error| error.to_string())?;
    db.execute(
        "DELETE FROM command_journal WHERE rowid NOT IN (SELECT rowid FROM command_journal ORDER BY created_at DESC LIMIT 5000)",
        [],
    )
    .map_err(|error| error.to_string())?;
    Ok(removed)
}

pub fn validate_command_identity(
    request_id: &str,
    capability: &str,
    endpoint: &str,
) -> Result<(), String> {
    if !valid_request_id(request_id) {
        return Err("requestId must be 1-128 printable, non-control characters".into());
    }
    if !valid_capability_id(capability) {
        return Err("Invalid capability identifier".into());
    }
    if !valid_endpoint(endpoint) {
        return Err("Invalid endpoint identifier".into());
    }
    Ok(())
}

pub fn parse_expiry(expires_at: &str) -> Result<Option<String>, String> {
    let parsed = chrono::DateTime::parse_from_rfc3339(expires_at)
        .map_err(|_| "expiresAt must be RFC 3339 UTC".to_owned())?;
    let now = chrono::Utc::now();
    if parsed.with_timezone(&chrono::Utc) < now {
        return Err("Command request is expired".into());
    }
    if (parsed.with_timezone(&chrono::Utc) - now).num_seconds() > 3600 {
        return Err("expiresAt must be within one hour".into());
    }
    Ok(Some(
        parsed.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    ))
}
