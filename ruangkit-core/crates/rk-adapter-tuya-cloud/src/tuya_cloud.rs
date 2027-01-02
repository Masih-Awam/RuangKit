//! Bounded, signed Tuya OpenAPI v2 client.
//!
//! Production instances can only target the fixed HTTPS regional endpoints. A
//! local HTTP endpoint exists only in unit tests so request behavior can be
//! exercised without external credentials or network access.

use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashSet,
    future::Future,
    pin::Pin,
    sync::Arc,
    time::{Duration, Instant},
};
use thiserror::Error;
use tokio::sync::Mutex;
use zeroize::Zeroizing;

#[path = "tuya_cloud_helpers.rs"]
mod helpers;
#[path = "tuya_cloud_ir.rs"]
mod ir;
use helpers::*;
pub use ir::*;

const MAX_RESPONSE: usize = 1024 * 1024;
const MAX_DEVICES: usize = 500;
const MAX_PAGES: usize = 50;
const RATE_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloudRequestCategory {
    Auth,
    Inventory,
    Status,
    Specification,
    Command,
    IrInventory,
    IrLearn,
    IrCommand,
}

impl CloudRequestCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auth => "auth",
            Self::Inventory => "inventory",
            Self::Status => "status",
            Self::Specification => "specification",
            Self::Command => "command",
            Self::IrInventory => "ir_inventory",
            Self::IrLearn => "ir_learn",
            Self::IrCommand => "ir_command",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CloudRequestEventKind {
    Attempted,
    Succeeded,
    Failed,
}

pub type CloudHookFuture<T> = Pin<Box<dyn Future<Output = T> + Send + 'static>>;
pub type CloudRequestAdmission =
    Arc<dyn Fn(CloudRequestCategory) -> CloudHookFuture<Result<(), TuyaCloudError>> + Send + Sync>;
pub type CloudRequestCompletion = Arc<
    dyn Fn(
            CloudRequestCategory,
            CloudRequestEventKind,
            Option<TuyaCloudError>,
        ) -> CloudHookFuture<()>
        + Send
        + Sync,
>;

#[derive(Clone)]
pub struct CloudRequestHooks {
    pub admit: CloudRequestAdmission,
    pub complete: CloudRequestCompletion,
}

impl std::fmt::Debug for CloudRequestHooks {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CloudRequestHooks")
    }
}

#[derive(Clone, Debug, Error)]
pub enum TuyaCloudError {
    #[error("unsupported Tuya region")]
    Region,
    #[error("Tuya Cloud request timed out or failed")]
    Transport,
    #[error("Tuya Cloud returned an unsuccessful HTTP status")]
    Status,
    #[error("Tuya Cloud response was invalid or too large")]
    Response,
    #[error("Tuya Cloud rate limit exceeded")]
    RateLimited { retry_after_secs: Option<u64> },
    #[error("Tuya Cloud request blocked by local policy")]
    PolicyBlocked(&'static str),
    #[error("Tuya Cloud API rejected the request ({code})")]
    Api {
        code: u32,
        classification: &'static str,
        message: String,
    },
}

impl TuyaCloudError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Region => "TUYA_CLOUD_UNSUPPORTED_REGION",
            Self::Transport => "TUYA_CLOUD_UNREACHABLE",
            Self::Status => "TUYA_CLOUD_HTTP_ERROR",
            Self::Response => "TUYA_CLOUD_PROTOCOL_ERROR",
            Self::RateLimited { .. } => "TUYA_CLOUD_RATE_LIMITED",
            Self::PolicyBlocked(code) => code,
            Self::Api { classification, .. } => match *classification {
                "auth_failed" => "TUYA_CLOUD_AUTH_FAILED",
                "permission_denied" => "TUYA_CLOUD_PERMISSION_DENIED",
                "subscription_expired" => "TUYA_CLOUD_SUBSCRIPTION_EXPIRED",
                "command_rejected" => "TUYA_CLOUD_COMMAND_REJECTED",
                _ => "TUYA_CLOUD_VENDOR_ERROR",
            },
        }
    }

    pub fn vendor_code(&self) -> Option<u32> {
        match self {
            Self::Api { code, .. } => Some(*code),
            _ => None,
        }
    }

    pub fn retryable(&self) -> bool {
        matches!(self, Self::Transport | Self::RateLimited { .. })
    }

    pub fn retry_after_secs(&self) -> Option<u64> {
        match self {
            Self::RateLimited { retry_after_secs } => *retry_after_secs,
            _ => None,
        }
    }

    pub fn stage(&self) -> &'static str {
        match self {
            Self::Region => "configure",
            Self::Transport => "network",
            Self::Status | Self::Api { .. } => "api",
            Self::Response => "decode",
            Self::RateLimited { .. } => "throttle",
            Self::PolicyBlocked(_) => "policy",
        }
    }

    pub fn write_may_be_sent(&self) -> bool {
        matches!(self, Self::Transport | Self::Status | Self::Response)
    }

    pub fn safe_message(&self) -> String {
        match self {
            Self::Api {
                code,
                classification,
                ..
            } => {
                if *classification == "command_rejected" {
                    "Tuya Cloud did not accept the command batch".to_owned()
                } else {
                    format!("Tuya Cloud API rejected request (vendor code {code})")
                }
            }
            other => other.to_string(),
        }
    }
}

