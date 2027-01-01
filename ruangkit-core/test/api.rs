use super::*;
use crate::config::CoreConfig;
use crate::secret_store::SecretStore;
use axum::body::Body;
use axum::http::{Method, Request};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use tower::ServiceExt;

static CLOUD_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn test_state() -> AppState {
    test_state_at(Path::new(":memory:"))
}

fn test_state_at(path: &Path) -> AppState {
    let secrets = Arc::new(SecretStore::from_environment(path == Path::new(":memory:")).unwrap());
    let db = crate::persistence::open_with_secrets(path, &secrets).unwrap();
    let core_id = crate::registry::ensure_core_id(&db).unwrap();
    let (events, _) = tokio::sync::broadcast::channel(64);
    AppState {
        config: Arc::new(CoreConfig {
            bind_host: "127.0.0.1".into(),
            port: 0,
            token: secrecy::SecretString::new("admin-token-0123456789abcdef".into()),
            name: "http-test".into(),
            db_path: path.to_path_buf(),
            cloud_mqtt_url: None,
            cloud_mqtt_username: None,
            cloud_mqtt_password: None,
            cloud_mqtt_core_key: None,
            coalesce_ms: 120,
            read_token: Some(secrecy::SecretString::new(
                "read-token-0123456789abcdef".into(),
            )),
            control_token: Some(secrecy::SecretString::new(
                "control-token-0123456789abcdef".into(),
            )),
        }),
        db: Arc::new(tokio::sync::Mutex::new(db)),
        booted_at: std::time::Instant::now(),
        core_key: "core_0123456789abcdef0123456789abcdef".into(),
        cloud_mqtt: Arc::new(tokio::sync::Mutex::new(None)),
        telemetry: Arc::new(tokio::sync::Mutex::new(None)),
        local_mqtt_stop: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
        tuya_sessions: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
        tuya_ir_cancels: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
        tuya_bridges: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
        local_status: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
        secrets,
        core_id,
        events,
        command_locks: Arc::new(crate::command::CommandLocks::default()),
        device_arbiter: Arc::new(crate::runtime::operations::DeviceArbiter::default()),
        northbound: Arc::new(tokio::sync::Mutex::new(None)),
        cloud_policy: Arc::new(crate::runtime::tuya_cloud_policy::CloudPolicy::default()),
        shutdown: tokio_util::sync::CancellationToken::new(),
    }
}

const ADMIN: &str = "admin-token-0123456789abcdef";
const READ: &str = "read-token-0123456789abcdef";
const CONTROL: &str = "control-token-0123456789abcdef";

async fn call(
    state: &AppState,
    method: Method,
    path: &str,
    token: Option<&str>,
    body: Option<Value>,
) -> (StatusCode, Value, HeaderMap) {
    let mut builder = Request::builder().method(method).uri(path);
    if let Some(token) = token {
        builder = builder.header("authorization", format!("Bearer {token}"));
    }
    let mut request = if let Some(body) = body {
        builder
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    } else {
        builder.body(Body::empty()).unwrap()
    };
    request
        .extensions_mut()
        .insert(axum::extract::ConnectInfo(std::net::SocketAddr::from((
            [127, 0, 0, 1],
            40000,
        ))));
    let response = super::router(state.clone()).oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, value, headers)
}

use axum::http::HeaderMap;

