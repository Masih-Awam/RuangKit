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

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClimateIrState {
    pub power: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temp_c: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fan: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub swing: Option<String>,
}

pub fn valid_remote_type(value: &str) -> bool {
    matches!(value, "generic" | "ac")
}

pub fn canonicalize_climate_state(
    state: &ClimateIrState,
) -> Result<(ClimateIrState, String, String), String> {
    let power = state.power.trim().to_ascii_lowercase();
    if !matches!(power.as_str(), "on" | "off") {
        return Err("Climate IR power must be 'on' or 'off'".into());
    }
    if power == "off" {
        let canonical = ClimateIrState {
            power: "off".into(),
            mode: None,
            temp_c: None,
            fan: None,
            swing: None,
        };
        let json = serde_json::to_string(&canonical).map_err(|e| e.to_string())?;
        return Ok((canonical, "off".into(), json));
    }
    let mode = state
        .mode
        .as_deref()
        .map(|v| v.trim().to_ascii_lowercase())
        .filter(|v| !v.is_empty());
    if let Some(ref m) = mode {
        if !matches!(m.as_str(), "cool" | "dry" | "fan" | "auto" | "heat") {
            return Err(format!("Unsupported climate IR mode: {m}"));
        }
    }
    if let Some(temp_c) = state.temp_c {
        if !(10..=40).contains(&temp_c) {
            return Err("Climate IR temperature must be between 10 and 40 °C".into());
        }
    }
    let fan = state
        .fan
        .as_deref()
        .map(|v| v.trim().to_ascii_lowercase())
        .filter(|v| !v.is_empty());
    if let Some(ref f) = fan {
        if !matches!(f.as_str(), "auto" | "low" | "medium" | "high") {
            return Err(format!("Unsupported climate IR fan speed: {f}"));
        }
    }
    let swing = state
        .swing
        .as_deref()
        .map(|v| v.trim().to_ascii_lowercase())
        .filter(|v| !v.is_empty());
    if let Some(ref s) = swing {
        if !matches!(s.as_str(), "off" | "on") {
            return Err(format!("Unsupported climate IR swing: {s}"));
        }
    }
    let canonical = ClimateIrState {
        power,
        mode: mode.clone(),
        temp_c: state.temp_c,
        fan: fan.clone(),
        swing: swing.clone(),
    };
    let tuple_key = format!(
        "on|{}|{}|{}|{}",
        mode.as_deref().unwrap_or("-"),
        state
            .temp_c
            .map(|t| t.to_string())
            .unwrap_or_else(|| "-".into()),
        fan.as_deref().unwrap_or("-"),
        swing.as_deref().unwrap_or("-"),
    );
    let json = serde_json::to_string(&canonical).map_err(|e| e.to_string())?;
    Ok((canonical, tuple_key, json))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IrRemoteView {
    pub id: String,
    pub device_id: String,
    pub name: String,
    pub remote_type: String,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub climate_state: Option<ClimateIrState>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug)]
pub struct IrCodeRecord {
    pub view: IrCodeView,
    pub raw_code: String,
}

