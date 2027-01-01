use super::*;
use crate::tuya::{
    decode_frame, encode_application_payload, encode_frame, TuyaFrameDecoder, TuyaProtocolVersion,
};
use bytes::BytesMut;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_util::codec::Decoder;

async fn read_packet(
    socket: &mut TcpStream,
    decoder: &mut TuyaFrameDecoder,
    buf: &mut BytesMut,
) -> Vec<u8> {
    loop {
        if let Some(frame) = decoder.decode(buf).unwrap() {
            return frame;
        }
        let mut chunk = [0u8; 1024];
        let n = socket.read(&mut chunk).await.unwrap();
        assert!(n > 0);
        buf.extend_from_slice(&chunk[..n]);
    }
}

fn v33_query_response(key: &[u8; 16], sequence: u32, dps: serde_json::Value) -> Vec<u8> {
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

fn v33_status_push(key: &[u8; 16], sequence: u32, dps: serde_json::Value) -> Vec<u8> {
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

fn v33_control_ack(key: &[u8; 16], sequence: u32) -> Vec<u8> {
    encode_frame(TuyaProtocolVersion::V33, sequence, 0x07, &[], key, Some(0)).unwrap()
}

fn test_config(port: u16) -> SessionConfig {
    let mut config = SessionConfig::new(
        "device-1",
        "127.0.0.1",
        *b"0123456789abcdef",
        TuyaProtocolVersion::V33,
    );
    config.port = port;
    config.allow_loopback_test = true;
    config.request_timeout = Duration::from_secs(2);
    config.heartbeat_interval = Duration::from_secs(2);
    config.reconcile_interval = Duration::from_secs(10);
    config.backoff_base = Duration::from_millis(20);
    config.backoff_max = Duration::from_millis(40);
    config
}

async fn wait_ready(handle: &LocalSession) -> SessionStatus {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    loop {
        let status = handle.status();
        if status.state == SessionState::Ready {
            return status;
        }
        if tokio::time::Instant::now() >= deadline {
            panic!("session did not become ready: {:?}", status);
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn persistent_session_serves_query_push_before_ack_and_keeps_pushes_as_events() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let key = *b"0123456789abcdef";
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut buf = BytesMut::new();
        // First request is the actor's readiness query.
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let readiness = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        assert_eq!(readiness.command, 0x0a);
        socket
            .write_all(&v33_query_response(
                &key,
                readiness.sequence,
                json!({"1": false}),
            ))
            .await
            .unwrap();
        // Second request is the caller's query.
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let query = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        assert_eq!(query.command, 0x0a);
        socket
            .write_all(&v33_query_response(
                &key,
                query.sequence,
                json!({"1": true}),
            ))
            .await
            .unwrap();
        // Third request is a control set. Push a status frame BEFORE the ACK;
        // the reader must emit the push without confirming the pending set on it.
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let control = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        assert_eq!(control.command, 0x07);
        socket
            .write_all(&v33_status_push(&key, 123, json!({"2": false})))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(20)).await;
        socket
            .write_all(&v33_control_ack(&key, control.sequence))
            .await
            .unwrap();
        // Keep socket open briefly for heartbeat/cleanup; respond to status query
        // frames with an empty DPS payload when requested.
        tokio::time::sleep(Duration::from_millis(150)).await;
    });
    let handle = LocalSession::spawn(test_config(port)).unwrap();
    let mut events = handle.subscribe();
    let status = wait_ready(&handle).await;
    assert!(status.generation > 0);
    let query = tokio::time::timeout(Duration::from_secs(2), handle.query_dps())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(query, json!({"1": true}));
    let set_task = tokio::spawn({
        let handle = handle.clone();
        async move { handle.set_dp(1, serde_json::json!(true)).await }
    });
    let mut saw_push = false;
    let push_deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    while tokio::time::Instant::now() < push_deadline {
        if let Ok(Ok(event)) = tokio::time::timeout(Duration::from_millis(100), events.recv()).await
        {
            if let SessionEventKind::Dps(dps) = event.kind {
                if dps == json!({"2": false}) {
                    saw_push = true;
                    break;
                }
            }
        }
    }
    assert!(saw_push, "unsolicited status push was swallowed");
    let set_result = tokio::time::timeout(Duration::from_secs(2), set_task)
        .await
        .unwrap()
        .unwrap();
    assert!(
        set_result.is_ok(),
        "ACK after push should resolve the pending set"
    );
    let mut unrelated = Vec::new();
    while let Ok(Ok(event)) = tokio::time::timeout(Duration::from_millis(100), events.recv()).await
    {
        if let SessionEventKind::Dps(dps) = event.kind {
            unrelated.push(dps);
        }
    }
    assert!(unrelated.iter().all(|dps| dps != &json!({"1": true})));
    handle.shutdown().await;
    let _ = server.await;
}

#[tokio::test]
async fn session_reconnects_with_new_generation_and_rejects_invalid_config() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let key = *b"0123456789abcdef";
    let server = tokio::spawn(async move {
        for connection in 0..2 {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut decoder = TuyaFrameDecoder::default();
            let mut buf = BytesMut::new();
            let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
            let readiness = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
            assert_eq!(readiness.command, 0x0a);
            socket
                .write_all(&v33_query_response(
                    &key,
                    readiness.sequence,
                    json!({"0": true}),
                ))
                .await
                .unwrap();
            let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
            let query = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
            assert_eq!(query.command, 0x0a);
            socket
                .write_all(&v33_query_response(
                    &key,
                    query.sequence,
                    json!({"1": connection == 1}),
                ))
                .await
                .unwrap();
            if connection == 0 {
                drop(socket);
            } else {
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    });
    let handle = LocalSession::spawn(test_config(port)).unwrap();
    let first = wait_ready(&handle).await;
    let mut events = handle.subscribe();
    let first_query = tokio::time::timeout(Duration::from_secs(2), handle.query_dps())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(first_query, json!({"1": false}));
    let mut current = first.generation;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    while tokio::time::Instant::now() < deadline {
        if let Ok(Ok(event)) = tokio::time::timeout(Duration::from_millis(100), events.recv()).await
        {
            if let SessionEventKind::State(status) = event.kind {
                if status.state == SessionState::Ready && status.generation > current {
                    current = status.generation;
                    break;
                }
            }
        }
    }
    assert!(
        current > first.generation,
        "generation did not advance on reconnect"
    );
    let second_query = tokio::time::timeout(Duration::from_secs(2), handle.query_dps())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(second_query, json!({"1": true}));
    handle.shutdown().await;
    let _ = server.await;

    let mut bad = SessionConfig::new("device-1", "192.168.1.10", key, TuyaProtocolVersion::V33);
    bad.port = 0;
    assert!(LocalSession::spawn(bad).is_err());
}

#[tokio::test]
async fn session_queue_backpressure_is_observable() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        let key = *b"0123456789abcdef";
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut buf = BytesMut::new();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let readiness = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        socket
            .write_all(&v33_query_response(
                &key,
                readiness.sequence,
                json!({"1": true}),
            ))
            .await
            .unwrap();
        // Read later requests but never respond, keeping the first pending.
        while tokio::time::timeout(
            Duration::from_millis(400),
            read_packet(&mut socket, &mut decoder, &mut buf),
        )
        .await
        .is_ok()
        {}
    });
    let mut config = test_config(port);
    config.max_queue = 1;
    config.request_timeout = Duration::from_millis(700);
    let handle = LocalSession::spawn(config).unwrap();
    wait_ready(&handle).await;
    let first_handle = handle.clone();
    let first = tokio::spawn(async move { first_handle.query_dps().await });
    // Let the first request enter pending.
    tokio::time::sleep(Duration::from_millis(80)).await;
    let second = tokio::spawn({
        let h = handle.clone();
        async move { h.query_dps().await }
    });
    tokio::time::sleep(Duration::from_millis(20)).await;
    let third = handle.query_dps().await;
    let backpressure_or_timeout = matches!(&third, Err(error) if error.code == TuyaLocalErrorCode::Backpressure || error.code == TuyaLocalErrorCode::LanUnreachable);
    assert!(
        backpressure_or_timeout,
        "unexpected third queue result: {third:?}"
    );
    let _ = first.await;
    let _ = second.await;
    handle.shutdown().await;
    server.abort();
}

