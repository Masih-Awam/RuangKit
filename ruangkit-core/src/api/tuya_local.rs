use crate::AppState;
use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};

use super::util::{now_iso, problem};

use super::tuya::valid_tuya_device_id;
pub(crate) async fn connect(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    if body
        .get("deviceId")
        .and_then(Value::as_str)
        .is_some_and(|device_id| !valid_tuya_device_id(device_id))
    {
        return problem(
            StatusCode::BAD_REQUEST,
            "Invalid Tuya request",
            "Invalid Tuya device ID",
            "",
        );
    }
    let Some(ip) = body.get("ip").and_then(Value::as_str) else {
        return problem(
            StatusCode::BAD_REQUEST,
            "Invalid Tuya request",
            "Tuya LAN IP is required",
            "",
        );
    };
    let raw_device_id = body.get("deviceId").and_then(Value::as_str);
    let key_text = match resolve_tuya_local_key(
        &state,
        raw_device_id,
        body.get("localKey").and_then(Value::as_str),
    )
    .await
    {
        Ok(key) => key,
        Err((status, title, detail)) => return problem(status, title, detail, ""),
    };
    let version_candidates =
        match resolve_version_candidates(body.get("version").and_then(Value::as_str).unwrap_or(""))
        {
            Ok(versions) => versions,
            Err(_) => {
                return problem(
                    StatusCode::BAD_REQUEST,
                    "Invalid Tuya request",
                    "Unsupported Tuya protocol version",
                    "",
                )
            }
        };
    if crate::tuya_local::validate_target(ip).is_err() {
        return problem(
            StatusCode::BAD_REQUEST,
            "Invalid Tuya target",
            "Tuya device IP must be an RFC1918 or IPv6 ULA address",
            "",
        );
    }
    let local_key = decode_tuya_local_key(&key_text);
    let Some(local_key) = local_key else {
        return problem(
            StatusCode::BAD_REQUEST,
            "Invalid Tuya key",
            "Tuya local key must decode to exactly 16 bytes",
            "",
        );
    };
    let mut connected = None;
    for (version_label, version) in version_candidates {
        if let Ok(dps) = crate::tuya_local::query_dps(ip, local_key, version).await {
            connected = Some((version_label, version, dps));
            break;
        }
    }
    match connected {
        Some((resolved_version, version, dps)) => {
            let device_id = raw_device_id.unwrap_or(ip).to_owned();
            let encrypted_key = match state.secrets.encrypt(&key_text) {
                Ok(value) => value,
                Err(_) => {
                    return problem(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "Persistence failed",
                        "Could not protect Tuya local key",
                        "",
                    )
                }
            };
            let dps_json = serde_json::to_string(&dps).unwrap_or_else(|_| "{}".to_owned());
            let db = state.db.lock().await;
            if db.execute(
                "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,dp_index,dp_code,dps_json,online,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,1,?9) ON CONFLICT(device_id) DO UPDATE SET local_key=excluded.local_key,ip=excluded.ip,version=excluded.version,name=excluded.name,dp_index=excluded.dp_index,dp_code=excluded.dp_code,dps_json=excluded.dps_json,online=1,updated_at=excluded.updated_at",
                rusqlite::params![device_id, encrypted_key, ip, resolved_version, body.get("name").and_then(Value::as_str).unwrap_or(""), body.get("dpIndex").and_then(Value::as_i64).unwrap_or(1), body.get("dpCode").and_then(Value::as_str).unwrap_or(""), dps_json, now_iso()],
            ).is_err() {
                return problem(StatusCode::INTERNAL_SERVER_ERROR, "Persistence failed", "Could not persist Tuya local session", "");
            }
            drop(db);
            start_tuya_session(&state, device_id.clone(), ip.to_owned(), local_key, version).await;
            if let Some(sender) = state.telemetry.lock().await.clone() {
                let packet = json!({"kind":"tuya_local","deviceId":device_id,"dps":dps,"online":true,"receivedAtIso":now_iso()});
                let _ = sender
                    .send(format!("tuya_local:::{}:", device_id), packet)
                    .await;
            }
            super::util::resync_registry_and_emit(&state).await;
            (
                StatusCode::OK,
                Json(json!({"ok":true,"deviceId":device_id,"version":resolved_version,"dps":dps})),
            )
                .into_response()
        }
        None => problem(
            StatusCode::BAD_GATEWAY,
            "Tuya device unavailable",
            "Tuya device exchange failed",
            "",
        ),
    }
}

