//! Pure Zigbee2MQTT exposes-to-canonical-capability translation.

use rk_domain::{Capability, CapabilityAccess, CapabilityKind, ValueType};
use serde_json::{json, Value};
use std::collections::BTreeSet;

fn expose_capability_name(property: &str) -> Option<(&'static str, Option<&'static str>)> {
    match property {
        "state" => Some(("power", None)),
        "brightness" => Some(("brightness", Some("light"))),
        "color_temp" => Some(("color_temperature", Some("light"))),
        "temperature" => Some(("temperature", None)),
        "humidity" => Some(("humidity", None)),
        "battery" => Some(("battery", None)),
        "power" => Some(("power_consumption", None)),
        "energy" => Some(("energy", None)),
        "voltage" => Some(("voltage", None)),
        "current" => Some(("current", None)),
        "contact" => Some(("contact", None)),
        "occupancy" => Some(("occupancy", None)),
        "action" => Some(("action", None)),
        _ => None,
    }
}

pub(crate) fn parse_expose_entries(
    expose: &Value,
    inherited_endpoint: &str,
    output: &mut Vec<(String, Capability, Value)>,
) {
    let Some(object) = expose.as_object() else {
        return;
    };
    let endpoint = object
        .get("endpoint")
        .and_then(Value::as_str)
        .unwrap_or(inherited_endpoint)
        .to_owned();
    if let Some(features) = object.get("features").and_then(Value::as_array) {
        if let Some(mode_property) = object.get("property").and_then(Value::as_str) {
            if mode_property == "color" {
                if let Some(modes) = object.get("features").and_then(Value::as_array) {
                    let mode_values: Vec<Value> = object
                        .get("modes")
                        .or_else(|| object.get("values"))
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_else(|| {
                            modes
                                .iter()
                                .filter_map(|feature| feature.get("name").cloned())
                                .collect()
                        });
                    let _ = mode_values;
                }
            }
        }
        for feature in features {
            parse_expose_entries(feature, &endpoint, output);
        }
        return;
    }
    let Some(property) = object
        .get("property")
        .or_else(|| object.get("name"))
        .and_then(Value::as_str)
    else {
        return;
    };
    let Some((capability_id, default_device_class)) = expose_capability_name(property) else {
        return;
    };
    let expose_type = object.get("type").and_then(Value::as_str).unwrap_or("");
    let access_bits = object.get("access").and_then(Value::as_u64).unwrap_or(0);
    let readable = access_bits & 1 != 0 || access_bits == 0;
    let writable = access_bits & 2 != 0;
    let access = match (readable, writable) {
        (true, true) => CapabilityAccess::ReadWrite,
        (true, false) => CapabilityAccess::ReadOnly,
        (false, true) => CapabilityAccess::WriteOnly,
        _ => CapabilityAccess::ReadOnly,
    };
    let mut mapping = json!({"property": property});
    let capability = if capability_id == "action" {
        let mut values: Vec<Value> = object
            .get("values")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        values.truncate(64);
        Capability {
            id: capability_id.to_owned(),
            kind: CapabilityKind::Event,
            access: CapabilityAccess::ReadOnly,
            value_type: ValueType::String,
            unit: None,
            min: None,
            max: None,
            step: None,
            enum_values: (!values.is_empty()).then_some(values),
            device_class: Some("event".into()),
            display_name: None,
            fields: None,
        }
    } else if expose_type == "binary" {
        if let Some(device_class) = default_device_class {
            let _ = device_class;
        }
        if let Some(on) = object.get("value_on") {
            if on.is_string() {
                mapping["onValue"] = on.clone();
            }
        }
        if let Some(off) = object.get("value_off") {
            if off.is_string() {
                mapping["offValue"] = off.clone();
            }
        }
        Capability {
            id: capability_id.to_owned(),
            kind: CapabilityKind::Property,
            access,
            value_type: ValueType::Boolean,
            unit: None,
            min: None,
            max: None,
            step: None,
            enum_values: None,
            device_class: match capability_id {
                "contact" | "occupancy" => Some("binary_sensor".into()),
                _ => None,
            },
            display_name: None,
            fields: None,
        }
    } else if expose_type == "enum" {
        let values: Vec<Value> = object
            .get("values")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        Capability {
            id: capability_id.to_owned(),
            kind: CapabilityKind::Property,
            access,
            value_type: ValueType::String,
            unit: None,
            min: None,
            max: None,
            step: None,
            enum_values: (!values.is_empty()).then_some(values),
            device_class: None,
            display_name: None,
            fields: None,
        }
    } else {
        let raw_min = object.get("value_min").and_then(Value::as_f64);
        let raw_max = object.get("value_max").and_then(Value::as_f64);
        if capability_id == "brightness" {
            let device_min = raw_min.unwrap_or(0.0);
            let device_max = raw_max.filter(|max| *max > device_min).unwrap_or(254.0);
            mapping["conversion"] = json!("percent");
            mapping["deviceMin"] = json!(device_min);
            mapping["deviceMax"] = json!(device_max);
            Capability {
                id: capability_id.to_owned(),
                kind: CapabilityKind::Property,
                access,
                value_type: ValueType::Number,
                unit: Some("%".into()),
                min: Some(0.0),
                max: Some(100.0),
                step: Some(1.0),
                enum_values: None,
                device_class: Some("light".into()),
                display_name: None,
                fields: None,
            }
        } else if capability_id == "color_temperature" {
            mapping["conversion"] = json!("mired_to_kelvin");
            let min_kelvin = raw_max
                .filter(|max| *max > 0.0)
                .map(|max| (1_000_000.0 / max).round())
                .unwrap_or(153.0);
            let max_kelvin = raw_min
                .filter(|min| *min > 0.0)
                .map(|min| (1_000_000.0 / min).round())
                .unwrap_or(500.0);
            Capability {
                id: capability_id.to_owned(),
                kind: CapabilityKind::Property,
                access,
                value_type: ValueType::Number,
                unit: Some("K".into()),
                min: Some(min_kelvin.min(max_kelvin)),
                max: Some(max_kelvin.max(min_kelvin)),
                step: None,
                enum_values: None,
                device_class: Some("light".into()),
                display_name: None,
                fields: None,
            }
        } else {
            let unit = object.get("unit").and_then(Value::as_str).map(|unit| {
                if unit == "°" {
                    "°C".to_owned()
                } else {
                    unit.to_owned()
                }
            });
            let step = object.get("value_step").and_then(Value::as_f64);
            Capability {
                id: capability_id.to_owned(),
                kind: CapabilityKind::Property,
                access,
                value_type: ValueType::Number,
                unit,
                min: raw_min,
                max: raw_max,
                step,
                enum_values: None,
                device_class: match capability_id {
                    "energy" => Some("energy".into()),
                    "power_consumption" => Some("power".into()),
                    "voltage" | "current" | "temperature" | "humidity" | "battery" => {
                        Some("sensor".into())
                    }
                    _ => None,
                },
                display_name: None,
                fields: None,
            }
        }
    };
    if capability.kind == CapabilityKind::Property
        && !capability.access.readable()
        && !capability.access.writable()
    {
        return;
    }
    output.push((endpoint, capability, mapping));
}

pub fn derive_zigbee_capabilities(exposes: &Value) -> Vec<(String, Capability, Value)> {
    let mut output = Vec::new();
    if let Some(array) = exposes.as_array() {
        for item in array {
            parse_expose_entries(item, "", &mut output);
        }
    } else {
        parse_expose_entries(exposes, "", &mut output);
    }
    // Deduplicate by (endpoint, capability id) keeping first occurrence.
    let mut seen = BTreeSet::new();
    output
        .retain(|(endpoint, capability, _)| seen.insert((endpoint.clone(), capability.id.clone())));
    if output.len() > 64 {
        output.truncate(64);
    }
    output
}

#[cfg(test)]
#[path = "../test/zigbee.rs"]
mod tests;
