//! Bounded, signed Tuya OpenAPI v2 client.
//!
//! Production instances can only target the fixed HTTPS regional endpoints. A
//! local HTTP endpoint exists only in unit tests so request behavior can be
//! exercised without external credentials or network access.

use hmac::{Hmac, Mac};
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};
use thiserror::Error;
use tokio::sync::Mutex;
use zeroize::Zeroizing;

const MAX_RESPONSE: usize = 1024 * 1024;
const MAX_DEVICES: usize = 500;
const MAX_PAGES: usize = 50;
const RATE_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Debug, Error)]
pub enum TuyaCloudError {
    #[error("unsupported Tuya region")]
    Region,
    #[error("Tuya Cloud request timed out or failed")]
    Transport,
    #[error("Tuya Cloud returned an unsuccessful status")]
    Status,
    #[error("Tuya Cloud response was invalid or too large")]
    Response,
    #[error("Tuya Cloud rate limit exceeded")]
    RateLimited,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TuyaCloudStatusItem {
    pub code: String,
    pub value: Value,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TuyaCloudDevice {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub category: String,
    #[serde(default, alias = "product_name")]
    pub product_name: String,
    #[serde(default)]
    pub online: bool,
    #[serde(default)]
    pub ip: String,
    #[serde(default)]
    pub status: Vec<TuyaCloudStatusItem>,
    #[serde(default, alias = "local_key", skip_serializing)]
    local_key: String,
    #[serde(default)]
    pub has_local_key: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct TuyaCloudCommand {
    pub code: String,
    pub value: Value,
}

struct CachedToken {
    value: Zeroizing<String>,
    expires_at: Instant,
}

pub struct TuyaCloudClient {
    client_id: String,
    client_secret: SecretString,
    base_url: String,
    client: reqwest::Client,
    token: Mutex<Option<CachedToken>>,
    last_request: Mutex<Option<Instant>>,
}

impl TuyaCloudClient {
    pub fn new(
        region: &str,
        client_id: String,
        client_secret: SecretString,
    ) -> Result<Self, TuyaCloudError> {
        let host = match region.to_ascii_lowercase().as_str() {
            "sg" => "https://openapi-sg.iotbing.com",
            "us" => "https://openapi.tuyaus.com",
            "us-e" => "https://openapi-ueaz.tuyaus.com",
            "eu" => "https://openapi.tuyaeu.com",
            "eu-w" => "https://openapi-weaz.tuyaeu.com",
            "in" => "https://openapi.tuyain.com",
            "cn" => "https://openapi.tuyacn.com",
            _ => return Err(TuyaCloudError::Region),
        };
        Self::build(client_id, client_secret, host.to_owned(), true)
    }

    fn build(
        client_id: String,
        client_secret: SecretString,
        base_url: String,
        https_only: bool,
    ) -> Result<Self, TuyaCloudError> {
        let client = reqwest::Client::builder()
            .https_only(https_only)
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| TuyaCloudError::Transport)?;
        Ok(Self {
            client_id,
            client_secret,
            base_url,
            client,
            token: Mutex::new(None),
            last_request: Mutex::new(None),
        })
    }

    pub fn sign(
        &self,
        method: &str,
        path_and_query: &str,
        body: &[u8],
        timestamp: &str,
        token: Option<&str>,
        nonce: &str,
    ) -> String {
        sign_request(
            &self.client_id,
            self.client_secret.expose_secret(),
            SignatureInput {
                method,
                path: path_and_query,
                body,
                timestamp,
                token,
                nonce,
            },
        )
    }

    async fn throttle(&self) {
        let mut last = self.last_request.lock().await;
        if let Some(previous) = *last {
            let elapsed = previous.elapsed();
            if elapsed < RATE_INTERVAL {
                tokio::time::sleep(RATE_INTERVAL - elapsed).await;
            }
        }
        *last = Some(Instant::now());
    }

    async fn access_token(&self) -> Result<Zeroizing<String>, TuyaCloudError> {
        let mut cache = self.token.lock().await;
        if let Some(token) = cache.as_ref() {
            if token.expires_at.saturating_duration_since(Instant::now()) > Duration::from_secs(30)
            {
                return Ok(Zeroizing::new(token.value.to_string()));
            }
        }
        let path = "/v1.0/token?grant_type=1";
        let (timestamp, nonce) = request_clock();
        let signature = self.sign("GET", path, b"", &timestamp, None, &nonce);
        self.throttle().await;
        let response = self
            .client
            .get(format!("{}{}", self.base_url, path))
            .header("client_id", &self.client_id)
            .header("sign", signature)
            .header("t", timestamp)
            .header("nonce", nonce)
            .header("sign_method", "HMAC-SHA256")
            .send()
            .await
            .map_err(|_| TuyaCloudError::Transport)?;
        let value: Value = parse_response(response).await?;
        if value.get("success").and_then(Value::as_bool) != Some(true) {
            return Err(TuyaCloudError::Status);
        }
        let token = value
            .pointer("/result/access_token")
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty())
            .ok_or(TuyaCloudError::Response)?;
        let ttl = value
            .pointer("/result/expire_time")
            .and_then(Value::as_u64)
            .unwrap_or(7200)
            .clamp(60, 86400);
        let safe_ttl = ttl.saturating_sub(30).max(1);
        let copied = Zeroizing::new(token.to_owned());
        *cache = Some(CachedToken {
            value: Zeroizing::new(token.to_owned()),
            expires_at: Instant::now() + Duration::from_secs(safe_ttl),
        });
        Ok(copied)
    }

    async fn request(
        &self,
        method: reqwest::Method,
        path: &str,
        body: Option<Vec<u8>>,
    ) -> Result<Value, TuyaCloudError> {
        let token = self.access_token().await?;
        let (timestamp, nonce) = request_clock();
        let body_ref = body.as_deref().unwrap_or_default();
        let signature = self.sign(
            method.as_str(),
            path,
            body_ref,
            &timestamp,
            Some(token.as_str()),
            &nonce,
        );
        self.throttle().await;
        let mut request = self
            .client
            .request(method, format!("{}{}", self.base_url, path))
            .header("client_id", &self.client_id)
            .header("access_token", token.as_str())
            .header("sign", signature)
            .header("t", timestamp)
            .header("nonce", nonce)
            .header("sign_method", "HMAC-SHA256");
        if let Some(bytes) = body {
            request = request
                .header("content-type", "application/json")
                .body(bytes);
        }
        let response = request
            .send()
            .await
            .map_err(|_| TuyaCloudError::Transport)?;
        let envelope: Value = parse_response(response).await?;
        if envelope.get("success").and_then(Value::as_bool) != Some(true) {
            return Err(TuyaCloudError::Status);
        }
        Ok(envelope.get("result").cloned().unwrap_or(Value::Null))
    }

    /// Fetches devices using the compatible associated-user API, with the
    /// v2.0 Thing API fallback retained for compatibility with legacy devices.
    pub async fn sync_devices(
        &self,
        uid: Option<&str>,
    ) -> Result<Vec<TuyaCloudDevice>, TuyaCloudError> {
        let rows = if let Some(uid) = uid.filter(|value| !value.trim().is_empty()) {
            let uid = encode_path_segment(uid)?;
            let result = self
                .request(
                    reqwest::Method::GET,
                    &format!("/v1.0/users/{uid}/devices"),
                    None,
                )
                .await?;
            parse_devices(result)?
        } else {
            match self.fetch_associated().await {
                Ok(rows) => rows,
                Err(_) => {
                    let result = self
                        .request(
                            reqwest::Method::GET,
                            "/v2.0/cloud/thing/device?page_size=20",
                            None,
                        )
                        .await?;
                    parse_devices(result)?
                }
            }
        };
        let mut seen = HashSet::new();
        let mut devices = Vec::with_capacity(rows.len().min(MAX_DEVICES));
        for mut device in rows.into_iter().take(MAX_DEVICES) {
            if device.id.is_empty() || !seen.insert(device.id.clone()) {
                continue;
            }
            if device.status.is_empty() {
                let id = encode_path_segment(&device.id)?;
                if let Ok(value) = self
                    .request(
                        reqwest::Method::GET,
                        &format!("/v1.0/iot-03/devices/{id}/status"),
                        None,
                    )
                    .await
                {
                    device.status = serde_json::from_value(value).unwrap_or_default();
                }
            }
            device.has_local_key |= !device.local_key.is_empty();
            devices.push(device);
        }
        Ok(devices)
    }

    async fn fetch_associated(&self) -> Result<Vec<TuyaCloudDevice>, TuyaCloudError> {
        let mut all = Vec::new();
        let mut cursor: Option<String> = None;
        let mut seen = HashSet::new();
        for _ in 0..MAX_PAGES {
            let path = match cursor.as_deref() {
                Some(value) => format!(
                    "/v1.0/iot-01/associated-users/devices?last_row_key={}&size=20",
                    encode_query(value)
                ),
                None => "/v1.0/iot-01/associated-users/devices?size=20".to_owned(),
            };
            let value = self.request(reqwest::Method::GET, &path, None).await?;
            let (rows, more, next) = parse_device_page(value)?;
            all.extend(rows.into_iter().take(MAX_DEVICES.saturating_sub(all.len())));
            if all.len() >= MAX_DEVICES || !more || next.is_empty() || !seen.insert(next.clone()) {
                break;
            }
            cursor = Some(next);
        }
        Ok(all)
    }

    pub async fn send_commands(
        &self,
        device_id: &str,
        commands: &[TuyaCloudCommand],
    ) -> Result<(), TuyaCloudError> {
        if commands.is_empty()
            || commands.len() > 128
            || commands
                .iter()
                .any(|command| command.code.is_empty() || command.code.len() > 128)
        {
            return Err(TuyaCloudError::Response);
        }
        let id = encode_path_segment(device_id)?;
        let body = serde_json::to_vec(&serde_json::json!({"commands":commands}))
            .map_err(|_| TuyaCloudError::Response)?;
        let _ = self
            .request(
                reqwest::Method::POST,
                &format!("/v1.0/iot-03/devices/{id}/commands"),
                Some(body),
            )
            .await?;
        Ok(())
    }

    #[cfg(test)]
    fn local_test(base_url: String) -> Self {
        Self::build(
            "test-client".into(),
            SecretString::new("test-secret".into()),
            base_url,
            false,
        )
        .unwrap()
    }
}

struct SignatureInput<'a> {
    method: &'a str,
    path: &'a str,
    body: &'a [u8],
    timestamp: &'a str,
    token: Option<&'a str>,
    nonce: &'a str,
}

