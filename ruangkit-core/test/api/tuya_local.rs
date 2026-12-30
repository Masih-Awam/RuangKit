#[test]
fn private_ip_guard_rejects_global_tuya_targets() {
    assert!(crate::tuya_local::validate_target("127.0.0.1").is_err());
    assert!(crate::tuya_local::validate_target("10.0.0.1").is_ok());
    assert!(crate::tuya_local::validate_target("8.8.8.8").is_err());
    assert!(crate::tuya_local::validate_target("169.254.1.1").is_err());
    assert!(crate::tuya_local::validate_target("::ffff:10.0.0.1").is_err());
}

#[test]
fn tuya_common_raw_local_keys_are_not_misread_as_base64() {
    let key = super::decode_tuya_local_key("0123456789abcdef").unwrap();
    assert_eq!(&key, b"0123456789abcdef");
    assert!(super::decode_tuya_local_key("0123456789abcdef0123456789abcdef").is_some());
    assert!(super::decode_tuya_local_key("short").is_none());
}

#[tokio::test]
async fn tuya_disconnect_cancels_the_tracked_device_task() {
    let token = tokio_util::sync::CancellationToken::new();
    let mut sessions = std::collections::HashMap::new();
    sessions.insert("device-1".into(), token.clone());
    assert!(super::cancel_tuya_session(&mut sessions, "device-1"));
    assert!(token.is_cancelled());
    assert!(!super::cancel_tuya_session(&mut sessions, "device-1"));
}
