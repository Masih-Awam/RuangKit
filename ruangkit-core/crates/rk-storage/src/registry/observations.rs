use super::*;
use crate::domain::values_equal;

pub struct ObservationOutcome {
    pub changed: bool,
    pub revision: u64,
    pub events: Vec<CanonicalEvent>,
    pub confirmed_commands: Vec<String>,
}

pub fn observe_state(
    db: &Connection,
    core_id: &str,
    device_id: &str,
    values: &Map<String, Value>,
    availability: Option<Availability>,
    observed_at: &str,
) -> Result<ObservationOutcome, String> {
    let row = db
        .query_row(
            "SELECT availability,revision,state_json,removed FROM devices WHERE id=?1",
            [device_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((stored_availability, revision, state_json, removed)) = row else {
        return Err("Unknown device".into());
    };
    if removed != 0 {
        return Ok(ObservationOutcome {
            changed: false,
            revision: revision.max(0) as u64,
            events: Vec::new(),
            confirmed_commands: Vec::new(),
        });
    }
    let capabilities = load_capabilities(db, device_id)?;
    let mut by_key: HashMap<String, Capability> = HashMap::new();
    for (endpoint, capability) in &capabilities {
        by_key.insert(state_key(endpoint, &capability.id), capability.clone());
    }
    let mut state = serde_json::from_str::<Map<String, Value>>(&state_json).unwrap_or_default();
    let mut changed = false;
    let mut events = Vec::new();
    let mut processed = false;
    for (raw_key, value) in values {
        let Some(capability) = by_key.get(raw_key) else {
            continue;
        };
        if capability.kind == CapabilityKind::Event {
            events.push(CanonicalEvent {
                event_type: "action".into(),
                core_id: core_id.to_owned(),
                device_id: device_id.to_owned(),
                payload: json!({"capability": capability.id, "value": value}),
                timestamp: observed_at.to_owned(),
            });
            processed = true;
            continue;
        }
        if !capability.access.readable() {
            continue;
        }
        processed = true;
        let unchanged = state
            .get(raw_key)
            .is_some_and(|existing| values_equal(existing, value));
        if !unchanged {
            state.insert(raw_key.clone(), value.clone());
            changed = true;
        }
    }
    let mut new_availability = stored_availability.clone();
    if let Some(av) = availability {
        processed = true;
        if Availability::parse(&stored_availability) != Some(av) {
            new_availability = av.as_str().to_owned();
            changed = true;
        }
    }
    if !processed {
        return Ok(ObservationOutcome {
            changed: false,
            revision: revision.max(0) as u64,
            events,
            confirmed_commands: Vec::new(),
        });
    }
    let new_revision = if changed { revision + 1 } else { revision };
    let state_text = Value::Object(state.clone()).to_string();
    db.execute(
        "UPDATE devices SET availability=?2, revision=?3, state_json=?4, observed_at=?5, updated_at=?5 WHERE id=?1",
        params![device_id, new_availability, new_revision, state_text, observed_at],
    )
    .map_err(|error| error.to_string())?;
    if changed {
        events.push(CanonicalEvent {
            event_type: "state_changed".into(),
            core_id: core_id.to_owned(),
            device_id: device_id.to_owned(),
            payload: json!({
                "state": state,
                "revision": new_revision,
                "availability": new_availability,
                "observedAt": observed_at,
            }),
            timestamp: observed_at.to_owned(),
        });
    }
    let confirmed_commands =
        confirm_matching_commands(db, core_id, device_id, &state, observed_at, &mut events)?;
    Ok(ObservationOutcome {
        changed,
        revision: new_revision.max(0) as u64,
        events,
        confirmed_commands,
    })
}

fn confirm_matching_commands(
    db: &Connection,
    core_id: &str,
    device_id: &str,
    state: &Map<String, Value>,
    now: &str,
    events: &mut Vec<CanonicalEvent>,
) -> Result<Vec<String>, String> {
    let mut statement = db
        .prepare(
            "SELECT id,capability,endpoint,value_json,request_id,principal,COALESCE(dispatched_at,updated_at) FROM command_journal WHERE device_id=?1 AND status='dispatched'",
        )
        .map_err(|error| error.to_string())?;
    let pending = statement
        .query_map([device_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Option<String>>(6)?,
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    let mut confirmed = Vec::new();
    for (id, capability, endpoint, value_json, request_id, principal, dispatched_at) in pending {
        if let Some(dispatched_at) = dispatched_at.as_deref() {
            if now < dispatched_at {
                continue;
            }
        }
        let Ok(expected) = serde_json::from_str::<Value>(&value_json) else {
            continue;
        };
        let key = state_key(&endpoint, &capability);
        if state
            .get(&key)
            .is_some_and(|observed| values_equal(observed, &expected))
        {
            db.execute(
                "UPDATE command_journal SET status='confirmed', updated_at=?2 WHERE id=?1 AND status='dispatched'",
                params![id, now],
            )
            .map_err(|error| error.to_string())?;
            confirmed.push(id.clone());
            events.push(CanonicalEvent {
                event_type: "command_updated".into(),
                core_id: core_id.to_owned(),
                device_id: device_id.to_owned(),
                payload: json!({
                    "id": id,
                    "requestId": request_id,
                    "principal": principal,
                    "status": "confirmed",
                    "error": null,
                }),
                timestamp: now.to_owned(),
            });
        }
    }
    Ok(confirmed)
}

// ---------------------------------------------------------------------------
// Command journal
// ---------------------------------------------------------------------------
