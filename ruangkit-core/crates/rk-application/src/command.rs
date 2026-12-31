//! Canonical command router against application-owned repository, adapter
//! dispatch and event ports. Commands are validated against the canonical
//! capability model, deduplicated per principal/requestId, serialized per
//! device, and only marked confirmed from observed state.

use futures_util::future::BoxFuture;
use rk_domain::{
    parse_expiry, validate_capability_value, validate_command_identity, values_equal, Capability,
    CapabilityKind, CommandRequest, CommandStatus, CommandView,
};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

#[derive(Debug)]
pub enum CommandError {
    BadRequest(String),
    Unprocessable(String),
    NotFound(String),
    Conflict(String),
    Unavailable(String),
}

#[derive(Debug)]
pub struct SubmitOutcome {
    pub command: CommandView,
    pub replay: bool,
}

#[derive(Clone, Debug)]
pub struct DispatchBinding {
    pub adapter: String,
    pub native_id: String,
    pub mapping: Value,
}

#[derive(Clone, Debug, Default)]
pub struct DispatchReceipt {
    /// Actual adapter/session generation that accepted the write, when the
    /// adapter exposes generation-fenced ownership.
    pub generation: Option<u64>,
    /// Actual actor/client send timestamp when available.
    pub sent_at: Option<String>,
    /// Actor event boundary sequence for correlation when available.
    pub boundary_sequence: Option<u64>,
    /// Cloud/account config revision used for admission, when applicable.
    pub config_revision: Option<i64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DispatchFailureKind {
    NotSent,
    Rejected,
    UnknownOutcome,
}

#[derive(Clone, Debug)]
pub struct DispatchFailure {
    pub kind: DispatchFailureKind,
    pub code: String,
    pub stage: String,
    pub message: String,
}

impl DispatchFailure {
    pub fn new(
        kind: DispatchFailureKind,
        code: impl Into<String>,
        stage: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            kind,
            code: code.into(),
            stage: stage.into(),
            message: message.into(),
        }
    }

    pub fn not_sent(
        code: impl Into<String>,
        stage: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Self::new(DispatchFailureKind::NotSent, code, stage, message)
    }

    pub fn rejected(
        code: impl Into<String>,
        stage: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Self::new(DispatchFailureKind::Rejected, code, stage, message)
    }

    pub fn unknown_outcome(
        code: impl Into<String>,
        stage: impl Into<String>,
        message: impl Into<String>,
    ) -> Self {
        Self::new(DispatchFailureKind::UnknownOutcome, code, stage, message)
    }

    pub fn kind_str(&self) -> &'static str {
        match self.kind {
            DispatchFailureKind::NotSent => "not_sent",
            DispatchFailureKind::Rejected => "rejected",
            DispatchFailureKind::UnknownOutcome => "unknown_outcome",
        }
    }

    pub fn safe_error(&self) -> String {
        format!("{} at {}: {}", self.code, self.stage, self.message)
            .chars()
            .filter(|ch| !ch.is_control())
            .take(256)
            .collect()
    }
}

/// Application-owned repository port for command validation and journal state.
pub trait CommandRepository: Send + Sync {
    fn cleanup_expired_commands(&self) -> BoxFuture<'_, ()>;
    fn find_command_by_request<'a>(
        &'a self,
        principal: &'a str,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>>;
    fn device_exists<'a>(&'a self, device_id: &'a str) -> BoxFuture<'a, Result<bool, String>>;
    fn capability_for<'a>(
        &'a self,
        device_id: &'a str,
        endpoint: &'a str,
        capability_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<Capability>, String>>;
    #[allow(clippy::too_many_arguments)]
    fn insert_command<'a>(
        &'a self,
        device_id: &'a str,
        principal: &'a str,
        request_id: &'a str,
        capability_id: &'a str,
        endpoint: &'a str,
        value: &'a Value,
        ttl_seconds: i64,
        execution_expires_at: Option<&'a str>,
    ) -> BoxFuture<'a, Result<CommandView, String>>;
    fn update_command_status<'a>(
        &'a self,
        command_id: &'a str,
        status: CommandStatus,
        error: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>>;
    #[allow(clippy::too_many_arguments)]
    fn update_command_outcome<'a>(
        &'a self,
        command_id: &'a str,
        status: CommandStatus,
        error: Option<&'a str>,
        error_code: Option<&'a str>,
        error_stage: Option<&'a str>,
        error_kind: Option<&'a str>,
        dispatch_generation: Option<u64>,
        sent_at: Option<&'a str>,
        dispatch_config_revision: Option<i64>,
        dispatch_boundary_sequence: Option<u64>,
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>>;
    fn get_command<'a>(
        &'a self,
        command_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>>;
    fn confirm_from_fresh_state<'a>(
        &'a self,
        _command_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>> {
        Box::pin(async { Ok(None) })
    }
}

