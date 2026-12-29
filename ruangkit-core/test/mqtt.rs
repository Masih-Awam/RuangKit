use super::*;
#[test]
fn cloud_mqtt_rejects_plaintext_and_private_targets() {
    assert!(parse_cloud_broker("mqtt://broker.example:1883").is_err());
    assert!(parse_cloud_broker("mqtts://127.0.0.1:8883").is_err());
    assert!(parse_cloud_broker("wss://[").is_err());
    assert!(parse_cloud_broker("mqtts://broker.example:8883").is_ok());
    assert!(parse_cloud_broker("wss://broker.example/mqtt").is_ok());
}

#[test]
fn wss_broker_settings_preserve_path_without_userinfo() {
    let settings =
        parse_cloud_broker("wss://user:password@broker.example:9443/mqtt/edge?tenant=room")
            .unwrap();
    assert_eq!(settings.host, "broker.example");
    assert_eq!(settings.port, 9443);
    assert_eq!(
        settings.websocket_path.as_deref(),
        Some("/mqtt/edge?tenant=room")
    );
    assert!(!format!("{settings:?}").contains("password"));
}

#[test]
fn signature_hex_decoder_rejects_unicode_and_wrong_lengths_without_panicking() {
    assert!(decode_hex(&"0".repeat(64)).is_some());
    assert!(decode_hex(&"0".repeat(63)).is_none());
    assert!(decode_hex(&format!("{}é", "0".repeat(62))).is_none());
    assert!(decode_hex(&format!("{}🙂", "0".repeat(60))).is_none());
}

#[test]
fn approved_dns_answers_reject_mixed_public_private_rebind_sets() {
    let public = "8.8.8.8:8883".parse().unwrap();
    let private = "127.0.0.1:8883".parse().unwrap();
    assert_eq!(
        super::broker::validate_public_answers(vec![public]).unwrap(),
        vec![public]
    );
    assert!(super::broker::validate_public_answers(vec![public, private]).is_err());
    assert!(super::broker::validate_public_answers(Vec::new()).is_err());
}

#[test]
fn pinned_client_requires_nonempty_validated_same_port_addresses() {
    let settings = BrokerSettings {
        host: "broker.example".into(),
        port: 8883,
        tls: true,
        client_id: "pin-test".into(),
        websocket_path: None,
    };
    assert!(client_with_pinned_addresses(
        &settings,
        &[],
        None,
        None,
        "core_0123456789abcdef0123456789abcdef"
    )
    .is_err());
    let private = vec!["127.0.0.1:8883".parse().unwrap()];
    assert!(client_with_pinned_addresses(
        &settings,
        &private,
        None,
        None,
        "core_0123456789abcdef0123456789abcdef"
    )
    .is_err());
    let wrong_port = vec!["8.8.8.8:443".parse().unwrap()];
    assert!(client_with_pinned_addresses(
        &settings,
        &wrong_port,
        None,
        None,
        "core_0123456789abcdef0123456789abcdef"
    )
    .is_err());
    let public = vec!["8.8.8.8:8883".parse().unwrap()];
    assert!(client_with_pinned_addresses(
        &settings,
        &public,
        None,
        None,
        "core_0123456789abcdef0123456789abcdef"
    )
    .is_ok());
}

#[test]
fn topics_keep_contract_and_signed_commands_reject_replay() {
    let topics = core_topics("core_0123456789abcdef0123456789abcdef").unwrap();
    assert_eq!(
        topics[0],
        "ruangkit/v1/cores/core_0123456789abcdef0123456789abcdef/state"
    );
    assert_eq!(
        topics[1],
        "ruangkit/v1/cores/core_0123456789abcdef0123456789abcdef/telemetry"
    );
    assert_eq!(
        topics[2],
        "ruangkit/v1/cores/core_0123456789abcdef0123456789abcdef/cmd"
    );
    assert_eq!(
        topics[3],
        "ruangkit/v1/cores/core_0123456789abcdef0123456789abcdef/ack"
    );
    let guard = CommandReplayGuard::new(SecretString::new(
        "test command key at least 32 bytes".into(),
    ));
    let sent_at = chrono::Utc::now().to_rfc3339();
    let signature = guard.sign(
        "request-1",
        "core_0123456789abcdef0123456789abcdef",
        "mqtt:publish",
        "{\"topic\":\"sensors/a\"}",
        &sent_at,
    );
    assert!(guard.verify_and_mark(
        "request-1",
        "core_0123456789abcdef0123456789abcdef",
        "mqtt:publish",
        "{\"topic\":\"sensors/a\"}",
        &sent_at,
        &signature
    ));
    assert!(!guard.verify_and_mark(
        "request-1",
        "core_0123456789abcdef0123456789abcdef",
        "mqtt:publish",
        "{\"topic\":\"sensors/a\"}",
        &sent_at,
        &signature
    ));
    assert!(!guard.verify_and_mark(
        "request-2",
        "core_0123456789abcdef0123456789abcdef",
        "mqtt:publish",
        "{}",
        "2026-01-01T00:00:00Z",
        "bad"
    ));
}

