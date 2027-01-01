use super::*;

#[test]
fn ir_sensitive_dps_are_filtered_only_for_explicit_ir_profile() {
    let dps: Map<String, Value> = serde_json::from_value(serde_json::json!({
        "1": true, "201": "{\"control\":\"study\"}", "202": "AQIDBA==", "20": "keep"
    }))
    .unwrap();
    let filtered = filter_local_dps(crate::runtime::tuya_profile::IR_PROFILE_WIFI_SYSTEM, &dps);
    assert!(filtered.get("1").is_some());
    assert!(filtered.get("20").is_some());
    assert!(filtered.get("201").is_none());
    assert!(filtered.get("202").is_none());
    let other = filter_local_dps("other_verified_profile", &dps);
    assert!(other.get("201").is_some());
    assert!(other.get("202").is_some());
    assert!(is_sensitive_local_dp(
        crate::runtime::tuya_profile::IR_PROFILE_WIFI_SYSTEM,
        "202"
    ));
    assert!(!is_sensitive_local_dp("other_verified_profile", "202"));
}

#[test]
fn cloud_ir_status_codes_are_filtered_from_ordinary_outputs() {
    let items = vec![
        TuyaCloudStatusItem {
            code: "switch_1".into(),
            value: Value::Bool(true),
        },
        TuyaCloudStatusItem {
            code: "ir_send".into(),
            value: Value::String("AQID".into()),
        },
        TuyaCloudStatusItem {
            code: "ir_study_result".into(),
            value: Value::String("secretraw".into()),
        },
        TuyaCloudStatusItem {
            code: "level".into(),
            value: Value::Number(3.into()),
        },
    ];
    let filtered = filter_cloud_status(&items);
    assert_eq!(filtered.len(), 2);
    assert_eq!(filtered[0].code, "switch_1");
    assert_eq!(filtered[1].code, "level");
}

#[test]
fn cloud_filter_preserves_unrelated_control_codes_and_context_filters_ir() {
    let items = vec![
        TuyaCloudStatusItem {
            code: "control".into(),
            value: Value::String("normal".into()),
        },
        TuyaCloudStatusItem {
            code: "study".into(),
            value: Value::Bool(false),
        },
        TuyaCloudStatusItem {
            code: "ir_send".into(),
            value: Value::String("secret".into()),
        },
    ];
    let non_ir = filter_cloud_status(&items);
    assert_eq!(non_ir.len(), 2);
    assert_eq!(non_ir[0].code, "control");
    assert_eq!(non_ir[1].code, "study");
    let ir = filter_cloud_status_with_context(&items, true);
    assert_eq!(ir.len(), 0);
}

