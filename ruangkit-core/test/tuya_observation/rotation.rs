use super::*;

#[test]
fn cloud_ingress_rejects_missing_stale_revision_and_rotation_fences_old_receipts() {
    use crate::registry;
    let secrets = crate::secret_store::SecretStore::from_environment(true).unwrap();
    let db =
        crate::persistence::open_with_secrets(std::path::Path::new(":memory:"), &secrets).unwrap();
    let core_id = registry::ensure_core_id(&db).unwrap();
    let ts = |offset_ms: i64| {
        crate::time_util::format_iso_millis(
            time::OffsetDateTime::now_utc() + time::Duration::milliseconds(offset_ms),
        )
    };
    db.execute("INSERT INTO tuya_cloud_config(id,region,client_id,client_secret,uid,enabled,last_sync_status,config_revision,updated_at) VALUES('default','sg','c','s','u',1,'ready',1,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO devices(id,name,availability,revision,state_json,removed,created_at,updated_at) VALUES('d_rot','Cloud','unknown',0,'{}',0,?1,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES('d_rot','tuya_cloud','cloud-rot','',10,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO device_capabilities(device_id,endpoint,capability_id,kind,access,value_type) VALUES('d_rot','','power','property','read_write','boolean')", []).unwrap();
    db.execute("INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES('d_rot','','power','tuya_cloud','{\"code\":\"switch_1\"}')", []).unwrap();
    db.execute("INSERT INTO tuya_cloud_devices(id,name,category,product_name,online,status_json,account_revision,updated_at) VALUES('cloud-rot','C','cz','p',1,'[]',1,?1)", [ts(0)]).unwrap();
    let old_cmd = registry::insert_command(
        &db,
        "d_rot",
        "tester",
        "rot-old",
        "power",
        "",
        &Value::Bool(true),
        3600,
        None,
    )
    .unwrap();
    let true_status = vec![TuyaCloudStatusItem {
        code: "switch_1".into(),
        value: Value::Bool(true),
    }];
    // Missing/stale revision is rejected before cache or canonical state mutation.
    assert!(observe_cloud_status_locked(
        &db,
        &core_id,
        "cloud-rot",
        &true_status,
        Some(Availability::Online),
        &ts(-40),
        "old_delta",
        None,
    )
    .is_err());
    assert!(observe_cloud_status_locked(
        &db,
        &core_id,
        "cloud-rot",
        &true_status,
        Some(Availability::Online),
        &ts(-30),
        "old_delta",
        Some(2),
    )
    .is_err());
    let cached: String = db
        .query_row(
            "SELECT status_json FROM tuya_cloud_devices WHERE id='cloud-rot'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(cached, "[]");
    let canonical: String = db
        .query_row("SELECT state_json FROM devices WHERE id='d_rot'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(canonical, "{}");
    // Pre-ACK evidence arrives while the old command is still accepted, then
    // configuration rotates before the old receipt can be persisted.
    observe_cloud_status_locked(
        &db,
        &core_id,
        "cloud-rot",
        &true_status,
        Some(Availability::Online),
        &ts(-20),
        "pre_ack",
        Some(1),
    )
    .unwrap();
    let accepted_before = registry::get_command(&db, &old_cmd.id).unwrap().unwrap();
    assert_eq!(
        accepted_before.status,
        crate::domain::CommandStatus::Accepted
    );
    let evidence_before: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM device_capability_observations WHERE device_id='d_rot'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(evidence_before, 1);
    db.execute_batch("SAVEPOINT rotate").unwrap();
    db.execute(
        "UPDATE tuya_cloud_config SET config_revision=2 WHERE id='default'",
        [],
    )
    .unwrap();
    registry::invalidate_cloud_config_change(&db).unwrap();
    db.execute_batch("RELEASE rotate").unwrap();
    let old_receipt = registry::update_command_outcome(
        &db,
        &old_cmd.id,
        crate::domain::CommandStatus::Dispatched,
        None,
        None,
        None,
        None,
        None,
        Some(&ts(-15)),
        Some(1),
        None,
    )
    .unwrap()
    .unwrap();
    assert_eq!(old_receipt.status, crate::domain::CommandStatus::Unknown);
    let old_terminal = registry::get_command(&db, &old_cmd.id).unwrap().unwrap();
    assert_eq!(old_terminal.status, crate::domain::CommandStatus::Unknown);
    assert_eq!(
        old_terminal.error_code.as_deref(),
        Some("TUYA_CLOUD_CONFIG_CHANGED")
    );
    let evidence_count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM device_capability_observations WHERE device_id='d_rot'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(evidence_count, 0);
    // Old evidence/receipt cannot resurrect or confirm the fenced command.
    let remained = registry::confirm_command_from_fresh_state(&db, &core_id, &old_cmd.id)
        .unwrap()
        .unwrap();
    assert_eq!(remained.status, crate::domain::CommandStatus::Unknown);
    // Even if a legacy stale receipt/evidence pair with revision 1 remains,
    // the fresh helper requires revision == active current revision 2.
    let stale_cmd = registry::insert_command(
        &db,
        "d_rot",
        "tester",
        "rot-stale-receipt",
        "power",
        "",
        &Value::Bool(true),
        3600,
        None,
    )
    .unwrap();
    registry::update_command_outcome(
        &db,
        &stale_cmd.id,
        crate::domain::CommandStatus::Dispatched,
        None,
        None,
        None,
        None,
        None,
        Some(&ts(5)),
        Some(1),
        None,
    )
    .unwrap();
    db.execute(
        "INSERT INTO device_capability_observations(device_id,capability_key,value_json,observed_at,adapter,generation,event_sequence,observation_revision) VALUES('d_rot','power','true',?1,'tuya_cloud',NULL,NULL,1) ON CONFLICT(device_id,capability_key) DO UPDATE SET value_json=excluded.value_json,observed_at=excluded.observed_at,observation_revision=excluded.observation_revision",
        [ts(5)],
    )
    .unwrap();
    let stale_after = registry::confirm_command_from_fresh_state(&db, &core_id, &stale_cmd.id)
        .unwrap()
        .unwrap();
    assert_eq!(stale_after.status, crate::domain::CommandStatus::Dispatched);
    let fresh_cmd = registry::insert_command(
        &db,
        "d_rot",
        "tester",
        "rot-fresh",
        "power",
        "",
        &Value::Bool(false),
        3600,
        None,
    )
    .unwrap();
    registry::update_command_outcome(
        &db,
        &fresh_cmd.id,
        crate::domain::CommandStatus::Dispatched,
        None,
        None,
        None,
        None,
        None,
        Some(&ts(-10)),
        Some(2),
        None,
    )
    .unwrap();
    let false_status = vec![TuyaCloudStatusItem {
        code: "switch_1".into(),
        value: Value::Bool(false),
    }];
    observe_cloud_status_locked(
        &db,
        &core_id,
        "cloud-rot",
        &false_status,
        Some(Availability::Online),
        &ts(10),
        "fresh",
        Some(2),
    )
    .unwrap();
    let fresh_after = registry::get_command(&db, &fresh_cmd.id).unwrap().unwrap();
    assert_eq!(fresh_after.status, crate::domain::CommandStatus::Confirmed);
    let old_after = registry::get_command(&db, &old_cmd.id).unwrap().unwrap();
    assert_eq!(old_after.status, crate::domain::CommandStatus::Unknown);
}

#[test]
fn duplicate_local_event_identity_cannot_confirm_competing_command() {
    use crate::registry;
    let secrets = crate::secret_store::SecretStore::from_environment(true).unwrap();
    let db =
        crate::persistence::open_with_secrets(std::path::Path::new(":memory:"), &secrets).unwrap();
    let core_id = registry::ensure_core_id(&db).unwrap();
    let ts = |offset_ms: i64| {
        crate::time_util::format_iso_millis(
            time::OffsetDateTime::now_utc() + time::Duration::milliseconds(offset_ms),
        )
    };
    db.execute("INSERT INTO devices(id,name,availability,revision,state_json,removed,created_at,updated_at) VALUES('d_dup','Local','unknown',0,'{}',0,?1,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES('d_dup','tuya_local','native-dup','',10,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO device_capabilities(device_id,endpoint,capability_id,kind,access,value_type) VALUES('d_dup','','power','property','read_write','boolean')", []).unwrap();
    db.execute("INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES('d_dup','','power','tuya_local','{\"dp\":1}')", []).unwrap();
    db.execute("INSERT INTO tuya_local_devices(device_id,local_key,ip,version,enabled,online,dps_json,updated_at,ir_profile) VALUES('native-dup','enc','192.168.1.4','3.3',1,1,'{}',?1,'')", [ts(0)]).unwrap();
    for (request, offset) in [("dup-1", -30), ("dup-2", -20)] {
        let command = registry::insert_command(
            &db,
            "d_dup",
            "tester",
            request,
            "power",
            "",
            &Value::Bool(true),
            3600,
            None,
        )
        .unwrap();
        registry::update_command_outcome(
            &db,
            &command.id,
            crate::domain::CommandStatus::Dispatched,
            None,
            None,
            None,
            None,
            Some(1),
            Some(&ts(offset)),
            None,
            Some(0),
        )
        .unwrap();
    }
    let first_two: Vec<String> = {
        let mut stmt = db
            .prepare("SELECT id FROM command_journal WHERE device_id='d_dup' ORDER BY request_id")
            .unwrap();
        let rows = stmt.query_map([], |r| r.get(0)).unwrap();
        rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
    };
    let dps = serde_json::json!({"1": true}).as_object().unwrap().clone();
    observe_local_dps_locked(
        &db,
        &core_id,
        "native-dup",
        &dps,
        Some(1),
        Some(5),
        "test",
        &ts(10),
    )
    .unwrap();
    let first_after = registry::get_command(&db, &first_two[0]).unwrap().unwrap();
    let second_after = registry::get_command(&db, &first_two[1]).unwrap().unwrap();
    assert_eq!(
        [first_after.status, second_after.status]
            .iter()
            .filter(|status| **status == crate::domain::CommandStatus::Confirmed)
            .count(),
        1
    );
    assert_eq!(
        [first_after.status, second_after.status]
            .iter()
            .filter(|status| **status == crate::domain::CommandStatus::Dispatched)
            .count(),
        1
    );
    let confirmed_id = if first_after.status == crate::domain::CommandStatus::Confirmed {
        first_two[0].clone()
    } else {
        first_two[1].clone()
    };
    let competing_id = if confirmed_id == first_two[0] {
        first_two[1].clone()
    } else {
        first_two[0].clone()
    };
    // Re-ingesting the exact same generation+sequence identity is refused.
    let raw_before: String = db
        .query_row(
            "SELECT dps_json FROM tuya_local_devices WHERE device_id='native-dup'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let replay = observe_local_dps_locked(
        &db,
        &core_id,
        "native-dup",
        &serde_json::json!({"1": false}).as_object().unwrap().clone(),
        Some(1),
        Some(5),
        "duplicate",
        &ts(20),
    )
    .unwrap();
    assert!(replay.is_empty());
    let confirmed_still = registry::get_command(&db, &confirmed_id).unwrap().unwrap();
    assert_eq!(
        confirmed_still.status,
        crate::domain::CommandStatus::Confirmed
    );
    let competing_still = registry::get_command(&db, &competing_id).unwrap().unwrap();
    assert_eq!(
        competing_still.status,
        crate::domain::CommandStatus::Dispatched
    );
    let raw_after: String = db
        .query_row(
            "SELECT dps_json FROM tuya_local_devices WHERE device_id='native-dup'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(raw_before, raw_after);
    assert!(!raw_after.contains("false"));
}
