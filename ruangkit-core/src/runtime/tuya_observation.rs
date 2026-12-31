//! Single ingress/egress pathway from Tuya protocol observations to canonical
//! state and command confirmation. It maps only explicitly configured
//! capability mappings, filters profile-specific sensitive IR DPs from
//! ordinary caches/telemetry, and passes real observation deltas to the storage
//! evidence pipeline.

use crate::domain::{state_key, Availability, CanonicalEvent};
use crate::registry::{self, ObservationEvidence, ObservationOutcome};
use crate::runtime::tuya_profile::is_ir_profile;
use crate::tuya_cloud::TuyaCloudStatusItem;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{Map, Value};

pub(crate) fn is_sensitive_local_dp(ir_profile: &str, key: &str) -> bool {
    is_ir_profile(ir_profile) && matches!(key, "201" | "202")
}

pub(crate) fn filter_local_dps(ir_profile: &str, dps: &Map<String, Value>) -> Map<String, Value> {
    dps.iter()
        .filter(|(key, _)| !is_sensitive_local_dp(ir_profile, key))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect()
}

pub(crate) fn is_sensitive_cloud_status_code(code: &str) -> bool {
    let lower = code.to_ascii_lowercase();
    lower.starts_with("ir_") || lower == "ir"
}

fn is_context_sensitive_cloud_code(code: &str, ir_context: bool) -> bool {
    is_sensitive_cloud_status_code(code)
        || (ir_context
            && matches!(
                code.to_ascii_lowercase().as_str(),
                "control" | "study" | "study_result"
            ))
}

pub(crate) fn filter_cloud_status(items: &[TuyaCloudStatusItem]) -> Vec<TuyaCloudStatusItem> {
    items
        .iter()
        .filter(|item| !is_sensitive_cloud_status_code(&item.code))
        .cloned()
        .collect()
}

pub(crate) fn filter_cloud_status_with_context(
    items: &[TuyaCloudStatusItem],
    ir_context: bool,
) -> Vec<TuyaCloudStatusItem> {
    items
        .iter()
        .filter(|item| !is_context_sensitive_cloud_code(&item.code, ir_context))
        .cloned()
        .collect()
}

