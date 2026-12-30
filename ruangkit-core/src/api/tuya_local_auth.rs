//! Enrollment identity and explicit local-key resolution helpers for Tuya Local.
use crate::api::util::problem_typed;
use crate::diagnostics::sanitize_identifier;
use crate::AppState;
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};

use super::tuya::valid_tuya_device_id;

#[derive(Debug)]
pub(crate) struct ApiFailure {
    pub status: StatusCode,
    pub title: &'static str,
    pub detail: String,
    pub code: &'static str,
    pub stage: &'static str,
    pub retryable: bool,
}

impl ApiFailure {
    pub(crate) fn new(
        status: StatusCode,
        title: &'static str,
        code: &'static str,
        stage: &'static str,
        detail: impl Into<String>,
        retryable: bool,
    ) -> Self {
        Self {
            status,
            title,
            detail: detail.into(),
            code,
            stage,
            retryable,
        }
    }
}

pub(crate) fn invalid(detail: impl Into<String>) -> ApiFailure {
    ApiFailure::new(
        StatusCode::BAD_REQUEST,
        "Invalid Tuya request",
        "TUYA_INVALID_REQUEST",
        "validate",
        detail,
        false,
    )
}

pub(crate) fn masked(value: &str) -> String {
    let prefix: String = value.chars().take(4).collect();
    if value.chars().count() <= 4 {
        "native:****".into()
    } else {
        format!("native:{prefix}****")
    }
}

pub(crate) fn legacy_problem(failure: &ApiFailure, trace: &str) -> Response {
    problem_typed(
        failure.status,
        failure.title,
        &failure.detail,
        trace,
        failure.code,
        failure.stage,
        failure.retryable,
    )
}

pub(crate) fn legacy_dps_failure(
    status: StatusCode,
    failure: &ApiFailure,
    trace: &str,
) -> Response {
    (
        status,
        Json(json!({
            "ok": false,
            "error": failure.detail,
            "errorCode": sanitize_identifier(failure.code),
            "stage": sanitize_identifier(failure.stage),
            "retryable": failure.retryable,
            "traceId": trace.get(3..11).unwrap_or("--------"),
        })),
    )
        .into_response()
}

pub(crate) async fn local_row(
    state: &AppState,
    device_id: &str,
) -> Result<Option<(String, String, String, i64, String)>, ApiFailure> {
    let db = state.db.lock().await;
    db.query_row(
        "SELECT local_key,ip,version,enabled,ir_profile FROM tuya_local_devices WHERE device_id=?1",
        [device_id],
        |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        },
    )
    .optional()
    .map_err(|_| {
        ApiFailure::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Persistence failed",
            "TUYA_STORAGE_ERROR",
            "load",
            "Could not load Tuya Local enrollment",
            true,
        )
    })
}

pub(crate) fn validate_name(
    value: Option<&str>,
    field: &str,
) -> Result<Option<String>, ApiFailure> {
    match value {
        None => Ok(None),
        Some(value) if value.len() <= 128 && !value.chars().any(char::is_control) => {
            Ok(Some(value.to_owned()))
        }
        _ => Err(invalid(format!("Invalid {field}"))),
    }
}

pub(crate) async fn resolve_enrollment_identity(
    state: &AppState,
    body: &Value,
) -> Result<String, ApiFailure> {
    let ip = body
        .get("ip")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| invalid("Tuya LAN IP is required"))?;
    if let Some(raw) = body.get("deviceId").and_then(Value::as_str) {
        if raw.trim().is_empty() || !valid_tuya_device_id(raw) {
            return Err(invalid("Invalid Tuya device ID"));
        }
        return Ok(raw.to_owned());
    }
    // Legacy IP-as-native-ID records are preserved, never silently re-keyed.
    // New enrollment requires an explicit stable native ID.
    let db = state.db.lock().await;
    let legacy: Option<String> = db
        .query_row(
            "SELECT device_id FROM tuya_local_devices WHERE device_id=?1 AND ip=?1",
            [ip],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    match legacy {
        Some(id) => Ok(id),
        None => Err(invalid(
            "deviceId is required for new Local enrollment; existing IP-only legacy records keep their original ID via explicit reconciliation",
        )),
    }
}

