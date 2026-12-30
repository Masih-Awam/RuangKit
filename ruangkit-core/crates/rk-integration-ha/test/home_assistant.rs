use super::*;
use crate::domain::{DeviceView, CONTRACT_SCHEMA_VERSION};

fn capability(
    id: &str,
    kind: CapabilityKind,
    access: CapabilityAccess,
    value_type: ValueType,
) -> Capability {
    Capability {
        id: id.into(),
        kind,
        access,
        value_type,
        unit: None,
        min: None,
        max: None,
        step: None,
        enum_values: None,
        device_class: None,
        display_name: None,
        fields: None,
    }
}

fn device(adapter: &str) -> DeviceView {
    DeviceView {
        schema_version: CONTRACT_SCHEMA_VERSION,
        core_id: "c_0123456789abcdef01234567".into(),
        id: "d_0123456789abcdef01234567".into(),
        name: "Living Room Lamp".into(),
        adapter: adapter.into(),
        device_type: "light".into(),
        manufacturer: Some("Acme".into()),
        model: Some("L1".into()),
        capabilities: Vec::new(),
        availability: Availability::Online,
        revision: 1,
        state: Map::new(),
        observed_at: Some("2026-12-29T12:00:00.000Z".into()),
    }
}

fn light_caps() -> Vec<(String, Capability)> {
    vec![
        (
            String::new(),
            Capability {
                min: None,
                max: None,
                ..capability(
                    "power",
                    CapabilityKind::Property,
                    CapabilityAccess::ReadWrite,
                    ValueType::Boolean,
                )
            },
        ),
        (
            String::new(),
            Capability {
                unit: Some("%".into()),
                min: Some(0.0),
                max: Some(100.0),
                step: Some(1.0),
                ..capability(
                    "brightness",
                    CapabilityKind::Property,
                    CapabilityAccess::ReadWrite,
                    ValueType::Number,
                )
            },
        ),
    ]
}

#[test]
fn switch_and_light_discovery_contracts_are_valid_and_stable() {
    let device = device("tuya_local");
    let caps = vec![(
        String::new(),
        capability(
            "power",
            CapabilityKind::Property,
            CapabilityAccess::ReadWrite,
            ValueType::Boolean,
        ),
    )];
    let entities = build_entities_for_device(
        "ruangkit/v1/gateways/c_0123456789abcdef01234567",
        "c_0123456789abcdef01234567",
        "homeassistant",
        &device,
        None,
        false,
        &caps,
    );
    assert_eq!(entities.len(), 1);
    let switch = &entities[0];
    assert_eq!(switch.component, "switch");
    assert_eq!(
        switch.config_topic,
        "homeassistant/switch/c_0123456789abcdef01234567/d_0123456789abcdef01234567_power/config"
    );
    assert_eq!(
            switch.command_topic.as_deref(),
            Some("ruangkit/v1/gateways/c_0123456789abcdef01234567/ha/d_0123456789abcdef01234567/power/set")
        );
    assert_eq!(switch.config["optimistic"], false);
    assert_eq!(switch.config["retain"], false);
    assert_eq!(switch.config["qos"], 1);
    assert_eq!(switch.config["availability_mode"], "all");
    assert_eq!(switch.config["availability"].as_array().unwrap().len(), 2);
    assert_eq!(switch.config["payload_on"], "ON");
    assert_eq!(switch.config["payload_off"], "OFF");
    assert!(entities_are_topic_safe(&entities));

    let light_entities = build_entities_for_device(
        "ruangkit/v1/gateways/c_0123456789abcdef01234567",
        "c_0123456789abcdef01234567",
        "homeassistant",
        &device,
        None,
        false,
        &light_caps(),
    );
    assert_eq!(light_entities.len(), 1);
    let light = &light_entities[0];
    assert_eq!(light.component, "light");
    assert_eq!(light.config["schema"], "json");
    assert_eq!(light.config["brightness"], true);
    assert_eq!(light.config["optimistic"], false);
    assert_eq!(
        light.state_topic,
        "ruangkit/v1/gateways/c_0123456789abcdef01234567/ha/d_0123456789abcdef01234567/light/state"
    );
}

