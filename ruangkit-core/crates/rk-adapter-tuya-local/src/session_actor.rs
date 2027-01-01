//! Connected-session frame loop extracted from `session.rs`. It enforces strict
//! request/response correlation, validated readiness, heartbeat deadlines and
//! uncertainty preservation for writes whose acknowledgement is lost.

use super::{
    allocate_event_sequence, now_iso, publish_status, Pending, PendingKind, SendReceipt,
    SessionConfig, SessionEvent, SessionEventKind, SessionEventSource, SessionRequest,
    SessionState, SessionStatus, CMD_HEARTBEAT, CMD_STATUS,
};
use crate::error::{TuyaLocalError, TuyaLocalErrorCode};
use crate::session_transport::{
    control_command, decode_query_stateless_exception, extract_dps_from_frame, query_command,
    read_raw_frame, send_raw, send_raw_with_timeout, Connected, Disconnect,
};
use crate::tuya::{
    decode_frame, encode_application_payload, encode_frame, TuyaFrameDecoder, TuyaProtocolVersion,
};
use bytes::BytesMut;
use serde_json::json;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use tokio::io::WriteHalf;
use tokio::net::TcpStream;
use tokio::sync::{broadcast, mpsc, watch};
use tokio::time::{sleep_until, Instant};
use zeroize::Zeroize;

const CMD_STATUS_UPDATE: u32 = 0x12;

/// V3.3 and V3.4 devices echo the request frame sequence in responses and the
/// handshake. V3.5 (6699) devices emit their own frame sequence; existing 3.5
/// fixtures show responses carrying an unrelated device sequence, so 3.5
/// correlation is deliberately limited to command, retcode and an outstanding
/// single request. This is documented protocol evidence, not an invented
/// acceptance rule for other versions.
fn sequence_matches(version: TuyaProtocolVersion, expected: u32, actual: u32) -> bool {
    version == TuyaProtocolVersion::V35 || expected == actual
}

fn emit_event(
    events: &broadcast::Sender<SessionEvent>,
    event_seq: &AtomicU64,
    generation: u64,
    kind: SessionEventKind,
    source: SessionEventSource,
) {
    let _ = events.send(SessionEvent {
        generation,
        sequence: allocate_event_sequence(event_seq),
        timestamp: now_iso(),
        source,
        kind,
    });
}

fn touch_inbound(last_inbound: &Mutex<Option<String>>) {
    if let Ok(mut slot) = last_inbound.lock() {
        *slot = Some(now_iso());
    }
}

fn fail_pending(pending: &mut Option<Pending>, error: TuyaLocalError) {
    if let Some(item) = pending.take() {
        let failure = if item.write_sent && matches!(item.kind, PendingKind::SetDp { .. }) {
            error.with_write_uncertain()
        } else {
            error
        };
        item.fail(failure);
    }
}

async fn send_query_packet(
    writer: &mut WriteHalf<TcpStream>,
    config: &SessionConfig,
    session_key: &[u8; 16],
    sequence: &mut u32,
    command: u32,
) -> Result<u32, TupleError> {
    let payload = match encode_application_payload(config.version, command, b"{}", session_key) {
        Ok(payload) => payload,
        Err(error) => {
            return Err(("encode_query", error.to_string()).into());
        }
    };
    let packet = match encode_frame(
        config.version,
        *sequence,
        command,
        &payload,
        session_key,
        None,
    ) {
        Ok(packet) => packet,
        Err(error) => {
            return Err(("encode_query", error.to_string()).into());
        }
    };
    let request_sequence = *sequence;
    *sequence = sequence.wrapping_add(1);
    send_raw(writer, config, packet)
        .await
        .map_err(TupleError::from)?;
    Ok(request_sequence)
}

struct TupleError {
    code: TuyaLocalErrorCode,
    stage: &'static str,
    message: String,
    error: Option<TuyaLocalError>,
}