fn command_envelope(
    request_id: &str,
    core_key: &str,
    action: &str,
    payload: serde_json::Value,
    sent_at: &str,
    signature: &str,
) -> serde_json::Value {
    serde_json::json!({
        "requestId":request_id,
        "coreKey":core_key,
        "action":action,
        "payload":payload,
        "traceparent":"00-0123456789abcdef0123456789abcdef-0123456789abcdef-01",
        "sentAtIso":sent_at,
        "signature":signature,
    })
}

#[test]
fn signed_node_style_envelope_is_verified_and_replay_is_rejected() {
    let core_key = "core_0123456789abcdef0123456789abcdef";
    let key = SecretString::new("command secret at least 32 bytes long".into());
    let guard = CommandReplayGuard::new(key.clone());
    let payload = serde_json::json!({"topic":"sensors/a","payload":{"value":3}});
    let sent_at = chrono::Utc::now().to_rfc3339();
    let signature = sign_cloud_command(&key, "r1", core_key, "mqtt:publish", &payload, &sent_at);
    let envelope = command_envelope(
        "r1",
        core_key,
        "mqtt:publish",
        payload,
        &sent_at,
        &signature,
    );
    let command = parse_command(&envelope, core_key, Some(&guard)).unwrap();
    assert_eq!(command.action, "mqtt:publish");
    assert_eq!(command.traceparent.len(), 55);
    assert_eq!(
        parse_command(&envelope, core_key, Some(&guard))
            .unwrap_err()
            .3,
        "Invalid signature or replay"
    );
}

#[test]
fn command_signature_matches_cross_language_canonical_vector() {
    let key = SecretString::new("0123456789abcdef0123456789abcdef".into());
    let payload = serde_json::json!({"z":"x","a":1});
    assert_eq!(
        sign_cloud_command(
            &key,
            "req-1",
            "core_0123456789abcdef0123456789abcdef",
            "state:sync",
            &payload,
            "2025-01-02T03:04:05Z"
        ),
        "d9b42b3eb83bb523fd6eeb58ae416256225becdb61c800d675bcb3e5399c9a5b"
    );
    let guard = CommandReplayGuard::new(key.clone());
    let signature = sign_cloud_command(
        &key,
        "req-target",
        "core_A",
        "state:sync",
        &payload,
        "2025-01-02T03:04:05Z",
    );
    assert!(!guard.verify_and_mark(
        "req-target",
        "core_B",
        "state:sync",
        &payload.to_string(),
        "2025-01-02T03:04:05Z",
        &signature
    ));
}

#[test]
fn rejects_bad_signature_stale_timestamp_and_wrong_core_key() {
    let core_key = "core_0123456789abcdef0123456789abcdef";
    let guard = CommandReplayGuard::new(SecretString::new(
        "command secret at least 32 bytes long".into(),
    ));
    let current = chrono::Utc::now().to_rfc3339();
    let base = command_envelope(
        "r2",
        core_key,
        "state:sync",
        serde_json::json!({}),
        &current,
        "00".repeat(32).as_str(),
    );
    assert_eq!(
        parse_command(&base, core_key, Some(&guard)).unwrap_err().3,
        "Invalid signature or replay"
    );
    let stale = command_envelope(
        "r3",
        core_key,
        "state:sync",
        serde_json::json!({}),
        "2020-01-01T00:00:00Z",
        "",
    );
    assert_eq!(
        parse_command(&stale, core_key, None).unwrap_err().3,
        "Invalid or expired command envelope"
    );
    let mismatch = command_envelope(
        "r4",
        "core_other0123456789abcdef0123456789",
        "state:sync",
        serde_json::json!({}),
        &current,
        "",
    );
    assert_eq!(
        parse_command(&mismatch, core_key, None).unwrap_err().3,
        "Core key mismatch"
    );
}

#[test]
fn unsigned_commands_fail_closed_when_key_is_missing_or_configured() {
    let key = "core_0123456789abcdef0123456789abcdef";
    let envelope = command_envelope(
        "r5",
        key,
        "state:sync",
        serde_json::json!({}),
        &chrono::Utc::now().to_rfc3339(),
        "",
    );
    assert_eq!(
        parse_command(&envelope, key, None).unwrap_err().3,
        "Cloud command signing key is not configured"
    );
    let guard = CommandReplayGuard::new(SecretString::new(
        "configured command key at least 32 bytes long".into(),
    ));
    assert_eq!(
        parse_command(&envelope, key, Some(&guard)).unwrap_err().3,
        "Invalid signature or replay"
    );
}

