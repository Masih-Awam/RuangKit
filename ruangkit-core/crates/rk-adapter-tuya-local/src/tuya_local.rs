//! Bounded Tuya LAN exchange. Network targets are restricted to RFC1918/ULA
//! addresses and every read/write is deadline-bound.
use crate::tuya::{
    decode_application_payload, decode_frame, encode_application_payload, encode_frame,
    TuyaFrameDecoder, TuyaProtocolVersion, TuyaSessionNegotiator,
};
use rand::{rngs::SysRng, TryRng};
use serde_json::Value;
use std::{io, net::IpAddr, time::Duration};
use tokio::{io::AsyncWriteExt, net::TcpStream, time::timeout};
use tokio_util::codec::FramedRead;

const DEVICE_PORT: u16 = 6668;
const EXCHANGE_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_PAYLOAD: usize = 1024 * 1024;
const CMD_CONTROL: u32 = 0x07;
const CMD_CONTROL_NEW: u32 = 0x0d;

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

/// Typed probe/query variant with an explicit port and loopback test seam.
/// Production API callers use the default port 6668 with loopback disabled.
pub async fn query_dps_with_options(
    ip: &str,
    port: u16,
    allow_loopback_test: bool,
    local_key: [u8; 16],
    version: TuyaProtocolVersion,
) -> Result<Value, crate::error::TuyaLocalError> {
    let target: IpAddr = ip.parse().map_err(|_| {
        crate::error::TuyaLocalError::new(
            crate::error::TuyaLocalErrorCode::InvalidRequest,
            "validate_target",
            "invalid Tuya device IP",
        )
    })?;
    let loopback = allow_loopback_test && target.is_loopback();
    if !loopback {
        validate_target(ip).map_err(|error| {
            crate::error::TuyaLocalError::new(
                crate::error::TuyaLocalErrorCode::InvalidRequest,
                "validate_target",
                error.to_string(),
            )
        })?;
    }
    if port == 0 {
        return Err(crate::error::TuyaLocalError::new(
            crate::error::TuyaLocalErrorCode::InvalidRequest,
            "validate_target",
            "invalid Tuya device port",
        ));
    }
    let stream = timeout(EXCHANGE_TIMEOUT, TcpStream::connect((target, port)))
        .await
        .map_err(|_| {
            crate::error::TuyaLocalError::new(
                crate::error::TuyaLocalErrorCode::LanTimeout,
                "tcp_connect",
                "Tuya device connection timed out",
            )
        })?
        .map_err(|error| {
            let code = if error.kind() == io::ErrorKind::TimedOut {
                crate::error::TuyaLocalErrorCode::LanTimeout
            } else {
                crate::error::TuyaLocalErrorCode::LanUnreachable
            };
            crate::error::TuyaLocalError::new(code, "tcp_connect", error.to_string())
        })?;
    query_on_stream(stream, local_key, version)
        .await
        .map_err(|error| {
            if error.kind() == io::ErrorKind::TimedOut {
                crate::error::TuyaLocalError::new(
                    crate::error::TuyaLocalErrorCode::LanTimeout,
                    "query",
                    error.to_string(),
                )
            } else if error.kind() == io::ErrorKind::InvalidData {
                crate::error::TuyaLocalError::new(
                    crate::error::TuyaLocalErrorCode::HandshakeFailed,
                    "handshake_or_response",
                    error.to_string(),
                )
            } else {
                crate::error::TuyaLocalError::new(
                    crate::error::TuyaLocalErrorCode::LanUnreachable,
                    "query",
                    error.to_string(),
                )
            }
        })
}

pub async fn set_dps(
    ip: &str,
    local_key: [u8; 16],
    version: TuyaProtocolVersion,
    device_id: &str,
    dp_index: u32,
    value: Value,
) -> io::Result<()> {
    if device_id.is_empty() || device_id.len() > 128 || dp_index == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid Tuya DPS target",
        ));
    }
    let target = validate_target(ip)?;
    let stream = timeout(EXCHANGE_TIMEOUT, TcpStream::connect((target, DEVICE_PORT)))
        .await
        .map_err(|_| timeout_error())??;
    set_dps_on_stream(stream, local_key, version, device_id, dp_index, value).await
}

