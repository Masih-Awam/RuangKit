use super::tuya_cloud_ir::bad_request;
use super::util::problem_typed;
use crate::registry::CloudIrKeyView;
use crate::runtime::tuya_cloud_policy::CloudFailure;
use crate::tuya_cloud::TuyaCloudIrKey;
use axum::{http::StatusCode, response::Response};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

pub(super) struct NormalizedPresetKey {
    pub internal_id: String,
    pub vendor_key_id: Option<i64>,
    pub key_code: String,
    pub key_name: String,
    pub standard_key: bool,
}

fn preset_internal_id(standard_key: bool, key_code: &str, vendor_key_id: Option<i64>) -> String {
    let canonical = json!([standard_key, key_code, vendor_key_id]).to_string();
    let digest = Sha256::digest(canonical.as_bytes());
    let mut hex = String::with_capacity(32);
    for byte in &digest[..16] {
        hex.push_str(&format!("{byte:02x}"));
    }
    format!("preset:{hex}")
}

/// Validates and normalizes vendor preset keys into deterministic, order-independent
/// internal cache identities (`preset:<sha256-128>`). Exact duplicates (identical
/// `(standard_key, key_code, vendor_key_id, key_name)`) are coalesced; conflicting
/// duplicates or unidentifiable entries fail before any DB write.
pub(super) fn normalize_preset_keys(
    raw_keys: &[TuyaCloudIrKey],
) -> Result<Vec<NormalizedPresetKey>, CloudFailure> {
    let mut out = Vec::with_capacity(raw_keys.len());
    let mut seen: HashMap<(bool, String, Option<i64>), usize> = HashMap::new();

    for raw in raw_keys {
        let key_code = raw.key.trim().to_string();
        if key_code.is_empty() && raw.key_id.is_none() {
            return Err(CloudFailure::new(
                502,
                "Invalid vendor key",
                "TUYA_IR_INVALID_KEY",
                "Vendor remote key entry is missing both key code and key_id",
                "validate",
                false,
            ));
        }
        let key_name = if raw.key_name.trim().is_empty() {
            if key_code.is_empty() {
                raw.key_id.map(|id| id.to_string()).unwrap_or_default()
            } else {
                key_code.clone()
            }
        } else {
            raw.key_name.trim().to_string()
        };
        let tuple = (raw.standard_key, key_code.clone(), raw.key_id);
        if let Some(&existing_idx) = seen.get(&tuple) {
            let existing: &NormalizedPresetKey = &out[existing_idx];
            if existing.key_name == key_name {
                continue;
            }
            return Err(CloudFailure::new(
                422,
                "Conflicting vendor keys",
                "TUYA_IR_KEY_CONFLICT",
                "Vendor remote key list contains conflicting commands with identical code and ID",
                "validate",
                false,
            ));
        }
        let internal_id = preset_internal_id(raw.standard_key, &key_code, raw.key_id);
        seen.insert(tuple, out.len());
        out.push(NormalizedPresetKey {
            internal_id,
            vendor_key_id: raw.key_id,
            key_code,
            key_name,
            standard_key: raw.standard_key,
        });
    }
    Ok(out)
}

pub(super) fn effective_preset_vendor_key_id(row: &CloudIrKeyView) -> Option<i64> {
    if row.vendor_key_id.is_some() {
        return row.vendor_key_id;
    }
    if row.key_id.starts_with("preset:") {
        return None;
    }
    row.key_id.parse::<i64>().ok()
}

pub(super) fn select_preset_key_and_payload(
    body: &Value,
    cached_keys: &[CloudIrKeyView],
    category_id: i64,
    traceparent: &str,
) -> Result<(bool, Value), Response> {
    let req_selected_key_id = body
        .get("selectedKeyId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let req_key = body
        .get("key")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let req_key_id = match body.get("keyId") {
        None | Some(Value::Null) => None,
        Some(v) => match v.as_i64() {
            Some(id) => Some(id),
            None => {
                return Err(bad_request(
                    "keyId must be an integer for preset IR send",
                    traceparent,
                ));
            }
        },
    };
    let req_standard_key = body.get("standardKey").and_then(Value::as_bool);
    if req_selected_key_id.is_none() && req_key.is_empty() && req_key_id.is_none() {
        return Err(bad_request(
            "selectedKeyId, key, or keyId is required for preset IR send",
            traceparent,
        ));
    }

    let matched = if let Some(selected_id) = req_selected_key_id {
        let Some(row) = cached_keys.iter().find(|k| k.key_id == selected_id) else {
            return Err(bad_request(
                "Requested selectedKeyId is not in this remote's verified key list",
                traceparent,
            ));
        };
        let row_vendor_id = effective_preset_vendor_key_id(row);
        if (!req_key.is_empty() && row.key != req_key)
            || req_key_id.is_some_and(|id| row_vendor_id != Some(id))
            || req_standard_key.is_some_and(|sk| row.standard_key != sk)
        {
            return Err(problem_typed(
                StatusCode::CONFLICT,
                "Contradictory IR key selectors",
                "Provided key, keyId, or standardKey contradicts selectedKeyId",
                traceparent,
                "TUYA_IR_KEY_CONFLICT",
                "validate",
                false,
            ));
        }
        row
    } else {
        let matches: Vec<&CloudIrKeyView> = cached_keys
            .iter()
            .filter(|k| {
                (req_key.is_empty() || k.key == req_key)
                    && req_key_id.is_none_or(|id| effective_preset_vendor_key_id(k) == Some(id))
                    && req_standard_key.is_none_or(|sk| k.standard_key == sk)
            })
            .collect();
        if matches.is_empty() {
            return Err(bad_request(
                "Requested key is not in this remote's verified key list",
                traceparent,
            ));
        }
        if matches.len() > 1 {
            return Err(problem_typed(
                StatusCode::CONFLICT,
                "Ambiguous IR key selector",
                "Multiple cached keys match the provided selector; specify selectedKeyId or key",
                traceparent,
                "TUYA_IR_AMBIGUOUS_KEY",
                "validate",
                false,
            ));
        }
        matches[0]
    };

    let vendor_id = effective_preset_vendor_key_id(matched);
    let payload = if matched.standard_key {
        let mut obj = serde_json::Map::new();
        obj.insert("category_id".into(), json!(category_id));
        obj.insert("key".into(), json!(matched.key));
        if let Some(vid) = vendor_id {
            obj.insert("key_id".into(), json!(vid));
        }
        Value::Object(obj)
    } else {
        let mut obj = serde_json::Map::new();
        obj.insert("raw_key".into(), json!(matched.key));
        if let Some(vid) = vendor_id {
            obj.insert("key_id".into(), json!(vid));
        }
        Value::Object(obj)
    };
    Ok((!matched.standard_key, payload))
}
