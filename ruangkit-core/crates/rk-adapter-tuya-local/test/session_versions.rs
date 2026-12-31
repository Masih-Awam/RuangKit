use super::*;
use crate::tuya::{
    aes128_ecb_decrypt_padded, aes128_ecb_encrypt_padded, decode_frame, encode_application_payload,
    encode_frame, hmac_sha256, TuyaFrameDecoder, TuyaProtocolVersion, TuyaSessionNegotiator,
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

async fn serve_handshake(
    socket: &mut TcpStream,
    decoder: &mut TuyaFrameDecoder,
    buf: &mut BytesMut,
    version: TuyaProtocolVersion,
    key: &[u8; 16],
) -> [u8; 16] {
    let request = decode_frame(
        version,
        &read_packet(socket, decoder, buf).await,
        key,
        false,
    )
    .unwrap();
    assert_eq!(request.command, 0x03);
    let client_nonce: [u8; 16] = if version == TuyaProtocolVersion::V34 {
        aes128_ecb_decrypt_padded(key, &request.payload)
            .unwrap()
            .try_into()
            .unwrap()
    } else {
        request.payload.as_slice().try_into().unwrap()
    };
    let device_nonce = [0x73u8; 16];
    let mut proof = device_nonce.to_vec();
    proof.extend_from_slice(&hmac_sha256(key, &client_nonce));
    let response_payload = if version == TuyaProtocolVersion::V34 {
        aes128_ecb_encrypt_padded(key, &proof).unwrap()
    } else {
        proof
    };
    let response_sequence = if version == TuyaProtocolVersion::V35 {
        91
    } else {
        request.sequence
    };
    socket
        .write_all(
            &encode_frame(
                version,
                response_sequence,
                0x04,
                &response_payload,
                key,
                Some(0),
            )
            .unwrap(),
        )
        .await
        .unwrap();
    let finish = decode_frame(
        version,
        &read_packet(socket, decoder, buf).await,
        key,
        false,
    )
    .unwrap();
    let (expected_finish, session_key) = TuyaSessionNegotiator::new(version, *key, client_nonce)
        .unwrap()
        .accept_response(&response_payload)
        .unwrap();
    assert_eq!(finish.command, 0x05);
    assert_eq!(finish.payload, expected_finish);
    session_key
}

fn query_frame(
    version: TuyaProtocolVersion,
    key: &[u8; 16],
    sequence: u32,
    dps: serde_json::Value,
) -> Vec<u8> {
    let payload = encode_application_payload(
        version,
        0x10,
        serde_json::to_string(&json!({"data": {"dps": dps}}))
            .unwrap()
            .as_bytes(),
        key,
    )
    .unwrap();
    encode_frame(version, sequence, 0x10, &payload, key, Some(0)).unwrap()
}

fn push_frame(
    version: TuyaProtocolVersion,
    key: &[u8; 16],
    sequence: u32,
    dps: serde_json::Value,
) -> Vec<u8> {
    let payload = encode_application_payload(
        version,
        0x08,
        serde_json::to_string(&json!({"dps": dps}))
            .unwrap()
            .as_bytes(),
        key,
    )
    .unwrap();
    encode_frame(version, sequence, 0x08, &payload, key, Some(0)).unwrap()
}

#[tokio::test]
async fn v34_and_v35_actor_handshake_readiness_coalesced_frames_and_fenced_write() {
    for version in [TuyaProtocolVersion::V34, TuyaProtocolVersion::V35] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let key = *b"0123456789abcdef";
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut decoder = TuyaFrameDecoder::default();
            let mut buf = BytesMut::new();
            let session_key =
                serve_handshake(&mut socket, &mut decoder, &mut buf, version, &key).await;
            // Readiness query; split coalesced frame bytes for fragmentation coverage.
            let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
            let query = decode_frame(version, &raw, &session_key, false).unwrap();
            assert_eq!(query.command, 0x10);
            let seq = if version == TuyaProtocolVersion::V35 {
                701
            } else {
                query.sequence
            };
            let response = query_frame(version, &session_key, seq, json!({"1": true}));
            if version == TuyaProtocolVersion::V35 {
                socket.write_all(&response[..3]).await.unwrap();
                tokio::task::yield_now().await;
                socket
                    .write_all(&response[3..response.len() - 2])
                    .await
                    .unwrap();
                tokio::task::yield_now().await;
                socket
                    .write_all(&response[response.len() - 2..])
                    .await
                    .unwrap();
            } else {
                socket.write_all(&response).await.unwrap();
            }
            // Second query coalesced with an unsolicited push frame in one write.
            let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
            let query = decode_frame(version, &raw, &session_key, false).unwrap();
            let seq = if version == TuyaProtocolVersion::V35 {
                702
            } else {
                query.sequence
            };
            let mut coalesced = push_frame(version, &session_key, 41, json!({"2": true}));
            coalesced.extend_from_slice(&query_frame(
                version,
                &session_key,
                seq,
                json!({"1": false}),
            ));
            socket.write_all(&coalesced).await.unwrap();
            // Fenced control write ACK.
            let raw = read_packet(&mut socket, &mut decoder, &mut buf).await;
            let control = decode_frame(version, &raw, &session_key, false).unwrap();
            assert_eq!(control.command, 0x0d);
            let seq = if version == TuyaProtocolVersion::V35 {
                903
            } else {
                control.sequence
            };
            socket
                .write_all(&encode_frame(version, seq, 0x0d, &[], &session_key, Some(0)).unwrap())
                .await
                .unwrap();
            tokio::time::sleep(Duration::from_millis(120)).await;
        });
        let mut config = SessionConfig::new("device-secure", "127.0.0.1", key, version);
        config.port = port;
        config.allow_loopback_test = true;
        config.request_timeout = Duration::from_secs(2);
        config.heartbeat_interval = Duration::from_secs(10);
        config.reconcile_interval = Duration::from_secs(20);
        config.backoff_base = Duration::from_millis(20);
        config.backoff_max = Duration::from_millis(40);
        let handle = LocalSession::spawn(config).unwrap();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
        let status = loop {
            let status = handle.status();
            if status.state == SessionState::Ready {
                break status;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "session not ready: {status:?}"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        };
        let query = tokio::time::timeout(Duration::from_secs(2), handle.query_dps())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(query, json!({"1": false}));
        let receipt = tokio::time::timeout(
            Duration::from_secs(2),
            handle.set_dp_fenced(
                1,
                json!(true),
                SetDpOptions {
                    expected_generation: Some(status.generation),
                    deadline: Some(tokio::time::Instant::now() + Duration::from_secs(1)),
                    cancel: None,
                },
            ),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(receipt.generation, status.generation);
        assert!(receipt.boundary_sequence > 0);
        handle.shutdown().await;
        let _ = server.await;
    }
}

