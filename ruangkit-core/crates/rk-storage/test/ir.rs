use super::*;
use crate::secret_store::SecretStore;
use std::path::Path;

fn memory_db() -> Connection {
    let store = SecretStore::from_environment(true).unwrap();
    crate::persistence::open_with_secrets(Path::new(":memory:"), &store).unwrap()
}

fn local_device(db: &Connection, core_id: &str, native: &str) -> String {
    let (device_id, _) = ensure_binding(
        db,
        ADAPTER_TUYA_LOCAL,
        native,
        "",
        PRIORITY_TUYA_LOCAL,
        "IR Blaster",
        "",
        "",
        "",
    )
    .unwrap();
    db.execute(
        "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,enabled,online,updated_at,ir_profile) VALUES(?1,'enc','192.168.1.50','3.3','IR Blaster',1,1,'2026-01-01T00:00:00Z',?2) ON CONFLICT(device_id) DO UPDATE SET ir_profile=excluded.ir_profile",
        params![native, IR_PROFILE_WIFI_SYSTEM],
    )
    .unwrap();
    let _ = core_id;
    device_id
}

#[test]
fn ir_library_crud_is_transactional_stable_and_never_exposes_raw_in_views() {
    let db = memory_db();
    let core_id = ensure_core_id(&db).unwrap();
    let device_id = local_device(&db, &core_id, "native-ir-1");
    let remote = create_ir_remote(&db, &device_id, "AC Rumah").unwrap();
    assert!(remote.id.starts_with("irr_"));
    assert!(create_ir_remote(&db, &device_id, "AC Rumah").is_err());
    let code = upsert_ir_code(
        &db,
        &remote.id,
        "Power",
        IR_ENCODING_WIFI_SYSTEM_BASE64,
        "AQIDBA==",
        None,
        IR_PROFILE_WIFI_SYSTEM,
        false,
    )
    .unwrap();
    assert!(code.id.starts_with("irc_"));
    let list = list_ir_codes(&db, &remote.id).unwrap();
    assert_eq!(list.len(), 1);
    let public_json = serde_json::to_string(&list).unwrap();
    assert!(!public_json.contains("AQIDBA=="));
    let capability = capability_for(&db, &device_id, "", &ir_capability_id(&code.id))
        .unwrap()
        .unwrap();
    assert_eq!(capability.kind, CapabilityKind::Action);
    assert_eq!(capability.access, CapabilityAccess::WriteOnly);
    assert_eq!(capability.display_name.as_deref(), Some("AC Rumah: Power"));
    assert_eq!(capability.device_class, None);
    assert_eq!(
        capability.enum_values,
        Some(vec![serde_json::json!("press")])
    );
    assert!(crate::domain::validate_capability_value(&capability, &json!("press")).is_ok());
    assert!(crate::domain::validate_capability_value(&capability, &json!("long_press")).is_err());
    // Duplicate command name is rejected without overwrite; overwrite preserves ID.
    assert!(upsert_ir_code(
        &db,
        &remote.id,
        "Power",
        IR_ENCODING_WIFI_SYSTEM_BASE64,
        "BQYH",
        None,
        IR_PROFILE_WIFI_SYSTEM,
        false
    )
    .unwrap_err()
    .contains("TUYA_IR_COMMAND_EXISTS"));
    let overwritten = upsert_ir_code(
        &db,
        &remote.id,
        "Power",
        IR_ENCODING_WIFI_SYSTEM_BASE64,
        "BQYH",
        Some("head"),
        IR_PROFILE_WIFI_SYSTEM,
        true,
    )
    .unwrap();
    assert_eq!(overwritten.id, code.id);
    let record = get_ir_code(&db, &code.id).unwrap().unwrap();
    assert_eq!(record.raw_code, "BQYH");
    // Rename keeps stable code/action ID but updates canonical action label.
    let renamed = rename_ir_code(&db, &code.id, "Main Power").unwrap();
    assert_eq!(renamed.id, code.id);
    let capability = capability_for(&db, &device_id, "", &ir_capability_id(&code.id))
        .unwrap()
        .unwrap();
    assert_eq!(
        capability.display_name.as_deref(),
        Some("AC Rumah: Main Power")
    );
    let record = resolve_ir_action(
        &db,
        &device_id,
        &json!({"irCodeId": code.id, "commandName": "Main Power"}),
    )
    .unwrap();
    assert_eq!(record.view.id, code.id);
    // Unsafe names and unsupported profiles are rejected.
    assert!(create_ir_remote(&db, &device_id, "bad\nname").is_err());
    assert!(upsert_ir_code(
        &db,
        &remote.id,
        "Legacy",
        IR_ENCODING_WIFI_SYSTEM_BASE64,
        "AQID",
        None,
        "legacy_dp1_13",
        false
    )
    .is_err());
    // Delete removes the canonical action and code.
    delete_ir_code(&db, &code.id).unwrap();
    assert!(
        capability_for(&db, &device_id, "", &ir_capability_id(&code.id))
            .unwrap()
            .is_none()
    );
    assert!(delete_ir_remote(&db, &remote.id).is_ok());
    assert!(list_ir_remotes(&db, &device_id).unwrap().is_empty());
}

