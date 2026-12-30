//! Local IR learn/playback operation orchestration. Protocol encoding is pure
//! in the adapter; storage is transactional in rk-storage; this module owns
//! waiter registration, bounded operation lifecycle, cancellation and cleanup.

use crate::diagnostics::{log_diagnostic, sanitize_identifier, DiagnosticEvent};
use crate::registry::{
    self, IrCodeView, IrOperationView, IrRemoteView, IR_ENCODING_WIFI_SYSTEM_BASE64,
    IR_PROFILE_WIFI_SYSTEM,
};
use crate::tuya_ir::{
    parse_learned_report, playback_payload, study_exit_payload, study_start_payload, DP_IR_CONTROL,
    DP_IR_LEARNED_REPORT,
};
use crate::tuya_session::{LocalSession, SessionEventKind, SessionState};
use crate::AppState;
use serde_json::Value;
use std::time::Duration;
use tokio::sync::broadcast;
use tokio_util::sync::CancellationToken;

#[derive(Debug)]
pub enum IrRuntimeError {
    NotFound(String),
    Conflict(String),
    Unprocessable(String),
    Unavailable(String),
}

impl IrRuntimeError {
    pub fn message(&self) -> &str {
        match self {
            Self::NotFound(message)
            | Self::Conflict(message)
            | Self::Unprocessable(message)
            | Self::Unavailable(message) => message,
        }
    }
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound(_) => "TUYA_IR_NOT_FOUND",
            Self::Conflict(_) => "TUYA_IR_SESSION_BUSY",
            Self::Unprocessable(_) => "TUYA_IR_UNSUPPORTED",
            Self::Unavailable(_) => "TUYA_LAN_UNREACHABLE",
        }
    }
}

fn env_timeout(name: &str, default_secs: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(default_secs)
        .clamp(5, 120)
}

pub fn default_learn_timeout_secs() -> u64 {
    env_timeout("CORE_TUYA_IR_LEARN_TIMEOUT_SECONDS", 30)
}

