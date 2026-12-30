//! Composition-root implementations of the application-owned command ports.

use crate::runtime::adapters;
use crate::AppState;
use futures_util::future::BoxFuture;
use rk_application::{
    CommandDispatcher, CommandError, CommandEvents, CommandRepository, CommandService,
    DispatchBinding, SubmitOutcome,
};
use rk_domain::{
    CanonicalEvent, Capability, CommandRequest, CommandStatus, CommandView, DeviceView,
};
use serde_json::{json, Map, Value};
use std::sync::Arc;

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn command_event(state: &AppState, command: &CommandView) -> CanonicalEvent {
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
            "principal": command.principal,
        }),
        timestamp: now_iso(),
    }
}

impl CommandRepository for AppState {
    fn cleanup_expired_commands(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            let db = self.db.lock().await;
            let _ = crate::registry::cleanup_expired_commands(&db);
        })
    }

    fn find_command_by_request<'a>(
        &'a self,
        principal: &'a str,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>> {
        Box::pin(async move {
            let db = self.db.lock().await;
            crate::registry::find_command_by_request(&db, principal, request_id)
        })
    }

    fn device_exists<'a>(&'a self, device_id: &'a str) -> BoxFuture<'a, Result<bool, String>> {
        Box::pin(async move {
            let db = self.db.lock().await;
            crate::registry::device_exists(&db, device_id)
        })
    }

    fn capability_for<'a>(
        &'a self,
        device_id: &'a str,
        endpoint: &'a str,
        capability_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<Capability>, String>> {
        Box::pin(async move {
            let db = self.db.lock().await;
            crate::registry::capability_for(&db, device_id, endpoint, capability_id)
        })
    }

    fn insert_command<'a>(
        &'a self,
        device_id: &'a str,
        principal: &'a str,
        request_id: &'a str,
        capability_id: &'a str,
        endpoint: &'a str,
        value: &'a Value,
        ttl_seconds: i64,
    ) -> BoxFuture<'a, Result<CommandView, String>> {
        Box::pin(async move {
            let db = self.db.lock().await;
            crate::registry::insert_command(
                &db,
                device_id,
                principal,
                request_id,
                capability_id,
                endpoint,
                value,
                ttl_seconds,
            )
        })
    }

    fn update_command_status<'a>(
        &'a self,
        command_id: &'a str,
        status: CommandStatus,
        error: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>> {
        Box::pin(async move {
            let db = self.db.lock().await;
            crate::registry::update_command_status(&db, command_id, status, error)
        })
    }

    fn get_command<'a>(
        &'a self,
        command_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>> {
        Box::pin(async move {
            let db = self.db.lock().await;
            crate::registry::get_command(&db, command_id)
        })
    }
}

impl CommandEvents for AppState {
    fn emit_command_updated(&self, command: &CommandView) {
        let _ = self.events.send(command_event(self, command));
    }
}

