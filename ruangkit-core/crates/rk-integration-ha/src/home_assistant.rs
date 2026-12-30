//! Optional Home Assistant MQTT Discovery publisher and HA-specific
//! state/command translation. Pure functions here are deterministic and
//! shared with the northbound MQTT worker and the test-suite.

use crate::domain::{
    state_key, Availability, Capability, CapabilityAccess, CapabilityKind, DeviceView, ValueType,
};
use serde_json::{json, Map, Value};

pub const DEFAULT_DISCOVERY_PREFIX: &str = "homeassistant";
pub const DEFAULT_STATUS_TOPIC: &str = "homeassistant/status";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HaConfig {
    pub enabled: bool,
    pub discovery_prefix: String,
    pub status_topic: String,
    pub export_zigbee: bool,
}

impl Default for HaConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            discovery_prefix: DEFAULT_DISCOVERY_PREFIX.into(),
            status_topic: DEFAULT_STATUS_TOPIC.into(),
            export_zigbee: false,
        }
    }
}

impl HaConfig {
    pub fn from_settings(settings: &Value) -> Self {
        let mut config = Self::default();
        if let Some(enabled) = settings.get("enabled").and_then(Value::as_bool) {
            config.enabled = enabled;
        }
        if let Some(prefix) = settings.get("discoveryPrefix").and_then(Value::as_str) {
            if validate_discovery_prefix(prefix).is_ok() {
                config.discovery_prefix = prefix.to_owned();
            }
        }
        if let Some(topic) = settings.get("statusTopic").and_then(Value::as_str) {
            if crate::domain::validate_device_topic(topic).is_ok() {
                config.status_topic = topic.to_owned();
            }
        }
        if let Some(export_zigbee) = settings.get("exportZigbee").and_then(Value::as_bool) {
            config.export_zigbee = export_zigbee;
        }
        config
    }

    pub fn to_settings(&self) -> Value {
        json!({
            "enabled": self.enabled,
            "discoveryPrefix": self.discovery_prefix,
            "statusTopic": self.status_topic,
            "exportZigbee": self.export_zigbee,
        })
    }
}

pub fn validate_discovery_prefix(prefix: &str) -> Result<(), String> {
    if prefix.is_empty()
        || prefix.len() > 64
        || prefix.starts_with('/')
        || prefix.ends_with('/')
        || prefix.contains(['#', '+', '\0'])
        || prefix.starts_with("$SYS")
        || prefix.starts_with("ruangkit/v1/cores")
        || prefix.starts_with("ruangkit/v1/gateways")
        || prefix.split('/').any(|part| {
            part.is_empty()
                || part == "."
                || part == ".."
                || !part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        })
    {
        return Err("Invalid Home Assistant discovery prefix".into());
    }
    Ok(())
}

pub fn validate_status_topic(topic: &str) -> Result<(), String> {
    if crate::domain::validate_device_topic(topic).is_err() || topic.starts_with("ruangkit/") {
        return Err("Invalid Home Assistant status topic".into());
    }
    Ok(())
}

#[derive(Clone, Debug)]
pub struct HaEntity {
    pub component: String,
    pub device_id: String,
    pub endpoint: String,
    pub entity_id: String,
    pub unique_id: String,
    pub config_topic: String,
    pub state_topic: String,
    pub command_topic: Option<String>,
    pub capabilities: Vec<Capability>,
    pub config: Value,
}

impl HaEntity {
    pub fn entity_key(&self) -> String {
        format!(
            "{}:{}:{}:{}",
            self.component, self.device_id, self.endpoint, self.entity_id
        )
    }
}

fn endpoint_suffix(endpoint: &str) -> String {
    if endpoint.is_empty() {
        String::new()
    } else {
        format!("_{endpoint}")
    }
}

