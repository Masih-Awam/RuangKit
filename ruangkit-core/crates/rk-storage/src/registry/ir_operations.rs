//! Transactional IR learn operation state, idempotency, terminal guards and
//! cleanup remediation metadata.

use super::ir::{
    canonicalize_climate_state, create_ir_remote_with_type, ensure_active_device, opaque_id,
    upsert_ir_code_with_climate, valid_ir_name, ClimateIrState,
};
use super::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IrOperationView {
    pub id: String,
    pub device_id: String,
    pub remote_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub climate_state: Option<ClimateIrState>,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    pub cleanup_required: bool,
    pub overwrite: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    pub timeout_seconds: u64,
    pub created_at: String,
    pub updated_at: String,
    pub deadline_at: String,
}

const OPERATION_COLUMNS: &str =
    "id,device_id,remote_name,command_name,state,error_code,cleanup_required,created_at,updated_at,deadline_at,request_id,timeout_seconds,overwrite,climate_state_json";

fn operation_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<IrOperationView> {
    let climate_json: Option<String> = row.get(13)?;
    let climate_state = climate_json
        .as_deref()
        .and_then(|raw| serde_json::from_str::<ClimateIrState>(raw).ok());
    Ok(IrOperationView {
        id: row.get(0)?,
        device_id: row.get(1)?,
        remote_name: row.get(2)?,
        command_name: row.get(3)?,
        climate_state,
        state: row.get(4)?,
        error_code: row.get(5)?,
        cleanup_required: row.get::<_, i64>(6)? != 0,
        overwrite: row.get::<_, i64>(12)? != 0,
        request_id: {
            let value: String = row.get(10)?;
            (!value.is_empty()).then_some(value)
        },
        timeout_seconds: row.get::<_, i64>(11)?.max(0) as u64,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        deadline_at: row.get(9)?,
    })
}

fn valid_ir_request_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.'))
}

fn operation_same_payload(
    existing: &IrOperationView,
    device_id: &str,
    remote_name: &str,
    command_name: &str,
    timeout_secs: u64,
    overwrite: bool,
) -> bool {
    existing.device_id == device_id
        && existing.remote_name == remote_name
        && existing.command_name.as_deref() == Some(command_name)
        && existing.timeout_seconds == timeout_secs
        && existing.overwrite == overwrite
}

pub fn get_ir_operation_by_request_id(
    db: &Connection,
    request_id: &str,
) -> Result<Option<IrOperationView>, String> {
    let sql = format!("SELECT {OPERATION_COLUMNS} FROM tuya_ir_operations WHERE request_id=?1");
    db.query_row(&sql, [request_id], operation_from_row)
        .optional()
        .map_err(|error| error.to_string())
}

pub fn create_ir_operation(
    db: &Connection,
    device_id: &str,
    remote_name: &str,
    command_name: &str,
    timeout_secs: u64,
    overwrite: bool,
) -> Result<IrOperationView, String> {
    create_ir_operation_with_request(
        db,
        device_id,
        remote_name,
        command_name,
        timeout_secs,
        overwrite,
        None,
    )
}

