//! Transactional storage for Local IR remotes, learned codes and learn
//! operations, plus projection of stateless IR actions into the canonical
//! capability table. Raw IR payloads are never returned by list/get views.

use super::*;
use crate::domain::{valid_capability_id, valid_device_id};
use serde::{Deserialize, Serialize};

pub const MAX_IR_REMOTES_PER_DEVICE: i64 = 64;
pub const MAX_IR_CODES_PER_REMOTE: i64 = 256;
pub const MAX_IR_NAME_LEN: usize = 64;
pub const MAX_IR_RAW_LEN: usize = 64 * 1024;
pub const IR_ENCODING_WIFI_SYSTEM_BASE64: &str = "wifi_system_dp_base64_v1";
pub const IR_PROFILE_WIFI_SYSTEM: &str = "wifi_system_dp201_202_v1";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IrRemoteView {
    pub id: String,
    pub device_id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IrCodeView {
    pub id: String,
    pub remote_id: String,
    pub command_name: String,
    pub encoding_format: String,
    pub profile: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug)]
pub struct IrCodeRecord {
    pub view: IrCodeView,
    pub raw_code: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IrOperationView {
    pub id: String,
    pub device_id: String,
    pub remote_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command_name: Option<String>,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    pub cleanup_required: bool,
    pub created_at: String,
    pub updated_at: String,
    pub deadline_at: String,
}

fn opaque_id(prefix: &str) -> String {
    format!("{prefix}{}", uuid::Uuid::new_v4().simple())
}

pub fn valid_ir_name(value: &str) -> bool {
    let trimmed = value.trim();
    trimmed == value
        && !value.is_empty()
        && value.len() <= MAX_IR_NAME_LEN
        && !value.chars().any(char::is_control)
}

pub fn ir_capability_id(code_id: &str) -> String {
    let compact = code_id.replace('-', "_").to_ascii_lowercase();
    let mut value = format!("ir_{compact}");
    value.truncate(64);
    if !valid_capability_id(&value) {
        value = "ir_invalid".into();
    }
    value
}

fn ensure_active_device(db: &Connection, device_id: &str) -> Result<(), String> {
    if !valid_device_id(device_id) {
        return Err("Invalid device ID".into());
    }
    if !device_exists(db, device_id)? {
        return Err("Device not found or removed".into());
    }
    Ok(())
}

fn remote_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<IrRemoteView> {
    Ok(IrRemoteView {
        id: row.get(0)?,
        device_id: row.get(1)?,
        name: row.get(2)?,
        created_at: row.get(3)?,
        updated_at: row.get(4)?,
    })
}

fn code_view_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<IrCodeView> {
    Ok(IrCodeView {
        id: row.get(0)?,
        remote_id: row.get(1)?,
        command_name: row.get(2)?,
        encoding_format: row.get(3)?,
        profile: row.get(4)?,
        head: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn operation_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<IrOperationView> {
    Ok(IrOperationView {
        id: row.get(0)?,
        device_id: row.get(1)?,
        remote_name: row.get(2)?,
        command_name: row.get(3)?,
        state: row.get(4)?,
        error_code: row.get(5)?,
        cleanup_required: row.get::<_, i64>(6)? != 0,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        deadline_at: row.get(9)?,
    })
}

const REMOTE_COLUMNS: &str = "id,device_id,name,created_at,updated_at";
const CODE_COLUMNS: &str =
    "id,remote_id,command_name,encoding_format,profile,head,created_at,updated_at";
const OPERATION_COLUMNS: &str =
    "id,device_id,remote_name,command_name,state,error_code,cleanup_required,created_at,updated_at,deadline_at";

pub fn create_ir_remote(
    db: &Connection,
    device_id: &str,
    name: &str,
) -> Result<IrRemoteView, String> {
    ensure_active_device(db, device_id)?;
    if !valid_ir_name(name) {
        return Err("Invalid IR remote name".into());
    }
    let count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM tuya_ir_remotes WHERE device_id=?1",
            [device_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if count >= MAX_IR_REMOTES_PER_DEVICE {
        return Err("IR remote limit reached for device".into());
    }
    let id = opaque_id("irr_");
    let now = now_iso();
    db.execute(
        "INSERT INTO tuya_ir_remotes(id,device_id,name,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)",
        params![id, device_id, name, now],
    )
    .map_err(|error| {
        if error.to_string().contains("UNIQUE") {
            "IR remote name already exists on this device".to_owned()
        } else {
            format!("Could not create IR remote: {error}")
        }
    })?;
    get_ir_remote(db, &id)?.ok_or_else(|| "IR remote write failed".into())
}

pub fn get_ir_remote(db: &Connection, id: &str) -> Result<Option<IrRemoteView>, String> {
    let sql = format!("SELECT {REMOTE_COLUMNS} FROM tuya_ir_remotes WHERE id=?1");
    db.query_row(&sql, [id], remote_from_row)
        .optional()
        .map_err(|error| error.to_string())
}

pub fn list_ir_remotes(db: &Connection, device_id: &str) -> Result<Vec<IrRemoteView>, String> {
    ensure_active_device(db, device_id)?;
    let sql = format!(
        "SELECT {REMOTE_COLUMNS} FROM tuya_ir_remotes WHERE device_id=?1 ORDER BY name,id LIMIT 256"
    );
    let mut statement = db.prepare(&sql).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([device_id], remote_from_row)
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())
}

pub fn rename_ir_remote(db: &Connection, id: &str, name: &str) -> Result<IrRemoteView, String> {
    if !valid_ir_name(name) {
        return Err("Invalid IR remote name".into());
    }
    let changed = db
        .execute(
            "UPDATE tuya_ir_remotes SET name=?2,updated_at=?3 WHERE id=?1",
            params![id, name, now_iso()],
        )
        .map_err(|error| {
            if error.to_string().contains("UNIQUE") {
                "IR remote name already exists on this device".to_owned()
            } else {
                format!("Could not rename IR remote: {error}")
            }
        })?;
    if changed == 0 {
        return Err("IR remote not found".into());
    }
    get_ir_remote(db, id)?.ok_or_else(|| "IR remote not found".into())
}

fn delete_action_capability(db: &Connection, device_id: &str, code_id: &str) -> Result<(), String> {
    let capability_id = ir_capability_id(code_id);
    db.execute(
        "DELETE FROM capability_mappings WHERE device_id=?1 AND capability_id=?2",
        params![device_id, capability_id],
    )
    .map_err(|error| error.to_string())?;
    db.execute(
        "DELETE FROM device_capabilities WHERE device_id=?1 AND capability_id=?2",
        params![device_id, capability_id],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn delete_ir_remote(db: &Connection, id: &str) -> Result<IrRemoteView, String> {
    let Some(remote) = get_ir_remote(db, id)? else {
        return Err("IR remote not found".into());
    };
    db.execute_batch("SAVEPOINT delete_ir_remote")
        .map_err(|e| e.to_string())?;
    let result = (|| -> Result<(), String> {
        let mut statement = db
            .prepare("SELECT id FROM tuya_ir_codes WHERE remote_id=?1")
            .map_err(|error| error.to_string())?;
        let code_ids = statement
            .query_map([id], |row| row.get::<_, String>(0))
            .map_err(|error| error.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?;
        for code_id in &code_ids {
            delete_action_capability(db, &remote.device_id, code_id)?;
        }
        db.execute("DELETE FROM tuya_ir_codes WHERE remote_id=?1", [id])
            .map_err(|error| error.to_string())?;
        db.execute("DELETE FROM tuya_ir_remotes WHERE id=?1", [id])
            .map_err(|error| error.to_string())?;
        Ok(())
    })();
    match result {
        Ok(()) => {
            db.execute_batch("RELEASE delete_ir_remote")
                .map_err(|e| e.to_string())?;
            Ok(remote)
        }
        Err(error) => {
            let _ = db.execute_batch("ROLLBACK TO delete_ir_remote; RELEASE delete_ir_remote");
            Err(error)
        }
    }
}

fn validate_code_fields(
    command_name: &str,
    encoding_format: &str,
    raw_code: &str,
    profile: &str,
) -> Result<(), String> {
    if !valid_ir_name(command_name) {
        return Err("Invalid IR command name".into());
    }
    if encoding_format != IR_ENCODING_WIFI_SYSTEM_BASE64 {
        return Err("Unsupported IR encoding format".into());
    }
    if profile != IR_PROFILE_WIFI_SYSTEM {
        return Err("Unsupported IR profile".into());
    }
    if raw_code.is_empty()
        || raw_code.len() > MAX_IR_RAW_LEN
        || raw_code
            .chars()
            .any(|ch| ch.is_control() && ch != '\n' && ch != '\r')
    {
        return Err("Invalid IR code payload".into());
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn upsert_ir_code(
    db: &Connection,
    remote_id: &str,
    command_name: &str,
    encoding_format: &str,
    raw_code: &str,
    head: Option<&str>,
    profile: &str,
    overwrite: bool,
) -> Result<IrCodeView, String> {
    validate_code_fields(command_name, encoding_format, raw_code, profile)?;
    if head.is_some_and(|value| value.len() > 1024 || value.chars().any(char::is_control)) {
        return Err("Invalid IR head value".into());
    }
    let Some(remote) = get_ir_remote(db, remote_id)? else {
        return Err("IR remote not found".into());
    };
    ensure_active_device(db, &remote.device_id)?;
    let existing: Option<String> = db
        .query_row(
            "SELECT id FROM tuya_ir_codes WHERE remote_id=?1 AND command_name=?2",
            params![remote_id, command_name],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    if existing.is_some() && !overwrite {
        return Err("TUYA_IR_COMMAND_EXISTS: command name already exists in this remote; use explicit overwrite".into());
    }
    if existing.is_none() {
        let count: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM tuya_ir_codes WHERE remote_id=?1",
                [remote_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        if count >= MAX_IR_CODES_PER_REMOTE {
            return Err("IR command limit reached for remote".into());
        }
    }
    let now = now_iso();
    let id = existing.unwrap_or_else(|| opaque_id("irc_"));
    db.execute(
        "INSERT INTO tuya_ir_codes(id,remote_id,command_name,encoding_format,raw_code,head,profile,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8) ON CONFLICT(id) DO UPDATE SET command_name=excluded.command_name,encoding_format=excluded.encoding_format,raw_code=excluded.raw_code,head=excluded.head,profile=excluded.profile,updated_at=excluded.updated_at",
        params![id, remote_id, command_name, encoding_format, raw_code, head, profile, now],
    )
    .map_err(|error| format!("Could not store IR code: {error}"))?;
    project_ir_code_action(db, &remote.device_id, &id, command_name)?;
    get_ir_code(db, &id)?
        .map(|record| record.view)
        .ok_or_else(|| "IR code write failed".into())
}

pub fn get_ir_code(db: &Connection, id: &str) -> Result<Option<IrCodeRecord>, String> {
    let sql = format!("SELECT {CODE_COLUMNS},raw_code FROM tuya_ir_codes WHERE id=?1");
    db.query_row(&sql, [id], |row| {
        Ok(IrCodeRecord {
            view: code_view_from_row(row)?,
            raw_code: row.get::<_, String>(8)?,
        })
    })
    .optional()
    .map_err(|error| error.to_string())
}

pub fn list_ir_codes(db: &Connection, remote_id: &str) -> Result<Vec<IrCodeView>, String> {
    if get_ir_remote(db, remote_id)?.is_none() {
        return Err("IR remote not found".into());
    }
    let sql = format!(
        "SELECT {CODE_COLUMNS} FROM tuya_ir_codes WHERE remote_id=?1 ORDER BY command_name,id LIMIT 512"
    );
    let mut statement = db.prepare(&sql).map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([remote_id], code_view_from_row)
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())
}

pub fn rename_ir_code(db: &Connection, id: &str, command_name: &str) -> Result<IrCodeView, String> {
    if !valid_ir_name(command_name) {
        return Err("Invalid IR command name".into());
    }
    let Some(record) = get_ir_code(db, id)? else {
        return Err("IR code not found".into());
    };
    let remote = get_ir_remote(db, &record.view.remote_id)?
        .ok_or_else(|| "IR remote not found".to_owned())?;
    let changed = db
        .execute(
            "UPDATE tuya_ir_codes SET command_name=?2,updated_at=?3 WHERE id=?1",
            params![id, command_name, now_iso()],
        )
        .map_err(|error| {
            if error.to_string().contains("UNIQUE") {
                "IR command name already exists in this remote".to_owned()
            } else {
                format!("Could not rename IR code: {error}")
            }
        })?;
    if changed == 0 {
        return Err("IR code not found".into());
    }
    project_ir_code_action(db, &remote.device_id, id, command_name)?;
    get_ir_code(db, id)?
        .map(|record| record.view)
        .ok_or_else(|| "IR code not found".into())
}

pub fn delete_ir_code(db: &Connection, id: &str) -> Result<IrCodeView, String> {
    let Some(record) = get_ir_code(db, id)? else {
        return Err("IR code not found".into());
    };
    let remote = get_ir_remote(db, &record.view.remote_id)?
        .ok_or_else(|| "IR remote not found".to_owned())?;
    db.execute_batch("SAVEPOINT delete_ir_code")
        .map_err(|e| e.to_string())?;
    let result = (|| -> Result<(), String> {
        delete_action_capability(db, &remote.device_id, id)?;
        db.execute("DELETE FROM tuya_ir_codes WHERE id=?1", [id])
            .map_err(|error| error.to_string())?;
        Ok(())
    })();
    match result {
        Ok(()) => {
            db.execute_batch("RELEASE delete_ir_code")
                .map_err(|e| e.to_string())?;
            Ok(record.view)
        }
        Err(error) => {
            let _ = db.execute_batch("ROLLBACK TO delete_ir_code; RELEASE delete_ir_code");
            Err(error)
        }
    }
}

/// Project a learned code as a stateless canonical Action capability. Numeric
/// DP/key/encoding details stay in the mapping and are never exposed through
/// canonical state.
pub fn project_ir_code_action(
    db: &Connection,
    device_id: &str,
    code_id: &str,
    command_name: &str,
) -> Result<(), String> {
    let capability_id = ir_capability_id(code_id);
    let mapping = json!({"irCodeId": code_id, "commandName": command_name});
    let mut capability = Capability::simple(
        &capability_id,
        CapabilityKind::Action,
        CapabilityAccess::WriteOnly,
        ValueType::String,
    );
    capability.device_class = Some(command_name.chars().take(64).collect());
    store_capability(
        db,
        device_id,
        "",
        &capability,
        &[(format!("{ADAPTER_TUYA_LOCAL}\u{1f}"), mapping)],
    )
}

pub fn project_all_ir_actions(db: &Connection, device_id: &str) -> Result<usize, String> {
    let mut statement = db
        .prepare(
            "SELECT c.id,c.command_name FROM tuya_ir_codes c JOIN tuya_ir_remotes r ON r.id=c.remote_id WHERE r.device_id=?1",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([device_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    for (code_id, name) in &rows {
        project_ir_code_action(db, device_id, code_id, name)?;
    }
    Ok(rows.len())
}

pub fn create_ir_operation(
    db: &Connection,
    device_id: &str,
    remote_name: &str,
    command_name: &str,
    timeout_secs: u64,
    overwrite: bool,
) -> Result<IrOperationView, String> {
    ensure_active_device(db, device_id)?;
    if !valid_ir_name(remote_name) || !valid_ir_name(command_name) {
        return Err("Invalid IR remote or command name".into());
    }
    let timeout_secs = timeout_secs.clamp(5, 120);
    let active: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM tuya_ir_operations WHERE device_id=?1 AND state IN ('queued','arming','waiting','captured','cleaning')",
            [device_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if active > 0 {
        return Err(
            "TUYA_IR_SESSION_BUSY: another IR learn operation is active for this device".into(),
        );
    }
    let id = opaque_id("iro_");
    let created = chrono::Utc::now();
    let deadline = created + chrono::Duration::seconds(timeout_secs as i64);
    let now = created.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let deadline_at = deadline.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    db.execute(
        "INSERT INTO tuya_ir_operations(id,device_id,remote_name,command_name,state,error_code,cleanup_required,overwrite,created_at,updated_at,deadline_at) VALUES(?1,?2,?3,?4,'queued',NULL,0,?5,?6,?6,?7)",
        params![id, device_id, remote_name, command_name, overwrite as i64, now, deadline_at],
    )
    .map_err(|error| format!("Could not create IR operation: {error}"))?;
    get_ir_operation(db, &id)?.ok_or_else(|| "IR operation write failed".into())
}

pub fn get_ir_operation(db: &Connection, id: &str) -> Result<Option<IrOperationView>, String> {
    let sql = format!("SELECT {OPERATION_COLUMNS} FROM tuya_ir_operations WHERE id=?1");
    db.query_row(&sql, [id], operation_from_row)
        .optional()
        .map_err(|error| error.to_string())
}

pub fn list_ir_operations(
    db: &Connection,
    device_id: Option<&str>,
    limit: usize,
) -> Result<Vec<IrOperationView>, String> {
    let limit = limit.clamp(1, 100);
    let mut output = Vec::new();
    if let Some(device_id) = device_id {
        let sql = format!(
            "SELECT {OPERATION_COLUMNS} FROM tuya_ir_operations WHERE device_id=?1 ORDER BY created_at DESC,id DESC LIMIT ?2"
        );
        let mut statement = db.prepare(&sql).map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(params![device_id, limit as i64], operation_from_row)
            .map_err(|error| error.to_string())?;
        for row in rows {
            output.push(row.map_err(|error| error.to_string())?);
        }
    } else {
        let sql = format!(
            "SELECT {OPERATION_COLUMNS} FROM tuya_ir_operations ORDER BY created_at DESC,id DESC LIMIT ?1"
        );
        let mut statement = db.prepare(&sql).map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([limit as i64], operation_from_row)
            .map_err(|error| error.to_string())?;
        for row in rows {
            output.push(row.map_err(|error| error.to_string())?);
        }
    }
    Ok(output)
}

pub fn update_ir_operation(
    db: &Connection,
    id: &str,
    state: &str,
    command_name: Option<&str>,
    error_code: Option<&str>,
    cleanup_required: Option<bool>,
) -> Result<IrOperationView, String> {
    let allowed = [
        "queued",
        "arming",
        "waiting",
        "captured",
        "cleaning",
        "completed",
        "failed",
        "timed_out",
        "cancelled",
        "unknown",
    ];
    if !allowed.contains(&state) {
        return Err("Invalid IR operation state".into());
    }
    let changed = db
        .execute(
            "UPDATE tuya_ir_operations SET state=?2,command_name=COALESCE(?3,command_name),error_code=?4,cleanup_required=COALESCE(?5,cleanup_required),updated_at=?6 WHERE id=?1",
            params![
                id,
                state,
                command_name,
                error_code,
                cleanup_required.map(|value| value as i64),
                now_iso()
            ],
        )
        .map_err(|error| error.to_string())?;
    if changed == 0 {
        return Err("IR operation not found".into());
    }
    get_ir_operation(db, id)?.ok_or_else(|| "IR operation not found".into())
}

pub fn recover_ir_operations(db: &Connection) -> Result<usize, String> {
    let now = now_iso();
    let changed = db
        .execute(
            "UPDATE tuya_ir_operations SET state='failed', error_code='TUYA_IR_OPERATION_INTERRUPTED', cleanup_required=1, updated_at=?1 WHERE state IN ('queued','arming','waiting','captured','cleaning')",
            [&now],
        )
        .map_err(|error| error.to_string())?;
    Ok(changed)
}

/// Persist a validated learned code and operation completion atomically.
#[allow(clippy::too_many_arguments)]
pub fn complete_ir_learn(
    db: &Connection,
    operation_id: &str,
    encoding_format: &str,
    raw_code: &str,
    head: Option<&str>,
    profile: &str,
    cleanup_required: bool,
    error_code: Option<&str>,
) -> Result<(IrOperationView, IrCodeView), String> {
    let operation =
        get_ir_operation(db, operation_id)?.ok_or_else(|| "IR operation not found".to_owned())?;
    let command_name = operation
        .command_name
        .clone()
        .ok_or_else(|| "IR operation has no command name".to_owned())?;
    let overwrite: i64 = db
        .query_row(
            "SELECT overwrite FROM tuya_ir_operations WHERE id=?1",
            [operation_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    db.execute_batch("SAVEPOINT complete_ir_learn")
        .map_err(|e| e.to_string())?;
    let result = (|| -> Result<IrCodeView, String> {
        let remote = match db
            .query_row(
                "SELECT id FROM tuya_ir_remotes WHERE device_id=?1 AND name=?2",
                params![operation.device_id, operation.remote_name],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|error| error.to_string())?
        {
            Some(id) => get_ir_remote(db, &id)?.ok_or_else(|| "IR remote not found".to_owned())?,
            None => create_ir_remote(db, &operation.device_id, &operation.remote_name)?,
        };
        upsert_ir_code(
            db,
            &remote.id,
            &command_name,
            encoding_format,
            raw_code,
            head,
            profile,
            overwrite != 0,
        )
    })();
    match result {
        Ok(code) => {
            db.execute_batch("RELEASE complete_ir_learn")
                .map_err(|e| e.to_string())?;
            update_ir_operation(
                db,
                operation_id,
                "completed",
                Some(&command_name),
                error_code,
                Some(cleanup_required),
            )?;
            let updated = get_ir_operation(db, operation_id)?
                .ok_or_else(|| "IR operation not found".to_owned())?;
            Ok((updated, code))
        }
        Err(error) => {
            let _ = db.execute_batch("ROLLBACK TO complete_ir_learn; RELEASE complete_ir_learn");
            let code = if error.contains("TUYA_IR_COMMAND_EXISTS") {
                "TUYA_IR_COMMAND_EXISTS"
            } else {
                "TUYA_IR_PERSIST_FAILED"
            };
            let _ = update_ir_operation(
                db,
                operation_id,
                "failed",
                Some(&command_name),
                Some(code),
                Some(cleanup_required),
            );
            Err(error)
        }
    }
}

/// Resolve the IR code referenced by a canonical action mapping.
pub fn resolve_ir_action(
    db: &Connection,
    device_id: &str,
    mapping: &Value,
) -> Result<IrCodeRecord, String> {
    let code_id = mapping
        .get("irCodeId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "IR action mapping is missing its code reference".to_owned())?;
    let record = get_ir_code(db, code_id)?.ok_or_else(|| "IR code not found".to_owned())?;
    let remote = get_ir_remote(db, &record.view.remote_id)?
        .ok_or_else(|| "IR remote not found".to_owned())?;
    ensure_device_isolation(db, device_id)?;
    if remote.device_id != device_id {
        return Err("IR code does not belong to this canonical device".into());
    }
    Ok(record)
}

#[cfg(test)]
#[path = "../../test/ir.rs"]
mod tests;