fn sanitize_component(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '_' {
                character.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect()
}

fn entity_id_for(component: &str, capability_base: &str, endpoint: &str) -> String {
    let suffix = endpoint_suffix(endpoint);
    match component {
        "light" => format!("light{suffix}"),
        "switch" => format!("power{suffix}"),
        _ => format!("{}{}", sanitize_component(capability_base), suffix),
    }
}

pub fn gateway_availability_topic(gateway_base: &str) -> String {
    format!("{gateway_base}/availability")
}

pub fn device_availability_topic(gateway_base: &str, device_id: &str) -> String {
    format!("{gateway_base}/devices/{device_id}/availability")
}

pub fn ha_state_topic(gateway_base: &str, device_id: &str, entity_id: &str) -> String {
    format!("{gateway_base}/ha/{device_id}/{entity_id}/state")
}

pub fn ha_command_topic(gateway_base: &str, device_id: &str, entity_id: &str) -> String {
    format!("{gateway_base}/ha/{device_id}/{entity_id}/set")
}

pub fn discovery_config_topic(
    prefix: &str,
    component: &str,
    core_id: &str,
    device_id: &str,
    entity_id: &str,
) -> String {
    let object_id = format!("{device_id}_{entity_id}");
    format!("{prefix}/{component}/{core_id}/{object_id}/config")
}

fn availability_block(gateway_availability: &str, device_availability: &str) -> Value {
    json!([
        {"topic": gateway_availability},
        {"topic": device_availability}
    ])
}

fn device_block(core_id: &str, device: &DeviceView) -> Value {
    let mut block = json!({
        "identifiers": [format!("{core_id}_{}", device.id)],
        "name": device.name,
        "model": device.model.clone().unwrap_or_else(|| "Unknown".into()),
        "manufacturer": device.manufacturer.clone().unwrap_or_else(|| "RuangKit".into()),
    });
    if let Some(model) = &device.model {
        block["model"] = json!(model);
    }
    if let Some(manufacturer) = &device.manufacturer {
        block["manufacturer"] = json!(manufacturer);
    }
    block
}

fn origin_block() -> Value {
    json!({
        "name": "RuangKit Core",
        "sw_version": env!("CARGO_PKG_VERSION"),
    })
}

fn capability_label(id: &str) -> &'static str {
    match id {
        "power" => "Power",
        "brightness" => "Brightness",
        "color_temperature" => "Color temperature",
        "color_rgb" => "Color",
        "temperature" => "Temperature",
        "humidity" => "Humidity",
        "battery" => "Battery",
        "power_consumption" => "Power consumption",
        "energy" => "Energy",
        "voltage" => "Voltage",
        "current" => "Current",
        "contact" => "Contact",
        "occupancy" => "Occupancy",
        "action" => "Action",
        _ => "State",
    }
}

fn component_for_capability(capability: &Capability) -> Option<&'static str> {
    if capability.kind == CapabilityKind::Event {
        return Some("event");
    }
    match capability.id.as_str() {
        "power" | "brightness" | "color_temperature" | "color_rgb" => Some("light"),
        "contact" | "occupancy" => Some("binary_sensor"),
        "temperature" | "humidity" | "battery" | "power_consumption" | "energy" | "voltage"
        | "current" => Some("sensor"),
        _ => None,
    }
}

fn is_dimmable(capability: &Capability) -> bool {
    matches!(
        capability.id.as_str(),
        "brightness" | "color_temperature" | "color_rgb"
    )
}

