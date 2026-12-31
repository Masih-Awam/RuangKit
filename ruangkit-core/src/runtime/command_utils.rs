//! Shared command-dispatch error/deadline mapping helpers split from the
//! runtime command adapter to keep the composer module within line limits.

use crate::AppState;
use rk_application::DispatchFailure;
use rk_domain::{CanonicalEvent, CommandView};
use serde_json::json;
use serde_json::Value;
pub(crate) fn dispatch_deadline(expires_at: &str) -> Result<tokio::time::Instant, DispatchFailure> {
    let now = tokio::time::Instant::now();
    if expires_at.trim().is_empty() {
        return Ok(now + std::time::Duration::from_secs(5));
    }
    let expiry = chrono::DateTime::parse_from_rfc3339(expires_at)
        .map(|time| time.with_timezone(&chrono::Utc))
        .map_err(|_| {
            DispatchFailure::not_sent(
                "TUYA_INVALID_DEADLINE",
                "expiry",
                "Command execution deadline is not valid RFC 3339",
            )
        })?;
    let remaining = (expiry - chrono::Utc::now()).to_std().map_err(|_| {
        DispatchFailure::not_sent(
            "TUYA_COMMAND_EXPIRED",
            "expiry",
            "Command execution deadline elapsed before adapter admission",
        )
    })?;
    if remaining.is_zero() {
        return Err(DispatchFailure::not_sent(
            "TUYA_COMMAND_EXPIRED",
            "expiry",
            "Command execution deadline elapsed before adapter admission",
        ));
    }
    Ok(now + remaining.min(std::time::Duration::from_secs(5)))
}

pub(crate) fn local_failure(error: crate::tuya_local_error::TuyaLocalError) -> DispatchFailure {
    if error.write_may_be_sent {
        return DispatchFailure::unknown_outcome(
            error.code_str(),
            error.stage,
            error.detail.clone(),
        );
    }
    match error.code {
        crate::tuya_local_error::TuyaLocalErrorCode::ProtocolError
        | crate::tuya_local_error::TuyaLocalErrorCode::AuthFailed
        | crate::tuya_local_error::TuyaLocalErrorCode::UnsupportedVersion
        | crate::tuya_local_error::TuyaLocalErrorCode::IrUnsupportedProfile => {
            DispatchFailure::rejected(error.code_str(), error.stage, error.detail.clone())
        }
        _ => DispatchFailure::not_sent(error.code_str(), error.stage, error.detail.clone()),
    }
}

pub(crate) fn cloud_failure(error: crate::tuya_cloud::TuyaCloudError) -> DispatchFailure {
    let code = error.code();
    let stage = error.stage();
    let message = error.safe_message();
    if error.write_may_be_sent() {
        DispatchFailure::unknown_outcome(code, stage, message)
    } else if error.retryable()
        || matches!(
            error,
            crate::tuya_cloud::TuyaCloudError::Region
                | crate::tuya_cloud::TuyaCloudError::PolicyBlocked(_)
        )
    {
        DispatchFailure::not_sent(code, stage, message)
    } else {
        DispatchFailure::rejected(code, stage, message)
    }
}

pub(crate) fn action_value_is_press(value: &Value) -> bool {
    value.as_str() == Some("press")
}

pub(crate) fn publish_failure(error: &crate::runtime::adapters::PublishFailure) -> DispatchFailure {
    if error.unknown {
        DispatchFailure::unknown_outcome(error.code, error.stage, error.message.clone())
    } else {
        DispatchFailure::not_sent(error.code, error.stage, error.message.clone())
    }
}

pub(crate) async fn lock_cloud_config(state: &AppState) -> tokio::sync::OwnedMutexGuard<()> {
    state
        .command_locks
        .lock_for("tuya-cloud-config")
        .lock_owned()
        .await
}

pub(crate) fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub(crate) fn command_event(state: &AppState, command: &CommandView) -> CanonicalEvent {
    CanonicalEvent {
        event_type: "command_updated".to_owned(),
        core_id: state.core_id.clone(),
        device_id: command.device_id.clone(),
        payload: json!({
            "id": command.id,
            "requestId": command.request_id,
            "status": command.status.as_str(),
            "capability": command.capability,
            "error": command.error,
            "errorCode": command.error_code,
            "errorStage": command.error_stage,
            "errorKind": command.error_kind,
            "principal": command.principal,
        }),
        timestamp: now_iso(),
    }
}
