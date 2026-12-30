//! Independent Tuya Local status/diagnostics APIs and shared adapter health
//! computation used by `/api/v1/adapters` and `/api/v1/state`.

use crate::api::util::problem_typed;
use crate::registry;
use crate::AppState;
use axum::{
    extract::{Extension, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::collections::HashMap;

pub(crate) async fn local_status(
    State(state): State<AppState>,
    Extension(_auth): Extension<crate::api::auth::AuthContext>,
) -> Response {
    let (devices, conflicts) = {
        let db = state.db.lock().await;
        let devices = local_device_rows(&db);
        let conflicts = registry::list_binding_conflicts(&db).unwrap_or_default();
        (devices, conflicts)
    };
    let live = state.tuya_sessions.lock().await;
    let mut statuses = Vec::new();
    for device in &devices {
        let native_id = device["nativeId"].as_str().unwrap_or("");
        let live_status = live.get(native_id).map(|handle| handle.status());
        let live_state = live_status
            .as_ref()
            .map(|status| status.state.as_str().to_owned())
            .unwrap_or_else(|| {
                device["connectionState"]
                    .as_str()
                    .unwrap_or("unknown")
                    .to_owned()
            });
        let generation = live_status
            .as_ref()
            .map(|status| status.generation)
            .unwrap_or(0);
        let live_error = live_status
            .as_ref()
            .and_then(|status| status.last_error_code.clone());
        let mut value = device.clone();
        let object = value.as_object_mut().expect("json object");
        object.insert("connectionState".into(), json!(live_state));
        object.insert("generation".into(), json!(generation));
        object.insert(
            "lastErrorCode".into(),
            live_error
                .or_else(|| device["lastErrorCode"].as_str().map(str::to_owned))
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        statuses.push(value);
    }
    drop(live);
    let enabled_count = statuses
        .iter()
        .filter(|device| device["enabled"].as_bool().unwrap_or(false))
        .count();
    let ready_count = statuses
        .iter()
        .filter(|device| device["connectionState"] == "ready")
        .count();
    let error_count = statuses
        .iter()
        .filter(|device| {
            matches!(
                device["connectionState"].as_str(),
                Some("error" | "auth_error" | "config_error" | "reconnecting" | "offline")
            )
        })
        .count();
    let configured = !statuses.is_empty();
    let (health, status) = if !configured {
        ("unavailable", "not_configured")
    } else if enabled_count == 0 {
        ("disabled", "disabled")
    } else if ready_count == enabled_count {
        ("ready", "ready")
    } else if ready_count > 0 {
        ("degraded", "degraded")
    } else if error_count > 0 {
        ("offline", "offline")
    } else {
        ("degraded", "connecting")
    };
    Json(json!({
        "adapter": "tuya_local",
        "configured": configured,
        "health": health,
        "status": status,
        "deviceCount": statuses.len(),
        "enabledCount": enabled_count,
        "readyCount": ready_count,
        "devices": statuses,
        "bindingConflicts": conflicts.iter().map(|(id, message)| json!({"deviceId": id, "diagnostic": message})).collect::<Vec<_>>(),
        "capabilities": {
            "versions": ["3.3", "3.4", "3.5"],
            "discoveryPorts": [6666, 6667, 7000],
            "ir": {"profile": "wifi_system_dp201_202_v1", "supported": true}
        }
    }))
    .into_response()
}

pub(crate) async fn local_diagnostics(
    State(state): State<AppState>,
    Extension(_auth): Extension<crate::api::auth::AuthContext>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    let limit = query
        .get("limit")
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(50)
        .clamp(1, 200);
    let db = state.db.lock().await;
    let devices = local_device_rows(&db);
    let conflicts = registry::list_binding_conflicts(&db).unwrap_or_default();
    let mut logs = Vec::new();
    if let Ok(mut statement) = db.prepare(
        "SELECT id,timestamp,level,module,device_id,message,traceparent FROM core_logs WHERE module LIKE 'tuya%' ORDER BY seq DESC LIMIT ?1",
    ) {
        if let Ok(rows) = statement.query_map([limit], |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "timestamp": row.get::<_, String>(1)?,
                "level": row.get::<_, String>(2)?,
                "module": row.get::<_, String>(3)?,
                "deviceRef": row.get::<_, String>(4)?,
                "message": row.get::<_, String>(5)?,
                "traceparent": row.get::<_, String>(6)?,
            }))
        }) {
            for row in rows.flatten() {
                logs.push(row);
            }
        }
    }
    Json(json!({
        "adapter": "tuya_local",
        "devices": devices,
        "bindingConflicts": conflicts.iter().map(|(id, message)| json!({"deviceId": id, "diagnostic": message})).collect::<Vec<_>>(),
        "logs": logs,
    }))
    .into_response()
}

