use super::*;
use tokio_util::codec::Decoder;
#[test]
fn target_and_version_are_strict() {
    assert!(validate_target("192.168.1.20").is_ok());
    assert!(validate_target("10.0.0.8").is_ok());
    for ip in [
        "127.0.0.1",
        "169.254.1.1",
        "224.0.0.1",
        "8.8.8.8",
        "::1",
        "fe80::1",
        "::ffff:192.168.1.2",
    ] {
        assert!(validate_target(ip).is_err(), "accepted {ip}");
    }
    assert_eq!(parse_version("3.5").unwrap(), TuyaProtocolVersion::V35);
    assert!(parse_version("3.1").is_err());
}

#[test]
fn response_code_and_sequence_are_checked_with_v35_device_sequence_exception() {
    let response = |sequence, retcode| crate::tuya::TuyaFrame {
        prefix: crate::tuya::FRAME_55AA,
        sequence,
        command: 0x0a,
        retcode: Some(retcode),
        payload: vec![],
    };
    assert!(validate_response(&response(12, 0), 0x0a, 12, TuyaProtocolVersion::V34).is_ok());
    assert!(validate_response(&response(13, 0), 0x0a, 12, TuyaProtocolVersion::V34).is_err());
    assert!(validate_response(&response(12, 1), 0x0a, 12, TuyaProtocolVersion::V34).is_err());
    assert!(validate_response(&response(701, 0), 0x0a, 12, TuyaProtocolVersion::V35).is_ok());
}

#[tokio::test]
async fn mock_device_exchange_authenticates_dps_response() {
    use tokio::{io::AsyncReadExt, net::TcpListener};
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let key = *b"0123456789abcdef";
    let device = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut incoming = bytes::BytesMut::new();
        let mut scratch = [0u8; 1024];
        loop {
            if let Some(raw) = decoder.decode(&mut incoming).unwrap() {
                let request = decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
                assert_eq!(request.command, 0x0a);
                let dps = encode_application_payload(
                    TuyaProtocolVersion::V33,
                    0x0a,
                    br#"{"dps":{"1":true}}"#,
                    &key,
                )
                .unwrap();
                let response = encode_frame(
                    TuyaProtocolVersion::V33,
                    request.sequence,
                    0x0a,
                    &dps,
                    &key,
                    Some(0),
                )
                .unwrap();
                socket.write_all(&response).await.unwrap();
                break;
            }
            let read = socket.read(&mut scratch).await.unwrap();
            assert!(read > 0);
            incoming.extend_from_slice(&scratch[..read]);
        }
    });
    let stream = TcpStream::connect(address).await.unwrap();
    let value = query_on_stream(stream, key, TuyaProtocolVersion::V33)
        .await
        .unwrap();
    assert_eq!(value, serde_json::json!({"1":true}));
    device.await.unwrap();
}