/// Application-owned port that resolves adapter readiness/bindings and
/// performs concrete adapter dispatch/confirmation.
pub trait CommandDispatcher: Send + Sync {
    fn select_binding<'a>(
        &'a self,
        device_id: &'a str,
        endpoint: &'a str,
        capability_id: &'a str,
    ) -> BoxFuture<'a, Result<Result<DispatchBinding, CommandError>, String>>;
    #[allow(clippy::too_many_arguments)]
    fn dispatch<'a>(
        &'a self,
        binding: &'a DispatchBinding,
        device_id: &'a str,
        capability: &'a Capability,
        value: &'a Value,
        expires_at: &'a str,
    ) -> BoxFuture<'a, Result<DispatchReceipt, DispatchFailure>>;
    fn confirm<'a>(
        &'a self,
        command_id: &'a str,
        device_id: &'a str,
        binding: &'a DispatchBinding,
    ) -> BoxFuture<'a, ()>;
}

/// Application-owned event sink; concrete runtime wires this to its bus.
pub trait CommandEvents: Send + Sync {
    fn emit_command_updated(&self, command: &CommandView);
}

#[derive(Default)]
pub struct CommandLocks {
    locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
}

impl CommandLocks {
    pub fn lock_for(&self, device_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut locks = self.locks.lock().expect("command lock table poisoned");
        if locks.len() > 4096 {
            locks.retain(|_, lock| Arc::strong_count(lock) > 1);
        }
        locks
            .entry(device_id.to_owned())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }
}