async fn register_generic(state: &AppState) -> String {
    let (status, view, _) = call(
        state,
        Method::POST,
        "/api/v1/admin/devices/generic-mqtt",
        Some(ADMIN),
        Some(json!({
            "nativeId": "http-generic-device",
            "name": "HTTP Lamp",
            "type": "light",
            "capabilities": [
                {
                    "id": "power",
                    "kind": "property",
                    "access": "read_write",
                    "valueType": "boolean",
                    "mapping": { "stateTopic": "home/http/state", "commandTopic": "home/http/set" }
                },
                {
                    "id": "brightness",
                    "kind": "property",
                    "access": "read_write",
                    "valueType": "number",
                    "unit": "%",
                    "min": 0,
                    "max": 100,
                    "step": 1,
                    "mapping": { "commandTopic": "home/http/set" }
                }
            ]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{view}");
    view["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn universal_rest_scopes_pagination_errors_and_device_lifecycle() {
    let state = test_state();
    // Public health remains minimal; API requires bearer auth.
    let (status, health, _) = call(&state, Method::GET, "/health", None, None).await;
    assert_eq!(status, StatusCode::OK, "health response: {health}");
    assert_eq!(health["status"], "ok");
    assert!(health.get("cores").is_none());
    let (status, _, headers) = call(&state, Method::GET, "/api/v1/devices", None, None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert!(headers
        .get("content-type")
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("application/problem+json"));
    let (status, _, _) = call(
        &state,
        Method::GET,
        "/api/v1/devices",
        Some("not-a-valid-token"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let device_id = register_generic(&state).await;
    let (status, list, _) = call(
        &state,
        Method::GET,
        "/api/v1/devices?limit=10&adapter=generic_mqtt",
        Some(READ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{list}");
    assert_eq!(list["schemaVersion"], 1);
    assert_eq!(list["coreId"], state.core_id.as_str());
    assert_eq!(list["devices"].as_array().unwrap().len(), 1);
    assert_eq!(list["devices"][0]["id"], device_id.as_str());
    assert_eq!(list["devices"][0]["adapter"], "generic_mqtt");
    let (status, _, _) = call(
        &state,
        Method::GET,
        "/api/v1/devices?limit=999",
        Some(READ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _, _) = call(
        &state,
        Method::GET,
        "/api/v1/devices?unexpected=1",
        Some(READ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, state_view, _) = call(
        &state,
        Method::GET,
        &format!("/api/v1/devices/{device_id}/state"),
        Some(READ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(state_view["id"], device_id.as_str());
    assert_eq!(state_view["availability"], "online");
    let (status, capabilities, _) = call(
        &state,
        Method::GET,
        "/api/v1/capabilities",
        Some(READ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(capabilities["capabilities"]
        .as_array()
        .unwrap()
        .iter()
        .any(|cap| cap["id"] == "brightness"));
    let (status, adapters, _) =
        call(&state, Method::GET, "/api/v1/adapters", Some(READ), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(adapters["adapters"].as_array().unwrap().len(), 4);
    assert!(adapters["integrations"]["northboundMqtt"].is_object());
    // Read scope cannot run commands or admin routes; control scope cannot admin.
    let (status, _, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/devices/{device_id}/command"),
        Some(READ),
        Some(json!({"requestId":"r1","capability":"power","value":true})),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _, _) = call(&state, Method::GET, "/api/v1/admin/db", Some(CONTROL), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _, _) = call(&state, Method::GET, "/api/v1/tokens", Some(CONTROL), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    // Control cannot command an adapter whose broker is not configured.
    let (status, problem, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/devices/{device_id}/command"),
        Some(CONTROL),
        Some(json!({"requestId":"r1","capability":"power","value":true})),
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{problem}");
    assert_eq!(problem["status"], 503);
    // Invalid capability and out-of-range values produce 422.
    let (status, _, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/devices/{device_id}/command"),
        Some(CONTROL),
        Some(json!({"requestId":"r2","capability":"missing","value":true})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/devices/{device_id}/command"),
        Some(CONTROL),
        Some(json!({"requestId":"r3","capability":"brightness","value":101})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/devices/{device_id}/command"),
        Some(CONTROL),
        Some(json!({"requestId":"r4","capability":"power","value":"not-bool"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _, _) = call(
        &state,
        Method::POST,
        "/api/v1/devices/d_0123456789abcdef01234567/command",
        Some(CONTROL),
        Some(json!({"requestId":"r5","capability":"power","value":true})),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _, _) = call(
        &state,
        Method::GET,
        "/api/v1/commands/cmd_0123456789abcdef0123456789abcdef",
        Some(CONTROL),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _, _) = call(
        &state,
        Method::GET,
        "/api/v1/commands/bad",
        Some(CONTROL),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // State redacts legacy secret coreKey for non-admin scopes, but admins keep it.
    let (status, read_state, _) =
        call(&state, Method::GET, "/api/v1/state", Some(READ), None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(read_state.get("coreKey").is_none());
    assert_eq!(read_state["coreId"], state.core_id.as_str());
    let (status, admin_state, _) =
        call(&state, Method::GET, "/api/v1/state", Some(ADMIN), None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(admin_state.as_object().unwrap().contains_key("coreKey"));
    // Explicit admin profile update, device removal and restore lifecycle.
    let (status, profile_view, _) = call(
        &state,
        Method::PUT,
        &format!("/api/v1/admin/devices/{device_id}/profile"),
        Some(ADMIN),
        Some(json!({
            "name": "Renamed HTTP Lamp",
            "capabilities": [{
                "id": "power",
                "kind": "property",
                "access": "read_write",
                "valueType": "boolean",
                "mapping": { "stateTopic": "home/http/state", "commandTopic": "home/http/set" }
            }]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{profile_view}");
    assert_eq!(profile_view["name"], "Renamed HTTP Lamp");
    let (status, _, _) = call(
        &state,
        Method::PUT,
        &format!("/api/v1/admin/devices/{device_id}/profile"),
        Some(ADMIN),
        Some(json!({"capabilities":[{"id":"Bad Cap","kind":"property","access":"read_write","valueType":"boolean"}]})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, removed, _) = call(
        &state,
        Method::DELETE,
        &format!("/api/v1/devices/{device_id}"),
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{removed}");
    assert_eq!(removed["removed"], true);
    let (status, _, _) = call(
        &state,
        Method::GET,
        &format!("/api/v1/devices/{device_id}"),
        Some(READ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, restored, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/admin/devices/{device_id}/restore"),
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{restored}");
    assert_eq!(restored["id"], device_id.as_str());
    state.shutdown_workers().await;
}

#[tokio::test]
async fn integrations_and_scoped_token_management_redact_secrets() {
    let state = test_state();
    // Invalid discovery prefixes are rejected; enabling HA before MQTT is rejected.
    let (status, _, _) = call(
        &state,
        Method::PUT,
        "/api/v1/integrations/home-assistant",
        Some(ADMIN),
        Some(json!({"enabled": true})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let (status, _, _) = call(
        &state,
        Method::PUT,
        "/api/v1/integrations/home-assistant",
        Some(ADMIN),
        Some(json!({"discoveryPrefix": "bad/+"})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Configure a disabled broker record (no worker/network connection) and verify redaction.
    let (status, saved, _) = call(
        &state,
        Method::PUT,
        "/api/v1/integrations/mqtt",
        Some(ADMIN),
        Some(json!({
            "enabled": false,
            "brokerUrl": "mqtt://192.168.1.10:1883",
            "username": "broker-user",
            "password": "super-secret-password",
            "topicRoot": "custom/gateways"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{saved}");
    let text = saved.to_string();
    assert!(!text.contains("super-secret-password"));
    assert_eq!(saved["northboundMqtt"]["usernameSet"], true);
    assert_eq!(saved["northboundMqtt"]["passwordSet"], true);
    assert_eq!(saved["northboundMqtt"]["topicRoot"], "custom/gateways");
    // Changing broker URL without explicitly re-entering credentials must not reuse them.
    let (status, changed, _) = call(
        &state,
        Method::PUT,
        "/api/v1/integrations/mqtt",
        Some(ADMIN),
        Some(json!({"enabled": false, "brokerUrl": "mqtt://192.168.1.11:1883"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{changed}");
    assert_eq!(changed["northboundMqtt"]["usernameSet"], false);
    assert_eq!(changed["northboundMqtt"]["passwordSet"], false);
    // LAN plaintext broker without credentials cannot be enabled.
    let (status, _, _) = call(
        &state,
        Method::PUT,
        "/api/v1/integrations/mqtt",
        Some(ADMIN),
        Some(json!({"enabled": true, "brokerUrl": "mqtt://192.168.1.10:1883"})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    // Public broker URL must use TLS.
    let (status, _, _) = call(
        &state,
        Method::PUT,
        "/api/v1/integrations/mqtt",
        Some(ADMIN),
        Some(json!({"enabled": false, "brokerUrl": "mqtt://broker.example.com:1883", "username": "u", "password": "p"})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Scoped tokens: create through admin API, use, and revoke.
    let (status, issued, _) = call(
        &state,
        Method::POST,
        "/api/v1/tokens",
        Some(ADMIN),
        Some(json!({"name":"ci-read","scope":"read"})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{issued}");
    let token = issued["token"].as_str().unwrap().to_owned();
    assert_eq!(issued["scope"], "read");
    let (status, list, _) = call(&state, Method::GET, "/api/v1/tokens", Some(ADMIN), None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(!list.to_string().contains(&token));
    let (status, _, _) = call(&state, Method::GET, "/api/v1/devices", Some(&token), None).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, _) = call(&state, Method::GET, "/api/v1/admin/db", Some(&token), None).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let token_id = issued["id"].as_str().unwrap();
    let (status, _, _) = call(
        &state,
        Method::DELETE,
        &format!("/api/v1/tokens/{token_id}"),
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, _) = call(&state, Method::GET, "/api/v1/devices", Some(&token), None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    // Malformed JSON and unsupported content types are problem+json errors.
    let response = super::router(state.clone())
        .oneshot({
            let mut request = Request::builder()
                .method(Method::POST)
                .uri("/api/v1/devices/d_0123456789abcdef01234567/command")
                .header("authorization", format!("Bearer {CONTROL}"))
                .header("content-type", "application/json")
                .body(Body::from("{bad-json"))
                .unwrap();
            request.extensions_mut().insert(axum::extract::ConnectInfo(
                std::net::SocketAddr::from(([127, 0, 0, 1], 40000)),
            ));
            request
        })
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert!(response
        .headers()
        .get("content-type")
        .unwrap()
        .to_str()
        .unwrap()
        .starts_with("application/problem+json"));
    state.shutdown_workers().await;
}

#[tokio::test]
async fn appstate_command_repository_persists_typed_outcome_metadata() {
    use rk_application::{CommandRepository, DispatchReceipt};
    let state = test_state();
    let device_id = register_generic(&state).await;
    let command = {
        let db = state.db.lock().await;
        crate::registry::insert_command(
            &db,
            &device_id,
            "tester",
            "typed-outcome-req",
            "power",
            "",
            &json!(true),
            3600,
            None,
        )
        .unwrap()
    };
    let dispatched = CommandRepository::update_command_outcome(
        &state,
        &command.id,
        crate::domain::CommandStatus::Dispatched,
        None,
        None,
        None,
        None,
        Some(DispatchReceipt::default().generation.unwrap_or(77)),
        None,
        None,
        None,
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(dispatched.status, crate::domain::CommandStatus::Dispatched);
    let unknown = CommandRepository::update_command_outcome(
        &state,
        &command.id,
        crate::domain::CommandStatus::Unknown,
        Some("TUYA_UNKNOWN_OUTCOME at write_ack: write may have been sent"),
        Some("TUYA_UNKNOWN_OUTCOME"),
        Some("write_ack"),
        Some("unknown_outcome"),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(unknown.status, crate::domain::CommandStatus::Unknown);
    assert_eq!(unknown.error_code.as_deref(), Some("TUYA_UNKNOWN_OUTCOME"));
    assert_eq!(unknown.error_stage.as_deref(), Some("write_ack"));
    assert_eq!(unknown.error_kind.as_deref(), Some("unknown_outcome"));
    let persisted = CommandRepository::get_command(&state, &command.id)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        persisted.error_code.as_deref(),
        Some("TUYA_UNKNOWN_OUTCOME")
    );
    assert_eq!(persisted.error_kind.as_deref(), Some("unknown_outcome"));
    state.shutdown_workers().await;
}

#[tokio::test]
async fn collect_state_projects_verified_zigbee_capabilities_from_exposes() {
    let state = test_state();
    {
        let db = state.db.lock().await;
        db.execute(
            "INSERT INTO zigbee_devices(ieee_address,friendly_name,online,metrics_json,model,exposes_json,updated_at) VALUES('0x00124b0000000001','Lamp',1,'{\"state\":\"ON\",\"brightness\":100}','LampModel','[{\"type\":\"light\",\"features\":[{\"type\":\"binary\",\"name\":\"state\",\"property\":\"state\",\"access\":3},{\"type\":\"numeric\",\"name\":\"brightness\",\"property\":\"brightness\",\"access\":3,\"value_min\":0,\"value_max\":254}]}]','2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    }
    let snapshot = super::state::collect_state(&state).await;
    let devices = snapshot["zigbeeDevices"].as_array().unwrap();
    assert_eq!(devices.len(), 1);
    let caps = devices[0]["capabilities"].as_array().unwrap();
    let power = caps
        .iter()
        .find(|c| c["id"] == "power" && c["access"] == "read_write")
        .unwrap();
    assert_eq!(power["mapping"]["property"], "state");
    let brightness = caps
        .iter()
        .find(|c| c["id"] == "brightness" && c["access"] == "read_write")
        .unwrap();
    assert_eq!(brightness["max"], 100.0);
    assert_eq!(brightness["mapping"]["conversion"], "percent");
    assert_eq!(brightness["mapping"]["deviceMin"], 0.0);
    assert_eq!(brightness["mapping"]["deviceMax"], 254.0);
}

#[path = "api/tuya_ir_http.rs"]
mod tuya_ir_http;

#[path = "api/mqtt_dispatch.rs"]
mod mqtt_dispatch;

#[path = "api/cloud_http_race.rs"]
mod cloud_http_race;

#[path = "api/surface_sentinel.rs"]
mod surface_sentinel;

#[path = "api/cloud_manual.rs"]
mod cloud_manual;

#[path = "api/tuya_ir_transfer.rs"]
mod tuya_ir_transfer;

#[tokio::test]
async fn cloud_account_change_invalidates_inventory_specs_and_stale_dispatch() {
    let state = test_state();
    let (status, _, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/configure",
        Some(ADMIN),
        Some(json!({
            "region": "sg", "clientId": "client-a", "clientSecret": "secret-a", "uid": "uid-a", "enabled": true
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    {
        let db = state.db.lock().await;
        let revision = crate::registry::cloud_config_revision(&db)
            .unwrap()
            .unwrap();
        db.execute(
            "INSERT INTO tuya_cloud_devices(id,name,category,product_name,online,status_json,local_key,account_revision,updated_at) VALUES('cloud-dev-1','Plug','cz','p','1','[{\"code\":\"switch_1\",\"value\":true}]','enc',?1,'2026-01-01T00:00:00Z')",
            [revision],
        )
        .unwrap();
        db.execute(
            "INSERT INTO tuya_cloud_specifications(device_id,specification_json,provenance,fetched_at,stale) VALUES('cloud-dev-1','{\"category\":\"cz\",\"functions\":[],\"status\":[]}','test','2026-01-01T00:00:00Z',0)",
            [],
        )
        .unwrap();
        let (device_id, _) = crate::registry::ensure_binding(
            &db,
            crate::registry::ADAPTER_TUYA_CLOUD,
            "cloud-dev-1",
            "",
            10,
            "Plug",
            "",
            "",
            "",
        )
        .unwrap();
        db.execute(
            "INSERT INTO device_capabilities(device_id,endpoint,capability_id,kind,access,value_type) VALUES(?1,'','power','property','read_write','boolean')",
            [&device_id],
        )
        .unwrap();
        db.execute(
            "INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES(?1,'','power','tuya_cloud','{\"code\":\"switch_1\"}')",
            [&device_id],
        )
        .unwrap();
    }
    let (status, _, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/configure",
        Some(ADMIN),
        Some(json!({
            "region": "sg", "clientId": "client-b", "clientSecret": "secret-b", "uid": "uid-b", "enabled": true
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    {
        let db = state.db.lock().await;
        let revision = crate::registry::cloud_config_revision(&db)
            .unwrap()
            .unwrap();
        assert!(revision >= 2);
        let (online, status_json): (i64, String) = db
            .query_row(
                "SELECT online,status_json FROM tuya_cloud_devices WHERE id='cloud-dev-1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(online, 0);
        assert_eq!(status_json, "[]");
        let stale: i64 = db
            .query_row(
                "SELECT stale FROM tuya_cloud_specifications WHERE device_id='cloud-dev-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stale, 1);
        let sync_status: String = db
            .query_row(
                "SELECT last_sync_status FROM tuya_cloud_config WHERE id='default'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(sync_status, "configured");
    }
    let (status, body, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/command",
        Some(ADMIN),
        Some(json!({"deviceId": "cloud-dev-1", "commands": [{"code": "switch_1", "value": true}]})),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["errorCode"], "TUYA_CLOUD_INVENTORY_STALE");
    state.shutdown_workers().await;
}

#[tokio::test]
async fn runtime_dispatch_rejects_explicit_expired_deadline_before_any_adapter_send() {
    use rk_application::{CommandDispatcher, DispatchFailureKind};
    let state = test_state();
    let device_id = register_generic(&state).await;
    let capability = crate::domain::Capability::simple(
        "power",
        crate::domain::CapabilityKind::Property,
        crate::domain::CapabilityAccess::ReadWrite,
        crate::domain::ValueType::Boolean,
    );
    for adapter in ["tuya_local", "tuya_cloud", "zigbee", "generic_mqtt"] {
        let binding = rk_application::DispatchBinding {
            adapter: adapter.into(),
            native_id: "native-missing".into(),
            mapping: json!({"dp": 1, "code": "switch_1", "property": "state", "commandTopic": "test/set"}),
        };
        let failure = CommandDispatcher::dispatch(
            &state,
            &binding,
            &device_id,
            &capability,
            &json!(true),
            "2000-01-01T00:00:00.000Z",
        )
        .await
        .unwrap_err();
        assert_eq!(failure.kind, DispatchFailureKind::NotSent, "{adapter}");
        assert_eq!(failure.code, "TUYA_COMMAND_EXPIRED", "{adapter}");
    }
    state.shutdown_workers().await;
}