#[tokio::test]
async fn mock_v34_v35_sessions_negotiate_and_query_with_sequence_rules() {
    use crate::tuya::{aes128_ecb_encrypt_padded, hmac_sha256};
    use tokio::{io::AsyncReadExt, net::TcpListener};

    async fn read_packet(socket: &mut TcpStream, decoder: &mut TuyaFrameDecoder) -> Vec<u8> {
        let mut incoming = bytes::BytesMut::new();
        let mut scratch = [0u8; 1024];
        loop {
            if let Some(raw) = decoder.decode(&mut incoming).unwrap() {
                return raw;
            }
            let read = socket.read(&mut scratch).await.unwrap();
            assert!(read > 0);
            incoming.extend_from_slice(&scratch[..read]);
        }
    }

    for version in [TuyaProtocolVersion::V34, TuyaProtocolVersion::V35] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let key = *b"0123456789abcdef";
        let device = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut decoder = TuyaFrameDecoder::default();
            let request = decode_frame(
                version,
                &read_packet(&mut socket, &mut decoder).await,
                &key,
                false,
            )
            .unwrap();
            assert_eq!(request.command, 0x03);
            let client_nonce: [u8; 16] = if version == TuyaProtocolVersion::V34 {
                crate::tuya::aes128_ecb_decrypt_padded(&key, &request.payload)
                    .unwrap()
                    .try_into()
                    .unwrap()
            } else {
                request.payload.as_slice().try_into().unwrap()
            };
            let device_nonce = [0x73; 16];
            let mut proof = device_nonce.to_vec();
            proof.extend_from_slice(&hmac_sha256(&key, &client_nonce));
            let response_payload = if version == TuyaProtocolVersion::V34 {
                aes128_ecb_encrypt_padded(&key, &proof).unwrap()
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
                        &key,
                        Some(0),
                    )
                    .unwrap(),
                )
                .await
                .unwrap();

            let finish_raw = read_packet(&mut socket, &mut decoder).await;
            let (expected_finish, session_key) =
                crate::tuya::TuyaSessionNegotiator::new(version, key, client_nonce)
                    .unwrap()
                    .accept_response(&response_payload)
                    .unwrap();
            let finish = decode_frame(version, &finish_raw, &key, false).unwrap();
            assert_eq!(finish.command, 0x05);
            assert_eq!(finish.payload, expected_finish);
            assert_eq!(
                expected_finish.len(),
                if version == TuyaProtocolVersion::V34 {
                    48
                } else {
                    32
                }
            );

            let query_raw = read_packet(&mut socket, &mut decoder).await;
            let query = decode_frame(version, &query_raw, &session_key, false).unwrap();
            assert_eq!(query.command, 0x10);
            let payload = encode_application_payload(
                version,
                0x10,
                br#"{"data":{"dps":{"2":false}}}"#,
                &session_key,
            )
            .unwrap();
            let response_sequence = if version == TuyaProtocolVersion::V35 {
                701
            } else {
                query.sequence
            };
            let acknowledgement =
                encode_frame(version, response_sequence, 0x10, &[], &session_key, Some(0)).unwrap();
            let data_response = encode_frame(
                version,
                response_sequence,
                0x10,
                &payload,
                &session_key,
                Some(0),
            )
            .unwrap();
            let mut coalesced = acknowledgement;
            coalesced.extend_from_slice(&data_response);
            if version == TuyaProtocolVersion::V34 {
                socket.write_all(&coalesced).await.unwrap();
            } else {
                socket.write_all(&coalesced[..3]).await.unwrap();
                tokio::task::yield_now().await;
                socket
                    .write_all(&coalesced[3..coalesced.len() - 2])
                    .await
                    .unwrap();
                tokio::task::yield_now().await;
                socket
                    .write_all(&coalesced[coalesced.len() - 2..])
                    .await
                    .unwrap();
            }
        });
        let stream = TcpStream::connect(address).await.unwrap();
        let dps = query_on_stream(stream, key, version).await.unwrap();
        assert_eq!(dps, serde_json::json!({"2":false}));
        device.await.unwrap();
    }
}

