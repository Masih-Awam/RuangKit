use super::*;

#[test]
fn topic_root_and_broker_policy_distinguish_lan_and_wan() {
    assert!(validate_topic_root("ruangkit/v1/gateways").is_ok());
    assert!(validate_topic_root("ruangkit/v1/cores").is_err());
    assert!(validate_topic_root("homeassistant").is_err());
    assert!(validate_topic_root("$SYS/test").is_err());
    assert!(validate_topic_root("bad/+/root").is_err());

    let lan = parse_northbound_broker("mqtt://192.168.1.10:1883", "broker-user").unwrap();
    assert!(!lan.tls);
    assert_eq!(lan.port, 1883);
    assert!(parse_northbound_broker("mqtt://192.168.1.10:1883", "").is_err());
    assert!(parse_northbound_broker("mqtt://broker.example.com:1883", "user").is_err());
    assert!(parse_northbound_broker("mqtt://user:pass@192.168.1.10:1883", "user").is_err());
    let tls = parse_northbound_broker("mqtts://broker.example.com", "user").unwrap();
    assert!(tls.tls);
    assert_eq!(tls.port, 8883);
    assert!(parse_northbound_broker("ws://broker.example.com:8080", "user").is_err());
}

#[test]
fn generic_and_ha_set_topics_validate_exactly() {
    let base = gateway_base("ruangkit/v1/gateways", "c_0123456789abcdef01234567");
    assert_eq!(
            parse_device_set_topic(
                &base,
                "ruangkit/v1/gateways/c_0123456789abcdef01234567/devices/d_0123456789abcdef01234567/set"
            ),
            Some("d_0123456789abcdef01234567".into())
        );
    assert!(parse_device_set_topic(
            &base,
            "ruangkit/v1/gateways/c_0123456789abcdef01234567/devices/d_0123456789abcdef01234567/extra/set"
        )
        .is_none());
    assert!(parse_device_set_topic(
        &base,
        "ruangkit/v1/gateways/c_0123456789abcdef01234567/devices/bad/set"
    )
    .is_none());
    assert_eq!(
            parse_ha_set_topic(
                &base,
                "ruangkit/v1/gateways/c_0123456789abcdef01234567/ha/d_0123456789abcdef01234567/power/set"
            ),
            Some(("d_0123456789abcdef01234567".into(), "power".into()))
        );
    assert!(parse_ha_set_topic(
        &base,
        "ruangkit/v1/gateways/c_0123456789abcdef01234567/ha/d_0123456789abcdef01234567/power/state"
    )
    .is_none());
}

#[test]
fn timestamp_freshness_and_ack_payload_hide_secrets() {
    let fresh = time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap();
    assert!(validate_inbound_timestamp(&fresh).is_ok());
    let stale = (time::OffsetDateTime::now_utc() - time::Duration::seconds(600))
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap();
    assert!(validate_inbound_timestamp(&stale).is_err());
    let ack = ack_payload("c_test", "d_test", "req-1", Some("cmd_1"), "accepted", None);
    let text = String::from_utf8(ack).unwrap();
    assert!(text.contains("req-1"));
    assert!(!text.contains("secret"));
    assert!(!text.contains("password"));
}

#[test]
fn cleanup_topics_are_enqueued_and_validated() {
    let db = crate::persistence::open(std::path::Path::new(":memory:")).unwrap();
    let base = gateway_base("ruangkit/v1/gateways", "c_0123456789abcdef01234567");
    let topics = device_cleanup_topics(&base, "d_0123456789abcdef01234567");
    enqueue_cleanup_topics(&db, &topics).unwrap();
    let count: i64 = db
        .query_row("SELECT COUNT(*) FROM mqtt_pending_cleanup", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 3);
}

