//! Shared command-dispatch error/deadline mapping helpers split from the
//! runtime command adapter to keep the composer module within line limits.

use crate::AppState;
use rk_application::DispatchFailure;
use rk_domain::{CanonicalEvent, CommandView};
use serde_json::json;
use serde_json::Value;
pub(crate) fn dispatch_deadline(expires_at: &str) -> tokio::time::Instant {
    let now = tokio::time::Instant::now();
    let remaining = chrono::DateTime::parse_from_rfc3339(expires_at)
        .ok()
        .map(|time| time.with_timezone(&chrono::Utc))
        .and_then(|expiry| (expiry - chrono::Utc::now()).to_std().ok())
        .unwrap_or_else(|| std::time::Duration::from_secs(5));
    now + remaining
        .min(std::time::Duration::from_secs(5))
        .max(std::time::Duration::from_millis(1))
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
    } else if error.retryable() || matches!(error, crate::tuya_cloud::TuyaCloudError::Region) {
        DispatchFailure::not_sent(code, stage, message)
    } else {
        DispatchFailure::rejected(code, stage, message)
    }
}

pub(crate) fn action_value_is_press(value: &Value) -> bool {
    value.as_str() == Some("press")
}

pub(crate) fn publish_failure(message: &str) -> DispatchFailure {
    let lower = message.to_ascii_lowercase();
    if lower.contains("not configured")
        || lower.contains("missing")
        || lower.contains("invalid")
        || lower.contains("decrypt")
    {
        DispatchFailure::not_sent("TUYA_COMMAND_NOT_SENT", "adapter_config", message)
    } else {
        DispatchFailure::unknown_outcome("TUYA_COMMAND_UNKNOWN_OUTCOME", "publish", message)
    }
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