#[test]
fn telemetry_coalescing_is_bounded_and_replaces_stale_values() {
    let mut queue = TelemetryCoalescer::new(2);
    queue.push("a".into(), serde_json::json!({"v":1}));
    queue.push("a".into(), serde_json::json!({"v":2}));
    queue.push("b".into(), serde_json::json!({"v":3}));
    queue.push("c".into(), serde_json::json!({"v":4}));
    assert_eq!(queue.dropped(), 1);
    assert_eq!(queue.drain_batch(1), vec![serde_json::json!({"v":3})]);
    assert_eq!(queue.drain_batch(10), vec![serde_json::json!({"v":4})]);
}

#[test]
fn telemetry_batches_preserve_order_and_obey_packet_and_byte_caps() {
    let key = "core_0123456789abcdef0123456789abcdef";
    let packets: Vec<_> = (0..34).map(|seq| serde_json::json!({"seq":seq})).collect();
    let batches = telemetry_batch_payloads(key, packets);
    assert_eq!(batches.len(), 3);
    let mut sequences = Vec::new();
    for bytes in batches {
        assert!(bytes.len() <= TELEMETRY_MAX_BATCH_BYTES);
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["coreKey"], key);
        assert!(body["sentAtIso"].as_str().is_some());
        let packets = body["packets"].as_array().unwrap();
        assert!(packets.len() <= TELEMETRY_MAX_BATCH_PACKETS);
        sequences.extend(packets.iter().map(|packet| packet["seq"].as_u64().unwrap()));
    }
    assert_eq!(sequences, (0..34).collect::<Vec<_>>());
}

#[test]
fn telemetry_batch_byte_cap_splits_large_payloads() {
    let key = "core_0123456789abcdef0123456789abcdef";
    let large = serde_json::json!({"data":"x".repeat(600_000)});
    let batches = telemetry_batch_payloads(key, vec![large.clone(), large.clone(), large]);
    assert_eq!(batches.len(), 3);
    assert!(batches
        .iter()
        .all(|batch| batch.len() <= TELEMETRY_MAX_BATCH_BYTES));
}

#[test]
fn telemetry_coalescing_time_is_bounded() {
    assert_eq!(
        bounded_coalesce_interval(Duration::ZERO),
        Duration::from_millis(10)
    );
    assert_eq!(
        bounded_coalesce_interval(Duration::from_secs(60)),
        Duration::from_secs(5)
    );
}

#[test]
fn telemetry_try_send_reports_full_queue_and_counts_drop() {
    let (tx, _rx) = mpsc::channel(1);
    let sender = TelemetrySender {
        tx,
        dropped: Arc::new(AtomicU64::new(0)),
    };
    sender
        .try_send("mqtt:a".into(), serde_json::json!({"n":1}))
        .unwrap();
    assert_eq!(
        sender.try_send("mqtt:b".into(), serde_json::json!({"n":2})),
        Err(TelemetrySendError::Full)
    );
    assert_eq!(sender.dropped_packets(), 1);
}

#[tokio::test]
async fn telemetry_publisher_cancellation_discards_buffered_packets_promptly() {
    let settings = BrokerSettings {
        host: "127.0.0.1".into(),
        port: 1,
        tls: false,
        client_id: "telemetry-cancel-test".into(),
        websocket_path: None,
    };
    let (client, _event_loop) = client(
        &settings,
        None,
        None,
        "core_0123456789abcdef0123456789abcdef",
    );
    let stop = CancellationToken::new();
    let sender = start_telemetry_publisher(
        client,
        "core_0123456789abcdef0123456789abcdef".into(),
        stop.clone(),
        1,
        Duration::from_secs(5),
    );
    sender
        .send("test".into(), serde_json::json!({"value":1}))
        .await
        .unwrap();
    stop.cancel();
    tokio::time::timeout(Duration::from_secs(1), async {
        while sender.dropped_packets() == 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("publisher should account for buffered telemetry on cancellation");
}

#[tokio::test]
async fn core_event_loop_cancellation_stops_without_waiting_for_reconnect() {
    let settings = BrokerSettings {
        host: "127.0.0.1".into(),
        port: 1,
        tls: false,
        client_id: "mqtt-cancel-test".into(),
        websocket_path: None,
    };
    let (client, event_loop) = client(
        &settings,
        None,
        None,
        "core_0123456789abcdef0123456789abcdef",
    );
    let stop = CancellationToken::new();
    stop.cancel();
    let run = run_core_event_loop(
        event_loop,
        client,
        stop,
        "core_0123456789abcdef0123456789abcdef".into(),
        "test core".into(),
        None,
    );
    tokio::time::timeout(Duration::from_secs(1), run)
        .await
        .expect("cancelled event loop should stop promptly");
}
