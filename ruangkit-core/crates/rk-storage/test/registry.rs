use super::*;
use crate::secret_store::SecretStore;
use std::path::Path;

fn memory_db() -> (SecretStore, Connection) {
    let store = SecretStore::from_environment(true).unwrap();
    let db = crate::persistence::open_with_secrets(Path::new(":memory:"), &store).unwrap();
    (store, db)
}

#[test]
fn core_id_and_device_identity_survive_reopen_and_backfill() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("core.db");
    let store = SecretStore::from_environment(true).unwrap();
    let core_id;
    let device_id;
    {
        let db = crate::persistence::open_with_secrets(&path, &store).unwrap();
        core_id = ensure_core_id(&db).unwrap();
        assert!(crate::domain::valid_core_id(&core_id));
        db.execute(
            "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,dp_index,dp_code,dps_json,online,updated_at) VALUES('tuya-device-1','key','192.168.1.20','3.3','Lamp',1,'switch_1','{\"1\":true,\"9\":\"unmapped\"}',1,'2026-12-29T12:00:00.000Z')",
            [],
        )
        .unwrap();
        sync_legacy_devices(&db, &core_id).unwrap();
        let ids = active_device_ids(&db).unwrap();
        assert_eq!(ids.len(), 1);
        device_id = ids[0].clone();
        assert!(crate::domain::valid_device_id(&device_id));
        // Unknown DPS are not exposed without an explicit profile.
        let view = device_view(&db, &core_id, &device_id).unwrap().unwrap();
        assert!(view.capabilities.is_empty());
        assert!(view.state.is_empty());
        assert_eq!(view.adapter, "tuya_local");
        let profile = serde_json::json!({
            "type": "light",
            "capabilities": [{
                "id": "power",
                "kind": "property",
                "access": "read_write",
                "valueType": "boolean",
                "mapping": { "tuya_local": { "dp": 1 } }
            }]
        });
        let view = set_device_profile(&db, &core_id, &device_id, &profile).unwrap();
        assert_eq!(view.state.get("power"), Some(&serde_json::json!(true)));
        assert_eq!(view.adapter, "tuya_local");
        assert!(!view.state.contains_key("9"));
        assert!(capability_for(&db, &device_id, "", "dp9")
            .unwrap()
            .is_none());
    }
    // Reopening preserves Core ID, device identity, profile mapping and state.
    {
        let db = crate::persistence::open_with_secrets(&path, &store).unwrap();
        assert_eq!(ensure_core_id(&db).unwrap(), core_id);
        let before = device_view(&db, &core_id, &device_id).unwrap().unwrap();
        let revision = before.revision;
        sync_legacy_devices(&db, &core_id).unwrap();
        let after = device_view(&db, &core_id, &device_id).unwrap().unwrap();
        assert_eq!(after.id, device_id);
        assert_eq!(after.revision, revision);
        assert_eq!(after.state.get("power"), Some(&serde_json::json!(true)));
        let binding = device_id_for_binding(&db, ADAPTER_TUYA_LOCAL, "tuya-device-1", "")
            .unwrap()
            .unwrap();
        assert_eq!(binding, device_id);
        // A different Core ID can be generated deliberately without resetting devices.
        let regenerated = regenerate_core_id(&db).unwrap();
        assert_ne!(regenerated, core_id);
        assert!(device_view(&db, &regenerated, &device_id)
            .unwrap()
            .is_some());
    }
}

