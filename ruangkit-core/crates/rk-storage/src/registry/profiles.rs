use super::*;

#[derive(Clone, Debug)]
pub struct CapabilityMapping {
    pub endpoint: String,
    pub capability_id: String,
    pub adapter: String,
    pub mapping: Value,
}

pub fn load_device_mappings(
    db: &Connection,
    device_id: &str,
) -> Result<Vec<CapabilityMapping>, String> {
    let mut statement = db
        .prepare(
            "SELECT endpoint,capability_id,adapter,mapping_json FROM capability_mappings WHERE device_id=?1 ORDER BY adapter,endpoint,capability_id",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([device_id], |row| {
            Ok(CapabilityMapping {
                endpoint: row.get(0)?,
                capability_id: row.get(1)?,
                adapter: row.get(2)?,
                mapping: serde_json::from_str(&row.get::<_, String>(3)?).unwrap_or(Value::Null),
            })
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())
}

pub fn mapping_for(
    db: &Connection,
    device_id: &str,
    endpoint: &str,
    capability_id: &str,
    adapter: &str,
) -> Result<Option<Value>, String> {
    db.query_row(
        "SELECT mapping_json FROM capability_mappings WHERE device_id=?1 AND endpoint=?2 AND capability_id=?3 AND adapter=?4",
        params![device_id, endpoint, capability_id, adapter],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map(|value| value.and_then(|text| serde_json::from_str(&text).ok()))
    .map_err(|error| error.to_string())
}

type ParsedCapability = (String, Capability, Vec<(String, Value)>);

fn parse_capability_definition(value: &Value) -> Result<ParsedCapability, String> {
    let object = value
        .as_object()
        .ok_or_else(|| "Capability definition must be an object".to_owned())?;
    let id = object
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| valid_capability_id(id))
        .ok_or_else(|| "Invalid capability id".to_owned())?
        .to_owned();
    let kind = object
        .get("kind")
        .and_then(Value::as_str)
        .and_then(CapabilityKind::parse)
        .ok_or_else(|| format!("Invalid capability kind for {id}"))?;
    let access = object
        .get("access")
        .and_then(Value::as_str)
        .and_then(CapabilityAccess::parse)
        .ok_or_else(|| format!("Invalid capability access for {id}"))?;
    let value_type = object
        .get("valueType")
        .and_then(Value::as_str)
        .and_then(ValueType::parse)
        .ok_or_else(|| format!("Invalid capability valueType for {id}"))?;
    if kind == CapabilityKind::Event && access != CapabilityAccess::ReadOnly {
        return Err("Event capabilities must be read_only".into());
    }
    let unit = match object.get("unit") {
        None | Some(Value::Null) => None,
        Some(Value::String(unit)) if unit.len() <= 32 => Some(unit.clone()),
        _ => return Err("Invalid capability unit".into()),
    };
    let number = |key: &str| -> Result<Option<f64>, String> {
        match object.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(value) => value
                .as_f64()
                .filter(|number| number.is_finite())
                .map(Some)
                .ok_or_else(|| format!("Capability {key} must be a finite number")),
        }
    };
    let min = number("min")?;
    let max = number("max")?;
    let step = number("step")?;
    if let (Some(min), Some(max)) = (min, max) {
        if min > max {
            return Err("Capability min must not exceed max".into());
        }
    }
    if step.is_some_and(|step| step <= 0.0) {
        return Err("Capability step must be positive".into());
    }
    let enum_values = match object.get("enum") {
        None | Some(Value::Null) => None,
        Some(Value::Array(values)) if !values.is_empty() && values.len() <= 64 => {
            Some(values.clone())
        }
        _ => return Err("Capability enum must be a non-empty array of at most 64 values".into()),
    };
    let device_class = match object.get("deviceClass") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) if value.len() <= 64 => Some(value.clone()),
        _ => return Err("Invalid capability deviceClass".into()),
    };
    let display_name = match object
        .get("displayName")
        .or_else(|| object.get("display_name"))
    {
        None | Some(Value::Null) => None,
        Some(Value::String(value))
            if !value.is_empty() && value.len() <= 128 && !value.chars().any(char::is_control) =>
        {
            Some(value.clone())
        }
        _ => return Err("Invalid capability displayName".into()),
    };
    let fields = match object.get("fields") {
        None | Some(Value::Null) => None,
        Some(Value::Array(fields))
            if !fields.is_empty()
                && fields.len() <= 32
                && fields.iter().all(|field| {
                    field
                        .as_str()
                        .is_some_and(|name| !name.is_empty() && name.len() <= 64)
                }) =>
        {
            Some(
                fields
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect(),
            )
        }
        _ => return Err("Invalid capability fields".into()),
    };
    let endpoint = match object.get("endpoint") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(endpoint)) if valid_endpoint(endpoint) => endpoint.clone(),
        _ => return Err("Invalid capability endpoint".into()),
    };
    let mut mappings = Vec::new();
    if let Some(mapping) = object.get("mapping") {
        let mapping_object = mapping
            .as_object()
            .ok_or_else(|| "Capability mapping must be an object".to_owned())?;
        let is_adapter_map = mapping_object.keys().any(|key| {
            matches!(
                key.as_str(),
                ADAPTER_TUYA_LOCAL | ADAPTER_TUYA_CLOUD | ADAPTER_ZIGBEE | ADAPTER_GENERIC_MQTT
            )
        });
        if is_adapter_map {
            for (adapter, value) in mapping_object {
                if !matches!(
                    adapter.as_str(),
                    ADAPTER_TUYA_LOCAL | ADAPTER_TUYA_CLOUD | ADAPTER_ZIGBEE | ADAPTER_GENERIC_MQTT
                ) {
                    return Err(format!("Unsupported mapping adapter: {adapter}"));
                }
                validate_mapping(adapter, value)?;
                mappings.push((adapter.clone(), value.clone()));
            }
        } else {
            mappings.push(("__direct__".to_owned(), mapping.clone()));
        }
    }
    let capability = Capability {
        id: id.clone(),
        kind,
        access,
        value_type,
        unit,
        min,
        max,
        step,
        enum_values,
        device_class,
        display_name,
        fields,
    };
    Ok((
        id,
        capability,
        mappings
            .into_iter()
            .map(|(adapter, mapping)| (format!("{adapter}\u{1f}{endpoint}"), mapping))
            .collect(),
    ))
}

