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
