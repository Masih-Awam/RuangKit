//! Typed Cloud failure mapping used by manual-only policy and API handlers.

use crate::tuya_cloud::TuyaCloudError;
use time::{Duration as TimeDuration, OffsetDateTime};

#[derive(Clone, Debug)]
pub(crate) struct CloudFailure {
    pub status: u16,
    pub title: &'static str,
    pub code: &'static str,
    pub detail: String,
    pub stage: &'static str,
    pub retryable: bool,
    pub retry_after_seconds: Option<u64>,
    pub next_allowed_at: Option<String>,
}

impl CloudFailure {
    pub(crate) fn new(
        status: u16,
        title: &'static str,
        code: &'static str,
        detail: impl Into<String>,
        stage: &'static str,
        retryable: bool,
    ) -> Self {
        Self {
            status,
            title,
            code,
            detail: detail.into(),
            stage,
            retryable,
            retry_after_seconds: None,
            next_allowed_at: None,
        }
    }

    pub(crate) fn cancelled() -> Self {
        Self::new(
            503,
            "Request cancelled",
            "TUYA_CLOUD_REQUEST_CANCELLED",
            "Cloud operation was cancelled before completion",
            "policy",
            true,
        )
    }

    pub(crate) fn from_tuya(error: &TuyaCloudError) -> Self {
        let mut failure = match error {
            TuyaCloudError::RateLimited { retry_after_secs } => {
                let mut value = Self::new(
                    429,
                    "Tuya Cloud rate limited",
                    error.code(),
                    error.safe_message(),
                    error.stage(),
                    true,
                );
                value.retry_after_seconds = *retry_after_secs;
                value.next_allowed_at = retry_after_secs.map(|seconds| {
                    crate::time_util::format_iso_millis(
                        OffsetDateTime::now_utc() + TimeDuration::seconds(seconds as i64),
                    )
                });
                value
            }
            TuyaCloudError::PolicyBlocked(code) => Self::new(
                429,
                "Tuya Cloud request blocked",
                code,
                "Local Cloud request policy blocked this action; no vendor request was sent",
                "policy",
                true,
            ),
            TuyaCloudError::Api { classification, .. } => match *classification {
                "permission_denied" => Self::new(
                    403,
                    "Tuya Cloud permission denied",
                    error.code(),
                    error.safe_message(),
                    error.stage(),
                    false,
                ),
                "subscription_expired" => Self::new(
                    429,
                    "Tuya Cloud allowance unavailable",
                    error.code(),
                    error.safe_message(),
                    error.stage(),
                    false,
                ),
                "auth_failed" => Self::new(
                    502,
                    "Tuya Cloud authentication failed",
                    error.code(),
                    error.safe_message(),
                    error.stage(),
                    false,
                ),
                _ => Self::new(
                    502,
                    "Tuya Cloud request failed",
                    error.code(),
                    error.safe_message(),
                    error.stage(),
                    error.retryable(),
                ),
            },
            TuyaCloudError::Transport => Self::new(
                503,
                "Tuya Cloud unreachable",
                error.code(),
                error.safe_message(),
                error.stage(),
                true,
            ),
            TuyaCloudError::Status => Self::new(
                502,
                "Tuya Cloud rejected request",
                error.code(),
                error.safe_message(),
                error.stage(),
                false,
            ),
            TuyaCloudError::Response => Self::new(
                502,
                "Tuya Cloud response invalid",
                error.code(),
                error.safe_message(),
                error.stage(),
                false,
            ),
            TuyaCloudError::Region => Self::new(
                409,
                "Tuya Cloud configuration invalid",
                error.code(),
                error.safe_message(),
                error.stage(),
                false,
            ),
        };
        if failure.retry_after_seconds.is_none() {
            failure.retry_after_seconds = error.retry_after_secs();
        }
        failure
    }

    pub(crate) fn cooldown(next: OffsetDateTime) -> Self {
        let seconds = (next - OffsetDateTime::now_utc()).whole_seconds().max(1) as u64;
        let mut failure = Self::new(429, "Tuya Cloud refresh cooldown", "TUYA_CLOUD_REFRESH_COOLDOWN", "A manual refresh already ran recently; wait for the cooldown or use an explicit force action", "policy", true);
        failure.retry_after_seconds = Some(seconds);
        failure.next_allowed_at = Some(crate::time_util::format_iso_millis(next));
        failure
    }
}
