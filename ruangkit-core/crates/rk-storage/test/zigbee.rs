use super::*;
use crate::secret_store::SecretStore;
use std::path::Path;

fn memory_db() -> Connection {
    let store = SecretStore::from_environment(true).unwrap();
    crate::persistence::open_with_secrets(Path::new(":memory:"), &store).unwrap()
}

#[test]
fn zigbee_mqtt_ingress_observes_values_events_freshness_and_command_confirmation() {
    let db = memory_db();
    let core_id = ensure_core_id(&db).unwrap();
    let exposes = json!([
        {"type": "light", "features": [
            {"type": "binary", "name": "state", "property": "state", "access": 7, "value_on": "ON", "value_off": "OFF"},
            {"type": "numeric", "name": "brightness", "property": "brightness", "access": 7, "value_min": 0, "value_max": 254}
        ]},
        {"type": "enum", "name": "action", "property": "action", "access": 1, "values": ["single", "double"]}
    ]);
    let bridge = json!([{"ieee_address": "0x00124b0000000001", "friendly_name": "Lamp", "definition": {"model": "ZT", "exposes": exposes}}]);
    update_zigbee_metrics(
        &db,
        &core_id,
        "zigbee2mqtt",
        "zigbee2mqtt/bridge/devices",
        &bridge.to_string(),
    )
    .unwrap();
    let events = update_zigbee_metrics(
        &db,
        &core_id,
        "zigbee2mqtt",
        "zigbee2mqtt/Lamp",
        r#"{"state":"ON","brightness":128,"action":"single"}"#,
    )
    .unwrap();
    let device_id = device_id_for_binding(&db, ADAPTER_ZIGBEE, "0x00124b0000000001", "")
        .unwrap()
        .unwrap();
    let caps = load_capabilities(&db, &device_id).unwrap();
    let state_cap = caps
        .iter()
        .find(|(_, cap)| cap.id == "power")
        .unwrap()
        .clone();
    let state_key_name = state_key(&state_cap.0, &state_cap.1.id);
    let view = device_view(&db, &core_id, &device_id).unwrap().unwrap();
    assert_eq!(view.availability, Availability::Online);
    assert_eq!(view.state.get(&state_key_name), Some(&json!(true)));
    assert!(events
        .iter()
        .any(|event| event.event_type == "state_changed"));
    assert!(events.iter().any(
        |event| event.event_type == "action" && event.payload["capability"].as_str().is_some()
    ));
    let first_observed = view.observed_at.clone().unwrap();
    let command = insert_command(
        &db,
        &device_id,
        "tester",
        "zigbee-req",
        &state_cap.1.id,
        &state_cap.0,
        &json!(true),
        3600,
        None,
    )
    .unwrap();
    update_command_status(&db, &command.id, CommandStatus::Dispatched, None).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(3));
    let repeated = update_zigbee_metrics(
        &db,
        &core_id,
        "zigbee2mqtt",
        "zigbee2mqtt/Lamp",
        r#"{"state":"ON"}"#,
    )
    .unwrap();
    assert!(
        !repeated
            .iter()
            .any(|event| event.event_type == "state_changed"),
        "repeated events: {}",
        serde_json::to_string(&repeated).unwrap()
    );
    let view_after = device_view(&db, &core_id, &device_id).unwrap().unwrap();
    assert_ne!(
        view_after.observed_at.as_deref(),
        Some(first_observed.as_str())
    );
    let confirmed = get_command(&db, &command.id).unwrap().unwrap();
    assert_eq!(confirmed.status, CommandStatus::Confirmed);
}
