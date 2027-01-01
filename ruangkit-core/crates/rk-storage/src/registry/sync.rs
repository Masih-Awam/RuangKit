use super::*;

pub fn sync_legacy_devices(db: &Connection, core_id: &str) -> Result<(), String> {
    let mut device_ids = BTreeSet::new();

    let tuya_local: Vec<(String, String, String, String, String, i64)> = {
        let mut stmt = db
            .prepare("SELECT device_id,local_key,ip,version,name,online FROM tuya_local_devices ORDER BY device_id")
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?
    };
    for (device_id, _key, ip, _version, name, _online) in tuya_local {
        let display = if name.is_empty() {
            ip.clone()
        } else {
            name.clone()
        };
        let (canonical, removed) = ensure_binding(
            db,
            ADAPTER_TUYA_LOCAL,
            &device_id,
            "",
            PRIORITY_TUYA_LOCAL,
            &display,
            "",
            "",
            "",
        )?;
        if removed || binding_conflict(db, &canonical)?.is_some() {
            continue;
        }
        update_device_metadata(db, &canonical, &display, "", "", "")?;
        if !apply_stored_profile(db, &canonical)? {
            // No profile: capabilities remain empty until explicitly mapped.
        }
        project_all_ir_actions(db, &canonical)?;
        device_ids.insert(canonical);
    }

    let tuya_cloud: Vec<(String, String, String, String, i64)> = {
        let mut stmt = db
            .prepare(
                "SELECT id,name,category,product_name,online FROM tuya_cloud_devices ORDER BY id",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?
    };
    for (native_id, name, category, product_name, _online) in tuya_cloud {
        let (canonical, removed) = ensure_binding(
            db,
            ADAPTER_TUYA_CLOUD,
            &native_id,
            "",
            PRIORITY_TUYA_CLOUD,
            &name,
            &category,
            "",
            &product_name,
        )?;
        if removed || binding_conflict(db, &canonical)?.is_some() {
            continue;
        }
        update_device_metadata(db, &canonical, &name, &category, "", &product_name)?;
        let _ = apply_stored_profile(db, &canonical)?;
        device_ids.insert(canonical);
    }

    let zigbee: Vec<(String, String, i64, String, String, String)> = {
        let mut stmt = db
            .prepare("SELECT ieee_address,friendly_name,online,model,updated_at,exposes_json FROM zigbee_devices ORDER BY ieee_address")
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                ))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?
    };
    for (ieee, friendly, _online, model, _updated, exposes) in zigbee {
        let (canonical, removed) = ensure_binding(
            db,
            ADAPTER_ZIGBEE,
            &ieee,
            "",
            PRIORITY_ZIGBEE,
            &friendly,
            "",
            "",
            &model,
        )?;
        if removed || binding_conflict(db, &canonical)?.is_some() {
            continue;
        }
        update_device_metadata(db, &canonical, &friendly, "", "", &model)?;
        if !apply_stored_profile(db, &canonical)? {
            apply_zigbee_exposes(db, &canonical, &exposes)?;
        }
        device_ids.insert(canonical);
    }

    let generic: Vec<(String, String)> = {
        let mut stmt = db
            .prepare("SELECT device_id,config_json FROM generic_mqtt_devices ORDER BY device_id")
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?
    };
    for (device_id, config) in generic {
        if let Ok(profile) = serde_json::from_str::<Value>(&config) {
            let _ = apply_profile_inner(db, &device_id, &profile);
            device_ids.insert(device_id);
        }
    }

    for device_id in device_ids {
        refresh_legacy_state(db, core_id, &device_id)?;
    }
    Ok(())
}