pub fn validate_mapping(adapter: &str, mapping: &Value) -> Result<(), String> {
    if !mapping.is_object() {
        return Err("Mapping must be an object".into());
    }
    match adapter {
        ADAPTER_TUYA_LOCAL => {
            let dp = mapping
                .get("dp")
                .and_then(Value::as_u64)
                .filter(|dp| *dp >= 1 && *dp <= u32::MAX as u64);
            let ir_code = mapping
                .get("irCodeId")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty() && id.len() <= 64);
            if dp.is_none() && ir_code.is_none() {
                return Err(
                    "tuya_local mapping requires numeric dp >= 1 or an IR code reference".into(),
                );
            }
            if let Some(name) = mapping.get("commandName") {
                if !name.as_str().is_some_and(super::ir::valid_ir_name) {
                    return Err("tuya_local IR mapping has invalid commandName".into());
                }
            }
        }
        ADAPTER_TUYA_CLOUD => {
            let code = mapping
                .get("code")
                .and_then(Value::as_str)
                .filter(|code| !code.is_empty() && code.len() <= 64);
            if code.is_none() {
                return Err("tuya_cloud mapping requires non-empty code".into());
            }
        }
        ADAPTER_ZIGBEE => {
            let property = mapping
                .get("property")
                .and_then(Value::as_str)
                .filter(|property| {
                    !property.is_empty()
                        && property.len() <= 64
                        && property
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                });
            if property.is_none() {
                return Err("zigbee mapping requires safe property name".into());
            }
        }
        ADAPTER_GENERIC_MQTT => {
            for key in ["stateTopic", "commandTopic"] {
                if let Some(topic) = mapping.get(key).and_then(Value::as_str) {
                    validate_device_topic(topic)?;
                }
            }
            if mapping.get("stateTopic").is_none() && mapping.get("commandTopic").is_none() {
                return Err("generic_mqtt mapping requires stateTopic and/or commandTopic".into());
            }
            if let Some(template) = mapping.get("payloadTemplate").and_then(Value::as_str) {
                let count = template.matches("{value}").count();
                if count != 1 || template.len() > 1024 {
                    return Err(
                        "payloadTemplate must contain exactly one {value} placeholder".into(),
                    );
                }
            }
            if let Some(path) = mapping.get("valuePath").and_then(Value::as_str) {
                if path.is_empty()
                    || path.len() > 256
                    || path.split('.').count() > 8
                    || path
                        .split('.')
                        .any(|part| part.is_empty() || part.len() > 64)
                {
                    return Err("valuePath must be 1-8 dotted path segments".into());
                }
            }
        }
        _ => return Err("Unsupported adapter mapping".into()),
    }
    for key in ["deviceMin", "deviceMax"] {
        if let Some(value) = mapping.get(key) {
            if !value.as_f64().is_some_and(f64::is_finite) {
                return Err(format!("{key} must be a finite number"));
            }
        }
    }
    if let (Some(min), Some(max)) = (
        mapping.get("deviceMin").and_then(Value::as_f64),
        mapping.get("deviceMax").and_then(Value::as_f64),
    ) {
        if min >= max {
            return Err("deviceMin must be less than deviceMax".into());
        }
    }
    if let Some(conversion) = mapping.get("conversion").and_then(Value::as_str) {
        if !matches!(conversion, "percent" | "mired_to_kelvin") {
            return Err("Unsupported mapping conversion".into());
        }
    }
    Ok(())
}