pub(crate) fn resolve_version_candidates(
    raw: &str,
) -> std::io::Result<Vec<(&'static str, crate::tuya::TuyaProtocolVersion)>> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("auto") {
        return Ok(vec![
            ("3.5", crate::tuya::TuyaProtocolVersion::V35),
            ("3.4", crate::tuya::TuyaProtocolVersion::V34),
            ("3.3", crate::tuya::TuyaProtocolVersion::V33),
        ]);
    }
    let version = crate::tuya_local::parse_version(trimmed)?;
    let label = match version {
        crate::tuya::TuyaProtocolVersion::V33 => "3.3",
        crate::tuya::TuyaProtocolVersion::V34 => "3.4",
        crate::tuya::TuyaProtocolVersion::V35 => "3.5",
    };
    Ok(vec![(label, version)])
}

pub(crate) fn lookup_encrypted_tuya_key(
    db: &rusqlite::Connection,
    device_id: &str,
) -> Result<Option<String>, rusqlite::Error> {
    match db.query_row(
        "SELECT local_key FROM tuya_cloud_devices WHERE id=?1 AND local_key!=''",
        [device_id],
        |row| row.get::<_, String>(0),
    ) {
        Ok(value) => return Ok(Some(value)),
        Err(rusqlite::Error::QueryReturnedNoRows) => {}
        Err(error) => return Err(error),
    }
    match db.query_row(
        "SELECT local_key FROM tuya_local_devices WHERE device_id=?1 AND local_key!=''",
        [device_id],
        |row| row.get::<_, String>(0),
    ) {
        Ok(value) => Ok(Some(value)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(error) => Err(error),
    }
}

async fn resolve_tuya_local_key(
    state: &AppState,
    device_id: Option<&str>,
    provided: Option<&str>,
) -> Result<String, (StatusCode, &'static str, &'static str)> {
    if let Some(key) = provided.filter(|value| !value.is_empty()) {
        return Ok(key.to_owned());
    }
    let Some(device_id) = device_id.filter(|value| !value.is_empty()) else {
        return Err((
            StatusCode::BAD_REQUEST,
            "Invalid Tuya request",
            "Tuya local key is required (provide localKey or sync device from Tuya Cloud first)",
        ));
    };
    let encrypted = {
        let db = state.db.lock().await;
        lookup_encrypted_tuya_key(&db, device_id).map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Persistence failed",
                "Could not load saved Tuya local key",
            )
        })?
    };
    let Some(encrypted) = encrypted else {
        return Err((
            StatusCode::BAD_REQUEST,
            "Invalid Tuya request",
            "Tuya local key is required (provide localKey or sync device from Tuya Cloud first)",
        ));
    };
    state.secrets.decrypt(&encrypted).map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Persistence failed",
            "Saved Tuya key cannot be decrypted",
        )
    })
}

pub(crate) async fn start_tuya_session(
    state: &AppState,
    device_id: String,
    ip: String,
    local_key: [u8; 16],
    version: crate::tuya::TuyaProtocolVersion,
) {
    let stop = tokio_util::sync::CancellationToken::new();
    if let Some(previous) = state
        .tuya_sessions
        .lock()
        .await
        .insert(device_id.clone(), stop.clone())
    {
        previous.cancel();
    }
    let telemetry = state.telemetry.clone();
    tokio::spawn(async move {
        let mut key = local_key;
        loop {
            tokio::select! {
                _ = stop.cancelled() => break,
                _ = tokio::time::sleep(std::time::Duration::from_secs(15)) => {
                    if let Ok(dps) = crate::tuya_local::query_dps(&ip, key, version).await {
                        if let Some(sender) = telemetry.lock().await.clone() {
                            let packet = json!({"kind":"tuya_local","deviceId":device_id,"dps":dps,"online":true,"receivedAtIso":now_iso()});
                            let _ = sender.try_send(format!("tuya_local:::{}:", device_id), packet);
                        }
                    }
                }
            }
        }
        use zeroize::Zeroize;
        key.zeroize();
    });
}