impl From<(&'static str, String)> for TupleError {
    fn from((stage, message): (&'static str, String)) -> Self {
        Self {
            code: TuyaLocalErrorCode::ProtocolError,
            stage,
            message,
            error: None,
        }
    }
}

impl From<TuyaLocalError> for TupleError {
    fn from(error: TuyaLocalError) -> Self {
        Self {
            code: error.code,
            stage: "write",
            message: error.detail.clone(),
            error: Some(error),
        }
    }
}

impl TupleError {
    fn into_error(self) -> TuyaLocalError {
        self.error
            .unwrap_or_else(|| TuyaLocalError::new(self.code, self.stage, self.message))
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_connected(
    config: &SessionConfig,
    rx: &mut mpsc::Receiver<SessionRequest>,
    events: &broadcast::Sender<SessionEvent>,
    status_tx: &watch::Sender<SessionStatus>,
    event_seq: &AtomicU64,
    last_inbound: &Mutex<Option<String>>,
    ir_active: &AtomicBool,
    shutdown: &tokio_util::sync::CancellationToken,
    generation: u64,
    connected: Connected,
    ready_published: &mut bool,
) -> Disconnect {
    let Connected {
        mut reader,
        mut writer,
        mut session_key,
        mut sequence,
    } = connected;
    let mut decoder = TuyaFrameDecoder::default();
    let mut read_buffer = BytesMut::new();
    let initial_command = query_command(config.version);
    let mut pending: Option<Pending> = match send_query_packet(
        &mut writer,
        config,
        &session_key,
        &mut sequence,
        initial_command,
    )
    .await
    {
        Ok(request_sequence) => Some(Pending {
            kind: PendingKind::Query {
                expected_command: initial_command,
                readiness: true,
            },
            sequence: request_sequence,
            deadline: Instant::now() + config.request_timeout,
            write_sent: true,
            reply: None,
            set_reply: None,
            receipt: None,
            cancel: None,
        }),
        Err(error) => {
            let error = error.into_error();
            session_key.zeroize();
            return Disconnect {
                last_error_code: Some(error.code.as_str().into()),
            };
        }
    };
    let mut heartbeat_pending: Option<(u32, Instant)> = None;
    let mut heartbeat = tokio::time::interval_at(
        Instant::now() + config.heartbeat_interval,
        config.heartbeat_interval,
    );
    let mut reconcile = tokio::time::interval_at(
        Instant::now() + config.reconcile_interval,
        config.reconcile_interval,
    );
    let disconnect = loop {
        let pending_deadline = pending.as_ref().map(|item| item.deadline);
        let heartbeat_deadline = heartbeat_pending.map(|(_, deadline)| deadline);
        let deadline = match (pending_deadline, heartbeat_deadline) {
            (Some(a), Some(b)) => a.min(b),
            (Some(a), None) => a,
            (None, Some(b)) => b,
            (None, None) => Instant::now() + std::time::Duration::from_secs(3600),
        };
        let pending_cancel = pending.as_ref().and_then(|item| item.cancel.clone());
        tokio::select! {
            _ = async {
                if let Some(token) = pending_cancel {
                    token.cancelled().await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {
                if let Some(item) = pending.take() {
                    let error = TuyaLocalError::new(
                        TuyaLocalErrorCode::Cancelled,
                        "cancelled_awaiting_ack",
                        "Tuya write was cancelled while awaiting acknowledgement",
                    )
                    .with_write_uncertain();
                    item.fail(error);
                }
                break Disconnect { last_error_code: Some("TUYA_UNKNOWN_OUTCOME".into()) };
            }
            _ = shutdown.cancelled() => {
                if let Some(item) = pending.take() {
                    let error = TuyaLocalError::new(TuyaLocalErrorCode::Cancelled, "session", "session shutdown");
                    let error = if item.write_sent && matches!(item.kind, PendingKind::SetDp { .. }) {
                        error.with_write_uncertain()
                    } else {
                        error
                    };
                    item.fail(error);
                }
                break Disconnect { last_error_code: Some("TUYA_CANCELLED".into()) };
            }
            request = rx.recv(), if pending.is_none() => {
                let Some(request) = request else {
                    break Disconnect { last_error_code: Some("TUYA_DISCONNECTED".into()) };
                };
                match request {
                    SessionRequest::Query { reply } => {
                        if reply.is_closed() {
                            continue;
                        }
                        let command = query_command(config.version);
                        let result = send_query_packet(
                            &mut writer,
                            config,
                            &session_key,
                            &mut sequence,
                            command,
                        ).await;
                        match result {
                            Ok(request_sequence) => {
                                pending = Some(Pending {
                                    kind: PendingKind::Query {
                                        expected_command: command,
                                        readiness: false,
                                    },
                                    sequence: request_sequence,
                                    deadline: Instant::now() + config.request_timeout,
                                    write_sent: true,
                                    reply: Some(reply),
                                    set_reply: None,
                                    receipt: None,
                                    cancel: None,
                                });
                            }
                            Err(error) => {
                                let error = error.into_error();
                                let _ = reply.send(Err(error));
                                break Disconnect { last_error_code: Some("TUYA_LAN_UNREACHABLE".into()) };
                            }
                        }
                    }
                    SessionRequest::SetDp { dp, value, options, reply } => {
                        if reply.is_closed() {
                            continue;
                        }
                        if options.expected_generation.is_some_and(|expected| expected != generation) {
                            let _ = reply.send(Err(TuyaLocalError::new(
                                TuyaLocalErrorCode::SessionBusy,
                                "stale_generation",
                                "Queued Tuya write was fenced to an older session generation",
                            )));
                            continue;
                        }
                        if options.cancel.as_ref().is_some_and(|token| token.is_cancelled()) {
                            let _ = reply.send(Err(TuyaLocalError::new(
                                TuyaLocalErrorCode::Cancelled,
                                "cancelled_before_send",
                                "Queued Tuya write was cancelled before transmission",
                            )));
                            continue;
                        }
                        if options.deadline.is_some_and(|deadline| Instant::now() >= deadline) {
                            let _ = reply.send(Err(TuyaLocalError::new(
                                TuyaLocalErrorCode::LanTimeout,
                                "deadline_before_send",
                                "Queued Tuya write exceeded its absolute deadline before transmission",
                            )));
                            continue;
                        }
                        let command = control_command(config.version);
                        let dps = json!({dp.to_string(): value});
                        let body = if config.version == TuyaProtocolVersion::V33 {
                            json!({"gwId":config.device_id,"devId":config.device_id,"uid":config.device_id,"t":crate::time_util::now_utc().unix_timestamp().to_string(),"dps":dps})
                        } else {
                            json!({"protocol":5,"t":crate::time_util::now_utc().unix_timestamp(),"data":{"dps":dps}})
                        };
                        let plaintext = match serde_json::to_vec(&body) {
                            Ok(text) => text,
                            Err(error) => {
                                let _ = reply.send(Err(TuyaLocalError::new(TuyaLocalErrorCode::InvalidRequest, "encode_set", error.to_string())));
                                continue;
                            }
                        };
                        let payload = match encode_application_payload(config.version, command, &plaintext, &session_key) {
                            Ok(payload) => payload,
                            Err(error) => {
                                let _ = reply.send(Err(TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "encode_set", error.to_string())));
                                continue;
                            }
                        };
                        let packet = match encode_frame(config.version, sequence, command, &payload, &session_key, None) {
                            Ok(packet) => packet,
                            Err(error) => {
                                let _ = reply.send(Err(TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "encode_set", error.to_string())));
                                continue;
                            }
                        };
                        let request_sequence = sequence;
                        sequence = sequence.wrapping_add(1);
                        let remaining_io = options
                            .deadline
                            .map(|deadline| {
                                deadline.saturating_duration_since(Instant::now())
                            })
                            .unwrap_or(config.request_timeout);
                        if remaining_io.is_zero() {
                            let _ = reply.send(Err(TuyaLocalError::new(
                                TuyaLocalErrorCode::LanTimeout,
                                "deadline_before_send",
                                "Queued Tuya write exceeded its deadline before I/O",
                            )));
                            continue;
                        }
                        let send_future = send_raw_with_timeout(&mut writer, packet, remaining_io);
                        let cancel_future = async {
                            if let Some(token) = &options.cancel {
                                token.cancelled().await;
                            } else {
                                std::future::pending::<()>().await;
                            }
                        };
                        let write_result = tokio::select! {
                            _ = cancel_future => {
                                let _ = reply.send(Err(TuyaLocalError::new(
                                    TuyaLocalErrorCode::Cancelled,
                                    "cancelled_during_write",
                                    "Queued Tuya write was cancelled while transmitting",
                                ).with_write_uncertain()));
                                break Disconnect { last_error_code: Some("TUYA_UNKNOWN_OUTCOME".into()) };
                            }
                            result = send_future => result,
                        };
                        if let Err(error) = write_result {
                            let _ = reply.send(Err(error.with_write_uncertain()));
                            break Disconnect { last_error_code: Some("TUYA_UNKNOWN_OUTCOME".into()) };
                        }
                        if options.cancel.as_ref().is_some_and(|token| token.is_cancelled()) {
                            let _ = reply.send(Err(TuyaLocalError::new(
                                TuyaLocalErrorCode::Cancelled,
                                "cancelled_after_write",
                                "Tuya write completed after cancellation; stream closed to avoid stale reuse",
                            ).with_write_uncertain()));
                            break Disconnect { last_error_code: Some("TUYA_UNKNOWN_OUTCOME".into()) };
                        }
                        let sent_at = now_iso();
                        let boundary_sequence = allocate_event_sequence(event_seq);
                        let _ = events.send(SessionEvent {
                            generation,
                            sequence: boundary_sequence,
                            timestamp: sent_at.clone(),
                            source: SessionEventSource::Session,
                            kind: SessionEventKind::SendBoundary { request_sequence },
                        });
                        let request_deadline = options
                            .deadline
                            .map(|deadline| deadline.min(Instant::now() + config.request_timeout))
                            .unwrap_or_else(|| Instant::now() + config.request_timeout);
                        pending = Some(Pending {
                            kind: PendingKind::SetDp { expected_command: command },
                            sequence: request_sequence,
                            deadline: request_deadline,
                            write_sent: true,
                            reply: None,
                            set_reply: Some(reply),
                            receipt: Some(SendReceipt {
                                generation,
                                boundary_sequence,
                                sent_at,
                            }),
                            cancel: options.cancel,
                        });
                    }
                }
            }
            raw = read_raw_frame(&mut reader, &mut decoder, &mut read_buffer) => {
                let raw = match raw {
                    Ok(raw) => raw,
                    Err(error) => {
                        let code = if error.kind() == std::io::ErrorKind::InvalidData {
                            TuyaLocalErrorCode::ProtocolError
                        } else {
                            TuyaLocalErrorCode::LanUnreachable
                        };
                        fail_pending(&mut pending, TuyaLocalError::new(code, "read", error.to_string()));
                        break Disconnect { last_error_code: Some(code.as_str().into()) };
                    }
                };
                let frame = match decode_frame(config.version, &raw, &session_key, true) {
                    Ok(frame) => frame,
                    Err(error) => {
                        fail_pending(&mut pending, TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "decode_frame", error.to_string()));
                        break Disconnect { last_error_code: Some("TUYA_PROTOCOL_ERROR".into()) };
                    }
                };
                touch_inbound(last_inbound);
                if frame.command == CMD_HEARTBEAT {
                    match heartbeat_pending {
                        Some((expected, _)) if sequence_matches(config.version, expected, frame.sequence) => {
                            if frame.retcode == Some(0) {
                                heartbeat_pending = None;
                                emit_event(
                                    events,
                                    event_seq,
                                    generation,
                                    SessionEventKind::Liveness,
                                    SessionEventSource::Session,
                                );
                            } else {
                                let error = TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "heartbeat", format!("Tuya heartbeat returned retcode {}", frame.retcode.unwrap_or(0)));
                                fail_pending(&mut pending, error);
                                break Disconnect { last_error_code: Some("TUYA_PROTOCOL_ERROR".into()) };
                            }
                        }
                        _ => {}
                    }
                    continue;
                }
                if frame.command == CMD_STATUS || frame.command == CMD_STATUS_UPDATE {
                    if frame.retcode != Some(0) {
                        let error = TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "status_retcode", format!("Tuya status frame returned retcode {}", frame.retcode.unwrap_or(0)));
                        fail_pending(&mut pending, error);
                        break Disconnect { last_error_code: Some("TUYA_PROTOCOL_ERROR".into()) };
                    }
                    match extract_dps_from_frame(config.version, &frame, &session_key) {
                        Ok(Some(dps)) => {
                            emit_event(events, event_seq, generation, SessionEventKind::Dps(dps), SessionEventSource::UnsolicitedStatus);
                        }
                        Ok(None) => {}
                        Err(error) => {
                            fail_pending(&mut pending, error);
                            break Disconnect { last_error_code: Some("TUYA_PROTOCOL_ERROR".into()) };
                        }
                    }
                    continue;
                }
                let Some(current) = pending.as_ref() else {
                    continue;
                };
                let (expected_command, is_query, readiness) = match current.kind {
                    PendingKind::Query { expected_command, readiness } => (expected_command, true, readiness),
                    PendingKind::SetDp { expected_command } => (expected_command, false, false),
                };
                if frame.command != expected_command
                    || !sequence_matches(config.version, current.sequence, frame.sequence)
                {
                    // Stale/duplicate/late acknowledgements and unrelated frames
                    // never resolve the outstanding request.
                    continue;
                }
                if is_query {
                    if frame.retcode == Some(1) {
                        match decode_query_stateless_exception(config.version, &frame, &session_key) {
                            Ok(()) => {
                                if let Some(item) = pending.take() {
                                    if let Some(reply) = item.reply {
                                        let _ = reply.send(Ok(json!({})));
                                    }
                                    if readiness {
                                        *ready_published = true;
                                        publish_status(status_tx, events, event_seq, last_inbound, SessionState::Ready, generation, 0, None);
                                    }
                                }
                            }
                            Err(error) => {
                                fail_pending(&mut pending, error);
                                break Disconnect { last_error_code: Some("TUYA_PROTOCOL_ERROR".into()) };
                            }
                        }
                        continue;
                    }
                    if frame.retcode != Some(0) {
                        let code = frame.retcode.unwrap_or(0);
                        let error = TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "device_retcode", format!("Tuya device returned retcode {code}")).with_vendor_code(code);
                        fail_pending(&mut pending, error);
                        break Disconnect { last_error_code: Some("TUYA_PROTOCOL_ERROR".into()) };
                    }
                    match extract_dps_from_frame(config.version, &frame, &session_key) {
                        Ok(Some(dps)) => {
                            emit_event(events, event_seq, generation, SessionEventKind::Dps(dps.clone()), SessionEventSource::QueryResponse);
                            if let Some(item) = pending.take() {
                                if let Some(reply) = item.reply {
                                    let _ = reply.send(Ok(dps));
                                }
                                if readiness {
                                    *ready_published = true;
                                    publish_status(status_tx, events, event_seq, last_inbound, SessionState::Ready, generation, 0, None);
                                }
                            }
                        }
                        Ok(None) => {}
                        Err(error) => {
                            fail_pending(&mut pending, error);
                            break Disconnect { last_error_code: Some("TUYA_PROTOCOL_ERROR".into()) };
                        }
                    }
                } else {
                    if frame.retcode != Some(0) {
                        let code = frame.retcode.unwrap_or(0);
                        if let Some(item) = pending.take() {
                            let error = TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "device_retcode", format!("Tuya device returned retcode {code}")).with_vendor_code(code);
                            item.fail(error);
                        }
                        continue;
                    }
                    if !frame.payload.is_empty() {
                        fail_pending(&mut pending, TuyaLocalError::new(TuyaLocalErrorCode::ProtocolError, "control_ack", "Tuya control acknowledgement contained unexpected payload"));
                        break Disconnect { last_error_code: Some("TUYA_PROTOCOL_ERROR".into()) };
                    }
                    if let Some(item) = pending.take() {
                        if let Some(reply) = item.set_reply {
                            let receipt = item.receipt.unwrap_or_default();
                            let _ = reply.send(Ok(receipt));
                        }
                    }
                }
            }
            _ = heartbeat.tick(), if pending.is_none() && heartbeat_pending.is_none() => {
                let payload = encode_application_payload(config.version, CMD_HEARTBEAT, b"{}", &session_key).unwrap_or_default();
                if let Ok(packet) = encode_frame(config.version, sequence, CMD_HEARTBEAT, &payload, &session_key, None) {
                    let expected = sequence;
                    sequence = sequence.wrapping_add(1);
                    if let Err(error) = send_raw(&mut writer, config, packet).await {
                        break Disconnect { last_error_code: Some(error.code.as_str().into()) };
                    }
                    heartbeat_pending = Some((expected, Instant::now() + config.request_timeout));
                }
            }
            _ = reconcile.tick(), if pending.is_none() && !ir_active.load(Ordering::Acquire) => {
                let command = query_command(config.version);
                match send_query_packet(&mut writer, config, &session_key, &mut sequence, command).await {
                    Ok(request_sequence) => {
                        pending = Some(Pending {
                            kind: PendingKind::Query { expected_command: command, readiness: false },
                            sequence: request_sequence,
                            deadline: Instant::now() + config.request_timeout,
                            write_sent: true,
                            reply: None,
                            set_reply: None,
                            receipt: None,
                            cancel: None,
                        });
                    }
                    Err(error) => {
                        break Disconnect { last_error_code: Some(error.into_error().code.as_str().into()) };
                    }
                }
            }
            _ = sleep_until(deadline), if pending.is_some() || heartbeat_pending.is_some() => {
                if let Some(item) = pending.take() {
                    let error = TuyaLocalError::new(
                        TuyaLocalErrorCode::LanTimeout,
                        "response_timeout",
                        "Tuya device response timed out",
                    );
                    let error = if item.write_sent && matches!(item.kind, PendingKind::SetDp { .. }) {
                        error.with_write_uncertain()
                    } else {
                        error
                    };
                    item.fail(error);
                    break Disconnect { last_error_code: Some("TUYA_LAN_TIMEOUT".into()) };
                }
                break Disconnect { last_error_code: Some("TUYA_HEARTBEAT_TIMEOUT".into()) };
            }
        }
    };
    session_key.zeroize();
    disconnect
}
