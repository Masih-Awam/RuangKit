use crate::domain::PrincipalScope;
use crate::AppState;
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Extension, Json,
};
use rusqlite::OptionalExtension;
use serde_json::{json, Map, Value};
use std::collections::HashMap;

use super::auth::AuthContext;
use super::brokers::insert_core_log;
use super::util::now_iso;

use super::tuya::discover_devices;
use super::zigbee::{publish_configured_mqtt, zigbee_base_topic};
pub(crate) async fn collect_state(state: &AppState) -> Value {
    let db = state.db.lock().await;
    let mqtt = db
        .query_row(
            "SELECT broker_url,username FROM mqtt_config WHERE id='default'",
            [],
            |r| Ok((r.get::<_, String>(0)?, !r.get::<_, String>(1)?.is_empty())),
        )
        .ok();
    let cloud = db.query_row("SELECT broker_url,username,core_key,coalesce_ms FROM cloud_mqtt_config WHERE id='default'", [], |r| Ok((r.get::<_,String>(0)?, !r.get::<_,String>(1)?.is_empty(), r.get::<_,String>(2)?, r.get::<_,i64>(3)?))).ok();
    let cloud_key = cloud
        .as_ref()
        .and_then(|value| state.secrets.decrypt(&value.2).ok());
    let tuya_cloud_config = crate::registry::cloud_config_status(&db).ok().flatten();
    let tuya_cloud_devices = super::tuya_cloud::query_cloud_devices(&db).unwrap_or_default();
    let tuya_devices = super::tuya_local_status::local_device_rows(&db)
        .into_iter()
        .map(|row| {
            let native = row["nativeId"].as_str().unwrap_or("");
            let profile = row["irProfile"].as_str().unwrap_or("");
            let dps: Value = db
                .query_row(
                    "SELECT dps_json FROM tuya_local_devices WHERE device_id=?1",
                    [native],
                    |r| r.get::<_, String>(0),
                )
                .ok()
                .and_then(|text| serde_json::from_str::<Map<String, Value>>(&text).ok())
                .map(|map| {
                    Value::Object(crate::runtime::tuya_observation::filter_local_dps(
                        profile, &map,
                    ))
                })
                .unwrap_or_else(|| json!({}));
            let canonical = row["canonicalDeviceId"].as_str().unwrap_or("");
            let capabilities = if canonical.is_empty() {
                Vec::new()
            } else {
                crate::registry::mapped_capabilities(
                    &db,
                    canonical,
                    crate::registry::ADAPTER_TUYA_LOCAL,
                )
                .unwrap_or_default()
            };
            json!({
                "deviceId": row["nativeId"],
                "canonicalDeviceId": row["canonicalDeviceId"],
                "name": row["name"],
                "ip": row["ip"],
                "version": row["version"],
                "dps": dps,
                "online": row["online"],
                "enabled": row["enabled"],
                "connectionState": row["connectionState"],
                "lastSuccessAt": row["lastSuccessAt"],
                "lastFailureAt": row["lastFailureAt"],
                "lastErrorCode": row["lastErrorCode"],
                "irProfile": row["irProfile"],
                "mappingStatus": row["mappingStatus"],
                "capabilities": capabilities,
            })
        })
        .collect::<Vec<_>>();
    let tuya_local_online = tuya_devices
        .iter()
        .filter(|device| device["online"] == true)
        .count();
    let zigbee_devices = db
        .prepare("SELECT ieee_address,friendly_name,online,metrics_json,model,updated_at,exposes_json FROM zigbee_devices ORDER BY friendly_name LIMIT 1000")
        .and_then(|mut stmt| stmt.query_map([], |row| {
            let metrics: String = row.get(3)?;
            let exposes: String = row.get(6)?;
            let derived = rk_adapter_zigbee::derive_zigbee_capabilities(
                &serde_json::from_str::<Value>(&exposes).unwrap_or_else(|_| json!([])),
            );
            let capabilities: Vec<Value> = derived
                .into_iter()
                .filter_map(|(endpoint, capability, mapping)| {
                    let mut value = serde_json::to_value(capability).ok()?;
                    if let Some(object) = value.as_object_mut() {
                        if !endpoint.is_empty() {
                            object.insert("endpoint".into(), json!(endpoint));
                        }
                        if !mapping.is_null() {
                            object.insert("mapping".into(), mapping);
                        }
                    }
                    Some(value)
                })
                .collect();
            Ok(json!({"ieeeAddress":row.get::<_,String>(0)?,"friendlyName":row.get::<_,String>(1)?,"online":row.get::<_,i64>(2)?!=0,"metrics":serde_json::from_str::<Value>(&metrics).unwrap_or_else(|_| json!({})),"model":row.get::<_,String>(4)?,"receivedAtIso":row.get::<_,String>(5)?,"capabilities":capabilities}))
        }).and_then(|rows| rows.collect::<rusqlite::Result<Vec<_>>>()))
        .unwrap_or_default();
    let logs = db
        .prepare("SELECT id,timestamp,level,module,device_id,message,traceparent FROM core_logs ORDER BY seq DESC LIMIT 120")
        .and_then(|mut stmt| stmt.query_map([], |row| Ok(json!({"id":row.get::<_,String>(0)?,"timestamp":row.get::<_,String>(1)?,"level":row.get::<_,String>(2)?,"module":row.get::<_,String>(3)?,"deviceId":row.get::<_,String>(4)?,"message":row.get::<_,String>(5)?,"traceparent":row.get::<_,String>(6)?}))).and_then(|rows| rows.collect::<rusqlite::Result<Vec<_>>>()))
        .unwrap_or_default();
    let local_status = state.local_status.lock().await;
    let mqtt_state = local_status
        .get("mqtt")
        .map(String::as_str)
        .unwrap_or(if mqtt.is_some() {
            "connecting"
        } else {
            "needs_credentials"
        });
    let zigbee_state = local_status
        .get("zigbee")
        .map(String::as_str)
        .unwrap_or("disconnected");
    let cloud_usage =
        crate::runtime::tuya_cloud_policy::usage_summary_locked(&db).unwrap_or(Value::Null);
    json!({
        "version": env!("CARGO_PKG_VERSION"), "coreName": state.config.name, "coreId": state.core_id, "uptimeSec": state.booted_at.elapsed().as_secs(),
        "coreKey": cloud_key.as_deref(),
        "mqttStatus": {"status":mqtt_state,"brokerUrl":mqtt.as_ref().map(|v|v.0.as_str()).unwrap_or(""),"usernameSet":mqtt.as_ref().is_some_and(|v|v.1),"protocolVersion":5,"messageCount":0,"topicsSeen":[]},
        "cloudMqttStatus":{"status":if cloud.is_some(){"connecting"}else{"disconnected"},"brokerUrl":cloud.as_ref().map(|v|v.0.as_str()).unwrap_or(""),"coreKey":cloud_key.as_deref().unwrap_or(""),"usernameSet":cloud.as_ref().is_some_and(|v|v.1),"coalesceMs":cloud.as_ref().map(|v|v.3).unwrap_or(120),"bridgedCount":0,"droppedCount":0,"commandsCount":0},
        "tuyaCloudStatus":{"cloudStatus":match tuya_cloud_config.as_ref() { None => "needs_credentials", Some(c) if !c.configured => "needs_credentials", Some(c) if !c.enabled => "disabled", Some(c) if c.last_sync_status == "ready" => "connected", Some(c) if c.last_sync_status == "error" => "error", Some(_) => "configured" },"region":tuya_cloud_config.as_ref().map(|c|c.region.as_str()).unwrap_or("sg"),"pulsarStatus":"disconnected","clientIdSet":tuya_cloud_config.as_ref().is_some_and(|c|c.configured),"enabled":tuya_cloud_config.as_ref().is_some_and(|c|c.enabled),"lastSyncAt":tuya_cloud_config.as_ref().and_then(|c|c.last_sync_at.clone()),"lastSyncIso":tuya_cloud_config.as_ref().and_then(|c|c.last_sync_at.clone()),"lastSyncStatus":tuya_cloud_config.as_ref().map(|c|c.last_sync_status.clone()).unwrap_or_default(),"lastErrorCode":tuya_cloud_config.as_ref().and_then(|c|c.last_error_code.clone()),"requestUsage":cloud_usage.clone(),"lastRefreshAt":cloud_usage.get("lastRefreshAt").cloned().unwrap_or(Value::Null),"lastSuccessfulRefreshAt":cloud_usage.get("lastSuccessfulRefreshAt").cloned().unwrap_or(Value::Null),"lastRefreshErrorCode":cloud_usage.get("lastRefreshErrorCode").cloned().unwrap_or(Value::Null),"retryAfterUntil":cloud_usage.get("retryAfterUntil").cloned().unwrap_or(Value::Null),"exhaustedCode":cloud_usage.get("exhaustedCode").cloned().unwrap_or(Value::Null)},"tuyaCloudDevices":tuya_cloud_devices,"tuyaLocalOnline":tuya_local_online,"tuyaLocalDevices":tuya_devices,"discoveredLan":[],"tuyaDevices":tuya_devices,"zigbeeOnline":zigbee_state=="connected","zigbeePermitJoinSeconds":0,"zigbeeDevices":zigbee_devices,"logs":logs
    })
}

