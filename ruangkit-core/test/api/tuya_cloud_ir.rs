use crate::persistence;
use crate::registry::{self, CloudIrKeyRecord, CloudIrRemoteRecord, IrImportMode};
use crate::tuya_cloud::TuyaCloudIrRemote;
use std::path::Path;

#[test]
fn cloud_ir_remote_classification_is_authoritative() {
    let preset = TuyaCloudIrRemote {
        remote_id: "r1".into(),
        remote_name: "TV".into(),
        category_id: 2,
        brand_id: 32,
        brand_name: "LG".into(),
        remote_index: 1192,
        area_id: None,
        operator_id: None,
        is_diy: None,
    };
    assert_eq!(preset.remote_kind(), "preset");
    assert!(!preset.resolved_is_diy());

    let ambiguous = TuyaCloudIrRemote {
        remote_id: "r2".into(),
        remote_name: "Custom Fan".into(),
        category_id: 11,
        brand_id: 0,
        brand_name: String::new(),
        remote_index: 0,
        area_id: None,
        operator_id: None,
        is_diy: None,
    };
    assert_eq!(ambiguous.remote_kind(), "unknown");
    assert!(!ambiguous.resolved_is_diy());

    let explicit_diy = TuyaCloudIrRemote {
        is_diy: Some(true),
        ..ambiguous
    };
    assert_eq!(explicit_diy.remote_kind(), "diy");
    assert!(explicit_diy.resolved_is_diy());
}

#[test]
fn cloud_ir_cache_stores_duplicate_names_and_hides_raw_secrets() {
    let mut db = persistence::open(Path::new(":memory:")).expect("open memory db");
    let now = "2027-01-02T06:00:00Z";
    db.execute(
        "INSERT INTO devices(id,name,type,availability,revision,state_json,created_at,updated_at) VALUES('d_cloudhub0000000000000001','Cloud Blaster','ir','online',1,'{}',?1,?1)",
        [now],
    )
    .unwrap();

    let records = vec![
        CloudIrRemoteRecord {
            remote_id: "rem_1",
            remote_name: "Living Room AC",
            category_id: 5,
            brand_id: 187,
            brand_name: "DaiKin",
            remote_index: 10502,
            is_diy: false,
            remote_kind: "preset",
        },
        CloudIrRemoteRecord {
            remote_id: "rem_2",
            remote_name: "Living Room AC",
            category_id: 5,
            brand_id: 10,
            brand_name: "LG",
            remote_index: 2001,
            is_diy: false,
            remote_kind: "preset",
        },
        CloudIrRemoteRecord {
            remote_id: "rem_3",
            remote_name: "DIY Fan",
            category_id: 11,
            brand_id: 0,
            brand_name: "",
            remote_index: 0,
            is_diy: true,
            remote_kind: "diy",
        },
    ];
    registry::replace_cloud_ir_remotes(
        &mut db,
        "d_cloudhub0000000000000001",
        "cfg-1",
        &records,
        now,
    )
    .unwrap();

    let listed =
        registry::list_cloud_ir_remotes(&db, "d_cloudhub0000000000000001", "cfg-1").unwrap();
    assert_eq!(listed.len(), 3);
    assert_eq!(
        listed
            .iter()
            .filter(|r| r.remote_name == "Living Room AC")
            .count(),
        2
    );

    let keys = vec![CloudIrKeyRecord {
        key_id: "k1",
        vendor_key_id: None,
        key_code: "Power",
        key_name: "On/Off",
        standard_key: false,
        opaque_code: "SECRET_RAW_VENDOR_PAYLOAD",
        climate_state_json: None,
    }];
    registry::replace_cloud_ir_keys(
        &mut db,
        "d_cloudhub0000000000000001",
        "rem_3",
        None,
        None,
        &keys,
        now,
    )
    .unwrap();
    let key_views =
        registry::list_cloud_ir_keys(&db, "d_cloudhub0000000000000001", "rem_3").unwrap();
    let json_str = serde_json::to_string(&key_views).unwrap();
    assert!(!json_str.contains("SECRET_RAW_VENDOR_PAYLOAD"));

    registry::reserve_cloud_ir_operation(
        &mut db,
        "cirop_1",
        "d_cloudhub0000000000000001",
        "cfg-1",
        None,
        "DIY Fan",
        11,
        "Power",
        None,
        "req-1",
        now,
        "2027-01-02T06:01:00Z",
    )
    .unwrap();
    // CIR06: concurrent start while active must fail atomically
    let concurrent = registry::reserve_cloud_ir_operation(
        &mut db,
        "cirop_2",
        "d_cloudhub0000000000000001",
        "cfg-1",
        None,
        "DIY Fan",
        11,
        "Power",
        None,
        "req-2",
        now,
        "2027-01-02T06:01:00Z",
    );
    assert_eq!(concurrent.unwrap_err(), "TUYA_IR_SESSION_BUSY");
    registry::mark_cloud_ir_operation_armed(&db, "cirop_1", 1700000000000, now).unwrap();
    registry::update_cloud_ir_operation_state(
        &db,
        "cirop_1",
        "captured",
        Some("SECRET_CAPTURED_IR"),
        None,
        None,
        false,
        now,
    )
    .unwrap();
    // CIR13: atomic save transition allows only one caller
    assert!(registry::try_begin_cloud_ir_save(&db, "cirop_1", now).unwrap());
    assert!(!registry::try_begin_cloud_ir_save(&db, "cirop_1", now).unwrap());
    let ops =
        registry::list_cloud_ir_operations(&db, "d_cloudhub0000000000000001", "cfg-1").unwrap();
    assert_eq!(ops.len(), 1);
    assert!(ops[0].has_captured_signal);
    assert!(!serde_json::to_string(&ops)
        .unwrap()
        .contains("SECRET_CAPTURED_IR"));
}

