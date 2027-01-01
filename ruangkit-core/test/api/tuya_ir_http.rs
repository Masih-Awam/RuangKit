use super::*;
use crate::tuya::{
    decode_frame, encode_application_payload, encode_frame, TuyaFrameDecoder, TuyaProtocolVersion,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use bytes::BytesMut;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_util::codec::Decoder;

static IR_ENV_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

async fn read_packet(
    socket: &mut TcpStream,
    decoder: &mut TuyaFrameDecoder,
    buf: &mut BytesMut,
) -> Vec<u8> {
    loop {
        if let Some(frame) = decoder.decode(buf).unwrap() {
            return frame;
        }
        let mut chunk = [0u8; 4096];
        let n = socket.read(&mut chunk).await.unwrap();
        if n == 0 {
            panic!("socket closed");
        }
        buf.extend_from_slice(&chunk[..n]);
    }
}

fn query_response(key: &[u8; 16], sequence: u32, dps: Value) -> Vec<u8> {
    let payload = serde_json::to_vec(&json!({"dps": dps})).unwrap();
    let encrypted =
        encode_application_payload(TuyaProtocolVersion::V33, 0x0a, &payload, key).unwrap();
    encode_frame(
        TuyaProtocolVersion::V33,
        sequence,
        0x0a,
        &encrypted,
        key,
        Some(0),
    )
    .unwrap()
}

fn status_push(key: &[u8; 16], sequence: u32, dps: Value) -> Vec<u8> {
    let payload = serde_json::to_vec(&json!({"dps": dps})).unwrap();
    let encrypted =
        encode_application_payload(TuyaProtocolVersion::V33, 0x08, &payload, key).unwrap();
    encode_frame(
        TuyaProtocolVersion::V33,
        sequence,
        0x08,
        &encrypted,
        key,
        Some(0),
    )
    .unwrap()
}

fn control_ack(key: &[u8; 16], sequence: u32) -> Vec<u8> {
    encode_frame(TuyaProtocolVersion::V33, sequence, 0x07, &[], key, Some(0)).unwrap()
}

fn control_action(frame: &crate::tuya::TuyaFrame, key: &[u8; 16]) -> String {
    let plain = crate::tuya::decode_application_payload(
        TuyaProtocolVersion::V33,
        frame.command,
        &frame.payload,
        key,
    )
    .unwrap();
    let body: Value = serde_json::from_slice(&plain).unwrap();
    let dp = body
        .get("dps")
        .and_then(Value::as_object)
        .and_then(|dps| dps.get("201"))
        .and_then(Value::as_str)
        .unwrap();
    let payload: Value = serde_json::from_str(dp).unwrap();
    payload["control"].as_str().unwrap_or("").to_owned()
}

#[tokio::test]
async fn http_ir_learn_cleanup_remediation_and_press_playback_through_mock_actor() {
    let _env_guard = IR_ENV_LOCK.lock().await;
    let raw_secret = "U0VOVElORUxSQ09ERTEyMw==";
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let key = *b"0123456789abcdef";
    let actions = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let actions_server = std::sync::Arc::clone(&actions);
    let server = tokio::spawn(async move {
        // Connection 1: enrollment probe.
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut buf = BytesMut::new();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let query = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        assert_eq!(query.command, 0x0a);
        socket
            .write_all(&query_response(&key, query.sequence, json!({"1": true})))
            .await
            .unwrap();
        drop(socket);
        // Connection 2: persistent actor serving readiness, learn, cleanup, playback.
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut buf = BytesMut::new();
        loop {
            let raw = match tokio::time::timeout(
                std::time::Duration::from_secs(5),
                read_packet(&mut socket, &mut decoder, &mut buf),
            )
            .await
            {
                Ok(raw) => raw,
                Err(_) => break,
            };
            let frame = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
            if frame.command == 0x0a {
                socket
                    .write_all(&query_response(&key, frame.sequence, json!({"1": true})))
                    .await
                    .unwrap();
                continue;
            }
            if frame.command == 0x07 {
                let action = control_action(&frame, &key);
                actions_server.lock().unwrap().push(action.clone());
                if action == "study" {
                    // Push learned report BEFORE the study ACK frame.
                    socket
                        .write_all(&status_push(&key, 77, json!({"202": raw_secret})))
                        .await
                        .unwrap();
                }
                socket
                    .write_all(&control_ack(&key, frame.sequence))
                    .await
                    .unwrap();
            }
        }
    });
    std::env::set_var("RUANGKIT_TUYA_TEST_PORT", port.to_string());
    let state = test_state();
    let (status, connected, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/connect",
        Some(ADMIN),
        Some(json!({
            "deviceId": "http-ir-device",
            "name": "HTTP IR",
            "ip": "127.0.0.1",
            "version": "3.3",
            "localKey": "0123456789abcdef",
            "irProfile": "wifi_system_dp201_202_v1"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{connected}");
    let canonical_id = connected["canonicalDeviceId"].as_str().unwrap().to_owned();
    // Wait for persistent session readiness.
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        let ready = state
            .tuya_sessions
            .lock()
            .await
            .get("http-ir-device")
            .map(|session| session.status().state == crate::tuya_session::SessionState::Ready)
            .unwrap_or(false);
        if ready {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "session never became ready"
        );
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
    }
    let (status, operation, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/learn",
        Some(ADMIN),
        Some(json!({
            "deviceId": canonical_id,
            "remote": "AC",
            "command": "Power",
            "requestId": "learn-http-1",
            "timeoutSeconds": 10
        })),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{operation}");
    let op_id = operation["id"].as_str().unwrap().to_owned();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(4);
    let completed = loop {
        let (s, body, _) = call(
            &state,
            Method::GET,
            &format!("/api/v1/tuya/local/ir/operations/{op_id}"),
            Some(ADMIN),
            None,
        )
        .await;
        assert_eq!(s, StatusCode::OK, "{body}");
        if body["state"] == "completed" {
            break body;
        }
        assert_ne!(body["state"], "failed", "{body}");
        assert!(
            tokio::time::Instant::now() < deadline,
            "learn did not finish: {body}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    };
    assert_eq!(completed["cleanupRequired"], false, "{completed}");
    assert!(!completed.to_string().contains(raw_secret));
    let (s, remotes, _) = call(
        &state,
        Method::GET,
        &format!("/api/v1/tuya/local/ir/remotes?deviceId={canonical_id}"),
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    let remote_id = remotes["remotes"][0]["id"].as_str().unwrap().to_owned();
    let (s, codes, _) = call(
        &state,
        Method::GET,
        &format!("/api/v1/tuya/local/ir/remotes/{remote_id}/codes"),
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert!(!codes.to_string().contains(raw_secret));
    let code_id = codes["codes"][0]["id"].as_str().unwrap().to_owned();
    // Portable backup/restore roundtrip on the mock actor keeps stable code/action
    // IDs and performs no IR transmission until the separate explicit press below.
    let (s, exported, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/export",
        Some(ADMIN),
        Some(json!({"deviceId": canonical_id})),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{exported}");
    assert!(exported.to_string().contains(raw_secret));
    let encoded = STANDARD.encode(serde_json::to_vec(&exported).unwrap());
    let (s, imported, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/import",
        Some(ADMIN),
        Some(
            json!({"deviceId": canonical_id, "libraryBase64": encoded, "onConflict": "overwrite"}),
        ),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{imported}");
    assert_eq!(imported["updatedCommands"], 1);
    assert!(!imported.to_string().contains(raw_secret));
    let (_, codes_after, _) = call(
        &state,
        Method::GET,
        &format!("/api/v1/tuya/local/ir/remotes/{remote_id}/codes"),
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(codes_after["codes"][0]["id"], code_id);
    assert_eq!(
        actions
            .lock()
            .unwrap()
            .iter()
            .filter(|a| a.as_str() == "send_ir")
            .count(),
        0
    );
    let (s, _, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/tuya/local/ir/codes/{code_id}/send"),
        Some(ADMIN),
        Some(json!({"value": "long_press"})),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, command, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/tuya/local/ir/codes/{code_id}/send"),
        Some(ADMIN),
        Some(json!({"value": "press", "requestId": "play-http-1"})),
    )
    .await;
    assert_eq!(s, StatusCode::ACCEPTED, "{command}");
    let command_id = command["id"].as_str().unwrap().to_owned();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        let (s, cmd, _) = call(
            &state,
            Method::GET,
            &format!("/api/v1/commands/{command_id}"),
            Some(ADMIN),
            None,
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        if cmd["status"] == "confirmed" {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "playback not confirmed: {cmd}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    let recorded = actions.lock().unwrap().clone();
    assert_eq!(
        recorded.iter().filter(|a| a.as_str() == "study").count(),
        1,
        "{recorded:?}"
    );
    assert_eq!(
        recorded
            .iter()
            .filter(|a| a.as_str() == "study_exit")
            .count(),
        1,
        "{recorded:?}"
    );
    assert_eq!(
        recorded.iter().filter(|a| a.as_str() == "send_ir").count(),
        1,
        "{recorded:?}"
    );
    state.shutdown_workers().await;
    server.abort();
    std::env::remove_var("RUANGKIT_TUYA_TEST_PORT");
}

#[tokio::test]
async fn http_connect_rolls_back_previous_config_and_session_when_rotation_fails() {
    let _env_guard = IR_ENV_LOCK.lock().await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let key = *b"0123456789abcdef";
    let valid_sessions = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counter = std::sync::Arc::clone(&valid_sessions);
    let server = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else {
                break;
            };
            let counter = std::sync::Arc::clone(&counter);
            tokio::spawn(async move {
                let mut decoder = TuyaFrameDecoder::default();
                let mut buf = BytesMut::new();
                let Ok(raw) = tokio::time::timeout(
                    std::time::Duration::from_secs(2),
                    read_packet(&mut socket, &mut decoder, &mut buf),
                )
                .await
                else {
                    return;
                };
                let Ok(frame) = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false) else {
                    return;
                };
                if frame.command != 0x0a {
                    return;
                }
                let Ok(plain) = crate::tuya::decode_application_payload(
                    TuyaProtocolVersion::V33,
                    frame.command,
                    &frame.payload,
                    &key,
                ) else {
                    return;
                };
                if serde_json::from_slice::<Value>(&plain).is_err() {
                    return;
                }
                counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                if socket
                    .write_all(&query_response(&key, frame.sequence, json!({"1": true})))
                    .await
                    .is_err()
                {
                    return;
                }
                loop {
                    let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
                    let Ok(frame) = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false)
                    else {
                        return;
                    };
                    if frame.command == 0x0a
                        && socket
                            .write_all(&query_response(&key, frame.sequence, json!({"1": true})))
                            .await
                            .is_err()
                    {
                        return;
                    }
                }
            });
        }
    });
    std::env::set_var("RUANGKIT_TUYA_TEST_PORT", port.to_string());
    let state = test_state();
    let first_body = json!({
        "deviceId": "rollback-device",
        "name": "Rollback IR",
        "ip": "127.0.0.1",
        "version": "3.3",
        "localKey": "0123456789abcdef"
    });
    let (status, body, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/connect",
        Some(ADMIN),
        Some(first_body.clone()),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let wait_ready = |state: crate::AppState| async move {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
        loop {
            let ready = state
                .tuya_sessions
                .lock()
                .await
                .get("rollback-device")
                .map(|session| session.status().state == crate::tuya_session::SessionState::Ready)
                .unwrap_or(false);
            if ready {
                return true;
            }
            if tokio::time::Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(std::time::Duration::from_millis(15)).await;
        }
    };
    assert!(wait_ready(state.clone()).await);
    let before = {
        let db = state.db.lock().await;
        crate::api::tuya_local_auth::load_previous_local(&db, "rollback-device")
            .unwrap()
            .unwrap()
    };
    let bad_body = json!({
        "deviceId": "rollback-device",
        "name": "Rollback IR",
        "ip": "127.0.0.1",
        "version": "3.3",
        "localKey": "fedcba9876543210"
    });
    let (bad_status, bad_body, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/connect",
        Some(ADMIN),
        Some(bad_body),
    )
    .await;
    assert!(
        !bad_status.is_success(),
        "wrong key must fail: {bad_status} {bad_body}"
    );
    assert!(
        wait_ready(state.clone()).await,
        "previous session must be restored"
    );
    let after = {
        let db = state.db.lock().await;
        crate::api::tuya_local_auth::load_previous_local(&db, "rollback-device")
            .unwrap()
            .unwrap()
    };
    assert_eq!(after.local_key, before.local_key);
    assert_eq!(after.ip, before.ip);
    assert_eq!(after.version, before.version);
    assert!(
        valid_sessions.load(std::sync::atomic::Ordering::SeqCst) >= 2,
        "old session should be re-established after rollback"
    );
    state.shutdown_workers().await;
    server.abort();
    std::env::remove_var("RUANGKIT_TUYA_TEST_PORT");
}

#[tokio::test]
async fn http_ir_restart_recovery_remediation_failure_retry_and_cancel_cleanup() {
    let _env_guard = IR_ENV_LOCK.lock().await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let key = *b"0123456789abcdef";
    let actions = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let actions_server = std::sync::Arc::clone(&actions);
    let server = tokio::spawn(async move {
        let (mut probe, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut buf = BytesMut::new();
        let raw = read_packet(&mut probe, &mut decoder, &mut buf).await;
        let frame = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        assert_eq!(frame.command, 0x0a);
        probe
            .write_all(&query_response(&key, frame.sequence, json!({"1": true})))
            .await
            .unwrap();
        drop(probe);
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut buf = BytesMut::new();
        loop {
            let raw = match tokio::time::timeout(
                std::time::Duration::from_secs(5),
                read_packet(&mut socket, &mut decoder, &mut buf),
            )
            .await
            {
                Ok(raw) => raw,
                Err(_) => break,
            };
            let frame = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
            if frame.command == 0x0a {
                socket
                    .write_all(&query_response(&key, frame.sequence, json!({"1": true})))
                    .await
                    .unwrap();
            } else if frame.command == 0x07 {
                let action = control_action(&frame, &key);
                actions_server.lock().unwrap().push(action);
                socket
                    .write_all(&control_ack(&key, frame.sequence))
                    .await
                    .unwrap();
            } else if frame.command == 0x09 {
                socket
                    .write_all(
                        &encode_frame(
                            TuyaProtocolVersion::V33,
                            frame.sequence,
                            0x09,
                            &[],
                            &key,
                            Some(0),
                        )
                        .unwrap(),
                    )
                    .await
                    .unwrap();
            }
        }
    });
    std::env::set_var("RUANGKIT_TUYA_TEST_PORT", port.to_string());
    let state = test_state();
    let (canonical, operation_id) = {
        let db = state.db.lock().await;
        let (canonical, _) = crate::registry::ensure_binding(
            &db,
            crate::registry::ADAPTER_TUYA_LOCAL,
            "ir-restart-native",
            "",
            10,
            "IR Restart",
            "",
            "",
            "",
        )
        .unwrap();
        db.execute(
            "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,dp_index,dp_code,dps_json,online,enabled,connection_state,updated_at,ir_profile) VALUES('ir-restart-native','enc','127.0.0.1','3.3','IR Restart',0,'','{}',0,1,'connecting','2026-01-01T00:00:00Z','wifi_system_dp201_202_v1')",
            [],
        )
        .unwrap();
        let op = crate::registry::create_ir_operation(&db, &canonical, "AC", "Power", 15, false)
            .unwrap();
        crate::registry::update_ir_operation(&db, &op.id, "arming", None, None, Some(false))
            .unwrap();
        assert_eq!(crate::registry::recover_ir_operations(&db).unwrap(), 1);
        (canonical, op.id)
    };
    let failed = {
        let db = state.db.lock().await;
        crate::registry::get_ir_operation(&db, &operation_id)
            .unwrap()
            .unwrap()
    };
    assert_eq!(failed.state, "failed");
    assert!(failed.cleanup_required);
    assert_eq!(
        failed.error_code.as_deref(),
        Some("TUYA_IR_OPERATION_INTERRUPTED")
    );
    let (s, body, _) = call(
        &state,
        Method::GET,
        &format!("/api/v1/tuya/local/ir/operations/{operation_id}"),
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{body}");
    assert_eq!(body["cleanupRequired"], true);
    // Remediation fails while no ready session exists and leaves cleanup pending.
    let (s, body, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/tuya/local/ir/operations/{operation_id}/remediate"),
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert!(!s.is_success(), "{s} {body}");
    {
        let db = state.db.lock().await;
        let still = crate::registry::get_ir_operation(&db, &operation_id)
            .unwrap()
            .unwrap();
        assert!(still.cleanup_required);
    }
    let (status, connected, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/connect",
        Some(ADMIN),
        Some(json!({
            "deviceId": "ir-restart-native",
            "name": "IR Restart",
            "ip": "127.0.0.1",
            "version": "3.3",
            "localKey": "0123456789abcdef",
            "irProfile": "wifi_system_dp201_202_v1"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{connected}");
    assert_eq!(connected["canonicalDeviceId"], canonical);
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        let ready = state
            .tuya_sessions
            .lock()
            .await
            .get("ir-restart-native")
            .map(|session| session.status().state == crate::tuya_session::SessionState::Ready)
            .unwrap_or(false);
        if ready {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "session never ready"
        );
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
    }
    let (s, remediated, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/tuya/local/ir/operations/{operation_id}/remediate"),
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{remediated}");
    assert_eq!(remediated["cleanupRequired"], false, "{remediated}");
    // Start a learn, then cancel it through HTTP; cleanup exit is acknowledged.
    let (s, operation, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/learn",
        Some(ADMIN),
        Some(json!({
            "deviceId": canonical,
            "remote": "AC",
            "command": "CancelMe",
            "requestId": "learn-cancel-http",
            "timeoutSeconds": 10
        })),
    )
    .await;
    assert_eq!(s, StatusCode::ACCEPTED, "{operation}");
    let cancel_id = operation["id"].as_str().unwrap().to_owned();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        let (_, current, _) = call(
            &state,
            Method::GET,
            &format!("/api/v1/tuya/local/ir/operations/{cancel_id}"),
            Some(ADMIN),
            None,
        )
        .await;
        if current["state"] == "waiting" {
            break;
        }
        assert_ne!(current["state"], "failed", "{current}");
        assert!(
            tokio::time::Instant::now() < deadline,
            "learn never waited: {current}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    let (s, _, _) = call(
        &state,
        Method::DELETE,
        &format!("/api/v1/tuya/local/ir/operations/{cancel_id}"),
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    let cancelled = loop {
        let (_, current, _) = call(
            &state,
            Method::GET,
            &format!("/api/v1/tuya/local/ir/operations/{cancel_id}"),
            Some(ADMIN),
            None,
        )
        .await;
        if current["state"] == "cancelled" {
            break current;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "cancel did not finish: {current}"
        );
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    };
    assert_eq!(cancelled["cleanupRequired"], false, "{cancelled}");
    let recorded = actions.lock().unwrap().clone();
    assert!(
        recorded.iter().any(|action| action == "study_exit"),
        "{recorded:?}"
    );
    assert!(
        recorded.iter().any(|action| action == "study"),
        "{recorded:?}"
    );
    state.shutdown_workers().await;
    server.abort();
    std::env::remove_var("RUANGKIT_TUYA_TEST_PORT");
}