fn classify_vendor_code(code: u32) -> &'static str {
    match code {
        1004 | 1005 | 1010 | 1011 => "auth_failed",
        1106 => "permission_denied",
        28841002 => "subscription_expired",
        _ => "unknown_vendor_code",
    }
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
    #[serde(default, alias = "product_id")]
    pub product_id: String,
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

impl TuyaCloudDevice {
    /// Returns the device local key for encrypted persistence inside Core.
    pub fn local_key(&self) -> &str {
        &self.local_key
    }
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
    hooks: Option<Arc<CloudRequestHooks>>,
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

    /// Loopback-only constructor used by integration tests; production code
    /// always selects an allowlisted regional HTTPS endpoint via `new`.
    pub fn with_loopback_base_url(
        client_id: String,
        client_secret: SecretString,
        base_url: String,
    ) -> Result<Self, TuyaCloudError> {
        let parsed = reqwest::Url::parse(&base_url).map_err(|_| TuyaCloudError::Region)?;
        if parsed.scheme() != "http" || parsed.host_str() != Some("127.0.0.1") {
            return Err(TuyaCloudError::Region);
        }
        Self::build(
            client_id,
            client_secret,
            base_url.trim_end_matches('/').to_owned(),
            false,
        )
    }

    pub fn with_hooks(mut self, hooks: Arc<CloudRequestHooks>) -> Self {
        self.hooks = Some(hooks);
        self
    }

    async fn admit(&self, category: CloudRequestCategory) -> Result<(), TuyaCloudError> {
        if let Some(hooks) = &self.hooks {
            (hooks.admit)(category).await?;
        }
        Ok(())
    }

    async fn complete(
        &self,
        category: CloudRequestCategory,
        kind: CloudRequestEventKind,
        error: Option<TuyaCloudError>,
    ) {
        if let Some(hooks) = &self.hooks {
            (hooks.complete)(category, kind, error).await;
        }
    }

    async fn send_observed<F>(
        &self,
        category: CloudRequestCategory,
        request: F,
    ) -> Result<reqwest::Response, TuyaCloudError>
    where
        F: Future<Output = Result<reqwest::Response, reqwest::Error>>,
    {
        self.admit(category).await?;
        match request.await {
            Ok(response) => Ok(response),
            Err(_) => {
                let error = TuyaCloudError::Transport;
                self.complete(category, CloudRequestEventKind::Failed, Some(error.clone()))
                    .await;
                Err(error)
            }
        }
    }