#[test]
fn local_ir_copy_preserves_source_and_handles_conflicts() {
    let db = persistence::open(Path::new(":memory:")).expect("open memory db");
    let now = "2027-01-02T06:00:00Z";
    for id in ["d_local1000000000000000001", "d_local2000000000000000002"] {
        db.execute(
            "INSERT INTO devices(id,name,type,availability,revision,state_json,created_at,updated_at) VALUES(?1,'Local Blaster','ir','online',1,'{}',?2,?2)",
            [id, now],
        )
        .unwrap();
    }
    let src_rem =
        registry::create_ir_remote_with_type(&db, "d_local1000000000000000001", "Bedroom AC", "ac")
            .unwrap();
    let (climate, _, _) = registry::canonicalize_climate_state(&registry::ClimateIrState {
        power: "on".into(),
        mode: Some("cool".into()),
        temp_c: Some(24),
        fan: Some("auto".into()),
        swing: None,
    })
    .unwrap();
    registry::upsert_ir_code_with_climate(
        &db,
        &src_rem.id,
        "ac_cool_24c_auto",
        registry::IR_ENCODING_WIFI_SYSTEM_BASE64,
        "AAAAAQ==",
        None,
        registry::IR_PROFILE_WIFI_SYSTEM,
        true,
        Some(&climate),
    )
    .unwrap();

    let exported =
        registry::export_ir_library(&db, "d_local1000000000000000001", None, None).unwrap();
    let preview = registry::preview_ir_import(
        &db,
        "d_local2000000000000000002",
        &exported,
        IrImportMode::Reject,
    )
    .unwrap();
    assert_eq!(preview.created_remotes, 1);
    assert_eq!(preview.created_commands, 1);

    let summary = registry::import_ir_library(
        &db,
        "d_local2000000000000000002",
        &exported,
        IrImportMode::Reject,
    )
    .unwrap();
    assert_eq!(summary.created_remotes, 1);
    assert_eq!(summary.created_commands, 1);

    // Repeat copy with Reject must fail on conflict
    let dup = registry::import_ir_library(
        &db,
        "d_local2000000000000000002",
        &exported,
        IrImportMode::Reject,
    );
    assert!(dup.is_err());

    // Source remains unchanged
    let src_remotes = registry::list_ir_remotes(&db, "d_local1000000000000000001").unwrap();
    assert_eq!(src_remotes.len(), 1);
}

