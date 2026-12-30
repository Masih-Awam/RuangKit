use super::*;

#[test]
fn ir_sensitive_dps_are_filtered_only_for_explicit_ir_profile() {
    let dps: Map<String, Value> = serde_json::from_value(serde_json::json!({
        "1": true, "201": "{\"control\":\"study\"}", "202": "AQIDBA==", "20": "keep"
    }))
    .unwrap();
    let filtered = filter_local_dps(crate::runtime::tuya_profile::IR_PROFILE_WIFI_SYSTEM, &dps);
    assert!(filtered.get("1").is_some());
    assert!(filtered.get("20").is_some());
    assert!(filtered.get("201").is_none());
    assert!(filtered.get("202").is_none());
    let other = filter_local_dps("other_verified_profile", &dps);
    assert!(other.get("201").is_some());
    assert!(other.get("202").is_some());
    assert!(is_sensitive_local_dp(
        crate::runtime::tuya_profile::IR_PROFILE_WIFI_SYSTEM,
        "202"
    ));
    assert!(!is_sensitive_local_dp("other_verified_profile", "202"));
}

#[test]
fn cloud_ir_status_codes_are_filtered_from_ordinary_outputs() {
    let items = vec![
        TuyaCloudStatusItem {
            code: "switch_1".into(),
            value: Value::Bool(true),
        },
        TuyaCloudStatusItem {
            code: "ir_send".into(),
            value: Value::String("AQID".into()),
        },
        TuyaCloudStatusItem {
            code: "ir_study_result".into(),
            value: Value::String("secretraw".into()),
        },
        TuyaCloudStatusItem {
            code: "level".into(),
            value: Value::Number(3.into()),
        },
    ];
    let filtered = filter_cloud_status(&items);
    assert_eq!(filtered.len(), 2);
    assert_eq!(filtered[0].code, "switch_1");
    assert_eq!(filtered[1].code, "level");
}
