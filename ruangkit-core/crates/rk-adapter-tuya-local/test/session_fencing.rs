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

fn query_response(key: &[u8; 16], sequence: u32, dps: serde_json::Value) -> Vec<u8> {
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

fn status_push(key: &[u8; 16], sequence: u32, dps: serde_json::Value) -> Vec<u8> {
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

fn config(port: u16) -> SessionConfig {
    let mut config = SessionConfig::new(
        "device-fence",
        "127.0.0.1",
        *b"0123456789abcdef",
        TuyaProtocolVersion::V33,
    );
    config.port = port;
    config.allow_loopback_test = true;
    config.request_timeout = Duration::from_secs(2);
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
            panic!("session did not become ready: {status:?}");
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test]
async fn actor_send_boundary_separates_pre_send_and_immediate_post_send_pushes() {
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
            .write_all(&query_response(
                &key,
                readiness.sequence,
                json!({"0": true}),
            ))
            .await
            .unwrap();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let query = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        // Stale DP202 pushed after the caller subscribed but before study send.
        socket
            .write_all(&status_push(&key, 41, json!({"202": "old-before-send"})))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(60)).await;
        socket
            .write_all(&query_response(&key, query.sequence, json!({"1": true})))
            .await
            .unwrap();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let control = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        assert_eq!(control.command, 0x07);
        // Immediate fresh push before the ACK frame must be preserved after boundary.
        socket
            .write_all(&status_push(&key, 42, json!({"202": "fresh-after-send"})))
            .await
            .unwrap();
        socket
            .write_all(&control_ack(&key, control.sequence))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(120)).await;
    });
    let handle = LocalSession::spawn(config(port)).unwrap();
    let status = wait_ready(&handle).await;
    let mut events = handle.subscribe();
    let query = tokio::spawn({
        let handle = handle.clone();
        async move { handle.query_dps().await }
    });
    tokio::time::sleep(Duration::from_millis(30)).await;
    let set = tokio::spawn({
        let handle = handle.clone();
        async move {
            handle
                .set_dp_fenced(
                    201,
                    json!("arm"),
                    SetDpOptions {
                        expected_generation: Some(status.generation),
                        deadline: Some(tokio::time::Instant::now() + Duration::from_secs(1)),
                        cancel: None,
                    },
                )
                .await
        }
    });
    let _ = query.await.unwrap().unwrap();
    let receipt = set.await.unwrap().unwrap();
    assert_eq!(receipt.generation, status.generation);
    let mut old_seq = None;
    let mut boundary_seq = None;
    let mut fresh_seq = None;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(1);
    while tokio::time::Instant::now() < deadline
        && (old_seq.is_none() || boundary_seq.is_none() || fresh_seq.is_none())
    {
        if let Ok(Ok(event)) = tokio::time::timeout(Duration::from_millis(50), events.recv()).await
        {
            match event.kind {
                SessionEventKind::SendBoundary { .. } => boundary_seq = Some(event.sequence),
                SessionEventKind::Dps(dps) => {
                    if dps.get("202") == Some(&json!("old-before-send")) {
                        old_seq = Some(event.sequence);
                    }
                    if dps.get("202") == Some(&json!("fresh-after-send")) {
                        fresh_seq = Some(event.sequence);
                    }
                }
                _ => {}
            }
        }
    }
    let old_seq = old_seq.expect("old push event");
    let boundary_seq = boundary_seq.expect("send boundary event");
    let fresh_seq = fresh_seq.expect("fresh push event");
    assert_eq!(boundary_seq, receipt.boundary_sequence);
    assert!(
        old_seq < boundary_seq,
        "pre-send push must precede boundary"
    );
    assert!(
        fresh_seq > boundary_seq,
        "post-send immediate push must follow boundary"
    );
    handle.shutdown().await;
    server.abort();
}

