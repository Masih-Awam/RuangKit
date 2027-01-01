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
async fn tuya_disconnect_shuts_down_the_owned_session_handle() {
    let config = crate::tuya_session::SessionConfig::new(
        "device-1",
        "192.168.1.10",
        *b"0123456789abcdef",
        crate::tuya::TuyaProtocolVersion::V33,
    );
    // Avoid waiting for a real network connection in this unit test; the
    // handle shutdown path must still transition the owned task to stopped.
    let mut config = config;
    config.backoff_base = std::time::Duration::from_millis(20);
    config.backoff_max = std::time::Duration::from_millis(20);
    let handle = crate::tuya_session::LocalSession::spawn(config).unwrap();
    handle.shutdown().await;
    assert!(matches!(
        handle.status().state,
        crate::tuya_session::SessionState::Stopped
            | crate::tuya_session::SessionState::Disconnected
    ));
}

#[test]
fn resolves_auto_and_explicit_tuya_protocol_versions() {
    let auto = super::resolve_version_candidates("auto").unwrap();
    assert_eq!(
        auto.iter().map(|(label, _)| *label).collect::<Vec<_>>(),
        vec!["3.5", "3.4", "3.3"]
    );
    let empty = super::resolve_version_candidates("").unwrap();
    assert_eq!(empty.len(), 3);
    let explicit = super::resolve_version_candidates("3.4").unwrap();
    assert_eq!(explicit.len(), 1);
    assert_eq!(explicit[0].0, "3.4");
    assert!(super::resolve_version_candidates("2.0").is_err());
}

#[test]
fn local_and_cloud_encrypted_key_lookups_are_independent_and_explicit() {
    let secrets = crate::secret_store::SecretStore::from_environment(true).unwrap();
    let db =
        crate::persistence::open_with_secrets(std::path::Path::new(":memory:"), &secrets).unwrap();
    assert_eq!(
        crate::registry::lookup_local_encrypted_key(&db, "dev-1").unwrap(),
        None
    );
    assert_eq!(
        crate::registry::lookup_cloud_encrypted_key(&db, "dev-1").unwrap(),
        None
    );
    let local_enc = secrets.encrypt("aaaaaaaaaaaaaaaa").unwrap();
    db.execute(
        "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,dp_index,dp_code,dps_json,online,updated_at) VALUES('dev-1',?1,'192.168.10.20','3.3','Test',1,'','{}',0,'2026-12-30T00:00:00Z')",
        [&local_enc],
    )
    .unwrap();
    assert_eq!(
        crate::registry::lookup_local_encrypted_key(&db, "dev-1").unwrap(),
        Some(local_enc.clone())
    );
    let cloud_enc = secrets.encrypt("bbbbbbbbbbbbbbbb").unwrap();
    db.execute(
        "INSERT INTO tuya_cloud_devices(id,name,category,product_name,online,ip,status_json,local_key,updated_at) VALUES('dev-1','Test','wnykq','IR',1,'','[]',?1,'2026-12-30T00:00:00Z')",
        [&cloud_enc],
    )
    .unwrap();
    // Local lookup never reads Cloud credentials implicitly; Cloud requires an
    // explicitly requested import path in the API.
    assert_eq!(
        crate::registry::lookup_local_encrypted_key(&db, "dev-1").unwrap(),
        Some(local_enc)
    );
    assert_eq!(
        crate::registry::lookup_cloud_encrypted_key(&db, "dev-1").unwrap(),
        Some(cloud_enc)
    );
}
