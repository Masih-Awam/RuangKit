use super::*;
use crate::secret_store::SecretStore;
use std::path::Path;

fn memory_db() -> Connection {
    let store = SecretStore::from_environment(true).unwrap();
    crate::persistence::open_with_secrets(Path::new(":memory:"), &store).unwrap()
}

#[test]
fn typed_outcome_metadata_dispatch_generation_and_atomic_terminal_transitions() {
    let db = memory_db();
    let command = insert_command(
        &db,
        "d_0123456789abcdef01234567",
        "tester",
        "req-1",
        "power",
        "",
        &json!(true),
        3600,
        None,
    )
    .unwrap();
    assert_eq!(command.status, CommandStatus::Accepted);
    let dispatched = update_command_outcome(
        &db,
        &command.id,
        CommandStatus::Dispatched,
        None,
        None,
        None,
        None,
        Some(42),
        None,
        None,
        None,
    )
    .unwrap()
    .unwrap();
    assert_eq!(dispatched.status, CommandStatus::Dispatched);
    let generation: Option<i64> = db
        .query_row(
            "SELECT dispatch_generation FROM command_journal WHERE id=?1",
            [&command.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(generation, Some(42));
    // Confirmation is terminal; a racing timeout update cannot overwrite it.
    let confirmed = update_command_outcome(
        &db,
        &command.id,
        CommandStatus::Confirmed,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap()
    .unwrap();
    assert_eq!(confirmed.status, CommandStatus::Confirmed);
    let after_timeout = update_command_outcome(
        &db,
        &command.id,
        CommandStatus::Timeout,
        Some("late"),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap()
    .unwrap();
    assert_eq!(after_timeout.status, CommandStatus::Confirmed);
    // Rejection metadata persists for a fresh command.
    let rejected = insert_command(
        &db,
        "d_0123456789abcdef01234567",
        "tester",
        "req-2",
        "power",
        "",
        &json!(false),
        3600,
        None,
    )
    .unwrap();
    let failed = update_command_outcome(
        &db,
        &rejected.id,
        CommandStatus::Failed,
        Some("TUYA_AUTH_FAILED at validate: rejected"),
        Some("TUYA_AUTH_FAILED"),
        Some("validate"),
        Some("rejected"),
        None,
        None,
        None,
        None,
    )
    .unwrap()
    .unwrap();
    assert_eq!(failed.error_code.as_deref(), Some("TUYA_AUTH_FAILED"));
    assert_eq!(failed.error_stage.as_deref(), Some("validate"));
    assert_eq!(failed.error_kind.as_deref(), Some("rejected"));
    let persisted = get_command(&db, &rejected.id).unwrap().unwrap();
    assert_eq!(persisted.error_code.as_deref(), Some("TUYA_AUTH_FAILED"));
}

#[test]
fn interrupted_commands_recover_as_unknown_without_replay_and_epoch_reset_is_scoped() {
    let db = memory_db();
    let accepted = insert_command(
        &db,
        "d_0123456789abcdef01234567",
        "tester",
        "req-a",
        "power",
        "",
        &json!(true),
        3600,
        None,
    )
    .unwrap();
    let dispatched = insert_command(
        &db,
        "d_0123456789abcdef01234567",
        "tester",
        "req-b",
        "power",
        "",
        &json!(false),
        3600,
        None,
    )
    .unwrap();
    update_command_status(&db, &dispatched.id, CommandStatus::Dispatched, None).unwrap();
    let done = insert_command(
        &db,
        "d_0123456789abcdef01234567",
        "tester",
        "req-c",
        "power",
        "",
        &json!(false),
        3600,
        None,
    )
    .unwrap();
    update_command_status(&db, &done.id, CommandStatus::Confirmed, None).unwrap();
    let recovered = recover_interrupted_commands(&db).unwrap();
    assert_eq!(recovered, 2);
    for id in [&accepted.id, &dispatched.id] {
        let command = get_command(&db, id).unwrap().unwrap();
        assert_eq!(command.status, CommandStatus::Unknown);
        assert_eq!(command.error_kind.as_deref(), Some("unknown_outcome"));
        assert_eq!(
            command.error_code.as_deref(),
            Some("TUYA_DISPATCH_INTERRUPTED")
        );
    }
    assert_eq!(
        get_command(&db, &done.id).unwrap().unwrap().status,
        CommandStatus::Confirmed
    );
    // Boot-scoped Local generation reset clears only Local observation epochs.
    db.execute(
        "INSERT INTO devices(id,name,availability,revision,state_json,observation_adapter,observation_generation,created_at,updated_at) VALUES('d_loc','Local','unknown',0,'{}','tuya_local:native-1',9,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
        [],
    )
    .unwrap();
    db.execute(
        "INSERT INTO devices(id,name,availability,revision,state_json,observation_adapter,observation_generation,created_at,updated_at) VALUES('d_cloud','Cloud','unknown',0,'{}','tuya_cloud:native-2',9,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
        [],
    )
    .unwrap();
    reset_local_observation_epoch(&db).unwrap();
    let local_gen: Option<i64> = db
        .query_row(
            "SELECT observation_generation FROM devices WHERE id='d_loc'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let cloud_gen: Option<i64> = db
        .query_row(
            "SELECT observation_generation FROM devices WHERE id='d_cloud'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(local_gen, None);
    assert_eq!(cloud_gen, Some(9));
    // First post-restart Local frame at generation 1 is accepted after reset.
    let fresh = observation_evidence_fresh(
        &db,
        "d_loc",
        &now_iso(),
        Some(&ObservationEvidence {
            adapter: ADAPTER_TUYA_LOCAL.into(),
            native_id: "native-1".into(),
            generation: Some(1),
            source: "unsolicited_status".into(),
            event_sequence: None,
            observation_revision: None,
        }),
    )
    .unwrap();
    assert!(fresh);
}

#[test]
fn active_expired_commands_are_not_pruned_and_fresh_evidence_confirmation_is_generation_bound() {
    let db = memory_db();
    db.execute("INSERT INTO devices(id,name,availability,revision,state_json,observed_at,observation_generation,removed,created_at,updated_at) VALUES('d_0123456789abcdef01234567','P','online',1,'{}','2020-01-01T00:00:00.000Z',5,0,'2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z')", []).unwrap();
    let command = insert_command(
        &db,
        "d_0123456789abcdef01234567",
        "tester",
        "req-confirm",
        "power",
        "",
        &json!(true),
        3600,
        Some("2020-01-01T00:00:00.000Z"),
    )
    .unwrap();
    // Retention expiry must not evict an active accepted/dispatched command.
    assert_eq!(cleanup_expired_commands(&db).unwrap(), 0);
    assert!(get_command(&db, &command.id).unwrap().is_some());
    let dispatched = update_command_outcome(
        &db,
        &command.id,
        CommandStatus::Dispatched,
        None,
        None,
        None,
        None,
        Some(5),
        Some("2019-12-31T23:59:59.000Z"),
        None,
        Some(10),
    )
    .unwrap()
    .unwrap();
    assert_eq!(dispatched.status, CommandStatus::Dispatched);
    // A cached state_json value is NOT evidence (F2): no per-capability row.
    let not_confirmed = confirm_command_from_fresh_state(&db, "c", &command.id)
        .unwrap()
        .unwrap();
    assert_eq!(not_confirmed.status, CommandStatus::Dispatched);
    // Wrong generation evidence cannot confirm.
    db.execute(
        "INSERT INTO device_capability_observations(device_id,capability_key,value_json,observed_at,adapter,generation,event_sequence,observation_revision) VALUES('d_0123456789abcdef01234567','power','true','2020-01-01T00:00:01.000Z','tuya_local',4,11,0)",
        [],
    )
    .unwrap();
    let not_confirmed = confirm_command_from_fresh_state(&db, "c", &command.id)
        .unwrap()
        .unwrap();
    assert_eq!(not_confirmed.status, CommandStatus::Dispatched);
    // Matching generation and post-send evidence confirms exactly once.
    db.execute(
        "UPDATE device_capability_observations SET generation=5, event_sequence=10 WHERE device_id='d_0123456789abcdef01234567' AND capability_key='power'",
        [],
    )
    .unwrap();
    // Equal-to-boundary sequence is pre-send and must not confirm.
    let pre_send = confirm_command_from_fresh_state(&db, "c", &command.id)
        .unwrap()
        .unwrap();
    assert_eq!(pre_send.status, CommandStatus::Dispatched);
    db.execute(
        "UPDATE device_capability_observations SET event_sequence=11 WHERE device_id='d_0123456789abcdef01234567' AND capability_key='power'",
        [],
    )
    .unwrap();
    let confirmed = confirm_command_from_fresh_state(&db, "c", &command.id)
        .unwrap()
        .unwrap();
    assert_eq!(confirmed.status, CommandStatus::Confirmed);
    // Consumed evidence cannot confirm a second conflicting command.
    let second = insert_command(
        &db,
        "d_0123456789abcdef01234567",
        "tester",
        "req-confirm-2",
        "power",
        "",
        &json!(true),
        3600,
        None,
    )
    .unwrap();
    update_command_outcome(
        &db,
        &second.id,
        CommandStatus::Dispatched,
        None,
        None,
        None,
        None,
        Some(5),
        Some("2019-12-31T23:59:59.000Z"),
        None,
        Some(10),
    )
    .unwrap();
    let second_after = confirm_command_from_fresh_state(&db, "c", &second.id)
        .unwrap()
        .unwrap();
    assert_eq!(second_after.status, CommandStatus::Dispatched);
    // Terminal entry can now be pruned by retention once its retention deadline passes.
    db.execute(
        "UPDATE command_journal SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?1",
        [&command.id],
    )
    .unwrap();
    assert_eq!(cleanup_expired_commands(&db).unwrap(), 1);
    assert!(get_command(&db, &command.id).unwrap().is_none());
    let late = update_command_outcome(
        &db,
        &command.id,
        CommandStatus::Timeout,
        Some("late"),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap();
    assert!(late.is_none());
}

#[test]
fn cloud_spec_cache_ttl_product_mismatch_and_stale_flag_are_enforced() {
    let db = memory_db();
    save_cloud_specification_versioned(
        &db,
        "dev-1",
        &json!({"category": "cz", "functions": [], "status": []}),
        "test",
        "cz",
        "product-a",
    )
    .unwrap();
    assert!(cloud_specification_fresh(&db, "dev-1", "product-a", 3600).unwrap());
    assert!(!cloud_specification_fresh(&db, "dev-1", "product-b", 3600).unwrap());
    assert!(!cloud_specification_fresh(&db, "dev-1", "product-a", 0).unwrap());
    mark_cloud_specification_stale(&db, "dev-1").unwrap();
    assert!(!cloud_specification_fresh(&db, "dev-1", "product-a", 3600).unwrap());
}
