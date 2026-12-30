use super::*;
use crate::domain::Capability;

fn format_scalar(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::Bool(value) => Some(if *value { "ON".into() } else { "OFF".into() }),
        Value::Number(number) => Some(number.to_string()),
        Value::String(text) => Some(text.clone()),
        _ => None,
    }
}

/// Produce the HA retained state publish for confirmed canonical state. Returns
/// `None` when the required confirmed value is unknown; HA must never receive a
/// fabricated false/zero value.
pub fn state_payload(entity: &HaEntity, state: &Map<String, Value>) -> Option<Vec<u8>> {
    match entity.component.as_str() {
        "switch" => {
            let power = state
                .get(&state_key(&entity.endpoint, "power"))?
                .as_bool()?;
            Some(if power {
                b"ON".to_vec()
            } else {
                b"OFF".to_vec()
            })
        }
        "light" => {
            let power = state
                .get(&state_key(&entity.endpoint, "power"))?
                .as_bool()?;
            let mut payload = Map::new();
            payload.insert(
                "state".into(),
                Value::String(if power { "ON".into() } else { "OFF".into() }),
            );
            if power {
                if let Some(brightness) = state
                    .get(&state_key(&entity.endpoint, "brightness"))
                    .and_then(Value::as_f64)
                {
                    payload.insert(
                        "brightness".into(),
                        json!(canonical_to_ha_brightness(brightness)),
                    );
                }
                if let Some(kelvin) = state
                    .get(&state_key(&entity.endpoint, "color_temperature"))
                    .and_then(Value::as_f64)
                {
                    payload.insert("color_temp_kelvin".into(), json!(kelvin.round() as i64));
                }
                if let Some(color) = state
                    .get(&state_key(&entity.endpoint, "color_rgb"))
                    .and_then(Value::as_object)
                {
                    if let (Some(r), Some(g), Some(b)) = (
                        color.get("r").and_then(Value::as_i64),
                        color.get("g").and_then(Value::as_i64),
                        color.get("b").and_then(Value::as_i64),
                    ) {
                        payload.insert("color".into(), json!({"r": r, "g": g, "b": b}));
                    }
                }
            }
            Some(Value::Object(payload).to_string().into_bytes())
        }
        "binary_sensor" => {
            let capability = entity.capabilities.first()?;
            let value = state
                .get(&state_key(&entity.endpoint, &capability.id))?
                .as_bool()?;
            let on = if capability.id == "contact" {
                // Canonical contact: true = closed, false = open. HA "door"
                // binary_sensor uses ON = open.
                !value
            } else {
                value
            };
            Some(if on { b"ON".to_vec() } else { b"OFF".to_vec() })
        }
        "sensor" => {
            let capability = entity.capabilities.first()?;
            let value = state.get(&state_key(&entity.endpoint, &capability.id))?;
            format_scalar(value).map(|text| text.into_bytes())
        }
        _ => None,
    }
}

pub fn event_payload(capability: &Capability, value: &Value) -> Option<Vec<u8>> {
    let action = value.as_str()?.to_owned();
    let allowed = capability.enum_values.as_ref();
    if let Some(allowed) = allowed {
        if !allowed
            .iter()
            .any(|candidate| candidate.as_str() == Some(action.as_str()))
        {
            return None;
        }
    }
    let _ = capability;
    Some(json!({"event_type": action}).to_string().into_bytes())
}

/// A single translated HA command. HA native entities do not carry request IDs;
/// these are explicit absolute set operations, so duplicates are idempotent.
#[derive(Clone, Debug, PartialEq)]
pub struct HaSetCommand {
    pub endpoint: String,
    pub capability_id: String,
    pub value: Value,
}