pub(super) async fn get_state(
    State(state): State<AppState>,
    Extension(auth): Extension<AuthContext>,
) -> Json<Value> {
    let mut value = collect_state(&state).await;
    if auth.scope != PrincipalScope::Admin {
        if let Some(object) = value.as_object_mut() {
            object.remove("coreKey");
            if let Some(cloud) = object
                .get_mut("cloudMqttStatus")
                .and_then(Value::as_object_mut)
            {
                cloud.insert("coreKey".into(), Value::String(String::new()));
            }
            if let Some(cloud) = object
                .get_mut("tuyaCloudStatus")
                .and_then(Value::as_object_mut)
            {
                cloud.remove("clientIdSet");
            }
        }
    }
    Json(value)
}

pub(crate) async fn get_logs(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
) -> Json<Value> {
    let limit = query
        .get("limit")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(120)
        .clamp(1, 500);
    let db = state.db.lock().await;
    let mut logs = Vec::new();
    if let Ok(mut stmt)=db.prepare("SELECT id,timestamp,level,module,device_id,message,traceparent FROM core_logs ORDER BY seq DESC LIMIT ?") {
        if let Ok(mapped)=stmt.query_map([limit], |r| Ok(json!({"id":r.get::<_,String>(0)?,"timestamp":r.get::<_,String>(1)?,"level":r.get::<_,String>(2)?,"module":r.get::<_,String>(3)?,"deviceId":r.get::<_,String>(4)?,"message":r.get::<_,String>(5)?,"traceparent":r.get::<_,String>(6)?}))) { for row in mapped.flatten() { logs.push(row); } }
    }
    Json(json!({"logs":logs}))
}