#[test]
fn brightness_round_trip_uses_documented_rounding_and_limits() {
    assert_eq!(ha_to_canonical_brightness(0.0), 0);
    assert_eq!(ha_to_canonical_brightness(127.5), 50);
    assert_eq!(ha_to_canonical_brightness(255.0), 100);
    assert_eq!(ha_to_canonical_brightness(999.0), 100);
    assert_eq!(canonical_to_ha_brightness(50.0), 128);
    assert_eq!(canonical_to_ha_brightness(100.0), 255);
    assert_eq!(canonical_to_ha_brightness(-5.0), 0);

    let device = device("tuya_local");
    let entities = build_entities_for_device(
        "ruangkit/v1/gateways/c_0123456789abcdef01234567",
        "c_0123456789abcdef01234567",
        "homeassistant",
        &device,
        None,
        false,
        &light_caps(),
    );
    let light = &entities[0];
    let parsed = parse_command(light, br#"{"state":"ON","brightness":255}"#).unwrap();
    assert_eq!(parsed.len(), 2);
    assert!(parsed
        .iter()
        .any(|command| command.capability_id == "power" && command.value == Value::Bool(true)));
    assert!(parsed
        .iter()
        .any(|command| command.capability_id == "brightness" && command.value == json!(100)));
    assert!(parse_command(light, br#"{"brightness":256}"#).is_err());
    assert!(parse_command(light, br#"{"unknown":1}"#).is_err());
    assert!(parse_command(light, b"ON").is_err());
}

#[test]
fn state_publishing_never_fabricates_unknown_values_and_handles_contact_semantics() {
    let device = device("tuya_local");
    let caps = vec![(
        String::new(),
        capability(
            "power",
            CapabilityKind::Property,
            CapabilityAccess::ReadWrite,
            ValueType::Boolean,
        ),
    )];
    let entities = build_entities_for_device(
        "ruangkit/v1/gateways/c_0123456789abcdef01234567",
        "c_0123456789abcdef01234567",
        "homeassistant",
        &device,
        None,
        false,
        &caps,
    );
    let switch = &entities[0];
    assert!(state_payload(switch, &Map::new()).is_none());
    let mut state = Map::new();
    state.insert("power".into(), json!(true));
    assert_eq!(state_payload(switch, &state).unwrap(), b"ON");

    let mut contact_caps = vec![(
        String::new(),
        capability(
            "contact",
            CapabilityKind::Property,
            CapabilityAccess::ReadOnly,
            ValueType::Boolean,
        ),
    )];
    contact_caps[0].1.device_class = Some("binary_sensor".into());
    let contact_entities = build_entities_for_device(
        "ruangkit/v1/gateways/c_0123456789abcdef01234567",
        "c_0123456789abcdef01234567",
        "homeassistant",
        &device,
        None,
        false,
        &contact_caps,
    );
    let contact = &contact_entities[0];
    assert_eq!(contact.component, "binary_sensor");
    let mut closed = Map::new();
    closed.insert("contact".into(), json!(true));
    assert_eq!(state_payload(contact, &closed).unwrap(), b"OFF");
    let mut open = Map::new();
    open.insert("contact".into(), json!(false));
    assert_eq!(state_payload(contact, &open).unwrap(), b"ON");
}

#[test]
fn zigbee_defaults_to_no_duplicate_discovery_but_supports_explicit_opt_in() {
    let device = device("zigbee");
    let caps = vec![(
        String::new(),
        capability(
            "occupancy",
            CapabilityKind::Property,
            CapabilityAccess::ReadOnly,
            ValueType::Boolean,
        ),
    )];
    let skipped = build_entities_for_device(
        "ruangkit/v1/gateways/c_0123456789abcdef01234567",
        "c_0123456789abcdef01234567",
        "homeassistant",
        &device,
        None,
        false,
        &caps,
    );
    assert!(skipped.is_empty());
    let opted_in = build_entities_for_device(
        "ruangkit/v1/gateways/c_0123456789abcdef01234567",
        "c_0123456789abcdef01234567",
        "homeassistant",
        &device,
        Some(true),
        false,
        &caps,
    );
    assert_eq!(opted_in.len(), 1);
    let global_opt_in = build_entities_for_device(
        "ruangkit/v1/gateways/c_0123456789abcdef01234567",
        "c_0123456789abcdef01234567",
        "homeassistant",
        &device,
        None,
        true,
        &caps,
    );
    assert_eq!(global_opt_in.len(), 1);
}

#[test]
fn event_entities_publish_transient_event_type_and_validate_values() {
    let device = device("zigbee");
    let mut action = capability(
        "action",
        CapabilityKind::Event,
        CapabilityAccess::ReadOnly,
        ValueType::String,
    );
    action.enum_values = Some(vec![json!("single"), json!("double")]);
    let caps = vec![(String::new(), action.clone())];
    let entities = build_entities_for_device(
        "ruangkit/v1/gateways/c_0123456789abcdef01234567",
        "c_0123456789abcdef01234567",
        "homeassistant",
        &device,
        Some(true),
        false,
        &caps,
    );
    assert_eq!(entities.len(), 1);
    let event = &entities[0];
    assert_eq!(event.component, "event");
    assert_eq!(event.config["event_types"], json!(["single", "double"]));
    assert!(event.command_topic.is_none());
    assert_eq!(
        event_payload(&action, &json!("double")).unwrap(),
        br#"{"event_type":"double"}"#
    );
    assert!(event_payload(&action, &json!("triple")).is_none());
}

#[test]
fn two_cores_and_renamed_devices_produce_distinct_stable_entity_ids() {
    let mut device = device("tuya_local");
    let caps = vec![(
        String::new(),
        capability(
            "power",
            CapabilityKind::Property,
            CapabilityAccess::ReadWrite,
            ValueType::Boolean,
        ),
    )];
    let first = build_entities_for_device(
        "ruangkit/v1/gateways/c_0123456789abcdef01234567",
        "c_0123456789abcdef01234567",
        "homeassistant",
        &device,
        None,
        false,
        &caps,
    );
    device.name = "Renamed Lamp".into();
    let renamed = build_entities_for_device(
        "ruangkit/v1/gateways/c_0123456789abcdef01234567",
        "c_0123456789abcdef01234567",
        "homeassistant",
        &device,
        None,
        false,
        &caps,
    );
    assert_eq!(first[0].config_topic, renamed[0].config_topic);
    assert_eq!(first[0].unique_id, renamed[0].unique_id);
    let other_core = build_entities_for_device(
        "ruangkit/v1/gateways/c_ffffffffffffffffffffffff",
        "c_ffffffffffffffffffffffff",
        "homeassistant",
        &device,
        None,
        false,
        &caps,
    );
    assert_ne!(first[0].unique_id, other_core[0].unique_id);
    assert_ne!(first[0].config_topic, other_core[0].config_topic);
}

#[test]
fn stateless_action_capabilities_publish_button_and_parse_press_only() {
    let mut device = device("tuya_local");
    device.adapter = "tuya_local".into();
    device.capabilities.push(Capability {
        id: "ir_irc_0123456789abcdef0123456789abcdef".into(),
        kind: crate::domain::CapabilityKind::Action,
        access: crate::domain::CapabilityAccess::WriteOnly,
        value_type: crate::domain::ValueType::String,
        unit: None,
        min: None,
        max: None,
        step: None,
        enum_values: None,
        device_class: Some("Power".into()),
        display_name: None,
        fields: None,
    });
    let capabilities: Vec<(String, Capability)> = device
        .capabilities
        .iter()
        .cloned()
        .map(|capability| (String::new(), capability))
        .collect();
    let entities = build_entities_for_device(
        "ruangkit/v1/gateways/c_core",
        "c_core",
        "homeassistant",
        &device,
        Some(true),
        false,
        &capabilities,
    );
    let button = entities
        .iter()
        .find(|entity| entity.component == "button")
        .expect("button entity for action");
    assert!(button.unique_id.contains(&device.id));
    assert!(button.unique_id.contains("ir_"));
    assert_eq!(button.config["payload_press"], "PRESS");
    assert_eq!(button.config["retain"], false);
    assert_eq!(button.config["name"], format!("{} Power", device.name));
    assert!(button
        .config_topic
        .starts_with("homeassistant/button/c_core/"));
    let command = parse_command(button, b"PRESS").unwrap();
    assert_eq!(command.len(), 1);
    assert_eq!(
        command[0].capability_id,
        "ir_irc_0123456789abcdef0123456789abcdef"
    );
    assert_eq!(command[0].value, serde_json::json!("press"));
    assert!(parse_command(button, b"ON").is_err());
    // Renaming updates display name while stable unique_id/config topic stay.
    let mut renamed = device.clone();
    renamed.capabilities.last_mut().unwrap().device_class = Some("Main Power".into());
    let caps2: Vec<(String, Capability)> = renamed
        .capabilities
        .iter()
        .cloned()
        .map(|capability| (String::new(), capability))
        .collect();
    let entities2 = build_entities_for_device(
        "ruangkit/v1/gateways/c_core",
        "c_core",
        "homeassistant",
        &renamed,
        Some(true),
        false,
        &caps2,
    );
    let button2 = entities2
        .iter()
        .find(|entity| entity.component == "button")
        .unwrap();
    assert_eq!(button2.unique_id, button.unique_id);
    assert_eq!(button2.config_topic, button.config_topic);
    assert_eq!(
        button2.config["name"],
        format!("{} Main Power", renamed.name)
    );
}
