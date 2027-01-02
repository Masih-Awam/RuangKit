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
    assert!(!preset.resolved_is_diy());

    let diy = TuyaCloudIrRemote {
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
    assert!(diy.resolved_is_diy());

    let explicit_override = TuyaCloudIrRemote {
        is_diy: Some(true),
        ..preset
    };
    assert!(explicit_override.resolved_is_diy());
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
        },
        CloudIrRemoteRecord {
            remote_id: "rem_2",
            remote_name: "Living Room AC",
            category_id: 5,
            brand_id: 10,
            brand_name: "LG",
            remote_index: 2001,
            is_diy: false,
        },
        CloudIrRemoteRecord {
            remote_id: "rem_3",
            remote_name: "DIY Fan",
            category_id: 11,
            brand_id: 0,
            brand_name: "",
            remote_index: 0,
            is_diy: true,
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

    registry::insert_cloud_ir_operation(
        &db,
        "cirop_1",
        "d_cloudhub0000000000000001",
        "cfg-1",
        None,
        "DIY Fan",
        11,
        "Power",
        None,
        Some(1700000000000),
        "req-1",
        now,
        "2027-01-02T06:01:00Z",
    )
    .unwrap();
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