async fn set_dps_on_stream(
    stream: TcpStream,
    local_key: [u8; 16],
    version: TuyaProtocolVersion,
    device_id: &str,
    dp_index: u32,
    value: Value,
) -> io::Result<()> {
    let mut framed = FramedRead::new(stream, TuyaFrameDecoder::default());
    let mut session_key = local_key;
    let mut sequence = 1;
    if version != TuyaProtocolVersion::V33 {
        let mut nonce = [0u8; 16];
        SysRng
            .try_fill_bytes(&mut nonce)
            .map_err(|_| io::Error::other("secure random source unavailable"))?;
        let mut negotiation = TuyaSessionNegotiator::new(version, local_key, nonce)?;
        send_request(
            &mut framed,
            version,
            sequence,
            0x03,
            &negotiation.start_payload()?,
            &local_key,
        )
        .await?;
        let start = decode_frame(version, &receive(&mut framed).await?, &local_key, true)?;
        if start.command != 0x04
            || start.retcode != Some(0)
            || (version != TuyaProtocolVersion::V35 && start.sequence != sequence)
        {
            return Err(protocol_error("unexpected Tuya session response"));
        }
        let (finish, derived) = negotiation.accept_response(&start.payload)?;
        sequence = sequence.wrapping_add(1);
        send_request(&mut framed, version, sequence, 0x05, &finish, &local_key).await?;
        session_key = derived;
        sequence = sequence.wrapping_add(1);
    }
    let command = if version == TuyaProtocolVersion::V33 {
        CMD_CONTROL
    } else {
        CMD_CONTROL_NEW
    };
    let dps = serde_json::json!({(dp_index.to_string()):value});
    let payload = if version == TuyaProtocolVersion::V33 {
        serde_json::json!({"gwId":device_id,"devId":device_id,"uid":device_id,"t":crate::time_util::now_utc().unix_timestamp().to_string(),"dps":dps})
    } else {
        serde_json::json!({"protocol":5,"t":crate::time_util::now_utc().unix_timestamp(),"data":{"dps":dps}})
    };
    let encoded = encode_application_payload(
        version,
        command,
        &serde_json::to_vec(&payload).map_err(io::Error::other)?,
        &session_key,
    )?;
    let request_sequence = sequence;
    let packet = encode_frame(
        version,
        request_sequence,
        command,
        &encoded,
        &session_key,
        None,
    )?;
    timeout(EXCHANGE_TIMEOUT, framed.get_mut().write_all(&packet))
        .await
        .map_err(|_| timeout_error())??;
    let response = receive(&mut framed).await?;
    let response = decode_frame(version, &response, &session_key, true)?;
    validate_response(&response, command, request_sequence, version)?;
    if !response.payload.is_empty() {
        return Err(protocol_error(
            "Tuya DPS acknowledgement unexpectedly contains a payload",
        ));
    }
    Ok(())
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
        SysRng
            .try_fill_bytes(&mut nonce)
            .map_err(|_| io::Error::other("secure random source unavailable"))?;
        let mut negotiation = TuyaSessionNegotiator::new(version, local_key, nonce)?;
        let start = negotiation.start_payload()?;
        let start_sequence = sequence;
        send_request(&mut framed, version, sequence, 0x03, &start, &local_key).await?;
        sequence = sequence.wrapping_add(1);
        let response = receive(&mut framed).await?;
        let response = decode_frame(version, &response, &local_key, true)?;
        if response.command != 0x04
            || response.retcode != Some(0)
            || (version != TuyaProtocolVersion::V35 && response.sequence != start_sequence)
        {
            return Err(protocol_error("unexpected Tuya session response"));
        }
        let (finish, session_key) = negotiation.accept_response(&response.payload)?;
        // The finish frame is authenticated with the original local key. The
        // negotiated key becomes active only after the device accepts it.
        send_request(&mut framed, version, sequence, 0x05, &finish, &local_key).await?;
        key = session_key;
        sequence = sequence.wrapping_add(1);
    }

    let query_sequence = sequence;
    let query_command = if version == TuyaProtocolVersion::V33 {
        0x0a
    } else {
        0x10 // DP_QUERY_NEW carries the device return code for 3.4/3.5.
    };
    let payload = encode_application_payload(version, query_command, b"{}", &key)?;
    send_request(
        &mut framed,
        version,
        sequence,
        query_command,
        &payload,
        &key,
    )
    .await?;
    let response = receive(&mut framed).await?;
    let mut frame = decode_frame(version, &response, &key, true)?;
    // Stateless Tuya v3.3 devices (such as IR blasters, category `wnykq`)
    // reply to DP_QUERY with retcode=1 and encrypted "json obj data unvalid"
    // when they have no readable DPS table. Only accept this exact decrypted
    // payload with the matching command/sequence; all other errors fail closed.
    if frame.command == query_command
        && frame.retcode == Some(1)
        && (version == TuyaProtocolVersion::V35 || frame.sequence == query_sequence)
        && !frame.payload.is_empty()
    {
        if let Ok(plaintext) =
            decode_application_payload(version, frame.command, &frame.payload, &key)
        {
            if std::str::from_utf8(&plaintext).ok().map(str::trim) == Some("json obj data unvalid")
            {
                return Ok(serde_json::json!({}));
            }
        }
    }
    validate_query_response(&frame, query_command, query_sequence, version)?;
    if frame.payload.is_empty() {
        let response = receive(&mut framed).await?;
        frame = decode_frame(version, &response, &key, true)?;
        validate_query_response(&frame, query_command, query_sequence, version)?;
    }
    let plaintext = decode_application_payload(version, frame.command, &frame.payload, &key)?;
    if plaintext.len() > MAX_PAYLOAD {
        return Err(protocol_error("Tuya DPS response exceeds limit"));
    }
    let value: Value = serde_json::from_slice(&plaintext)
        .map_err(|_| protocol_error("invalid Tuya DPS response"))?;
    extract_dps(value)
}

