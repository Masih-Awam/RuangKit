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