#[test]
fn observations_track_unknown_revision_staleness_actions_and_tombstones() {
    let (_store, db) = memory_db();
    let core_id = ensure_core_id(&db).unwrap();
    let body = serde_json::json!({
        "nativeId": "sensor-native-1",
        "name": "Generic Sensor",
        "type": "sensor",
        "capabilities": [
            {
                "id": "temperature",
                "kind": "property",
                "access": "read_only",
                "valueType": "number",
                "unit": "°C",
                "mapping": { "stateTopic": "home/sensor/state", "valuePath": "temperature" }
            },
            {
                "id": "power",
                "kind": "property",
                "access": "read_write",
                "valueType": "boolean",
                "mapping": { "stateTopic": "home/sensor/state", "commandTopic": "home/sensor/set" }
            },
            {
                "id": "action",
                "kind": "event",
                "access": "read_only",
                "valueType": "string",
                "enum": ["press", "hold"]
            }
        ]
    });
    let view = register_generic_mqtt_device(&db, &core_id, &body).unwrap();
    let device_id = view.id.clone();
    let mut values = Map::new();
    values.insert("temperature".into(), serde_json::json!(21.5));
    values.insert("unknown".into(), serde_json::json!(1));
    values.insert("action".into(), serde_json::json!("press"));
    let outcome = observe_state(
        &db,
        &core_id,
        &device_id,
        &values,
        Some(Availability::Online),
        "2026-12-29T12:00:00.000Z",
    )
    .unwrap();
    assert!(outcome.changed);
    let initial_revision = outcome.revision;
    assert!(initial_revision >= 1);
    assert!(outcome
        .events
        .iter()
        .any(|event| event.event_type == "action"
            && event.payload["capability"] == "action"
            && event.payload["value"] == "press"));
    let state = device_state_view(&db, &core_id, &device_id)
        .unwrap()
        .unwrap();
    assert_eq!(
        state.state.get("temperature"),
        Some(&serde_json::json!(21.5))
    );
    assert!(!state.state.contains_key("unknown"));
    assert!(!state.state.contains_key("action"));
    assert_eq!(state.revision, initial_revision);
    assert_eq!(state.availability, Availability::Stale);
    assert!(state.stale);
    // Repeating the same observation does not increment revision.
    let mut same = Map::new();
    same.insert("temperature".into(), serde_json::json!(21.5));
    let outcome = observe_state(
        &db,
        &core_id,
        &device_id,
        &same,
        Some(Availability::Online),
        now_iso().as_str(),
    )
    .unwrap();
    assert!(!outcome.changed);
    assert_eq!(outcome.revision, initial_revision);
    let state = device_state_view(&db, &core_id, &device_id)
        .unwrap()
        .unwrap();
    assert!(!state.stale);
    // Tombstone hides the device and discovery sync must not recreate it.
    assert!(remove_device(&db, &device_id).unwrap());
    assert!(device_view(&db, &core_id, &device_id).unwrap().is_none());
    sync_legacy_devices(&db, &core_id).unwrap();
    assert!(!device_exists(&db, &device_id).unwrap());
    assert!(restore_device(&db, &device_id).unwrap());
    assert!(device_view(&db, &core_id, &device_id).unwrap().is_some());
}

