use crate::AppState;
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

pub(crate) fn unsupported(message: &str) -> (StatusCode, Json<Value>) {
    (
        StatusCode::NOT_IMPLEMENTED,
        Json(json!({"ok":false,"error":message,"type":"about:blank","status":501})),
    )
}

pub(crate) fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// Re-sync legacy adapter tables into the canonical registry and notify
/// enabled integrations (generic MQTT/HA) with a bounded device_updated event
/// per active device.
pub(crate) async fn resync_registry_and_emit(state: &AppState) {
    let ids = {
        let db = state.db.lock().await;
        let _ = crate::registry::sync_legacy_devices(&db, &state.core_id);
        crate::registry::active_device_ids(&db).unwrap_or_default()
    };
    for id in ids.into_iter().take(1000) {
        let _ = state.events.send(crate::domain::CanonicalEvent {
            event_type: "device_updated".into(),
            core_id: state.core_id.clone(),
            device_id: id,
            payload: json!({"resyncedAt": now_iso()}),
            timestamp: now_iso(),
        });
    }
}