pub(crate) async fn admin_db(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
) -> Json<Value> {
    let allowed = [
        "mqtt_config",
        "cloud_mqtt_config",
        "tuya_cloud_config",
        "tuya_cloud_devices",
        "tuya_local_devices",
        "zigbee_config",
        "zigbee_devices",
        "core_logs",
    ];
    let requested = query.get("table").cloned().unwrap_or_default();
    let table = if requested.is_empty() {
        "core_logs".to_owned()
    } else {
        requested
    };
    if !allowed.contains(&table.as_str()) {
        return Json(
            json!({"dbPath":state.config.db_path,"sizeBytes":0,"tables":[],"activeTable":"","rows":[]}),
        );
    }
    let limit = query
        .get("limit")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(25)
        .clamp(1, 200);
    let db = state.db.lock().await;
    let mut tables = Vec::new();
    for name in allowed {
        let n = db
            .query_row(&format!("SELECT COUNT(*) FROM {name}"), [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap_or(0);
        tables.push(json!({"name":name,"rowCount":n}));
    }
    let mut rows = Vec::new();
    if let Ok(mut stmt) = db.prepare(&format!("SELECT * FROM {table} LIMIT {limit}")) {
        let columns: Vec<String> = stmt.column_names().map(|v| v.to_string()).collect();
        if let Ok(mut query_rows) = stmt.query([]) {
            while let Ok(Some(row)) = query_rows.next() {
                let mut item = serde_json::Map::new();
                for (idx, name) in columns.iter().enumerate() {
                    let value = match row.get_ref(idx) {
                        Ok(rusqlite::types::ValueRef::Null) => Value::Null,
                        Ok(rusqlite::types::ValueRef::Integer(v)) => json!(v),
                        Ok(rusqlite::types::ValueRef::Real(v)) => json!(v),
                        Ok(rusqlite::types::ValueRef::Text(v)) => {
                            String::from_utf8_lossy(v).into_owned().into()
                        }
                        Ok(rusqlite::types::ValueRef::Blob(v)) => {
                            format!("<{} bytes>", v.len()).into()
                        }
                        Err(_) => Value::Null,
                    };
                    let safe = if [
                        "username",
                        "password",
                        "client_secret",
                        "local_key",
                        "token",
                        "core_key",
                    ]
                    .contains(&name.as_str())
                    {
                        "[REDACTED]".into()
                    } else {
                        value
                    };
                    item.insert(name.clone(), safe);
                }
                crate::runtime::tuya_observation::sanitize_admin_row(&table, &mut item);
                rows.push(Value::Object(item));
            }
        }
    }
    Json(
        json!({"dbPath":state.config.db_path,"sizeBytes":std::fs::metadata(&state.config.db_path).map(|m|m.len()).unwrap_or(0),"tables":tables,"activeTable":table,"rows":rows}),
    )
}

pub(crate) async fn admin_console(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Response {
    let command = body
        .get("command")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if !safe_console_command(command) {
        return (StatusCode::BAD_REQUEST, Json(json!({"type":"about:blank","title":"Invalid console command","status":400,"detail":"Console commands accept words and numeric arguments only"}))).into_response();
    }
    let words = command.split_whitespace().collect::<Vec<_>>();
    let normalized = words
        .iter()
        .map(|word| word.to_ascii_lowercase())
        .collect::<Vec<_>>();
    let output: Result<String, String> = match normalized.first().map(String::as_str) {
        Some("help") | Some("?") => Ok("RuangKitCore Console (safe allowlisted commands):\n  status | health\n  logs [mod] [lvl] [n]\n  db tables | db read <table> [n]\n  mqtt status\n  cloud-mqtt status\n  tuya scan | tuya list | tuya cloud\n  z2m list | z2m permit [sec]".into()),
        Some("version") => Ok(format!("RuangKitCore v{}", env!("CARGO_PKG_VERSION"))),
        Some("status") | Some("health") => serde_json::to_string_pretty(&collect_state(&state).await).map_err(|_| "Could not serialize Core status".into()),
        Some("logs") => console_logs(&state, words.get(1).copied().unwrap_or("all"), words.get(2).copied().unwrap_or("all"), words.get(3).and_then(|value| value.parse::<i64>().ok()).unwrap_or(25).clamp(1,200)).await,
        Some("db") if normalized.get(1).map(String::as_str).unwrap_or("tables") == "tables" => console_table_counts(&state).await,
        Some("db") if matches!(normalized.get(1).map(String::as_str), Some("read") | Some("dump")) => console_read_table(&state, words.get(2).copied().unwrap_or(""), words.get(3).and_then(|value|value.parse::<usize>().ok()).unwrap_or(20).clamp(1,100)).await,
        Some("mqtt") if normalized.get(1).map(String::as_str) == Some("status") => console_broker_status(&state, false).await,
        Some("cloud-mqtt") | Some("cloud") if normalized.get(1).map(String::as_str) == Some("status") => console_broker_status(&state, true).await,
        Some("tuya") if normalized.get(1).map(String::as_str) == Some("scan") => {
            let subnet = std::env::var("TUYA_LAN_SUBNET").unwrap_or_else(|_| "192.168.1.0/24".into());
            discover_devices(&subnet).await.map(|devices| format!("Discovered {} LAN device(s):\n{}", devices.len(), serde_json::to_string_pretty(&devices).unwrap_or_default())).map_err(str::to_owned)
        }
        Some("tuya") if matches!(normalized.get(1).map(String::as_str), None | Some("list")) => console_read_table(&state, "tuya_local_devices", 100).await,
        Some("tuya") if normalized.get(1).map(String::as_str) == Some("cloud") => console_read_table(&state, "tuya_cloud_devices", 100).await,
        Some("z2m") | Some("zigbee") if matches!(normalized.get(1).map(String::as_str), None | Some("list")) => console_read_table(&state, "zigbee_devices", 100).await,
        Some("z2m") | Some("zigbee") if normalized.get(1).map(String::as_str) == Some("permit") => {
            let seconds=words.get(2).and_then(|value|value.parse::<i64>().ok()).unwrap_or(60).clamp(1,254);
            match zigbee_base_topic(&state).await { Ok(base)=>publish_configured_mqtt(&state,true,&format!("{base}/bridge/request/permit_join"),json!({"time":seconds})).await.map(|_|format!("Zigbee permit_join opened for {seconds}s")), Err(error)=>Err(error) }
        }
        _ => Err("Command is not implemented or allowlisted".into()),
    };
    let output = match output {
        Ok(output) => output,
        Err(message) => return (StatusCode::NOT_IMPLEMENTED, Json(json!({"type":"about:blank","title":"Unsupported console command","status":501,"detail":message,"command":command}))).into_response(),
    };
    let db = state.db.lock().await;
    if insert_core_log(&db, "console", "", command).is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"type":"about:blank","title":"Database error","status":500,"detail":"Could not persist console audit log"}))).into_response();
    }
    Json(json!({"command":command,"output":output,"exitCode":0,"timestamp":now_iso(),"traceId":""}))
        .into_response()
}

