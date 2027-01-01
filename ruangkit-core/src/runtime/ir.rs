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
use crate::tuya_session::{LocalSession, SessionEventKind, SessionEventSource, SessionState};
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
    request_id: Option<&str>,
) -> Result<IrOperationView, IrRuntimeError> {
    start_learn_with_climate(
        state,
        device_id,
        remote_name,
        command_name,
        timeout_secs,
        overwrite,
        request_id,
        None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn start_learn_with_climate(
    state: AppState,
    device_id: &str,
    remote_name: &str,
    command_name: &str,
    timeout_secs: Option<u64>,
    overwrite: bool,
    request_id: Option<&str>,
    climate_state: Option<registry::ClimateIrState>,
) -> Result<IrOperationView, IrRuntimeError> {
    if !registry::valid_ir_name(remote_name) || !registry::valid_ir_name(command_name) {
        return Err(IrRuntimeError::Unprocessable(
            "Invalid IR remote or command name".into(),
        ));
    }
    let timeout = timeout_secs
        .unwrap_or_else(default_learn_timeout_secs)
        .clamp(5, 120);
    let request_id = request_id.map(str::trim).filter(|value| !value.is_empty());
    if let Some(request_id) = request_id {
        let existing = {
            let db = state.db.lock().await;
            registry::get_ir_operation_by_request_id(&db, request_id)
                .map_err(IrRuntimeError::Unprocessable)?
        };
        if let Some(existing) = existing {
            if existing.device_id == device_id
                && existing.remote_name == remote_name
                && existing.command_name.as_deref() == Some(command_name)
                && existing.timeout_seconds == timeout
                && existing.overwrite == overwrite
            {
                return Ok(existing);
            }
            return Err(IrRuntimeError::Conflict(
                "TUYA_IR_REQUEST_CONFLICT: requestId was already used with a different learn request"
                    .into(),
            ));
        }
    }
    let (native_id, handle, _profile) = local_session_for_canonical(&state, device_id).await?;
    let status = handle.status();
    if status.state != SessionState::Ready || status.last_inbound_at.is_none() {
        return Err(IrRuntimeError::Unavailable(format!(
            "Tuya Local session is not ready ({})",
            status.state.as_str()
        )));
    }
    let cancel = CancellationToken::new();
    let lease = state
        .device_arbiter
        .try_acquire(
            device_id,
            crate::runtime::operations::OperationKind::IrLearn,
            Some(cancel.clone()),
        )
        .map_err(|busy| {
            IrRuntimeError::Conflict(format!(
                "{}: another IR learn or device operation is active",
                busy.code()
            ))
        })?;
    // Revalidate canonical ownership/readiness after acquiring the lease so a
    // concurrent rotation/disconnect cannot be enrolled into the operation.
    let (native_check, handle_check, _) = local_session_for_canonical(&state, device_id).await?;
    let checked_status = handle_check.status();
    if native_check != native_id
        || handle_check.instance_id() != handle.instance_id()
        || checked_status.state != SessionState::Ready
        || checked_status.generation != status.generation
    {
        return Err(IrRuntimeError::Conflict(
            "TUYA_IR_SESSION_BUSY: device session changed before learn started".into(),
        ));
    }
    let operation = {
        let db = state.db.lock().await;
        registry::create_ir_operation_with_climate(
            &db,
            device_id,
            remote_name,
            command_name,
            timeout,
            overwrite,
            request_id,
            climate_state.as_ref(),
        )
        .map_err(|error| {
            if error.contains("TUYA_IR_REQUEST_CONFLICT")
                || error.contains("TUYA_IR_SESSION_BUSY")
                || error.contains("already active")
            {
                IrRuntimeError::Conflict(error)
            } else if error.contains("not found") || error.contains("removed") {
                IrRuntimeError::NotFound(error)
            } else {
                IrRuntimeError::Unprocessable(error)
            }
        })?
    };
    if operation.state != "queued" {
        return Ok(operation);
    }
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
            lease,
        )
        .await;
    });
    Ok(operation)
}

struct IrActiveGuard(LocalSession);