#[tokio::test]
async fn v34_and_v35_heartbeat_timeout_reconnects_with_new_generation_and_liveness() {
    for version in [TuyaProtocolVersion::V34, TuyaProtocolVersion::V35] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let key = *b"0123456789abcdef";
        let server = tokio::spawn(async move {
            let (mut first, _) = listener.accept().await.unwrap();
            let mut decoder = TuyaFrameDecoder::default();
            let mut buf = BytesMut::new();
            let key1 = serve_handshake(&mut first, &mut decoder, &mut buf, version, &key).await;
            let raw = read_packet(&mut first, &mut decoder, &mut buf).await;
            let query = decode_frame(version, &raw, &key1, false).unwrap();
            let seq = if version == TuyaProtocolVersion::V35 {
                701
            } else {
                query.sequence
            };
            first
                .write_all(&query_frame(version, &key1, seq, json!({"1": true})))
                .await
                .unwrap();
            let raw = read_packet(&mut first, &mut decoder, &mut buf).await;
            let heartbeat = decode_frame(version, &raw, &key1, false).unwrap();
            assert_eq!(heartbeat.command, 0x09);
            // Keep the first connection open without acknowledging the
            // heartbeat so the actor hits its heartbeat deadline and reconnects.
            let (mut second, _) = listener.accept().await.unwrap();
            let mut decoder2 = TuyaFrameDecoder::default();
            let mut buf2 = BytesMut::new();
            let key2 = serve_handshake(&mut second, &mut decoder2, &mut buf2, version, &key).await;
            let raw = read_packet(&mut second, &mut decoder2, &mut buf2).await;
            let query = decode_frame(version, &raw, &key2, false).unwrap();
            let seq = if version == TuyaProtocolVersion::V35 {
                702
            } else {
                query.sequence
            };
            second
                .write_all(&query_frame(version, &key2, seq, json!({"1": true})))
                .await
                .unwrap();
            let raw = read_packet(&mut second, &mut decoder2, &mut buf2).await;
            let heartbeat = decode_frame(version, &raw, &key2, false).unwrap();
            assert_eq!(heartbeat.command, 0x09);
            let heartbeat_seq = if version == TuyaProtocolVersion::V35 {
                801
            } else {
                heartbeat.sequence
            };
            second
                .write_all(
                    &encode_frame(version, heartbeat_seq, 0x09, &[], &key2, Some(0)).unwrap(),
                )
                .await
                .unwrap();
            let raw = read_packet(&mut second, &mut decoder2, &mut buf2).await;
            let follow_up = decode_frame(version, &raw, &key2, false).unwrap();
            assert_eq!(follow_up.command, 0x10);
            let response_seq = if version == TuyaProtocolVersion::V35 {
                703
            } else {
                follow_up.sequence
            };
            second
                .write_all(&query_frame(
                    version,
                    &key2,
                    response_seq,
                    json!({"1": true}),
                ))
                .await
                .unwrap();
            drop(first);
            tokio::time::sleep(Duration::from_millis(100)).await;
        });
        let mut config = SessionConfig::new("device-heartbeat", "127.0.0.1", key, version);
        config.port = port;
        config.allow_loopback_test = true;
        config.request_timeout = Duration::from_millis(250);
        config.heartbeat_interval = Duration::from_millis(60);
        config.reconcile_interval = Duration::from_secs(30);
        config.backoff_base = Duration::from_millis(20);
        config.backoff_max = Duration::from_millis(40);
        let handle = LocalSession::spawn(config).unwrap();
        let mut events = handle.subscribe();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        let first_generation = loop {
            let status = handle.status();
            if status.state == SessionState::Ready {
                break status.generation;
            }
            assert!(
                tokio::time::Instant::now() < deadline,
                "initial session not ready: {status:?}"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        };
        let mut saw_heartbeat_timeout = false;
        let mut saw_reconnected_liveness = false;
        while tokio::time::Instant::now() < deadline {
            let status = handle.status();
            if saw_heartbeat_timeout
                && saw_reconnected_liveness
                && status.state == SessionState::Ready
                && status.generation > first_generation
            {
                break;
            }
            let Ok(Ok(event)) = tokio::time::timeout_at(deadline, events.recv()).await else {
                break;
            };
            match event.kind {
                SessionEventKind::State(state)
                    if state.last_error_code.as_deref() == Some("TUYA_HEARTBEAT_TIMEOUT") =>
                {
                    assert_eq!(state.generation, first_generation);
                    saw_heartbeat_timeout = true;
                }
                SessionEventKind::Liveness if event.generation > first_generation => {
                    saw_reconnected_liveness = true;
                }
                _ => {}
            }
        }
        assert!(saw_heartbeat_timeout, "expected heartbeat timeout state");
        assert!(
            saw_reconnected_liveness,
            "expected liveness on reconnected generation"
        );
        let status = handle.status();
        assert_eq!(status.state, SessionState::Ready);
        assert!(status.generation > first_generation);
        let query = tokio::time::timeout(Duration::from_secs(2), handle.query_dps())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(query, json!({"1": true}));
        handle.shutdown().await;
        let _ = server.await;
    }
}
