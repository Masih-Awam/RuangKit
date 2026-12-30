//! Storage helpers for Cloud specification cache, cloud/local health state and
//! encrypted credential isolation lookups.

use super::*;

type CloudConfigRow = (
    String,
    String,
    i64,
    Option<String>,
    String,
    Option<String>,
    Option<String>,
);

#[derive(Clone, Debug)]
pub struct CloudConfigStatus {
    pub region: String,
    pub configured: bool,
    pub enabled: bool,
    pub last_sync_at: Option<String>,
    pub last_sync_status: String,
    pub last_error_code: Option<String>,
    pub last_error_message: Option<String>,
}

#[derive(Clone, Debug)]
pub struct LocalSessionRecord {
    pub device_id: String,
    pub encrypted_key: String,
    pub ip: String,
    pub version: String,
}

pub fn lookup_local_encrypted_key(
    db: &Connection,
    device_id: &str,
) -> Result<Option<String>, String> {
    db.query_row(
        "SELECT local_key FROM tuya_local_devices WHERE device_id=?1 AND local_key!=''",
        [device_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| error.to_string())
}

pub fn lookup_cloud_encrypted_key(
    db: &Connection,
    device_id: &str,
) -> Result<Option<String>, String> {
    db.query_row(
        "SELECT local_key FROM tuya_cloud_devices WHERE id=?1 AND local_key!=''",
        [device_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|error| error.to_string())
}

pub fn save_cloud_specification(
    db: &Connection,
    device_id: &str,
    specification: &Value,
    provenance: &str,
) -> Result<(), String> {
    if !specification.is_object() {
        return Err("Specification must be a JSON object".into());
    }
    db.execute(
        "INSERT INTO tuya_cloud_specifications(device_id,specification_json,provenance,fetched_at,stale) VALUES(?1,?2,?3,?4,0) ON CONFLICT(device_id) DO UPDATE SET specification_json=excluded.specification_json,provenance=excluded.provenance,fetched_at=excluded.fetched_at,stale=0",
        params![device_id, specification.to_string(), provenance, now_iso()],
    )
    .map_err(|error| format!("Could not persist Cloud specification: {error}"))?;
    Ok(())
}

pub fn get_cloud_specification(
    db: &Connection,
    device_id: &str,
) -> Result<Option<(Value, String, bool, String)>, String> {
    let row: Option<(String, String, i64, String)> = db
        .query_row(
            "SELECT specification_json,provenance,stale,fetched_at FROM tuya_cloud_specifications WHERE device_id=?1",
            [device_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((json, provenance, stale, fetched_at)) = row else {
        return Ok(None);
    };
    let value: Value = serde_json::from_str(&json).map_err(|error| error.to_string())?;
    Ok(Some((value, provenance, stale != 0, fetched_at)))
}

pub fn mark_cloud_specification_stale(db: &Connection, device_id: &str) -> Result<(), String> {
    db.execute(
        "UPDATE tuya_cloud_specifications SET stale=1 WHERE device_id=?1",
        [device_id],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn update_cloud_sync_result(
    db: &Connection,
    success: bool,
    error_code: Option<&str>,
    error_message: Option<&str>,
) -> Result<(), String> {
    let now = now_iso();
    if success {
        db.execute(
            "UPDATE tuya_cloud_config SET last_sync_at=?1,last_sync_status='ready',last_error_code=NULL,last_error_message=NULL,updated_at=?1 WHERE id='default'",
            [&now],
        )
        .map_err(|error| error.to_string())?;
    } else {
        db.execute(
            "UPDATE tuya_cloud_config SET last_sync_status='error',last_error_code=?1,last_error_message=?2,updated_at=?3 WHERE id='default'",
            params![error_code, error_message.map(|m| m.chars().take(256).collect::<String>()), now],
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub fn cloud_config_status(db: &Connection) -> Result<Option<CloudConfigStatus>, String> {
    let row: Option<CloudConfigRow> = db
        .query_row(
            "SELECT region,client_id,enabled,last_sync_at,last_sync_status,last_error_code,last_error_message FROM tuya_cloud_config WHERE id='default'",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;
    Ok(row.map(
        |(
            region,
            client_id,
            enabled,
            last_sync_at,
            last_sync_status,
            last_error_code,
            last_error_message,
        )| CloudConfigStatus {
            region,
            configured: !client_id.is_empty(),
            enabled: enabled != 0,
            last_sync_at,
            last_sync_status,
            last_error_code,
            last_error_message,
        },
    ))
}

pub fn list_enabled_local_sessions(db: &Connection) -> Result<Vec<LocalSessionRecord>, String> {
    let mut statement = db
        .prepare("SELECT device_id,local_key,ip,version FROM tuya_local_devices WHERE enabled!=0 ORDER BY device_id")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok(LocalSessionRecord {
                device_id: row.get(0)?,
                encrypted_key: row.get(1)?,
                ip: row.get(2)?,
                version: row.get(3)?,
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())
}

pub fn update_local_connection_state(
    db: &Connection,
    device_id: &str,
    state: &str,
    online: Option<bool>,
    success: bool,
    error_code: Option<&str>,
) -> Result<(), String> {
    let now = now_iso();
    let safe_code = error_code.map(|value| value.chars().take(64).collect::<String>());
    db.execute(
        "UPDATE tuya_local_devices SET connection_state=?2, online=COALESCE(?3,online), last_success_at=CASE WHEN ?4=1 THEN ?5 ELSE last_success_at END, last_failure_at=CASE WHEN ?4=0 THEN ?5 ELSE last_failure_at END, last_error_code=CASE WHEN ?4=1 THEN NULL ELSE ?6 END, updated_at=?5 WHERE device_id=?1",
        params![device_id, state, online.map(|value| value as i64), success as i64, now, safe_code],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}
