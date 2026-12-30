use super::*;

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

fn parse_expose_entries(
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

pub(super) fn apply_zigbee_exposes(
    db: &Connection,
    device_id: &str,
    exposes_json: &str,
) -> Result<(), String> {
    if exposes_json.trim().is_empty() {
        return Ok(());
    }
    let exposes: Value = serde_json::from_str(exposes_json).map_err(|error| error.to_string())?;
    let derived = derive_zigbee_capabilities(&exposes);
    db.execute(
        "DELETE FROM capability_mappings WHERE device_id=?1",
        [device_id],
    )
    .map_err(|error| error.to_string())?;
    db.execute(
        "DELETE FROM device_capabilities WHERE device_id=?1",
        [device_id],
    )
    .map_err(|error| error.to_string())?;
    for (endpoint, capability, mapping) in derived {
        let encoded = format!("{ADAPTER_ZIGBEE}\u{1f}{endpoint}");
        store_capability(db, device_id, &endpoint, &capability, &[(encoded, mapping)])?;
    }
    Ok(())
}

pub fn update_zigbee_metrics(
    db: &Connection,
    core_id: &str,
    base_topic: &str,
    topic: &str,
    payload: &str,
) -> Result<Vec<CanonicalEvent>, String> {
    let Some(rest) = topic
        .strip_prefix(base_topic)
        .and_then(|rest| rest.strip_prefix('/'))
    else {
        return Ok(Vec::new());
    };
    let mut segments = rest.split('/');
    let first = segments.next().unwrap_or("");
    if first == "bridge" {
        if rest == "bridge/devices" {
            persist_zigbee_bridge_devices(db, payload)?;
        }
        return Ok(Vec::new());
    }
    if first.is_empty() || first == "request" || first == "response" {
        return Ok(Vec::new());
    }
    let ieee = first;
    let parsed: Value =
        serde_json::from_str(payload).unwrap_or_else(|_| json!({"payloadText": payload}));
    let friendly_name = parsed
        .get("friendly_name")
        .and_then(Value::as_str)
        .unwrap_or(ieee)
        .to_owned();
    let model = parsed
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let metrics = parsed.get("values").cloned().unwrap_or(parsed);
    let observed_at = now_iso();
    db.execute(
        "INSERT INTO zigbee_devices(ieee_address,friendly_name,online,metrics_json,model,updated_at) VALUES(?1,?2,1,?3,?4,?5) ON CONFLICT(ieee_address) DO UPDATE SET friendly_name=excluded.friendly_name,online=1,metrics_json=excluded.metrics_json,model=CASE WHEN excluded.model!='' THEN excluded.model ELSE zigbee_devices.model END,updated_at=excluded.updated_at",
        params![ieee, friendly_name, metrics.to_string(), model, observed_at],
    )
    .map_err(|error| error.to_string())?;
    let (device_id, removed) = ensure_binding(
        db,
        ADAPTER_ZIGBEE,
        ieee,
        "",
        PRIORITY_ZIGBEE,
        &friendly_name,
        "",
        "",
        &model,
    )?;
    if removed {
        return Ok(Vec::new());
    }
    update_device_metadata(db, &device_id, &friendly_name, "", "", &model)?;
    if !apply_stored_profile(db, &device_id)? {
        let exposes: Option<String> = db
            .query_row(
                "SELECT exposes_json FROM zigbee_devices WHERE ieee_address=?1",
                [ieee],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?
            .flatten();
        if let Some(exposes) = exposes {
            apply_zigbee_exposes(db, &device_id, &exposes)?;
        }
    }
    let outcome = refresh_legacy_state(db, core_id, &device_id)?;
    Ok(outcome.events)
}

fn persist_zigbee_bridge_devices(db: &Connection, payload: &str) -> Result<(), String> {
    let Ok(Value::Array(devices)) = serde_json::from_str::<Value>(payload) else {
        return Ok(());
    };
    if devices.len() > 2048 {
        return Err("Zigbee bridge device list exceeds bound".into());
    }
    let now = now_iso();
    for device in devices {
        let Some(ieee) = device.get("ieee_address").and_then(Value::as_str) else {
            continue;
        };
        if ieee.is_empty()
            || ieee.len() > 64
            || !ieee
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            continue;
        }
        let friendly = device
            .get("friendly_name")
            .and_then(Value::as_str)
            .unwrap_or(ieee);
        let definition = device.get("definition");
        let model = definition
            .and_then(|value| value.get("model"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let exposes = definition
            .and_then(|value| value.get("exposes"))
            .cloned()
            .unwrap_or(Value::Array(Vec::new()));
        db.execute(
            "INSERT INTO zigbee_devices(ieee_address,friendly_name,online,metrics_json,model,exposes_json,updated_at) VALUES(?1,?2,1,'{}',?3,?4,?5) ON CONFLICT(ieee_address) DO UPDATE SET friendly_name=excluded.friendly_name,model=CASE WHEN excluded.model!='' THEN excluded.model ELSE zigbee_devices.model END,exposes_json=excluded.exposes_json,updated_at=excluded.updated_at",
            params![ieee, friendly, model, exposes.to_string(), now],
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Legacy device synchronisation
// ---------------------------------------------------------------------------
