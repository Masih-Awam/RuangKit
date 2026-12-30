//! Single canonical command router shared by REST, generic MQTT, Home
//! Assistant and the legacy RuangKit bridge. Commands are validated against
//! the canonical capability model, deduplicated per principal/requestId,
//! serialized per device, and only marked confirmed from observed state.

use crate::domain::{
    validate_capability_value, CanonicalEvent, Capability, CapabilityKind, CommandRequest,
    CommandStatus, CommandView, DeviceView,
};

use crate::registry::{self, now_iso};
use crate::AppState;
use rusqlite::OptionalExtension;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

#[derive(Debug)]
pub enum CommandError {
    BadRequest(String),
    Unprocessable(String),
    NotFound(String),
    Conflict(String),
    Unavailable(String),
}

#[derive(Debug)]
pub struct SubmitOutcome {
    pub command: CommandView,
    pub replay: bool,
}

#[derive(Default)]
pub struct CommandLocks {
    locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

impl CommandLocks {
    pub fn lock_for(&self, device_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.locks.lock().expect("command lock table poisoned");
        if locks.len() > 4096 {
            locks.retain(|_, lock| Arc::strong_count(lock) > 1);
        }
        locks
            .entry(device_id.to_owned())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }
}

fn command_timeout_seconds() -> u64 {
    std::env::var("CORE_COMMAND_TIMEOUT_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(30)
        .clamp(1, 300)
}

fn command_ttl_seconds() -> i64 {
    std::env::var("CORE_COMMAND_RETENTION_SECONDS")
        .ok()
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(3600)
        .clamp(300, 86_400)
}

fn event(state: &AppState, event_type: &str, device_id: &str, payload: Value) -> CanonicalEvent {
    CanonicalEvent {
        event_type: event_type.to_owned(),
        core_id: state.core_id.clone(),
        device_id: device_id.to_owned(),
        payload,
        timestamp: now_iso(),
    }
}

pub fn emit_command_event(state: &AppState, command: &CommandView) {
    let _ = state.events.send(event(
        state,
        "command_updated",
        &command.device_id,
        json!({
            "id": command.id,
            "requestId": command.request_id,
            "status": command.status.as_str(),
            "capability": command.capability,
            "error": command.error,
            "principal": command.principal,
        }),
    ));
}

fn select_dispatch_binding(
    db: &rusqlite::Connection,
    device_id: &str,
    endpoint: &str,
    capability_id: &str,
) -> Result<Result<(String, String, Value), CommandError>, String> {
    let bindings = registry::load_device_bindings(db, device_id)?;
    let mut had_mapping = false;
    for (adapter, native_id, _endpoint, _priority) in bindings {
        let Some(mapping) =
            registry::mapping_for(db, device_id, endpoint, capability_id, &adapter)?
        else {
            continue;
        };
        had_mapping = true;
        let ready = match adapter.as_str() {
            registry::ADAPTER_TUYA_LOCAL => {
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
            registry::ADAPTER_TUYA_CLOUD => {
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
            registry::ADAPTER_ZIGBEE => {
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
            registry::ADAPTER_GENERIC_MQTT => {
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
            return Ok(Ok((adapter, native_id, mapping)));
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

pub async fn submit_command(
    state: &AppState,
    device_id: &str,
    principal: &str,
    request: CommandRequest,
) -> Result<SubmitOutcome, CommandError> {
    let endpoint = request.endpoint.clone().unwrap_or_default();
    registry::validate_command_identity(&request.request_id, &request.capability, &endpoint)
        .map_err(CommandError::BadRequest)?;
    if !crate::domain::valid_device_id(device_id) {
        return Err(CommandError::BadRequest("Invalid device ID".into()));
    }
    if let Some(value) = &request.expires_at {
        registry::parse_expiry(value).map_err(|error| {
            if error == "Command request is expired" {
                CommandError::Unprocessable(error)
            } else {
                CommandError::BadRequest(error)
            }
        })?;
    }
    let capability_id = request.capability.clone();
    let value = request.value.clone();
    let request_id = request.request_id.clone();
    let ttl = command_ttl_seconds();

    let db = state.db.lock().await;
    let _ = registry::cleanup_expired_commands(&db);
    if let Some(existing) = registry::find_command_by_request(&db, principal, &request_id)
        .map_err(CommandError::BadRequest)?
    {
        let existing_endpoint = existing.endpoint.clone().unwrap_or_default();
        if existing.device_id == device_id
            && existing.capability == capability_id
            && existing_endpoint == endpoint
            && crate::domain::values_equal(&existing.value, &value)
        {
            let mut replay = existing;
            replay.idempotent_replay = Some(true);
            return Ok(SubmitOutcome {
                command: replay,
                replay: true,
            });
        }
        return Err(CommandError::Conflict(
            "requestId was already used with a different command payload".into(),
        ));
    }
    if !registry::device_exists(&db, device_id).map_err(CommandError::BadRequest)? {
        return Err(CommandError::NotFound("Unknown device".into()));
    }
    let capability = registry::capability_for(&db, device_id, &endpoint, &capability_id)
        .map_err(CommandError::BadRequest)?
        .ok_or_else(|| CommandError::Unprocessable("Unknown capability".into()))?;
    if capability.kind == CapabilityKind::Event {
        return Err(CommandError::Unprocessable(
            "Event capabilities cannot be commanded".into(),
        ));
    }
    validate_capability_value(&capability, &value).map_err(CommandError::Unprocessable)?;
    let _binding = match select_dispatch_binding(&db, device_id, &endpoint, &capability_id)
        .map_err(CommandError::BadRequest)?
    {
        Ok(binding) => binding,
        Err(error) => return Err(error),
    };
    let command = registry::insert_command(
        &db,
        device_id,
        principal,
        &request_id,
        &capability_id,
        &endpoint,
        &value,
        ttl,
    )
    .map_err(CommandError::BadRequest)?;
    drop(db);
    emit_command_event(state, &command);

    let state_clone = state.clone();
    let command_id = command.id.clone();
    let device_id_owned = device_id.to_owned();
    let capability_owned = capability.clone();
    let value_owned = value.clone();
    let endpoint_owned = endpoint.clone();
    tokio::spawn(async move {
        run_dispatch(
            state_clone,
            command_id,
            device_id_owned,
            endpoint_owned,
            capability_owned,
            value_owned,
        )
        .await;
    });

    Ok(SubmitOutcome {
        command,
        replay: false,
    })
}

async fn run_dispatch(
    state: AppState,
    command_id: String,
    device_id: String,
    endpoint: String,
    capability: Capability,
    value: Value,
) {
    let lock = state.command_locks.lock_for(&device_id);
    let _guard = lock.lock().await;

    let binding = {
        let db = state.db.lock().await;
        if !registry::device_exists(&db, &device_id).unwrap_or(false) {
            if let Ok(Some(updated)) = registry::update_command_status(
                &db,
                &command_id,
                CommandStatus::Failed,
                Some("Device was removed before dispatch"),
            ) {
                emit_command_event(&state, &updated);
            }
            return;
        }
        match select_dispatch_binding(&db, &device_id, &endpoint, &capability.id) {
            Ok(Ok(binding)) => binding,
            Ok(Err(error)) => {
                let message = command_error_detail(&error);
                if let Ok(Some(updated)) = registry::update_command_status(
                    &db,
                    &command_id,
                    CommandStatus::Failed,
                    Some(&message),
                ) {
                    emit_command_event(&state, &updated);
                }
                return;
            }
            Err(error) => {
                if let Ok(Some(updated)) = registry::update_command_status(
                    &db,
                    &command_id,
                    CommandStatus::Failed,
                    Some(&error.chars().take(256).collect::<String>()),
                ) {
                    emit_command_event(&state, &updated);
                }
                return;
            }
        }
    };
    let (adapter, native_id, mapping) = binding;
    let result = dispatch_to_adapter(
        &state,
        &adapter,
        &native_id,
        &device_id,
        &capability,
        &value,
        &mapping,
    )
    .await;
    let db = state.db.lock().await;
    match result {
        Ok(()) => {
            if let Ok(Some(updated)) =
                registry::update_command_status(&db, &command_id, CommandStatus::Dispatched, None)
            {
                emit_command_event(&state, &updated);
            }
            drop(db);
            if adapter == registry::ADAPTER_TUYA_LOCAL {
                confirm_tuya_local(&state, &device_id, &native_id, &mapping).await;
            }
            spawn_timeout(state.clone(), command_id, device_id);
        }
        Err(message) => {
            let safe: String = message.chars().take(256).collect();
            if let Ok(Some(updated)) = registry::update_command_status(
                &db,
                &command_id,
                CommandStatus::Failed,
                Some(&safe),
            ) {
                emit_command_event(&state, &updated);
            }
        }
    }
}

fn spawn_timeout(state: AppState, command_id: String, device_id: String) {
    tokio::spawn(async move {
        let timeout = std::time::Duration::from_secs(command_timeout_seconds());
        tokio::select! {
            _ = state.shutdown.cancelled() => return,
            _ = tokio::time::sleep(timeout) => {}
        }
        let db = state.db.lock().await;
        let Some(command) = registry::get_command(&db, &command_id).ok().flatten() else {
            return;
        };
        if command.status == CommandStatus::Dispatched {
            if let Ok(Some(updated)) = registry::update_command_status(
                &db,
                &command_id,
                CommandStatus::Timeout,
                Some("Device confirmation was not observed before the command timeout"),
            ) {
                emit_command_event(&state, &updated);
            }
        }
        let _ = device_id;
    });
}

fn command_error_detail(error: &CommandError) -> String {
    match error {
        CommandError::BadRequest(message)
        | CommandError::Unprocessable(message)
        | CommandError::NotFound(message)
        | CommandError::Conflict(message)
        | CommandError::Unavailable(message) => message.clone(),
    }
}

async fn dispatch_to_adapter(
    state: &AppState,
    adapter: &str,
    native_id: &str,
    device_id: &str,
    capability: &Capability,
    value: &Value,
    mapping: &Value,
) -> Result<(), String> {
    let device_value = registry::convert_to_device(capability, value, mapping)?;
    match adapter {
        registry::ADAPTER_TUYA_LOCAL => {
            let row = {
                let db = state.db.lock().await;
                db.query_row(
                    "SELECT local_key,ip,version FROM tuya_local_devices WHERE device_id=?1",
                    [native_id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                        ))
                    },
                )
                .optional()
                .map_err(|_| "Could not load Tuya Local device".to_owned())?
            };
            let Some((encrypted_key, ip, version_text)) = row else {
                return Err("Tuya Local device is not configured".into());
            };
            let key_text = state
                .secrets
                .decrypt(&encrypted_key)
                .map_err(|_| "Tuya Local key cannot be decrypted".to_owned())?;
            let local_key = crate::api::decode_tuya_local_key(&key_text)
                .ok_or_else(|| "Tuya Local key is invalid".to_owned())?;
            let version = crate::tuya_local::parse_version(&version_text)
                .map_err(|_| "Tuya Local protocol version is invalid".to_owned())?;
            let dp = mapping
                .get("dp")
                .and_then(Value::as_u64)
                .filter(|dp| *dp >= 1 && *dp <= u32::MAX as u64)
                .ok_or_else(|| "Tuya Local capability mapping has no valid dp".to_owned())?
                as u32;
            crate::tuya_local::set_dps(&ip, local_key, version, native_id, dp, device_value)
                .await
                .map_err(|_| "Tuya Local command failed".to_owned())
        }
        registry::ADAPTER_TUYA_CLOUD => {
            let code = mapping
                .get("code")
                .and_then(Value::as_str)
                .filter(|code| !code.is_empty())
                .ok_or_else(|| "Tuya Cloud capability mapping has no code".to_owned())?;
            let (client, _, _) = crate::api::tuya_cloud_client(state).await?;
            let commands = vec![crate::tuya_cloud::TuyaCloudCommand {
                code: code.to_owned(),
                value: device_value,
            }];
            client
                .send_commands(native_id, &commands)
                .await
                .map_err(|_| "Tuya Cloud command failed".to_owned())
        }
        registry::ADAPTER_ZIGBEE => {
            let property = mapping
                .get("property")
                .and_then(Value::as_str)
                .filter(|property| !property.is_empty())
                .ok_or_else(|| "Zigbee capability mapping has no property".to_owned())?;
            let base = crate::api::zigbee_base_topic(state).await?;
            let friendly: Option<String> = {
                let db = state.db.lock().await;
                db.query_row(
                    "SELECT friendly_name FROM zigbee_devices WHERE ieee_address=?1",
                    [native_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|_| "Could not read Zigbee device".to_owned())?
            };
            let friendly = friendly.unwrap_or_else(|| native_id.to_owned());
            if friendly.is_empty()
                || friendly.contains(['#', '+', '/', '\0'])
                || friendly.contains("..")
                || matches!(friendly.as_str(), "bridge" | "request" | "response")
            {
                return Err("Zigbee device topic is invalid".into());
            }
            let mut payload = Map::new();
            payload.insert(property.to_owned(), device_value);
            let payload = Value::Object(payload);
            crate::api::publish_configured_mqtt(
                state,
                true,
                &format!("{base}/{friendly}/set"),
                payload,
            )
            .await
        }
        registry::ADAPTER_GENERIC_MQTT => {
            let topic = mapping
                .get("commandTopic")
                .and_then(Value::as_str)
                .ok_or_else(|| "Generic MQTT capability has no command topic".to_owned())?;
            registry::validate_device_topic(topic)?;
            let payload_text =
                if let Some(template) = mapping.get("payloadTemplate").and_then(Value::as_str) {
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
            crate::api::publish_configured_mqtt(state, false, topic, Value::String(payload_text))
                .await
        }
        _ => Err("Unsupported adapter".into()),
    }
}

async fn confirm_tuya_local(state: &AppState, device_id: &str, native_id: &str, mapping: &Value) {
    let dp = mapping
        .get("dp")
        .and_then(Value::as_u64)
        .map(|dp| dp as u32);
    let row = {
        let db = state.db.lock().await;
        db.query_row(
            "SELECT local_key,ip,version FROM tuya_local_devices WHERE device_id=?1",
            [native_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()
        .ok()
        .flatten()
    };
    let (Some((encrypted_key, ip, version_text)), Some(_dp)) = (row, dp) else {
        return;
    };
    let Ok(key_text) = state.secrets.decrypt(&encrypted_key) else {
        return;
    };
    let Some(local_key) = crate::api::decode_tuya_local_key(&key_text) else {
        return;
    };
    let Ok(version) = crate::tuya_local::parse_version(&version_text) else {
        return;
    };
    let Ok(dps) = crate::tuya_local::query_dps(&ip, local_key, version).await else {
        return;
    };
    let observed_at = now_iso();
    let db = state.db.lock().await;
    let _ = db.execute(
        "UPDATE tuya_local_devices SET dps_json=?2,online=1,updated_at=?3 WHERE device_id=?1",
        rusqlite::params![native_id, dps.to_string(), observed_at],
    );
    if let Ok(outcome) = registry::refresh_legacy_state(&db, &state.core_id, device_id) {
        for updated in outcome.events {
            let _ = state.events.send(updated);
        }
    }
}

/// Load a device view with a bounded per-device capability check used by the
/// MQTT/HA transports to validate target identities.
pub fn device_view_for_target(
    db: &rusqlite::Connection,
    core_id: &str,
    device_id: &str,
) -> Result<Option<DeviceView>, String> {
    registry::device_view(db, core_id, device_id)
}

#[cfg(test)]
#[path = "../test/command.rs"]
mod tests;
