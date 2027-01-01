//! Adapter isolation rules for Tuya Local and Tuya Cloud.
//!
//! Local and Cloud are independent optional features. A canonical device may
//! only carry bindings/mappings for one Tuya adapter and never mixes a Tuya
//! binding with another adapter. Existing ambiguous rows are preserved and
//! operations touching them fail closed with an actionable diagnostic.

use super::*;

pub fn binding_conflict(db: &Connection, device_id: &str) -> Result<Option<String>, String> {
    let bindings = load_device_bindings(db, device_id)?;
    if bindings.len() <= 1 {
        return Ok(None);
    }
    let adapters: BTreeSet<&str> = bindings.iter().map(|row| row.0.as_str()).collect();
    let has_tuya = adapters
        .iter()
        .any(|adapter| matches!(*adapter, ADAPTER_TUYA_LOCAL | ADAPTER_TUYA_CLOUD));
    if !has_tuya {
        return Ok(None);
    }
    let names = adapters.into_iter().collect::<Vec<_>>().join(", ");
    Ok(Some(format!(
        "TUYA_BINDING_CONFLICT: device {device_id} has mixed adapter bindings ({names}); Tuya Local and Cloud must remain separate canonical devices. Preserve data and reconcile/remove the unwanted binding explicitly before operating this device."
    )))
}

pub fn ensure_device_isolation(db: &Connection, device_id: &str) -> Result<(), String> {
    if let Some(message) = binding_conflict(db, device_id)? {
        return Err(message);
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn ensure_binding_allowed(
    db: &Connection,
    device_id: &str,
    adapter: &str,
    native_id: &str,
    endpoint: &str,
) -> Result<(), String> {
    if let Some(message) = binding_conflict(db, device_id)? {
        return Err(message);
    }
    let bindings = load_device_bindings(db, device_id)?;
    let new_is_tuya = matches!(adapter, ADAPTER_TUYA_LOCAL | ADAPTER_TUYA_CLOUD);
    let has_tuya = bindings
        .iter()
        .any(|row| matches!(row.0.as_str(), ADAPTER_TUYA_LOCAL | ADAPTER_TUYA_CLOUD));
    if new_is_tuya || has_tuya {
        for (existing_adapter, _, _, _) in &bindings {
            if existing_adapter != adapter {
                return Err(format!(
                    "TUYA_BINDING_CONFLICT: cannot mix {adapter} with {existing_adapter} on device {device_id}"
                ));
            }
        }
    }
    let owner: Option<String> = db
        .query_row(
            "SELECT device_id FROM device_bindings WHERE adapter=?1 AND native_id=?2 AND endpoint=?3",
            params![adapter, native_id, endpoint],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    if let Some(owner) = owner {
        if owner != device_id {
            return Err(format!(
                "TUYA_BINDING_CONFLICT: binding {adapter}/{native_id} already belongs to device {owner}"
            ));
        }
    }
    Ok(())
}

pub fn validate_profile_adapters(
    db: &Connection,
    device_id: &str,
    adapters: &BTreeSet<String>,
) -> Result<(), String> {
    ensure_device_isolation(db, device_id)?;
    let bindings = load_device_bindings(db, device_id)?;
    let bound: BTreeSet<&str> = bindings.iter().map(|row| row.0.as_str()).collect();
    if bound.is_empty() {
        return Err("Device has no adapter binding".into());
    }
    for adapter in adapters {
        if adapter == "__direct__" {
            continue;
        }
        if !bound.contains(adapter.as_str()) {
            return Err(format!(
                "Profile mapping adapter {adapter} is not bound to this device"
            ));
        }
    }
    let has_local = bound.contains(ADAPTER_TUYA_LOCAL);
    let has_cloud = bound.contains(ADAPTER_TUYA_CLOUD);
    if has_local || has_cloud {
        if bound.len() != 1
            || adapters.iter().any(|adapter| {
                adapter != "__direct__"
                    && adapter != ADAPTER_TUYA_LOCAL
                    && adapter != ADAPTER_TUYA_CLOUD
            })
        {
            return Err("Tuya device profile may only map its single bound Tuya adapter".into());
        }
        if adapters.contains(ADAPTER_TUYA_LOCAL) && adapters.contains(ADAPTER_TUYA_CLOUD) {
            return Err("Profile may not contain both Tuya Local and Tuya Cloud mappings".into());
        }
    }
    Ok(())
}

pub fn list_binding_conflicts(db: &Connection) -> Result<Vec<(String, String)>, String> {
    let mut statement = db
        .prepare("SELECT id FROM devices ORDER BY id LIMIT 5000")
        .map_err(|error| error.to_string())?;
    let ids = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    let mut conflicts = Vec::new();
    for id in ids {
        if let Some(message) = binding_conflict(db, &id)? {
            conflicts.push((id, message));
        }
    }
    Ok(conflicts)
}

#[cfg(test)]
#[path = "../../test/isolation.rs"]
mod tests;
