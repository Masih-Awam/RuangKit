//! Sanitized structured diagnostics for Tuya adapters. Messages are bounded,
//! control characters are removed, and callers pass only machine codes/stages
//! rather than raw secrets, frames, keys or IR payloads.

use crate::AppState;
use serde_json::json;

pub fn sanitize_message(input: &str) -> String {
    input
        .chars()
        .filter(|ch| !ch.is_control())
        .take(512)
        .collect()
}

pub fn sanitize_identifier(input: &str) -> String {
    input
        .chars()
        .filter(|ch| !ch.is_control())
        .take(64)
        .collect()
}

pub struct DiagnosticEvent<'a> {
    pub level: &'a str,
    pub module: &'a str,
    pub device_ref: &'a str,
    pub traceparent: &'a str,
    pub error_code: &'a str,
    pub stage: &'a str,
    pub message: &'a str,
}

pub async fn log_diagnostic(state: &AppState, event: DiagnosticEvent<'_>) {
    let DiagnosticEvent {
        level,
        module,
        device_ref,
        traceparent,
        error_code,
        stage,
        message,
    } = event;
    let level = match level {
        "error" | "warn" | "info" | "debug" => level,
        _ => "warn",
    };
    let safe_message = sanitize_message(&format!(
        "code={} stage={} message={}",
        sanitize_identifier(error_code),
        sanitize_identifier(stage),
        sanitize_message(message)
    ));
    let trace = sanitize_identifier(traceparent);
    let device = sanitize_identifier(device_ref);
    let db = state.db.lock().await;
    let _ = db.execute(
        "INSERT INTO core_logs(id,timestamp,level,module,device_id,message,traceparent) VALUES(?1,?2,?3,?4,?5,?6,?7)",
        rusqlite::params![
            uuid::Uuid::new_v4().to_string(),
            chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            level,
            module,
            device,
            safe_message,
            trace,
        ],
    );
}

pub fn computed_trace_id(traceparent: &str) -> String {
    traceparent
        .split('-')
        .nth(1)
        .filter(|value| value.len() == 32 && value.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(|value| value[..16].to_owned())
        .unwrap_or_else(|| "--------".to_owned())
}

pub fn diagnostic_payload(
    error_code: &str,
    stage: &str,
    retryable: bool,
    trace: &str,
) -> serde_json::Value {
    json!({
        "errorCode": sanitize_identifier(error_code),
        "stage": sanitize_identifier(stage),
        "retryable": retryable,
        "traceId": computed_trace_id(trace),
    })
}

#[cfg(test)]
#[path = "../test/diagnostics.rs"]
mod tests;
