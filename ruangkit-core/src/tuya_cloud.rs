use hmac::{Hmac, Mac};
use secrecy::{ExposeSecret, SecretString};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::time::Duration;
use thiserror::Error;
use zeroize::Zeroizing;

const MAX_RESPONSE: usize = 1024 * 1024;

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
}

pub struct TuyaCloudClient {
    client_id: String,
    client_secret: SecretString,
    base_url: String,
    client: reqwest::Client,
}

impl TuyaCloudClient {
    pub fn new(
        region: &str,
        client_id: String,
        client_secret: SecretString,
    ) -> Result<Self, TuyaCloudError> {
        let host = match region.to_ascii_lowercase().as_str() {
            "sg" => "https://openapi.tuyasg.com",
            "us" => "https://openapi.tuyaus.com",
            "eu" | "eu-w" => "https://openapi.tuyaeu.com",
            "in" => "https://openapi.tuyain.com",
            "cn" => "https://openapi.tuyacn.com",
            _ => return Err(TuyaCloudError::Region),
        };
        let client = reqwest::Client::builder()
            .https_only(true)
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| TuyaCloudError::Transport)?;
        Ok(Self {
            client_id,
            client_secret,
            base_url: host.into(),
            client,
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
        let body_digest = format!("{:x}", Sha256::digest(body));
        let string_to_sign = format!(
            "{}\n{}\n\n{}",
            method.to_ascii_uppercase(),
            body_digest,
            path_and_query
        );
        let message = format!(
            "{}{}{}{}{}",
            self.client_id,
            token.unwrap_or(""),
            timestamp,
            nonce,
            string_to_sign
        );
        let mut mac =
            <Hmac<Sha256> as Mac>::new_from_slice(self.client_secret.expose_secret().as_bytes())
                .expect("HMAC accepts all key sizes");
        mac.update(message.as_bytes());
        mac.finalize()
            .into_bytes()
            .iter()
            .map(|b| format!("{b:02X}"))
            .collect()
    }

    pub async fn access_token(&self) -> Result<Zeroizing<String>, TuyaCloudError> {
        let path = "/v1.0/token?grant_type=1";
        let timestamp = chrono::Utc::now().timestamp_millis().to_string();
        let nonce = uuid::Uuid::new_v4().simple().to_string();
        let signature = self.sign("GET", path, b"", &timestamp, None, &nonce);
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
        if !response.status().is_success() {
            return Err(TuyaCloudError::Status);
        }
        if response
            .content_length()
            .is_some_and(|size| size as usize > MAX_RESPONSE)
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
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| TuyaCloudError::Response)?;
        let success = value
            .get("success")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let token = value
            .pointer("/result/access_token")
            .and_then(Value::as_str)
            .filter(|v| !v.is_empty());
        if !success || token.is_none() {
            return Err(TuyaCloudError::Status);
        }
        Ok(Zeroizing::new(token.unwrap_or_default().to_owned()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn client_is_https_only_and_signatures_are_body_bound() {
        let client =
            TuyaCloudClient::new("us", "client".into(), SecretString::new("secret".into()))
                .unwrap();
        let a = client.sign("POST", "/v1.0/test", b"{}", "1", None, "n");
        let b = client.sign("POST", "/v1.0/test", b"{\"changed\":true}", "1", None, "n");
        assert_eq!(a.len(), 64);
        assert_ne!(a, b);
        assert!(
            TuyaCloudClient::new("xx", "client".into(), SecretString::new("secret".into()))
                .is_err()
        );
    }
}
