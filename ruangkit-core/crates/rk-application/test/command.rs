use super::*;
use futures_util::future::BoxFuture;
use rk_domain::{Availability, CapabilityKind, CommandRequest, CommandStatus, PrincipalScope};
use rk_storage::registry;
use rk_storage::secret_store::SecretStore;
use rusqlite::OptionalExtension;
use serde_json::{json, Map, Value};
use std::path::Path;
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
struct TestDb(Arc<Mutex<rusqlite::Connection>>);

impl TestDb {
    fn lock(&self) -> std::sync::MutexGuard<'_, rusqlite::Connection> {
        self.0.lock().expect("test db poisoned")
    }
}

struct StorageRepository {
    db: TestDb,
}

impl CommandRepository for StorageRepository {
    fn cleanup_expired_commands(&self) -> BoxFuture<'_, ()> {
        let db = self.db.clone();
        Box::pin(async move {
            let _ = registry::cleanup_expired_commands(&db.lock());
        })
    }

    fn find_command_by_request<'a>(
        &'a self,
        principal: &'a str,
        request_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>> {
        let db = self.db.clone();
        Box::pin(
            async move { registry::find_command_by_request(&db.lock(), principal, request_id) },
        )
    }

    fn device_exists<'a>(&'a self, device_id: &'a str) -> BoxFuture<'a, Result<bool, String>> {
        let db = self.db.clone();
        Box::pin(async move { registry::device_exists(&db.lock(), device_id) })
    }

    fn capability_for<'a>(
        &'a self,
        device_id: &'a str,
        endpoint: &'a str,
        capability_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<Capability>, String>> {
        let db = self.db.clone();
        Box::pin(
            async move { registry::capability_for(&db.lock(), device_id, endpoint, capability_id) },
        )
    }

    fn insert_command<'a>(
        &'a self,
        device_id: &'a str,
        principal: &'a str,
        request_id: &'a str,
        capability_id: &'a str,
        endpoint: &'a str,
        value: &'a Value,
        ttl_seconds: i64,
    ) -> BoxFuture<'a, Result<CommandView, String>> {
        let db = self.db.clone();
        Box::pin(async move {
            registry::insert_command(
                &db.lock(),
                device_id,
                principal,
                request_id,
                capability_id,
                endpoint,
                value,
                ttl_seconds,
            )
        })
    }

    fn update_command_status<'a>(
        &'a self,
        command_id: &'a str,
        status: CommandStatus,
        error: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>> {
        let db = self.db.clone();
        Box::pin(
            async move { registry::update_command_status(&db.lock(), command_id, status, error) },
        )
    }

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
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>> {
        let db = self.db.clone();
        Box::pin(async move {
            registry::update_command_outcome(
                &db.lock(),
                command_id,
                status,
                error,
                error_code,
                error_stage,
                error_kind,
                dispatch_generation,
                sent_at,
            )
        })
    }

    fn get_command<'a>(
        &'a self,
        command_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<CommandView>, String>> {
        let db = self.db.clone();
        Box::pin(async move { registry::get_command(&db.lock(), command_id) })
    }
}

struct TestDispatcher {
    db: TestDb,
}

impl CommandDispatcher for TestDispatcher {
    fn select_binding<'a>(
        &'a self,
        device_id: &'a str,
        endpoint: &'a str,
        capability_id: &'a str,
    ) -> BoxFuture<'a, Result<Result<DispatchBinding, CommandError>, String>> {
        let db = self.db.clone();
        Box::pin(async move {
            let db = db.lock();
            let bindings = registry::load_device_bindings(&db, device_id)?;
            let mut had_mapping = false;
            for (adapter, native_id, _endpoint, _priority) in bindings {
                let Some(mapping) =
                    registry::mapping_for(&db, device_id, endpoint, capability_id, &adapter)?
                else {
                    continue;
                };
                had_mapping = true;
                let ready = match adapter.as_str() {
                    registry::ADAPTER_TUYA_LOCAL => db
                        .query_row(
                            "SELECT COUNT(*) FROM tuya_local_devices WHERE device_id=?1",
                            [&native_id],
                            |row| row.get::<_, i64>(0),
                        )
                        .optional()
                        .ok()
                        .flatten()
                        .unwrap_or(0)
                        > 0,
                    registry::ADAPTER_TUYA_CLOUD => db
                        .query_row(
                            "SELECT COUNT(*) FROM tuya_cloud_config WHERE id='default' AND client_id!=''",
                            [],
                            |row| row.get::<_, i64>(0),
                        )
                        .optional()
                        .ok()
                        .flatten()
                        .unwrap_or(0)
                        > 0,
                    registry::ADAPTER_ZIGBEE => db
                        .query_row(
                            "SELECT COUNT(*) FROM zigbee_config WHERE id='default' AND broker_url!=''",
                            [],
                            |row| row.get::<_, i64>(0),
                        )
                        .optional()
                        .ok()
                        .flatten()
                        .unwrap_or(0)
                        > 0,
                    registry::ADAPTER_GENERIC_MQTT => db
                        .query_row(
                            "SELECT COUNT(*) FROM mqtt_config WHERE id='default' AND broker_url!=''",
                            [],
                            |row| row.get::<_, i64>(0),
                        )
                        .optional()
                        .ok()
                        .flatten()
                        .unwrap_or(0)
                        > 0,
                    _ => false,
                };
                if ready {
                    return Ok(Ok(DispatchBinding {
                        adapter,
                        native_id,
                        mapping,
                    }));
                }
            }
            if had_mapping {
                Ok(Err(CommandError::Unavailable(
                    "Device adapter is not configured or unavailable".into(),
                )))
            } else {
                Ok(Err(CommandError::Unprocessable(
                    "Capability is not supported by this device".into(),
                )))
            }
        })
    }

    fn dispatch<'a>(
        &'a self,
        _binding: &'a DispatchBinding,
        _device_id: &'a str,
        _capability: &'a Capability,
        _value: &'a Value,
        _expires_at: &'a str,
    ) -> BoxFuture<'a, Result<DispatchReceipt, DispatchFailure>> {
        Box::pin(async { Ok(DispatchReceipt::default()) })
    }

    fn confirm<'a>(
        &'a self,
        _command_id: &'a str,
        _device_id: &'a str,
        _binding: &'a DispatchBinding,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }
}