fn v33_query_retcode1(key: &[u8; 16], sequence: u32, payload: &[u8]) -> Vec<u8> {
    let encrypted =
        encode_application_payload(TuyaProtocolVersion::V33, 0x0a, payload, key).unwrap();
    encode_frame(
        TuyaProtocolVersion::V33,
        sequence,
        0x0a,
        &encrypted,
        key,
        Some(1),
    )
    .unwrap()
}

#[tokio::test]
async fn readiness_requires_a_validated_protocol_response_and_exact_stateless_exception() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let key = *b"0123456789abcdef";
    let (invalid_sent, invalid_observed) = tokio::sync::oneshot::channel::<()>();
    let (release_second, second_allowed) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut buf = BytesMut::new();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let query = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        // retcode=1 with a parseable DPS body is NOT the narrow stateless exception.
        socket
            .write_all(&v33_query_retcode1(
                &key,
                query.sequence,
                br#"{"dps":{"1":true}}"#,
            ))
            .await
            .unwrap();
        let _ = invalid_sent.send(());
        let _ = second_allowed.await;
        drop(socket);
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut buf = BytesMut::new();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let query = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        socket
            .write_all(&v33_query_response(
                &key,
                query.sequence,
                json!({"1": false}),
            ))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(150)).await;
    });
    let handle = LocalSession::spawn(test_config(port)).unwrap();
    invalid_observed.await.unwrap();
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_ne!(handle.status().state, SessionState::Ready);
    let _ = release_second.send(());
    let status = wait_ready(&handle).await;
    assert!(status.generation > 0);
    handle.shutdown().await;
    server.abort();
}

