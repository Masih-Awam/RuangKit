//! Metadata-only cache and single-flight learn operation storage for Tuya Cloud IR.
//! Raw vendor IR codes (`opaque_code`, `captured_code`) are never returned in list/get views.

use super::ir::ClimateIrState;
use super::*;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudIrRemoteView {
    pub device_id: String,
    pub remote_id: String,
    pub remote_name: String,
    pub category_id: i64,
    pub brand_id: i64,
    pub brand_name: String,
    pub remote_index: i64,
    pub is_diy: bool,
    pub remote_kind: String,
    pub single_air: Option<bool>,
    pub duplicate_power: Option<bool>,
    pub keys_fetched_at: Option<String>,
    pub stale: bool,
    pub fetched_at: String,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudIrKeyView {
    pub device_id: String,
    pub remote_id: String,
    pub key_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vendor_key_id: Option<i64>,
    pub key: String,
    pub key_name: String,
    pub standard_key: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub climate_state: Option<ClimateIrState>,
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudIrOperationView {
    pub id: String,
    pub device_id: String,
    pub remote_id: Option<String>,
    pub remote_name: String,
    pub category_id: i64,
    pub key_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub climate_state: Option<ClimateIrState>,
    pub learning_time: Option<i64>,
    pub has_captured_signal: bool,
    pub state: String,
    pub error_code: Option<String>,
    pub cleanup_required: bool,
    pub request_id: String,
    pub created_at: String,
    pub updated_at: String,
    pub deadline_at: String,
}

pub struct CloudIrRemoteRecord<'a> {
    pub remote_id: &'a str,
    pub remote_name: &'a str,
    pub category_id: i64,
    pub brand_id: i64,
    pub brand_name: &'a str,
    pub remote_index: i64,
    pub is_diy: bool,
    pub remote_kind: &'a str,
}

pub struct CloudIrKeyRecord<'a> {
    pub key_id: &'a str,
    pub vendor_key_id: Option<i64>,
    pub key_code: &'a str,
    pub key_name: &'a str,
    pub standard_key: bool,
    pub opaque_code: &'a str,
    pub climate_state_json: Option<&'a str>,
}