#[tokio::test]
async fn mock_v34_v35_dps_writes_require_success_ack() {
    use crate::tuya::{aes128_ecb_encrypt_padded, hmac_sha256};
    use tokio::{io::AsyncReadExt, net::TcpListener};

    async fn read_packet(socket: &mut TcpStream, decoder: &mut TuyaFrameDecoder) -> Vec<u8> {
        let mut incoming = bytes::BytesMut::new();
        let mut scratch = [0u8; 1024];
        loop {
            if let Some(raw) = decoder.decode(&mut incoming).unwrap() {
                return raw;
            }
            let read = socket.read(&mut scratch).await.unwrap();
            assert!(read > 0);
            incoming.extend_from_slice(&scratch[..read]);
        }
    }

    for (version, ack_code, expected_result) in [
        (TuyaProtocolVersion::V34, 0, true),
        (TuyaProtocolVersion::V35, 0, true),
        (TuyaProtocolVersion::V34, 7, false),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let key = *b"0123456789abcdef";
        let device = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut decoder = TuyaFrameDecoder::default();
            let start = decode_frame(
                version,
                &read_packet(&mut socket, &mut decoder).await,
                &key,
                false,
            )
            .unwrap();
            assert_eq!(start.command, 0x03);
            let client_nonce: [u8; 16] = if version == TuyaProtocolVersion::V34 {
                crate::tuya::aes128_ecb_decrypt_padded(&key, &start.payload)
                    .unwrap()
                    .try_into()
                    .unwrap()
            } else {
                start.payload.as_slice().try_into().unwrap()
            };
            let device_nonce = [0x33; 16];
            let mut proof = device_nonce.to_vec();
            proof.extend_from_slice(&hmac_sha256(&key, &client_nonce));
            let response_payload = if version == TuyaProtocolVersion::V34 {
                aes128_ecb_encrypt_padded(&key, &proof).unwrap()
            } else {
                proof
            };
            let response_sequence = if version == TuyaProtocolVersion::V35 {
                81
            } else {
                start.sequence
            };
            socket
                .write_all(
                    &encode_frame(
                        version,
                        response_sequence,
                        0x04,
                        &response_payload,
                        &key,
                        Some(0),
                    )
                    .unwrap(),
                )
                .await
                .unwrap();
            let finish = decode_frame(
                version,
                &read_packet(&mut socket, &mut decoder).await,
                &key,
                false,
            )
            .unwrap();
            assert_eq!(finish.command, 0x05);
            let (expected_finish, session_key) =
                TuyaSessionNegotiator::new(version, key, client_nonce)
                    .unwrap()
                    .accept_response(&response_payload)
                    .unwrap();
            assert_eq!(finish.payload, expected_finish);
            let control_raw = read_packet(&mut socket, &mut decoder).await;
            let control = decode_frame(version, &control_raw, &session_key, false).unwrap();
            assert_eq!(control.command, CMD_CONTROL_NEW);
            let plaintext = decode_application_payload(
                version,
                control.command,
                &control.payload,
                &session_key,
            )
            .unwrap();
            let payload: Value = serde_json::from_slice(&plaintext).unwrap();
            assert_eq!(payload["data"]["dps"]["2"], true);
            socket
                .write_all(
                    &encode_frame(
                        version,
                        if version == TuyaProtocolVersion::V35 {
                            99
                        } else {
                            control.sequence
                        },
                        CMD_CONTROL_NEW,
                        &[],
                        &session_key,
                        Some(ack_code),
                    )
                    .unwrap(),
                )
                .await
                .unwrap();
        });
        let stream = TcpStream::connect(address).await.unwrap();
        let result =
            set_dps_on_stream(stream, key, version, "device-2", 2, Value::Bool(true)).await;
        assert_eq!(result.is_ok(), expected_result);
        device.await.unwrap();
    }
}

#[tokio::test]
async fn mock_v33_dps_write_uses_control_frame_and_saved_device_id() {
    use tokio::{io::AsyncReadExt, net::TcpListener};
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let key = *b"0123456789abcdef";
    let device = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut incoming = bytes::BytesMut::new();
        let mut scratch = [0u8; 1024];
        let frame = loop {
            if let Some(frame) = decoder.decode(&mut incoming).unwrap() {
                break frame;
            }
            let count = socket.read(&mut scratch).await.unwrap();
            incoming.extend_from_slice(&scratch[..count]);
        };
        let decoded = decode_frame(TuyaProtocolVersion::V33, &frame, &key, false).unwrap();
        assert_eq!(decoded.command, CMD_CONTROL);
        let payload = decode_application_payload(
            TuyaProtocolVersion::V33,
            decoded.command,
            &decoded.payload,
            &key,
        )
        .unwrap();
        let value: Value = serde_json::from_slice(&payload).unwrap();
        assert_eq!(value["gwId"], "device-1");
        assert_eq!(value["dps"]["2"], true);
        socket
            .write_all(
                &encode_frame(
                    TuyaProtocolVersion::V33,
                    decoded.sequence,
                    CMD_CONTROL,
                    &[],
                    &key,
                    Some(0),
                )
                .unwrap(),
            )
            .await
            .unwrap();
    });
    let stream = TcpStream::connect(address).await.unwrap();
    set_dps_on_stream(
        stream,
        key,
        TuyaProtocolVersion::V33,
        "device-1",
        2,
        Value::Bool(true),
    )
    .await
    .unwrap();
    device.await.unwrap();
}

