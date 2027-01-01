//! Tuya LAN discovery API. Protocol parsing/listeners live in the Local adapter
//! crate; this module is thin orchestration, legacy response compatibility and
//! sanitized diagnostics.

use crate::api::auth::TraceContext;
use crate::api::util::problem_typed;
use crate::diagnostics::{log_diagnostic, DiagnosticEvent};
use crate::AppState;
use axum::{
    extract::{Extension, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::time::Duration;

use crate::tuya_discovery::{discover as adapter_discover, DiscoveryOptions};
#[cfg(test)]
pub(crate) fn discovery_ip_in_subnet(cidr: &str, raw_ip: &str) -> bool {
    crate::tuya_discovery::discovery_ip_in_subnet(cidr, raw_ip)
}

pub(crate) async fn discover(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    discover_inner(state, body, trace.traceparent, false).await
}

pub(crate) async fn discover_named(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    Json(body): Json<Value>,
) -> Response {
    discover_inner(state, body, trace.traceparent, true).await
}

async fn discover_inner(state: AppState, body: Value, trace: String, named: bool) -> Response {
    let options = match discovery_options(&state, &body).await {
        Ok(options) => options,
        Err(message) => {
            return problem_typed(
                StatusCode::BAD_REQUEST,
                "Invalid Tuya discovery request",
                &message,
                &trace,
                "TUYA_INVALID_REQUEST",
                "discover_options",
                false,
            )
        }
    };
    let force_scan = options.force_scan;
    match adapter_discover(options).await {
        Ok(outcome) => {
            if outcome.port_diagnostics.iter().any(|diag| !diag.bound) {
                log_diagnostic(
                    &state,
                    DiagnosticEvent {
                        level: "warn",
                        module: "tuya_discovery",
                        device_ref: "tuya_local",
                        traceparent: &trace,
                        error_code: "TUYA_DISCOVERY_PARTIAL",
                        stage: "discover_ports",
                        message: &outcome
                            .port_diagnostics
                            .iter()
                            .filter(|diag| !diag.bound)
                            .map(|diag| format!("port {} unavailable", diag.port))
                            .collect::<Vec<_>>()
                            .join("; "),
                    },
                )
                .await;
            }
            if named {
                let mut payload = outcome.to_json();
                payload["ok"] = Value::Bool(true);
                payload["forceScan"] = Value::Bool(force_scan);
                payload["diagnostic"] = json!({"traceId": trace.get(3..11).unwrap_or("--------")});
                return Json(payload).into_response();
            }
            let devices: Vec<Value> = outcome
                .candidates
                .iter()
                .map(|candidate| {
                    json!({
                        "id": candidate.id,
                        "ip": candidate.ip,
                        "version": candidate.version,
                        "productKey": candidate.product_key,
                        "port": candidate.port,
                        "source": candidate.source,
                        "verified": false,
                        "identityConfidence": candidate.identity_confidence,
                        "conflict": candidate.conflict,
                        "tcpOpen": candidate.tcp_open,
                    })
                })
                .collect();
            Json(json!({
                "ok": true,
                "devices": devices,
                "candidates": outcome.to_json()["candidates"],
                "portDiagnostics": outcome.to_json()["portDiagnostics"],
                "partialErrors": outcome.partial_errors,
                "subnets": outcome.subnets,
            }))
            .into_response()
        }
        Err(error) => {
            log_diagnostic(
                &state,
                DiagnosticEvent {
                    level: "warn",
                    module: "tuya_discovery",
                    device_ref: "tuya_local",
                    traceparent: &trace,
                    error_code: error.code_str(),
                    stage: error.stage,
                    message: &error.detail,
                },
            )
            .await;
            if named {
                problem_typed(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Tuya LAN discovery failed",
                    &error.detail,
                    &trace,
                    error.code_str(),
                    error.stage,
                    error.retryable,
                )
            } else {
                (
                    StatusCode::BAD_REQUEST,
                    Json(json!({
                        "ok": false,
                        "error": error.detail,
                        "errorCode": error.code_str(),
                        "stage": error.stage,
                        "retryable": error.retryable,
                    })),
                )
                    .into_response()
            }
        }
    }
}

pub(crate) async fn discovery_options(
    state: &AppState,
    body: &Value,
) -> Result<DiscoveryOptions, String> {
    let object = body
        .as_object()
        .ok_or_else(|| "Discovery request must be a JSON object".to_owned())?;
    let string_field = |key: &str| -> Result<Option<String>, String> {
        match object.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(value))
                if !value.chars().any(char::is_control) && value.len() <= 128 =>
            {
                Ok(Some(value.clone()))
            }
            _ => Err(format!("{key} must be a bounded string")),
        }
    };
    let subnet = string_field("subnet")?.or_else(|| {
        std::env::var("TUYA_LAN_SUBNET")
            .ok()
            .filter(|value| !value.is_empty())
    });
    let interface = string_field("interface")?;
    let fast = object.get("fast").and_then(Value::as_bool).unwrap_or(false);
    let timeout_ms = object
        .get("timeoutMs")
        .and_then(Value::as_u64)
        .unwrap_or(if fast { 5000 } else { 10000 });
    if !(100..=25_000).contains(&timeout_ms) {
        return Err("timeoutMs must be within 100..25000".into());
    }
    let force_scan = object
        .get("forceScan")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let scan_subnet = string_field("scanSubnet")?;
    let max_scan_hosts = object
        .get("maxHosts")
        .and_then(Value::as_u64)
        .unwrap_or(64)
        .clamp(1, 1024) as usize;
    let scan_concurrency = object
        .get("concurrency")
        .and_then(Value::as_u64)
        .unwrap_or(8)
        .clamp(1, 64) as usize;
    let (allow_loopback_test, _) = crate::runtime::sessions::tuya_test_seams();
    let test_bind_ports = std::env::var("RUANGKIT_TUYA_DISCOVERY_TEST_PORTS")
        .ok()
        .filter(|_| allow_loopback_test)
        .and_then(|value| {
            let parts: Vec<u16> = value
                .split(',')
                .filter_map(|part| part.trim().parse::<u16>().ok())
                .collect();
            (parts.len() == 3).then(|| [parts[0], parts[1], parts[2]])
        });
    let test_target = std::env::var("RUANGKIT_TUYA_DISCOVERY_TEST_TARGET")
        .ok()
        .filter(|_| allow_loopback_test)
        .and_then(|value| value.parse::<SocketAddr>().ok());
    let skip_tcp_ips = active_session_ips(state).await;
    Ok(DiscoveryOptions {
        subnet,
        interface,
        timeout: Duration::from_millis(timeout_ms),
        fast,
        force_scan,
        scan_subnet,
        max_scan_hosts,
        scan_concurrency,
        allow_loopback_test,
        skip_tcp_ips,
        test_bind_ports,
        test_target,
        test_interfaces: None,
        test_interface_cidrs: None,
    })
}