pub(crate) fn local_device_rows(db: &rusqlite::Connection) -> Vec<Value> {
    let mut device_ids = Vec::new();
    let mut output = Vec::new();
    let Ok(mut statement) = db.prepare(
        "SELECT l.device_id,l.ip,l.version,l.name,l.enabled,l.online,l.connection_state,l.last_success_at,l.last_failure_at,l.last_error_code,l.ir_profile,l.dps_json FROM tuya_local_devices l ORDER BY l.device_id LIMIT 1000",
    ) else {
        return output;
    };
    let rows = statement.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, i64>(4)?,
            row.get::<_, i64>(5)?,
            row.get::<_, String>(6)?,
            row.get::<_, Option<String>>(7)?,
            row.get::<_, Option<String>>(8)?,
            row.get::<_, Option<String>>(9)?,
            row.get::<_, String>(10)?,
            row.get::<_, String>(11)?,
        ))
    });
    let Ok(rows) = rows else {
        return output;
    };
    for row in rows.flatten() {
        let (
            native_id,
            ip,
            version,
            name,
            enabled,
            online,
            connection_state,
            last_success,
            last_failure,
            last_error,
            ir_profile,
            dps_json,
        ) = row;
        let canonical = db
            .query_row(
                "SELECT device_id FROM device_bindings WHERE adapter='tuya_local' AND native_id=?1 AND endpoint=''",
                [&native_id],
                |row| row.get::<_, String>(0),
            )
            .ok();
        let has_dps = serde_json::from_str::<Value>(&dps_json)
            .ok()
            .and_then(|value| value.as_object().map(|object| !object.is_empty()))
            .unwrap_or(false);
        let capability_count: i64 = canonical
            .as_deref()
            .and_then(|id| {
                db.query_row(
                    "SELECT COUNT(*) FROM device_capabilities WHERE device_id=?1",
                    [id],
                    |row| row.get(0),
                )
                .ok()
            })
            .unwrap_or(0);
        let profile_source: Option<String> = canonical.as_deref().and_then(|id| {
            db.query_row(
                "SELECT source FROM device_profiles WHERE device_id=?1",
                [id],
                |row| row.get(0),
            )
            .ok()
        });
        let mapping_status = if capability_count > 0 {
            "mapped"
        } else if profile_source.is_some() {
            "profile_without_capabilities"
        } else {
            "unmapped"
        };
        device_ids.push(canonical.clone());
        output.push(json!({
            "nativeId": native_id,
            "canonicalDeviceId": canonical,
            "name": name,
            "ip": ip,
            "version": version,
            "enabled": enabled != 0,
            "online": online != 0,
            "connectionState": connection_state,
            "lastSuccessAt": last_success,
            "lastFailureAt": last_failure,
            "lastErrorCode": last_error,
            "irProfile": ir_profile,
            "hasObservedState": has_dps,
            "capabilityCount": capability_count,
            "profileSource": profile_source,
            "mappingStatus": mapping_status,
            "verified": false,
        }));
    }
    let _ = device_ids;
    output
}

/// Aggregate Local adapter health for `/api/v1/adapters` using live session
/// state rather than config presence alone.
pub(crate) fn local_adapter_health(
    devices: &[Value],
    live_states: &HashMap<String, String>,
) -> (&'static str, &'static str, bool) {
    if devices.is_empty() {
        return ("not_configured", "unavailable", false);
    }
    let enabled: Vec<&Value> = devices
        .iter()
        .filter(|device| device["enabled"].as_bool().unwrap_or(false))
        .collect();
    if enabled.is_empty() {
        return ("disabled", "unavailable", true);
    }
    let ready = devices
        .iter()
        .filter(|device| {
            let native = device["nativeId"].as_str().unwrap_or("");
            live_states.get(native).map(String::as_str) == Some("ready")
        })
        .count();
    let errors = devices
        .iter()
        .filter(|device| {
            let native = device["nativeId"].as_str().unwrap_or("");
            matches!(
                live_states.get(native).map(String::as_str),
                Some("auth_error" | "config_error" | "reconnecting" | "stopped" | "disconnected")
            )
        })
        .count();
    if ready == enabled.len() && ready > 0 {
        ("ready", "ready", true)
    } else if ready > 0 {
        ("degraded", "degraded", true)
    } else if errors > 0 {
        ("offline", "degraded", true)
    } else {
        ("connecting", "degraded", true)
    }
}

pub(crate) fn _unused_problem_helper(trace: &str) -> Response {
    problem_typed(
        StatusCode::BAD_REQUEST,
        "Invalid request",
        "invalid request",
        trace,
        "TUYA_INVALID_REQUEST",
        "validate",
        false,
    )
}