pub(crate) async fn tuya_dps(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let Some(device_id) = body.get("deviceId").and_then(Value::as_str) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"deviceId is required"})),
        )
            .into_response();
    };
    let Some(dp_index) = body
        .get("dpIndex")
        .and_then(Value::as_u64)
        .filter(|index| *index > 0 && *index <= u32::MAX as u64)
    else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"dpIndex must be a positive integer"})),
        )
            .into_response();
    };
    let Some(value) = body.get("value").cloned() else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"value is required"})),
        )
            .into_response();
    };
    let saved = {
        let db = state.db.lock().await;
        db.query_row(
            "SELECT local_key,ip,version FROM tuya_local_devices WHERE device_id=?1",
            [device_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
    };
    let (encrypted_key, ip, version_text) = match saved {
        Ok(saved) => saved,
        Err(rusqlite::Error::QueryReturnedNoRows) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({"ok":false,"error":"Tuya device has no saved local session"})),
            )
                .into_response()
        }
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"ok":false,"error":"Could not load saved Tuya session"})),
            )
                .into_response()
        }
    };
    let key_text = match state.secrets.decrypt(&encrypted_key) {
        Ok(key) => key,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"ok":false,"error":"Saved Tuya key cannot be decrypted"})),
            )
                .into_response()
        }
    };
    let Some(key) = decode_tuya_local_key(&key_text) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"ok":false,"error":"Saved Tuya key is invalid"})),
        )
            .into_response();
    };
    let version = match crate::tuya_local::parse_version(&version_text) {
        Ok(version) => version,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"ok":false,"error":"Saved Tuya protocol version is invalid"})),
            )
                .into_response()
        }
    };
    match crate::tuya_local::set_dps(&ip, key, version, device_id, dp_index as u32, value.clone())
        .await
    {
        Ok(()) => {
            let mut dps = {
                let db = state.db.lock().await;
                db.query_row(
                    "SELECT dps_json FROM tuya_local_devices WHERE device_id=?1",
                    [device_id],
                    |row| row.get::<_, String>(0),
                )
                .ok()
                .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                .unwrap_or_else(|| json!({}))
            };
            if !dps.is_object() {
                dps = json!({});
            }
            if let Some(object) = dps.as_object_mut() {
                object.insert(dp_index.to_string(), value);
            }
            let serialized = dps.to_string();
            let persisted = {
                let db = state.db.lock().await;
                db.execute("UPDATE tuya_local_devices SET dps_json=?2,online=1,updated_at=?3 WHERE device_id=?1", rusqlite::params![device_id, serialized, now_iso()])
            };
            if persisted.is_err() {
                return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"ok":false,"error":"Command sent but could not persist Tuya device state"}))).into_response();
            }
            super::util::resync_registry_and_emit(&state).await;
            Json(json!({"ok":true,"deviceId":device_id,"dpIndex":dp_index})).into_response()
        }
        Err(_) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({"ok":false,"error":"Tuya device write failed"})),
        )
            .into_response(),
    }
}
pub(crate) async fn disconnect(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    if id.is_empty() || id.len() > 128 || id.contains(['/', '\\', '\0']) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Invalid Tuya device ID"})),
        )
            .into_response();
    }
    let cancelled = {
        let mut sessions = state.tuya_sessions.lock().await;
        cancel_tuya_session(&mut sessions, &id)
    };
    match cancelled {
        true => {
            let persisted = {
                let db = state.db.lock().await;
                db.execute(
                    "UPDATE tuya_local_devices SET online=0,updated_at=?2 WHERE device_id=?1",
                    rusqlite::params![id, now_iso()],
                )
            };
            if persisted.is_err() {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"ok":false,"error":"Could not persist Tuya disconnect"})),
                )
                    .into_response();
            }
            super::util::resync_registry_and_emit(&state).await;
            Json(json!({"ok":true,"deviceId":id})).into_response()
        }
        false => (
            StatusCode::NOT_FOUND,
            Json(json!({"ok":false,"error":"Tuya session not found"})),
        )
            .into_response(),
    }
}

fn cancel_tuya_session(
    sessions: &mut std::collections::HashMap<String, tokio_util::sync::CancellationToken>,
    id: &str,
) -> bool {
    if let Some(stop) = sessions.remove(id) {
        stop.cancel();
        true
    } else {
        false
    }
}

pub(crate) fn decode_tuya_local_key(value: &str) -> Option<[u8; 16]> {
    // Tuya's common local key is 16 literal UTF-8 bytes. Check it before
    // Base64, since a 16-character secret can also decode as 12 Base64 bytes.
    if value.len() == 16 && value.is_ascii() {
        return value.as_bytes().try_into().ok();
    }
    let decoded = if value.len() == 32 && value.bytes().all(|b| b.is_ascii_hexdigit()) {
        (0..16)
            .map(|index| u8::from_str_radix(&value[index * 2..index * 2 + 2], 16).ok())
            .collect::<Option<Vec<_>>>()?
    } else if let Ok(bytes) =
        base64::Engine::decode(&base64::engine::general_purpose::STANDARD, value)
    {
        bytes
    } else {
        value.as_bytes().to_vec()
    };
    decoded.try_into().ok()
}

#[cfg(test)]
#[path = "../../test/api/tuya_local.rs"]
mod tests;
