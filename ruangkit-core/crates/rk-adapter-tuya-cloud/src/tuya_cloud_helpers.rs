use super::*;
use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256};

fn parse_spec_items(value: Option<&Value>) -> Result<Vec<TuyaCloudSpecItem>, TuyaCloudError> {
    let Some(value) = value else {
        return Ok(Vec::new());
    };
    if value.is_null() {
        return Ok(Vec::new());
    }
    let Some(array) = value.as_array() else {
        return Err(TuyaCloudError::Response);
    };
    if array.len() > 512 {
        return Err(TuyaCloudError::Response);
    }
    let mut output = Vec::with_capacity(array.len());
    for entry in array {
        let Some(object) = entry.as_object() else {
            return Err(TuyaCloudError::Response);
        };
        let Some(code) = object.get("code").and_then(Value::as_str).filter(|code| {
            !code.is_empty() && code.len() <= 128 && !code.chars().any(char::is_control)
        }) else {
            return Err(TuyaCloudError::Response);
        };
        let value_type = object
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .chars()
            .take(64)
            .collect::<String>();
        let values = match object.get("values") {
            None | Some(Value::Null) => Value::Null,
            Some(Value::String(text)) => {
                if text.len() > 64 * 1024 {
                    return Err(TuyaCloudError::Response);
                }
                if text.trim().is_empty() {
                    Value::Null
                } else {
                    serde_json::from_str::<Value>(text).map_err(|_| TuyaCloudError::Response)?
                }
            }
            Some(value) if value.is_object() || value.is_array() => value.clone(),
            Some(_) => return Err(TuyaCloudError::Response),
        };
        output.push(TuyaCloudSpecItem {
            code: code.to_owned(),
            value_type,
            values,
        });
    }
    Ok(output)
}

pub(super) fn parse_specification(
    result: &Value,
) -> Result<TuyaCloudSpecification, TuyaCloudError> {
    let Some(object) = result.as_object() else {
        return Err(TuyaCloudError::Response);
    };
    let category = object
        .get("category")
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .take(64)
        .collect();
    Ok(TuyaCloudSpecification {
        category,
        functions: parse_spec_items(object.get("functions"))?,
        status: parse_spec_items(object.get("status"))?,
    })
}

pub(super) struct SignatureInput<'a> {
    pub(super) method: &'a str,
    pub(super) path: &'a str,
    pub(super) body: &'a [u8],
    pub(super) timestamp: &'a str,
    pub(super) token: Option<&'a str>,
    pub(super) nonce: &'a str,
}

pub(super) fn sign_request(client_id: &str, secret: &str, input: SignatureInput<'_>) -> String {
    let digest: String = Sha256::digest(input.body)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let string_to_sign = format!(
        "{}\n{}\n\n{}",
        input.method.to_ascii_uppercase(),
        digest,
        input.path
    );
    let message = format!(
        "{}{}{}{}{}",
        client_id,
        input.token.unwrap_or(""),
        input.timestamp,
        input.nonce,
        string_to_sign
    );
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(secret.as_bytes())
        .expect("HMAC accepts all key sizes");
    mac.update(message.as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect()
}

pub(super) fn request_clock() -> (String, String) {
    (
        (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000).to_string(),
        uuid::Uuid::new_v4().simple().to_string(),
    )
}

pub(super) fn api_error_from_envelope(value: &Value) -> TuyaCloudError {
    let code = value
        .get("code")
        .and_then(Value::as_u64)
        .and_then(|code| u32::try_from(code).ok())
        .unwrap_or(0);
    // Never retain or surface untrusted vendor message text; use the numeric
    // vendor code and fixed classification only.
    let message = format!("Tuya Cloud API rejected request (vendor code {code})");
    TuyaCloudError::Api {
        code,
        classification: classify_vendor_code(code),
        message,
    }
}

pub(super) async fn parse_response(response: reqwest::Response) -> Result<Value, TuyaCloudError> {
    if response.status().as_u16() == 429 {
        let retry_after_secs = response
            .headers()
            .get("retry-after")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.trim().parse::<u64>().ok())
            .filter(|seconds| *seconds <= 86_400);
        return Err(TuyaCloudError::RateLimited { retry_after_secs });
    }
    if !response.status().is_success() {
        return Err(TuyaCloudError::Status);
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_RESPONSE as u64)
    {
        return Err(TuyaCloudError::Response);
    }
    let mut response = response;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| TuyaCloudError::Transport)?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE {
            return Err(TuyaCloudError::Response);
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| TuyaCloudError::Response)
}

pub(super) fn parse_devices(value: Value) -> Result<Vec<TuyaCloudDevice>, TuyaCloudError> {
    Ok(parse_device_page(value)?.0)
}

pub(super) fn parse_device_page(
    value: Value,
) -> Result<(Vec<TuyaCloudDevice>, bool, String), TuyaCloudError> {
    if value.is_null() {
        return Ok((Vec::new(), false, String::new()));
    }
    if value.is_array() {
        return serde_json::from_value(value)
            .map(|rows| (rows, false, String::new()))
            .map_err(|_| TuyaCloudError::Response);
    }
    let rows_value = value
        .get("devices")
        .or_else(|| value.get("list"))
        .cloned()
        .unwrap_or(Value::Array(Vec::new()));
    let rows = serde_json::from_value(rows_value).map_err(|_| TuyaCloudError::Response)?;
    let more = value
        .get("has_more")
        .or_else(|| value.get("hasMore"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let cursor = value
        .get("last_row_key")
        .or_else(|| value.get("lastRowKey"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    Ok((rows, more, cursor))
}

pub(super) fn encode_path_segment(value: &str) -> Result<String, TuyaCloudError> {
    if value.is_empty()
        || value.len() > 256
        || value
            .chars()
            .any(|ch| ch.is_control() || ch == '/' || ch == '\\')
    {
        return Err(TuyaCloudError::Response);
    }
    Ok(value
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
                (byte as char).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect())
}

pub(super) fn encode_query(value: &str) -> String {
    value
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) {
                (byte as char).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect()
}
