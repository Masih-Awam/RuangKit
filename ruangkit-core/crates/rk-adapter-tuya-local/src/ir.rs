//! Pure Local IR profile encoding/decoding for the explicitly supported
//! Wi-Fi system-DP variant (DP 201 control, DP 202 learned report).
//!
//! This module does not claim legacy DP 1-13, RF, BLE, Zigbee or Cloud IR
//! support. Raw learned codes are validated and returned losslessly; they are
//! never logged by this module.

use crate::error::{TuyaLocalError, TuyaLocalErrorCode};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};

pub const DP_IR_CONTROL: u32 = 201;
pub const DP_IR_LEARNED_REPORT: u32 = 202;
pub const IR_PROFILE_WIFI_SYSTEM: &str = "wifi_system_dp201_202_v1";
pub const IR_ENCODING_WIFI_SYSTEM_BASE64: &str = "wifi_system_dp_base64_v1";
pub const MAX_IR_BASE64_LEN: usize = 64 * 1024;
pub const MAX_IR_DECODED_BYTES: usize = 48 * 1024;
pub const MAX_IR_HEAD_LEN: usize = 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LearnedIrReport {
    pub raw_base64: String,
    pub head: Option<String>,
    pub decoded: Vec<u8>,
    pub encoding_format: &'static str,
    pub profile: &'static str,
}

pub fn validate_profile(profile: &str) -> Result<(), TuyaLocalError> {
    if profile == IR_PROFILE_WIFI_SYSTEM {
        Ok(())
    } else {
        Err(TuyaLocalError::new(
            TuyaLocalErrorCode::IrUnsupportedProfile,
            "ir_profile",
            "unsupported Tuya Local IR profile",
        ))
    }
}

pub fn study_start_payload() -> String {
    json!({"control":"study"}).to_string()
}

pub fn study_exit_payload() -> String {
    json!({"control":"study_exit"}).to_string()
}

/// Builds the DP 201 control JSON string for the verified Wi-Fi system-DP
/// variant. The leading `1` in key1 is the upstream profile format selector.
pub fn playback_payload(
    raw_base64: &str,
    head: Option<&str>,
    format_selector: u8,
) -> Result<String, TuyaLocalError> {
    if !(1..=9).contains(&format_selector) {
        return Err(TuyaLocalError::new(
            TuyaLocalErrorCode::InvalidRequest,
            "ir_encode",
            "invalid IR format selector",
        ));
    }
    if raw_base64.is_empty()
        || raw_base64.len() > MAX_IR_BASE64_LEN
        || raw_base64.chars().any(char::is_control)
    {
        return Err(TuyaLocalError::new(
            TuyaLocalErrorCode::IrInvalidReport,
            "ir_encode",
            "invalid stored IR code payload",
        ));
    }
    let head = head.unwrap_or("");
    if head.len() > MAX_IR_HEAD_LEN || head.chars().any(char::is_control) {
        return Err(TuyaLocalError::new(
            TuyaLocalErrorCode::IrInvalidReport,
            "ir_encode",
            "invalid stored IR head value",
        ));
    }
    Ok(json!({
        "control": "send_ir",
        "type": 0,
        "head": head,
        "key1": format!("{format_selector}{raw_base64}")
    })
    .to_string())
}

fn extract_base64_and_head(value: &Value) -> Result<(String, Option<String>), TuyaLocalError> {
    let invalid = || {
        TuyaLocalError::new(
            TuyaLocalErrorCode::IrInvalidReport,
            "ir_decode",
            "malformed learned IR report",
        )
    };
    let (raw, head) = match value {
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.starts_with('{') {
                let parsed: Value = serde_json::from_str(trimmed).map_err(|_| invalid())?;
                return extract_base64_and_head(&parsed);
            }
            (text.clone(), None)
        }
        Value::Object(object) => {
            let raw = object
                .get("data")
                .or_else(|| object.get("code"))
                .or_else(|| object.get("base64"))
                .and_then(Value::as_str)
                .ok_or_else(invalid)?
                .to_owned();
            let head = object
                .get("head")
                .and_then(Value::as_str)
                .map(str::to_owned);
            (raw, head)
        }
        _ => return Err(invalid()),
    };
    if raw.is_empty()
        || raw.len() > MAX_IR_BASE64_LEN
        || raw.chars().any(char::is_control)
        || !raw
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='))
    {
        return Err(invalid());
    }
    if head
        .as_deref()
        .is_some_and(|value| value.len() > MAX_IR_HEAD_LEN || value.chars().any(char::is_control))
    {
        return Err(invalid());
    }
    Ok((raw, head))
}

pub fn parse_learned_report(value: &Value) -> Result<LearnedIrReport, TuyaLocalError> {
    let (raw_base64, head) = extract_base64_and_head(value)?;
    let decoded = STANDARD.decode(raw_base64.as_bytes()).map_err(|_| {
        TuyaLocalError::new(
            TuyaLocalErrorCode::IrInvalidReport,
            "ir_decode",
            "learned IR report is not valid base64",
        )
    })?;
    if decoded.is_empty() || decoded.len() > MAX_IR_DECODED_BYTES {
        return Err(TuyaLocalError::new(
            TuyaLocalErrorCode::IrInvalidReport,
            "ir_decode",
            "learned IR report length is outside bounds",
        ));
    }
    Ok(LearnedIrReport {
        raw_base64,
        head,
        decoded,
        encoding_format: IR_ENCODING_WIFI_SYSTEM_BASE64,
        profile: IR_PROFILE_WIFI_SYSTEM,
    })
}

/// Returns true when a DP number belongs to the supported IR system-DP pair;
/// these DPs are never projected as readable canonical state.
pub fn is_ir_system_dp(dp: u32) -> bool {
    matches!(dp, DP_IR_CONTROL | DP_IR_LEARNED_REPORT)
}

#[cfg(test)]
#[path = "../test/ir.rs"]
mod tests;
