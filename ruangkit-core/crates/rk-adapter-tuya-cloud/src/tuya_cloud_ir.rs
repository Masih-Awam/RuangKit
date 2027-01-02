//! Bounded Tuya Cloud IR Control Hub v2.0 client methods.

use super::*;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct TuyaCloudIrRemote {
    #[serde(default)]
    pub remote_id: String,
    #[serde(default)]
    pub remote_name: String,
    #[serde(default)]
    pub category_id: i64,
    #[serde(default)]
    pub brand_id: i64,
    #[serde(default)]
    pub brand_name: String,
    #[serde(default)]
    pub remote_index: i64,
    #[serde(default)]
    pub area_id: Option<i64>,
    #[serde(default)]
    pub operator_id: Option<i64>,
    #[serde(default)]
    pub is_diy: Option<bool>,
}

impl TuyaCloudIrRemote {
    /// Authoritative remote classification:
    /// - explicit `is_diy` if provided by vendor
    /// - `preset` when non-zero `brand_id` and `remote_index` are present
    /// - `unknown` otherwise (never guess DIY without vendor proof)
    pub fn remote_kind(&self) -> &'static str {
        match self.is_diy {
            Some(true) => "diy",
            Some(false) => "preset",
            None if self.brand_id > 0 && self.remote_index > 0 => "preset",
            None => "unknown",
        }
    }

    pub fn resolved_is_diy(&self) -> bool {
        self.remote_kind() == "diy"
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct TuyaCloudIrKey {
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub key_id: Option<i64>,
    #[serde(default)]
    pub key_name: String,
    #[serde(default)]
    pub standard_key: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct TuyaCloudIrKeysResult {
    #[serde(default)]
    pub brand_id: i64,
    #[serde(default)]
    pub category_id: i64,
    #[serde(default)]
    pub duplicate_power: bool,
    #[serde(default)]
    pub remote_index: i64,
    #[serde(default)]
    pub single_air: bool,
    #[serde(default)]
    pub key_list: Vec<TuyaCloudIrKey>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct TuyaCloudIrLearnedCode {
    pub id: String,
    pub key_name: String,
    pub code: String,
}

impl TuyaCloudClient {
    pub async fn list_ir_remotes(
        &self,
        infrared_id: &str,
    ) -> Result<Vec<TuyaCloudIrRemote>, TuyaCloudError> {
        let id = encode_path_segment(infrared_id)?;
        let result = self
            .request(
                CloudRequestCategory::IrInventory,
                reqwest::Method::GET,
                &format!("/v2.0/infrareds/{id}/remotes"),
                None,
            )
            .await?;
        if result.is_null() {
            return Ok(Vec::new());
        }
        let rows: Vec<TuyaCloudIrRemote> =
            serde_json::from_value(result).map_err(|_| TuyaCloudError::Response)?;
        if rows.len() > 500 {
            return Err(TuyaCloudError::Response);
        }
        Ok(rows
            .into_iter()
            .filter(|r| !r.remote_id.is_empty())
            .collect())
    }

    pub async fn list_ir_remote_keys(
        &self,
        infrared_id: &str,
        remote_id: &str,
    ) -> Result<TuyaCloudIrKeysResult, TuyaCloudError> {
        let hid = encode_path_segment(infrared_id)?;
        let rid = encode_path_segment(remote_id)?;
        let result = self
            .request(
                CloudRequestCategory::IrInventory,
                reqwest::Method::GET,
                &format!("/v2.0/infrareds/{hid}/remotes/{rid}/keys"),
                None,
            )
            .await?;
        serde_json::from_value(result).map_err(|_| TuyaCloudError::Response)
    }

    pub async fn send_ir_preset_key(
        &self,
        infrared_id: &str,
        remote_id: &str,
        payload: &Value,
        raw: bool,
    ) -> Result<(), TuyaCloudError> {
        let hid = encode_path_segment(infrared_id)?;
        let rid = encode_path_segment(remote_id)?;
        let suffix = if raw { "raw/command" } else { "command" };
        let body = serde_json::to_vec(payload).map_err(|_| TuyaCloudError::Response)?;
        let result = self
            .request(
                CloudRequestCategory::IrCommand,
                reqwest::Method::POST,
                &format!("/v2.0/infrareds/{hid}/remotes/{rid}/{suffix}"),
                Some(body),
            )
            .await?;
        if result == Value::Bool(false) {
            return Err(TuyaCloudError::Api {
                code: 0,
                classification: "command_rejected",
                message: "Tuya Cloud rejected IR preset command".into(),
            });
        }
        Ok(())
    }

    pub async fn send_ir_ac_command(
        &self,
        infrared_id: &str,
        remote_id: &str,
        payload: &Value,
        scene: bool,
    ) -> Result<(), TuyaCloudError> {
        let hid = encode_path_segment(infrared_id)?;
        let rid = encode_path_segment(remote_id)?;
        let suffix = if scene { "scenes/command" } else { "command" };
        let body = serde_json::to_vec(payload).map_err(|_| TuyaCloudError::Response)?;
        let result = self
            .request(
                CloudRequestCategory::IrCommand,
                reqwest::Method::POST,
                &format!("/v2.0/infrareds/{hid}/air-conditioners/{rid}/{suffix}"),
                Some(body),
            )
            .await?;
        if result == Value::Bool(false) {
            return Err(TuyaCloudError::Api {
                code: 0,
                classification: "command_rejected",
                message: "Tuya Cloud rejected IR AC command".into(),
            });
        }
        Ok(())
    }

    pub async fn get_ir_ac_status(
        &self,
        infrared_id: &str,
        remote_id: &str,
    ) -> Result<Value, TuyaCloudError> {
        let hid = encode_path_segment(infrared_id)?;
        let rid = encode_path_segment(remote_id)?;
        self.request(
            CloudRequestCategory::Status,
            reqwest::Method::GET,
            &format!("/v2.0/infrareds/{hid}/remotes/{rid}/ac/status"),
            None,
        )
        .await
    }

    pub async fn set_ir_learning_state(
        &self,
        infrared_id: &str,
        learning: bool,
    ) -> Result<Option<i64>, TuyaCloudError> {
        let hid = encode_path_segment(infrared_id)?;
        let flag = if learning { "true" } else { "false" };
        let envelope = self
            .request_full(
                CloudRequestCategory::IrLearn,
                reqwest::Method::PUT,
                &format!("/v2.0/infrareds/{hid}/learning-state?state={flag}"),
                None,
            )
            .await?;
        let learning_time = envelope
            .pointer("/result/learning_time")
            .and_then(Value::as_i64)
            .or_else(|| envelope.get("result").and_then(Value::as_i64))
            .or_else(|| envelope.get("t").and_then(Value::as_i64))
            .filter(|ts| *ts > 0);
        if learning && learning_time.is_none() {
            return Err(TuyaCloudError::Response);
        }
        Ok(learning_time)
    }

    pub async fn get_ir_learned_code(
        &self,
        infrared_id: &str,
        learning_time: i64,
    ) -> Result<Option<String>, TuyaCloudError> {
        let hid = encode_path_segment(infrared_id)?;
        let result = self
            .request(
                CloudRequestCategory::IrLearn,
                reqwest::Method::GET,
                &format!("/v2.0/infrareds/{hid}/learning-codes?learning_time={learning_time}"),
                None,
            )
            .await?;
        let code = result
            .get("code")
            .and_then(Value::as_str)
            .or_else(|| result.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned);
        Ok(code)
    }

    pub async fn save_ir_learning_code(
        &self,
        infrared_id: &str,
        payload: &Value,
    ) -> Result<Option<String>, TuyaCloudError> {
        let hid = encode_path_segment(infrared_id)?;
        let body = serde_json::to_vec(payload).map_err(|_| TuyaCloudError::Response)?;
        let result = self
            .request(
                CloudRequestCategory::IrLearn,
                reqwest::Method::POST,
                &format!("/v2.0/infrareds/{hid}/learning-codes"),
                Some(body),
            )
            .await?;
        let remote_id = result
            .get("remote_id")
            .and_then(Value::as_str)
            .or_else(|| result.get("id").and_then(Value::as_str))
            .or_else(|| result.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned);
        Ok(remote_id)
    }

    pub async fn list_ir_learning_codes(
        &self,
        infrared_id: &str,
        remote_id: &str,
    ) -> Result<Vec<TuyaCloudIrLearnedCode>, TuyaCloudError> {
        let hid = encode_path_segment(infrared_id)?;
        let rid = encode_path_segment(remote_id)?;
        let result = self
            .request(
                CloudRequestCategory::IrInventory,
                reqwest::Method::GET,
                &format!("/v2.0/infrareds/{hid}/remotes/{rid}/learning-codes"),
                None,
            )
            .await?;
        let Some(items) = result.as_array() else {
            if result.is_null() {
                return Ok(Vec::new());
            }
            return Err(TuyaCloudError::Response);
        };
        if items.len() > 256 {
            return Err(TuyaCloudError::Response);
        }
        let mut out = Vec::with_capacity(items.len());
        for item in items {
            let id = item
                .get("id")
                .or_else(|| item.get("learn_id"))
                .and_then(Value::as_str)
                .map(str::to_owned)
                .or_else(|| {
                    item.get("id")
                        .or_else(|| item.get("learn_id"))
                        .and_then(Value::as_i64)
                        .map(|n| n.to_string())
                })
                .unwrap_or_default();
            let key_name = item
                .get("key_name")
                .or_else(|| item.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let code = item
                .get("code")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            if !key_name.is_empty() || !id.is_empty() {
                out.push(TuyaCloudIrLearnedCode { id, key_name, code });
            }
        }
        Ok(out)
    }

    pub async fn update_ir_learning_code(
        &self,
        infrared_id: &str,
        remote_id: &str,
        payload: &Value,
    ) -> Result<(), TuyaCloudError> {
        let hid = encode_path_segment(infrared_id)?;
        let rid = encode_path_segment(remote_id)?;
        let body = serde_json::to_vec(payload).map_err(|_| TuyaCloudError::Response)?;
        self.request(
            CloudRequestCategory::IrLearn,
            reqwest::Method::PUT,
            &format!("/v2.0/infrareds/{hid}/remotes/{rid}/learning-codes"),
            Some(body),
        )
        .await
        .map(|_| ())
    }

    pub async fn send_ir_learning_code(
        &self,
        infrared_id: &str,
        remote_id: &str,
        payload: &Value,
    ) -> Result<(), TuyaCloudError> {
        let hid = encode_path_segment(infrared_id)?;
        let rid = encode_path_segment(remote_id)?;
        let body = serde_json::to_vec(payload).map_err(|_| TuyaCloudError::Response)?;
        self.request(
            CloudRequestCategory::IrCommand,
            reqwest::Method::POST,
            &format!("/v2.0/infrareds/{hid}/remotes/{rid}/learning-codes"),
            Some(body),
        )
        .await
        .map(|_| ())
    }
}