struct TestEvents {
    emitted: Mutex<Vec<String>>,
}

impl CommandEvents for TestEvents {
    fn emit_command_updated(&self, command: &CommandView) {
        self.emitted.lock().unwrap().push(command.id.clone());
    }
}

struct TestHarness {
    service: CommandService,
    db: TestDb,
    core_id: String,
    shutdown: CancellationToken,
}

fn test_harness() -> TestHarness {
    let secrets = Arc::new(SecretStore::from_environment(true).unwrap());
    let db = rk_storage::persistence::open_with_secrets(Path::new(":memory:"), &secrets).unwrap();
    let core_id = registry::ensure_core_id(&db).unwrap();
    let db = TestDb(Arc::new(Mutex::new(db)));
    let shutdown = CancellationToken::new();
    let service = CommandService::new(
        Arc::new(StorageRepository { db: db.clone() }),
        Arc::new(TestDispatcher { db: db.clone() }),
        Arc::new(TestEvents {
            emitted: Mutex::new(Vec::new()),
        }),
        Arc::new(CommandLocks::default()),
        shutdown.clone(),
    );
    TestHarness {
        service,
        db,
        core_id,
        shutdown,
    }
}

async fn register_device(harness: &TestHarness, body: serde_json::Value) -> String {
    let db = harness.db.lock();
    registry::register_generic_mqtt_device(&db, &harness.core_id, &body)
        .unwrap()
        .id
}

#[tokio::test]
async fn command_validation_idempotency_conflict_and_adapter_readiness() {
    let harness = test_harness();
    let service = &harness.service;
    let device_id = register_device(
        &harness,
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
    let error = service
        .submit_command(
            &device_id,
            "tester",
            request("bad id", "power", json!(true)),
        )
        .await
        .unwrap_err();
    assert!(matches!(error, CommandError::BadRequest(_)));
    let error = service
        .submit_command(
            &device_id,
            "tester",
            request("req-1", "power", json!("yes")),
        )
        .await
        .unwrap_err();
    assert!(matches!(error, CommandError::Unprocessable(_)));
    let error = service
        .submit_command(
            &device_id,
            "tester",
            request("req-1", "brightness", json!(101)),
        )
        .await
        .unwrap_err();
    assert!(matches!(error, CommandError::Unprocessable(_)));
    let error = service
        .submit_command(
            &device_id,
            "tester",
            request("req-1", "temperature", json!(20)),
        )
        .await
        .unwrap_err();
    assert!(matches!(error, CommandError::Unprocessable(_)));
    let error = service
        .submit_command(&device_id, "tester", request("req-1", "missing", json!(1)))
        .await
        .unwrap_err();
    assert!(matches!(error, CommandError::Unprocessable(_)));
    let unknown = "d_0123456789abcdef01234567";
    let error = service
        .submit_command(unknown, "tester", request("req-1", "power", json!(true)))
        .await
        .unwrap_err();
    assert!(matches!(error, CommandError::NotFound(_)));
    let error = service
        .submit_command(&device_id, "tester", request("req-1", "power", json!(true)))
        .await
        .unwrap_err();
    assert!(matches!(error, CommandError::Unavailable(_)));

    {
        let db = harness.db.lock();
        db.execute(
            "INSERT INTO mqtt_config(id,broker_url,username,password,updated_at) VALUES('default','mqtt://127.0.0.1:1','', '', ?1)",
            [registry::now_iso()],
        )
        .unwrap();
    }
    let first = service
        .submit_command(&device_id, "tester", request("req-1", "power", json!(true)))
        .await
        .unwrap();
    assert!(!first.replay);
    assert_eq!(first.command.status, CommandStatus::Accepted);
    assert!(first.command.id.starts_with("cmd_"));
    let replay = service
        .submit_command(&device_id, "tester", request("req-1", "power", json!(true)))
        .await
        .unwrap();
    assert!(replay.replay);
    assert_eq!(replay.command.id, first.command.id);
    let conflict = service
        .submit_command(
            &device_id,
            "tester",
            request("req-1", "power", json!(false)),
        )
        .await
        .unwrap_err();
    assert!(matches!(conflict, CommandError::Conflict(_)));
    let other = service
        .submit_command(&device_id, "other", request("req-1", "power", json!(true)))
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
    let error = service
        .submit_command(&device_id, "tester", expired)
        .await
        .unwrap_err();
    assert!(matches!(error, CommandError::Unprocessable(_)));
    harness.shutdown.cancel();
}

#[tokio::test]
async fn observed_state_confirms_dispatched_commands_and_response_status_transitions() {
    let harness = test_harness();
    let device_id = register_device(
        &harness,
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
    let db = harness.db.lock();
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
        &harness.core_id,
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
        &harness.core_id,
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