impl Drop for IrActiveGuard {
    fn drop(&mut self) {
        self.0.set_ir_active(false);
    }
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
    _lease: crate::runtime::operations::OperationLease,
) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(timeout_secs);
    let status = handle.status();
    if status.state != SessionState::Ready || status.last_inbound_at.is_none() {
        update_op(
            &state,
            &operation_id,
            "failed",
            Some("TUYA_LAN_UNREACHABLE"),
            Some(false),
        )
        .await;
        finish_cancel(&state, &operation_id).await;
        return;
    }
    let generation = status.generation;
    let mut armed_generation = generation;
    let mut boundary = handle.event_cursor();
    let mut events = handle.subscribe();
    handle.set_ir_active(true);
    let _active = IrActiveGuard(handle.clone());
    update_op(&state, &operation_id, "arming", None, Some(false)).await;
    let mut possibly_sent = false;
    let mut arm_failure: Option<(&'static str, &'static str)> = None;
    if cancel.is_cancelled() || shutdown.is_cancelled() {
        arm_failure = Some(("cancelled", "TUYA_CANCELLED"));
    } else if tokio::time::Instant::now() >= deadline {
        arm_failure = Some(("timed_out", "TUYA_IR_LEARN_TIMEOUT"));
    } else {
        let send_result = handle
            .set_dp_fenced(
                DP_IR_CONTROL,
                Value::String(study_start_payload()),
                crate::tuya_session::SetDpOptions {
                    expected_generation: Some(generation),
                    deadline: Some(deadline),
                    cancel: Some(cancel.clone()),
                },
            )
            .await;
        match send_result {
            Ok(receipt) => {
                // Actual actor send boundary; stale DP202 dispatched before
                // this sequence is ignored and immediate post-send push kept.
                boundary = receipt.boundary_sequence;
                armed_generation = receipt.generation;
                possibly_sent = true;
            }
            Err(error) => {
                // Typed before-send vs possibly-sent evidence from the actor.
                possibly_sent = error.write_may_be_sent;
                let op_state = match error.code {
                    crate::tuya_local_error::TuyaLocalErrorCode::Cancelled => "cancelled",
                    crate::tuya_local_error::TuyaLocalErrorCode::LanTimeout
                        if !error.write_may_be_sent =>
                    {
                        "timed_out"
                    }
                    _ => "failed",
                };
                let code = if op_state == "cancelled" {
                    "TUYA_CANCELLED"
                } else if op_state == "timed_out" {
                    "TUYA_IR_LEARN_TIMEOUT"
                } else {
                    error.code_str()
                };
                arm_failure = Some((op_state, code));
                log_diagnostic(
                    &state,
                    DiagnosticEvent {
                        level: "warn",
                        module: "tuya_ir",
                        device_ref: &device_id,
                        traceparent: "",
                        error_code: error.code_str(),
                        stage: error.stage,
                        message: if possibly_sent {
                            "IR learn arming failed after possible transmission"
                        } else {
                            "IR learn could not arm study mode before transmission"
                        },
                    },
                )
                .await;
            }
        }
    }
    if let Some((op_state, error_code)) = arm_failure {
        // Uncertain outcomes are never reported as confirmed cleanup.
        let cleanup_ok = if possibly_sent {
            cleanup_study_fenced(&handle, armed_generation).await
        } else {
            true
        };
        let cleanup_pending = possibly_sent && !cleanup_ok;
        update_op(
            &state,
            &operation_id,
            op_state,
            Some(error_code),
            Some(cleanup_pending),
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
                stage: "learn_arm",
                message: &format!(
                    "IR learn ended in state {op_state}; cleanup {}",
                    if cleanup_pending {
                        "pending"
                    } else {
                        "confirmed or unnecessary"
                    }
                ),
            },
        )
        .await;
        finish_cancel(&state, &operation_id).await;
        return;
    }
    update_op(&state, &operation_id, "waiting", None, Some(false)).await;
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
                    Ok(event) => {
                        if event.generation != armed_generation {
                            terminal = Some(("failed", "TUYA_UNKNOWN_OUTCOME"));
                            break;
                        }
                        match event.kind {
                            SessionEventKind::Dps(dps) => {
                                // Accept only fresh, unsolicited, post-boundary
                                // reports from the armed generation. Query
                                // snapshots and pre-arm/duplicate pushes never
                                // complete a study.
                                if event.sequence <= boundary
                                    || event.source != SessionEventSource::UnsolicitedStatus
                                {
                                    continue;
                                }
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
                                if !matches!(status.state, SessionState::Ready)
                                    && status.generation == armed_generation
                                {
                                    terminal = Some(("failed", "TUYA_UNKNOWN_OUTCOME"));
                                    break;
                                }
                            }
                            SessionEventKind::SendBoundary { .. } | SessionEventKind::Liveness => {}
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        terminal = Some(("failed", "TUYA_UNKNOWN_OUTCOME"));
                        break;
                    }
                    Err(broadcast::error::RecvError::Closed) => {
                        terminal = Some(("failed", "TUYA_UNKNOWN_OUTCOME"));
                        break;
                    }
                }
            }
        }
    }
    update_op(&state, &operation_id, "cleaning", None, Some(true)).await;
    let cleanup_ok = if captured.is_some() || possibly_sent {
        cleanup_study_fenced(&handle, armed_generation).await
    } else {
        true
    };
    drop(_active);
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
                } else if error.contains("TUYA_IR_OPERATION_TERMINAL") {
                    "TUYA_IR_OPERATION_TERMINAL"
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
        let cleanup_pending = !cleanup_ok;
        update_op(
            &state,
            &operation_id,
            op_state,
            Some(error_code),
            Some(cleanup_pending),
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
                    if cleanup_pending {
                        "pending"
                    } else {
                        "confirmed"
                    }
                ),
            },
        )
        .await;
    }
    let _ = (native_id, remote_name, command_name);
    finish_cancel(&state, &operation_id).await;
}