pub(super) fn opaque_id(prefix: &str) -> String {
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

pub(super) fn ensure_active_device(db: &Connection, device_id: &str) -> Result<(), String> {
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
        remote_type: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

fn code_view_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<IrCodeView> {
    let climate_json: Option<String> = row.get(8)?;
    let climate_state = climate_json
        .as_deref()
        .and_then(|raw| serde_json::from_str::<ClimateIrState>(raw).ok());
    Ok(IrCodeView {
        id: row.get(0)?,
        remote_id: row.get(1)?,
        command_name: row.get(2)?,
        encoding_format: row.get(3)?,
        profile: row.get(4)?,
        head: row.get(5)?,
        climate_state,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

const REMOTE_COLUMNS: &str = "id,device_id,name,remote_type,created_at,updated_at";
const CODE_COLUMNS: &str =
    "id,remote_id,command_name,encoding_format,profile,head,created_at,updated_at,climate_state_json";
pub fn create_ir_remote(
    db: &Connection,
    device_id: &str,
    name: &str,
) -> Result<IrRemoteView, String> {
    create_ir_remote_with_type(db, device_id, name, "generic")
}

pub fn create_ir_remote_with_type(
    db: &Connection,
    device_id: &str,
    name: &str,
    remote_type: &str,
) -> Result<IrRemoteView, String> {
    ensure_active_device(db, device_id)?;
    if !valid_ir_name(name) {
        return Err("Invalid IR remote name".into());
    }
    if !valid_remote_type(remote_type) {
        return Err("Invalid IR remote type; expected 'generic' or 'ac'".into());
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
        "INSERT INTO tuya_ir_remotes(id,device_id,name,remote_type,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?5)",
        params![id, device_id, name, remote_type, now],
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

pub(super) fn validate_code_fields(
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
    upsert_ir_code_with_climate(
        db,
        remote_id,
        command_name,
        encoding_format,
        raw_code,
        head,
        profile,
        overwrite,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn upsert_ir_code_with_climate(
    db: &Connection,
    remote_id: &str,
    command_name: &str,
    encoding_format: &str,
    raw_code: &str,
    head: Option<&str>,
    profile: &str,
    overwrite: bool,
    climate_state: Option<&ClimateIrState>,
) -> Result<IrCodeView, String> {
    validate_code_fields(command_name, encoding_format, raw_code, profile)?;
    if head.is_some_and(|value| value.len() > 1024 || value.chars().any(char::is_control)) {
        return Err("Invalid IR head value".into());
    }
    let climate_meta = match climate_state {
        Some(state) => {
            let (_, tuple_key, json) = canonicalize_climate_state(state)?;
            Some((tuple_key, json))
        }
        None => None,
    };
    let Some(remote) = get_ir_remote(db, remote_id)? else {
        return Err("IR remote not found".into());
    };
    ensure_active_device(db, &remote.device_id)?;
    let existing_by_name: Option<String> = db
        .query_row(
            "SELECT id FROM tuya_ir_codes WHERE remote_id=?1 AND command_name=?2",
            params![remote_id, command_name],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let existing_by_tuple: Option<String> = match climate_meta.as_ref() {
        Some((tuple_key, _)) => db
            .query_row(
                "SELECT id FROM tuya_ir_codes WHERE remote_id=?1 AND climate_tuple_key=?2",
                params![remote_id, tuple_key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?,
        None => None,
    };
    if existing_by_tuple.as_ref().is_some_and(|tuple_id| {
        !overwrite && existing_by_name.as_deref() != Some(tuple_id.as_str())
    }) {
        return Err("TUYA_IR_CLIMATE_TUPLE_EXISTS: climate state combination already exists in this remote; use explicit overwrite".into());
    }
    if existing_by_name.is_some() && !overwrite {
        return Err("TUYA_IR_COMMAND_EXISTS: command name already exists in this remote; use explicit overwrite".into());
    }
    let existing = existing_by_name.or(existing_by_tuple.clone());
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
    if let Some(tuple_id) = existing_by_tuple.as_deref() {
        if tuple_id != id {
            db.execute("DELETE FROM tuya_ir_codes WHERE id=?1", [tuple_id])
                .map_err(|error| {
                    format!("Could not replace conflicting climate IR code: {error}")
                })?;
        }
    }
    let (tuple_key_val, climate_json_val) = match climate_meta {
        Some((tuple_key, json)) => (Some(tuple_key), Some(json)),
        None => (None, None),
    };
    db.execute(
        "INSERT INTO tuya_ir_codes(id,remote_id,command_name,encoding_format,raw_code,head,profile,climate_state_json,climate_tuple_key,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?10) ON CONFLICT(id) DO UPDATE SET command_name=excluded.command_name,encoding_format=excluded.encoding_format,raw_code=excluded.raw_code,head=excluded.head,profile=excluded.profile,climate_state_json=excluded.climate_state_json,climate_tuple_key=excluded.climate_tuple_key,updated_at=excluded.updated_at",
        params![id, remote_id, command_name, encoding_format, raw_code, head, profile, climate_json_val, tuple_key_val, now],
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
            raw_code: row.get::<_, String>(9)?,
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
    let remote_name: Option<String> = db
        .query_row(
            "SELECT r.name FROM tuya_ir_codes c JOIN tuya_ir_remotes r ON r.id=c.remote_id WHERE c.id=?1",
            [code_id],
            |row| row.get(0),
        )
        .ok()
        .filter(|name: &String| !name.trim().is_empty());
    let capability_id = ir_capability_id(code_id);
    let mapping = match remote_name.as_deref() {
        Some(name) => json!({"irCodeId": code_id, "remoteName": name, "commandName": command_name}),
        None => json!({"irCodeId": code_id, "commandName": command_name}),
    };
    let label = match remote_name.as_deref() {
        Some(name) => format!("{name}: {command_name}"),
        None => command_name.to_owned(),
    };
    let mut capability = Capability::simple(
        &capability_id,
        CapabilityKind::Action,
        CapabilityAccess::WriteOnly,
        ValueType::String,
    );
    capability.display_name = Some(label.chars().take(64).collect());
    capability.enum_values = Some(vec![json!("press")]);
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