#[tokio::test]
async fn cloud_ir_client_rejects_oversized_inventory_and_missing_learning_time() {
    use secrecy::SecretString;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        for _ in 0..3 {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 2048];
            let n = sock.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]);
            let body = if req.contains("/v1.0/token") {
                r#"{"success":true,"result":{"access_token":"tok","expire_time":7200}}"#.to_owned()
            } else if req.contains("/remotes") {
                let items: Vec<String> = (0..501)
                    .map(|i| format!(r#"{{"remote_id":"r{i}","remote_name":"R{i}","category_id":2,"brand_id":1,"brand_name":"B","remote_index":1}}"#))
                    .collect();
                format!(r#"{{"success":true,"result":[{}]}}"#, items.join(","))
            } else {
                // Missing learning_time and envelope t
                r#"{"success":true,"result":{}}"#.to_owned()
            };
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                body
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
    });

    let client = crate::tuya_cloud::TuyaCloudClient::with_loopback_base_url(
        "cid".into(),
        SecretString::new("sec".into()),
        format!("http://{addr}"),
    )
    .unwrap();
    // CIR11: >500 remotes must error instead of truncating silently
    let inv = client.list_ir_remotes("hub1").await;
    assert!(matches!(
        inv,
        Err(crate::tuya_cloud::TuyaCloudError::Response)
    ));
    // CIR12: learning-state without timestamp must fail
    let arm = client.set_ir_learning_state("hub1", true).await;
    assert!(matches!(
        arm,
        Err(crate::tuya_cloud::TuyaCloudError::Response)
    ));
    server.abort();
}

#[tokio::test]
async fn cloud_ir_cir14_and_cir16_arm_cancel_restart_and_cleanup_recovery() {
    use secrecy::SecretString;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let mut db = persistence::open(Path::new(":memory:")).expect("open memory db");
    let now = "2027-01-02T06:45:00Z";
    db.execute(
        "INSERT INTO devices(id,name,type,availability,revision,state_json,created_at,updated_at) VALUES('d_cloudhub0000000000000002','Cloud Hub','ir','online',1,'{}',?1,?1)",
        [now],
    )
    .unwrap();
    registry::reserve_cloud_ir_operation(
        &mut db,
        "cirop_race",
        "d_cloudhub0000000000000002",
        "cfg-1",
        None,
        "Fan",
        8,
        "Power",
        None,
        "req-race",
        now,
        "2027-01-02T06:46:00Z",
    )
    .unwrap();
    registry::update_cloud_ir_operation_state(
        &db,
        "cirop_race",
        "cancelled",
        None,
        None,
        Some("TUYA_CLOUD_DISARM_FAILED"),
        true,
        now,
    )
    .unwrap();
    // CIR14: late arm cannot resurrect a cancelled operation
    assert!(
        !registry::mark_cloud_ir_operation_armed(&db, "cirop_race", 1700000000000, now).unwrap()
    );
    // CIR16: cleanup_required blocks new starts until remediated
    assert_eq!(
        registry::reserve_cloud_ir_operation(
            &mut db,
            "cirop_blocked",
            "d_cloudhub0000000000000002",
            "cfg-1",
            None,
            "Fan",
            8,
            "Power",
            None,
            "req-blocked",
            now,
            "2027-01-02T06:46:00Z",
        )
        .unwrap_err(),
        "TUYA_IR_SESSION_BUSY"
    );

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        for _ in 0..2 {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 2048];
            let n = sock.read(&mut buf).await.unwrap();
            let req = String::from_utf8_lossy(&buf[..n]);
            let body = if req.contains("/v1.0/token") {
                r#"{"success":true,"result":{"access_token":"tok","expire_time":7200}}"#.to_owned()
            } else {
                r#"{"success":true,"result":true}"#.to_owned()
            };
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                body.len(),
                body
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
    });
    let client = crate::tuya_cloud::TuyaCloudClient::with_loopback_base_url(
        "cid".into(),
        SecretString::new("sec".into()),
        format!("http://{addr}"),
    )
    .unwrap();
    assert!(client.set_ir_learning_state("hub1", false).await.is_ok());
    registry::update_cloud_ir_operation_state(
        &db,
        "cirop_race",
        "cancelled",
        None,
        None,
        None,
        false,
        now,
    )
    .unwrap();
    assert!(
        registry::list_cloud_ir_operations(&db, "d_cloudhub0000000000000002", "cfg-1")
            .unwrap()
            .iter()
            .all(|o| !o.cleanup_required)
    );
    server.abort();
}