async fn local_session_for_canonical(
    state: &AppState,
    device_id: &str,
) -> Result<(String, LocalSession, String), IrRuntimeError> {
    let (native_id, ir_profile, enabled) = {
        let db = state.db.lock().await;
        if !crate::domain::valid_device_id(device_id) {
            return Err(IrRuntimeError::NotFound("Invalid device ID".into()));
        }
        if !registry::device_exists(&db, device_id).map_err(IrRuntimeError::Unprocessable)? {
            return Err(IrRuntimeError::NotFound(
                "Device not found or removed".into(),
            ));
        }
        registry::ensure_device_isolation(&db, device_id).map_err(IrRuntimeError::Conflict)?;
        let bindings = registry::load_device_bindings(&db, device_id)
            .map_err(IrRuntimeError::Unprocessable)?;
        let Some(binding) = bindings
            .iter()
            .find(|binding| binding.0 == registry::ADAPTER_TUYA_LOCAL)
        else {
            return Err(IrRuntimeError::Unprocessable(
                "IR operations require a Tuya Local device binding".into(),
            ));
        };
        let row: Option<(String, i64)> = db
            .query_row(
                "SELECT ir_profile,enabled FROM tuya_local_devices WHERE device_id=?1",
                [&binding.1],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .ok();
        let Some((ir_profile, enabled)) = row else {
            return Err(IrRuntimeError::Unavailable(
                "Tuya Local device is not enrolled".into(),
            ));
        };
        if enabled == 0 {
            return Err(IrRuntimeError::Conflict(
                "Tuya Local device is explicitly disabled".into(),
            ));
        }
        (binding.1.clone(), ir_profile, enabled)
    };
    let _ = enabled;
    if ir_profile != IR_PROFILE_WIFI_SYSTEM {
        return Err(IrRuntimeError::Unprocessable(format!(
            "TUYA_IR_UNSUPPORTED_PROFILE: explicit verified profile {IR_PROFILE_WIFI_SYSTEM} is required; configure irProfile on enrollment"
        )));
    }
    let handle = state
        .tuya_sessions
        .lock()
        .await
        .get(&native_id)
        .cloned()
        .ok_or_else(|| IrRuntimeError::Unavailable("Tuya Local session is not running".into()))?;
    Ok((native_id, handle, ir_profile))
}

pub async fn start_learn(
    state: AppState,
    device_id: &str,
    remote_name: &str,
    command_name: &str,
    timeout_secs: Option<u64>,
    overwrite: bool,
) -> Result<IrOperationView, IrRuntimeError> {
    if !registry::valid_ir_name(remote_name) || !registry::valid_ir_name(command_name) {
        return Err(IrRuntimeError::Unprocessable(
            "Invalid IR remote or command name".into(),
        ));
    }
    let timeout = timeout_secs
        .unwrap_or_else(default_learn_timeout_secs)
        .clamp(5, 120);
    let (native_id, handle, _profile) = local_session_for_canonical(&state, device_id).await?;
    let status = handle.status();
    if !matches!(
        status.state,
        SessionState::Ready | SessionState::Connecting | SessionState::Negotiating
    ) {
        return Err(IrRuntimeError::Unavailable(format!(
            "Tuya Local session is not ready ({})",
            status.state.as_str()
        )));
    }
    let operation = {
        let db = state.db.lock().await;
        registry::create_ir_operation(
            &db,
            device_id,
            remote_name,
            command_name,
            timeout,
            overwrite,
        )
        .map_err(|error| {
            if error.contains("TUYA_IR_SESSION_BUSY") || error.contains("already active") {
                IrRuntimeError::Conflict(error)
            } else if error.contains("not found") || error.contains("removed") {
                IrRuntimeError::NotFound(error)
            } else {
                IrRuntimeError::Unprocessable(error)
            }
        })?
    };
    let cancel = CancellationToken::new();
    state
        .tuya_ir_cancels
        .lock()
        .await
        .insert(operation.id.clone(), cancel.clone());
    let task_state = state.clone();
    let operation_id = operation.id.clone();
    let device_id_owned = device_id.to_owned();
    let remote = remote_name.to_owned();
    let command = command_name.to_owned();
    let shutdown = state.shutdown.clone();
    tokio::spawn(async move {
        run_learn(
            task_state,
            operation_id,
            device_id_owned,
            native_id,
            handle,
            remote,
            command,
            timeout,
            cancel,
            shutdown,
        )
        .await;
    });
    Ok(operation)
}

#[allow(clippy::too_many_arguments)]
async fn run_learn(
    state: AppState,
    operation_id: String,
    device_id: String,
    native_id: String,
    handle: LocalSession,
    remote_name: String,
    command_name: String,
    timeout_secs: u64,
    cancel: CancellationToken,
    shutdown: CancellationToken,
) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(timeout_secs);
    let generation = handle.status().generation;
    let mut events = handle.subscribe();
    update_op(&state, &operation_id, "arming", None, None).await;
    let study_start_result = tokio::time::timeout_at(
        deadline,
        handle.set_dp(DP_IR_CONTROL, Value::String(study_start_payload())),
    )
    .await;
    let study_sent = match &study_start_result {
        Ok(Ok(())) => true,
        Ok(Err(error)) => error.write_may_be_sent,
        Err(_) => false,
    };
    match study_start_result {
        Ok(Ok(())) => {}
        Ok(Err(error)) => {
            let cleanup_ok = if study_sent {
                cleanup_study(&handle).await
            } else {
                true
            };
            update_op(
                &state,
                &operation_id,
                "failed",
                Some(error.code_str()),
                Some(!cleanup_ok),
            )
            .await;
            log_diagnostic(
                &state,
                DiagnosticEvent {
                    level: "warn",
                    module: "tuya_ir",
                    device_ref: &device_id,
                    traceparent: "",
                    error_code: error.code_str(),
                    stage: error.stage,
                    message: "IR learn could not arm study mode",
                },
            )
            .await;
            finish_cancel(&state, &operation_id).await;
            return;
        }
        Err(_) => {
            let cleanup_ok = if study_sent {
                cleanup_study(&handle).await
            } else {
                true
            };
            update_op(
                &state,
                &operation_id,
                "timed_out",
                Some("TUYA_IR_LEARN_TIMEOUT"),
                Some(!cleanup_ok),
            )
            .await;
            finish_cancel(&state, &operation_id).await;
            return;
        }
    }
    update_op(&state, &operation_id, "waiting", None, None).await;
    let mut captured = None;
    let mut terminal: Option<(&'static str, &'static str)> = None;
    loop {
        tokio::select! {
            _ = cancel.cancelled() => {
                terminal = Some(("cancelled", "TUYA_CANCELLED"));
                break;
            }
            _ = shutdown.cancelled() => {
                terminal = Some(("cancelled", "TUYA_CANCELLED"));
                break;
            }
            _ = tokio::time::sleep_until(deadline) => {
                terminal = Some(("timed_out", "TUYA_IR_LEARN_TIMEOUT"));
                break;
            }
            event = events.recv() => {
                match event {
                    Ok(event) if event.generation == generation => {
                        match event.kind {
                            SessionEventKind::Dps(dps) => {
                                if let Some(report_value) = dps.get(DP_IR_LEARNED_REPORT.to_string().as_str()) {
                                    match parse_learned_report(report_value) {
                                        Ok(report) => {
                                            captured = Some(report);
                                            break;
                                        }
                                        Err(error) => {
                                            log_diagnostic(&state, DiagnosticEvent { level: "warn", module: "tuya_ir", device_ref: &device_id, traceparent: "", error_code: error.code_str(), stage: error.stage, message: "rejected malformed IR learn report" }).await;
                                        }
                                    }
                                }
                            }
                            SessionEventKind::State(status) => {
                                if matches!(status.state, SessionState::Reconnecting | SessionState::AuthError | SessionState::ConfigError | SessionState::Stopped | SessionState::Disconnected) && status.generation == generation {
                                    terminal = Some(("failed", "TUYA_UNKNOWN_OUTCOME"));
                                    break;
                                }
                            }
                        }
                    }
                    Ok(_) => {}
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => {
                        terminal = Some(("failed", "TUYA_UNKNOWN_OUTCOME"));
                        break;
                    }
                }
            }
        }
    }
    update_op(&state, &operation_id, "cleaning", None, None).await;
    let cleanup_ok = if captured.is_some() || study_sent {
        cleanup_study(&handle).await
    } else {
        true
    };
    if let Some(report) = captured {
        let cleanup_error = if cleanup_ok {
            None
        } else {
            Some("TUYA_IR_CLEANUP_FAILED")
        };
        let persisted = {
            let db = state.db.lock().await;
            registry::complete_ir_learn(
                &db,
                &operation_id,
                report.encoding_format,
                &report.raw_base64,
                report.head.as_deref(),
                report.profile,
                !cleanup_ok,
                cleanup_error,
            )
        };
        match persisted {
            Ok((operation, code)) => {
                log_diagnostic(
                    &state,
                    DiagnosticEvent {
                        level: "info",
                        module: "tuya_ir",
                        device_ref: &device_id,
                        traceparent: "",
                        error_code: "TUYA_IR_LEARN_COMPLETED",
                        stage: "complete",
                        message: &format!(
                            "learned IR command stored with {} cleanup",
                            if cleanup_ok { "confirmed" } else { "pending" }
                        ),
                    },
                )
                .await;
                let _ = (operation, code);
                let _ = emit_ir_updated(&state, &device_id).await;
            }
            Err(error) => {
                let code = if error.contains("TUYA_IR_COMMAND_EXISTS") {
                    "TUYA_IR_COMMAND_EXISTS"
                } else {
                    "TUYA_IR_PERSIST_FAILED"
                };
                update_op(
                    &state,
                    &operation_id,
                    "failed",
                    Some(code),
                    Some(!cleanup_ok),
                )
                .await;
                log_diagnostic(
                    &state,
                    DiagnosticEvent {
                        level: "warn",
                        module: "tuya_ir",
                        device_ref: &device_id,
                        traceparent: "",
                        error_code: code,
                        stage: "persist",
                        message: &error,
                    },
                )
                .await;
            }
        }
    } else if let Some((op_state, error_code)) = terminal {
        update_op(
            &state,
            &operation_id,
            op_state,
            Some(error_code),
            Some(!cleanup_ok),
        )
        .await;
        log_diagnostic(
            &state,
            DiagnosticEvent {
                level: "warn",
                module: "tuya_ir",
                device_ref: &device_id,
                traceparent: "",
                error_code,
                stage: "learn",
                message: &format!(
                    "IR learn ended in state {op_state}; cleanup {}",
                    if cleanup_ok { "confirmed" } else { "pending" }
                ),
            },
        )
        .await;
    }
    let _ = (native_id, remote_name, command_name);
    finish_cancel(&state, &operation_id).await;
}