#[test]
fn ir_operation_lifecycle_rejects_concurrent_learn_and_recovers_on_startup() {
    let db = memory_db();
    let core_id = ensure_core_id(&db).unwrap();
    let device_id = local_device(&db, &core_id, "native-ir-2");
    let op = create_ir_operation(&db, &device_id, "Remotes", "Play", 30, false).unwrap();
    assert_eq!(op.state, "queued");
    assert!(
        create_ir_operation(&db, &device_id, "Remotes", "Other", 30, false)
            .unwrap_err()
            .contains("TUYA_IR_SESSION_BUSY")
    );
    let (completed, code) = complete_ir_learn(
        &db,
        &op.id,
        IR_ENCODING_WIFI_SYSTEM_BASE64,
        "AQID",
        None,
        IR_PROFILE_WIFI_SYSTEM,
        false,
        None,
    )
    .unwrap();
    assert_eq!(completed.state, "completed");
    assert!(!completed.cleanup_required);
    assert!(code.id.starts_with("irc_"));
    // Duplicate completion with overwrite false leaves the previous library unchanged.
    let op2 = create_ir_operation(&db, &device_id, "Remotes", "Play", 30, false).unwrap();
    let error = complete_ir_learn(
        &db,
        &op2.id,
        IR_ENCODING_WIFI_SYSTEM_BASE64,
        "BQYH",
        None,
        IR_PROFILE_WIFI_SYSTEM,
        false,
        None,
    )
    .unwrap_err();
    assert!(error.contains("TUYA_IR_COMMAND_EXISTS"));
    let record = get_ir_code(&db, &code.id).unwrap().unwrap();
    assert_eq!(record.raw_code, "AQID");
    // Active operations are marked interrupted/cleanup-required on startup recovery.
    let pending = create_ir_operation(&db, &device_id, "Remotes", "New", 30, false).unwrap();
    assert_eq!(recover_ir_operations(&db).unwrap(), 1);
    let recovered = get_ir_operation(&db, &pending.id).unwrap().unwrap();
    assert_eq!(recovered.state, "failed");
    assert!(recovered.cleanup_required);
    assert_eq!(
        recovered.error_code.as_deref(),
        Some("TUYA_IR_OPERATION_INTERRUPTED")
    );
}

#[test]
fn ir_operation_requests_are_idempotent_terminal_guarded_and_cleanup_remediable() {
    let db = memory_db();
    let core_id = ensure_core_id(&db).unwrap();
    let device_id = local_device(&db, &core_id, "native-ir-ops");
    let first = create_ir_operation_with_request(
        &db,
        &device_id,
        "AC",
        "Power",
        15,
        false,
        Some("learn-req-1"),
    )
    .unwrap();
    let replay = create_ir_operation_with_request(
        &db,
        &device_id,
        "AC",
        "Power",
        15,
        false,
        Some("learn-req-1"),
    )
    .unwrap();
    assert_eq!(replay.id, first.id);
    assert_eq!(replay.request_id.as_deref(), Some("learn-req-1"));
    assert!(create_ir_operation_with_request(
        &db,
        &device_id,
        "AC",
        "Cool",
        15,
        false,
        Some("learn-req-1"),
    )
    .unwrap_err()
    .contains("TUYA_IR_REQUEST_CONFLICT"));
    assert!(
        create_ir_operation(&db, &device_id, "AC", "Other", 15, false)
            .unwrap_err()
            .contains("TUYA_IR_SESSION_BUSY")
    );
    update_ir_operation(&db, &first.id, "arming", None, None, Some(false)).unwrap();
    let failed = update_ir_operation(
        &db,
        &first.id,
        "failed",
        None,
        Some("TUYA_IR_LEARN_TIMEOUT"),
        Some(true),
    )
    .unwrap();
    assert!(failed.cleanup_required);
    // Terminal operations cannot be overwritten by a late/duplicate task.
    assert!(
        update_ir_operation(&db, &first.id, "completed", None, None, Some(false))
            .unwrap_err()
            .contains("TUYA_IR_OPERATION_TERMINAL")
    );
    assert!(complete_ir_learn(
        &db,
        &first.id,
        IR_ENCODING_WIFI_SYSTEM_BASE64,
        "AQID",
        None,
        IR_PROFILE_WIFI_SYSTEM,
        true,
        Some("TUYA_IR_CLEANUP_FAILED"),
    )
    .unwrap_err()
    .contains("TUYA_IR_OPERATION_TERMINAL"));
    // Pending cleanup blocks a new learn until explicitly remediated.
    assert!(
        create_ir_operation(&db, &device_id, "AC", "Next", 15, false)
            .unwrap_err()
            .contains("TUYA_IR_SESSION_BUSY")
    );
    let remediated = mark_ir_cleanup_confirmed(&db, &first.id).unwrap();
    assert!(!remediated.cleanup_required);
    assert_eq!(
        remediated.error_code.as_deref(),
        Some("TUYA_IR_LEARN_TIMEOUT")
    );
    let next = create_ir_operation(&db, &device_id, "AC", "Next", 15, false).unwrap();
    assert_ne!(next.id, first.id);
}