async fn cleanup_study_fenced(handle: &LocalSession, expected_generation: u64) -> bool {
    let status = handle.status();
    if status.state != SessionState::Ready
        || status.generation != expected_generation
        || status.last_inbound_at.is_none()
    {
        return false;
    }
    let timeout =
        Duration::from_millis(env_timeout("CORE_TUYA_IR_CLEANUP_TIMEOUT_SECONDS", 3).min(5) * 1000);
    matches!(
        tokio::time::timeout(
            Duration::from_millis(
                env_timeout("CORE_TUYA_IR_CLEANUP_TIMEOUT_SECONDS", 3).min(5) * 1000
            ),
            handle.set_dp_fenced(
                DP_IR_CONTROL,
                Value::String(study_exit_payload()),
                crate::tuya_session::SetDpOptions {
                    expected_generation: Some(expected_generation),
                    deadline: Some(tokio::time::Instant::now() + timeout),
                    cancel: None,
                },
            )
        )
        .await,
        Ok(Ok(_))
    )
}

async fn cleanup_study(handle: &LocalSession) -> bool {
    let generation = handle.status().generation;
    cleanup_study_fenced(handle, generation).await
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
        timestamp: crate::time_util::now_iso(),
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

/// Confirm a pending IR cleanup by re-sending the study-exit command through
/// the same ready session. Only an acknowledged protocol acceptance clears
/// `cleanup_required`; failures leave the operation pending for retry.
pub async fn remediate_operation(
    state: &AppState,
    operation_id: &str,
) -> Result<IrOperationView, IrRuntimeError> {
    let operation = {
        let db = state.db.lock().await;
        registry::get_ir_operation(&db, operation_id)
            .map_err(IrRuntimeError::Unprocessable)?
            .ok_or_else(|| IrRuntimeError::NotFound("IR operation not found".into()))?
    };
    if !operation.cleanup_required {
        return Ok(operation);
    }
    if !matches!(
        operation.state.as_str(),
        "completed" | "failed" | "timed_out" | "cancelled" | "unknown"
    ) {
        return Err(IrRuntimeError::Conflict(
            "IR operation is still active".into(),
        ));
    }
    let (_native_id, handle, _profile) =
        local_session_for_canonical(state, &operation.device_id).await?;
    if handle.status().state != SessionState::Ready {
        return Err(IrRuntimeError::Unavailable(
            "Tuya Local session is not ready for cleanup remediation".into(),
        ));
    }
    let lease = state
        .device_arbiter
        .try_acquire(
            &operation.device_id,
            crate::runtime::operations::OperationKind::IrLearn,
            None,
        )
        .map_err(|busy| IrRuntimeError::Conflict(format!("{}: device busy", busy.code())))?;
    let _ = &lease;
    if !cleanup_study(&handle).await {
        return Err(IrRuntimeError::Unavailable(
            "TUYA_IR_CLEANUP_FAILED: study-exit command was not acknowledged".into(),
        ));
    }
    let updated = {
        let db = state.db.lock().await;
        registry::mark_ir_cleanup_confirmed(&db, operation_id)
            .map_err(IrRuntimeError::Unprocessable)?
    };
    let _ = emit_ir_updated(state, &updated.device_id).await;
    Ok(updated)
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
