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
