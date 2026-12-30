//! Typed, sanitized Tuya LAN errors shared by transport, session, discovery
//! and IR operations. Adapter errors never carry local keys, raw frames,
//! payloads or raw device identifiers in display output.

use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TuyaLocalErrorCode {
    LanUnreachable,
    LanTimeout,
    HandshakeFailed,
    AuthFailed,
    ProtocolError,
    UnsupportedVersion,
    LocalKeyMissing,
    DiscoveryBindFailed,
    IrLearnTimeout,
    IrSessionBusy,
    IrUnsupportedProfile,
    IrCleanupFailed,
    IrInvalidReport,
    SessionBusy,
    Backpressure,
    Cancelled,
    UnknownOutcome,
    StorageError,
    BindingConflict,
    InvalidRequest,
    Unknown,
}

impl TuyaLocalErrorCode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::LanUnreachable => "TUYA_LAN_UNREACHABLE",
            Self::LanTimeout => "TUYA_LAN_TIMEOUT",
            Self::HandshakeFailed => "TUYA_HANDSHAKE_FAILED",
            Self::AuthFailed => "TUYA_AUTH_FAILED",
            Self::ProtocolError => "TUYA_PROTOCOL_ERROR",
            Self::UnsupportedVersion => "TUYA_UNSUPPORTED_VERSION",
            Self::LocalKeyMissing => "TUYA_LOCAL_KEY_MISSING",
            Self::DiscoveryBindFailed => "TUYA_DISCOVERY_BIND_FAILED",
            Self::IrLearnTimeout => "TUYA_IR_LEARN_TIMEOUT",
            Self::IrSessionBusy => "TUYA_IR_SESSION_BUSY",
            Self::IrUnsupportedProfile => "TUYA_IR_UNSUPPORTED_PROFILE",
            Self::IrCleanupFailed => "TUYA_IR_CLEANUP_FAILED",
            Self::IrInvalidReport => "TUYA_IR_INVALID_REPORT",
            Self::SessionBusy => "TUYA_SESSION_BUSY",
            Self::Backpressure => "TUYA_BACKPRESSURE",
            Self::Cancelled => "TUYA_CANCELLED",
            Self::UnknownOutcome => "TUYA_UNKNOWN_OUTCOME",
            Self::StorageError => "TUYA_STORAGE_ERROR",
            Self::BindingConflict => "TUYA_BINDING_CONFLICT",
            Self::InvalidRequest => "TUYA_INVALID_REQUEST",
            Self::Unknown => "TUYA_UNKNOWN",
        }
    }

    pub const fn retryable(self) -> bool {
        matches!(
            self,
            Self::LanUnreachable
                | Self::LanTimeout
                | Self::Backpressure
                | Self::SessionBusy
                | Self::HandshakeFailed
        )
    }
}

#[derive(Clone, Debug)]
pub struct TuyaLocalError {
    pub code: TuyaLocalErrorCode,
    pub stage: &'static str,
    pub retryable: bool,
    pub write_may_be_sent: bool,
    pub vendor_code: Option<u32>,
    pub detail: String,
}

impl TuyaLocalError {
    pub fn new(code: TuyaLocalErrorCode, stage: &'static str, detail: impl AsRef<str>) -> Self {
        Self {
            code,
            stage,
            retryable: code.retryable(),
            write_may_be_sent: false,
            vendor_code: None,
            detail: sanitize_detail(detail.as_ref()),
        }
    }

    pub fn with_write_uncertain(mut self) -> Self {
        self.write_may_be_sent = true;
        self
    }

    pub fn with_retryable(mut self, retryable: bool) -> Self {
        self.retryable = retryable;
        self
    }

    pub fn with_vendor_code(mut self, code: u32) -> Self {
        self.vendor_code = Some(code);
        self
    }

    pub fn from_io(error: &std::io::Error, stage: &'static str, write_sent: bool) -> Self {
        use std::io::ErrorKind;
        let code = match error.kind() {
            ErrorKind::TimedOut => TuyaLocalErrorCode::LanTimeout,
            ErrorKind::ConnectionRefused
            | ErrorKind::HostUnreachable
            | ErrorKind::NetworkUnreachable
            | ErrorKind::ConnectionReset
            | ErrorKind::UnexpectedEof => TuyaLocalErrorCode::LanUnreachable,
            ErrorKind::InvalidInput => TuyaLocalErrorCode::InvalidRequest,
            _ => TuyaLocalErrorCode::ProtocolError,
        };
        let mut error = Self::new(code, stage, error.to_string());
        if write_sent {
            error.write_may_be_sent = true;
        }
        error
    }

    pub fn code_str(&self) -> &'static str {
        self.code.as_str()
    }
}

impl fmt::Display for TuyaLocalError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "{} at {}: {}",
            self.code.as_str(),
            self.stage,
            self.detail
        )
    }
}

impl std::error::Error for TuyaLocalError {}

pub fn sanitize_detail(input: &str) -> String {
    input
        .chars()
        .filter(|ch| !ch.is_control())
        .take(256)
        .collect()
}

impl From<std::io::Error> for TuyaLocalError {
    fn from(error: std::io::Error) -> Self {
        Self::from_io(&error, "io", false)
    }
}

#[cfg(test)]
#[path = "../test/error.rs"]
mod tests;