async fn active_session_ips(state: &AppState) -> Vec<std::net::Ipv4Addr> {
    let native_ids: Vec<String> = state.tuya_sessions.lock().await.keys().cloned().collect();
    if native_ids.is_empty() {
        return Vec::new();
    }
    let db = state.db.lock().await;
    let mut ips = Vec::new();
    for id in native_ids {
        if let Ok(ip) = db.query_row(
            "SELECT ip FROM tuya_local_devices WHERE device_id=?1",
            [id],
            |row| row.get::<_, String>(0),
        ) {
            if let Ok(parsed) = ip.parse::<std::net::Ipv4Addr>() {
                ips.push(parsed);
            }
        }
    }
    ips
}

/// Legacy helper retained for the isolated console/state callers; returns
/// unverified candidate summaries and never enrolls devices.
pub(crate) async fn discover_devices(subnet: &str) -> Result<Vec<Value>, &'static str> {
    let outcome = adapter_discover(DiscoveryOptions {
        subnet: Some(subnet.to_owned()),
        ..DiscoveryOptions::default()
    })
    .await
    .map_err(|error| match error.code {
        crate::tuya_local_error::TuyaLocalErrorCode::InvalidRequest => "Invalid discovery subnet",
        _ => "Tuya LAN discovery failed",
    })?;
    Ok(outcome
        .candidates
        .iter()
        .filter(|candidate| !candidate.id.is_empty())
        .map(|candidate| {
            json!({
                "id": candidate.id,
                "ip": candidate.ip,
                "version": candidate.version,
                "verified": false,
                "status": "candidate",
            })
        })
        .collect())
}

// Compatibility helpers kept for existing API unit tests and callers.
#[cfg(test)]
pub(crate) fn discovery_broadcast(cidr: &str) -> Result<SocketAddr, &'static str> {
    crate::tuya_discovery::discovery_broadcast(cidr)
}

#[cfg(test)]
pub(crate) fn valid_discovery_source_port(_actual: u16, _expected: u16) -> bool {
    // Discovery responses may legitimately originate from ephemeral ports;
    // the source port is never used as identity or authentication.
    true
}

#[cfg(test)]
pub(crate) fn parse_discovery_response(
    bytes: &[u8],
    peer: SocketAddr,
    subnet: &str,
    allow_loopback_test: bool,
) -> Option<(String, Value)> {
    let subnet = crate::tuya_discovery::Ipv4Cidr::parse(subnet).or_else(|| {
        if allow_loopback_test && subnet.starts_with("127.") {
            let ip: std::net::Ipv4Addr = subnet.split('/').next()?.parse().ok()?;
            Some(crate::tuya_discovery::Ipv4Cidr::from_loopback_test(ip))
        } else {
            None
        }
    })?;
    let (id, value) =
        crate::tuya_discovery::parse_discovery_packet(bytes, peer, &[subnet], allow_loopback_test)?;
    Some((
        id,
        json!({
            "id": value.get("id").cloned().unwrap_or(Value::Null),
            "ip": value.get("ip").cloned().unwrap_or(Value::Null),
            "version": value.get("version").cloned().unwrap_or(Value::Null),
        }),
    ))
}

#[cfg(test)]
pub(crate) async fn discover_on_udp_inner(
    target: SocketAddr,
    port: u16,
    source_port: u16,
    subnet: &str,
    allow_loopback_test: bool,
) -> Result<Vec<Value>, crate::tuya_local_error::TuyaLocalError> {
    crate::tuya_discovery::discover_on_udp_inner(
        target,
        port,
        source_port,
        subnet,
        allow_loopback_test,
    )
    .await
}

pub(crate) fn valid_tuya_device_id(value: &str) -> bool {
    (4..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

#[cfg(test)]
#[path = "../../test/api/tuya.rs"]
mod tests;