fn command_timeout_seconds() -> u64 {
    std::env::var("CORE_COMMAND_TIMEOUT_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(30)
        .clamp(1, 300)
}

fn command_ttl_seconds() -> i64 {
    std::env::var("CORE_COMMAND_RETENTION_SECONDS")
        .ok()
        .and_then(|value| value.parse::<i64>().ok())
        .unwrap_or(3600)
        .clamp(300, 86_400)
}

#[derive(Clone)]
pub struct CommandService {
    repository: Arc<dyn CommandRepository>,
    dispatcher: Arc<dyn CommandDispatcher>,
    events: Arc<dyn CommandEvents>,
    locks: Arc<CommandLocks>,
    shutdown: CancellationToken,
}

impl CommandService {
    pub fn new(
        repository: Arc<dyn CommandRepository>,
        dispatcher: Arc<dyn CommandDispatcher>,
        events: Arc<dyn CommandEvents>,
        locks: Arc<CommandLocks>,
        shutdown: CancellationToken,
    ) -> Self {
        Self {
            repository,
            dispatcher,
            events,
            locks,
            shutdown,
        }
    }

    pub fn emit_command_event(&self, command: &CommandView) {
        self.events.emit_command_updated(command);
    }

    pub async fn submit_command(
        &self,
        device_id: &str,
        principal: &str,
        request: CommandRequest,
    ) -> Result<SubmitOutcome, CommandError> {
        let endpoint = request.endpoint.clone().unwrap_or_default();
        validate_command_identity(&request.request_id, &request.capability, &endpoint)
            .map_err(CommandError::BadRequest)?;
        if !rk_domain::valid_device_id(device_id) {
            return Err(CommandError::BadRequest("Invalid device ID".into()));
        }
        if let Some(value) = &request.expires_at {
            parse_expiry(value).map_err(|error| {
                if error == "Command request is expired" {
                    CommandError::Unprocessable(error)
                } else {
                    CommandError::BadRequest(error)
                }
            })?;
        }
        let capability_id = request.capability.clone();
        let value = request.value.clone();
        let request_id = request.request_id.clone();
        let ttl = command_ttl_seconds();

        self.repository.cleanup_expired_commands().await;
        if let Some(existing) = self
            .repository
            .find_command_by_request(principal, &request_id)
            .await
            .map_err(CommandError::BadRequest)?
        {
            let existing_endpoint = existing.endpoint.clone().unwrap_or_default();
            if existing.device_id == device_id
                && existing.capability == capability_id
                && existing_endpoint == endpoint
                && values_equal(&existing.value, &value)
            {
                let mut replay = existing;
                replay.idempotent_replay = Some(true);
                return Ok(SubmitOutcome {
                    command: replay,
                    replay: true,
                });
            }
            return Err(CommandError::Conflict(
                "requestId was already used with a different command payload".into(),
            ));
        }
        if !self
            .repository
            .device_exists(device_id)
            .await
            .map_err(CommandError::BadRequest)?
        {
            return Err(CommandError::NotFound("Unknown device".into()));
        }
        let capability = self
            .repository
            .capability_for(device_id, &endpoint, &capability_id)
            .await
            .map_err(CommandError::BadRequest)?
            .ok_or_else(|| CommandError::Unprocessable("Unknown capability".into()))?;
        if capability.kind == CapabilityKind::Event {
            return Err(CommandError::Unprocessable(
                "Event capabilities cannot be commanded".into(),
            ));
        }
        validate_capability_value(&capability, &value).map_err(CommandError::Unprocessable)?;
        match self
            .dispatcher
            .select_binding(device_id, &endpoint, &capability_id)
            .await
            .map_err(CommandError::BadRequest)?
        {
            Ok(_) => {}
            Err(error) => return Err(error),
        }
        let command = self
            .repository
            .insert_command(
                device_id,
                principal,
                &request_id,
                &capability_id,
                &endpoint,
                &value,
                ttl,
                request.expires_at.as_deref(),
            )
            .await
            .map_err(CommandError::BadRequest)?;
        self.emit_command_event(&command);

        let service = self.clone();
        let command_id = command.id.clone();
        let device_id = device_id.to_owned();
        let endpoint = endpoint.clone();
        tokio::spawn(async move {
            service
                .run_dispatch(command_id, device_id, endpoint, capability, value)
                .await;
        });
        Ok(SubmitOutcome {
            command,
            replay: false,
        })
    }

    async fn run_dispatch(
        self,
        command_id: String,
        device_id: String,
        endpoint: String,
        capability: Capability,
        value: Value,
    ) {
        let lock = self.locks.lock_for(&device_id);
        let _guard = lock.lock().await;
        if self.shutdown.is_cancelled() {
            self.fail_command_code(
                &command_id,
                "TUYA_SHUTDOWN",
                "shutdown",
                "not_sent",
                "Core is shutting down; command was not sent",
            )
            .await;
            return;
        }
        let command_row = match self.repository.get_command(&command_id).await {
            Ok(Some(command)) => command,
            _ => return,
        };
        if command_row.status != CommandStatus::Accepted {
            return;
        }
        if command_row
            .execution_expires_at
            .as_deref()
            .is_some_and(|expires| rk_domain::parse_expiry(expires).is_err())
        {
            self.fail_command_code(
                &command_id,
                "TUYA_COMMAND_EXPIRED",
                "expiry",
                "not_sent",
                "Command expired before dispatch",
            )
            .await;
            return;
        }
        let binding = match self.repository.device_exists(&device_id).await {
            Ok(true) => match self
                .dispatcher
                .select_binding(&device_id, &endpoint, &capability.id)
                .await
            {
                Ok(Ok(binding)) => binding,
                Ok(Err(error)) => {
                    self.fail_command(&command_id, &command_error_detail(&error))
                        .await;
                    return;
                }
                Err(error) => {
                    self.fail_command(&command_id, &error).await;
                    return;
                }
            },
            Ok(false) => {
                self.fail_command(&command_id, "Device was removed before dispatch")
                    .await;
                return;
            }
            Err(error) => {
                self.fail_command(&command_id, &error).await;
                return;
            }
        };
        if command_row
            .execution_expires_at
            .as_deref()
            .is_some_and(|expires| rk_domain::parse_expiry(expires).is_err())
        {
            self.fail_command_code(
                &command_id,
                "TUYA_COMMAND_EXPIRED",
                "expiry",
                "not_sent",
                "Command expired before transmission",
            )
            .await;
            return;
        }
        let execution_expiry = command_row.execution_expires_at.clone().unwrap_or_default();
        let result = self
            .dispatcher
            .dispatch(&binding, &device_id, &capability, &value, &execution_expiry)
            .await;
        match result {
            Ok(receipt) => {
                if capability.kind == CapabilityKind::Action {
                    // Documented contract: for stateless Actions, Confirmed
                    // means the adapter/protocol accepted the action request;
                    // it never claims physical appliance actuation or state.
                    if let Ok(Some(updated)) = self
                        .repository
                        .update_command_outcome(
                            &command_id,
                            CommandStatus::Confirmed,
                            None,
                            None,
                            None,
                            None,
                            receipt.generation,
                            receipt.sent_at.as_deref(),
                            receipt.config_revision,
                            receipt.boundary_sequence,
                        )
                        .await
                    {
                        if updated.status == CommandStatus::Confirmed {
                            self.emit_command_event(&updated);
                        }
                    }
                    return;
                }
                if let Ok(Some(updated)) = self
                    .repository
                    .update_command_outcome(
                        &command_id,
                        CommandStatus::Dispatched,
                        None,
                        None,
                        None,
                        None,
                        receipt.generation,
                        receipt.sent_at.as_deref(),
                        receipt.config_revision,
                        receipt.boundary_sequence,
                    )
                    .await
                {
                    if updated.status == CommandStatus::Dispatched {
                        self.emit_command_event(&updated);
                    }
                }
                if let Ok(Some(confirmed)) =
                    self.repository.confirm_from_fresh_state(&command_id).await
                {
                    if confirmed.status == CommandStatus::Confirmed {
                        self.emit_command_event(&confirmed);
                    }
                }
                self.dispatcher
                    .confirm(&command_id, &device_id, &binding)
                    .await;
                self.spawn_timeout(command_id);
            }
            Err(failure) => {
                let status = match failure.kind {
                    DispatchFailureKind::UnknownOutcome => CommandStatus::Unknown,
                    DispatchFailureKind::NotSent | DispatchFailureKind::Rejected => {
                        CommandStatus::Failed
                    }
                };
                let safe = failure.safe_error();
                if let Ok(Some(updated)) = self
                    .repository
                    .update_command_outcome(
                        &command_id,
                        status,
                        Some(&safe),
                        Some(&failure.code),
                        Some(&failure.stage),
                        Some(failure.kind_str()),
                        None,
                        None,
                        None,
                        None,
                    )
                    .await
                {
                    if updated.status == status {
                        self.emit_command_event(&updated);
                    }
                }
            }
        }
    }

    async fn fail_command(&self, command_id: &str, message: &str) {
        self.fail_command_code(
            command_id,
            "TUYA_DISPATCH_FAILED",
            "select_binding",
            "not_sent",
            message,
        )
        .await;
    }

    async fn fail_command_code(
        &self,
        command_id: &str,
        code: &str,
        stage: &str,
        kind: &str,
        message: &str,
    ) {
        let safe: String = message.chars().take(256).collect();
        if let Ok(Some(updated)) = self
            .repository
            .update_command_outcome(
                command_id,
                CommandStatus::Failed,
                Some(&safe),
                Some(code),
                Some(stage),
                Some(kind),
                None,
                None,
                None,
                None,
            )
            .await
        {
            if updated.status == CommandStatus::Failed {
                self.emit_command_event(&updated);
            }
        }
    }

    fn spawn_timeout(&self, command_id: String) {
        let service = self.clone();
        tokio::spawn(async move {
            let timeout = std::time::Duration::from_secs(command_timeout_seconds());
            tokio::select! {
                _ = service.shutdown.cancelled() => return,
                _ = tokio::time::sleep(timeout) => {}
            }
            let Ok(Some(command)) = service.repository.get_command(&command_id).await else {
                return;
            };
            if command.status == CommandStatus::Dispatched {
                if let Ok(Some(updated)) = service
                    .repository
                    .update_command_outcome(
                        &command_id,
                        CommandStatus::Timeout,
                        Some("Device confirmation was not observed before the command timeout"),
                        None,
                        None,
                        None,
                        None,
                        None,
                        None,
                        None,
                    )
                    .await
                {
                    if updated.status == CommandStatus::Timeout {
                        service.emit_command_event(&updated);
                    }
                }
            }
        });
    }
}

fn command_error_detail(error: &CommandError) -> String {
    match error {
        CommandError::BadRequest(message)
        | CommandError::Unprocessable(message)
        | CommandError::NotFound(message)
        | CommandError::Conflict(message)
        | CommandError::Unavailable(message) => message.clone(),
    }
}

#[cfg(test)]
#[path = "../test/command.rs"]
mod tests;
