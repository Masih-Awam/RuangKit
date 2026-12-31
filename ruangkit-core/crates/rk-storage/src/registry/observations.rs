//! Canonical observation and cached-state writers.
//!
//! Actionable device evidence flows through `observe_state_with_evidence`,
//! which merges only observed property keys, refuses stale generations/times,
//! and confirms pending commands only from a specific fresh observed value.
//! Cache refreshes and profile reapplication use `apply_cached_state`, which
//! never confirms commands and never rewrites observation timestamps.

use super::*;
use crate::domain::values_equal;

pub struct ObservationOutcome {
    pub changed: bool,
    pub revision: u64,
    pub events: Vec<CanonicalEvent>,
    pub confirmed_commands: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct ObservationEvidence {
    pub adapter: String,
    pub native_id: String,
    pub generation: Option<u64>,
    pub source: String,
    pub event_sequence: Option<u64>,
    pub observation_revision: Option<i64>,
}

fn parse_iso(value: &str) -> Option<chrono::DateTime<chrono::Utc>> {
    chrono::DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|time| time.with_timezone(&chrono::Utc))
}

/// Shared freshness predicate used before any cache mutation by adapters.
pub fn observation_evidence_fresh(
    db: &Connection,
    device_id: &str,
    observed_at: &str,
    evidence: Option<&ObservationEvidence>,
) -> Result<bool, String> {
    let row = db
        .query_row(
            "SELECT observed_at,observation_generation,observation_event_sequence FROM devices WHERE id=?1",
            [device_id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((stored_at, stored_generation, stored_sequence)) = row else {
        return Ok(false);
    };
    if let Some(evidence) = evidence {
        if let Some(stored_at) = stored_at.as_deref().and_then(parse_iso) {
            if let Some(incoming_at) = parse_iso(observed_at) {
                let duplicate_cloud =
                    evidence.adapter == ADAPTER_TUYA_CLOUD && incoming_at <= stored_at;
                if incoming_at < stored_at || duplicate_cloud {
                    return Ok(false);
                }
            }
        }
        if let Some(incoming_generation) = evidence.generation {
            let incoming_generation = incoming_generation as i64;
            if stored_generation.is_some_and(|stored| incoming_generation < stored) {
                return Ok(false);
            }
            if let Some(incoming_sequence) = evidence.event_sequence {
                if stored_generation == Some(incoming_generation)
                    && stored_sequence.is_some_and(|stored| incoming_sequence as i64 <= stored)
                {
                    return Ok(false);
                }
            }
        }
    }
    Ok(true)
}

pub fn observe_state(
    db: &Connection,
    core_id: &str,
    device_id: &str,
    values: &Map<String, Value>,
    availability: Option<Availability>,
    observed_at: &str,
) -> Result<ObservationOutcome, String> {
    observe_state_with_evidence(
        db,
        core_id,
        device_id,
        values,
        availability,
        observed_at,
        None,
    )
}

pub fn observe_state_with_evidence(
    db: &Connection,
    core_id: &str,
    device_id: &str,
    values: &Map<String, Value>,
    availability: Option<Availability>,
    observed_at: &str,
    evidence: Option<&ObservationEvidence>,
) -> Result<ObservationOutcome, String> {
    let row = db
        .query_row(
            "SELECT availability,revision,state_json,observed_at,removed,observation_adapter,observation_generation,availability_at,observation_event_sequence FROM devices WHERE id=?1",
            [device_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, Option<i64>>(6)?,
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, Option<i64>>(8)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((
        stored_availability,
        revision,
        state_json,
        stored_observed_at,
        removed,
        _stored_adapter,
        stored_generation,
        stored_availability_at,
        stored_sequence,
    )) = row
    else {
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

    if let Some(evidence) = evidence {
        if let Some(stored_at) = stored_observed_at.as_deref().and_then(parse_iso) {
            if let Some(incoming_at) = parse_iso(observed_at) {
                let duplicate_cloud =
                    evidence.adapter == ADAPTER_TUYA_CLOUD && incoming_at <= stored_at;
                if incoming_at < stored_at || duplicate_cloud {
                    return Ok(ObservationOutcome {
                        changed: false,
                        revision: revision.max(0) as u64,
                        events: Vec::new(),
                        confirmed_commands: Vec::new(),
                    });
                }
            }
        }
        if let Some(incoming_generation) = evidence.generation {
            let incoming_generation = incoming_generation as i64;
            if stored_generation.is_some_and(|stored| incoming_generation < stored) {
                return Ok(ObservationOutcome {
                    changed: false,
                    revision: revision.max(0) as u64,
                    events: Vec::new(),
                    confirmed_commands: Vec::new(),
                });
            }
            if let Some(incoming_sequence) = evidence.event_sequence {
                if stored_generation == Some(incoming_generation)
                    && stored_sequence.is_some_and(|stored| incoming_sequence as i64 <= stored)
                {
                    return Ok(ObservationOutcome {
                        changed: false,
                        revision: revision.max(0) as u64,
                        events: Vec::new(),
                        confirmed_commands: Vec::new(),
                    });
                }
            }
        }
        if availability.is_some() {
            if let Some(stored_at) = stored_availability_at.as_deref().and_then(parse_iso) {
                if let Some(incoming_at) = parse_iso(observed_at) {
                    if incoming_at < stored_at {
                        return Ok(ObservationOutcome {
                            changed: false,
                            revision: revision.max(0) as u64,
                            events: Vec::new(),
                            confirmed_commands: Vec::new(),
                        });
                    }
                }
            }
        }
    }

    let capabilities = load_capabilities(db, device_id)?;
    let mut by_key: HashMap<String, Capability> = HashMap::new();
    for (endpoint, capability) in &capabilities {
        by_key.insert(state_key(endpoint, &capability.id), capability.clone());
    }
    let mut state = serde_json::from_str::<Map<String, Value>>(&state_json).unwrap_or_default();
    let mut changed = false;
    let mut events = Vec::new();
    let mut observed_values = Map::new();
    let mut processed_data = false;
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
            processed_data = true;
            continue;
        }
        if !capability.access.readable() {
            continue;
        }
        processed_data = true;
        observed_values.insert(raw_key.clone(), value.clone());
        let unchanged = state
            .get(raw_key)
            .is_some_and(|existing| values_equal(existing, value));
        if !unchanged {
            state.insert(raw_key.clone(), value.clone());
            changed = true;
        }
    }
    let mut new_availability = stored_availability.clone();
    let mut availability_changed = false;
    let availability_provided = availability.is_some();
    if let Some(av) = availability {
        if Availability::parse(&stored_availability) != Some(av) {
            new_availability = av.as_str().to_owned();
            availability_changed = true;
            changed = true;
        }
    }
    if !processed_data && !availability_changed && !availability_provided {
        return Ok(ObservationOutcome {
            changed: false,
            revision: revision.max(0) as u64,
            events,
            confirmed_commands: Vec::new(),
        });
    }
    let new_revision = if changed { revision + 1 } else { revision };
    let state_text = Value::Object(state.clone()).to_string();
    let adapter_label = evidence.map(|item| format!("{}:{}", item.adapter, item.native_id));
    let generation = evidence.and_then(|item| item.generation.map(|value| value as i64));
    let event_sequence = evidence.and_then(|item| item.event_sequence.map(|value| value as i64));
    db.execute(
        "UPDATE devices SET availability=?2, revision=?3, state_json=?4, observed_at=CASE WHEN ?6=1 THEN ?5 ELSE observed_at END, availability_at=CASE WHEN ?9=1 THEN ?5 ELSE availability_at END, observation_adapter=CASE WHEN ?7 IS NOT NULL THEN ?7 ELSE observation_adapter END, observation_generation=COALESCE(?8, observation_generation), observation_event_sequence=CASE WHEN ?8 IS NULL THEN observation_event_sequence WHEN ?10 IS NOT NULL THEN ?10 WHEN observation_generation IS NULL OR observation_generation != ?8 THEN NULL ELSE observation_event_sequence END, updated_at=updated_at WHERE id=?1",
        params![
            device_id,
            new_availability,
            new_revision,
            state_text,
            observed_at,
            processed_data as i64,
            adapter_label,
            generation,
            availability.is_some() as i64,
            event_sequence
        ],
    )
    .map_err(|error| error.to_string())?;
    for (key, value) in &observed_values {
        db.execute(
            "INSERT INTO device_capability_observations(device_id,capability_key,value_json,observed_at,adapter,generation,event_sequence,observation_revision) VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(device_id,capability_key) DO UPDATE SET value_json=excluded.value_json,observed_at=excluded.observed_at,adapter=excluded.adapter,generation=excluded.generation,event_sequence=excluded.event_sequence,observation_revision=excluded.observation_revision",
            params![
                device_id,
                key,
                value.to_string(),
                observed_at,
                evidence.map(|item| item.adapter.as_str()).unwrap_or(""),
                generation,
                evidence.and_then(|item| item.event_sequence.map(|v| v as i64)),
                evidence.and_then(|item| item.observation_revision)
            ],
        )
        .map_err(|error| error.to_string())?;
    }
    if changed {
        events.push(CanonicalEvent {
            event_type: "state_changed".into(),
            core_id: core_id.to_owned(),
            device_id: device_id.to_owned(),
            payload: json!({
                "state": state,
                "revision": new_revision,
                "availability": new_availability,
                "observedAt": if processed_data { observed_at } else { stored_observed_at.as_deref().unwrap_or(observed_at) },
            }),
            timestamp: observed_at.to_owned(),
        });
    }
    let confirmed_commands = confirm_matching_commands(
        db,
        core_id,
        device_id,
        &observed_values,
        observed_at,
        evidence,
        &mut events,
    )?;
    let _ = new_revision;
    Ok(ObservationOutcome {
        changed,
        revision: new_revision.max(0) as u64,
        events,
        confirmed_commands,
    })
}

/// Refresh cached state/availability from persisted legacy tables or profile
/// changes without manufacturing fresh observation evidence or confirming
/// pending commands.
pub fn apply_cached_state(
    db: &Connection,
    core_id: &str,
    device_id: &str,
    values: &Map<String, Value>,
    availability: Option<Availability>,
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
    for (raw_key, value) in values {
        let Some(capability) = by_key.get(raw_key) else {
            continue;
        };
        if capability.kind != CapabilityKind::Property || !capability.access.readable() {
            continue;
        }
        if !state
            .get(raw_key)
            .is_some_and(|existing| values_equal(existing, value))
        {
            state.insert(raw_key.clone(), value.clone());
            changed = true;
        }
    }
    let mut new_availability = stored_availability.clone();
    if let Some(av) = availability {
        if Availability::parse(&stored_availability) != Some(av) {
            new_availability = av.as_str().to_owned();
            changed = true;
        }
    }
    if !changed {
        return Ok(ObservationOutcome {
            changed: false,
            revision: revision.max(0) as u64,
            events: Vec::new(),
            confirmed_commands: Vec::new(),
        });
    }
    let new_revision = revision.saturating_add(1);
    db.execute(
        "UPDATE devices SET availability=?2, revision=?3, state_json=?4 WHERE id=?1",
        params![
            device_id,
            new_availability,
            new_revision,
            Value::Object(state).to_string()
        ],
    )
    .map_err(|error| error.to_string())?;
    let _ = core_id;
    Ok(ObservationOutcome {
        changed: true,
        revision: new_revision.max(0) as u64,
        events: Vec::new(),
        confirmed_commands: Vec::new(),
    })
}

#[allow(clippy::too_many_arguments)]
fn confirm_matching_commands(
    db: &Connection,
    core_id: &str,
    device_id: &str,
    observed_values: &Map<String, Value>,
    now: &str,
    evidence: Option<&ObservationEvidence>,
    events: &mut Vec<CanonicalEvent>,
) -> Result<Vec<String>, String> {
    if observed_values.is_empty() {
        return Ok(Vec::new());
    }
    let mut statement = db
        .prepare(
            "SELECT id,capability,endpoint,value_json,request_id,principal,COALESCE(dispatched_at,updated_at),dispatch_generation,created_at,dispatch_config_revision,dispatch_boundary_sequence FROM command_journal WHERE device_id=?1 AND status='dispatched' ORDER BY created_at ASC,id ASC",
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
                row.get::<_, Option<i64>>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, Option<i64>>(9)?,
                row.get::<_, Option<i64>>(10)?,
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    let mut confirmed = Vec::new();
    let mut confirmed_keys: HashMap<String, String> = HashMap::new();
    let mut claimed_keys: BTreeSet<String> = BTreeSet::new();
    for (
        id,
        capability,
        endpoint,
        value_json,
        request_id,
        principal,
        dispatched_at,
        dispatch_generation,
        created_at,
        dispatch_config_revision,
        dispatch_boundary_sequence,
    ) in pending
    {
        if let Some(dispatched_at) = dispatched_at.as_deref() {
            if now < dispatched_at {
                continue;
            }
        }
        let evidence_adapter = evidence.map(|item| item.adapter.as_str()).unwrap_or("");
        if evidence_adapter == ADAPTER_TUYA_CLOUD {
            let Some(dispatch_revision) = dispatch_config_revision else {
                continue;
            };
            let current_revision = cloud_config_revision(db).ok().flatten();
            if current_revision != Some(dispatch_revision)
                || evidence.and_then(|item| item.observation_revision) != Some(dispatch_revision)
            {
                continue;
            }
        }
        if evidence_adapter == ADAPTER_TUYA_LOCAL {
            let Some(observed) = evidence.and_then(|item| item.generation) else {
                continue;
            };
            if dispatch_generation.map(|value| value.max(0) as u64) != Some(observed) {
                continue;
            }
            let Some(boundary) = dispatch_boundary_sequence else {
                continue;
            };
            let Some(sequence) = evidence.and_then(|item| item.event_sequence) else {
                continue;
            };
            if sequence as i64 <= boundary {
                continue;
            }
        } else if let (Some(dispatch_generation), Some(observed)) = (
            dispatch_generation,
            evidence.and_then(|item| item.generation),
        ) {
            if dispatch_generation.max(0) as u64 != observed {
                continue;
            }
        }
        let Ok(expected) = serde_json::from_str::<Value>(&value_json) else {
            continue;
        };
        let key = state_key(&endpoint, &capability);
        let Some(observed) = observed_values.get(&key) else {
            continue;
        };
        if !values_equal(observed, &expected) {
            continue;
        }
        // Per observation, confirm at most one pending command per capability
        // (oldest first) to avoid confirming a conflicting later command from
        // ambiguous evidence.
        if claimed_keys.contains(&key) {
            continue;
        }
        claimed_keys.insert(key.clone());
        confirmed_keys.insert(key.clone(), id.clone());
        let changed = db
            .execute(
                "UPDATE command_journal SET status='confirmed', updated_at=?2 WHERE id=?1 AND status='dispatched'",
                params![id, now],
            )
            .map_err(|error| error.to_string())?;
        if changed == 0 {
            continue;
        }
        confirmed.push(id.clone());
        let _ = created_at;
        db.execute(
            "DELETE FROM device_capability_observations WHERE device_id=?1 AND capability_key=?2",
            params![device_id, key],
        )
        .map_err(|error| error.to_string())?;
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
    let _ = confirmed_keys;
    Ok(confirmed)
}

/// Confirm a just-dispatched command from a genuinely fresh stored state
/// observation (for example a device push that arrived before the control ACK).
/// Requires both dispatch and verification evidence to carry matching
/// generation and post-send timestamps; otherwise leaves status unchanged.
type CommandReceiptRow = (Option<String>, Option<i64>, Option<i64>, Option<i64>);
type CapabilityEvidenceRow = (
    String,
    String,
    String,
    Option<i64>,
    Option<i64>,
    Option<i64>,
);

pub fn confirm_command_from_fresh_state(
    db: &Connection,
    _core_id: &str,
    command_id: &str,
) -> Result<Option<CommandView>, String> {
    let Some(command) = get_command(db, command_id)? else {
        return Ok(None);
    };
    if command.status != CommandStatus::Dispatched {
        return Ok(Some(command));
    }
    let receipt: Option<CommandReceiptRow> = db
        .query_row(
            "SELECT dispatched_at,dispatch_generation,dispatch_config_revision,dispatch_boundary_sequence FROM command_journal WHERE id=?1",
            [command_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((
        Some(dispatched_at),
        dispatch_generation,
        dispatch_config_revision,
        dispatch_boundary_sequence,
    )) = receipt
    else {
        return Ok(Some(command));
    };
    let key = state_key(
        command.endpoint.as_deref().unwrap_or(""),
        &command.capability,
    );
    let evidence: Option<CapabilityEvidenceRow> = db
        .query_row(
            "SELECT value_json,observed_at,adapter,generation,event_sequence,observation_revision FROM device_capability_observations WHERE device_id=?1 AND capability_key=?2",
            params![command.device_id, key],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((
        value_json,
        observed_at,
        adapter,
        observed_generation,
        event_sequence,
        observation_revision,
    )) = evidence
    else {
        return Ok(Some(command));
    };
    if parse_iso(&observed_at) < parse_iso(&dispatched_at) {
        return Ok(Some(command));
    }
    if let Some(expected) = dispatch_generation {
        if observed_generation != Some(expected) {
            return Ok(Some(command));
        }
    }
    if adapter == ADAPTER_TUYA_LOCAL {
        let Some(boundary) = dispatch_boundary_sequence else {
            return Ok(Some(command));
        };
        let Some(sequence) = event_sequence else {
            return Ok(Some(command));
        };
        if sequence <= boundary || dispatch_generation.is_none() {
            return Ok(Some(command));
        }
    }
    if adapter == ADAPTER_TUYA_CLOUD {
        let Some(dispatch_revision) = dispatch_config_revision else {
            return Ok(Some(command));
        };
        let current_revision = cloud_config_revision(db).ok().flatten();
        if current_revision != Some(dispatch_revision)
            || observation_revision != Some(dispatch_revision)
        {
            return Ok(Some(command));
        }
    }
    let Ok(observed_value) = serde_json::from_str::<Value>(&value_json) else {
        return Ok(Some(command));
    };
    if !values_equal(&observed_value, &command.value) {
        return Ok(Some(command));
    }
    // One observation delta can confirm at most one pending command.
    db.execute(
        "DELETE FROM device_capability_observations WHERE device_id=?1 AND capability_key=?2",
        params![command.device_id, key],
    )
    .map_err(|error| error.to_string())?;
    db.execute(
        "UPDATE command_journal SET status='confirmed', updated_at=?2 WHERE id=?1 AND status='dispatched'",
        params![command_id, now_iso()],
    )
    .map_err(|error| error.to_string())?;
    get_command(db, command_id)
}