fn safe_console_command(command: &str) -> bool {
    !command.is_empty()
        && command.len() <= 512
        && command.chars().all(|character| {
            character.is_ascii_alphanumeric()
                || character.is_ascii_whitespace()
                || matches!(character, '_' | '-' | '?')
        })
}

async fn console_logs(
    state: &AppState,
    module: &str,
    level: &str,
    limit: i64,
) -> Result<String, String> {
    let db = state.db.lock().await;
    let mut statement=db.prepare("SELECT timestamp,level,module,device_id,message FROM core_logs WHERE (?1='all' OR module=?1) AND (?2='all' OR level=?2) ORDER BY seq DESC LIMIT ?3").map_err(|_|"Could not query Core logs".to_owned())?;
    let rows = statement
        .query_map(rusqlite::params![module, level, limit], |row| {
            Ok(format!(
                "{} [{} / {}] ({}) {}",
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?
            ))
        })
        .map_err(|_| "Could not query Core logs".to_owned())?;
    let output = rows
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| "Could not read Core logs".to_owned())?;
    Ok(if output.is_empty() {
        "(no matching logs)".into()
    } else {
        output.join("\n")
    })
}

async fn console_table_counts(state: &AppState) -> Result<String, String> {
    let db = state.db.lock().await;
    let tables = [
        "mqtt_config",
        "cloud_mqtt_config",
        "tuya_cloud_config",
        "tuya_cloud_devices",
        "tuya_local_devices",
        "zigbee_config",
        "zigbee_devices",
        "core_logs",
    ];
    tables
        .iter()
        .map(|table| {
            db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get::<_, i64>(0)
            })
            .map(|count| format!("{table}: {count}"))
        })
        .collect::<rusqlite::Result<Vec<_>>>()
        .map(|rows| rows.join("\n"))
        .map_err(|_| "Could not list database tables".into())
}