#[test]
fn local_stale_generation_cannot_corrupt_raw_cache_and_cloud_partial_merge_preserves_keys() {
    use crate::registry::{self, ObservationEvidence};
    let secrets = crate::secret_store::SecretStore::from_environment(true).unwrap();
    let db =
        crate::persistence::open_with_secrets(std::path::Path::new(":memory:"), &secrets).unwrap();
    let core_id = registry::ensure_core_id(&db).unwrap();
    let ts = |offset: i64| {
        crate::time_util::format_iso_millis(
            time::OffsetDateTime::now_utc() + time::Duration::seconds(offset),
        )
    };
    db.execute("INSERT INTO devices(id,name,availability,revision,state_json,removed,created_at,updated_at) VALUES('d_loc','Local','unknown',0,'{}',0,?1,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES('d_loc','tuya_local','native-1','',10,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO device_capabilities(device_id,endpoint,capability_id,kind,access,value_type) VALUES('d_loc','','power','property','read_write','boolean')", []).unwrap();
    db.execute("INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES('d_loc','','power','tuya_local','{\"dp\":1}')", []).unwrap();
    db.execute("INSERT INTO tuya_local_devices(device_id,local_key,ip,version,enabled,online,dps_json,updated_at,ir_profile) VALUES('native-1','enc','192.168.1.2','3.3',1,1,'{}',?1,'')", [ts(0)]).unwrap();
    let first = serde_json::json!({"1": true}).as_object().unwrap().clone();
    observe_local_dps_locked(
        &db,
        &core_id,
        "native-1",
        &first,
        Some(10),
        None,
        "test",
        &ts(1),
    )
    .unwrap();
    let old = serde_json::json!({"1": false}).as_object().unwrap().clone();
    let events = observe_local_dps_locked(
        &db,
        &core_id,
        "native-1",
        &old,
        Some(9),
        None,
        "test",
        &ts(2),
    )
    .unwrap();
    assert!(events.is_empty());
    let raw: String = db
        .query_row(
            "SELECT dps_json FROM tuya_local_devices WHERE device_id='native-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(
        raw.contains("true"),
        "stale generation must not overwrite raw cache: {raw}"
    );
    assert!(!raw.contains("false"));
    // Restart epoch reset makes the first new Local generation acceptable.
    registry::reset_local_observation_epoch(&db).unwrap();
    let fresh = observe_local_dps_locked(
        &db,
        &core_id,
        "native-1",
        &old,
        Some(1),
        None,
        "test",
        &ts(3),
    )
    .unwrap();
    assert!(!fresh.is_empty());
    // Cloud partial snapshot merges cache without losing keys absent from the delta.
    db.execute("INSERT INTO tuya_cloud_config(id,region,client_id,client_secret,uid,enabled,last_sync_status,config_revision,updated_at) VALUES('default','sg','c','s','u',1,'ready',1,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO devices(id,name,availability,revision,state_json,removed,created_at,updated_at) VALUES('d_cloud','Cloud','unknown',0,'{}',0,?1,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES('d_cloud','tuya_cloud','cloud-1','',10,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO device_capabilities(device_id,endpoint,capability_id,kind,access,value_type) VALUES('d_cloud','','power','property','read_write','boolean')", []).unwrap();
    db.execute("INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES('d_cloud','','power','tuya_cloud','{\"code\":\"switch_1\"}')", []).unwrap();
    db.execute("INSERT INTO tuya_cloud_devices(id,name,category,product_name,online,status_json,updated_at) VALUES('cloud-1','C','x','x',1,'[]',?1)", [ts(0)]).unwrap();
    let first_items = vec![
        TuyaCloudStatusItem {
            code: "switch_1".into(),
            value: Value::Bool(true),
        },
        TuyaCloudStatusItem {
            code: "level".into(),
            value: Value::Number(1.into()),
        },
    ];
    observe_cloud_status_locked(
        &db,
        &core_id,
        "cloud-1",
        &first_items,
        Some(Availability::Online),
        &ts(1),
        "test",
        Some(1),
    )
    .unwrap();
    let partial = vec![TuyaCloudStatusItem {
        code: "level".into(),
        value: Value::Number(2.into()),
    }];
    observe_cloud_status_locked(
        &db,
        &core_id,
        "cloud-1",
        &partial,
        Some(Availability::Online),
        &ts(2),
        "test",
        Some(1),
    )
    .unwrap();
    let status_json: String = db
        .query_row(
            "SELECT status_json FROM tuya_cloud_devices WHERE id='cloud-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let cached: Vec<TuyaCloudStatusItem> = serde_json::from_str(&status_json).unwrap();
    assert!(cached
        .iter()
        .any(|item| item.code == "switch_1" && item.value == Value::Bool(true)));
    assert!(cached
        .iter()
        .any(|item| item.code == "level" && item.value == Value::Number(2.into())));
    let _ = ObservationEvidence {
        adapter: registry::ADAPTER_TUYA_CLOUD.into(),
        native_id: "cloud-1".into(),
        generation: None,
        source: "test".into(),
        event_sequence: None,
        observation_revision: None,
    };
}

#[test]
fn unchanged_online_liveness_refreshes_availability_at_without_property_or_revision_changes() {
    use crate::registry;
    let secrets = crate::secret_store::SecretStore::from_environment(true).unwrap();
    let db =
        crate::persistence::open_with_secrets(std::path::Path::new(":memory:"), &secrets).unwrap();
    let core_id = registry::ensure_core_id(&db).unwrap();
    let ts = |offset: i64| {
        crate::time_util::format_iso_millis(
            time::OffsetDateTime::now_utc() + time::Duration::seconds(offset),
        )
    };
    db.execute("INSERT INTO devices(id,name,availability,revision,state_json,observed_at,removed,created_at,updated_at) VALUES('d_stateless','IR','unknown',0,'{}','2020-01-01T00:00:00.000Z',0,?1,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES('d_stateless','tuya_local','native-s','',10,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO tuya_local_devices(device_id,local_key,ip,version,enabled,online,dps_json,updated_at,ir_profile) VALUES('native-s','enc','192.168.1.3','3.3',1,1,'{}',?1,'wifi_system_dp201_202_v1')", [ts(0)]).unwrap();
    let t1 = ts(1);
    observe_local_availability_locked(
        &db,
        &core_id,
        "native-s",
        Availability::Online,
        &t1,
        Some(1),
        "heartbeat_liveness",
    )
    .unwrap();
    let first: (Option<String>, Option<String>, i64) = db
        .query_row(
            "SELECT availability_at,observed_at,revision FROM devices WHERE id='d_stateless'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(first.0.as_deref(), Some(t1.as_str()));
    assert_eq!(first.1.as_deref(), Some("2020-01-01T00:00:00.000Z"));
    let t2 = ts(2);
    let events = observe_local_availability_locked(
        &db,
        &core_id,
        "native-s",
        Availability::Online,
        &t2,
        Some(1),
        "heartbeat_liveness",
    )
    .unwrap();
    assert!(events.is_empty());
    let second: (Option<String>, Option<String>, i64) = db
        .query_row(
            "SELECT availability_at,observed_at,revision FROM devices WHERE id='d_stateless'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(second.0.as_deref(), Some(t2.as_str()));
    assert_eq!(second.1, first.1);
    assert_eq!(second.2, first.2);
    // Older stale availability evidence cannot overwrite newer liveness/offline.
    let t3 = ts(3);
    observe_local_availability_locked(
        &db,
        &core_id,
        "native-s",
        Availability::Offline,
        &t3,
        Some(1),
        "session_state",
    )
    .unwrap();
    observe_local_availability_locked(
        &db,
        &core_id,
        "native-s",
        Availability::Online,
        &t2,
        Some(1),
        "heartbeat_liveness",
    )
    .unwrap();
    let availability: String = db
        .query_row(
            "SELECT availability FROM devices WHERE id='d_stateless'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(availability, "offline");
}

#[test]
fn cached_power_and_unrelated_delta_do_not_confirm_but_matching_delta_confirms_once() {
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
    db.execute("INSERT INTO devices(id,name,availability,revision,state_json,removed,created_at,updated_at) VALUES('d_c','C','unknown',0,'{}',0,?1,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES('d_c','tuya_local','native-c','',10,?1)", [ts(0)]).unwrap();
    for (id, dp) in [("power", 1), ("temperature", 2)] {
        db.execute("INSERT INTO device_capabilities(device_id,endpoint,capability_id,kind,access,value_type) VALUES('d_c','',?1,'property','read_write',?2)", rusqlite::params![id, if id == "power" { "boolean" } else { "number" }]).unwrap();
        db.execute("INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES('d_c','',?1,'tuya_local',?2)", rusqlite::params![id, format!("{{\"dp\":{dp}}}")]).unwrap();
    }
    db.execute("INSERT INTO tuya_local_devices(device_id,local_key,ip,version,enabled,online,dps_json,updated_at,ir_profile) VALUES('native-c','enc','192.168.1.9','3.3',1,1,'{}',?1,'')", [ts(0)]).unwrap();
    let power = serde_json::json!({"1": true}).as_object().unwrap().clone();
    let temp = serde_json::json!({"2": 25}).as_object().unwrap().clone();
    observe_local_dps_locked(
        &db,
        &core_id,
        "native-c",
        &power,
        Some(1),
        Some(1),
        "test",
        &ts(-1000),
    )
    .unwrap();
    let command = registry::insert_command(
        &db,
        "d_c",
        "tester",
        "req-evidence",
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
        Some(&ts(-100)),
        None,
        Some(0),
    )
    .unwrap();
    // Unrelated temperature delta after dispatch must not confirm cached power.
    observe_local_dps_locked(
        &db,
        &core_id,
        "native-c",
        &temp,
        Some(1),
        Some(2),
        "test",
        &ts(10),
    )
    .unwrap();
    let still = registry::confirm_command_from_fresh_state(&db, &core_id, &command.id)
        .unwrap()
        .unwrap();
    assert_eq!(still.status, crate::domain::CommandStatus::Dispatched);
    // Actual post-send power delta confirms exactly once.
    observe_local_dps_locked(
        &db,
        &core_id,
        "native-c",
        &power,
        Some(1),
        Some(3),
        "test",
        &ts(20),
    )
    .unwrap();
    let confirmed = registry::confirm_command_from_fresh_state(&db, &core_id, &command.id)
        .unwrap()
        .unwrap();
    assert_eq!(confirmed.status, crate::domain::CommandStatus::Confirmed);
    // Evidence is consumed; a later matching pending command needs a fresh delta.
    let second = registry::insert_command(
        &db,
        "d_c",
        "tester",
        "req-evidence-2",
        "power",
        "",
        &Value::Bool(true),
        3600,
        None,
    )
    .unwrap();
    registry::update_command_outcome(
        &db,
        &second.id,
        crate::domain::CommandStatus::Dispatched,
        None,
        None,
        None,
        None,
        Some(1),
        Some(&ts(15)),
        None,
        Some(0),
    )
    .unwrap();
    let second_after = registry::confirm_command_from_fresh_state(&db, &core_id, &second.id)
        .unwrap()
        .unwrap();
    assert_eq!(
        second_after.status,
        crate::domain::CommandStatus::Dispatched
    );
}

#[test]
fn cloud_observation_confirmation_requires_matching_config_revision() {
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
    db.execute("INSERT INTO devices(id,name,availability,revision,state_json,removed,created_at,updated_at) VALUES('d_cl','Cloud','unknown',0,'{}',0,?1,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES('d_cl','tuya_cloud','cloud-rev','',10,?1)", [ts(0)]).unwrap();
    db.execute("INSERT INTO device_capabilities(device_id,endpoint,capability_id,kind,access,value_type) VALUES('d_cl','','power','property','read_write','boolean')", []).unwrap();
    db.execute("INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES('d_cl','','power','tuya_cloud','{\"code\":\"switch_1\"}')", []).unwrap();
    db.execute("INSERT INTO tuya_cloud_devices(id,name,category,product_name,online,status_json,account_revision,updated_at) VALUES('cloud-rev','C','cz','p',1,'[]',2,?1)", [ts(0)]).unwrap();
    let old_cmd = registry::insert_command(
        &db,
        "d_cl",
        "tester",
        "old-rev",
        "power",
        "",
        &Value::Bool(true),
        3600,
        None,
    )
    .unwrap();
    registry::update_command_outcome(
        &db,
        &old_cmd.id,
        crate::domain::CommandStatus::Dispatched,
        None,
        None,
        None,
        None,
        None,
        Some(&ts(-50)),
        Some(1),
        None,
    )
    .unwrap();
    db.execute(
        "UPDATE tuya_cloud_config SET config_revision=2 WHERE id='default'",
        [],
    )
    .unwrap();
    let new_cmd = registry::insert_command(
        &db,
        "d_cl",
        "tester",
        "new-rev",
        "power",
        "",
        &Value::Bool(false),
        3600,
        None,
    )
    .unwrap();
    registry::update_command_outcome(
        &db,
        &new_cmd.id,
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
    let status = vec![TuyaCloudStatusItem {
        code: "switch_1".into(),
        value: Value::Bool(false),
    }];
    observe_cloud_status_locked(
        &db,
        &core_id,
        "cloud-rev",
        &status,
        Some(Availability::Online),
        &ts(10),
        "cloud_sync",
        Some(2),
    )
    .unwrap();
    let old_after = registry::get_command(&db, &old_cmd.id).unwrap().unwrap();
    let new_after = registry::get_command(&db, &new_cmd.id).unwrap().unwrap();
    assert_eq!(old_after.status, crate::domain::CommandStatus::Dispatched);
    assert_eq!(new_after.status, crate::domain::CommandStatus::Confirmed);
}

#[path = "tuya_observation/rotation.rs"]
mod rotation;
