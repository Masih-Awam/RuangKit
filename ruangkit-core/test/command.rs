use super::*;
use crate::config::CoreConfig;
use crate::domain::{Availability, CapabilityKind, CommandRequest, CommandStatus, PrincipalScope};
use crate::registry;
use crate::secret_store::SecretStore;
use serde_json::{json, Map};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

fn test_state() -> AppState {
    let secrets = Arc::new(SecretStore::from_environment(true).unwrap());
    let db = crate::persistence::open_with_secrets(Path::new(":memory:"), &secrets).unwrap();
    let core_id = registry::ensure_core_id(&db).unwrap();
    let (events, _) = tokio::sync::broadcast::channel(32);
    AppState {
        config: Arc::new(CoreConfig {
            bind_host: "127.0.0.1".into(),
            port: 0,
            token: secrecy::SecretString::new("admin-test-token".into()),
            name: "command-test".into(),
            db_path: std::path::PathBuf::from(":memory:"),
            cloud_mqtt_url: None,
            cloud_mqtt_username: None,
            cloud_mqtt_password: None,
            cloud_mqtt_core_key: None,
            coalesce_ms: 120,
            read_token: Some(secrecy::SecretString::new("read-test-token".into())),
            control_token: Some(secrecy::SecretString::new("control-test-token".into())),
        }),
        db: Arc::new(tokio::sync::Mutex::new(db)),
        booted_at: std::time::Instant::now(),
        core_key: "core_0123456789abcdef0123456789abcdef".into(),
        cloud_mqtt: Arc::new(tokio::sync::Mutex::new(None)),
        telemetry: Arc::new(tokio::sync::Mutex::new(None)),
        local_mqtt_stop: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
        tuya_sessions: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
        local_status: Arc::new(tokio::sync::Mutex::new(HashMap::new())),
        secrets,
        core_id,
        events,
        command_locks: Arc::new(CommandLocks::default()),
        northbound: Arc::new(tokio::sync::Mutex::new(None)),
        shutdown: tokio_util::sync::CancellationToken::new(),
    }
}

async fn register_device(state: &AppState, body: serde_json::Value) -> String {
    let db = state.db.lock().await;
    registry::register_generic_mqtt_device(&db, &state.core_id, &body)
        .unwrap()
        .id
}

#[tokio::test]
async fn command_validation_idempotency_conflict_and_adapter_readiness() {
    let state = test_state();
    let device_id = register_device(
        &state,
        json!({
            "nativeId": "command-device-1",
            "name": "Command Lamp",
            "type": "light",
            "capabilities": [
                {
                    "id": "power",
                    "kind": "property",
                    "access": "read_write",
                    "valueType": "boolean",
                    "mapping": { "commandTopic": "home/cmd/set" }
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
                    "mapping": { "commandTopic": "home/cmd/set" }
                },
                {
                    "id": "temperature",
                    "kind": "property",
                    "access": "read_only",
                    "valueType": "number",
                    "mapping": { "stateTopic": "home/cmd/state" }
                }
            ]
        }),
    )
    .await;
    let request = |request_id: &str, capability: &str, value: serde_json::Value| CommandRequest {
        request_id: request_id.into(),
        capability: capability.into(),
        value,
        endpoint: None,
        expires_at: None,
    };
    // Invalid request identifiers and malformed values fail before persistence.
    let error = submit_command(
        &state,
        &device_id,
        "tester",
        request("bad id", "power", json!(true)),
    )
    .await
    .unwrap_err();
    assert!(matches!(error, CommandError::BadRequest(_)));
    let error = submit_command(
        &state,
        &device_id,
        "tester",
        request("req-1", "power", json!("yes")),
    )
    .await
    .unwrap_err();
    assert!(matches!(error, CommandError::Unprocessable(_)));
    let error = submit_command(
        &state,
        &device_id,
        "tester",
        request("req-1", "brightness", json!(101)),
    )
    .await
    .unwrap_err();
    assert!(matches!(error, CommandError::Unprocessable(_)));
    let error = submit_command(
        &state,
        &device_id,
        "tester",
        request("req-1", "temperature", json!(20)),
    )
    .await
    .unwrap_err();
    assert!(matches!(error, CommandError::Unprocessable(_)));
    let error = submit_command(
        &state,
        &device_id,
        "tester",
        request("req-1", "missing", json!(1)),
    )
    .await
    .unwrap_err();
    assert!(matches!(error, CommandError::Unprocessable(_)));
    let unknown = "d_0123456789abcdef01234567";
    let error = submit_command(
        &state,
        unknown,
        "tester",
        request("req-1", "power", json!(true)),
    )
    .await
    .unwrap_err();
    assert!(matches!(error, CommandError::NotFound(_)));
    // Adapter is not configured yet -> 503-equivalent unavailable.
    let error = submit_command(
        &state,
        &device_id,
        "tester",
        request("req-1", "power", json!(true)),
    )
    .await
    .unwrap_err();
    assert!(matches!(error, CommandError::Unavailable(_)));

    // Configure the generic MQTT broker row so the adapter is ready.
    {
        let db = state.db.lock().await;
        db.execute(
            "INSERT INTO mqtt_config(id,broker_url,username,password,updated_at) VALUES('default','mqtt://127.0.0.1:1','', '', ?1)",
            [registry::now_iso()],
        )
        .unwrap();
    }
    let first = submit_command(
        &state,
        &device_id,
        "tester",
        request("req-1", "power", json!(true)),
    )
    .await
    .unwrap();
    assert!(!first.replay);
    assert_eq!(first.command.status, CommandStatus::Accepted);
    assert!(first.command.id.starts_with("cmd_"));
    let replay = submit_command(
        &state,
        &device_id,
        "tester",
        request("req-1", "power", json!(true)),
    )
    .await
    .unwrap();
    assert!(replay.replay);
    assert_eq!(replay.command.id, first.command.id);
    let conflict = submit_command(
        &state,
        &device_id,
        "tester",
        request("req-1", "power", json!(false)),
    )
    .await
    .unwrap_err();
    assert!(matches!(conflict, CommandError::Conflict(_)));
    // Same requestId from another principal is a separate command.
    let other = submit_command(
        &state,
        &device_id,
        "other",
        request("req-1", "power", json!(true)),
    )
    .await
    .unwrap();
    assert_ne!(other.command.id, first.command.id);
    let expired = CommandRequest {
        request_id: "expired-1".into(),
        capability: "power".into(),
        value: json!(true),
        endpoint: None,
        expires_at: Some("2000-01-01T00:00:00Z".into()),
    };
    let error = submit_command(&state, &device_id, "tester", expired)
        .await
        .unwrap_err();
    assert!(matches!(error, CommandError::Unprocessable(_)));
    state.shutdown.cancel();
}