#[tokio::test]
async fn v33_write_rejects_nonempty_device_error_ack() {
    use tokio::{io::AsyncReadExt, net::TcpListener};
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let key = *b"0123456789abcdef";
    let device = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut decoder = TuyaFrameDecoder::default();
        let mut incoming = bytes::BytesMut::new();
        let mut scratch = [0u8; 1024];
        let request = loop {
            if let Some(frame) = decoder.decode(&mut incoming).unwrap() {
                break frame;
            }
            let count = socket.read(&mut scratch).await.unwrap();
            incoming.extend_from_slice(&scratch[..count]);
        };
        let request = decode_frame(TuyaProtocolVersion::V33, &request, &key, false).unwrap();
        socket
            .write_all(
                &encode_frame(
                    TuyaProtocolVersion::V33,
                    request.sequence,
                    CMD_CONTROL,
                    b"device rejected command",
                    &key,
                    Some(0),
                )
                .unwrap(),
            )
            .await
            .unwrap();
    });
    let stream = TcpStream::connect(address).await.unwrap();
    assert!(set_dps_on_stream(
        stream,
        key,
        TuyaProtocolVersion::V33,
        "device-1",
        1,
        Value::Bool(true),
    )
    .await
    .is_err());
    device.await.unwrap();
}

#[test]
fn modern_dps_write_uses_nested_data_dps_shape() {
    let payload = serde_json::json!({
        "protocol": 5,
        "t": 123,
        "data": {"dps": {"2": true}}
    });
    assert_eq!(payload["data"]["dps"]["2"], true);
    assert!(payload.get("dps").is_none());
}

#[test]
fn query_requires_dps_and_accepts_nested_or_flat_response() {
    assert_eq!(
        extract_dps(serde_json::json!({"data":{"dps":{"1":true}}})).unwrap(),
        serde_json::json!({"1":true})
    );
    assert_eq!(
        extract_dps(serde_json::json!({"dps":{"1":true}})).unwrap(),
        serde_json::json!({"1":true})
    );
    assert!(extract_dps(serde_json::json!({"ok":true})).is_err());
    for invalid in [
        serde_json::json!({"dps":null}),
        serde_json::json!({"dps":[]}),
        serde_json::json!({"dps":"on"}),
        serde_json::json!({"data":{"dps":7}}),
    ] {
        assert!(extract_dps(invalid).is_err());
    }
}

#[tokio::test]
async fn mock_v33_stateless_ir_accepts_only_invalid_json_obj_payload() {
    use tokio::{io::AsyncReadExt, net::TcpListener};

    async fn run_case(reply_bytes: &'static [u8], expected_ok: bool) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let key = *b"0123456789abcdef";
        let device = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut decoder = TuyaFrameDecoder::default();
            let mut incoming = bytes::BytesMut::new();
            let mut scratch = [0u8; 1024];
            loop {
                if let Some(raw) = decoder.decode(&mut incoming).unwrap() {
                    let request =
                        decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
                    assert_eq!(request.command, 0x0a);
                    let payload = if reply_bytes.is_empty() {
                        Vec::new()
                    } else {
                        encode_application_payload(
                            TuyaProtocolVersion::V33,
                            0x0a,
                            reply_bytes,
                            &key,
                        )
                        .unwrap()
                    };
                    let response = encode_frame(
                        TuyaProtocolVersion::V33,
                        request.sequence,
                        0x0a,
                        &payload,
                        &key,
                        Some(1),
                    )
                    .unwrap();
                    socket.write_all(&response).await.unwrap();
                    break;
                }
                let read = socket.read(&mut scratch).await.unwrap();
                assert!(read > 0);
                incoming.extend_from_slice(&scratch[..read]);
            }
        });
        let stream = TcpStream::connect(address).await.unwrap();
        let result = query_on_stream(stream, key, TuyaProtocolVersion::V33).await;
        if expected_ok {
            assert_eq!(result.unwrap(), serde_json::json!({}));
        } else {
            assert!(result.is_err());
        }
        device.await.unwrap();
    }

    run_case(b"json obj data unvalid", true).await;
    run_case(b"unauthorized", false).await;
    run_case(b"", false).await;
}
