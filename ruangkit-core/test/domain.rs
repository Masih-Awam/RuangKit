use super::*;

#[test]
fn capability_value_validation_enforces_type_access_range_step_and_enum() {
    let mut brightness = Capability::simple(
        "brightness",
        CapabilityKind::Property,
        CapabilityAccess::ReadWrite,
        ValueType::Number,
    );
    brightness.min = Some(0.0);
    brightness.max = Some(100.0);
    brightness.step = Some(1.0);
    assert!(validate_capability_value(&brightness, &serde_json::json!(42)).is_ok());
    assert!(validate_capability_value(&brightness, &serde_json::json!(101)).is_err());
    assert!(validate_capability_value(&brightness, &serde_json::json!(-1)).is_err());
    assert!(validate_capability_value(&brightness, &serde_json::json!(1.5)).is_err());
    assert!(validate_capability_value(&brightness, &serde_json::json!("x")).is_err());

    let read_only = Capability::simple(
        "temperature",
        CapabilityKind::Property,
        CapabilityAccess::ReadOnly,
        ValueType::Number,
    );
    assert!(validate_capability_value(&read_only, &serde_json::json!(21)).is_err());

    let mut mode = Capability::simple(
        "mode",
        CapabilityKind::Property,
        CapabilityAccess::ReadWrite,
        ValueType::String,
    );
    mode.enum_values = Some(vec![serde_json::json!("auto"), serde_json::json!("manual")]);
    assert!(validate_capability_value(&mode, &serde_json::json!("auto")).is_ok());
    assert!(validate_capability_value(&mode, &serde_json::json!("turbo")).is_err());

    let mut rgb = Capability::simple(
        "color_rgb",
        CapabilityKind::Property,
        CapabilityAccess::ReadWrite,
        ValueType::Object,
    );
    rgb.fields = Some(vec!["r".into(), "g".into(), "b".into()]);
    assert!(validate_capability_value(&rgb, &serde_json::json!({"r":0,"g":128,"b":255})).is_ok());
    assert!(validate_capability_value(&rgb, &serde_json::json!({"r":0,"g":256,"b":0})).is_err());
    assert!(validate_capability_value(&rgb, &serde_json::json!({"r":0,"g":1})).is_err());
}

#[test]
fn opaque_ids_are_topic_safe_and_collision_resistant() {
    let a = generate_core_id().unwrap();
    let b = generate_core_id().unwrap();
    assert_ne!(a, b);
    assert!(valid_core_id(&a));
    let device = generate_device_id().unwrap();
    assert!(valid_device_id(&device));
    assert!(!device.contains(['/', '+', '#']));
}

#[test]
fn capability_catalog_documents_canonical_units_and_ranges() {
    let catalog = capability_catalog();
    let brightness = catalog
        .iter()
        .find(|entry| entry["id"] == "brightness")
        .unwrap();
    assert_eq!(brightness["unit"], "%");
    assert_eq!(brightness["min"], 0.0);
    assert_eq!(brightness["max"], 100.0);
    let energy = catalog
        .iter()
        .find(|entry| entry["id"] == "energy")
        .unwrap();
    assert_eq!(energy["unit"], "kWh");
    assert_eq!(energy["deviceClass"], "sensor");
}

#[test]
fn numeric_json_values_compare_equal_across_integer_and_float() {
    assert!(super::values_equal(
        &serde_json::json!(55),
        &serde_json::json!(55.0)
    ));
    assert!(super::values_equal(
        &serde_json::json!(55.0),
        &serde_json::json!(55)
    ));
    assert!(!super::values_equal(
        &serde_json::json!(55),
        &serde_json::json!(56.0)
    ));
    assert!(super::values_equal(
        &serde_json::json!(true),
        &serde_json::json!(true)
    ));
    assert!(!super::values_equal(
        &serde_json::json!(true),
        &serde_json::json!(1)
    ));
}