fn cloud_ir_context_locked(db: &Connection, canonical_id: &str) -> bool {
    let has_ir_capability: bool = db
        .query_row(
            "SELECT COUNT(*) FROM device_capabilities WHERE device_id=?1 AND capability_id LIKE 'ir_%'",
            [canonical_id],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
        > 0;
    let has_ir_profile: bool = db
        .query_row(
            "SELECT COUNT(*) FROM device_profiles WHERE device_id=?1 AND profile_json LIKE '%\"irProfile\"%'",
            [canonical_id],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
        > 0;
    has_ir_capability || has_ir_profile
}

pub(crate) fn mapped_values_from_dps(
    db: &Connection,
    canonical_id: &str,
    dps: &Map<String, Value>,
) -> Result<Map<String, Value>, String> {
    let capabilities = registry::load_capabilities(db, canonical_id)?;
    let mappings = registry::load_device_mappings(db, canonical_id)?;
    let mut values = Map::new();
    for (endpoint, capability) in &capabilities {
        let Some(mapping) = mappings.iter().find(|mapping| {
            mapping.adapter == registry::ADAPTER_TUYA_LOCAL
                && mapping.endpoint == *endpoint
                && mapping.capability_id == capability.id
        }) else {
            continue;
        };
        let Some(dp) = mapping.mapping.get("dp").and_then(Value::as_u64) else {
            continue;
        };
        let Some(raw) = dps.get(&dp.to_string()) else {
            continue;
        };
        if let Some(converted) = registry::convert_from_device(capability, raw, &mapping.mapping) {
            values.insert(state_key(endpoint, &capability.id), converted);
        }
    }
    Ok(values)
}

pub(crate) fn mapped_values_from_cloud_status(
    db: &Connection,
    canonical_id: &str,
    status: &[TuyaCloudStatusItem],
) -> Result<Map<String, Value>, String> {
    let capabilities = registry::load_capabilities(db, canonical_id)?;
    let mappings = registry::load_device_mappings(db, canonical_id)?;
    let mut values = Map::new();
    for (endpoint, capability) in &capabilities {
        let Some(mapping) = mappings.iter().find(|mapping| {
            mapping.adapter == registry::ADAPTER_TUYA_CLOUD
                && mapping.endpoint == *endpoint
                && mapping.capability_id == capability.id
        }) else {
            continue;
        };
        let Some(code) = mapping.mapping.get("code").and_then(Value::as_str) else {
            continue;
        };
        let Some(item) = status.iter().find(|item| item.code == code) else {
            continue;
        };
        if let Some(converted) =
            registry::convert_from_device(capability, &item.value, &mapping.mapping)
        {
            values.insert(state_key(endpoint, &capability.id), converted);
        }
    }
    Ok(values)
}

pub(crate) fn local_ir_profile_locked(db: &Connection, native_id: &str) -> String {
    db.query_row(
        "SELECT ir_profile FROM tuya_local_devices WHERE device_id=?1",
        [native_id],
        |row| row.get(0),
    )
    .optional()
    .ok()
    .flatten()
    .unwrap_or_default()
}

pub(crate) fn canonical_for_native(
    db: &Connection,
    adapter: &str,
    native_id: &str,
) -> Result<Option<String>, String> {
    registry::device_id_for_binding(db, adapter, native_id, "")
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn observe_local_dps_locked(
    db: &Connection,
    core_id: &str,
    native_id: &str,
    dps: &Map<String, Value>,
    generation: Option<u64>,
    event_sequence: Option<u64>,
    source: &str,
    observed_at: &str,
) -> Result<Vec<CanonicalEvent>, String> {
    let Some(canonical_id) = canonical_for_native(db, registry::ADAPTER_TUYA_LOCAL, native_id)?
    else {
        return Ok(Vec::new());
    };
    if !registry::device_exists(db, &canonical_id)? {
        return Ok(Vec::new());
    }
    // Validate current ownership and enabled state BEFORE any mutation.
    let row: Option<(String, i64)> = db
        .query_row(
            "SELECT ir_profile,enabled FROM tuya_local_devices WHERE device_id=?1",
            [native_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((ir_profile, enabled)) = row else {
        return Ok(Vec::new());
    };
    if enabled == 0
        || canonical_for_native(db, registry::ADAPTER_TUYA_LOCAL, native_id)?.as_deref()
            != Some(canonical_id.as_str())
        || registry::ensure_device_isolation(db, &canonical_id).is_err()
    {
        return Ok(Vec::new());
    }
    let evidence = ObservationEvidence {
        adapter: registry::ADAPTER_TUYA_LOCAL.into(),
        native_id: native_id.to_owned(),
        generation,
        source: source.to_owned(),
        event_sequence,
        observation_revision: None,
    };
    // Stale/future-generation evidence must not touch the raw cache either.
    if !registry::observation_evidence_fresh(db, &canonical_id, observed_at, Some(&evidence))? {
        return Ok(Vec::new());
    }
    let filtered = filter_local_dps(&ir_profile, dps);
    db.execute_batch("SAVEPOINT tuya_local_observe")
        .map_err(|error| error.to_string())?;
    let result = (|| -> Result<Vec<CanonicalEvent>, String> {
        if !filtered.is_empty() {
            let existing: Option<String> = db
                .query_row(
                    "SELECT dps_json FROM tuya_local_devices WHERE device_id=?1",
                    [native_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|error| error.to_string())?;
            let mut cached = existing
                .as_deref()
                .and_then(|text| serde_json::from_str::<Map<String, Value>>(text).ok())
                .unwrap_or_default();
            cached.retain(|key, _| !is_sensitive_local_dp(&ir_profile, key));
            for (key, value) in &filtered {
                cached.insert(key.clone(), value.clone());
            }
            db.execute(
                "UPDATE tuya_local_devices SET dps_json=?2,online=1,connection_state='ready',last_success_at=?3,last_error_code=NULL,updated_at=?3 WHERE device_id=?1",
                params![native_id, Value::Object(cached).to_string(), observed_at],
            )
            .map_err(|error| error.to_string())?;
        }
        if is_ir_profile(&ir_profile) {
            if let Some(existing) = db
                .query_row(
                    "SELECT dps_json FROM tuya_local_devices WHERE device_id=?1",
                    [native_id],
                    |row| row.get::<_, String>(0),
                )
                .optional()
                .map_err(|error| error.to_string())?
            {
                if let Ok(mut cached) = serde_json::from_str::<Map<String, Value>>(&existing) {
                    let before = cached.len();
                    cached.retain(|key, _| !is_sensitive_local_dp(&ir_profile, key));
                    if cached.len() != before {
                        db.execute(
                            "UPDATE tuya_local_devices SET dps_json=?2 WHERE device_id=?1",
                            params![native_id, Value::Object(cached).to_string()],
                        )
                        .map_err(|error| error.to_string())?;
                    }
                }
            }
        }
        let values = mapped_values_from_dps(db, &canonical_id, &filtered)?;
        let outcome = registry::observe_state_with_evidence(
            db,
            core_id,
            &canonical_id,
            &values,
            Some(Availability::Online),
            observed_at,
            Some(&evidence),
        )?;
        Ok(outcome.events)
    })();
    match result {
        Ok(events) => {
            db.execute_batch("RELEASE tuya_local_observe")
                .map_err(|error| error.to_string())?;
            Ok(events)
        }
        Err(error) => {
            let _ = db.execute_batch("ROLLBACK TO tuya_local_observe; RELEASE tuya_local_observe");
            Err(error)
        }
    }
}

pub(crate) fn observe_local_availability_locked(
    db: &Connection,
    core_id: &str,
    native_id: &str,
    availability: Availability,
    observed_at: &str,
    generation: Option<u64>,
    source: &str,
) -> Result<Vec<CanonicalEvent>, String> {
    let Some(canonical_id) = canonical_for_native(db, registry::ADAPTER_TUYA_LOCAL, native_id)?
    else {
        return Ok(Vec::new());
    };
    if !registry::device_exists(db, &canonical_id)? {
        return Ok(Vec::new());
    }
    let outcome = registry::observe_state_with_evidence(
        db,
        core_id,
        &canonical_id,
        &Map::new(),
        Some(availability),
        observed_at,
        Some(&ObservationEvidence {
            adapter: registry::ADAPTER_TUYA_LOCAL.into(),
            native_id: native_id.to_owned(),
            generation,
            source: source.to_owned(),
            event_sequence: None,
            observation_revision: None,
        }),
    )?;
    Ok(outcome.events)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn observe_cloud_status_locked(
    db: &Connection,
    core_id: &str,
    native_id: &str,
    status: &[TuyaCloudStatusItem],
    availability: Option<Availability>,
    observed_at: &str,
    source: &str,
    observation_revision: Option<i64>,
) -> Result<(ObservationOutcome, Vec<CanonicalEvent>), String> {
    let Some(canonical_id) = canonical_for_native(db, registry::ADAPTER_TUYA_CLOUD, native_id)?
    else {
        return Err("Unknown Cloud device binding".into());
    };
    if !registry::device_exists(db, &canonical_id)?
        || canonical_for_native(db, registry::ADAPTER_TUYA_CLOUD, native_id)?.as_deref()
            != Some(canonical_id.as_str())
        || registry::ensure_device_isolation(db, &canonical_id).is_err()
    {
        return Err("Cloud device is removed or rebound".into());
    }
    let Some(active_revision) = registry::cloud_config_revision(db)? else {
        return Err("Tuya Cloud observation revision is missing".into());
    };
    if observation_revision != Some(active_revision) {
        return Err("Tuya Cloud observation revision is stale or missing".into());
    }
    let ir_context = cloud_ir_context_locked(db, &canonical_id);
    let filtered = filter_cloud_status_with_context(status, ir_context);
    let evidence = ObservationEvidence {
        adapter: registry::ADAPTER_TUYA_CLOUD.into(),
        native_id: native_id.to_owned(),
        generation: None,
        source: source.to_owned(),
        event_sequence: None,
        observation_revision,
    };
    if !registry::observation_evidence_fresh(db, &canonical_id, observed_at, Some(&evidence))? {
        return Ok((
            ObservationOutcome {
                changed: false,
                revision: 0,
                events: Vec::new(),
                confirmed_commands: Vec::new(),
            },
            Vec::new(),
        ));
    }
    db.execute_batch("SAVEPOINT tuya_cloud_observe")
        .map_err(|error| error.to_string())?;
    let result = (|| -> Result<(ObservationOutcome, Vec<CanonicalEvent>), String> {
        let existing: Option<String> = db
            .query_row(
                "SELECT status_json FROM tuya_cloud_devices WHERE id=?1",
                [native_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        let mut merged: Vec<TuyaCloudStatusItem> = existing
            .as_deref()
            .and_then(|text| serde_json::from_str::<Vec<TuyaCloudStatusItem>>(text).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|item| !is_context_sensitive_cloud_code(&item.code, ir_context))
            .collect();
        for item in &filtered {
            if let Some(existing_item) = merged.iter_mut().find(|entry| entry.code == item.code) {
                existing_item.value = item.value.clone();
            } else {
                merged.push(item.clone());
            }
        }
        let cache_json = serde_json::to_string(&merged).unwrap_or_else(|_| "[]".into());
        db.execute(
            "UPDATE tuya_cloud_devices SET status_json=?2,updated_at=?3 WHERE id=?1",
            params![native_id, cache_json, observed_at],
        )
        .map_err(|error| error.to_string())?;
        let values = mapped_values_from_cloud_status(db, &canonical_id, &filtered)?;
        let outcome = registry::observe_state_with_evidence(
            db,
            core_id,
            &canonical_id,
            &values,
            availability,
            observed_at,
            Some(&evidence),
        )?;
        let events = outcome.events.clone();
        Ok((outcome, events))
    })();
    match result {
        Ok(value) => {
            db.execute_batch("RELEASE tuya_cloud_observe")
                .map_err(|error| error.to_string())?;
            Ok(value)
        }
        Err(error) => {
            let _ = db.execute_batch("ROLLBACK TO tuya_cloud_observe; RELEASE tuya_cloud_observe");
            Err(error)
        }
    }
}

/// Apply the same profile-specific IR filtering to admin/diagnostic row
/// projections so raw 201/202 or Cloud IR status values are never served even
/// from legacy database rows.
pub fn sanitize_admin_row(table: &str, row: &mut Map<String, Value>) {
    match table {
        "tuya_local_devices" => {
            let profile = row
                .get("ir_profile")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            if let Some(Value::String(text)) = row.get("dps_json") {
                if let Ok(mut map) = serde_json::from_str::<Map<String, Value>>(text) {
                    let before = map.len();
                    map.retain(|key, _| !is_sensitive_local_dp(&profile, key));
                    if map.len() != before {
                        row.insert(
                            "dps_json".into(),
                            Value::String(Value::Object(map).to_string()),
                        );
                    }
                }
            }
        }
        "tuya_cloud_devices" => {
            if let Some(Value::String(text)) = row.get("status_json") {
                if let Ok(items) = serde_json::from_str::<Vec<TuyaCloudStatusItem>>(text) {
                    let filtered = filter_cloud_status(&items);
                    row.insert(
                        "status_json".into(),
                        Value::String(
                            serde_json::to_string(&filtered).unwrap_or_else(|_| "[]".into()),
                        ),
                    );
                }
            }
        }
        _ => {}
    }
}

/// Strip legacy raw IR cache values without touching canonical state/history or
/// transactional IR library rows.
pub fn sanitize_sensitive_ir_caches(db: &Connection) -> Result<usize, String> {
    let mut changed = 0usize;
    let local_rows: Vec<(String, String, String)> = {
        let mut stmt = db
            .prepare("SELECT device_id,ir_profile,dps_json FROM tuya_local_devices")
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(|error| error.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?
    };
    for (device_id, profile, dps_json) in local_rows {
        if !is_ir_profile(&profile) {
            continue;
        }
        if let Ok(mut map) = serde_json::from_str::<Map<String, Value>>(&dps_json) {
            let before = map.len();
            map.retain(|key, _| !is_sensitive_local_dp(&profile, key));
            if map.len() != before {
                db.execute(
                    "UPDATE tuya_local_devices SET dps_json=?2 WHERE device_id=?1",
                    params![device_id, Value::Object(map).to_string()],
                )
                .map_err(|error| error.to_string())?;
                changed += 1;
            }
        }
        // Scrub legacy canonical state keys whose explicit capability mappings
        // target sensitive profile DPs, without erasing unrelated state.
        if let Ok(Some(canonical_id)) =
            canonical_for_native(db, registry::ADAPTER_TUYA_LOCAL, &device_id)
        {
            let mut sensitive_keys = Vec::new();
            if let Ok(mappings) = registry::load_device_mappings(db, &canonical_id) {
                for mapping in mappings {
                    if mapping.adapter != registry::ADAPTER_TUYA_LOCAL {
                        continue;
                    }
                    let dp = mapping.mapping.get("dp").and_then(Value::as_u64);
                    if dp.is_some_and(|value| is_sensitive_local_dp(&profile, &value.to_string())) {
                        sensitive_keys.push(state_key(&mapping.endpoint, &mapping.capability_id));
                    }
                }
            }
            if !sensitive_keys.is_empty()
                && scrub_canonical_state_keys(db, &canonical_id, &sensitive_keys)?
            {
                changed += 1;
            }
        }
    }
    let cloud_rows: Vec<(String, String)> = {
        let mut stmt = db
            .prepare("SELECT id,status_json FROM tuya_cloud_devices")
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|error| error.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())?
    };
    for (device_id, status_json) in cloud_rows {
        let canonical = canonical_for_native(db, registry::ADAPTER_TUYA_CLOUD, &device_id)
            .ok()
            .flatten();
        let ir_context = canonical
            .as_deref()
            .is_some_and(|canonical| cloud_ir_context_locked(db, canonical));
        if let Ok(mut items) = serde_json::from_str::<Vec<TuyaCloudStatusItem>>(&status_json) {
            let before = items.len();
            items.retain(|item| !is_context_sensitive_cloud_code(&item.code, ir_context));
            if items.len() != before {
                db.execute(
                    "UPDATE tuya_cloud_devices SET status_json=?2 WHERE id=?1",
                    params![
                        device_id,
                        serde_json::to_string(&items).unwrap_or_else(|_| "[]".into())
                    ],
                )
                .map_err(|error| error.to_string())?;
                changed += 1;
            }
        }
        if let Some(canonical) = canonical {
            let mut sensitive_keys = Vec::new();
            if let Ok(mappings) = registry::load_device_mappings(db, &canonical) {
                for mapping in mappings {
                    if mapping.adapter != registry::ADAPTER_TUYA_CLOUD {
                        continue;
                    }
                    if let Some(code) = mapping.mapping.get("code").and_then(Value::as_str) {
                        if is_context_sensitive_cloud_code(code, ir_context) {
                            sensitive_keys
                                .push(state_key(&mapping.endpoint, &mapping.capability_id));
                        }
                    }
                }
            }
            if !sensitive_keys.is_empty()
                && scrub_canonical_state_keys(db, &canonical, &sensitive_keys)?
            {
                changed += 1;
            }
        }
    }
    Ok(changed)
}

fn scrub_canonical_state_keys(
    db: &Connection,
    canonical_id: &str,
    keys: &[String],
) -> Result<bool, String> {
    let row: Option<(String, i64)> = db
        .query_row(
            "SELECT state_json,revision FROM devices WHERE id=?1",
            [canonical_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    let Some((state_json, revision)) = row else {
        return Ok(false);
    };
    let Ok(mut state) = serde_json::from_str::<Map<String, Value>>(&state_json) else {
        return Ok(false);
    };
    let before = state.len();
    state.retain(|key, _| !keys.iter().any(|sensitive| sensitive == key));
    if state.len() == before {
        return Ok(false);
    }
    db.execute(
        "UPDATE devices SET state_json=?2, revision=?3 WHERE id=?1",
        params![canonical_id, Value::Object(state).to_string(), revision + 1],
    )
    .map_err(|error| error.to_string())?;
    Ok(true)
}

#[cfg(test)]
#[path = "../../test/tuya_observation.rs"]
mod tests;