async fn select_dispatch_binding(
    state: &AppState,
    device_id: &str,
    endpoint: &str,
    capability_id: &str,
) -> Result<Result<DispatchBinding, CommandError>, String> {
    let db = state.db.lock().await;
    let bindings = crate::registry::load_device_bindings(&db, device_id)?;
    let mut had_mapping = false;
    for (adapter, native_id, _endpoint, _priority) in bindings {
        let Some(mapping) =
            crate::registry::mapping_for(&db, device_id, endpoint, capability_id, &adapter)?
        else {
            continue;
        };
        had_mapping = true;
        let ready = match adapter.as_str() {
            crate::registry::ADAPTER_TUYA_LOCAL => {
                db.query_row(
                    "SELECT COUNT(*) FROM tuya_local_devices WHERE device_id=?1",
                    [&native_id],
                    |row| row.get::<_, i64>(0),
                )
                .optional()
                .ok()
                .flatten()
                .unwrap_or(0)
                    > 0
            }
            crate::registry::ADAPTER_TUYA_CLOUD => {
                db.query_row(
                    "SELECT COUNT(*) FROM tuya_cloud_config WHERE id='default' AND client_id!=''",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .optional()
                .ok()
                .flatten()
                .unwrap_or(0)
                    > 0
            }
            crate::registry::ADAPTER_ZIGBEE => {
                db.query_row(
                    "SELECT COUNT(*) FROM zigbee_config WHERE id='default' AND broker_url!=''",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .optional()
                .ok()
                .flatten()
                .unwrap_or(0)
                    > 0
            }
            crate::registry::ADAPTER_GENERIC_MQTT => {
                db.query_row(
                    "SELECT COUNT(*) FROM mqtt_config WHERE id='default' AND broker_url!=''",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .optional()
                .ok()
                .flatten()
                .unwrap_or(0)
                    > 0
            }
            _ => false,
        };
        if ready {
            return Ok(Ok(DispatchBinding {
                adapter,
                native_id,
                mapping,
            }));
        }
    }
    if had_mapping {
        Ok(Err(CommandError::Unavailable(
            "Device adapter is not configured or unavailable".into(),
        )))
    } else {
        Ok(Err(CommandError::Unprocessable(
            "Capability is not supported by this device".into(),
        )))
    }
}

use rusqlite::OptionalExtension;

impl CommandDispatcher for AppState {
    fn select_binding<'a>(
        &'a self,
        device_id: &'a str,
        endpoint: &'a str,
        capability_id: &'a str,
    ) -> BoxFuture<'a, Result<Result<DispatchBinding, CommandError>, String>> {
        Box::pin(select_dispatch_binding(
            self,
            device_id,
            endpoint,
            capability_id,
        ))
    }

    fn dispatch<'a>(
        &'a self,
        binding: &'a DispatchBinding,
        device_id: &'a str,
        capability: &'a Capability,
        value: &'a Value,
    ) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            let device_value =
                crate::registry::convert_to_device(capability, value, &binding.mapping)?;
            match binding.adapter.as_str() {
                crate::registry::ADAPTER_TUYA_LOCAL => {
                    let Some((encrypted_key, ip, version_text)) =
                        adapters::read_tuya_local_config(self, &binding.native_id).await?
                    else {
                        return Err("Tuya Local device is not configured".into());
                    };
                    let key_text = self
                        .secrets
                        .decrypt(&encrypted_key)
                        .map_err(|_| "Tuya Local key cannot be decrypted".to_owned())?;
                    let local_key = crate::tuya_local::decode_local_key(&key_text)
                        .ok_or_else(|| "Tuya Local key is invalid".to_owned())?;
                    let version = crate::tuya_local::parse_version(&version_text)
                        .map_err(|_| "Tuya Local protocol version is invalid".to_owned())?;
                    let dp = binding
                        .mapping
                        .get("dp")
                        .and_then(Value::as_u64)
                        .filter(|dp| *dp >= 1 && *dp <= u32::MAX as u64)
                        .ok_or_else(|| "Tuya Local capability mapping has no valid dp".to_owned())?
                        as u32;
                    crate::tuya_local::set_dps(
                        &ip,
                        local_key,
                        version,
                        &binding.native_id,
                        dp,
                        device_value,
                    )
                    .await
                    .map_err(|_| "Tuya Local command failed".to_owned())
                }
                crate::registry::ADAPTER_TUYA_CLOUD => {
                    let code = binding
                        .mapping
                        .get("code")
                        .and_then(Value::as_str)
                        .filter(|code| !code.is_empty())
                        .ok_or_else(|| "Tuya Cloud capability mapping has no code".to_owned())?;
                    let (client, _, _) = adapters::tuya_cloud_client(self).await?;
                    let commands = vec![crate::tuya_cloud::TuyaCloudCommand {
                        code: code.to_owned(),
                        value: device_value,
                    }];
                    client
                        .send_commands(&binding.native_id, &commands)
                        .await
                        .map_err(|_| "Tuya Cloud command failed".to_owned())
                }
                crate::registry::ADAPTER_ZIGBEE => {
                    let property = binding
                        .mapping
                        .get("property")
                        .and_then(Value::as_str)
                        .filter(|property| !property.is_empty())
                        .ok_or_else(|| "Zigbee capability mapping has no property".to_owned())?;
                    let base = adapters::zigbee_base_topic(self).await?;
                    let friendly: Option<String> = {
                        let db = self.db.lock().await;
                        db.query_row(
                            "SELECT friendly_name FROM zigbee_devices WHERE ieee_address=?1",
                            [&binding.native_id],
                            |row| row.get(0),
                        )
                        .optional()
                        .map_err(|_| "Could not read Zigbee device".to_owned())?
                    };
                    let friendly = friendly.unwrap_or_else(|| binding.native_id.clone());
                    if friendly.is_empty()
                        || friendly.contains(['#', '+', '/', '\0'])
                        || friendly.contains("..")
                        || matches!(friendly.as_str(), "bridge" | "request" | "response")
                    {
                        return Err("Zigbee device topic is invalid".into());
                    }
                    let mut payload = Map::new();
                    payload.insert(property.to_owned(), device_value);
                    adapters::publish_configured_mqtt(
                        self,
                        true,
                        &format!("{base}/{friendly}/set"),
                        Value::Object(payload),
                    )
                    .await
                }
                crate::registry::ADAPTER_GENERIC_MQTT => {
                    let topic = binding
                        .mapping
                        .get("commandTopic")
                        .and_then(Value::as_str)
                        .ok_or_else(|| "Generic MQTT capability has no command topic".to_owned())?;
                    crate::registry::validate_device_topic(topic)?;
                    let payload_text = if let Some(template) = binding
                        .mapping
                        .get("payloadTemplate")
                        .and_then(Value::as_str)
                    {
                        let encoded = match &device_value {
                            Value::String(text) => serde_json::to_string(text).unwrap_or_default(),
                            other => other.to_string(),
                        };
                        template.replacen("{value}", &encoded, 1)
                    } else {
                        let mut object = Map::new();
                        object.insert(capability.id.clone(), device_value);
                        Value::Object(object).to_string()
                    };
                    let _ = device_id;
                    adapters::publish_configured_mqtt(
                        self,
                        false,
                        topic,
                        Value::String(payload_text),
                    )
                    .await
                }
                _ => Err("Unsupported adapter".into()),
            }
        })
    }

    fn confirm<'a>(
        &'a self,
        device_id: &'a str,
        binding: &'a DispatchBinding,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            if binding.adapter != crate::registry::ADAPTER_TUYA_LOCAL {
                return;
            }
            let Some(_dp) = binding.mapping.get("dp").and_then(Value::as_u64) else {
                return;
            };
            let Ok(Some((encrypted_key, ip, version_text))) =
                adapters::read_tuya_local_config(self, &binding.native_id).await
            else {
                return;
            };
            let Ok(key_text) = self.secrets.decrypt(&encrypted_key) else {
                return;
            };
            let Some(local_key) = crate::tuya_local::decode_local_key(&key_text) else {
                return;
            };
            let Ok(version) = crate::tuya_local::parse_version(&version_text) else {
                return;
            };
            let Ok(dps) = crate::tuya_local::query_dps(&ip, local_key, version).await else {
                return;
            };
            let observed_at = now_iso();
            {
                let db = self.db.lock().await;
                let _ = db.execute(
                    "UPDATE tuya_local_devices SET dps_json=?2,online=1,updated_at=?3 WHERE device_id=?1",
                    rusqlite::params![&binding.native_id, dps.to_string(), observed_at],
                );
                if let Ok(outcome) =
                    crate::registry::refresh_legacy_state(&db, &self.core_id, device_id)
                {
                    for updated in outcome.events {
                        let _ = self.events.send(updated);
                    }
                }
            }
        })
    }
}

pub async fn submit_command(
    state: &AppState,
    device_id: &str,
    principal: &str,
    request: CommandRequest,
) -> Result<SubmitOutcome, CommandError> {
    let service = CommandService::new(
        Arc::new(state.clone()),
        Arc::new(state.clone()),
        Arc::new(state.clone()),
        state.command_locks.clone(),
        state.shutdown.clone(),
    );
    service.submit_command(device_id, principal, request).await
}

pub fn device_view_for_target(
    db: &rusqlite::Connection,
    core_id: &str,
    device_id: &str,
) -> Result<Option<DeviceView>, String> {
    crate::registry::device_view(db, core_id, device_id)
}