/// Build the HA entities for a device. `ha_export_override` is the per-device
/// setting (`None` = adapter default; `Some(false)` opts out, `Some(true)` opts
/// in). Zigbee devices default to no discovery republishing because
/// Zigbee2MQTT normally owns discovery for them.
pub fn build_entities_for_device(
    gateway_base: &str,
    core_id: &str,
    discovery_prefix: &str,
    device: &DeviceView,
    ha_export_override: Option<bool>,
    export_zigbee: bool,
    capabilities: &[(String, Capability)],
) -> Vec<HaEntity> {
    let exported = match ha_export_override {
        Some(value) => value,
        None => device.adapter != crate::domain::ADAPTER_ZIGBEE || export_zigbee,
    };
    if !exported {
        return Vec::new();
    }
    let gateway_avail = gateway_availability_topic(gateway_base);
    let device_avail = device_availability_topic(gateway_base, &device.id);
    let availability = availability_block(&gateway_avail, &device_avail);
    let device_info = device_block(core_id, device);
    let origin = origin_block();
    let mut entities = Vec::new();
    let mut endpoints: Vec<String> = capabilities
        .iter()
        .map(|(endpoint, _)| endpoint.clone())
        .collect();
    endpoints.sort();
    endpoints.dedup();
    for endpoint in endpoints {
        let caps: Vec<&Capability> = capabilities
            .iter()
            .filter(|(cap_endpoint, _)| *cap_endpoint == endpoint)
            .map(|(_, capability)| capability)
            .collect();
        let power = caps.iter().find(|capability| capability.id == "power");
        let dimmable = caps.iter().any(|capability| is_dimmable(capability));
        let light_caps: Vec<&Capability> = caps
            .iter()
            .copied()
            .filter(|capability| {
                matches!(
                    capability.id.as_str(),
                    "power" | "brightness" | "color_temperature" | "color_rgb"
                ) && capability.kind == CapabilityKind::Property
            })
            .collect();
        if let Some(power) = power {
            if power.access.readable() && dimmable {
                let entity_id = entity_id_for("light", "light", &endpoint);
                let state_topic = ha_state_topic(gateway_base, &device.id, &entity_id);
                let command_topic = ha_command_topic(gateway_base, &device.id, &entity_id);
                let supports_brightness = light_caps
                    .iter()
                    .any(|capability| capability.id == "brightness");
                let supports_color_temp = light_caps
                    .iter()
                    .any(|capability| capability.id == "color_temperature");
                let supports_rgb = light_caps
                    .iter()
                    .any(|capability| capability.id == "color_rgb");
                let mut config = Map::new();
                config.insert("name".into(), json!(device.name));
                config.insert(
                    "unique_id".into(),
                    json!(format!(
                        "{}_{}_{}",
                        core_id,
                        device.id,
                        if endpoint.is_empty() {
                            "light".to_owned()
                        } else {
                            format!("light_{endpoint}")
                        }
                    )),
                );
                config.insert("schema".into(), json!("json"));
                config.insert("command_topic".into(), json!(command_topic));
                config.insert("state_topic".into(), json!(state_topic));
                if supports_brightness {
                    config.insert("brightness".into(), json!(true));
                    config.insert("brightness_scale".into(), json!(255));
                }
                let mut modes = Vec::new();
                if supports_color_temp {
                    modes.push("color_temp");
                    config.insert("color_temp_kelvin".into(), json!(true));
                }
                if supports_rgb {
                    modes.push("rgb");
                }
                if modes.is_empty() {
                    modes.push("brightness");
                }
                config.insert("supported_color_modes".into(), json!(modes));
                config.insert("optimistic".into(), json!(false));
                config.insert("retain".into(), json!(false));
                config.insert("qos".into(), json!(1));
                config.insert("availability".into(), availability.clone());
                config.insert("availability_mode".into(), json!("all"));
                config.insert("device".into(), device_info.clone());
                config.insert("origin".into(), origin.clone());
                let config_topic = discovery_config_topic(
                    discovery_prefix,
                    "light",
                    core_id,
                    &device.id,
                    &entity_id,
                );
                entities.push(HaEntity {
                    component: "light".into(),
                    device_id: device.id.clone(),
                    endpoint: endpoint.clone(),
                    entity_id: entity_id.clone(),
                    unique_id: format!(
                        "{}_{}_{}",
                        core_id,
                        device.id,
                        sanitize_component(&entity_id)
                    ),
                    config_topic,
                    state_topic,
                    command_topic: Some(command_topic),
                    capabilities: light_caps
                        .iter()
                        .map(|capability| (*capability).clone())
                        .collect(),
                    config: Value::Object(config),
                });
            } else if power.access.writable()
                && !caps.iter().any(|capability| {
                    matches!(
                        capability.id.as_str(),
                        "brightness" | "color_temperature" | "color_rgb"
                    )
                })
            {
                let entity_id = entity_id_for("switch", "power", &endpoint);
                let state_topic = ha_state_topic(gateway_base, &device.id, &entity_id);
                let command_topic = ha_command_topic(gateway_base, &device.id, &entity_id);
                let config = json!({
                    "name": format!("{} Power", device.name),
                    "unique_id": format!("{}_{}_{}", core_id, device.id, sanitize_component(&entity_id)),
                    "command_topic": command_topic,
                    "state_topic": state_topic,
                    "payload_on": "ON",
                    "payload_off": "OFF",
                    "state_on": "ON",
                    "state_off": "OFF",
                    "optimistic": false,
                    "retain": false,
                    "qos": 1,
                    "availability": availability.clone(),
                    "availability_mode": "all",
                    "device": device_info.clone(),
                    "origin": origin.clone(),
                });
                let config_topic = discovery_config_topic(
                    discovery_prefix,
                    "switch",
                    core_id,
                    &device.id,
                    &entity_id,
                );
                entities.push(HaEntity {
                    component: "switch".into(),
                    device_id: device.id.clone(),
                    endpoint: endpoint.clone(),
                    entity_id: entity_id.clone(),
                    unique_id: format!(
                        "{}_{}_{}",
                        core_id,
                        device.id,
                        sanitize_component(&entity_id)
                    ),
                    config_topic,
                    state_topic,
                    command_topic: Some(command_topic),
                    capabilities: vec![(**power).clone()],
                    config,
                });
            }
        }
        for capability in caps.iter().copied() {
            if capability.kind == CapabilityKind::Action {
                if !capability.access.writable() {
                    continue;
                }
                let component = "button";
                let entity_id = entity_id_for(component, &capability.id, &endpoint);
                let state_topic = ha_state_topic(gateway_base, &device.id, &entity_id);
                let command_topic = ha_command_topic(gateway_base, &device.id, &entity_id);
                let label = capability
                    .display_name
                    .clone()
                    .or_else(|| capability.device_class.clone())
                    .filter(|value| !value.is_empty())
                    .unwrap_or_else(|| capability_label(&capability.id).to_owned());
                let unique_id = format!(
                    "{}_{}_{}",
                    core_id,
                    device.id,
                    sanitize_component(&entity_id)
                );
                let config = json!({
                    "name": format!("{} {}", device.name, label),
                    "unique_id": unique_id,
                    "command_topic": command_topic,
                    "payload_press": "PRESS",
                    "retain": false,
                    "qos": 1,
                    "availability": availability.clone(),
                    "availability_mode": "all",
                    "device": device_info.clone(),
                    "origin": origin.clone(),
                });
                let config_topic = discovery_config_topic(
                    discovery_prefix,
                    component,
                    core_id,
                    &device.id,
                    &entity_id,
                );
                entities.push(HaEntity {
                    component: component.into(),
                    device_id: device.id.clone(),
                    endpoint: endpoint.clone(),
                    entity_id,
                    unique_id,
                    config_topic,
                    state_topic,
                    command_topic: Some(command_topic),
                    capabilities: vec![capability.clone()],
                    config,
                });
                continue;
            }
            if capability.kind == CapabilityKind::Event || capability.id == "action" {
                let component = "event";
                let entity_id = entity_id_for(component, &capability.id, &endpoint);
                let state_topic = ha_state_topic(gateway_base, &device.id, &entity_id);
                let event_types: Vec<String> = capability
                    .enum_values
                    .as_ref()
                    .map(|values| {
                        values
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_owned)
                            .take(64)
                            .collect()
                    })
                    .filter(|values: &Vec<String>| !values.is_empty())
                    .unwrap_or_else(|| vec!["action".into()]);
                let unique_id = format!(
                    "{}_{}_{}",
                    core_id,
                    device.id,
                    sanitize_component(&entity_id)
                );
                let config = json!({
                    "name": format!("{} {}", device.name, capability_label(&capability.id)),
                    "unique_id": unique_id,
                    "state_topic": state_topic,
                    "event_types": event_types,
                    "qos": 1,
                    "availability": availability.clone(),
                    "availability_mode": "all",
                    "device": device_info.clone(),
                    "origin": origin.clone(),
                });
                let config_topic = discovery_config_topic(
                    discovery_prefix,
                    component,
                    core_id,
                    &device.id,
                    &entity_id,
                );
                entities.push(HaEntity {
                    component: component.into(),
                    device_id: device.id.clone(),
                    endpoint: endpoint.clone(),
                    entity_id,
                    unique_id,
                    config_topic,
                    state_topic,
                    command_topic: None,
                    capabilities: vec![capability.clone()],
                    config,
                });
                continue;
            }
            if !capability.access.readable() || capability.kind != CapabilityKind::Property {
                continue;
            }
            let Some(component) = component_for_capability(capability) else {
                continue;
            };
            if component == "light" || component == "switch" {
                continue;
            }
            let entity_id = entity_id_for(component, &capability.id, &endpoint);
            let state_topic = ha_state_topic(gateway_base, &device.id, &entity_id);
            let unique_id = format!(
                "{}_{}_{}",
                core_id,
                device.id,
                sanitize_component(&entity_id)
            );
            let config = if component == "binary_sensor" {
                let device_class = if capability.id == "contact" {
                    "door"
                } else {
                    "occupancy"
                };
                json!({
                    "name": format!("{} {}", device.name, capability_label(&capability.id)),
                    "unique_id": unique_id,
                    "state_topic": state_topic,
                    "payload_on": "ON",
                    "payload_off": "OFF",
                    "device_class": device_class,
                    "optimistic": false,
                    "qos": 1,
                    "availability": availability.clone(),
                    "availability_mode": "all",
                    "device": device_info.clone(),
                    "origin": origin.clone(),
                })
            } else {
                let (device_class, state_class) = sensor_semantics(&capability.id);
                let mut config = Map::new();
                config.insert(
                    "name".into(),
                    json!(format!(
                        "{} {}",
                        device.name,
                        capability_label(&capability.id)
                    )),
                );
                config.insert("unique_id".into(), json!(unique_id));
                config.insert("state_topic".into(), json!(state_topic));
                config.insert("qos".into(), json!(1));
                if let Some(unit) = &capability.unit {
                    config.insert("unit_of_measurement".into(), json!(unit));
                }
                if let Some(device_class) = device_class {
                    config.insert("device_class".into(), json!(device_class));
                }
                if let Some(state_class) = state_class {
                    config.insert("state_class".into(), json!(state_class));
                }
                config.insert("availability".into(), availability.clone());
                config.insert("availability_mode".into(), json!("all"));
                config.insert("device".into(), device_info.clone());
                config.insert("origin".into(), origin.clone());
                Value::Object(config)
            };
            let config_topic = discovery_config_topic(
                discovery_prefix,
                component,
                core_id,
                &device.id,
                &entity_id,
            );
            entities.push(HaEntity {
                component: component.into(),
                device_id: device.id.clone(),
                endpoint: endpoint.clone(),
                entity_id: entity_id.clone(),
                unique_id: format!(
                    "{}_{}_{}",
                    core_id,
                    device.id,
                    sanitize_component(&entity_id)
                ),
                config_topic,
                state_topic,
                command_topic: None,
                capabilities: vec![capability.clone()],
                config,
            });
        }
    }
    entities
}