pub fn register_generic_mqtt_device(
    db: &Connection,
    core_id: &str,
    body: &Value,
) -> Result<DeviceView, String> {
    let object = body
        .as_object()
        .ok_or_else(|| "Request body must be an object".to_owned())?;
    let native_id = object
        .get("nativeId")
        .and_then(Value::as_str)
        .filter(|value| {
            !value.is_empty() && value.len() <= 128 && !value.chars().any(char::is_control)
        })
        .ok_or_else(|| "nativeId is required (explicit configured identity)".to_owned())?;
    let name = object
        .get("name")
        .and_then(Value::as_str)
        .filter(|value| {
            !value.is_empty() && value.len() <= 128 && !value.chars().any(char::is_control)
        })
        .ok_or_else(|| "name is required".to_owned())?;
    let device_type = object.get("type").and_then(Value::as_str).unwrap_or("");
    let manufacturer = object
        .get("manufacturer")
        .and_then(Value::as_str)
        .unwrap_or("");
    let model = object.get("model").and_then(Value::as_str).unwrap_or("");
    let capabilities = object
        .get("capabilities")
        .and_then(Value::as_array)
        .ok_or_else(|| "capabilities array is required".to_owned())?;
    let mut profile_capabilities = Vec::new();
    for capability in capabilities {
        let mut capability = capability.clone();
        let Some(map) = capability.as_object_mut() else {
            return Err("Capability must be an object".into());
        };
        if let Some(mapping) = map.get("mapping").cloned() {
            let is_adapter_map = mapping
                .as_object()
                .is_some_and(|mapping| mapping.contains_key(ADAPTER_GENERIC_MQTT));
            if !is_adapter_map {
                validate_mapping(ADAPTER_GENERIC_MQTT, &mapping)?;
                let mut adapter_map = serde_json::Map::new();
                adapter_map.insert(ADAPTER_GENERIC_MQTT.to_owned(), mapping);
                map.insert("mapping".into(), Value::Object(adapter_map));
            }
        }
        profile_capabilities.push(capability);
    }
    let profile = json!({
        "name": name,
        "type": device_type,
        "manufacturer": manufacturer,
        "model": model,
        "capabilities": profile_capabilities,
    });
    let (device_id, _removed) = ensure_binding(
        db,
        ADAPTER_GENERIC_MQTT,
        native_id,
        "",
        PRIORITY_GENERIC_MQTT,
        name,
        device_type,
        manufacturer,
        model,
    )?;
    if db
        .query_row(
            "SELECT removed FROM devices WHERE id=?1",
            [&device_id],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(|error| error.to_string())?
        == Some(1)
    {
        restore_device(db, &device_id)?;
    }
    apply_profile_inner(db, &device_id, &profile)?;
    db.execute(
        "INSERT INTO generic_mqtt_devices(device_id,config_json,updated_at) VALUES(?1,?2,?3) ON CONFLICT(device_id) DO UPDATE SET config_json=excluded.config_json,updated_at=excluded.updated_at",
        params![device_id, profile.to_string(), now_iso()],
    )
    .map_err(|error| error.to_string())?;
    let outcome = observe_state(
        db,
        core_id,
        &device_id,
        &Map::new(),
        Some(Availability::Online),
        &now_iso(),
    )?;
    let _ = outcome;
    device_view(db, core_id, &device_id)?.ok_or_else(|| "Device not found".to_owned())
}

pub fn handle_generic_mqtt_state(
    db: &Connection,
    core_id: &str,
    topic: &str,
    payload: &[u8],
) -> Result<Vec<CanonicalEvent>, String> {
    let mut statement = db
        .prepare(
            "SELECT m.device_id,m.endpoint,m.capability_id,m.mapping_json,d.kind,d.access,d.value_type,d.unit,d.min,d.max,d.step,d.enum_json,d.device_class,d.display_name,d.fields_json FROM capability_mappings m JOIN device_capabilities d ON d.device_id=m.device_id AND d.endpoint=m.endpoint AND d.capability_id=m.capability_id WHERE m.adapter=?1",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([ADAPTER_GENERIC_MQTT], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, Option<f64>>(8)?,
                row.get::<_, Option<f64>>(9)?,
                row.get::<_, Option<f64>>(10)?,
                row.get::<_, Option<String>>(11)?,
                row.get::<_, Option<String>>(12)?,
                row.get::<_, Option<String>>(13)?,
                row.get::<_, Option<String>>(14)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    let entries = rows
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    let mut per_device: BTreeMap<String, Map<String, Value>> = BTreeMap::new();
    let parsed_payload: Option<Value> = serde_json::from_slice(payload).ok();
    let payload_text = String::from_utf8_lossy(payload).trim().to_owned();
    for (
        device_id,
        endpoint,
        capability_id,
        mapping_json,
        kind,
        access,
        value_type,
        unit,
        min,
        max,
        step,
        enum_json,
        device_class,
        display_name,
        fields_json,
    ) in entries
    {
        let Ok(mapping) = serde_json::from_str::<Value>(&mapping_json) else {
            continue;
        };
        let Some(state_topic) = mapping.get("stateTopic").and_then(Value::as_str) else {
            continue;
        };
        if state_topic != topic {
            continue;
        }
        let capability = Capability {
            id: capability_id.clone(),
            kind: CapabilityKind::parse(&kind).unwrap_or(CapabilityKind::Property),
            access: CapabilityAccess::parse(&access).unwrap_or(CapabilityAccess::ReadOnly),
            value_type: ValueType::parse(&value_type).unwrap_or(ValueType::String),
            unit,
            min,
            max,
            step,
            enum_values: enum_json.and_then(|text| serde_json::from_str(&text).ok()),
            device_class,
            display_name,
            fields: fields_json.and_then(|text| serde_json::from_str(&text).ok()),
        };
        let raw = if let Some(path) = mapping.get("valuePath").and_then(Value::as_str) {
            let mut current = parsed_payload.as_ref();
            for segment in path.split('.') {
                current = current.and_then(|value| value.get(segment));
            }
            match current {
                Some(value) => value.clone(),
                None => continue,
            }
        } else if let Some(value) = &parsed_payload {
            if value.is_object() && capability.value_type != ValueType::Object {
                let key = capability_id.as_str();
                match value.get(key) {
                    Some(found) => found.clone(),
                    None => Value::String(payload_text.clone()),
                }
            } else {
                value.clone()
            }
        } else {
            Value::String(payload_text.clone())
        };
        if let Some(value) = convert_from_device(&capability, &raw, &mapping) {
            per_device
                .entry(device_id)
                .or_default()
                .insert(state_key(&endpoint, &capability_id), value);
        }
    }
    let mut events = Vec::new();
    for (device_id, values) in per_device {
        let outcome = observe_state(
            db,
            core_id,
            &device_id,
            &values,
            Some(Availability::Online),
            &now_iso(),
        )?;
        events.extend(outcome.events);
    }
    Ok(events)
}