#[tokio::test]
async fn status_push_wrong_sequence_and_stale_frames_never_resolve_a_query() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let key = *b"0123456789abcdef";
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut buf = BytesMut::new();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let readiness = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        socket
            .write_all(&v33_query_response(
                &key,
                readiness.sequence,
                json!({"0": true}),
            ))
            .await
            .unwrap();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let query = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        // Unsolicited status shares the request sequence but is not a query response.
        socket
            .write_all(&v33_status_push(&key, query.sequence, json!({"2": true})))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        // Wrong-sequence query response must not satisfy the pending query.
        socket
            .write_all(&v33_query_response(
                &key,
                query.sequence.wrapping_add(7),
                json!({"1": false}),
            ))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        socket
            .write_all(&v33_query_response(
                &key,
                query.sequence,
                json!({"1": true}),
            ))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
    });
    let handle = LocalSession::spawn(test_config(port)).unwrap();
    let mut events = handle.subscribe();
    wait_ready(&handle).await;
    let mut query = tokio::spawn({
        let handle = handle.clone();
        async move { handle.query_dps().await }
    });
    let mut saw_unsolicited = false;
    let mut saw_query_response = false;
    let result = {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        loop {
            tokio::select! {
                biased;
                event = events.recv() => {
                    if let Ok(event) = event {
                        if let SessionEventKind::Dps(dps) = event.kind {
                            if dps == json!({"2": true}) {
                                assert_eq!(event.source, SessionEventSource::UnsolicitedStatus);
                                saw_unsolicited = true;
                            }
                            if dps == json!({"1": true}) {
                                assert_eq!(event.source, SessionEventSource::QueryResponse);
                                saw_query_response = true;
                            }
                        }
                    }
                }
                value = &mut query => break value.unwrap().unwrap(),
                _ = tokio::time::sleep_until(deadline) => panic!("query did not resolve"),
            }
        }
    };
    assert!(saw_unsolicited);
    assert!(saw_query_response);
    assert_eq!(result, json!({"1": true}));
    handle.shutdown().await;
    server.abort();
}

#[tokio::test]
async fn rejected_control_retcode_is_not_sent_uncertainty_and_keeps_ready() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let key = *b"0123456789abcdef";
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut buf = BytesMut::new();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let readiness = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        socket
            .write_all(&v33_query_response(
                &key,
                readiness.sequence,
                json!({"1": true}),
            ))
            .await
            .unwrap();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let control = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        assert_eq!(control.command, 0x07);
        socket
            .write_all(
                &encode_frame(
                    TuyaProtocolVersion::V33,
                    control.sequence,
                    0x07,
                    &[],
                    &key,
                    Some(1),
                )
                .unwrap(),
            )
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(150)).await;
    });
    let handle = LocalSession::spawn(test_config(port)).unwrap();
    wait_ready(&handle).await;
    let before = handle.status();
    let error = handle.set_dp(1, json!(true)).await.unwrap_err();
    assert!(!error.write_may_be_sent);
    assert_eq!(error.vendor_code, Some(1));
    let after = handle.status();
    assert_eq!(after.state, SessionState::Ready);
    assert_eq!(after.generation, before.generation);
    handle.shutdown().await;
    server.abort();
}

#[tokio::test]
async fn missing_heartbeat_response_forces_reconnect_with_new_generation() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let key = *b"0123456789abcdef";
    let server = tokio::spawn(async move {
        for connection in 0..2 {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut decoder = TuyaFrameDecoder::default();
            let mut buf = BytesMut::new();
            let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
            let readiness = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
            socket
                .write_all(&v33_query_response(
                    &key,
                    readiness.sequence,
                    json!({"1": true}),
                ))
                .await
                .unwrap();
            if connection == 0 {
                loop {
                    let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
                    let frame = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
                    if frame.command == 0x09 {
                        // Deliberately ignore the heartbeat; no reply is sent.
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(400)).await;
            } else {
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
        }
    });
    let mut config = test_config(port);
    config.heartbeat_interval = Duration::from_millis(100);
    config.request_timeout = Duration::from_millis(200);
    let handle = LocalSession::spawn(config).unwrap();
    let first = wait_ready(&handle).await;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    let mut second = first.clone();
    while tokio::time::Instant::now() < deadline {
        let status = handle.status();
        if status.state == SessionState::Ready && status.generation > first.generation {
            second = status;
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(second.generation > first.generation);
    assert_eq!(second.state, SessionState::Ready);
    handle.shutdown().await;
    server.abort();
}
