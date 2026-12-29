use super::devices::{json_body, trace_of};

use crate::domain::PrincipalScope;
use crate::registry::{self};
use crate::AppState;
use axum::{
    extract::rejection::JsonRejection,
    extract::{Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Extension, Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use utoipa::ToSchema;

use super::auth::{AuthContext, TraceContext};
use super::util::problem;

#[derive(Clone, Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MqttIntegrationRequest {
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub broker_url: Option<String>,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub topic_root: Option<String>,
}

#[derive(Clone, Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HaIntegrationRequest {
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub discovery_prefix: Option<String>,
    #[serde(default)]
    pub status_topic: Option<String>,
    #[serde(default)]
    pub export_zigbee: Option<bool>,
}

pub(super) async fn get_integrations(
    State(state): State<AppState>,
    Extension(_auth): Extension<AuthContext>,
) -> Json<Value> {
    let local_status = state.local_status.lock().await.clone();
    let db = state.db.lock().await;
    Json(crate::northbound::integration_status(
        &db,
        &state.secrets,
        &state.core_id,
        &local_status,
    ))
}

pub(super) async fn put_mqtt_integration(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    body: Result<Json<MqttIntegrationRequest>, JsonRejection>,
) -> Response {
    let request = match json_body(body, trace_of(&trace)) {
        Ok(request) => request,
        Err(response) => return response,
    };
    let update = crate::northbound::MqttConfigUpdate {
        enabled: request.enabled,
        url: request.broker_url,
        username: request.username,
        password: request.password,
        topic_root: request.topic_root,
    };
    let previous = {
        let db = state.db.lock().await;
        crate::northbound::load_mqtt_config(&db, &state.secrets).ok()
    };
    let result = {
        let db = state.db.lock().await;
        crate::northbound::save_mqtt_config(&db, &state.secrets, &update)
    };
    let config = match result {
        Ok(config) => config,
        Err(message) => {
            return problem(
                StatusCode::BAD_REQUEST,
                "Invalid MQTT integration",
                &message,
                trace_of(&trace),
            )
        }
    };
    if config.enabled {
        if let Err(error) = crate::northbound::restart_northbound(&state).await {
            return problem(
                StatusCode::BAD_REQUEST,
                "MQTT integration unavailable",
                &error,
                trace_of(&trace),
            );
        }
    } else {
        crate::northbound::stop_northbound(&state).await;
        if previous.as_ref().is_some_and(|previous| previous.enabled) {
            let db = state.db.lock().await;
            let _ = crate::northbound::move_manifest_to_cleanup(&db);
        }
    }
    let local_status = state.local_status.lock().await.clone();
    let db = state.db.lock().await;
    Json(crate::northbound::integration_status(
        &db,
        &state.secrets,
        &state.core_id,
        &local_status,
    ))
    .into_response()
}

pub(super) async fn put_ha_integration(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    body: Result<Json<HaIntegrationRequest>, JsonRejection>,
) -> Response {
    let request = match json_body(body, trace_of(&trace)) {
        Ok(request) => request,
        Err(response) => return response,
    };
    let mut update = serde_json::Map::new();
    if let Some(enabled) = request.enabled {
        update.insert("enabled".into(), Value::Bool(enabled));
    }
    if let Some(prefix) = request.discovery_prefix {
        update.insert("discoveryPrefix".into(), Value::String(prefix));
    }
    if let Some(topic) = request.status_topic {
        update.insert("statusTopic".into(), Value::String(topic));
    }
    if let Some(export_zigbee) = request.export_zigbee {
        update.insert("exportZigbee".into(), Value::Bool(export_zigbee));
    }
    let update = Value::Object(update);
    let (ha, mqtt_enabled) = {
        let db = state.db.lock().await;
        let mqtt = crate::northbound::load_mqtt_config(&db, &state.secrets)
            .map(|config| config.enabled && !config.url.is_empty())
            .unwrap_or(false);
        match crate::northbound::update_ha_config(&db, &update) {
            Ok(ha) => (ha, mqtt),
            Err(message) => {
                return problem(
                    StatusCode::BAD_REQUEST,
                    "Invalid Home Assistant integration",
                    &message,
                    trace_of(&trace),
                )
            }
        }
    };
    if ha.enabled && !mqtt_enabled {
        return problem(
            StatusCode::BAD_REQUEST,
            "MQTT broker required",
            "Enable the northbound MQTT integration before enabling Home Assistant discovery export.",
            trace_of(&trace),
        );
    }
    if mqtt_enabled {
        if let Err(error) = crate::northbound::restart_northbound(&state).await {
            return problem(
                StatusCode::BAD_REQUEST,
                "Home Assistant integration unavailable",
                &error,
                trace_of(&trace),
            );
        }
    } else if !ha.enabled {
        let db = state.db.lock().await;
        let _ = crate::northbound::move_manifest_to_cleanup(&db);
    }
    let local_status = state.local_status.lock().await.clone();
    let db = state.db.lock().await;
    Json(crate::northbound::integration_status(
        &db,
        &state.secrets,
        &state.core_id,
        &local_status,
    ))
    .into_response()
}

pub(super) async fn list_tokens(State(state): State<AppState>) -> Response {
    let db = state.db.lock().await;
    match registry::list_tokens(&db) {
        Ok(tokens) => Json(json!({"tokens": tokens})).into_response(),
        Err(message) => problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            &message,
            "",
        ),
    }
}

pub(super) async fn create_token(
    State(state): State<AppState>,
    Extension(trace): Extension<TraceContext>,
    body: Result<Json<Value>, JsonRejection>,
) -> Response {
    let body = match json_body(body, trace_of(&trace)) {
        Ok(body) => body,
        Err(response) => return response,
    };
    let name = body.get("name").and_then(Value::as_str).unwrap_or("");
    let scope_text = body.get("scope").and_then(Value::as_str).unwrap_or("");
    let Some(scope) = PrincipalScope::parse(scope_text) else {
        return problem(
            StatusCode::BAD_REQUEST,
            "Invalid token scope",
            "scope must be read, control or admin.",
            trace_of(&trace),
        );
    };
    let db = state.db.lock().await;
    match registry::issue_token(&db, name, scope) {
        Ok(issued) => (
            StatusCode::CREATED,
            [(header::CACHE_CONTROL, "no-store")],
            Json(json!({
                "id": issued.id,
                "scope": issued.scope.as_str(),
                "name": name,
                "token": issued.token,
            })),
        )
            .into_response(),
        Err(message) => problem(
            StatusCode::BAD_REQUEST,
            "Invalid token request",
            &message,
            trace_of(&trace),
        ),
    }
}

pub(super) async fn delete_token(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Extension(trace): Extension<TraceContext>,
) -> Response {
    if !id.starts_with("tok_")
        || id.len() > 64
        || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return problem(
            StatusCode::BAD_REQUEST,
            "Invalid token ID",
            "Token IDs are opaque tok_<hex> identifiers.",
            trace_of(&trace),
        );
    }
    let db = state.db.lock().await;
    match registry::revoke_token(&db, &id) {
        Ok(true) => Json(json!({"ok": true, "id": id, "revoked": true})).into_response(),
        Ok(false) => problem(
            StatusCode::NOT_FOUND,
            "Token not found",
            "No active token with this ID exists.",
            trace_of(&trace),
        ),
        Err(_) => problem(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Database error",
            "Could not revoke token.",
            trace_of(&trace),
        ),
    }
}
