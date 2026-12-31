//! Transport/handshake helpers split from the session actor to keep modules
//! focused and within the repository line-size limit.
use crate::error::{TuyaLocalError, TuyaLocalErrorCode};
use crate::session::SessionConfig;
use crate::tuya::{
    decode_application_payload, decode_frame, encode_frame, TuyaFrameDecoder, TuyaProtocolVersion,
    TuyaSessionNegotiator,
};
use bytes::BytesMut;
use rand::{rngs::SysRng, TryRng};
use serde_json::Value;
use std::net::IpAddr;
use tokio::io::{AsyncReadExt, AsyncWriteExt, ReadHalf, WriteHalf};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_util::codec::Decoder;

const CMD_CONTROL: u32 = 0x07;
const CMD_CONTROL_NEW: u32 = 0x0d;
const CMD_QUERY_NEW: u32 = 0x10;
pub(crate) const MAX_PAYLOAD: usize = 1024 * 1024;

pub(crate) struct Connected {
    pub(crate) reader: ReadHalf<TcpStream>,
    pub(crate) writer: WriteHalf<TcpStream>,
    pub(crate) session_key: [u8; 16],
    pub(crate) sequence: u32,
}

pub(crate) struct Disconnect {
    pub(crate) last_error_code: Option<String>,
}

pub(crate) async fn read_raw_frame(
    reader: &mut ReadHalf<TcpStream>,
    decoder: &mut TuyaFrameDecoder,
    buffer: &mut BytesMut,
) -> std::io::Result<Vec<u8>> {
    loop {
        if let Some(frame) = decoder.decode(buffer)? {
            return Ok(frame);
        }
        if buffer.len() > MAX_PAYLOAD * 2 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "Tuya frame buffer exceeded limit",
            ));
        }
        let mut chunk = [0u8; 4096];
        let read = reader.read(&mut chunk).await?;
        if read == 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "Tuya device closed connection",
            ));
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
}

pub(crate) async fn connect_and_handshake(
    config: &SessionConfig,
) -> Result<Connected, TuyaLocalError> {
    let target: IpAddr = config.ip.parse().map_err(|_| {
        TuyaLocalError::new(
            TuyaLocalErrorCode::InvalidRequest,
            "session_connect",
            "invalid Tuya Local target",
        )
    })?;
    let stream = timeout(
        config.connect_timeout,
        TcpStream::connect((target, config.port)),
    )
    .await
    .map_err(|_| {
        TuyaLocalError::new(
            TuyaLocalErrorCode::LanTimeout,
            "tcp_connect",
            "Tuya Local connection timed out",
        )
    })?
    .map_err(|error| {
        TuyaLocalError::new(
            TuyaLocalErrorCode::LanUnreachable,
            "tcp_connect",
            error.to_string(),
        )
    })?;
    let _ = stream.set_nodelay(true);
    let (mut reader, mut writer) = tokio::io::split(stream);
    let mut decoder = TuyaFrameDecoder::default();
    let mut buffer = BytesMut::new();
    let mut session_key = config.local_key;
    let mut sequence = 1u32;
    if config.version != TuyaProtocolVersion::V33 {
        let mut nonce = [0u8; 16];
        SysRng.try_fill_bytes(&mut nonce).map_err(|_| {
            TuyaLocalError::new(
                TuyaLocalErrorCode::ProtocolError,
                "handshake",
                "secure random source unavailable",
            )
        })?;
        let mut negotiator = TuyaSessionNegotiator::new(config.version, config.local_key, nonce)
            .map_err(|error| {
                TuyaLocalError::new(
                    TuyaLocalErrorCode::HandshakeFailed,
                    "handshake",
                    error.to_string(),
                )
            })?;
        let start = negotiator.start_payload().map_err(|error| {
            TuyaLocalError::new(
                TuyaLocalErrorCode::HandshakeFailed,
                "handshake",
                error.to_string(),
            )
        })?;
        send_raw(
            &mut writer,
            config,
            encode_frame(
                config.version,
                sequence,
                0x03,
                &start,
                &config.local_key,
                None,
            )
            .map_err(|error| {
                TuyaLocalError::new(
                    TuyaLocalErrorCode::HandshakeFailed,
                    "handshake",
                    error.to_string(),
                )
            })?,
        )
        .await?;
        let start_sequence = sequence;
        sequence = sequence.wrapping_add(1);
        let raw = timeout(
            config.request_timeout,
            read_raw_frame(&mut reader, &mut decoder, &mut buffer),
        )
        .await
        .map_err(|_| {
            TuyaLocalError::new(
                TuyaLocalErrorCode::HandshakeFailed,
                "handshake",
                "Tuya handshake response timed out",
            )
        })?
        .map_err(|error| {
            TuyaLocalError::new(
                TuyaLocalErrorCode::HandshakeFailed,
                "handshake",
                error.to_string(),
            )
        })?;
        let response =
            decode_frame(config.version, &raw, &config.local_key, true).map_err(|error| {
                TuyaLocalError::new(
                    TuyaLocalErrorCode::HandshakeFailed,
                    "handshake",
                    error.to_string(),
                )
            })?;
        if response.command != 0x04
            || response.retcode != Some(0)
            || (config.version != TuyaProtocolVersion::V35 && response.sequence != start_sequence)
        {
            return Err(TuyaLocalError::new(
                TuyaLocalErrorCode::AuthFailed,
                "handshake",
                "Tuya handshake was rejected",
            ));
        }
        let (finish, derived) = negotiator
            .accept_response(&response.payload)
            .map_err(|error| {
                TuyaLocalError::new(
                    TuyaLocalErrorCode::AuthFailed,
                    "handshake",
                    error.to_string(),
                )
            })?;
        send_raw(
            &mut writer,
            config,
            encode_frame(
                config.version,
                sequence,
                0x05,
                &finish,
                &config.local_key,
                None,
            )
            .map_err(|error| {
                TuyaLocalError::new(
                    TuyaLocalErrorCode::HandshakeFailed,
                    "handshake",
                    error.to_string(),
                )
            })?,
        )
        .await?;
        session_key = derived;
        sequence = sequence.wrapping_add(1);
    }
    Ok(Connected {
        reader,
        writer,
        session_key,
        sequence,
    })
}