pub fn list_cloud_ir_remotes(
    db: &Connection,
    device_id: &str,
    config_identity: &str,
) -> Result<Vec<CloudIrRemoteView>, String> {
    let mut stmt = db
        .prepare(
            "SELECT device_id,remote_id,remote_name,category_id,brand_id,brand_name,remote_index,is_diy,remote_kind,single_air,duplicate_power,keys_fetched_at,stale,fetched_at,updated_at \
             FROM tuya_cloud_ir_remotes WHERE device_id=?1 AND config_identity=?2 ORDER BY remote_name COLLATE NOCASE, remote_id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![device_id, config_identity], |row| {
            Ok(CloudIrRemoteView {
                device_id: row.get(0)?,
                remote_id: row.get(1)?,
                remote_name: row.get(2)?,
                category_id: row.get(3)?,
                brand_id: row.get(4)?,
                brand_name: row.get(5)?,
                remote_index: row.get(6)?,
                is_diy: row.get::<_, i64>(7)? != 0,
                remote_kind: row.get(8)?,
                single_air: row.get::<_, Option<i64>>(9)?.map(|v| v != 0),
                duplicate_power: row.get::<_, Option<i64>>(10)?.map(|v| v != 0),
                keys_fetched_at: row.get(11)?,
                stale: row.get::<_, i64>(12)? != 0,
                fetched_at: row.get(13)?,
                updated_at: row.get(14)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

pub fn get_cloud_ir_remote(
    db: &Connection,
    device_id: &str,
    config_identity: &str,
    remote_id: &str,
) -> Result<Option<CloudIrRemoteView>, String> {
    db.query_row(
        "SELECT device_id,remote_id,remote_name,category_id,brand_id,brand_name,remote_index,is_diy,remote_kind,single_air,duplicate_power,keys_fetched_at,stale,fetched_at,updated_at \
         FROM tuya_cloud_ir_remotes WHERE device_id=?1 AND config_identity=?2 AND remote_id=?3",
        params![device_id, config_identity, remote_id],
        |row| {
            Ok(CloudIrRemoteView {
                device_id: row.get(0)?,
                remote_id: row.get(1)?,
                remote_name: row.get(2)?,
                category_id: row.get(3)?,
                brand_id: row.get(4)?,
                brand_name: row.get(5)?,
                remote_index: row.get(6)?,
                is_diy: row.get::<_, i64>(7)? != 0,
                remote_kind: row.get(8)?,
                single_air: row.get::<_, Option<i64>>(9)?.map(|v| v != 0),
                duplicate_power: row.get::<_, Option<i64>>(10)?.map(|v| v != 0),
                keys_fetched_at: row.get(11)?,
                stale: row.get::<_, i64>(12)? != 0,
                fetched_at: row.get(13)?,
                updated_at: row.get(14)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn replace_cloud_ir_remotes(
    db: &mut Connection,
    device_id: &str,
    config_identity: &str,
    remotes: &[CloudIrRemoteRecord<'_>],
    now: &str,
) -> Result<(), String> {
    let tx = db.transaction().map_err(|e| e.to_string())?;
    let mut keep = HashSet::new();
    for item in remotes {
        keep.insert(item.remote_id.to_owned());
        tx.execute(
            "INSERT INTO tuya_cloud_ir_remotes(device_id,remote_id,config_identity,remote_name,category_id,brand_id,brand_name,remote_index,is_diy,remote_kind,stale,fetched_at,updated_at) \
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,0,?11,?11) \
             ON CONFLICT(device_id,remote_id) DO UPDATE SET \
             config_identity=excluded.config_identity,remote_name=excluded.remote_name,category_id=excluded.category_id,\
             brand_id=excluded.brand_id,brand_name=excluded.brand_name,remote_index=excluded.remote_index,\
             is_diy=excluded.is_diy,remote_kind=excluded.remote_kind,stale=0,fetched_at=excluded.fetched_at,updated_at=excluded.updated_at",
            params![
                device_id,
                item.remote_id,
                config_identity,
                item.remote_name,
                item.category_id,
                item.brand_id,
                item.brand_name,
                item.remote_index,
                if item.is_diy { 1 } else { 0 },
                item.remote_kind,
                now,
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    let existing: Vec<String> = {
        let mut stmt = tx
            .prepare("SELECT remote_id FROM tuya_cloud_ir_remotes WHERE device_id=?1 AND config_identity=?2")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![device_id, config_identity], |row| row.get(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?
    };
    for remote_id in existing {
        if !keep.contains(&remote_id) {
            tx.execute(
                "DELETE FROM tuya_cloud_ir_remotes WHERE device_id=?1 AND remote_id=?2",
                params![device_id, remote_id],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

pub fn mark_cloud_ir_remotes_stale(
    db: &Connection,
    device_id: &str,
    config_identity: &str,
) -> Result<(), String> {
    db.execute(
        "UPDATE tuya_cloud_ir_remotes SET stale=1 WHERE device_id=?1 AND config_identity=?2",
        params![device_id, config_identity],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_cloud_ir_keys(
    db: &Connection,
    device_id: &str,
    remote_id: &str,
) -> Result<Vec<CloudIrKeyView>, String> {
    let mut stmt = db
        .prepare(
            "SELECT device_id,remote_id,key_id,vendor_key_id,key_code,key_name,standard_key,climate_state_json,updated_at \
             FROM tuya_cloud_ir_keys WHERE device_id=?1 AND remote_id=?2 ORDER BY key_name COLLATE NOCASE, key_id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![device_id, remote_id], |row| {
            let climate_json: Option<String> = row.get(7)?;
            let climate_state = climate_json
                .as_deref()
                .and_then(|raw| serde_json::from_str::<ClimateIrState>(raw).ok());
            Ok(CloudIrKeyView {
                device_id: row.get(0)?,
                remote_id: row.get(1)?,
                key_id: row.get(2)?,
                vendor_key_id: row.get(3)?,
                key: row.get(4)?,
                key_name: row.get(5)?,
                standard_key: row.get::<_, i64>(6)? != 0,
                climate_state,
                updated_at: row.get(8)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

pub fn lookup_cloud_ir_diy_code(
    db: &Connection,
    device_id: &str,
    remote_id: &str,
    key_id: &str,
) -> Result<Option<(String, String)>, String> {
    db.query_row(
        "SELECT key_name, opaque_code FROM tuya_cloud_ir_keys WHERE device_id=?1 AND remote_id=?2 AND key_id=?3",
        params![device_id, remote_id, key_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn replace_cloud_ir_keys(
    db: &mut Connection,
    device_id: &str,
    remote_id: &str,
    single_air: Option<bool>,
    duplicate_power: Option<bool>,
    keys: &[CloudIrKeyRecord<'_>],
    now: &str,
) -> Result<(), String> {
    let tx = db.transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE tuya_cloud_ir_remotes SET single_air=COALESCE(?1,single_air),duplicate_power=COALESCE(?2,duplicate_power),keys_fetched_at=?3,updated_at=?3 WHERE device_id=?4 AND remote_id=?5",
        params![
            single_air.map(|v| if v { 1 } else { 0 }),
            duplicate_power.map(|v| if v { 1 } else { 0 }),
            now,
            device_id,
            remote_id,
        ],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM tuya_cloud_ir_keys WHERE device_id=?1 AND remote_id=?2",
        params![device_id, remote_id],
    )
    .map_err(|e| e.to_string())?;
    for item in keys {
        tx.execute(
            "INSERT INTO tuya_cloud_ir_keys(device_id,remote_id,key_id,vendor_key_id,key_code,key_name,standard_key,opaque_code,climate_state_json,updated_at) \
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                device_id,
                remote_id,
                item.key_id,
                item.vendor_key_id,
                item.key_code,
                item.key_name,
                if item.standard_key { 1 } else { 0 },
                item.opaque_code,
                item.climate_state_json,
                now,
            ],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

pub fn list_cloud_ir_operations(
    db: &Connection,
    device_id: &str,
    config_identity: &str,
) -> Result<Vec<CloudIrOperationView>, String> {
    let mut stmt = db
        .prepare(
            "SELECT id,device_id,remote_id,remote_name,category_id,key_name,climate_state_json,learning_time,captured_code,state,error_code,cleanup_required,request_id,created_at,updated_at,deadline_at \
             FROM tuya_cloud_ir_operations WHERE device_id=?1 AND config_identity=?2 ORDER BY updated_at DESC LIMIT 20",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![device_id, config_identity], |row| {
            let climate_json: Option<String> = row.get(6)?;
            let climate_state = climate_json
                .as_deref()
                .and_then(|raw| serde_json::from_str::<ClimateIrState>(raw).ok());
            let captured: Option<String> = row.get(8)?;
            Ok(CloudIrOperationView {
                id: row.get(0)?,
                device_id: row.get(1)?,
                remote_id: row.get(2)?,
                remote_name: row.get(3)?,
                category_id: row.get(4)?,
                key_name: row.get(5)?,
                climate_state,
                learning_time: row.get(7)?,
                has_captured_signal: captured.as_deref().is_some_and(|v| !v.is_empty()),
                state: row.get(9)?,
                error_code: row.get(10)?,
                cleanup_required: row.get::<_, i64>(11)? != 0,
                request_id: row.get(12)?,
                created_at: row.get(13)?,
                updated_at: row.get(14)?,
                deadline_at: row.get(15)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

pub fn get_cloud_ir_operation_with_secret(
    db: &Connection,
    op_id: &str,
) -> Result<Option<(CloudIrOperationView, String, Option<String>)>, String> {
    db.query_row(
        "SELECT id,device_id,remote_id,remote_name,category_id,key_name,climate_state_json,learning_time,captured_code,state,error_code,cleanup_required,request_id,created_at,updated_at,deadline_at,config_identity \
         FROM tuya_cloud_ir_operations WHERE id=?1",
        params![op_id],
        |row| {
            let climate_json: Option<String> = row.get(6)?;
            let climate_state = climate_json
                .as_deref()
                .and_then(|raw| serde_json::from_str::<ClimateIrState>(raw).ok());
            let captured: Option<String> = row.get(8)?;
            let view = CloudIrOperationView {
                id: row.get(0)?,
                device_id: row.get(1)?,
                remote_id: row.get(2)?,
                remote_name: row.get(3)?,
                category_id: row.get(4)?,
                key_name: row.get(5)?,
                climate_state,
                learning_time: row.get(7)?,
                has_captured_signal: captured.as_deref().is_some_and(|v| !v.is_empty()),
                state: row.get(9)?,
                error_code: row.get(10)?,
                cleanup_required: row.get::<_, i64>(11)? != 0,
                request_id: row.get(12)?,
                created_at: row.get(13)?,
                updated_at: row.get(14)?,
                deadline_at: row.get(15)?,
            };
            Ok((view, row.get(16)?, captured))
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

pub fn active_cloud_ir_operation(
    db: &Connection,
    device_id: &str,
) -> Result<Option<String>, String> {
    db.query_row(
        "SELECT id FROM tuya_cloud_ir_operations WHERE device_id=?1 AND (state IN ('arming','waiting','captured','saving') OR cleanup_required != 0) LIMIT 1",
        params![device_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
pub fn reserve_cloud_ir_operation(
    db: &mut Connection,
    id: &str,
    device_id: &str,
    config_identity: &str,
    remote_id: Option<&str>,
    remote_name: &str,
    category_id: i64,
    key_name: &str,
    climate_state_json: Option<&str>,
    request_id: &str,
    now: &str,
    deadline_at: &str,
) -> Result<(), String> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let busy: Option<String> = tx
        .query_row(
            "SELECT id FROM tuya_cloud_ir_operations WHERE device_id=?1 AND (state IN ('arming','waiting','captured','saving') OR cleanup_required != 0) LIMIT 1",
            params![device_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if busy.is_some() {
        return Err("TUYA_IR_SESSION_BUSY".into());
    }
    tx.execute(
        "INSERT INTO tuya_cloud_ir_operations(id,device_id,config_identity,remote_id,remote_name,category_id,key_name,climate_state_json,state,cleanup_required,request_id,created_at,updated_at,deadline_at) \
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,'arming',0,?9,?10,?10,?11)",
        params![
            id,
            device_id,
            config_identity,
            remote_id,
            remote_name,
            category_id,
            key_name,
            climate_state_json,
            request_id,
            now,
            deadline_at,
        ],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

pub fn mark_cloud_ir_operation_armed(
    db: &Connection,
    op_id: &str,
    learning_time: i64,
    now: &str,
) -> Result<bool, String> {
    let changed = db
        .execute(
            "UPDATE tuya_cloud_ir_operations SET state='waiting', learning_time=?1, cleanup_required=1, updated_at=?2 WHERE id=?3 AND state='arming'",
            params![learning_time, now, op_id],
        )
        .map_err(|e| e.to_string())?;
    Ok(changed == 1)
}

pub fn try_begin_cloud_ir_save(db: &Connection, op_id: &str, now: &str) -> Result<bool, String> {
    let changed = db
        .execute(
            "UPDATE tuya_cloud_ir_operations SET state='saving', updated_at=?1 WHERE id=?2 AND state='captured'",
            params![now, op_id],
        )
        .map_err(|e| e.to_string())?;
    Ok(changed == 1)
}

pub fn delete_cloud_ir_operation(db: &Connection, op_id: &str) -> Result<(), String> {
    db.execute(
        "DELETE FROM tuya_cloud_ir_operations WHERE id=?1",
        params![op_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn insert_cloud_ir_operation(
    db: &Connection,
    id: &str,
    device_id: &str,
    config_identity: &str,
    remote_id: Option<&str>,
    remote_name: &str,
    category_id: i64,
    key_name: &str,
    climate_state_json: Option<&str>,
    learning_time: Option<i64>,
    request_id: &str,
    now: &str,
    deadline_at: &str,
) -> Result<(), String> {
    db.execute(
        "INSERT INTO tuya_cloud_ir_operations(id,device_id,config_identity,remote_id,remote_name,category_id,key_name,climate_state_json,learning_time,state,cleanup_required,request_id,created_at,updated_at,deadline_at) \
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'waiting',1,?10,?11,?11,?12)",
        params![
            id,
            device_id,
            config_identity,
            remote_id,
            remote_name,
            category_id,
            key_name,
            climate_state_json,
            learning_time,
            request_id,
            now,
            deadline_at,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn update_cloud_ir_operation_state(
    db: &Connection,
    op_id: &str,
    state: &str,
    captured_code: Option<&str>,
    remote_id: Option<&str>,
    error_code: Option<&str>,
    cleanup_required: bool,
    now: &str,
) -> Result<(), String> {
    db.execute(
        "UPDATE tuya_cloud_ir_operations SET state=?1, captured_code=COALESCE(?2, captured_code), remote_id=COALESCE(?3, remote_id), error_code=?4, cleanup_required=?5, updated_at=?6 WHERE id=?7",
        params![
            state,
            captured_code,
            remote_id,
            error_code,
            if cleanup_required { 1 } else { 0 },
            now,
            op_id,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