#[tokio::test]
async fn observed_state_confirms_dispatched_commands_and_response_status_transitions() {
    let state = test_state();
    let device_id = register_device(
        &state,
        json!({
            "nativeId": "confirm-device-1",
            "name": "Confirm Plug",
            "capabilities": [
                {
                    "id": "power",
                    "kind": "property",
                    "access": "read_write",
                    "valueType": "boolean",
                    "mapping": { "stateTopic": "home/confirm/state", "commandTopic": "home/confirm/set" }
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
                    "mapping": { "stateTopic": "home/confirm/state", "commandTopic": "home/confirm/set", "valuePath": "brightness" }
                }
            ]
        }),
    )
    .await;
    let db = state.db.lock().await;
    let command = registry::insert_command(
        &db,
        &device_id,
        "tester",
        "confirm-req",
        "power",
        "",
        &json!(true),
        3600,
    )
    .unwrap();
    let command =
        registry::update_command_status(&db, &command.id, CommandStatus::Dispatched, None)
            .unwrap()
            .unwrap();
    assert_eq!(command.status, CommandStatus::Dispatched);
    let mut values = Map::new();
    values.insert("power".into(), json!(true));
    let outcome = registry::observe_state(
        &db,
        &state.core_id,
        &device_id,
        &values,
        Some(Availability::Online),
        &registry::now_iso(),
    )
    .unwrap();
    assert_eq!(outcome.confirmed_commands, vec![command.id.clone()]);
    let confirmed = registry::get_command(&db, &command.id).unwrap().unwrap();
    assert_eq!(confirmed.status, CommandStatus::Confirmed);
    assert_eq!(confirmed.principal, "tester");
    assert_eq!(confirmed.request_id, "confirm-req");
    assert!(confirmed.idempotent_replay.is_none());
    // Numeric integer command value confirms against a floating-point observation.
    let numeric = registry::insert_command(
        &db,
        &device_id,
        "tester",
        "confirm-numeric",
        "brightness",
        "",
        &json!(55),
        3600,
    )
    .unwrap();
    registry::update_command_status(&db, &numeric.id, CommandStatus::Dispatched, None).unwrap();
    let mut numeric_values = Map::new();
    numeric_values.insert("brightness".into(), json!(55.0));
    let observed = registry::observe_state(
        &db,
        &state.core_id,
        &device_id,
        &numeric_values,
        Some(Availability::Online),
        &registry::now_iso(),
    )
    .unwrap();
    assert!(observed.confirmed_commands.contains(&numeric.id));
    let confirmed_numeric = registry::get_command(&db, &numeric.id).unwrap().unwrap();
    assert_eq!(confirmed_numeric.status, CommandStatus::Confirmed);
    let numeric_event = observed
        .events
        .iter()
        .find(|event| event.event_type == "command_updated")
        .unwrap();
    assert_eq!(numeric_event.payload["requestId"], "confirm-numeric");
    assert_eq!(numeric_event.payload["principal"], "tester");
    assert!(PrincipalScope::Control.allows(PrincipalScope::Read));
    assert!(!PrincipalScope::Read.allows(PrincipalScope::Control));
    assert!(!PrincipalScope::Control.allows(PrincipalScope::Admin));
    assert!(PrincipalScope::Admin.allows(PrincipalScope::Admin));
    assert!(CapabilityKind::parse("property").is_some());
}

#[test]
fn command_locks_are_per_device_and_stable() {
    let locks = CommandLocks::default();
    let first = locks.lock_for("d_aaaaaaaaaaaaaaaaaaaaaaaaaa");
    let second = locks.lock_for("d_aaaaaaaaaaaaaaaaaaaaaaaaaa");
    let other = locks.lock_for("d_bbbbbbbbbbbbbbbbbbbbbbbbbb");
    assert!(Arc::ptr_eq(&first, &second));
    assert!(!Arc::ptr_eq(&first, &other));
}