async fn console_read_table(state: &AppState, table: &str, limit: usize) -> Result<String, String> {
    let allowed = [
        "mqtt_config",
        "cloud_mqtt_config",
        "tuya_cloud_config",
        "tuya_cloud_devices",
        "tuya_local_devices",
        "zigbee_config",
        "zigbee_devices",
        "core_logs",
    ];
    if !allowed.contains(&table) {
        return Err("Database table is not allowlisted".into());
    }
    let db = state.db.lock().await;
    let mut statement = db
        .prepare(&format!("SELECT * FROM {table} LIMIT {limit}"))
        .map_err(|_| "Could not read database table".to_owned())?;
    let names = statement
        .column_names()
        .map(|name| name.to_string())
        .collect::<Vec<_>>();
    let mut rows = statement
        .query([])
        .map_err(|_| "Could not read database table".to_owned())?;
    let mut result = Vec::new();
    while let Some(row) = rows
        .next()
        .map_err(|_| "Could not read database row".to_owned())?
    {
        let mut item = serde_json::Map::new();
        for (index, name) in names.iter().enumerate() {
            let value = match row
                .get_ref(index)
                .map_err(|_| "Could not read database value".to_owned())?
            {
                rusqlite::types::ValueRef::Null => Value::Null,
                rusqlite::types::ValueRef::Integer(value) => json!(value),
                rusqlite::types::ValueRef::Real(value) => json!(value),
                rusqlite::types::ValueRef::Text(value) => {
                    String::from_utf8_lossy(value).into_owned().into()
                }
                rusqlite::types::ValueRef::Blob(value) => format!("<{} bytes>", value.len()).into(),
            };
            item.insert(
                name.clone(),
                if [
                    "username",
                    "password",
                    "client_secret",
                    "local_key",
                    "token",
                    "core_key",
                ]
                .contains(&name.as_str())
                {
                    json!("[REDACTED]")
                } else {
                    value
                },
            );
        }
        crate::runtime::tuya_observation::sanitize_admin_row(table, &mut item);
        result.push(Value::Object(item));
    }
    serde_json::to_string_pretty(&result).map_err(|_| "Could not serialize database rows".into())
}

async fn console_broker_status(state: &AppState, cloud: bool) -> Result<String, String> {
    let table = if cloud {
        "cloud_mqtt_config"
    } else {
        "mqtt_config"
    };
    let key = if cloud { "cloud_mqtt" } else { "mqtt" };
    let status = if cloud {
        if state.cloud_mqtt.lock().await.is_some() {
            "connected"
        } else {
            "disconnected"
        }
        .to_owned()
    } else {
        state
            .local_status
            .lock()
            .await
            .get(key)
            .cloned()
            .unwrap_or_else(|| "disconnected".into())
    };
    let db = state.db.lock().await;
    db.query_row(
        &format!("SELECT broker_url FROM {table} WHERE id='default'"),
        [],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map(|url| format!("status={status} broker={}", url.unwrap_or_default()))
    .map_err(|_| "Could not read broker status".into())
}

#[cfg(test)]
#[path = "../../test/api/state.rs"]
mod tests;