pub(crate) async fn send_raw(
    writer: &mut WriteHalf<TcpStream>,
    config: &SessionConfig,
    packet: Vec<u8>,
) -> Result<(), TuyaLocalError> {
    send_raw_with_timeout(writer, packet, config.request_timeout).await
}

pub(crate) async fn send_raw_with_timeout(
    writer: &mut WriteHalf<TcpStream>,
    packet: Vec<u8>,
    io_timeout: std::time::Duration,
) -> Result<(), TuyaLocalError> {
    timeout(
        io_timeout.max(std::time::Duration::from_millis(1)),
        writer.write_all(&packet),
    )
    .await
    .map_err(|_| {
        TuyaLocalError::new(
            TuyaLocalErrorCode::LanTimeout,
            "write",
            "Tuya write timed out",
        )
        .with_write_uncertain()
    })?
    .map_err(|error| {
        TuyaLocalError::new(
            TuyaLocalErrorCode::LanUnreachable,
            "write",
            error.to_string(),
        )
        .with_write_uncertain()
    })
}

pub(crate) fn query_command(version: TuyaProtocolVersion) -> u32 {
    if version == TuyaProtocolVersion::V33 {
        0x0a
    } else {
        CMD_QUERY_NEW
    }
}

pub(crate) fn control_command(version: TuyaProtocolVersion) -> u32 {
    if version == TuyaProtocolVersion::V33 {
        CMD_CONTROL
    } else {
        CMD_CONTROL_NEW
    }
}

/// Narrow protocol exception: some devices answer a rejected DP_QUERY with
/// retcode=1 and the exact plaintext `json obj data unvalid`. Only this exact
/// payload on a correlated query response is accepted as an empty result; any
/// other retcode=1 body remains a protocol error.
pub(crate) fn decode_query_stateless_exception(
    version: TuyaProtocolVersion,
    frame: &crate::tuya::TuyaFrame,
    key: &[u8; 16],
) -> Result<(), TuyaLocalError> {
    if frame.retcode != Some(1) {
        return Err(TuyaLocalError::new(
            TuyaLocalErrorCode::ProtocolError,
            "stateless_query",
            "Tuya query exception requires retcode 1",
        ));
    }
    let plaintext = decode_application_payload(version, frame.command, &frame.payload, key)
        .map_err(|error| {
            TuyaLocalError::new(
                TuyaLocalErrorCode::ProtocolError,
                "stateless_query",
                error.to_string(),
            )
        })?;
    if plaintext.as_slice() != b"json obj data unvalid" {
        return Err(TuyaLocalError::new(
            TuyaLocalErrorCode::ProtocolError,
            "stateless_query",
            "Tuya retcode 1 payload is not the exact stateless query response",
        ));
    }
    Ok(())
}

pub(crate) fn extract_dps_from_frame(
    version: TuyaProtocolVersion,
    frame: &crate::tuya::TuyaFrame,
    key: &[u8; 16],
) -> Result<Option<Value>, TuyaLocalError> {
    if frame.payload.is_empty() {
        return Ok(None);
    }
    let plaintext = decode_application_payload(version, frame.command, &frame.payload, key)
        .map_err(|error| {
            TuyaLocalError::new(
                TuyaLocalErrorCode::ProtocolError,
                "decode_payload",
                error.to_string(),
            )
        })?;
    if plaintext.len() > MAX_PAYLOAD {
        return Err(TuyaLocalError::new(
            TuyaLocalErrorCode::ProtocolError,
            "decode_payload",
            "Tuya payload exceeds bounds",
        ));
    }
    let value: Value = serde_json::from_slice(&plaintext).map_err(|_| {
        TuyaLocalError::new(
            TuyaLocalErrorCode::ProtocolError,
            "decode_payload",
            "Tuya payload is not valid JSON",
        )
    })?;
    Ok(extract_dps(value))
}

pub(crate) fn extract_dps(value: Value) -> Option<Value> {
    let dps = value
        .get("data")
        .and_then(|data| data.get("dps"))
        .or_else(|| value.get("dps"))?
        .clone();
    dps.is_object().then_some(dps)
}
