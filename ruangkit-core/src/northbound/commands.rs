use super::*;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GenericSetBody {
    request_id: String,
    capability: String,
    value: Value,
    #[serde(default)]
    endpoint: Option<String>,
    #[serde(default)]
    expires_at: Option<String>,
    #[serde(default)]
    device_id: Option<String>,
    #[serde(default)]
    core_id: Option<String>,
    #[serde(default)]
    timestamp: Option<String>,
}

pub(super) fn ack_payload(
    core_id: &str,
    device_id: &str,
    request_id: &str,
    command_id: Option<&str>,
    status: &str,
    error: Option<&str>,
) -> Vec<u8> {
    json!({
        "schemaVersion": 1,
        "coreId": core_id,
        "deviceId": device_id,
        "requestId": request_id,
        "commandId": command_id,
        "status": status,
        "error": error,
        "timestamp": now_iso(),
    })
    .to_string()
    .into_bytes()
}

pub fn validate_inbound_timestamp(timestamp: &str) -> Result<(), String> {
    let parsed = chrono::DateTime::parse_from_rfc3339(timestamp)
        .map_err(|_| "timestamp must be RFC 3339 UTC".to_owned())?;
    let skew = (chrono::Utc::now() - parsed.with_timezone(&chrono::Utc))
        .num_seconds()
        .unsigned_abs();
    if skew > 300 {
        return Err("timestamp is outside the allowed 300 second clock skew".into());
    }
    Ok(())
}

pub(super) async fn handle_generic_set(
    state: &AppState,
    client: &AsyncClient,
    base: &str,
    packet: &rumqttc::Publish,
) {
    let Some(device_id) = parse_device_set_topic(base, &packet.topic) else {
        return;
    };
    let ack_topic = format!("{base}/devices/{device_id}/ack");
    let publish_ack = |payload: Vec<u8>| {
        let client = client.clone();
        let ack_topic = ack_topic.clone();
        async move {
            let _ = client
                .publish(&ack_topic, QoS::AtLeastOnce, false, payload)
                .await;
        }
    };
    let request_id_best_effort = serde_json::from_slice::<Value>(&packet.payload)
        .ok()
        .and_then(|value| {
            value
                .get("requestId")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_default();
    if packet.retain {
        publish_ack(ack_payload(
            &state.core_id,
            &device_id,
            &request_id_best_effort,
            None,
            "failed",
            Some("Retained command messages are rejected"),
        ))
        .await;
        return;
    }
    if packet.payload.len() > 64 * 1024 {
        publish_ack(ack_payload(
            &state.core_id,
            &device_id,
            &request_id_best_effort,
            None,
            "failed",
            Some("Command payload exceeds 64 KiB"),
        ))
        .await;
        return;
    }
    let parsed: Result<GenericSetBody, _> = serde_json::from_slice(&packet.payload);
    let body = match parsed {
        Ok(body) => body,
        Err(_) => {
            publish_ack(ack_payload(
                &state.core_id,
                &device_id,
                &request_id_best_effort,
                None,
                "failed",
                Some("Malformed command JSON or unsupported fields"),
            ))
            .await;
            return;
        }
    };
    if body
        .device_id
        .as_deref()
        .is_some_and(|target| target != device_id)
    {
        publish_ack(ack_payload(
            &state.core_id,
            &device_id,
            &body.request_id,
            None,
            "failed",
            Some("Command deviceId conflicts with topic device"),
        ))
        .await;
        return;
    }
    if body
        .core_id
        .as_deref()
        .is_some_and(|core| core != state.core_id)
    {
        publish_ack(ack_payload(
            &state.core_id,
            &device_id,
            &body.request_id,
            None,
            "failed",
            Some("Cross-core command rejected"),
        ))
        .await;
        return;
    }
    if let Some(timestamp) = &body.timestamp {
        if let Err(error) = validate_inbound_timestamp(timestamp) {
            publish_ack(ack_payload(
                &state.core_id,
                &device_id,
                &body.request_id,
                None,
                "failed",
                Some(&error),
            ))
            .await;
            return;
        }
    }
    let request = CommandRequest {
        request_id: body.request_id.clone(),
        capability: body.capability,
        value: body.value,
        endpoint: body.endpoint,
        expires_at: body.expires_at,
    };
    match crate::command::submit_command(state, &device_id, "mqtt-gateway", request).await {
        Ok(outcome) => {
            let command = &outcome.command;
            publish_ack(ack_payload(
                &state.core_id,
                &device_id,
                &command.request_id,
                Some(&command.id),
                command.status.as_str(),
                command.error.as_deref(),
            ))
            .await;
        }
        Err(error) => {
            let message = command_error_message(&error);
            publish_ack(ack_payload(
                &state.core_id,
                &device_id,
                &body.request_id,
                None,
                "failed",
                Some(&message),
            ))
            .await;
        }
    }
}

fn command_error_message(error: &crate::command::CommandError) -> String {
    use crate::command::CommandError::*;
    match error {
        BadRequest(message)
        | Unprocessable(message)
        | NotFound(message)
        | Conflict(message)
        | Unavailable(message) => message.clone(),
    }
}

pub(super) async fn handle_ha_set(
    state: &AppState,
    client: &AsyncClient,
    base: &str,
    ha: &HaConfig,
    packet: &rumqttc::Publish,
) {
    let Some((device_id, entity_id)) = parse_ha_set_topic(base, &packet.topic) else {
        return;
    };
    if packet.retain || packet.payload.len() > 16 * 1024 {
        return;
    }
    let entities = match load_ha_entities_for_device(state, base, ha, &device_id).await {
        Ok(entities) => entities,
        Err(_) => return,
    };
    let Some(entity) = entities
        .into_iter()
        .find(|entity| entity.entity_id == entity_id && entity.command_topic.is_some())
    else {
        return;
    };
    let commands = match home_assistant::parse_command(&entity, &packet.payload) {
        Ok(commands) => commands,
        Err(_) => return,
    };
    for command in commands {
        let request = CommandRequest {
            request_id: format!("ha-{}", uuid::Uuid::new_v4().simple()),
            capability: command.capability_id,
            value: command.value,
            endpoint: (!command.endpoint.is_empty()).then_some(command.endpoint),
            expires_at: None,
        };
        let _ = crate::command::submit_command(state, &device_id, "home-assistant", request).await;
    }
    let _ = client;
}

// ---------------------------------------------------------------------------
// Snapshot / discovery helpers
// ---------------------------------------------------------------------------

pub(super) async fn load_ha_entities_for_device(
    state: &AppState,
    base: &str,
    ha: &HaConfig,
    device_id: &str,
) -> Result<Vec<HaEntity>, String> {
    let db = state.db.lock().await;
    let Some(device) = registry::device_view(&db, &state.core_id, device_id)? else {
        return Ok(Vec::new());
    };
    let capabilities = registry::load_capabilities(&db, device_id)?;
    let override_flag = registry::ha_export_override(&db, device_id)?;
    Ok(home_assistant::build_entities_for_device(
        base,
        &state.core_id,
        &ha.discovery_prefix,
        &device,
        override_flag,
        ha.export_zigbee,
        &capabilities,
    ))
}