fn extract_dps(value: Value) -> io::Result<Value> {
    let dps = value
        .get("data")
        .and_then(|data| data.get("dps"))
        .or_else(|| value.get("dps"))
        .cloned()
        .ok_or_else(|| protocol_error("Tuya DPS response did not contain DPS data"))?;
    if !dps.is_object() {
        return Err(protocol_error("Tuya DPS response was not a DPS object"));
    }
    Ok(dps)
}

fn validate_query_response(
    frame: &crate::tuya::TuyaFrame,
    expected_command: u32,
    expected_sequence: u32,
    version: TuyaProtocolVersion,
) -> io::Result<()> {
    if frame.command != expected_command && frame.command != 0x08 {
        return Err(protocol_error("unexpected Tuya DPS response command"));
    }
    validate_response(frame, frame.command, expected_sequence, version)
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

/// Decode a Tuya local key from 16 literal ASCII bytes, 32 hex characters or
/// standard base64 into exactly 16 bytes.
pub fn decode_local_key(value: &str) -> Option<[u8; 16]> {
    if value.len() == 16 && value.is_ascii() {
        return value.as_bytes().try_into().ok();
    }
    let decoded = if value.len() == 32 && value.bytes().all(|b| b.is_ascii_hexdigit()) {
        (0..16)
            .map(|index| u8::from_str_radix(&value[index * 2..index * 2 + 2], 16).ok())
            .collect::<Option<Vec<_>>>()?
    } else if let Ok(bytes) =
        base64::Engine::decode(&base64::engine::general_purpose::STANDARD, value)
    {
        bytes
    } else {
        value.as_bytes().to_vec()
    };
    decoded.try_into().ok()
}

#[cfg(test)]
#[path = "../test/tuya_local.rs"]
mod tests;