#[tokio::test]
async fn stale_expired_and_cancelled_queued_writes_are_not_sent() {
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
            .write_all(&query_response(
                &key,
                readiness.sequence,
                json!({"0": true}),
            ))
            .await
            .unwrap();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let control = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        assert_eq!(control.command, 0x07);
        socket
            .write_all(&control_ack(&key, control.sequence))
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(80)).await;
        // No further packet may arrive for rejected queued writes.
        let extra = tokio::time::timeout(
            Duration::from_millis(120),
            read_packet(&mut socket, &mut decoder, &mut buf),
        )
        .await;
        assert!(extra.is_err(), "rejected writes must not be transmitted");
    });
    let handle = LocalSession::spawn(config(port)).unwrap();
    let status = wait_ready(&handle).await;
    let stale = handle
        .set_dp_fenced(
            201,
            json!("stale"),
            SetDpOptions {
                expected_generation: Some(status.generation.wrapping_sub(1)),
                deadline: None,
                cancel: None,
            },
        )
        .await
        .unwrap_err();
    assert!(!stale.write_may_be_sent);
    let cancel = tokio_util::sync::CancellationToken::new();
    cancel.cancel();
    let cancelled = handle
        .set_dp_fenced(
            201,
            json!("cancelled"),
            SetDpOptions {
                expected_generation: Some(status.generation),
                deadline: None,
                cancel: Some(cancel),
            },
        )
        .await
        .unwrap_err();
    assert!(!cancelled.write_may_be_sent);
    let expired = handle
        .set_dp_fenced(
            201,
            json!("expired"),
            SetDpOptions {
                expected_generation: Some(status.generation),
                deadline: Some(tokio::time::Instant::now() - Duration::from_millis(1)),
                cancel: None,
            },
        )
        .await
        .unwrap_err();
    assert!(!expired.write_may_be_sent);
    let receipt = handle
        .set_dp_fenced(
            201,
            json!("ok"),
            SetDpOptions {
                expected_generation: Some(status.generation),
                deadline: Some(tokio::time::Instant::now() + Duration::from_secs(1)),
                cancel: None,
            },
        )
        .await
        .unwrap();
    assert_eq!(receipt.generation, status.generation);
    handle.shutdown().await;
    let _ = server.await;
}

#[tokio::test]
async fn fenced_write_queued_across_reconnect_is_rejected_on_new_generation() {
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
            .write_all(&query_response(
                &key,
                readiness.sequence,
                json!({"0": true}),
            ))
            .await
            .unwrap();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let query = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        assert_eq!(query.command, 0x0a);
        // Drop while query pending; queued control must not transmit on reconnect.
        drop(socket);
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut buf = BytesMut::new();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let readiness = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        socket
            .write_all(&query_response(
                &key,
                readiness.sequence,
                json!({"0": true}),
            ))
            .await
            .unwrap();
        let extra = tokio::time::timeout(
            Duration::from_millis(200),
            read_packet(&mut socket, &mut decoder, &mut buf),
        )
        .await;
        assert!(
            extra.is_err(),
            "queued stale-generation write crossed reconnect"
        );
    });
    let handle = LocalSession::spawn(config(port)).unwrap();
    let status = wait_ready(&handle).await;
    let query = tokio::spawn({
        let handle = handle.clone();
        async move { handle.query_dps().await }
    });
    tokio::time::sleep(Duration::from_millis(25)).await;
    let queued = tokio::spawn({
        let handle = handle.clone();
        async move {
            handle
                .set_dp_fenced(
                    201,
                    json!("cross-generation"),
                    SetDpOptions {
                        expected_generation: Some(status.generation),
                        deadline: Some(tokio::time::Instant::now() + Duration::from_secs(1)),
                        cancel: None,
                    },
                )
                .await
        }
    });
    let _ = query.await.unwrap();
    let error = queued.await.unwrap().unwrap_err();
    assert!(!error.write_may_be_sent);
    assert_eq!(error.code, TuyaLocalErrorCode::SessionBusy);
    handle.shutdown().await;
    let _ = server.await;

    let mut bad = SessionConfig::new(
        "device-fence",
        "192.168.1.10",
        key,
        TuyaProtocolVersion::V33,
    );
    bad.port = 0;
    assert!(LocalSession::spawn(bad).is_err());
}

#[tokio::test]
async fn in_flight_cancel_returns_uncertain_and_closes_stream_without_replay() {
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
            .write_all(&query_response(
                &key,
                readiness.sequence,
                json!({"0": true}),
            ))
            .await
            .unwrap();
        let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
        let control = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
        assert_eq!(control.command, 0x07);
        // Never ACK; wait for the actor to close the contaminated stream.
        let mut chunk = [0u8; 1];
        let _ = tokio::time::timeout(Duration::from_secs(2), socket.read(&mut chunk)).await;
    });
    let handle = LocalSession::spawn(config(port)).unwrap();
    let status = wait_ready(&handle).await;
    let cancel = tokio_util::sync::CancellationToken::new();
    let task = {
        let handle = handle.clone();
        let cancel = cancel.clone();
        tokio::spawn(async move {
            handle
                .set_dp_fenced(
                    201,
                    json!("arm"),
                    SetDpOptions {
                        expected_generation: Some(status.generation),
                        deadline: Some(tokio::time::Instant::now() + Duration::from_secs(5)),
                        cancel: Some(cancel),
                    },
                )
                .await
        })
    };
    tokio::time::sleep(Duration::from_millis(80)).await;
    cancel.cancel();
    let error = tokio::time::timeout(Duration::from_secs(1), task)
        .await
        .expect("cancel should resolve promptly")
        .unwrap()
        .unwrap_err();
    assert!(error.write_may_be_sent);
    assert_eq!(error.code, TuyaLocalErrorCode::Cancelled);
    handle.shutdown().await;
    let _ = server.await;
}
