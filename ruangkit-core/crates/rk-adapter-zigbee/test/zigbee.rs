use super::*;

#[test]
fn exposes_derive_bounded_canonical_capabilities() {
    let exposes = json!([
        {
            "type": "light",
            "features": [
                { "type": "binary", "name": "state", "property": "state", "access": 3 },
                { "type": "numeric", "name": "brightness", "property": "brightness", "access": 3, "value_min": 0, "value_max": 254 },
                { "type": "numeric", "name": "color_temp", "property": "color_temp", "access": 3, "value_min": 250, "value_max": 500 }
            ]
        },
        { "type": "enum", "name": "action", "property": "action", "values": ["on", "off", "toggle"] },
        { "type": "binary", "name": "contact", "property": "contact", "access": 1 },
        { "type": "numeric", "name": "unknown", "property": "not_supported", "access": 1 }
    ]);
    let caps = derive_zigbee_capabilities(&exposes);
    assert_eq!(caps.len(), 5);
    let power = caps.iter().find(|(_, cap, _)| cap.id == "power").unwrap();
    assert_eq!(power.1.value_type, ValueType::Boolean);
    assert_eq!(power.1.access, CapabilityAccess::ReadWrite);
    let brightness = caps
        .iter()
        .find(|(_, cap, _)| cap.id == "brightness")
        .unwrap();
    assert_eq!(brightness.2["conversion"], "percent");
    assert_eq!(brightness.1.max, Some(100.0));
    let temp = caps
        .iter()
        .find(|(_, cap, _)| cap.id == "color_temperature")
        .unwrap();
    assert_eq!(temp.2["conversion"], "mired_to_kelvin");
    assert_eq!(temp.1.min, Some(2000.0));
    assert_eq!(temp.1.max, Some(4000.0));
    let action = caps.iter().find(|(_, cap, _)| cap.id == "action").unwrap();
    assert_eq!(action.1.kind, CapabilityKind::Event);
    assert_eq!(action.1.enum_values.as_ref().unwrap().len(), 3);
    let contact = caps.iter().find(|(_, cap, _)| cap.id == "contact").unwrap();
    assert_eq!(contact.1.device_class.as_deref(), Some("binary_sensor"));
    assert!(caps.iter().all(|(_, cap, _)| cap.id != "not_supported"));
}

#[test]
fn exposes_are_deduplicated_by_endpoint_and_capped_at_sixty_four() {
    let mut exposes =
        vec![json!({ "name": "state", "property": "state", "type": "binary", "access": 1 })];
    exposes.push(json!({ "name": "state", "property": "state", "type": "binary", "access": 1 }));
    for index in 0..80 {
        exposes.push(json!({
            "endpoint": format!("ep{index}"),
            "name": "temperature",
            "property": "temperature",
            "type": "numeric",
            "access": 1
        }));
    }
    let caps = derive_zigbee_capabilities(&json!(exposes));
    assert_eq!(caps.len(), 64);
    assert_eq!(
        caps.iter()
            .filter(|(endpoint, cap, _)| endpoint.is_empty() && cap.id == "power")
            .count(),
        1
    );
    assert!(crates_types_are_stable(&caps));
}

fn crates_types_are_stable(caps: &[(String, Capability, Value)]) -> bool {
    caps.iter().all(|(_, cap, _)| !cap.id.is_empty())
}