#[test]
fn mqtt_config_never_reuses_credentials_across_endpoint_changes() {
    let secrets = crate::secret_store::SecretStore::from_environment(true).unwrap();
    let db = crate::persistence::open(std::path::Path::new(":memory:")).unwrap();
    let broker_secret = ["pass", "one"].concat();
    let first = save_mqtt_config(
        &db,
        &secrets,
        &MqttConfigUpdate {
            enabled: Some(false),
            url: Some("mqtt://192.168.1.10:1883".into()),
            username: Some("user-one".into()),
            password: Some(broker_secret.clone()),
            topic_root: Some("custom/gateways".into()),
        },
    )
    .unwrap();
    assert_eq!(first.username, "user-one");
    assert_eq!(first.topic_root, "custom/gateways");
    let stored_username: String = db
        .query_row(
            "SELECT username FROM integration_config WHERE id=?1",
            [INTEGRATION_MQTT],
            |row| row.get(0),
        )
        .unwrap();
    assert_ne!(stored_username, "user-one");
    assert!(stored_username.starts_with("rksec:v1:"));
    // Same endpoint + omitted credentials reuses stored credentials.
    let same = save_mqtt_config(
        &db,
        &secrets,
        &MqttConfigUpdate {
            enabled: Some(false),
            url: None,
            username: None,
            password: None,
            topic_root: None,
        },
    )
    .unwrap();
    assert_eq!(same.username, "user-one");
    assert_eq!(same.password, broker_secret);
    // Different endpoint must clear stored credentials unless re-supplied explicitly.
    let changed = save_mqtt_config(
        &db,
        &secrets,
        &MqttConfigUpdate {
            enabled: Some(false),
            url: Some("mqtt://192.168.1.11:1883".into()),
            username: None,
            password: None,
            topic_root: None,
        },
    )
    .unwrap();
    assert_eq!(changed.username, "");
    assert_eq!(changed.password, "");
    // Invalid combinations fail closed.
    for update in [
        MqttConfigUpdate {
            enabled: Some(true),
            url: None,
            username: None,
            password: None,
            topic_root: None,
        },
        MqttConfigUpdate {
            enabled: Some(true),
            url: Some("mqtt://492.168.1.10:1883".into()),
            username: None,
            password: None,
            topic_root: None,
        },
        MqttConfigUpdate {
            enabled: Some(false),
            url: None,
            username: None,
            password: None,
            topic_root: Some("homeassistant".into()),
        },
    ] {
        assert!(save_mqtt_config(&db, &secrets, &update).is_err());
    }
}

#[test]
fn home_assistant_config_round_trip_and_manifest_cleanup_queue() {
    let db = crate::persistence::open(std::path::Path::new(":memory:")).unwrap();
    let defaults = load_ha_config(&db);
    assert!(!defaults.enabled);
    assert_eq!(defaults.discovery_prefix, "homeassistant");
    assert_eq!(defaults.status_topic, "homeassistant/status");
    let saved = update_ha_config(
        &db,
        &json!({
            "enabled": true,
            "discoveryPrefix": "ha_custom",
            "statusTopic": "ha_custom/status",
            "exportZigbee": true,
        }),
    )
    .unwrap();
    assert!(saved.enabled);
    assert!(saved.export_zigbee);
    assert_eq!(saved.discovery_prefix, "ha_custom");
    let loaded = load_ha_config(&db);
    assert_eq!(loaded.discovery_prefix, "ha_custom");
    assert!(update_ha_config(&db, &json!({"discoveryPrefix": "bad/+"})).is_err());
    db.execute(
        "INSERT INTO ha_discovery_manifest(topic,entity_key,device_id,updated_at) VALUES('homeassistant/switch/x/y/config','k1','d1','now'),('homeassistant/sensor/x/z/config','k2','d1','now')",
        [],
    )
    .unwrap();
    let moved = move_manifest_to_cleanup(&db).unwrap();
    assert_eq!(moved.len(), 2);
    let manifest_count: i64 = db
        .query_row("SELECT COUNT(*) FROM ha_discovery_manifest", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(manifest_count, 0);
    let pending: i64 = db
        .query_row("SELECT COUNT(*) FROM mqtt_pending_cleanup", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(pending, 2);
}
