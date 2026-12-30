use super::*;
use crate::tuya_cloud::{TuyaCloudSpecItem, TuyaCloudSpecification};
use serde_json::json;

fn item(code: &str, kind: &str, values: serde_json::Value) -> TuyaCloudSpecItem {
    TuyaCloudSpecItem {
        code: code.into(),
        value_type: kind.into(),
        values,
    }
}

fn spec(
    functions: Vec<TuyaCloudSpecItem>,
    status: Vec<TuyaCloudSpecItem>,
) -> TuyaCloudSpecification {
    TuyaCloudSpecification {
        category: "test".into(),
        functions,
        status,
    }
}

#[test]
fn switch_channels_and_unknown_codes_are_explicit_and_stable() {
    let built = build_cloud_profile(&spec(
        vec![
            item("switch_1", "bool", json!({})),
            item("switch_2", "bool", json!({})),
            item("switch_3", "bool", json!({})),
            item("mystery_vendor_code", "value", json!({"min": 0, "max": 10})),
        ],
        vec![
            item("switch_1", "bool", json!({})),
            item("switch_2", "bool", json!({})),
            item("switch_3", "bool", json!({})),
        ],
    ));
    let profile = built.profile.expect("profile");
    let caps = profile["capabilities"].as_array().unwrap();
    assert_eq!(caps.len(), 3);
    for (index, expected) in ["power", "power_2", "power_3"].iter().enumerate() {
        assert_eq!(caps[index]["id"], *expected);
        assert_eq!(caps[index]["valueType"], "boolean");
        assert_eq!(caps[index]["access"], "read_write");
        assert_eq!(
            caps[index]["mapping"]["tuya_cloud"]["code"],
            format!("switch_{}", index + 1)
        );
    }
    assert!(built
        .unmapped
        .iter()
        .any(|item| item["code"] == "mystery_vendor_code"));
    assert!(!built.mapped.iter().any(|id| id == "mystery_vendor_code"));
}

#[test]
fn presence_and_battery_require_explicit_spec_evidence() {
    let built = build_cloud_profile(&spec(
        vec![
            item(
                "presence_state",
                "enum",
                json!({"range": ["none", "presence"]}),
            ),
            item(
                "residual_electricity",
                "value",
                json!({"min": 0, "max": 100, "unit": "%"}),
            ),
            item(
                "battery_percentage",
                "value",
                json!({"min": 0, "max": 100, "unit": "%"}),
            ),
        ],
        vec![
            item(
                "presence_state",
                "enum",
                json!({"range": ["none", "presence"]}),
            ),
            item(
                "residual_electricity",
                "value",
                json!({"min": 0, "max": 100, "unit": "%"}),
            ),
            item(
                "battery_percentage",
                "value",
                json!({"min": 0, "max": 100, "unit": "%"}),
            ),
        ],
    ));
    let caps = built.profile.unwrap()["capabilities"]
        .as_array()
        .unwrap()
        .clone();
    let occupancy = caps.iter().find(|cap| cap["id"] == "occupancy").unwrap();
    assert_eq!(occupancy["mapping"]["tuya_cloud"]["onValue"], "presence");
    assert_eq!(occupancy["mapping"]["tuya_cloud"]["offValue"], "none");
    assert!(caps.iter().any(|cap| cap["id"] == "battery"));

    let unconfirmed = build_cloud_profile(&spec(
        vec![],
        vec![
            item(
                "residual_electricity",
                "value",
                json!({"min": 0, "max": 1000}),
            ),
            item(
                "presence_state",
                "enum",
                json!({"range": ["maybe", "unknown"]}),
            ),
        ],
    ));
    assert!(unconfirmed.profile.is_none());
    assert_eq!(unconfirmed.unmapped.len(), 2);
}

#[test]
fn conflicting_metadata_and_scale_conversion_are_handled_safely() {
    let conflict = build_cloud_profile(&spec(
        vec![item("switch_1", "bool", json!({}))],
        vec![item("switch_1", "value", json!({"min": 0, "max": 1}))],
    ));
    assert!(conflict.profile.is_none());
    assert!(conflict
        .unmapped
        .iter()
        .any(|item| item["reason"] == "conflicting_function_status_metadata"));
    let scaled = build_cloud_profile(&spec(
        vec![],
        vec![item(
            "temp_current",
            "value",
            json!({"min": -400, "max": 1250, "scale": 1, "unit": "°C"}),
        )],
    ));
    let caps = scaled.profile.unwrap()["capabilities"]
        .as_array()
        .unwrap()
        .clone();
    let temperature = caps.iter().find(|cap| cap["id"] == "temperature").unwrap();
    assert_eq!(temperature["mapping"]["tuya_cloud"]["scale"], 0.1);
}
