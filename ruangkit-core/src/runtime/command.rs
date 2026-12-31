//! Composition-root implementations of the application-owned command ports.

use crate::runtime::adapters;
use crate::AppState;
use futures_util::future::BoxFuture;
use rk_application::{
    CommandDispatcher, CommandError, CommandEvents, CommandRepository, CommandService,
    DispatchBinding, DispatchFailure, DispatchReceipt, SubmitOutcome,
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
            "errorCode": command.error_code,
            "errorStage": command.error_stage,
            "errorKind": command.error_kind,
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

    fn update_command_outcome<'a>(
        &'a self,
        command_id: &'a str,
        status: CommandStatus,
        error: Option<&'a str>,
        error_code: Option<&'a str>,
        error_stage: Option<&'a str>,
        error_kind: Option<&'a str>,
        dispatch_generation: Option<u64>,
        sent_at: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>> {
        Box::pin(async move {
            let db = self.db.lock().await;
            crate::registry::update_command_outcome(
                &db,
                command_id,
                status,
                error,
                error_code,
                error_stage,
                error_kind,
                dispatch_generation,
                sent_at,
            )
        })
    }

    fn record_dispatch_config_revision<'a>(
        &'a self,
        command_id: &'a str,
        revision: i64,
    ) -> BoxFuture<'a, Result<(), String>> {
        Box::pin(async move {
            let db = self.db.lock().await;
            crate::registry::set_command_dispatch_config_revision(&db, command_id, revision)
        })
    }

    fn confirm_from_fresh_state<'a>(
        &'a self,
        command_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>> {
        Box::pin(async move {
            let db = self.db.lock().await;
            crate::registry::confirm_command_from_fresh_state(&db, &self.core_id, command_id)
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
    let candidates = {
        let db = state.db.lock().await;
        if let Err(message) = crate::registry::ensure_device_isolation(&db, device_id) {
            return Ok(Err(CommandError::Conflict(message)));
        }
        let bindings = crate::registry::load_device_bindings(&db, device_id)?;
        if bindings.iter().any(|binding| {
            matches!(
                binding.0.as_str(),
                crate::registry::ADAPTER_TUYA_LOCAL | crate::registry::ADAPTER_TUYA_CLOUD
            )
        }) {
            let Some((adapter, native_id, _endpoint, _priority)) = bindings.into_iter().next()
            else {
                return Ok(Err(CommandError::Unprocessable(
                    "Device has no adapter binding".into(),
                )));
            };
            let Some(mapping) =
                crate::registry::mapping_for(&db, device_id, endpoint, capability_id, &adapter)?
            else {
                return Ok(Err(CommandError::Unprocessable(
                    "Capability is not supported by this device".into(),
                )));
            };
            let cloud_ready = adapter == crate::registry::ADAPTER_TUYA_LOCAL
                || db
                    .query_row(
                        "SELECT COUNT(*) FROM tuya_cloud_config WHERE id='default' AND client_id!='' AND enabled!=0",
                        [],
                        |row| row.get::<_, i64>(0),
                    )
                    .unwrap_or(0)
                    > 0;
            vec![(adapter, native_id, mapping, cloud_ready)]
        } else {
            let mut list = Vec::new();
            for (adapter, native_id, _endpoint, _priority) in bindings {
                if let Some(mapping) =
                    crate::registry::mapping_for(&db, device_id, endpoint, capability_id, &adapter)?
                {
                    let ready = match adapter.as_str() {
                        crate::registry::ADAPTER_ZIGBEE => db
                            .query_row(
                                "SELECT COUNT(*) FROM zigbee_config WHERE id='default' AND broker_url!=''",
                                [],
                                |row| row.get::<_, i64>(0),
                            )
                            .unwrap_or(0)
                            > 0,
                        crate::registry::ADAPTER_GENERIC_MQTT => db
                            .query_row(
                                "SELECT COUNT(*) FROM mqtt_config WHERE id='default' AND broker_url!=''",
                                [],
                                |row| row.get::<_, i64>(0),
                            )
                            .unwrap_or(0)
                            > 0,
                        _ => false,
                    };
                    list.push((adapter, native_id, mapping, ready));
                }
            }
            list
        }
    };
    if candidates.is_empty() {
        return Ok(Err(CommandError::Unprocessable(
            "Capability is not supported by this device".into(),
        )));
    }
    for (adapter, native_id, mapping, configured) in candidates {
        let ready = if adapter == crate::registry::ADAPTER_TUYA_LOCAL {
            let handle = state.tuya_sessions.lock().await.get(&native_id).cloned();
            match handle {
                Some(handle) => {
                    let status = handle.status();
                    status.state == crate::tuya_session::SessionState::Ready
                        && status.last_inbound_at.is_some()
                }
                None => false,
            }
        } else {
            configured
        };
        if ready {
            return Ok(Ok(DispatchBinding {
                adapter,
                native_id,
                mapping,
            }));
        }
        if matches!(
            adapter.as_str(),
            crate::registry::ADAPTER_TUYA_LOCAL | crate::registry::ADAPTER_TUYA_CLOUD
        ) {
            return Ok(Err(CommandError::Unavailable(
                "Device adapter is not configured or unavailable".into(),
            )));
        }
    }
    Ok(Err(CommandError::Unavailable(
        "Device adapter is not configured or unavailable".into(),
    )))
}

use rusqlite::OptionalExtension;

fn dispatch_deadline(expires_at: &str) -> tokio::time::Instant {
    let now = tokio::time::Instant::now();
    let remaining = chrono::DateTime::parse_from_rfc3339(expires_at)
        .ok()
        .map(|time| time.with_timezone(&chrono::Utc))
        .and_then(|expiry| (expiry - chrono::Utc::now()).to_std().ok())
        .unwrap_or_else(|| std::time::Duration::from_secs(5));
    now + remaining
        .min(std::time::Duration::from_secs(5))
        .max(std::time::Duration::from_millis(1))
}

fn local_failure(error: crate::tuya_local_error::TuyaLocalError) -> DispatchFailure {
    if error.write_may_be_sent {
        return DispatchFailure::unknown_outcome(
            error.code_str(),
            error.stage,
            error.detail.clone(),
        );
    }
    match error.code {
        crate::tuya_local_error::TuyaLocalErrorCode::ProtocolError
        | crate::tuya_local_error::TuyaLocalErrorCode::AuthFailed
        | crate::tuya_local_error::TuyaLocalErrorCode::UnsupportedVersion
        | crate::tuya_local_error::TuyaLocalErrorCode::IrUnsupportedProfile => {
            DispatchFailure::rejected(error.code_str(), error.stage, error.detail.clone())
        }
        _ => DispatchFailure::not_sent(error.code_str(), error.stage, error.detail.clone()),
    }
}

fn cloud_failure(error: crate::tuya_cloud::TuyaCloudError) -> DispatchFailure {
    let code = error.code();
    let stage = error.stage();
    let message = error.safe_message();
    if error.write_may_be_sent() {
        DispatchFailure::unknown_outcome(code, stage, message)
    } else if error.retryable() || matches!(error, crate::tuya_cloud::TuyaCloudError::Region) {
        DispatchFailure::not_sent(code, stage, message)
    } else {
        DispatchFailure::rejected(code, stage, message)
    }
}

fn action_value_is_press(value: &Value) -> bool {
    value.as_str() == Some("press")
}

fn publish_failure(message: &str) -> DispatchFailure {
    let lower = message.to_ascii_lowercase();
    if lower.contains("not configured")
        || lower.contains("missing")
        || lower.contains("invalid")
        || lower.contains("decrypt")
    {
        DispatchFailure::not_sent("TUYA_COMMAND_NOT_SENT", "adapter_config", message)
    } else {
        DispatchFailure::unknown_outcome("TUYA_COMMAND_UNKNOWN_OUTCOME", "publish", message)
    }
}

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
        expires_at: &'a str,
    ) -> BoxFuture<'a, Result<DispatchReceipt, DispatchFailure>> {
        Box::pin(async move {
            let device_value =
                crate::registry::convert_to_device(capability, value, &binding.mapping).map_err(
                    |error| DispatchFailure::not_sent("TUYA_INVALID_VALUE", "convert", error),
                )?;
            let is_ir_action = binding.mapping.get("irCodeId").is_some();
            if is_ir_action && !action_value_is_press(value) {
                return Err(DispatchFailure::not_sent(
                    "TUYA_IR_UNSUPPORTED_ACTION",
                    "validate_action",
                    "IR action capability only accepts the exact value \"press\"",
                ));
            }
            // Re-validate ownership/enabled and arbiter availability immediately
            // before any network write; a queued command must not transmit after
            // the device was disabled, removed, or an IR study took ownership.
            let _operation = {
                if binding.adapter == crate::registry::ADAPTER_TUYA_LOCAL {
                    let db = self.db.lock().await;
                    crate::registry::ensure_device_isolation(&db, device_id).map_err(
                        |message| {
                            DispatchFailure::not_sent("TUYA_BINDING_CONFLICT", "isolation", message)
                        },
                    )?;
                    if !crate::registry::device_exists(&db, device_id).unwrap_or(false) {
                        return Err(DispatchFailure::not_sent(
                            "TUYA_DEVICE_REMOVED",
                            "validate_device",
                            "Device was removed before dispatch",
                        ));
                    }
                    let enabled: Option<i64> = db
                        .query_row(
                            "SELECT enabled FROM tuya_local_devices WHERE device_id=?1",
                            [&binding.native_id],
                            |row| row.get(0),
                        )
                        .optional()
                        .ok()
                        .flatten();
                    if enabled != Some(1) {
                        return Err(DispatchFailure::not_sent(
                            "TUYA_LOCAL_DEVICE_DISABLED",
                            "validate_device",
                            "Tuya Local device is disabled or no longer enrolled",
                        ));
                    }
                    if crate::registry::has_pending_ir_cleanup(&db, device_id).unwrap_or(false) {
                        return Err(DispatchFailure::not_sent(
                            "TUYA_IR_CLEANUP_REQUIRED",
                            "validate_cleanup",
                            "IR cleanup remediation is pending for this device",
                        ));
                    }
                }
                self.device_arbiter
                    .try_acquire(
                        device_id,
                        crate::runtime::operations::OperationKind::Command,
                        None,
                    )
                    .map_err(|busy| {
                        DispatchFailure::not_sent(
                            busy.code(),
                            "arbiter",
                            if busy == crate::runtime::operations::ArbiterBusy::IrLearn {
                                "IR learning currently owns this device"
                            } else {
                                "Another device operation is in progress"
                            },
                        )
                    })?
            };
            match binding.adapter.as_str() {
                crate::registry::ADAPTER_TUYA_LOCAL => {
                    let handle = self
                        .tuya_sessions
                        .lock()
                        .await
                        .get(&binding.native_id)
                        .cloned()
                        .ok_or_else(|| {
                            DispatchFailure::not_sent(
                                "TUYA_LAN_UNREACHABLE",
                                "session",
                                "Tuya Local session is not running",
                            )
                        })?;
                    if handle.status().state != crate::tuya_session::SessionState::Ready {
                        return Err(DispatchFailure::not_sent(
                            "TUYA_LAN_UNREACHABLE",
                            "session",
                            "Tuya Local session is not ready",
                        ));
                    }
                    if is_ir_action {
                        let record = {
                            let db = self.db.lock().await;
                            crate::registry::resolve_ir_action(&db, device_id, &binding.mapping)
                                .map_err(|error| {
                                    DispatchFailure::not_sent(
                                        "TUYA_IR_NOT_FOUND",
                                        "resolve_ir",
                                        error,
                                    )
                                })?
                        };
                        if record.view.encoding_format
                            != crate::tuya_ir::IR_ENCODING_WIFI_SYSTEM_BASE64
                            || record.view.profile != crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM
                        {
                            return Err(DispatchFailure::not_sent(
                                "TUYA_IR_UNSUPPORTED_PROFILE",
                                "validate_profile",
                                "Unsupported IR code profile",
                            ));
                        }
                        let payload = crate::tuya_ir::playback_payload(
                            &record.raw_code,
                            record.view.head.as_deref(),
                            1,
                        )
                        .map_err(local_failure)?;
                        let generation = handle.status().generation;
                        let deadline = dispatch_deadline(expires_at);
                        let receipt = handle
                            .set_dp_fenced(
                                crate::tuya_ir::DP_IR_CONTROL,
                                Value::String(payload),
                                crate::tuya_session::SetDpOptions {
                                    expected_generation: Some(generation),
                                    deadline: Some(deadline),
                                    cancel: None,
                                },
                            )
                            .await
                            .map_err(local_failure)?;
                        Ok(DispatchReceipt {
                            generation: Some(receipt.generation),
                            sent_at: Some(receipt.sent_at),
                            boundary_sequence: Some(receipt.boundary_sequence),
                            config_revision: None,
                        })
                    } else {
                        let dp = binding
                            .mapping
                            .get("dp")
                            .and_then(Value::as_u64)
                            .filter(|dp| *dp >= 1 && *dp <= u32::MAX as u64)
                            .ok_or_else(|| {
                                DispatchFailure::not_sent(
                                    "TUYA_INVALID_MAPPING",
                                    "validate_mapping",
                                    "Tuya Local capability mapping has no valid dp",
                                )
                            })? as u32;
                        let generation = handle.status().generation;
                        let deadline = dispatch_deadline(expires_at);
                        let receipt = handle
                            .set_dp_fenced(
                                dp,
                                device_value,
                                crate::tuya_session::SetDpOptions {
                                    expected_generation: Some(generation),
                                    deadline: Some(deadline),
                                    cancel: None,
                                },
                            )
                            .await
                            .map_err(local_failure)?;
                        Ok(DispatchReceipt {
                            generation: Some(receipt.generation),
                            sent_at: Some(receipt.sent_at),
                            boundary_sequence: Some(receipt.boundary_sequence),
                            config_revision: None,
                        })
                    }
                }
                crate::registry::ADAPTER_TUYA_CLOUD => {
                    let code = binding
                        .mapping
                        .get("code")
                        .and_then(Value::as_str)
                        .filter(|code| !code.is_empty() && code.len() <= 128)
                        .ok_or_else(|| {
                            DispatchFailure::not_sent(
                                "TUYA_INVALID_MAPPING",
                                "validate_mapping",
                                "Tuya Cloud capability mapping has no valid code",
                            )
                        })?;
                    let revision = {
                        let db = self.db.lock().await;
                        let ready = db
                            .query_row(
                                "SELECT COUNT(*) FROM tuya_cloud_config WHERE id='default' AND client_id!='' AND enabled!=0",
                                [],
                                |row| row.get::<_, i64>(0),
                            )
                            .unwrap_or(0)
                            > 0;
                        if !ready {
                            return Err(DispatchFailure::not_sent(
                                "TUYA_CLOUD_UNAVAILABLE",
                                "validate_cloud",
                                "Tuya Cloud is not configured or disabled",
                            ));
                        }
                        let revision = crate::registry::cloud_config_revision(&db).ok().flatten();
                        let synced: i64 = db
                            .query_row(
                                "SELECT COUNT(*) FROM tuya_cloud_devices WHERE id=?1 AND account_revision=COALESCE(?2,0)",
                                rusqlite::params![&binding.native_id, revision],
                                |row| row.get(0),
                            )
                            .unwrap_or(0);
                        if synced == 0 {
                            return Err(DispatchFailure::not_sent(
                                "TUYA_CLOUD_INVENTORY_STALE",
                                "validate_inventory",
                                "Cloud inventory has not been synchronized for the active account configuration",
                            ));
                        }
                        revision
                    };
                    let (client, _, _) =
                        adapters::tuya_cloud_client(self).await.map_err(|message| {
                            DispatchFailure::not_sent("TUYA_CLOUD_UNAVAILABLE", "config", message)
                        })?;
                    let commands = vec![crate::tuya_cloud::TuyaCloudCommand {
                        code: code.to_owned(),
                        value: device_value,
                    }];
                    // Recheck config revision immediately before network send.
                    {
                        let db = self.db.lock().await;
                        if crate::registry::cloud_config_revision(&db).ok().flatten() != revision {
                            return Err(DispatchFailure::not_sent(
                                "TUYA_CLOUD_CONFIG_CHANGED",
                                "validate_cloud",
                                "Tuya Cloud configuration changed before dispatch",
                            ));
                        }
                    }
                    let deadline = dispatch_deadline(expires_at);
                    let result = match tokio::time::timeout_at(
                        deadline,
                        client.send_commands(&binding.native_id, &commands),
                    )
                    .await
                    {
                        Ok(result) => result,
                        Err(_) => Err(crate::tuya_cloud::TuyaCloudError::Transport),
                    };
                    {
                        let db = self.db.lock().await;
                        if crate::registry::cloud_config_revision(&db).ok().flatten() == revision {
                            match &result {
                                Ok(()) => {
                                    let _ = crate::registry::update_cloud_command_result(
                                        &db, "accepted", None,
                                    );
                                }
                                Err(error) => {
                                    let status = if error.write_may_be_sent() {
                                        "unknown"
                                    } else {
                                        "rejected"
                                    };
                                    let _ = crate::registry::update_cloud_command_result(
                                        &db,
                                        status,
                                        Some(error.code()),
                                    );
                                }
                            }
                        }
                    }
                    result.map_err(cloud_failure)?;
                    Ok(DispatchReceipt {
                        generation: None,
                        sent_at: None,
                        boundary_sequence: None,
                        config_revision: revision,
                    })
                }
                crate::registry::ADAPTER_ZIGBEE => {
                    let property = binding
                        .mapping
                        .get("property")
                        .and_then(Value::as_str)
                        .filter(|property| !property.is_empty())
                        .ok_or_else(|| {
                            DispatchFailure::not_sent(
                                "TUYA_INVALID_MAPPING",
                                "validate_mapping",
                                "Zigbee capability mapping has no property",
                            )
                        })?;
                    let base = adapters::zigbee_base_topic(self).await.map_err(|message| {
                        DispatchFailure::not_sent("ZIGBEE_UNAVAILABLE", "config", message)
                    })?;
                    let friendly: Option<String> = {
                        let db = self.db.lock().await;
                        db.query_row(
                            "SELECT friendly_name FROM zigbee_devices WHERE ieee_address=?1",
                            [&binding.native_id],
                            |row| row.get(0),
                        )
                        .optional()
                        .ok()
                        .flatten()
                    };
                    let friendly = friendly.unwrap_or_else(|| binding.native_id.clone());
                    if friendly.is_empty()
                        || friendly.contains(['#', '+', '/', '\0'])
                        || friendly.contains("..")
                        || matches!(friendly.as_str(), "bridge" | "request" | "response")
                    {
                        return Err(DispatchFailure::not_sent(
                            "ZIGBEE_INVALID_TOPIC",
                            "validate_topic",
                            "Zigbee device topic is invalid",
                        ));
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
                    .map_err(|error| publish_failure(&error))?;
                    Ok(DispatchReceipt {
                        generation: None,
                        sent_at: None,
                        boundary_sequence: None,
                        config_revision: None,
                    })
                }
                crate::registry::ADAPTER_GENERIC_MQTT => {
                    let topic = binding
                        .mapping
                        .get("commandTopic")
                        .and_then(Value::as_str)
                        .ok_or_else(|| {
                            DispatchFailure::not_sent(
                                "TUYA_INVALID_MAPPING",
                                "validate_mapping",
                                "Generic MQTT capability has no command topic",
                            )
                        })?;
                    crate::registry::validate_device_topic(topic).map_err(|error| {
                        DispatchFailure::not_sent("MQTT_INVALID_TOPIC", "validate_topic", error)
                    })?;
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
                    adapters::publish_configured_mqtt(
                        self,
                        false,
                        topic,
                        Value::String(payload_text),
                    )
                    .await
                    .map_err(|error| publish_failure(&error))?;
                    Ok(DispatchReceipt {
                        generation: None,
                        sent_at: None,
                        boundary_sequence: None,
                        config_revision: None,
                    })
                }
                _ => Err(DispatchFailure::not_sent(
                    "TUYA_UNSUPPORTED_ADAPTER",
                    "validate_adapter",
                    "Unsupported adapter",
                )),
            }
        })
    }

    fn confirm<'a>(
        &'a self,
        command_id: &'a str,
        device_id: &'a str,
        binding: &'a DispatchBinding,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            if binding.adapter == crate::registry::ADAPTER_TUYA_LOCAL {
                let handle = self
                    .tuya_sessions
                    .lock()
                    .await
                    .get(&binding.native_id)
                    .cloned();
                let Some(handle) = handle else {
                    return;
                };
                if handle.status().state != crate::tuya_session::SessionState::Ready {
                    return;
                }
                // Confirmation uses the actor's QueryResponse event through the
                // single session bridge writer; do not write a second time.
                let _ = tokio::time::timeout(std::time::Duration::from_secs(4), handle.query_dps())
                    .await;
                let _ = (device_id, binding);
            } else if binding.adapter == crate::registry::ADAPTER_TUYA_CLOUD {
                let revision_before = {
                    let db = self.db.lock().await;
                    let current = crate::registry::cloud_config_revision(&db).ok().flatten();
                    let expected =
                        crate::registry::command_dispatch_config_revision(&db, command_id)
                            .ok()
                            .flatten();
                    if let Some(expected) = expected {
                        if current != Some(expected) {
                            return;
                        }
                    }
                    current
                };
                let Ok((client, _, _)) = adapters::tuya_cloud_client(self).await else {
                    return;
                };
                let read_started = now_iso();
                let Ok(status) = client.fetch_status(&binding.native_id).await else {
                    return;
                };
                let mut events = Vec::new();
                {
                    let db = self.db.lock().await;
                    if crate::registry::cloud_config_revision(&db).ok().flatten() != revision_before
                    {
                        return;
                    }
                    if let Ok((_outcome, list)) =
                        crate::runtime::tuya_observation::observe_cloud_status_locked(
                            &db,
                            &self.core_id,
                            &binding.native_id,
                            &status,
                            None,
                            &read_started,
                            "confirm_query",
                        )
                    {
                        events = list;
                    }
                }
                for event in events {
                    let _ = self.events.send(event);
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