#[test]
fn ac_climate_ir_tuple_persistence_uniqueness_and_atomic_learn() {
    let db = memory_db();
    let core_id = ensure_core_id(&db).unwrap();
    let device_id = local_device(&db, &core_id, "native-ir-ac");
    let remote = create_ir_remote_with_type(&db, &device_id, "Living AC", "ac").unwrap();
    assert_eq!(remote.remote_type, "ac");

    let cool_20 = ClimateIrState {
        power: "on".into(),
        mode: Some("cool".into()),
        temp_c: Some(20),
        fan: Some("auto".into()),
        swing: None,
    };
    let op = create_ir_operation_with_climate(
        &db,
        &device_id,
        "Living AC",
        "AC Cool 20C Auto",
        30,
        false,
        Some("req-ac-1"),
        Some(&cool_20),
    )
    .unwrap();
    assert_eq!(op.climate_state.as_ref(), Some(&cool_20));
    let (completed, saved) = complete_ir_learn(
        &db,
        &op.id,
        IR_ENCODING_WIFI_SYSTEM_BASE64,
        "AQIDBA==",
        Some("head-ac"),
        IR_PROFILE_WIFI_SYSTEM,
        false,
        None,
    )
    .unwrap();
    assert_eq!(completed.state, "completed");
    assert_eq!(saved.climate_state.as_ref(), Some(&cool_20));

    // Duplicate semantic tuple with a different command name is rejected without overwrite
    let dup_err = upsert_ir_code_with_climate(
        &db,
        &remote.id,
        "Different Name Same Tuple",
        IR_ENCODING_WIFI_SYSTEM_BASE64,
        "BQYHCA==",
        None,
        IR_PROFILE_WIFI_SYSTEM,
        false,
        Some(&cool_20),
    )
    .unwrap_err();
    assert!(dup_err.contains("TUYA_IR_CLIMATE_TUPLE_EXISTS"));
}

#[test]
fn v4_to_v5_migration_preserves_generic_ir_remotes_and_codes() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("legacy-v4.db");
    let store = SecretStore::from_environment(true).unwrap();
    {
        let conn = crate::persistence::open_with_secrets(&db_path, &store).unwrap();
        let core_id = ensure_core_id(&conn).unwrap();
        let _dev = local_device(&conn, &core_id, "native-ir-v4");
        conn.execute_batch(
            "DROP TABLE tuya_ir_codes;
            DROP TABLE tuya_ir_remotes;
            DROP TABLE tuya_ir_operations;
            CREATE TABLE tuya_ir_remotes(id TEXT PRIMARY KEY, device_id TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(device_id, name));
            CREATE TABLE tuya_ir_codes(id TEXT PRIMARY KEY, remote_id TEXT NOT NULL, command_name TEXT NOT NULL, encoding_format TEXT NOT NULL, raw_code TEXT NOT NULL, head TEXT, profile TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(remote_id, command_name));
            CREATE TABLE tuya_ir_operations(id TEXT PRIMARY KEY, device_id TEXT NOT NULL, remote_name TEXT NOT NULL, command_name TEXT, state TEXT NOT NULL, error_code TEXT, cleanup_required INTEGER NOT NULL DEFAULT 0, overwrite INTEGER NOT NULL DEFAULT 0, request_id TEXT NOT NULL DEFAULT '', timeout_seconds INTEGER NOT NULL DEFAULT 30, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deadline_at TEXT NOT NULL);
            PRAGMA user_version = 4;"
        ).unwrap();
        let dev_id: String = conn
            .query_row("SELECT id FROM devices LIMIT 1", [], |r| r.get(0))
            .unwrap();
        conn.execute(
            "INSERT INTO tuya_ir_remotes(id, device_id, name, created_at, updated_at) VALUES('irr_1', ?1, 'TV', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [&dev_id],
        ).unwrap();
        conn.execute(
            "INSERT INTO tuya_ir_codes(id, remote_id, command_name, encoding_format, raw_code, head, profile, created_at, updated_at) VALUES('irc_1', 'irr_1', 'Power', 'wifi_system_dp_base64_v1', 'AQIDBA==', 'h1', 'wifi_system_dp201_202_v1', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
            [],
        ).unwrap();
    }
    let migrated = crate::persistence::open_with_secrets(&db_path, &store).unwrap();
    let dev_id: String = migrated
        .query_row("SELECT id FROM devices LIMIT 1", [], |r| r.get(0))
        .unwrap();
    let remotes = list_ir_remotes(&migrated, &dev_id).unwrap();
    assert_eq!(remotes.len(), 1);
    assert_eq!(remotes[0].remote_type, "generic");
    let codes = list_ir_codes(&migrated, "irr_1").unwrap();
    assert_eq!(codes.len(), 1);
    assert_eq!(codes[0].command_name, "Power");
    assert!(codes[0].climate_state.is_none());
    let record = get_ir_code(&migrated, "irc_1").unwrap().unwrap();
    assert_eq!(record.raw_code, "AQIDBA==");
}
