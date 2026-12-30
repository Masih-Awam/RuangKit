use super::*;

pub use rk_adapter_zigbee::derive_zigbee_capabilities;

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