pub fn validate_device_topic(topic: &str) -> Result<(), String> {
    crate::domain::validate_device_topic(topic)
}

/// Validate and apply a local device profile (explicit capability definitions
/// and per-adapter mappings) to an existing canonical device.
pub fn set_device_profile(
    db: &Connection,
    core_id: &str,
    device_id: &str,
    profile: &Value,
) -> Result<DeviceView, String> {
    let exists = device_exists(db, device_id)?;
    if !exists {
        return Err("Device not found or removed".into());
    }
    db.execute_batch("SAVEPOINT set_profile")
        .map_err(|error| error.to_string())?;
    let result = apply_profile_inner(db, device_id, profile);
    match result {
        Ok(()) => {
            db.execute_batch("RELEASE set_profile")
                .map_err(|error| error.to_string())?;
            let outcome = refresh_legacy_state(db, core_id, device_id)?;
            let _ = outcome;
            device_view(db, core_id, device_id)?.ok_or_else(|| "Device not found".to_owned())
        }
        Err(error) => {
            let _ = db.execute_batch("ROLLBACK TO set_profile; RELEASE set_profile");
            Err(error)
        }
    }
}

pub(super) fn apply_profile_inner(
    db: &Connection,
    device_id: &str,
    profile: &Value,
) -> Result<(), String> {
    apply_profile_inner_source(db, device_id, profile, "user")
}

