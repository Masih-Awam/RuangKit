//! Bounded Tuya LAN exchange. Network targets are restricted to RFC1918/ULA
//! addresses and every read/write is deadline-bound.
use crate::tuya::{
    decode_application_payload, decode_frame, encode_application_payload, encode_frame,
    TuyaFrameDecoder, TuyaProtocolVersion, TuyaSessionNegotiator,
};
use rand::{rngs::OsRng, RngCore};
use serde_json::Value;
use std::{io, net::IpAddr, time::Duration};
use tokio::{io::AsyncWriteExt, net::TcpStream, time::timeout};
use tokio_util::codec::FramedRead;

const DEVICE_PORT: u16 = 6668;
const EXCHANGE_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_PAYLOAD: usize = 1024 * 1024;

pub fn parse_version(value: &str) -> io::Result<TuyaProtocolVersion> {
    match value.trim() {
        "3.3" => Ok(TuyaProtocolVersion::V33),
        "3.4" => Ok(TuyaProtocolVersion::V34),
        "3.5" => Ok(TuyaProtocolVersion::V35),
        _ => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "unsupported Tuya protocol version",
        )),
    }
}

pub fn validate_target(raw: &str) -> io::Result<IpAddr> {
    let ip: IpAddr = raw
        .parse()
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid Tuya device IP"))?;
    let allowed = match ip {
        IpAddr::V4(ip) => ip.is_private(),
        IpAddr::V6(ip) => ip.is_unique_local(),
    };
    if !allowed {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Tuya device IP must be RFC1918 or IPv6 ULA",
        ));
    }
    Ok(ip)
}

pub async fn query_dps(
    ip: &str,
    local_key: [u8; 16],
    version: TuyaProtocolVersion,
) -> io::Result<Value> {
    let target = validate_target(ip)?;
    let stream = timeout(EXCHANGE_TIMEOUT, TcpStream::connect((target, DEVICE_PORT)))
        .await
        .map_err(|_| timeout_error())??;
    query_on_stream(stream, local_key, version).await
}

async fn query_on_stream(
    stream: TcpStream,
    local_key: [u8; 16],
    version: TuyaProtocolVersion,
) -> io::Result<Value> {
    let mut framed = FramedRead::new(stream, TuyaFrameDecoder::default());
    let mut key = local_key;
    let mut sequence = 1u32;

    if version != TuyaProtocolVersion::V33 {
        let mut nonce = [0u8; 16];
        OsRng
            .try_fill_bytes(&mut nonce)
            .map_err(|_| io::Error::other("secure random source unavailable"))?;
        let mut negotiation = TuyaSessionNegotiator::new(version, local_key, nonce)?;
        let start = negotiation.start_payload()?;
        let start_sequence = sequence;
        send_request(&mut framed, version, sequence, 0x03, &start, &local_key).await?;
        sequence = sequence.wrapping_add(1);
        let response = receive(&mut framed).await?;
        let response = decode_frame(version, &response, &local_key, false)?;
        if response.command != 0x04
            || (version != TuyaProtocolVersion::V35 && response.sequence != start_sequence)
        {
            return Err(protocol_error("unexpected Tuya session response"));
        }
        let (finish, session_key) = negotiation.accept_response(&response.payload)?;
        send_request(&mut framed, version, sequence, 0x05, &finish, &session_key).await?;
        key = session_key;
        sequence = sequence.wrapping_add(1);
    }

    let query_sequence = sequence;
    let payload = encode_application_payload(version, 0x0a, b"{}", &key)?;
    send_request(&mut framed, version, sequence, 0x0a, &payload, &key).await?;
    let response = receive(&mut framed).await?;
    let frame = decode_frame(version, &response, &key, true)?;
    validate_response(&frame, 0x0a, query_sequence, version)?;
    let plaintext = decode_application_payload(version, frame.command, &frame.payload, &key)?;
    if plaintext.len() > MAX_PAYLOAD {
        return Err(protocol_error("Tuya DPS response exceeds limit"));
    }
    let value: Value = serde_json::from_slice(&plaintext)
        .map_err(|_| protocol_error("invalid Tuya DPS response"))?;
    Ok(value.get("dps").cloned().unwrap_or(value))
}

fn validate_response(
    frame: &crate::tuya::TuyaFrame,
    expected_command: u32,
    expected_sequence: u32,
    version: TuyaProtocolVersion,
) -> io::Result<()> {
    if frame.command != expected_command
        || frame.retcode != Some(0)
        || (version != TuyaProtocolVersion::V35 && frame.sequence != expected_sequence)
    {
        return Err(protocol_error("Tuya device response did not match request"));
    }
    Ok(())
}

async fn send_request(
    framed: &mut FramedRead<TcpStream, TuyaFrameDecoder>,
    version: TuyaProtocolVersion,
    sequence: u32,
    command: u32,
    payload: &[u8],
    key: &[u8; 16],
) -> io::Result<()> {
    let packet = encode_frame(version, sequence, command, payload, key, None)?;
    timeout(EXCHANGE_TIMEOUT, framed.get_mut().write_all(&packet))
        .await
        .map_err(|_| timeout_error())??;
    Ok(())
}

async fn receive(framed: &mut FramedRead<TcpStream, TuyaFrameDecoder>) -> io::Result<Vec<u8>> {
    timeout(
        EXCHANGE_TIMEOUT,
        futures_util::future::poll_fn(|cx| {
            use futures_util::Stream;
            std::pin::Pin::new(&mut *framed).poll_next(cx)
        }),
    )
    .await
    .map_err(|_| timeout_error())?
    .ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "Tuya device closed connection",
        )
    })?
}

fn timeout_error() -> io::Error {
    io::Error::new(io::ErrorKind::TimedOut, "Tuya device exchange timed out")
}
fn protocol_error(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

#[cfg(test)]
mod tests {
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
                    let request =
                        decode_frame(TuyaProtocolVersion::V33, &raw, &key, false).unwrap();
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
                            None,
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
                let finish = decode_frame(version, &finish_raw, &session_key, false).unwrap();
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
                assert_eq!(query.command, 0x0a);
                let payload = encode_application_payload(
                    version,
                    0x0a,
                    br#"{"dps":{"2":false}}"#,
                    &session_key,
                )
                .unwrap();
                let response_sequence = if version == TuyaProtocolVersion::V35 {
                    701
                } else {
                    query.sequence
                };
                socket
                    .write_all(
                        &encode_frame(
                            version,
                            response_sequence,
                            0x0a,
                            &payload,
                            &session_key,
                            Some(0),
                        )
                        .unwrap(),
                    )
                    .await
                    .unwrap();
            });
            let stream = TcpStream::connect(address).await.unwrap();
            let dps = query_on_stream(stream, key, version).await.unwrap();
            assert_eq!(dps, serde_json::json!({"2":false}));
            device.await.unwrap();
        }
    }
}
