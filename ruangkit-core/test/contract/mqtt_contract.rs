use ruangkit_core::domain::{
    Availability, CommandRequest, DeviceStateView, DeviceView, PrincipalScope,
};
use ruangkit_core::home_assistant::{build_entities_for_device, parse_command};
use ruangkit_core::northbound::{
    gateway_base, parse_device_set_topic, parse_ha_set_topic, validate_topic_root,
};
use serde_json::Value;

#[test]
fn json_fixtures_match_domain_contracts_and_asyncapi_documents_channels() {
    let info: DeviceView =
        serde_json::from_str(include_str!("../../contracts/fixtures/device-info.json")).unwrap();
    assert_eq!(info.schema_version, 1);
    assert_eq!(info.adapter, "generic_mqtt");
    assert!(info.id.starts_with("d_"));
    assert!(info.core_id.starts_with("c_"));
    let state: DeviceStateView =
        serde_json::from_str(include_str!("../../contracts/fixtures/device-state.json")).unwrap();
    assert_eq!(state.availability, Availability::Online);
    assert_eq!(state.revision, 42);
    assert!(!state.stale);
    let command: CommandRequest =
        serde_json::from_str(include_str!("../../contracts/fixtures/command-set.json")).unwrap();
    assert_eq!(command.capability, "brightness");
    assert_eq!(command.value, serde_json::json!(80));
    let ack: Value =
        serde_json::from_str(include_str!("../../contracts/fixtures/command-ack.json")).unwrap();
    assert_eq!(ack["status"], "accepted");
    assert!(ack.get("token").is_none());
    assert!(ack.get("password").is_none());
    let action: Value =
        serde_json::from_str(include_str!("../../contracts/fixtures/action-event.json")).unwrap();
    assert_eq!(action["eventType"], "action");
    let ha_config: Value = serde_json::from_str(include_str!(
        "../../contracts/fixtures/ha-switch-config.json"
    ))
    .unwrap();
    assert_eq!(ha_config["optimistic"], false);
    assert_eq!(ha_config["retain"], false);
    assert_eq!(ha_config["availability_mode"], "all");
    let asyncapi = include_str!("../../contracts/asyncapi.yaml");
    for required in [
        "{topicRoot}/{coreId}/availability",
        "{topicRoot}/{coreId}/devices/{deviceId}/info",
        "{topicRoot}/{coreId}/devices/{deviceId}/state",
        "{topicRoot}/{coreId}/devices/{deviceId}/set",
        "{topicRoot}/{coreId}/devices/{deviceId}/ack",
        "{topicRoot}/{coreId}/devices/{deviceId}/event",
        "{topicRoot}/{coreId}/devices/{deviceId}/removed",
        "asyncapi: 3.0.0",
        "retain: true",
        "retain: false",
    ] {
        assert!(asyncapi.contains(required), "AsyncAPI missing {required}");
    }
    assert!(validate_topic_root("ruangkit/v1/gateways").is_ok());
    let base = gateway_base("ruangkit/v1/gateways", "c_0123456789abcdef01234567");
    assert_eq!(
        parse_device_set_topic(
            &base,
            "ruangkit/v1/gateways/c_0123456789abcdef01234567/devices/d_0123456789abcdef01234567/set"
        )
        .as_deref(),
        Some("d_0123456789abcdef01234567")
    );
    assert_eq!(
        parse_ha_set_topic(
            &base,
            "ruangkit/v1/gateways/c_0123456789abcdef01234567/ha/d_0123456789abcdef01234567/light/set"
        ),
        Some((
            "d_0123456789abcdef01234567".to_owned(),
            "light".to_owned()
        ))
    );
    assert!(parse_device_set_topic(
        &base,
        "ruangkit/v1/gateways/c_ffffffffffffffffffffffff/devices/d_0123456789abcdef01234567/set"
    )
    .is_none());
}

#[test]
fn home_assistant_fixture_and_command_round_trip_stay_in_sync() {
    let mut device = serde_json::from_str::<DeviceView>(include_str!(
        "../../contracts/fixtures/device-info.json"
    ))
    .unwrap();
    let capabilities: Vec<(String, _)> = device
        .capabilities
        .clone()
        .into_iter()
        .map(|capability| (String::new(), capability))
        .collect();
    let gateway_base = gateway_base("ruangkit/v1/gateways", &device.core_id);
    let entities = build_entities_for_device(
        &gateway_base,
        &device.core_id,
        "homeassistant",
        &device,
        None,
        false,
        &capabilities,
    );
    assert_eq!(entities.len(), 1);
    let light = &entities[0];
    assert_eq!(light.component, "light");
    assert_eq!(light.config["optimistic"], false);
    let commands = parse_command(light, br#"{"state":"ON","brightness":255}"#).unwrap();
    assert_eq!(commands.len(), 2);
    assert!(commands
        .iter()
        .any(|command| command.capability_id == "power" && command.value == Value::Bool(true)));
    assert!(commands
        .iter()
        .any(|command| command.capability_id == "brightness" && command.value == 100));
    // Renaming does not change topic/unique identity used by Home Assistant.
    let before = light.config_topic.clone();
    device.name = "Renamed Lamp".into();
    let renamed = build_entities_for_device(
        &gateway_base,
        &device.core_id,
        "homeassistant",
        &device,
        None,
        false,
        &capabilities,
    );
    assert_eq!(renamed[0].config_topic, before);
    assert_eq!(renamed[0].unique_id, light.unique_id);
    assert_ne!(
        PrincipalScope::Read.as_str(),
        PrincipalScope::Admin.as_str()
    );
}