pub(super) fn apply_profile_inner_source(
    db: &Connection,
    device_id: &str,
    profile: &Value,
    source: &str,
) -> Result<(), String> {
    ensure_device_isolation(db, device_id)?;
    let object = profile
        .as_object()
        .ok_or_else(|| "Profile must be an object".to_owned())?;
    let bindings = load_device_bindings(db, device_id)?;
    let primary_adapter = bindings
        .first()
        .map(|binding| binding.0.clone())
        .unwrap_or_default();
    let text = |key: &str| -> Result<Option<String>, String> {
        match object.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(value))
                if value.len() <= 128 && !value.chars().any(char::is_control) =>
            {
                Ok(Some(value.clone()))
            }
            _ => Err(format!("Invalid profile field {key}")),
        }
    };
    let name = text("name")?;
    let device_type = text("type")?;
    let manufacturer = text("manufacturer")?;
    let model = text("model")?;
    if let Some(enabled) = object.get("haExport") {
        let parsed = match enabled {
            Value::Bool(value) => Some(*value),
            Value::Null => None,
            _ => return Err("haExport must be boolean or null".into()),
        };
        let _ = set_ha_export(db, device_id, parsed)?;
    }
    // Update only provided metadata fields, preserving existing values.
    if let Some(name) = &name {
        db.execute(
            "UPDATE devices SET name=?2 WHERE id=?1",
            params![device_id, name],
        )
        .map_err(|error| error.to_string())?;
    }
    for (column, value) in [
        ("type", &device_type),
        ("manufacturer", &manufacturer),
        ("model", &model),
    ] {
        if let Some(value) = value {
            db.execute(
                &format!("UPDATE devices SET {column}=?2 WHERE id=?1"),
                params![device_id, value],
            )
            .map_err(|error| error.to_string())?;
        }
    }
    if let Some(capabilities) = object.get("capabilities") {
        let list = capabilities
            .as_array()
            .ok_or_else(|| "Profile capabilities must be an array".to_owned())?;
        if list.len() > 64 {
            return Err("Profile has too many capabilities".into());
        }
        let mut parsed = Vec::new();
        let mut seen = BTreeSet::new();
        for item in list {
            let (id, capability, mut mappings) = parse_capability_definition(item)?;
            let endpoint = item
                .get("endpoint")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            if !seen.insert((endpoint.clone(), id.clone())) {
                return Err(format!("Duplicate capability definition: {id}"));
            }
            if mappings.len() == 1 && mappings[0].0.starts_with("__direct__") {
                if primary_adapter.is_empty() {
                    return Err("Device has no adapter binding for direct mapping".into());
                }
                mappings = vec![(
                    format!("{primary_adapter}\u{1f}{endpoint}"),
                    mappings[0].1.clone(),
                )];
            }
            parsed.push((endpoint, capability, mappings));
        }
        let mut adapters = BTreeSet::new();
        for (_, _, mappings) in &parsed {
            for (adapter_key, _) in mappings {
                adapters.insert(adapter_key.split('\u{1f}').next().unwrap_or("").to_owned());
            }
        }
        validate_profile_adapters(db, device_id, &adapters)?;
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
        for (endpoint, capability, mappings) in parsed {
            store_capability(db, device_id, &endpoint, &capability, &mappings)?;
        }
        prune_state_to_capabilities(db, device_id)?;
    }
    let mut stored = profile.clone();
    if let Some(object) = stored.as_object_mut() {
        object.remove("haExport");
    }
    db.execute(
        "INSERT INTO device_profiles(device_id, profile_json, source, updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(device_id) DO UPDATE SET profile_json=excluded.profile_json, source=excluded.source, updated_at=excluded.updated_at",
        params![device_id, stored.to_string(), source, now_iso()],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

/// Apply a machine-derived (for example Cloud specification) profile only when
/// the user has not stored an explicit profile override. Source precedence is
/// explicit user > verified profile/specification > unmapped.
pub fn apply_auto_profile(
    db: &Connection,
    core_id: &str,
    device_id: &str,
    profile: &Value,
    source: &str,
) -> Result<Option<DeviceView>, String> {
    if source == "user" {
        return Err("apply_auto_profile cannot overwrite explicit user source".into());
    }
    let existing_source: Option<String> = db
        .query_row(
            "SELECT source FROM device_profiles WHERE device_id=?1",
            [device_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    if existing_source.as_deref() == Some("user") {
        return Ok(None);
    }
    db.execute_batch("SAVEPOINT apply_auto_profile")
        .map_err(|e| e.to_string())?;
    let result = apply_profile_inner_source(db, device_id, profile, source);
    match result {
        Ok(()) => {
            db.execute_batch("RELEASE apply_auto_profile")
                .map_err(|e| e.to_string())?;
            let _ = refresh_legacy_state(db, core_id, device_id)?;
            device_view(db, core_id, device_id)
        }
        Err(error) => {
            let _ = db.execute_batch("ROLLBACK TO apply_auto_profile; RELEASE apply_auto_profile");
            Err(error)
        }
    }
}

fn prune_state_to_capabilities(db: &Connection, device_id: &str) -> Result<(), String> {
    let capabilities = load_capabilities(db, device_id)?;
    let valid: BTreeSet<String> = capabilities
        .iter()
        .filter(|(_, capability)| capability.kind == CapabilityKind::Property)
        .map(|(endpoint, capability)| state_key(endpoint, &capability.id))
        .collect();
    let Some((state_json, revision)) = db
        .query_row(
            "SELECT state_json,revision FROM devices WHERE id=?1",
            [device_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?
    else {
        return Ok(());
    };
    let mut state: Map<String, Value> = serde_json::from_str(&state_json).unwrap_or_default();
    let before = state.len();
    state.retain(|key, _| valid.contains(key));
    if state.len() != before {
        db.execute(
            "UPDATE devices SET state_json=?2, revision=?3, updated_at=?4 WHERE id=?1",
            params![
                device_id,
                Value::Object(state).to_string(),
                revision + 1,
                now_iso()
            ],
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub(super) fn store_capability(
    db: &Connection,
    device_id: &str,
    endpoint: &str,
    capability: &Capability,
    mappings: &[(String, Value)],
) -> Result<(), String> {
    db.execute(
        "INSERT INTO device_capabilities(device_id,endpoint,capability_id,kind,access,value_type,unit,min,max,step,enum_json,device_class,display_name,fields_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14) ON CONFLICT(device_id,endpoint,capability_id) DO UPDATE SET kind=excluded.kind,access=excluded.access,value_type=excluded.value_type,unit=excluded.unit,min=excluded.min,max=excluded.max,step=excluded.step,enum_json=excluded.enum_json,device_class=excluded.device_class,display_name=excluded.display_name,fields_json=excluded.fields_json",
        params![
            device_id,
            endpoint,
            capability.id,
            capability.kind.as_str(),
            capability.access.as_str(),
            capability.value_type.as_str(),
            capability.unit,
            capability.min,
            capability.max,
            capability.step,
            capability.enum_values.as_ref().map(|values| Value::Array(values.clone()).to_string()),
            capability.device_class,
            capability.display_name,
            capability.fields.as_ref().map(|fields| json!(fields).to_string()),
        ],
    )
    .map_err(|error| format!("could not store capability: {error}"))?;
    for (adapter, mapping) in mappings {
        let adapter_name = adapter.split('\u{1f}').next().unwrap_or("");
        let mapping_endpoint = adapter.split('\u{1f}').nth(1).unwrap_or(endpoint);
        db.execute(
            "INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(device_id,endpoint,capability_id,adapter) DO UPDATE SET mapping_json=excluded.mapping_json",
            params![device_id, mapping_endpoint, capability.id, adapter_name, mapping.to_string()],
        )
        .map_err(|error| format!("could not store capability mapping: {error}"))?;
    }
    Ok(())
}

pub(super) fn apply_stored_profile(db: &Connection, device_id: &str) -> Result<bool, String> {
    let stored: Option<(String, String)> = db
        .query_row(
            "SELECT profile_json,source FROM device_profiles WHERE device_id=?1",
            [device_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((profile_json, source)) = stored else {
        return Ok(false);
    };
    let profile: Value = serde_json::from_str(&profile_json).map_err(|error| error.to_string())?;
    apply_profile_inner_source(db, device_id, &profile, &source)?;
    Ok(true)
}

// ---------------------------------------------------------------------------
// Adapter state mapping helpers
// ---------------------------------------------------------------------------