pub fn parse_command(entity: &HaEntity, payload: &[u8]) -> Result<Vec<HaSetCommand>, String> {
    if payload.is_empty() || payload.len() > 16 * 1024 {
        return Err("Invalid command payload size".into());
    }
    let writable = |id: &str| -> bool {
        entity
            .capabilities
            .iter()
            .any(|capability| capability.id == id && capability.access.writable())
    };
    match entity.component.as_str() {
        "button" => {
            let capability = entity
                .capabilities
                .first()
                .filter(|capability| {
                    capability.kind == crate::domain::CapabilityKind::Action
                        && capability.access.writable()
                })
                .ok_or_else(|| "Button entity has no writable action capability".to_owned())?;
            let text = std::str::from_utf8(payload)
                .map_err(|_| "Button payload must be UTF-8".to_owned())?
                .trim();
            if !text.is_empty() && !text.eq_ignore_ascii_case("PRESS") {
                return Err("Button commands must be PRESS".into());
            }
            Ok(vec![HaSetCommand {
                endpoint: entity.endpoint.clone(),
                capability_id: capability.id.clone(),
                value: Value::String("press".into()),
            }])
        }
        "switch" => {
            let text = std::str::from_utf8(payload)
                .map_err(|_| "Command payload must be UTF-8".to_owned())?
                .trim();
            let value = match text {
                "ON" => true,
                "OFF" => false,
                _ => return Err("Switch commands must be ON or OFF".into()),
            };
            if !writable("power") {
                return Err("Power is not writable on this device".into());
            }
            Ok(vec![HaSetCommand {
                endpoint: entity.endpoint.clone(),
                capability_id: "power".into(),
                value: Value::Bool(value),
            }])
        }
        "light" => {
            let value: Value = serde_json::from_slice(payload)
                .map_err(|_| "Light command must be JSON".to_owned())?;
            let object = value
                .as_object()
                .ok_or_else(|| "Light command must be a JSON object".to_owned())?;
            if object.is_empty() || object.len() > 4 {
                return Err("Unsupported light command object".into());
            }
            let mut commands = Vec::new();
            for (key, value) in object {
                match key.as_str() {
                    "state" => {
                        let state = value
                            .as_str()
                            .ok_or_else(|| "state must be ON or OFF".to_owned())?;
                        let on = match state {
                            "ON" => true,
                            "OFF" => false,
                            _ => return Err("state must be ON or OFF".into()),
                        };
                        if !writable("power") {
                            return Err("Power is not writable on this device".into());
                        }
                        commands.push(HaSetCommand {
                            endpoint: entity.endpoint.clone(),
                            capability_id: "power".into(),
                            value: Value::Bool(on),
                        });
                    }
                    "brightness" => {
                        let raw = value
                            .as_f64()
                            .filter(|value| value.is_finite() && (0.0..=255.0).contains(value))
                            .ok_or_else(|| "brightness must be 0..255".to_owned())?;
                        if !writable("brightness") {
                            return Err("Brightness is not writable on this device".into());
                        }
                        commands.push(HaSetCommand {
                            endpoint: entity.endpoint.clone(),
                            capability_id: "brightness".into(),
                            value: json!(ha_to_canonical_brightness(raw)),
                        });
                    }
                    "color_temp_kelvin" => {
                        let kelvin = value
                            .as_f64()
                            .filter(|value| value.is_finite() && *value > 0.0)
                            .ok_or_else(|| {
                                "color_temp_kelvin must be a positive number".to_owned()
                            })?;
                        if !writable("color_temperature") {
                            return Err("Color temperature is not writable on this device".into());
                        }
                        commands.push(HaSetCommand {
                            endpoint: entity.endpoint.clone(),
                            capability_id: "color_temperature".into(),
                            value: json!(kelvin.round() as i64),
                        });
                    }
                    "color" => {
                        if !writable("color_rgb") {
                            return Err("Color is not writable on this device".into());
                        }
                        let color = value
                            .as_object()
                            .ok_or_else(|| "color must be an object".to_owned())?;
                        let mut rgb = Map::new();
                        for channel in ["r", "g", "b"] {
                            let raw = color
                                .get(channel)
                                .and_then(Value::as_i64)
                                .filter(|channel| (0..=255).contains(channel))
                                .ok_or_else(|| {
                                    "color requires r, g, b channels 0..255".to_owned()
                                })?;
                            rgb.insert(channel.into(), json!(raw));
                        }
                        if color.len() != 3 {
                            return Err("color only accepts r, g, b".into());
                        }
                        commands.push(HaSetCommand {
                            endpoint: entity.endpoint.clone(),
                            capability_id: "color_rgb".into(),
                            value: Value::Object(rgb),
                        });
                    }
                    _ => return Err(format!("Unsupported light command field: {key}")),
                }
            }
            if commands.is_empty() {
                return Err("Light command contained no supported fields".into());
            }
            Ok(commands)
        }
        _ => Err("This Home Assistant entity is read-only".into()),
    }
}

/// Availability payload mapping for HA. `unknown` and `stale` are published as
/// `offline` because HA discovery configs advertise only online/offline.
pub fn availability_payload(availability: Availability) -> &'static str {
    match availability {
        Availability::Online => "online",
        Availability::Offline | Availability::Stale | Availability::Unknown => "offline",
    }
}

/// Desired HA discovery config map (config topic -> retained JSON payload).
pub fn discovery_configs(entities: &[HaEntity]) -> Vec<(String, Vec<u8>)> {
    entities
        .iter()
        .map(|entity| {
            (
                entity.config_topic.clone(),
                entity.config.to_string().into_bytes(),
            )
        })
        .collect()
}

/// Validate the object-ID/topic lengths of a generated entity set.
pub fn entities_are_topic_safe(entities: &[HaEntity]) -> bool {
    entities.iter().all(|entity| {
        entity.config_topic.len() <= 255
            && entity.state_topic.len() <= 255
            && entity
                .command_topic
                .as_ref()
                .is_none_or(|topic| topic.len() <= 255)
            && !entity.config_topic.contains(['#', '+', '\0'])
            && !entity.state_topic.contains(['#', '+', '\0'])
    })
}

pub fn capability_value_is_writable(capability: &Capability) -> bool {
    capability.kind == CapabilityKind::Property
        && capability.access == CapabilityAccess::ReadWrite
        && capability.value_type != ValueType::Object
}