async fn cleanup_study(handle: &LocalSession) -> bool {
    let timeout =
        Duration::from_millis(env_timeout("CORE_TUYA_IR_CLEANUP_TIMEOUT_SECONDS", 3).min(5) * 1000);
    matches!(
        tokio::time::timeout(
            timeout,
            handle.set_dp(DP_IR_CONTROL, Value::String(study_exit_payload()))
        )
        .await,
        Ok(Ok(()))
    )
}

async fn update_op(
    state: &AppState,
    operation_id: &str,
    op_state: &str,
    error_code: Option<&str>,
    cleanup_required: Option<bool>,
) {
    let db = state.db.lock().await;
    let _ = registry::update_ir_operation(
        &db,
        operation_id,
        op_state,
        None,
        error_code,
        cleanup_required,
    );
}

async fn finish_cancel(state: &AppState, operation_id: &str) {
    state.tuya_ir_cancels.lock().await.remove(operation_id);
}

async fn emit_ir_updated(state: &AppState, device_id: &str) {
    let _ = state.events.send(crate::domain::CanonicalEvent {
        event_type: "device_updated".into(),
        core_id: state.core_id.clone(),
        device_id: device_id.to_owned(),
        payload: serde_json::json!({"irLibrary": true}),
        timestamp: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    });
}