fn sign_request(client_id: &str, secret: &str, input: SignatureInput<'_>) -> String {
    let digest = format!("{:x}", Sha256::digest(input.body));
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
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(secret.as_bytes())
        .expect("HMAC accepts all key sizes");
    mac.update(message.as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|byte| format!("{byte:02X}"))
        .collect()
}

fn request_clock() -> (String, String) {
    (
        chrono::Utc::now().timestamp_millis().to_string(),
        uuid::Uuid::new_v4().simple().to_string(),
    )
}

async fn parse_response(response: reqwest::Response) -> Result<Value, TuyaCloudError> {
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

fn parse_devices(value: Value) -> Result<Vec<TuyaCloudDevice>, TuyaCloudError> {
    Ok(parse_device_page(value)?.0)
}

fn parse_device_page(value: Value) -> Result<(Vec<TuyaCloudDevice>, bool, String), TuyaCloudError> {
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

fn encode_path_segment(value: &str) -> Result<String, TuyaCloudError> {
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

fn encode_query(value: &str) -> String {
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

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    async fn mock_server(responses: Vec<(u16, &'static str)>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            for (status, body) in responses {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut request = vec![0; 8192];
                let _ = stream.read(&mut request).await;
                let label = match status {
                    200 => "OK",
                    302 => "Found",
                    429 => "Too Many Requests",
                    _ => "Error",
                };
                let response = format!("HTTP/1.1 {status} {label}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                let _ = stream.write_all(response.as_bytes()).await;
            }
        });
        format!("http://{address}")
    }

    #[test]
    fn signatures_bind_body_and_region_is_allowlisted() {
        let client =
            TuyaCloudClient::new("us", "client".into(), SecretString::new("secret".into()))
                .unwrap();
        assert_ne!(
            client.sign("POST", "/v1.0/test", b"{}", "1", None, "n"),
            client.sign("POST", "/v1.0/test", b"{\"x\":1}", "1", None, "n")
        );
        assert!(
            TuyaCloudClient::new("xx", "client".into(), SecretString::new("secret".into()))
                .is_err()
        );
        assert!(client.base_url.starts_with("https://"));
    }

    #[tokio::test]
    async fn sync_fetches_token_device_status_and_caches_token() {
        let base = mock_server(vec![
            (200, r#"{"success":true,"result":{"access_token":"secret-token","expire_time":7200}}"#),
            (200, r#"{"success":true,"result":{"devices":[{"id":"d1","name":"Lamp","product_name":"bulb","local_key":"lk"}],"has_more":false}}"#),
            (200, r#"{"success":true,"result":[{"code":"switch","value":true}]}"#),
        ]).await;
        let client = TuyaCloudClient::local_test(base);
        let devices = client.sync_devices(None).await.unwrap();
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].id, "d1");
        assert_eq!(devices[0].product_name, "bulb");
        assert!(devices[0].has_local_key);
        assert_eq!(devices[0].status[0].code, "switch");
        let cached = client.access_token().await.unwrap();
        assert_eq!(cached.as_str(), "secret-token");
    }

    #[tokio::test]
    async fn rejects_redirects_unsuccessful_and_malformed_responses() {
        let base = mock_server(vec![(302, r#"{"success":true}"#)]).await;
        assert!(matches!(
            TuyaCloudClient::local_test(base).access_token().await,
            Err(TuyaCloudError::Status)
        ));
        let base = mock_server(vec![(200, "not-json")]).await;
        assert!(matches!(
            TuyaCloudClient::local_test(base).access_token().await,
            Err(TuyaCloudError::Response)
        ));
        assert!(encode_path_segment("../device").is_err());
        assert!(encode_path_segment("device\n").is_err());
    }

    #[tokio::test]
    async fn posts_signed_control_commands() {
        let base = mock_server(vec![
            (
                200,
                r#"{"success":true,"result":{"access_token":"t","expire_time":3600}}"#,
            ),
            (200, r#"{"success":true,"result":{}}"#),
        ])
        .await;
        let client = TuyaCloudClient::local_test(base);
        client
            .send_commands(
                "dev-1",
                &[TuyaCloudCommand {
                    code: "switch_1".into(),
                    value: Value::Bool(true),
                }],
            )
            .await
            .unwrap();
        assert!(client.send_commands("dev-1", &[]).await.is_err());
    }
}
