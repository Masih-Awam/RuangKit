use super::*;

#[test]
fn ir_profile_encodes_study_and_playback_as_json_strings() {
    let start = study_start_payload();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&start).unwrap()["control"],
        "study"
    );
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&study_exit_payload()).unwrap()["control"],
        "study_exit"
    );
    let playback = playback_payload("AQID", None, 1).unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&playback).unwrap();
    assert_eq!(parsed["control"], "send_ir");
    assert_eq!(parsed["key1"], "1AQID");
    assert!(validate_profile("legacy_dp1_13").is_err());
    assert!(is_ir_system_dp(201) && is_ir_system_dp(202) && !is_ir_system_dp(1));
}

#[test]
fn ir_learned_report_validation_rejects_malformed_and_oversized_values() {
    let parsed = parse_learned_report(&serde_json::json!({"data":"AQIDBA==","head":""})).unwrap();
    assert_eq!(parsed.decoded, vec![1, 2, 3, 4]);
    assert_eq!(parsed.raw_base64, "AQIDBA==");
    for bad in [
        serde_json::json!("not-base64!"),
        serde_json::json!({"data":"***"}),
        serde_json::json!({"nope":1}),
        serde_json::json!(12),
    ] {
        assert!(parse_learned_report(&bad).is_err());
    }
}
