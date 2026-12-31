use super::*;
use crate::domain::valid_device_id;

fn parse_capability_row(
    endpoint: String,
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<(String, Capability)> {
    let id: String = row.get(0)?;
    let kind = CapabilityKind::parse(&row.get::<_, String>(1)?).unwrap_or(CapabilityKind::Property);
    let access =
        CapabilityAccess::parse(&row.get::<_, String>(2)?).unwrap_or(CapabilityAccess::ReadOnly);
    let value_type = ValueType::parse(&row.get::<_, String>(3)?).unwrap_or(ValueType::String);
    let enum_json: Option<String> = row.get(8)?;
    let display_name: Option<String> = row.get(10)?;
    let fields_json: Option<String> = row.get(11)?;
    Ok((
        endpoint,
        Capability {
            id,
            kind,
            access,
            value_type,
            unit: row.get(4)?,
            min: row.get(5)?,
            max: row.get(6)?,
            step: row.get(7)?,
            enum_values: enum_json.and_then(|text| serde_json::from_str(&text).ok()),
            device_class: row.get(9)?,
            display_name,
            fields: fields_json.and_then(|text| serde_json::from_str(&text).ok()),
        },
    ))
}

pub fn load_capabilities(
    db: &Connection,
    device_id: &str,
) -> Result<Vec<(String, Capability)>, String> {
    let mut statement = db
        .prepare(
            "SELECT capability_id,kind,access,value_type,unit,min,max,step,enum_json,device_class,display_name,fields_json,endpoint FROM device_capabilities WHERE device_id=?1 ORDER BY endpoint, capability_id",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([device_id], |row| parse_capability_row(row.get(12)?, row))
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())
}

pub fn load_device_bindings(
    db: &Connection,
    device_id: &str,
) -> Result<Vec<(String, String, String, i64)>, String> {
    let mut statement = db
        .prepare(
            "SELECT adapter,native_id,endpoint,priority FROM device_bindings WHERE device_id=?1 ORDER BY priority, adapter, native_id, endpoint",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([device_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())
}

fn binding_lookup(
    db: &Connection,
    adapter: &str,
    native_id: &str,
    endpoint: &str,
) -> Result<Option<(String, bool)>, String> {
    db.query_row(
        "SELECT d.id, d.removed FROM device_bindings b JOIN devices d ON d.id=b.device_id WHERE b.adapter=?1 AND b.native_id=?2 AND b.endpoint=?3",
        params![adapter, native_id, endpoint],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? != 0)),
    )
    .optional()
    .map_err(|error| error.to_string())
}

#[allow(clippy::too_many_arguments)]
pub fn ensure_binding(
    db: &Connection,
    adapter: &str,
    native_id: &str,
    endpoint: &str,
    priority: i64,
    name: &str,
    device_type: &str,
    manufacturer: &str,
    model: &str,
) -> Result<(String, bool), String> {
    if adapter.is_empty() || native_id.is_empty() || native_id.len() > 256 {
        return Err("Invalid adapter/native identity".into());
    }
    if !valid_endpoint(endpoint) {
        return Err("Invalid endpoint".into());
    }
    if let Some(found) = binding_lookup(db, adapter, native_id, endpoint)? {
        return Ok(found);
    }
    let now = now_iso();
    let device_id = generate_device_id()?;
    db.execute_batch("SAVEPOINT ensure_binding")
        .map_err(|e| e.to_string())?;
    let created = (|| -> Result<(), String> {
        db.execute(
            "INSERT INTO devices(id,name,type,manufacturer,model,availability,revision,state_json,removed,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,'unknown',0,'{}',0,?6,?6)",
            params![device_id, name, device_type, manufacturer, model, now],
        )
        .map_err(|error| format!("could not create device: {error}"))?;
        db.execute(
            "INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES(?1,?2,?3,?4,?5,?6)",
            params![device_id, adapter, native_id, endpoint, priority, now],
        )
        .map_err(|error| format!("could not create device binding: {error}"))?;
        Ok(())
    })();
    match created {
        Ok(()) => {
            db.execute_batch("RELEASE ensure_binding")
                .map_err(|e| e.to_string())?;
            Ok((device_id, false))
        }
        Err(error) => {
            let _ = db.execute_batch("ROLLBACK TO ensure_binding; RELEASE ensure_binding");
            if let Some(found) = binding_lookup(db, adapter, native_id, endpoint)? {
                Ok(found)
            } else {
                Err(error)
            }
        }
    }
}

pub fn associate_binding(
    db: &Connection,
    device_id: &str,
    adapter: &str,
    native_id: &str,
    endpoint: &str,
    priority: Option<i64>,
) -> Result<(), String> {
    if !matches!(
        adapter,
        ADAPTER_TUYA_LOCAL | ADAPTER_TUYA_CLOUD | ADAPTER_ZIGBEE | ADAPTER_GENERIC_MQTT
    ) {
        return Err("Unsupported adapter kind".into());
    }
    if !valid_device_id(device_id) {
        return Err("Invalid device ID".into());
    }
    if native_id.is_empty() || native_id.len() > 256 || native_id.chars().any(char::is_control) {
        return Err("Invalid native identity".into());
    }
    if !valid_endpoint(endpoint) {
        return Err("Invalid endpoint".into());
    }
    if !device_exists(db, device_id)? {
        return Err("Device not found or removed".into());
    }
    ensure_binding_allowed(db, device_id, adapter, native_id, endpoint)?;
    let default_priority = match adapter {
        ADAPTER_TUYA_LOCAL => PRIORITY_TUYA_LOCAL,
        ADAPTER_ZIGBEE => PRIORITY_ZIGBEE,
        ADAPTER_GENERIC_MQTT => PRIORITY_GENERIC_MQTT,
        _ => PRIORITY_TUYA_CLOUD,
    };
    db.execute(
        "INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(adapter,native_id,endpoint) DO UPDATE SET device_id=excluded.device_id, priority=excluded.priority",
        params![
            device_id,
            adapter,
            native_id,
            endpoint,
            priority.unwrap_or(default_priority).clamp(1, 1000),
            now_iso()
        ],
    )
    .map_err(|error| format!("could not associate device binding: {error}"))?;
    Ok(())
}

pub fn update_device_metadata(
    db: &Connection,
    device_id: &str,
    name: &str,
    device_type: &str,
    manufacturer: &str,
    model: &str,
) -> Result<(), String> {
    db.execute(
        "UPDATE devices SET name=?2,type=?3,manufacturer=?4,model=?5,updated_at=?6 WHERE id=?1 AND removed=0",
        params![device_id, name, device_type, manufacturer, model, now_iso()],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn ha_export_override(db: &Connection, device_id: &str) -> Result<Option<bool>, String> {
    db.query_row(
        "SELECT ha_export FROM devices WHERE id=?1",
        [device_id],
        |row| row.get::<_, Option<i64>>(0),
    )
    .optional()
    .map(|value| value.flatten().map(|flag| flag != 0))
    .map_err(|error| error.to_string())
}

pub fn set_ha_export(
    db: &Connection,
    device_id: &str,
    enabled: Option<bool>,
) -> Result<bool, String> {
    let changed = db
        .execute(
            "UPDATE devices SET ha_export=?2,updated_at=?3 WHERE id=?1",
            params![device_id, enabled.map(|value| value as i64), now_iso()],
        )
        .map_err(|error| error.to_string())?;
    Ok(changed > 0)
}

pub fn remove_device(db: &Connection, device_id: &str) -> Result<bool, String> {
    let changed = db
        .execute(
            "UPDATE devices SET removed=1, availability='offline', updated_at=?2 WHERE id=?1 AND removed=0",
            params![device_id, now_iso()],
        )
        .map_err(|error| error.to_string())?;
    Ok(changed > 0)
}

pub fn restore_device(db: &Connection, device_id: &str) -> Result<bool, String> {
    let changed = db
        .execute(
            "UPDATE devices SET removed=0, availability='unknown', updated_at=?2 WHERE id=?1 AND removed=1",
            params![device_id, now_iso()],
        )
        .map_err(|error| error.to_string())?;
    Ok(changed > 0)
}

pub fn device_exists(db: &Connection, device_id: &str) -> Result<bool, String> {
    db.query_row(
        "SELECT removed FROM devices WHERE id=?1",
        [device_id],
        |row| row.get::<_, i64>(0),
    )
    .optional()
    .map(|row| row.is_some_and(|removed| removed == 0))
    .map_err(|error| error.to_string())
}

fn stale_after_seconds() -> i64 {
    std::env::var("DEVICE_STALE_AFTER_SECONDS")
        .ok()
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(300)
        .clamp(1, 86_400)
}

fn effective_availability(
    stored: Availability,
    availability_at: Option<&str>,
    now: chrono::DateTime<chrono::Utc>,
) -> (Availability, bool) {
    if stored != Availability::Online {
        return (stored, false);
    }
    let Some(observed) =
        availability_at.and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
    else {
        return (Availability::Stale, true);
    };
    let age = (now - observed.with_timezone(&chrono::Utc)).num_seconds();
    if age > stale_after_seconds() {
        (Availability::Stale, true)
    } else {
        (Availability::Online, false)
    }
}

pub fn device_view(
    db: &Connection,
    core_id: &str,
    device_id: &str,
) -> Result<Option<DeviceView>, String> {
    let row = db
        .query_row(
            "SELECT name,type,manufacturer,model,availability,revision,state_json,observed_at,removed,availability_at FROM devices WHERE id=?1",
            [device_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, i64>(8)?,
                    row.get::<_, Option<String>>(9)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((
        name,
        device_type,
        manufacturer,
        model,
        availability,
        revision,
        state_json,
        observed_at,
        removed,
        availability_at,
    )) = row
    else {
        return Ok(None);
    };
    if removed != 0 {
        return Ok(None);
    }
    let bindings = load_device_bindings(db, device_id)?;
    let adapter = bindings
        .first()
        .map(|binding| binding.0.clone())
        .unwrap_or_default();
    let stored_availability = Availability::parse(&availability).unwrap_or(Availability::Unknown);
    let (effective, _stale) = effective_availability(
        stored_availability,
        availability_at.as_deref(),
        chrono::Utc::now(),
    );
    let capabilities = load_capabilities(db, device_id)?
        .into_iter()
        .map(|(_, capability)| capability)
        .collect();
    let state = serde_json::from_str::<Map<String, Value>>(&state_json).unwrap_or_default();
    Ok(Some(DeviceView {
        schema_version: CONTRACT_SCHEMA_VERSION,
        core_id: core_id.to_owned(),
        id: device_id.to_owned(),
        name,
        adapter,
        device_type,
        manufacturer: (!manufacturer.is_empty()).then_some(manufacturer),
        model: (!model.is_empty()).then_some(model),
        capabilities,
        availability: effective,
        revision: revision.max(0) as u64,
        state,
        observed_at,
    }))
}

pub fn device_state_view(
    db: &Connection,
    core_id: &str,
    device_id: &str,
) -> Result<Option<DeviceStateView>, String> {
    let row = db
        .query_row(
            "SELECT availability,revision,state_json,observed_at,removed,availability_at FROM devices WHERE id=?1",
            [device_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((availability, revision, state_json, observed_at, removed, availability_at)) = row
    else {
        return Ok(None);
    };
    if removed != 0 {
        return Ok(None);
    }
    let stored = Availability::parse(&availability).unwrap_or(Availability::Unknown);
    let (effective, stale) =
        effective_availability(stored, availability_at.as_deref(), chrono::Utc::now());
    Ok(Some(DeviceStateView {
        schema_version: CONTRACT_SCHEMA_VERSION,
        core_id: core_id.to_owned(),
        id: device_id.to_owned(),
        availability: effective,
        revision: revision.max(0) as u64,
        state: serde_json::from_str(&state_json).unwrap_or_default(),
        observed_at,
        stale,
    }))
}

pub fn list_devices(
    db: &Connection,
    core_id: &str,
    adapter_filter: Option<&str>,
    type_filter: Option<&str>,
    availability_filter: Option<&str>,
    cursor: Option<&str>,
    limit: usize,
) -> Result<(Vec<DeviceView>, Option<String>), String> {
    let limit = limit.clamp(1, 200);
    let mut statement = db
        .prepare("SELECT id FROM devices WHERE removed=0 ORDER BY id LIMIT 10000")
        .map_err(|error| error.to_string())?;
    let ids = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    let mut devices = Vec::new();
    for id in ids {
        if let Some(cursor) = cursor {
            if id.as_str() <= cursor {
                continue;
            }
        }
        let Some(view) = device_view(db, core_id, &id)? else {
            continue;
        };
        if adapter_filter.is_some_and(|value| view.adapter != value) {
            continue;
        }
        if type_filter.is_some_and(|value| view.device_type != value) {
            continue;
        }
        if availability_filter.is_some_and(|value| view.availability.as_str() != value) {
            continue;
        }
        devices.push(view);
        if devices.len() > limit {
            break;
        }
    }
    let next_cursor = if devices.len() > limit {
        devices.truncate(limit);
        devices.last().map(|device| device.id.clone())
    } else {
        None
    };
    Ok((devices, next_cursor))
}

pub fn device_id_for_binding(
    db: &Connection,
    adapter: &str,
    native_id: &str,
    endpoint: &str,
) -> Result<Option<String>, String> {
    db.query_row(
        "SELECT device_id FROM device_bindings WHERE adapter=?1 AND native_id=?2 AND endpoint=?3",
        params![adapter, native_id, endpoint],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(|error| error.to_string())
}

pub fn active_device_ids(db: &Connection) -> Result<Vec<String>, String> {
    let mut statement = db
        .prepare("SELECT id FROM devices WHERE removed=0 ORDER BY id LIMIT 5000")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())
}

pub fn capability_for(
    db: &Connection,
    device_id: &str,
    endpoint: &str,
    capability_id: &str,
) -> Result<Option<Capability>, String> {
    Ok(load_capabilities(db, device_id)?
        .into_iter()
        .find(|(binding_endpoint, capability)| {
            binding_endpoint == endpoint && capability.id == capability_id
        })
        .map(|(_, capability)| capability))
}

/// Canonical capabilities that have an explicit mapping for one adapter.
/// Telemetry/projection layers must treat this as the only source of writable
/// control metadata; an observed value or legacy DP column never creates one.
pub fn mapped_capabilities(
    db: &Connection,
    device_id: &str,
    adapter: &str,
) -> Result<Vec<Value>, String> {
    let mut statement = db
        .prepare(
            "SELECT d.endpoint,d.capability_id,d.kind,d.access,d.value_type,d.device_class,d.display_name,d.unit,d.min,d.max,d.step,d.enum_json,d.fields_json FROM device_capabilities d JOIN capability_mappings m ON m.device_id=d.device_id AND m.endpoint=d.endpoint AND m.capability_id=d.capability_id AND m.adapter=?2 WHERE d.device_id=?1 ORDER BY d.endpoint,d.capability_id",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(params![device_id, adapter], |row| {
            let mut value = Map::new();
            value.insert("id".into(), json!(row.get::<_, String>(1)?));
            value.insert("endpoint".into(), json!(row.get::<_, String>(0)?));
            value.insert("kind".into(), json!(row.get::<_, String>(2)?));
            value.insert("access".into(), json!(row.get::<_, String>(3)?));
            value.insert("valueType".into(), json!(row.get::<_, String>(4)?));
            if let Some(device_class) = row.get::<_, Option<String>>(5)? {
                value.insert("deviceClass".into(), json!(device_class));
            }
            if let Some(display_name) = row.get::<_, Option<String>>(6)? {
                value.insert("displayName".into(), json!(display_name));
            }
            if let Some(unit) = row.get::<_, Option<String>>(7)? {
                value.insert("unit".into(), json!(unit));
            }
            if let Some(min) = row.get::<_, Option<f64>>(8)? {
                value.insert("min".into(), json!(min));
            }
            if let Some(max) = row.get::<_, Option<f64>>(9)? {
                value.insert("max".into(), json!(max));
            }
            if let Some(step) = row.get::<_, Option<f64>>(10)? {
                value.insert("step".into(), json!(step));
            }
            let enum_values = row
                .get::<_, Option<String>>(11)?
                .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                .and_then(|value| value.as_array().cloned());
            if let Some(enum_values) = enum_values {
                value.insert("enum".into(), json!(enum_values));
            }
            let fields = row
                .get::<_, Option<String>>(12)?
                .and_then(|text| serde_json::from_str::<Value>(&text).ok())
                .and_then(|value| value.as_array().cloned());
            if let Some(fields) = fields {
                value.insert("fields".into(), json!(fields));
            }
            Ok(Value::Object(value))
        })
        .map_err(|error| error.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// Observations
// ---------------------------------------------------------------------------
