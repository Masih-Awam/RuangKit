use axum::{
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};

pub(crate) fn valid_traceparent(value: &str) -> bool {
    let parts: Vec<_> = value.split('-').collect();
    parts.len() == 4
        && parts[0] == "00"
        && parts[1].len() == 32
        && parts[2].len() == 16
        && parts[3].len() == 2
        && parts
            .iter()
            .skip(1)
            .all(|v| v.bytes().all(|b| b.is_ascii_hexdigit()))
}

pub(crate) fn make_traceparent() -> String {
    let mut bytes = [0u8; 24];
    use rand::{rngs::OsRng, RngCore};
    let _ = OsRng.try_fill_bytes(&mut bytes);
    let h: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!("00-{}-{}-01", &h[..32], &h[32..])
}

pub(crate) fn problem(status: StatusCode, title: &str, detail: &str, trace: &str) -> Response {
    let body = json!({"type":format!("https://ruangkit.io/problems/{}", title.to_lowercase().replace(' ', "-")),"title":title,"status":status.as_u16(),"detail":detail,"traceId":trace.get(3..11).unwrap_or("--------")});
    (
        status,
        [(header::CONTENT_TYPE, "application/problem+json")],
        Json(body),
    )
        .into_response()
}

/// RFC 9457 problem response with additive sanitized Tuya diagnostic fields.
pub(crate) fn problem_typed(
    status: StatusCode,
    title: &str,
    detail: &str,
    trace: &str,
    error_code: &str,
    stage: &str,
    retryable: bool,
) -> Response {
    let body = json!({
        "type": format!("https://ruangkit.io/problems/{}", title.to_lowercase().replace(' ', "-")),
        "title": title,
        "status": status.as_u16(),
        "detail": crate::diagnostics::sanitize_message(detail),
        "traceId": trace.get(3..11).unwrap_or("--------"),
        "errorCode": crate::diagnostics::sanitize_identifier(error_code),
        "stage": crate::diagnostics::sanitize_identifier(stage),
        "retryable": retryable,
    });
    (
        status,
        [(header::CONTENT_TYPE, "application/problem+json")],
        Json(body),
    )
        .into_response()
}

pub(crate) fn unsupported(message: &str) -> (StatusCode, Json<Value>) {
    (
        StatusCode::NOT_IMPLEMENTED,
        Json(json!({"ok":false,"error":message,"type":"about:blank","status":501})),
    )
}

pub(crate) fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub(crate) use crate::runtime::adapters::resync_registry_and_emit;