fn sensor_semantics(capability_id: &str) -> (Option<&'static str>, Option<&'static str>) {
    match capability_id {
        "temperature" => (Some("temperature"), Some("measurement")),
        "humidity" => (Some("humidity"), Some("measurement")),
        "battery" => (Some("battery"), Some("measurement")),
        "power_consumption" => (Some("power"), Some("measurement")),
        "energy" => (Some("energy"), Some("total_increasing")),
        "voltage" => (Some("voltage"), Some("measurement")),
        "current" => (Some("current"), Some("measurement")),
        _ => (None, None),
    }
}

/// Convert a canonical brightness percentage (0-100) to HA's 0-255 scale.
pub fn canonical_to_ha_brightness(percentage: f64) -> u8 {
    ((percentage.clamp(0.0, 100.0) / 100.0) * 255.0)
        .round()
        .clamp(0.0, 255.0) as u8
}

/// Convert an HA brightness value (0-255) to canonical percentage (0-100).
pub fn ha_to_canonical_brightness(raw: f64) -> u8 {
    ((raw.clamp(0.0, 255.0) / 255.0) * 100.0)
        .round()
        .clamp(0.0, 100.0) as u8
}

mod translation;
pub use translation::*;

#[cfg(test)]
#[path = "../test/home_assistant.rs"]
mod tests;