pub(crate) async fn resolve_local_key(
    state: &AppState,
    device_id: &str,
    body: &Value,
) -> Result<String, ApiFailure> {
    if let Some(provided) = body
        .get("localKey")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    {
        if crate::tuya_local::decode_local_key(provided).is_none() {
            return Err(invalid("Tuya local key must decode to exactly 16 bytes"));
        }
        return Ok(provided.to_owned());
    }
    let existing = local_row(state, device_id).await?;
    let import_cloud = body
        .get("importCloudKey")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || body.get("importCloudKey").and_then(Value::as_str) == Some("true");
    if import_cloud {
        let encrypted_cloud = {
            let db = state.db.lock().await;
            crate::registry::lookup_cloud_encrypted_key(&db, device_id).map_err(|_| {
                ApiFailure::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Persistence failed",
                    "TUYA_STORAGE_ERROR",
                    "import_cloud_key",
                    "Could not load Cloud inventory key",
                    true,
                )
            })?
        };
        let Some(encrypted_cloud) = encrypted_cloud else {
            return Err(ApiFailure::new(
                StatusCode::BAD_REQUEST,
                "Tuya Cloud key unavailable",
                "TUYA_CLOUD_KEY_NOT_FOUND",
                "import_cloud_key",
                "No encrypted Cloud inventory key exists for this exact native ID; sync Cloud first or provide --local-key-file",
                false,
            ));
        };
        let plaintext = state.secrets.decrypt(&encrypted_cloud).map_err(|_| {
            ApiFailure::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Persistence failed",
                "TUYA_STORAGE_ERROR",
                "import_cloud_key",
                "Stored Cloud inventory key cannot be decrypted",
                false,
            )
        })?;
        if crate::tuya_local::decode_local_key(&plaintext).is_none() {
            return Err(invalid("Cloud inventory key is not a valid Tuya local key"));
        }
        if let Some((encrypted_local, ..)) = existing {
            let local_plain = state.secrets.decrypt(&encrypted_local).map_err(|_| {
                ApiFailure::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Persistence failed",
                    "TUYA_STORAGE_ERROR",
                    "load_local_key",
                    "Saved Tuya Local key cannot be decrypted",
                    false,
                )
            })?;
            if local_plain != plaintext {
                return Err(ApiFailure::new(
                    StatusCode::CONFLICT,
                    "Tuya Local key conflict",
                    "TUYA_LOCAL_KEY_CONFLICT",
                    "import_cloud_key",
                    "Local key is already configured with a different value; pass localKey explicitly for an intentional rotation",
                    false,
                ));
            }
        }
        return Ok(plaintext);
    }
    let Some((encrypted, ..)) = existing else {
        return Err(ApiFailure::new(
            StatusCode::BAD_REQUEST,
            "Tuya local key required",
            "TUYA_LOCAL_KEY_MISSING",
            "resolve_key",
            "Tuya Local requires an explicit key (localKey, protected file/stdin) or an explicit importCloudKey from an already synced encrypted Cloud inventory; implicit Cloud fallback is intentionally removed",
            false,
        ));
    };
    let plaintext = state.secrets.decrypt(&encrypted).map_err(|_| {
        ApiFailure::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Persistence failed",
            "TUYA_STORAGE_ERROR",
            "load_local_key",
            "Saved Tuya Local key cannot be decrypted",
            false,
        )
    })?;
    if crate::tuya_local::decode_local_key(&plaintext).is_none() {
        return Err(invalid("Saved Tuya Local key is invalid"));
    }
    Ok(plaintext)
}

#[derive(Clone, Debug)]
pub(crate) struct PreviousLocal {
    pub(crate) device_id: String,
    pub(crate) local_key: String,
    pub(crate) ip: String,
    pub(crate) version: String,
    pub(crate) name: String,
    pub(crate) dp_index: i64,
    pub(crate) dp_code: String,
    pub(crate) dps_json: String,
    pub(crate) online: i64,
    pub(crate) enabled: i64,
    pub(crate) connection_state: String,
    pub(crate) last_success_at: Option<String>,
    pub(crate) last_failure_at: Option<String>,
    pub(crate) last_error_code: Option<String>,
    pub(crate) product_key: String,
    pub(crate) product_id: String,
    pub(crate) firmware: String,
    pub(crate) profile_id: String,
    pub(crate) ir_profile: String,
    pub(crate) updated_at: String,
}

pub(crate) fn load_previous_local(
    db: &rusqlite::Connection,
    device_id: &str,
) -> Result<Option<PreviousLocal>, String> {
    db.query_row(
        "SELECT device_id,local_key,ip,version,name,dp_index,dp_code,dps_json,online,enabled,connection_state,last_success_at,last_failure_at,last_error_code,product_key,product_id,firmware,profile_id,ir_profile,updated_at FROM tuya_local_devices WHERE device_id=?1",
        [device_id],
        |row| {
            Ok(PreviousLocal {
                device_id: row.get(0)?,
                local_key: row.get(1)?,
                ip: row.get(2)?,
                version: row.get(3)?,
                name: row.get(4)?,
                dp_index: row.get(5)?,
                dp_code: row.get(6)?,
                dps_json: row.get(7)?,
                online: row.get(8)?,
                enabled: row.get(9)?,
                connection_state: row.get(10)?,
                last_success_at: row.get(11)?,
                last_failure_at: row.get(12)?,
                last_error_code: row.get(13)?,
                product_key: row.get(14)?,
                product_id: row.get(15)?,
                firmware: row.get(16)?,
                profile_id: row.get(17)?,
                ir_profile: row.get(18)?,
                updated_at: row.get(19)?,
            })
        },
    )
    .optional()
    .map_err(|error| error.to_string())
}

pub(crate) fn restore_previous_local(
    db: &rusqlite::Connection,
    previous: Option<&PreviousLocal>,
    device_id: &str,
) -> Result<(), String> {
    match previous {
        Some(prev) => {
            db.execute(
                "INSERT OR REPLACE INTO tuya_local_devices(device_id,local_key,ip,version,name,dp_index,dp_code,dps_json,online,enabled,connection_state,last_success_at,last_failure_at,last_error_code,product_key,product_id,firmware,profile_id,ir_profile,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20)",
                rusqlite::params![
                    prev.device_id,
                    prev.local_key,
                    prev.ip,
                    prev.version,
                    prev.name,
                    prev.dp_index,
                    prev.dp_code,
                    prev.dps_json,
                    prev.online,
                    prev.enabled,
                    prev.connection_state,
                    prev.last_success_at,
                    prev.last_failure_at,
                    prev.last_error_code,
                    prev.product_key,
                    prev.product_id,
                    prev.firmware,
                    prev.profile_id,
                    prev.ir_profile,
                    prev.updated_at,
                ],
            )
            .map_err(|error| error.to_string())?;
        }
        None => {
            db.execute(
                "DELETE FROM tuya_local_devices WHERE device_id=?1",
                [device_id],
            )
            .map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

pub(crate) fn filter_visible_dps(profile: &str, dps: &Value) -> Value {
    let Some(map) = dps.as_object() else {
        return Value::Object(Default::default());
    };
    Value::Object(crate::runtime::tuya_observation::filter_local_dps(
        profile, map,
    ))
}