pub fn create_ir_operation_with_request(
    db: &Connection,
    device_id: &str,
    remote_name: &str,
    command_name: &str,
    timeout_secs: u64,
    overwrite: bool,
    request_id: Option<&str>,
) -> Result<IrOperationView, String> {
    create_ir_operation_with_climate(
        db,
        device_id,
        remote_name,
        command_name,
        timeout_secs,
        overwrite,
        request_id,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn create_ir_operation_with_climate(
    db: &Connection,
    device_id: &str,
    remote_name: &str,
    command_name: &str,
    timeout_secs: u64,
    overwrite: bool,
    request_id: Option<&str>,
    climate_state: Option<&ClimateIrState>,
) -> Result<IrOperationView, String> {
    ensure_active_device(db, device_id)?;
    if !valid_ir_name(remote_name) || !valid_ir_name(command_name) {
        return Err("Invalid IR remote or command name".into());
    }
    let climate_json = match climate_state {
        Some(state) => Some(canonicalize_climate_state(state)?.2),
        None => None,
    };
    let timeout_secs = timeout_secs.clamp(5, 120);
    let request_id = match request_id.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) if valid_ir_request_id(value) => value.to_owned(),
        Some(_) => return Err("Invalid IR learn requestId".into()),
        None => String::new(),
    };
    if !request_id.is_empty() {
        if let Some(existing) = get_ir_operation_by_request_id(db, &request_id)? {
            if operation_same_payload(
                &existing,
                device_id,
                remote_name,
                command_name,
                timeout_secs,
                overwrite,
            ) {
                return Ok(existing);
            }
            return Err(
                "TUYA_IR_REQUEST_CONFLICT: requestId was already used with a different learn request"
                    .into(),
            );
        }
    }
    let active: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM tuya_ir_operations WHERE device_id=?1 AND (state IN ('queued','arming','waiting','captured','cleaning') OR cleanup_required!=0)",
            [device_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if active > 0 {
        return Err(
            "TUYA_IR_SESSION_BUSY: another IR learn operation is active or awaits cleanup remediation for this device".into(),
        );
    }
    let id = opaque_id("iro_");
    let created = crate::time_util::now_utc();
    let deadline = created + time::Duration::seconds(timeout_secs as i64);
    let now = crate::time_util::format_iso_millis(created);
    let deadline_at = crate::time_util::format_iso_millis(deadline);
    let inserted = db.execute(
        "INSERT INTO tuya_ir_operations(id,device_id,remote_name,command_name,state,error_code,cleanup_required,overwrite,request_id,timeout_seconds,created_at,updated_at,deadline_at,climate_state_json) VALUES(?1,?2,?3,?4,'queued',NULL,0,?5,?6,?7,?8,?8,?9,?10)",
        params![
            id,
            device_id,
            remote_name,
            command_name,
            overwrite as i64,
            request_id,
            timeout_secs as i64,
            now,
            deadline_at,
            climate_json
        ],
    );
    if let Err(error) = inserted {
        if !request_id.is_empty() {
            if let Some(existing) = get_ir_operation_by_request_id(db, &request_id)? {
                if operation_same_payload(
                    &existing,
                    device_id,
                    remote_name,
                    command_name,
                    timeout_secs,
                    overwrite,
                ) {
                    return Ok(existing);
                }
                return Err(
                    "TUYA_IR_REQUEST_CONFLICT: requestId was already used with a different learn request"
                        .into(),
                );
            }
        }
        return Err(format!("Could not create IR operation: {error}"));
    }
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
            "UPDATE tuya_ir_operations SET state=?2,command_name=COALESCE(?3,command_name),error_code=?4,cleanup_required=COALESCE(?5,cleanup_required),updated_at=?6 WHERE id=?1 AND state NOT IN ('completed','failed','timed_out','cancelled','unknown')",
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
        if get_ir_operation(db, id)?.is_some() {
            return Err(
                "TUYA_IR_OPERATION_TERMINAL: IR operation already reached a terminal state".into(),
            );
        }
        return Err("IR operation not found".into());
    }
    get_ir_operation(db, id)?.ok_or_else(|| "IR operation not found".into())
}

pub fn mark_ir_cleanup_confirmed(db: &Connection, id: &str) -> Result<IrOperationView, String> {
    let operation = get_ir_operation(db, id)?.ok_or_else(|| "IR operation not found".to_owned())?;
    if !matches!(
        operation.state.as_str(),
        "completed" | "failed" | "timed_out" | "cancelled" | "unknown"
    ) {
        return Err("IR operation is still active".into());
    }
    db.execute(
        "UPDATE tuya_ir_operations SET cleanup_required=0, error_code=CASE WHEN error_code='TUYA_IR_CLEANUP_FAILED' THEN NULL ELSE error_code END, updated_at=?2 WHERE id=?1 AND cleanup_required!=0",
        params![id, now_iso()],
    )
    .map_err(|error| error.to_string())?;
    get_ir_operation(db, id)?.ok_or_else(|| "IR operation not found".into())
}

pub fn has_pending_ir_cleanup(db: &Connection, device_id: &str) -> Result<bool, String> {
    let count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM tuya_ir_operations WHERE device_id=?1 AND cleanup_required!=0",
            [device_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    Ok(count > 0)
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
    if matches!(
        operation.state.as_str(),
        "completed" | "failed" | "timed_out" | "cancelled" | "unknown"
    ) {
        return Err(
            "TUYA_IR_OPERATION_TERMINAL: IR operation already reached a terminal state".into(),
        );
    }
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
            None => create_ir_remote_with_type(
                db,
                &operation.device_id,
                &operation.remote_name,
                if operation.climate_state.is_some() {
                    "ac"
                } else {
                    "generic"
                },
            )?,
        };
        upsert_ir_code_with_climate(
            db,
            &remote.id,
            &command_name,
            encoding_format,
            raw_code,
            head,
            profile,
            overwrite != 0,
            operation.climate_state.as_ref(),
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
