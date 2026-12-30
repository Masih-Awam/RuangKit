use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use secrecy::SecretString;
use serde_json::{json, Value};

use super::cloud::{parse_tuya_commands, tuya_cloud_client};
use super::util::now_iso;

pub(crate) async fn tuya_cloud_configure(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Response {
    let region = body.get("region").and_then(Value::as_str).unwrap_or("sg");
    let client_id = body
        .get("clientId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let client_secret = body
        .get("clientSecret")
        .and_then(Value::as_str)
        .unwrap_or("");
    if client_id.is_empty() || client_secret.is_empty() {
        return (StatusCode::BAD_REQUEST, Json(
            json!({"ok":false,"devices":[],"error":"Tuya Access ID and Secret are required","tuyaCloudStatus":{"cloudStatus":"needs_credentials","region":region,"pulsarStatus":"disconnected","clientIdSet":false}}),
        )).into_response();
    }
    if crate::tuya_cloud::TuyaCloudClient::new(
        region,
        client_id.to_owned(),
        SecretString::new(client_secret.to_owned().into()),
    )
    .is_err()
    {
        return (StatusCode::BAD_REQUEST, Json(
            json!({"ok":false,"devices":[],"error":"Unsupported Tuya region","tuyaCloudStatus":{"cloudStatus":"error","region":region,"pulsarStatus":"disconnected","clientIdSet":false}}),
        )).into_response();
    }
    let encrypted_secret = match state.secrets.encrypt(client_secret) {
        Ok(secret) => secret,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"ok":false,"error":"Could not protect Tuya credentials"})),
            )
                .into_response()
        }
    };
    let db = state.db.lock().await;
    if db.execute("INSERT INTO tuya_cloud_config(id,region,client_id,client_secret,uid,updated_at) VALUES('default',?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET region=excluded.region,client_id=excluded.client_id,client_secret=excluded.client_secret,uid=excluded.uid,updated_at=excluded.updated_at",rusqlite::params![region,client_id,encrypted_secret,body.get("uid").and_then(Value::as_str).unwrap_or(""),now_iso()]).is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"ok":false,"error":"Could not persist Tuya Cloud configuration"}))).into_response();
    }
    Json(
        json!({"ok":true,"devices":[],"tuyaCloudStatus":{"cloudStatus":"configured","region":region,"pulsarStatus":"disconnected","clientIdSet":true}}),
    ).into_response()
}
pub(crate) async fn tuya_cloud_sync(State(state): State<AppState>) -> Response {
    let (client, uid, region) = match tuya_cloud_client(&state).await {
        Ok(value) => value,
        Err(error) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"ok":false,"error":error})),
            )
                .into_response()
        }
    };
    let devices = match client
        .sync_devices(if uid.is_empty() { None } else { Some(&uid) })
        .await
    {
        Ok(devices) => devices,
        Err(_) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({"ok":false,"error":"Tuya Cloud sync failed"})),
            )
                .into_response()
        }
    };
    let now = now_iso();
    let db = state.db.lock().await;
    for device in &devices {
        let status = serde_json::to_string(&device.status).unwrap_or_else(|_| "[]".into());
        let encrypted_key =
            if device.local_key().is_empty() {
                String::new()
            } else {
                match state.secrets.encrypt(device.local_key()) {
                    Ok(value) => value,
                    Err(_) => return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({"ok":false,"error":"Could not protect Tuya device local key"})),
                    )
                        .into_response(),
                }
            };
        if db.execute("INSERT INTO tuya_cloud_devices(id,name,category,product_name,online,ip,status_json,local_key,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9) ON CONFLICT(id) DO UPDATE SET name=excluded.name,category=excluded.category,product_name=excluded.product_name,online=excluded.online,ip=excluded.ip,status_json=excluded.status_json,local_key=CASE WHEN excluded.local_key!='' THEN excluded.local_key ELSE tuya_cloud_devices.local_key END,updated_at=excluded.updated_at", rusqlite::params![device.id,device.name,device.category,device.product_name,device.online as i64,device.ip,status,encrypted_key,now]).is_err() {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"ok":false,"error":"Could not persist Tuya Cloud devices"}))).into_response();
        }
    }
    drop(db);
    if let Some(sender) = state.telemetry.lock().await.clone() {
        for device in &devices {
            let metrics: serde_json::Map<String, Value> = device
                .status
                .iter()
                .map(|status| (status.code.clone(), status.value.clone()))
                .collect();
            let packet = json!({"kind":"tuya_conn","deviceId":device.id,"metrics":metrics,"online":device.online,"receivedAtIso":now});
            let _ = sender.try_send(format!("tuya_conn::{}:", device.id), packet);
        }
    }
    super::util::resync_registry_and_emit(&state).await;
    Json(json!({"ok":true,"devices":devices,"tuyaCloudStatus":{"cloudStatus":"connected","region":region,"pulsarStatus":"disconnected","clientIdSet":true}})).into_response()
}
pub(crate) async fn tuya_cloud_command(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Response {
    let device_id = body.get("deviceId").and_then(Value::as_str).unwrap_or("");
    let commands = body.get("commands").and_then(Value::as_array);
    if device_id.is_empty() || commands.is_none_or(|list| list.is_empty() || list.len() > 128) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Device ID and 1-128 commands are required"})),
        )
            .into_response();
    }
    let commands: Vec<crate::tuya_cloud::TuyaCloudCommand> =
        match parse_tuya_commands(&Value::Array(commands.cloned().unwrap_or_default())) {
            Ok(commands) => commands,
            Err(_) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"ok":false,"error":"Invalid Tuya commands"})),
                )
                    .into_response()
            }
        };
    let (client, _, _) = match tuya_cloud_client(&state).await {
        Ok(value) => value,
        Err(error) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"ok":false,"error":error})),
            )
                .into_response()
        }
    };
    match client.send_commands(device_id, &commands).await {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(_) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({"ok":false,"error":"Tuya Cloud command failed"})),
        )
            .into_response(),
    }
}