pub async fn cancel_operation(
    state: &AppState,
    operation_id: &str,
) -> Result<IrOperationView, IrRuntimeError> {
    let operation = {
        let db = state.db.lock().await;
        registry::get_ir_operation(&db, operation_id)
            .map_err(IrRuntimeError::Unprocessable)?
            .ok_or_else(|| IrRuntimeError::NotFound("IR operation not found".into()))?
    };
    if matches!(
        operation.state.as_str(),
        "completed" | "failed" | "timed_out" | "cancelled" | "unknown"
    ) {
        return Ok(operation);
    }
    let token = state
        .tuya_ir_cancels
        .lock()
        .await
        .get(operation_id)
        .cloned();
    if let Some(token) = token {
        token.cancel();
    } else {
        let db = state.db.lock().await;
        let updated = registry::update_ir_operation(
            &db,
            operation_id,
            "cancelled",
            None,
            Some("TUYA_CANCELLED"),
            Some(true),
        )
        .map_err(IrRuntimeError::Unprocessable)?;
        return Ok(updated);
    }
    Ok(operation)
}

pub async fn learn_timeout_default() -> u64 {
    default_learn_timeout_secs()
}

pub fn validate_ir_name_for_report(value: &str) -> String {
    sanitize_identifier(value)
}

pub fn code_metadata_view(code: &IrCodeView) -> serde_json::Value {
    serde_json::json!(code)
}

pub fn remote_metadata_view(remote: &IrRemoteView) -> serde_json::Value {
    serde_json::json!(remote)
}

pub fn encode_playback_for_code(
    raw_code: &str,
    head: Option<&str>,
) -> Result<String, crate::tuya_local_error::TuyaLocalError> {
    playback_payload(raw_code, head, 1)
}

pub const SUPPORTED_ENCODING: &str = IR_ENCODING_WIFI_SYSTEM_BASE64;