#[test]
fn cloud_ir_cir17_to_cir25_preset_key_identity_migration_and_send() {
    use super::super::tuya_cloud_ir_keys::{normalize_preset_keys, select_preset_key_and_payload};
    use crate::tuya_cloud::TuyaCloudIrKey;
    use axum::http::StatusCode;

    // 1. Official category-5 AC fixture: 5 distinct commands sharing key_id=0, plus absent key_id.
    let ac_keys = vec![
        TuyaCloudIrKey {
            key: "F".into(),
            key_id: Some(0),
            key_name: "Fan".into(),
            standard_key: true,
        },
        TuyaCloudIrKey {
            key: "M".into(),
            key_id: Some(0),
            key_name: "Mode".into(),
            standard_key: true,
        },
        TuyaCloudIrKey {
            key: "PowerOff".into(),
            key_id: Some(0),
            key_name: "Power Off".into(),
            standard_key: true,
        },
        TuyaCloudIrKey {
            key: "PowerOn".into(),
            key_id: Some(0),
            key_name: "Power On".into(),
            standard_key: true,
        },
        TuyaCloudIrKey {
            key: "T".into(),
            key_id: Some(0),
            key_name: "Temp".into(),
            standard_key: true,
        },
        TuyaCloudIrKey {
            key: "Swing".into(),
            key_id: None,
            key_name: "Swing".into(),
            standard_key: false,
        },
    ];
    let norm1 = normalize_preset_keys(&ac_keys).unwrap();
    assert_eq!(norm1.len(), 6);
    let ids1: std::collections::HashSet<&str> =
        norm1.iter().map(|k| k.internal_id.as_str()).collect();
    assert_eq!(ids1.len(), 6, "all 6 keys must have distinct internal IDs");

    // Reordered + renamed display labels must yield identical internal IDs (CIR-18).
    let reordered = vec![
        TuyaCloudIrKey {
            key: "PowerOff".into(),
            key_id: Some(0),
            key_name: "Turn Off".into(),
            standard_key: true,
        },
        TuyaCloudIrKey {
            key: "F".into(),
            key_id: Some(0),
            key_name: "Fan Speed".into(),
            standard_key: true,
        },
        TuyaCloudIrKey {
            key: "F".into(),
            key_id: Some(0),
            key_name: "Fan Speed".into(),
            standard_key: true,
        }, // exact duplicate coalesced
    ];
    let norm2 = normalize_preset_keys(&reordered).unwrap();
    assert_eq!(norm2.len(), 2);
    assert_eq!(norm2[0].internal_id, norm1[2].internal_id);
    assert_eq!(norm2[1].internal_id, norm1[0].internal_id);

    // Conflicting duplicate (same code+id, different key_name) fails before DB write (CIR-23).
    let conflicting = vec![
        TuyaCloudIrKey {
            key: "F".into(),
            key_id: Some(0),
            key_name: "Fan A".into(),
            standard_key: true,
        },
        TuyaCloudIrKey {
            key: "F".into(),
            key_id: Some(0),
            key_name: "Fan B".into(),
            standard_key: true,
        },
    ];
    assert!(normalize_preset_keys(&conflicting).is_err());

    // 2. SQLite persistence & RC4 migration integrity (CIR-19).
    let dir = std::env::temp_dir().join(format!("rk_cir19_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db_path = dir.join("core.db");
    let secrets = crate::secret_store::SecretStore::from_environment(true).unwrap();
    let mut db = crate::persistence::open_with_secrets(&db_path, &secrets).unwrap();
    db.execute(
        "INSERT INTO devices(id,name,type,availability,revision,state_json,created_at,updated_at) VALUES('d_cloudhub_cir17','Cloud Blaster','ir','online',1,'{}','2027-01-02T00:00:00Z','2027-01-02T00:00:00Z')",
        [],
    )
    .unwrap();
    registry::replace_cloud_ir_remotes(
        &mut db,
        "d_cloudhub_cir17",
        "cfg-1",
        &[CloudIrRemoteRecord {
            remote_id: "rem_ac5",
            remote_name: "AC 5",
            category_id: 5,
            brand_id: 10,
            brand_name: "Daikin",
            remote_index: 100,
            is_diy: false,
            remote_kind: "preset",
        }],
        "2027-01-02T00:00:00Z",
    )
    .unwrap();
    // Seed a legacy RC4 row (numeric key_id, vendor_key_id=None) first to verify safe replacement & preservation across unrelated remotes.
    let legacy_records: Vec<CloudIrKeyRecord<'_>> = norm1
        .iter()
        .map(|k| CloudIrKeyRecord {
            key_id: &k.internal_id,
            vendor_key_id: k.vendor_key_id,
            key_code: &k.key_code,
            key_name: &k.key_name,
            standard_key: k.standard_key,
            opaque_code: "",
            climate_state_json: None,
        })
        .collect();
    registry::replace_cloud_ir_keys(
        &mut db,
        "d_cloudhub_cir17",
        "rem_ac5",
        Some(false),
        Some(false),
        &legacy_records,
        "2027-01-02T00:00:00Z",
    )
    .unwrap();
    drop(db);

    // Reopen DB & verify integrity + foreign_key_check + persisted rows.
    let db = crate::persistence::open_with_secrets(&db_path, &secrets).unwrap();
    let integrity: String = db
        .query_row("PRAGMA integrity_check;", [], |r| r.get(0))
        .unwrap();
    assert_eq!(integrity, "ok");
    let fk_count: i64 = db
        .prepare("PRAGMA foreign_key_check;")
        .unwrap()
        .query_map([], |_| Ok(1))
        .unwrap()
        .count() as i64;
    assert_eq!(fk_count, 0);

    let cached = registry::list_cloud_ir_keys(&db, "d_cloudhub_cir17", "rem_ac5").unwrap();
    assert_eq!(cached.len(), 6);
    let power_off = cached.iter().find(|k| k.key == "PowerOff").unwrap();
    assert_eq!(power_off.vendor_key_id, Some(0));
    let swing = cached.iter().find(|k| k.key == "Swing").unwrap();
    assert_eq!(swing.vendor_key_id, None);

    // 3. Deterministic command selection & payload assertions (CIR-20, CIR-22).
    let (is_raw, payload) = select_preset_key_and_payload(
        &serde_json::json!({ "selectedKeyId": power_off.key_id, "key": "PowerOff", "keyId": 0, "standardKey": true }),
        &cached,
        5,
        "00-trace-1",
    ).unwrap();
    assert!(!is_raw);
    assert_eq!(
        payload,
        serde_json::json!({ "category_id": 5, "key": "PowerOff", "key_id": 0 })
    );

    // Absent vendor key_id omits key_id from payload (never invents 0).
    let (is_raw_swing, swing_payload) = select_preset_key_and_payload(
        &serde_json::json!({ "selectedKeyId": swing.key_id }),
        &cached,
        5,
        "00-trace-2",
    )
    .unwrap();
    assert!(is_raw_swing);
    assert_eq!(swing_payload, serde_json::json!({ "raw_key": "Swing" }));

    // Ambiguous legacy selector { keyId: 0 } fails closed with 409 Conflict.
    let err_ambig =
        select_preset_key_and_payload(&serde_json::json!({ "keyId": 0 }), &cached, 5, "00-trace-3")
            .unwrap_err();
    assert_eq!(err_ambig.status(), StatusCode::CONFLICT);

    // Contradictory selectors fail closed with 409 Conflict.
    let err_conflict = select_preset_key_and_payload(
        &serde_json::json!({ "selectedKeyId": power_off.key_id, "key": "PowerOn" }),
        &cached,
        5,
        "00-trace-4",
    )
    .unwrap_err();
    assert_eq!(err_conflict.status(), StatusCode::CONFLICT);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn cloud_ir_rc4_migration_and_mixed_version_compat() {
    use super::super::tuya_cloud_ir_keys::select_preset_key_and_payload;
    use rusqlite::Connection;

    let dir = std::env::temp_dir().join(format!("rk_rc4_mig_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db_path = dir.join("core.db");

    // Seed an RC4-era tuya_cloud_ir_keys table WITHOUT vendor_key_id column.
    let raw = Connection::open(&db_path).unwrap();
    raw.execute_batch(
        "CREATE TABLE devices(id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, availability TEXT NOT NULL, revision INTEGER NOT NULL, state_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
         CREATE TABLE tuya_cloud_ir_remotes(device_id TEXT NOT NULL, remote_id TEXT NOT NULL, config_identity TEXT NOT NULL, remote_name TEXT NOT NULL, category_id INTEGER NOT NULL DEFAULT 0, brand_id INTEGER NOT NULL DEFAULT 0, brand_name TEXT NOT NULL DEFAULT '', remote_index INTEGER NOT NULL DEFAULT 0, is_diy INTEGER NOT NULL DEFAULT 0, remote_kind TEXT NOT NULL DEFAULT 'unknown', single_air INTEGER, duplicate_power INTEGER, keys_fetched_at TEXT, stale INTEGER NOT NULL DEFAULT 0, fetched_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(device_id, remote_id));
         CREATE TABLE tuya_cloud_ir_keys(device_id TEXT NOT NULL, remote_id TEXT NOT NULL, key_id TEXT NOT NULL, key_code TEXT NOT NULL, key_name TEXT NOT NULL, standard_key INTEGER NOT NULL DEFAULT 1, opaque_code TEXT NOT NULL DEFAULT '', climate_state_json TEXT, updated_at TEXT NOT NULL, PRIMARY KEY(device_id, remote_id, key_id));
         INSERT INTO devices VALUES('d_rc4','Hub','ir','online',1,'{}','2027-01-01T00:00:00Z','2027-01-01T00:00:00Z');
         INSERT INTO tuya_cloud_ir_remotes VALUES('d_rc4','rem_tv','cfg-1','TV',2,1,'Sony',10,0,'preset',0,0,'2027-01-01T00:00:00Z',0,'2027-01-01T00:00:00Z','2027-01-01T00:00:00Z');
         INSERT INTO tuya_cloud_ir_remotes VALUES('d_rc4','rem_diy','cfg-1','DIY Fan',11,0,'',0,1,'diy',NULL,NULL,'2027-01-01T00:00:00Z',0,'2027-01-01T00:00:00Z','2027-01-01T00:00:00Z');
         INSERT INTO tuya_cloud_ir_keys VALUES('d_rc4','rem_tv','101','CH+','Channel Up',1,'',NULL,'2027-01-01T00:00:00Z');
         INSERT INTO tuya_cloud_ir_keys VALUES('d_rc4','rem_diy','diy_learn_1','Power','Power',0,'OPAQUE_DIY_BASE64',NULL,'2027-01-01T00:00:00Z');",
    ).unwrap();
    drop(raw);

    // Reopen twice via persistence::open_with_secrets -> non-destructive migration adds vendor_key_id,
    // preserves both preset and DIY records, and keeps integrity + foreign-key checks clean.
    let secrets = crate::secret_store::SecretStore::from_environment(true).unwrap();
    {
        let db1 = crate::persistence::open_with_secrets(&db_path, &secrets).unwrap();
        let integrity: String = db1
            .query_row("PRAGMA integrity_check;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(integrity, "ok");
        let fk_count: usize = db1
            .prepare("PRAGMA foreign_key_check;")
            .unwrap()
            .query_map([], |_| Ok(()))
            .unwrap()
            .count();
        assert_eq!(fk_count, 0);
    }

    let db = crate::persistence::open_with_secrets(&db_path, &secrets).unwrap();
    let integrity: String = db
        .query_row("PRAGMA integrity_check;", [], |r| r.get(0))
        .unwrap();
    assert_eq!(integrity, "ok");
    let fk_count: usize = db
        .prepare("PRAGMA foreign_key_check;")
        .unwrap()
        .query_map([], |_| Ok(()))
        .unwrap()
        .count();
    assert_eq!(fk_count, 0);

    let keys = registry::list_cloud_ir_keys(&db, "d_rc4", "rem_tv").unwrap();
    assert_eq!(keys.len(), 1);
    assert_eq!(keys[0].key_id, "101");
    assert_eq!(keys[0].vendor_key_id, None);

    let diy_keys = registry::list_cloud_ir_keys(&db, "d_rc4", "rem_diy").unwrap();
    assert_eq!(diy_keys.len(), 1);
    assert_eq!(diy_keys[0].key_id, "diy_learn_1");
    assert_eq!(diy_keys[0].vendor_key_id, None);
    assert!(!serde_json::to_string(&diy_keys)
        .unwrap()
        .contains("OPAQUE_DIY_BASE64"));
    assert_eq!(
        registry::lookup_cloud_ir_diy_code(&db, "d_rc4", "rem_diy", "diy_learn_1").unwrap(),
        Some(("Power".to_owned(), "OPAQUE_DIY_BASE64".to_owned()))
    );

    // Both legacy App ({ key, keyId }) and new App ({ selectedKeyId, key, keyId }) work against RC4 rows.
    let (_, p1) = select_preset_key_and_payload(
        &serde_json::json!({ "key": "CH+", "keyId": 101 }),
        &keys,
        2,
        "00-t1",
    )
    .unwrap();
    assert_eq!(
        p1,
        serde_json::json!({ "category_id": 2, "key": "CH+", "key_id": 101 })
    );
    let (_, p2) = select_preset_key_and_payload(
        &serde_json::json!({ "selectedKeyId": "101", "key": "CH+" }),
        &keys,
        2,
        "00-t2",
    )
    .unwrap();
    assert_eq!(
        p2,
        serde_json::json!({ "category_id": 2, "key": "CH+", "key_id": 101 })
    );

    let _ = std::fs::remove_dir_all(&dir);
}