#[test]
fn scoped_tokens_store_hashes_and_revoke() {
    let (_store, db) = memory_db();
    let issued = issue_token(&db, "dashboard-read", PrincipalScope::Read).unwrap();
    assert!(issued.token.starts_with("rkt_"));
    assert!(issued.token.len() >= 64);
    let stored: String = db
        .query_row(
            "SELECT token_hash FROM api_tokens WHERE id=?1",
            [&issued.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, crate::security::sha256(issued.token.as_bytes()));
    assert_ne!(stored, issued.token);
    let listed = list_tokens(&db).unwrap();
    let text = serde_json::to_string(&listed).unwrap();
    assert!(!text.contains(&issued.token));
    assert!(!text.contains(&stored));
    let (id, scope) = verify_scoped_token(&db, &issued.token).unwrap();
    assert_eq!(id, issued.id);
    assert_eq!(scope, PrincipalScope::Read);
    assert!(verify_scoped_token(&db, "wrong-token-value-1234567890").is_none());
    assert!(revoke_token(&db, &issued.id).unwrap());
    assert!(verify_scoped_token(&db, &issued.token).is_none());
    assert!(!revoke_token(&db, &issued.id).unwrap());
}

#[test]
fn profile_validation_zigbee_exposes_and_generic_mqtt_state_mapping() {
    let (_store, db) = memory_db();
    let core_id = ensure_core_id(&db).unwrap();
    let exposes = serde_json::json!([
        {
            "type": "light",
            "features": [
                { "type": "binary", "name": "state", "property": "state", "access": 3, "value_on": "ON", "value_off": "OFF" },
                { "type": "numeric", "name": "brightness", "property": "brightness", "access": 3, "value_min": 0, "value_max": 254, "unit": "%" },
                { "type": "numeric", "name": "color_temp", "property": "color_temp", "access": 3, "value_min": 153, "value_max": 500 },
                { "type": "enum", "name": "action", "property": "action", "access": 0, "values": ["single", "double"] }
            ]
        }
    ]);
    let caps = derive_zigbee_capabilities(&exposes);
    let brightness = caps
        .iter()
        .find(|(_, cap, _)| cap.id == "brightness")
        .unwrap();
    assert_eq!(brightness.1.unit.as_deref(), Some("%"));
    assert_eq!(brightness.1.min, Some(0.0));
    assert_eq!(brightness.1.max, Some(100.0));
    let color = caps
        .iter()
        .find(|(_, cap, _)| cap.id == "color_temperature")
        .unwrap();
    assert_eq!(color.1.unit.as_deref(), Some("K"));
    assert_eq!(color.1.min, Some(2000.0));
    assert_eq!(color.1.max, Some(6536.0));
    let action = caps.iter().find(|(_, cap, _)| cap.id == "action").unwrap();
    assert_eq!(action.1.kind, CapabilityKind::Event);
    assert_eq!(
        convert_from_device(&brightness.1, &serde_json::json!(254), &brightness.2),
        Some(serde_json::json!(100.0))
    );
    assert_eq!(
        convert_to_device(&brightness.1, &serde_json::json!(50), &brightness.2).unwrap(),
        serde_json::json!(127)
    );
    assert_eq!(
        convert_from_device(&color.1, &serde_json::json!(250), &color.2),
        Some(serde_json::json!(4000.0))
    );
    assert!(validate_device_topic("home/allowed/topic").is_ok());
    assert!(validate_device_topic("home/+/topic").is_err());
    assert!(validate_device_topic("$SYS/broker").is_err());
    assert!(validate_device_topic("ruangkit/v1/cores/abc/cmd").is_err());

    let body = serde_json::json!({
        "nativeId": "generic-temp-1",
        "name": "Generic Temp",
        "capabilities": [{
            "id": "temperature",
            "kind": "property",
            "access": "read_only",
            "valueType": "number",
            "unit": "°C",
            "mapping": {
                "stateTopic": "home/generic/state",
                "valuePath": "reading.temperature"
            }
        }]
    });
    let view = register_generic_mqtt_device(&db, &core_id, &body).unwrap();
    assert_eq!(view.adapter, ADAPTER_GENERIC_MQTT);
    let events = handle_generic_mqtt_state(
        &db,
        &core_id,
        "home/other/topic",
        br#"{"reading":{"temperature":99}}"#,
    )
    .unwrap();
    assert!(events.is_empty());
    let events = handle_generic_mqtt_state(
        &db,
        &core_id,
        "home/generic/state",
        br#"{"reading":{"temperature":23.25}}"#,
    )
    .unwrap();
    assert!(!events.is_empty());
    let state = device_state_view(&db, &core_id, &view.id).unwrap().unwrap();
    assert_eq!(
        state.state.get("temperature"),
        Some(&serde_json::json!(23.25))
    );
}

#[test]
fn command_journal_idempotency_expiry_and_validation() {
    let (_store, db) = memory_db();
    let core_id = ensure_core_id(&db).unwrap();
    let body = serde_json::json!({
        "nativeId": "journal-device-1",
        "name": "Journal Device",
        "capabilities": [{
            "id": "power",
            "kind": "property",
            "access": "read_write",
            "valueType": "boolean",
            "mapping": { "commandTopic": "home/journal/set" }
        }]
    });
    let view = register_generic_mqtt_device(&db, &core_id, &body).unwrap();
    let command = insert_command(
        &db,
        &view.id,
        "legacy-admin",
        "req-1",
        "power",
        "",
        &serde_json::json!(true),
        3600,
        None,
    )
    .unwrap();
    assert_eq!(command.status, CommandStatus::Accepted);
    let found = find_command_by_request(&db, "legacy-admin", "req-1")
        .unwrap()
        .unwrap();
    assert_eq!(found.id, command.id);
    assert!(find_command_by_request(&db, "other-principal", "req-1")
        .unwrap()
        .is_none());
    db.execute(
        "UPDATE command_journal SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?1",
        [&command.id],
    )
    .unwrap();
    assert_eq!(cleanup_expired_commands(&db).unwrap(), 0);
    assert!(get_command(&db, &command.id).unwrap().is_some());
    update_command_status(&db, &command.id, CommandStatus::Failed, Some("done")).unwrap();
    assert_eq!(cleanup_expired_commands(&db).unwrap(), 1);
    assert!(get_command(&db, &command.id).unwrap().is_none());
    assert!(parse_expiry("2000-01-01T00:00:00Z").is_err());
    assert!(parse_expiry("not-a-date").is_err());
    assert!(validate_command_identity("", "power", "").is_err());
    assert!(validate_command_identity("req", "Bad Capability", "").is_err());
    assert!(validate_command_identity("req", "power", "bad/endpoint").is_err());
    assert!(validate_command_identity("req-123", "power", "").is_ok());
}
