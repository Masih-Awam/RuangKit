#[tokio::test]
async fn saved_session_restore_fails_closed_on_corrupt_tuya_secret() {
    let secrets =
        std::sync::Arc::new(crate::secret_store::SecretStore::from_environment(true).unwrap());
    let db =
        crate::persistence::open_with_secrets(std::path::Path::new(":memory:"), &secrets).unwrap();
    db.execute(
            "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,online,updated_at) VALUES('device-restore','rksec:v1:corrupt','192.168.1.4','3.3',1,'2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    let state = crate::AppState {
        config: std::sync::Arc::new(crate::config::CoreConfig {
            bind_host: "127.0.0.1".into(),
            port: 0,
            token: secrecy::SecretString::new("test-token".into()),
            name: "test-core".into(),
            db_path: std::path::PathBuf::from(":memory:"),
            cloud_mqtt_url: None,
            cloud_mqtt_username: None,
            cloud_mqtt_password: None,
            cloud_mqtt_core_key: None,
            coalesce_ms: 100,
            read_token: None,
            control_token: None,
        }),
        db: std::sync::Arc::new(tokio::sync::Mutex::new(db)),
        booted_at: std::time::Instant::now(),
        core_key: "core_0123456789abcdef0123456789abcdef".into(),
        cloud_mqtt: std::sync::Arc::new(tokio::sync::Mutex::new(None)),
        telemetry: std::sync::Arc::new(tokio::sync::Mutex::new(None)),
        local_mqtt_stop: std::sync::Arc::new(tokio::sync::Mutex::new(
            std::collections::HashMap::new(),
        )),
        tuya_sessions: std::sync::Arc::new(tokio::sync::Mutex::new(
            std::collections::HashMap::new(),
        )),
        tuya_ir_cancels: std::sync::Arc::new(tokio::sync::Mutex::new(
            std::collections::HashMap::new(),
        )),
        tuya_bridges: std::sync::Arc::new(
            tokio::sync::Mutex::new(std::collections::HashMap::new()),
        ),
        local_status: std::sync::Arc::new(
            tokio::sync::Mutex::new(std::collections::HashMap::new()),
        ),
        secrets,
        core_id: "c_0123456789abcdef01234567".into(),
        events: tokio::sync::broadcast::channel(16).0,
        command_locks: std::sync::Arc::new(crate::command::CommandLocks::default()),
        device_arbiter: std::sync::Arc::new(crate::runtime::operations::DeviceArbiter::default()),
        northbound: std::sync::Arc::new(tokio::sync::Mutex::new(None)),
        cloud_policy: std::sync::Arc::new(crate::runtime::tuya_cloud_policy::CloudPolicy::default()),
        shutdown: tokio_util::sync::CancellationToken::new(),
    };
    let error = super::restore_saved_sessions(&state, |_, _| async { Ok(()) })
        .await
        .unwrap_err();
    assert!(error.contains("decrypt saved Tuya key for device-restore"));
}

#[test]
fn zigbee_topics_reject_reserved_paths_and_device_updates_persist() {
    assert!(super::super::zigbee::valid_zigbee_base_topic("zigbee2mqtt"));
    assert!(!super::super::zigbee::valid_zigbee_base_topic(
        "zigbee2mqtt/bridge"
    ));
    assert!(!super::super::zigbee::valid_zigbee_base_topic(
        "zigbee2mqtt/#"
    ));
    assert!(!super::super::zigbee::valid_zigbee_base_topic(
        "zigbee2mqtt/../bad"
    ));
    let db = crate::persistence::open(std::path::Path::new(":memory:")).unwrap();
    super::insert_core_log(&db, "zigbee", "0x1234", "payload").unwrap();
    super::persist_zigbee_packet(
        &db,
        "zigbee2mqtt",
        "zigbee2mqtt/0x1234",
        r#"{"friendly_name":"lamp","model":"model-x","state":{"state":"ON"}}"#,
    )
    .unwrap();
    let (name, model, metrics): (String, String, String) = db
            .query_row(
                "SELECT friendly_name,model,metrics_json FROM zigbee_devices WHERE ieee_address='0x1234'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
    assert_eq!(name, "lamp");
    assert_eq!(model, "model-x");
    assert!(metrics.contains("state"));
    let count: i64 = db
        .query_row("SELECT COUNT(*) FROM core_logs", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 1);
}
