use super::*;

pub(super) fn raw_values_for_binding(
    db: &Connection,
    device_id: &str,
    binding: &(String, String, String, i64),
) -> Result<Map<String, Value>, String> {
    let adapter = &binding.0;
    let native_id = &binding.1;
    let capabilities = load_capabilities(db, device_id)?;
    let mappings = load_device_mappings(db, device_id)?;
    let mut output = Map::new();
    match adapter.as_str() {
        ADAPTER_TUYA_LOCAL => {
            let raw: Option<String> = db
                .query_row(
                    "SELECT dps_json FROM tuya_local_devices WHERE device_id=?1",
                    [native_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            let Some(raw) = raw else {
                return Ok(output);
            };
            let dps: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            let dps_map = dps.as_object().cloned().unwrap_or_default();
            for (endpoint, capability) in capabilities {
                let Some(mapping) = mappings.iter().find(|mapping| {
                    mapping.adapter == ADAPTER_TUYA_LOCAL
                        && mapping.endpoint == endpoint
                        && mapping.capability_id == capability.id
                }) else {
                    continue;
                };
                let Some(dp) = mapping.mapping.get("dp").and_then(Value::as_u64) else {
                    continue;
                };
                if let Some(raw_value) = dps_map.get(&dp.to_string()) {
                    if let Some(value) =
                        convert_from_device(&capability, raw_value, &mapping.mapping)
                    {
                        output.insert(state_key(&endpoint, &capability.id), value);
                    }
                }
            }
        }
        ADAPTER_TUYA_CLOUD => {
            let raw: Option<String> = db
                .query_row(
                    "SELECT status_json FROM tuya_cloud_devices WHERE id=?1",
                    [native_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            let Some(raw) = raw else {
                return Ok(output);
            };
            let status: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            let mut by_code = Map::new();
            if let Some(items) = status.as_array() {
                for item in items {
                    if let (Some(code), Some(value)) =
                        (item.get("code").and_then(Value::as_str), item.get("value"))
                    {
                        by_code.insert(code.to_owned(), value.clone());
                    }
                }
            } else if let Some(object) = status.as_object() {
                by_code = object.clone();
            }
            for (endpoint, capability) in capabilities {
                let Some(mapping) = mappings.iter().find(|mapping| {
                    mapping.adapter == ADAPTER_TUYA_CLOUD
                        && mapping.endpoint == endpoint
                        && mapping.capability_id == capability.id
                }) else {
                    continue;
                };
                let Some(code) = mapping.mapping.get("code").and_then(Value::as_str) else {
                    continue;
                };
                if let Some(raw_value) = by_code.get(code) {
                    if let Some(value) =
                        convert_from_device(&capability, raw_value, &mapping.mapping)
                    {
                        output.insert(state_key(&endpoint, &capability.id), value);
                    }
                }
            }
        }
        ADAPTER_ZIGBEE => {
            let raw: Option<String> = db
                .query_row(
                    "SELECT metrics_json FROM zigbee_devices WHERE ieee_address=?1",
                    [native_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            let Some(raw) = raw else {
                return Ok(output);
            };
            let metrics: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            let metrics = metrics
                .get("values")
                .and_then(Value::as_object)
                .or_else(|| metrics.as_object())
                .cloned()
                .unwrap_or_default();
            for (endpoint, capability) in capabilities {
                let Some(mapping) = mappings.iter().find(|mapping| {
                    mapping.adapter == ADAPTER_ZIGBEE
                        && mapping.endpoint == endpoint
                        && mapping.capability_id == capability.id
                }) else {
                    continue;
                };
                let Some(property) = mapping.mapping.get("property").and_then(Value::as_str) else {
                    continue;
                };
                if let Some(raw_value) = metrics.get(property) {
                    if let Some(value) =
                        convert_from_device(&capability, raw_value, &mapping.mapping)
                    {
                        output.insert(state_key(&endpoint, &capability.id), value);
                    }
                }
            }
        }
        ADAPTER_GENERIC_MQTT => {
            // Generic MQTT state is event-driven from the southbound MQTT
            // subscription; persisted values are kept in devices.state_json.
        }
        _ => {}
    }
    Ok(output)
}

pub(super) fn binding_availability(
    db: &Connection,
    binding: &(String, String, String, i64),
) -> Result<Availability, String> {
    let native_id = &binding.1;
    match binding.0.as_str() {
        ADAPTER_TUYA_LOCAL => {
            let online: Option<i64> = db
                .query_row(
                    "SELECT online FROM tuya_local_devices WHERE device_id=?1",
                    [native_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            Ok(match online {
                Some(value) if value != 0 => Availability::Online,
                Some(_) => Availability::Offline,
                None => Availability::Unknown,
            })
        }
        ADAPTER_TUYA_CLOUD => {
            let online: Option<i64> = db
                .query_row(
                    "SELECT online FROM tuya_cloud_devices WHERE id=?1",
                    [native_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            Ok(match online {
                Some(value) if value != 0 => Availability::Online,
                Some(_) => Availability::Offline,
                None => Availability::Unknown,
            })
        }
        ADAPTER_ZIGBEE => {
            let online: Option<i64> = db
                .query_row(
                    "SELECT online FROM zigbee_devices WHERE ieee_address=?1",
                    [native_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            Ok(match online {
                Some(value) if value != 0 => Availability::Online,
                Some(_) => Availability::Offline,
                None => Availability::Unknown,
            })
        }
        ADAPTER_GENERIC_MQTT => Ok(Availability::Online),
        _ => Ok(Availability::Unknown),
    }
}

pub fn refresh_legacy_state(
    db: &Connection,
    core_id: &str,
    device_id: &str,
) -> Result<ObservationOutcome, String> {
    ensure_device_isolation(db, device_id)?;
    let bindings = load_device_bindings(db, device_id)?;
    let mut observed_at = now_iso();
    let mut selected: Option<(Map<String, Value>, Availability)> = None;
    for binding in &bindings {
        let values = raw_values_for_binding(db, device_id, binding)?;
        let availability = binding_availability(db, binding)?;
        if values.is_empty() {
            if selected.is_none() && availability != Availability::Unknown {
                selected = Some((values, availability));
            }
            continue;
        }
        let online = availability == Availability::Online;
        match &selected {
            None => selected = Some((values, availability)),
            Some((existing, _)) if existing.is_empty() => selected = Some((values, availability)),
            Some((_, existing_availability))
                if *existing_availability != Availability::Online && online =>
            {
                selected = Some((values, availability))
            }
            _ => {}
        }
    }
    if bindings.iter().any(|binding| {
        matches!(
            binding.0.as_str(),
            ADAPTER_TUYA_LOCAL | ADAPTER_TUYA_CLOUD | ADAPTER_ZIGBEE
        )
    }) {
        let timestamps: Vec<String> = bindings
            .iter()
            .filter_map(|binding| {
                let (table, column) = match binding.0.as_str() {
                    ADAPTER_TUYA_LOCAL => ("tuya_local_devices", "device_id"),
                    ADAPTER_TUYA_CLOUD => ("tuya_cloud_devices", "id"),
                    ADAPTER_ZIGBEE => ("zigbee_devices", "ieee_address"),
                    _ => return None,
                };
                let sql = match table {
                    "tuya_local_devices" => {
                        "SELECT updated_at FROM tuya_local_devices WHERE device_id=?1"
                    }
                    "tuya_cloud_devices" => "SELECT updated_at FROM tuya_cloud_devices WHERE id=?1",
                    _ => "SELECT updated_at FROM zigbee_devices WHERE ieee_address=?1",
                };
                let _ = column;
                db.query_row(sql, [&binding.1], |row| row.get::<_, String>(0))
                    .optional()
                    .ok()
                    .flatten()
                    .filter(|value| !value.is_empty())
            })
            .collect();
        if let Some(latest) = timestamps.into_iter().max() {
            observed_at = latest;
        }
    }
    let Some((values, availability)) = selected else {
        return observe_state(db, core_id, device_id, &Map::new(), None, &observed_at);
    };
    observe_state(
        db,
        core_id,
        device_id,
        &values,
        Some(availability),
        &observed_at,
    )
}

// ---------------------------------------------------------------------------
// Zigbee2MQTT exposes -> canonical capabilities
// ---------------------------------------------------------------------------