    fn build(
        client_id: String,
        client_secret: SecretString,
        base_url: String,
        https_only: bool,
    ) -> Result<Self, TuyaCloudError> {
        crate::ensure_rustls_crypto_provider();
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
            hooks: None,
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
            .send_observed(CloudRequestCategory::Auth, async {
                self.client
                    .get(format!("{}{}", self.base_url, path))
                    .header("client_id", &self.client_id)
                    .header("sign", signature)
                    .header("t", timestamp)
                    .header("nonce", nonce)
                    .header("sign_method", "HMAC-SHA256")
                    .send()
                    .await
            })
            .await?;
        let value: Value = match parse_response(response).await {
            Ok(value) if value.get("success").and_then(Value::as_bool) == Some(true) => {
                self.complete(
                    CloudRequestCategory::Auth,
                    CloudRequestEventKind::Succeeded,
                    None,
                )
                .await;
                value
            }
            Ok(value) => {
                let error = api_error_from_envelope(&value);
                self.complete(
                    CloudRequestCategory::Auth,
                    CloudRequestEventKind::Failed,
                    Some(error.clone()),
                )
                .await;
                return Err(error);
            }
            Err(error) => {
                self.complete(
                    CloudRequestCategory::Auth,
                    CloudRequestEventKind::Failed,
                    Some(error.clone()),
                )
                .await;
                return Err(error);
            }
        };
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

    async fn request_full(
        &self,
        category: CloudRequestCategory,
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
        let response = self.send_observed(category, request.send()).await?;
        let envelope: Value = match parse_response(response).await {
            Ok(envelope) => envelope,
            Err(error) => {
                self.complete(category, CloudRequestEventKind::Failed, Some(error.clone()))
                    .await;
                return Err(error);
            }
        };
        if envelope.get("success").and_then(Value::as_bool) != Some(true) {
            let error = api_error_from_envelope(&envelope);
            self.complete(category, CloudRequestEventKind::Failed, Some(error.clone()))
                .await;
            return Err(error);
        }
        self.complete(category, CloudRequestEventKind::Succeeded, None)
            .await;
        Ok(envelope)
    }

    async fn request(
        &self,
        category: CloudRequestCategory,
        method: reqwest::Method,
        path: &str,
        body: Option<Vec<u8>>,
    ) -> Result<Value, TuyaCloudError> {
        let envelope = self.request_full(category, method, path, body).await?;
        Ok(envelope.get("result").cloned().unwrap_or(Value::Null))
    }

    /// Fetches inventory rows from the single supported endpoint for the
    /// configured account mode. Inventory sync never issues implicit
    /// per-device status calls and never probes or falls back to another
    /// endpoint after a vendor error.
    pub async fn sync_devices(
        &self,
        uid: Option<&str>,
    ) -> Result<Vec<TuyaCloudDevice>, TuyaCloudError> {
        let rows = if let Some(uid) = uid.filter(|value| !value.trim().is_empty()) {
            let uid = encode_path_segment(uid)?;
            let result = self
                .request(
                    CloudRequestCategory::Inventory,
                    reqwest::Method::GET,
                    &format!("/v1.0/users/{uid}/devices"),
                    None,
                )
                .await?;
            parse_devices(result)?
        } else {
            self.fetch_associated().await?
        };
        let mut seen = HashSet::new();
        let mut devices = Vec::with_capacity(rows.len().min(MAX_DEVICES));
        for mut device in rows.into_iter().take(MAX_DEVICES) {
            if device.id.is_empty() || !seen.insert(device.id.clone()) {
                continue;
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
            let value = self
                .request(
                    CloudRequestCategory::Inventory,
                    reqwest::Method::GET,
                    &path,
                    None,
                )
                .await?;
            let (rows, more, next) = parse_device_page(value)?;
            all.extend(rows.into_iter().take(MAX_DEVICES.saturating_sub(all.len())));
            if all.len() >= MAX_DEVICES || !more || next.is_empty() || !seen.insert(next.clone()) {
                break;
            }
            cursor = Some(next);
        }
        Ok(all)
    }

    pub async fn verify_credentials(&self) -> Result<(), TuyaCloudError> {
        self.access_token().await.map(|_| ())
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
        let result = self
            .request(
                CloudRequestCategory::Command,
                reqwest::Method::POST,
                &format!("/v1.0/iot-03/devices/{id}/commands"),
                Some(body),
            )
            .await?;
        if result.as_bool() != Some(true) {
            return Err(TuyaCloudError::Api {
                code: 0,
                classification: "command_rejected",
                message: "Tuya Cloud did not accept the command batch".into(),
            });
        }
        Ok(())
    }

    pub async fn fetch_status(
        &self,
        device_id: &str,
    ) -> Result<Vec<TuyaCloudStatusItem>, TuyaCloudError> {
        let id = encode_path_segment(device_id)?;
        let result = self
            .request(
                CloudRequestCategory::Status,
                reqwest::Method::GET,
                &format!("/v1.0/iot-03/devices/{id}/status"),
                None,
            )
            .await?;
        if !result.is_array() {
            return Err(TuyaCloudError::Response);
        }
        serde_json::from_value(result).map_err(|_| TuyaCloudError::Response)
    }

    pub async fn fetch_specification(
        &self,
        device_id: &str,
    ) -> Result<TuyaCloudSpecification, TuyaCloudError> {
        let id = encode_path_segment(device_id)?;
        let result = self
            .request(
                CloudRequestCategory::Specification,
                reqwest::Method::GET,
                &format!("/v1.0/iot-03/devices/{id}/specification"),
                None,
            )
            .await?;
        parse_specification(&result)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TuyaCloudSpecItem {
    pub code: String,
    #[serde(rename = "type", default)]
    pub value_type: String,
    #[serde(default)]
    pub values: Value,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TuyaCloudSpecification {
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub functions: Vec<TuyaCloudSpecItem>,
    #[serde(default)]
    pub status: Vec<TuyaCloudSpecItem>,
}

#[cfg(test)]
#[path = "../test/tuya_cloud.rs"]
mod tests;
