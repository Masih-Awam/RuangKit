use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};

async fn seed_ir_device(state: &AppState, native: &str, profile: &str) -> String {
    let db = state.db.lock().await;
    db.execute(
        "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,dp_index,dp_code,dps_json,online,enabled,connection_state,updated_at,ir_profile) VALUES(?1,'enc','192.168.10.50','3.3',?1,0,'','{}',1,1,'ready','2026-01-01T00:00:00Z',?2)",
        rusqlite::params![native, profile],
    )
    .unwrap();
    let (canonical, _) = crate::registry::ensure_binding(
        &db,
        crate::registry::ADAPTER_TUYA_LOCAL,
        native,
        "",
        10,
        native,
        "",
        "",
        "",
    )
    .unwrap();
    canonical
}

async fn seed_code(
    state: &AppState,
    canonical: &str,
    remote_name: &str,
    command_name: &str,
    raw_code: &str,
    head: Option<&str>,
) -> (String, String) {
    let db = state.db.lock().await;
    let remote = crate::registry::list_ir_remotes(&db, canonical)
        .unwrap()
        .into_iter()
        .find(|remote| remote.name == remote_name)
        .unwrap_or_else(|| crate::registry::create_ir_remote(&db, canonical, remote_name).unwrap());
    let code = crate::registry::upsert_ir_code(
        &db,
        &remote.id,
        command_name,
        crate::tuya_ir::IR_ENCODING_WIFI_SYSTEM_BASE64,
        raw_code,
        head,
        crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM,
        true,
    )
    .unwrap();
    (remote.id, code.id)
}

fn document(remotes: Value) -> Value {
    json!({
        "format": "ruangkit-ir-library",
        "schemaVersion": 1,
        "exportedAt": "2026-12-31T00:00:00.000Z",
        "remotes": remotes,
    })
}

fn command(name: &str, raw: &str, head: Option<&str>) -> Value {
    let mut object = json!({
        "commandName": name,
        "profile": crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM,
        "encodingFormat": crate::tuya_ir::IR_ENCODING_WIFI_SYSTEM_BASE64,
        "rawCode": raw,
    });
    if let Some(head) = head {
        object["head"] = json!(head);
    }
    object
}

async fn post_import_bytes(
    state: &AppState,
    device_id: &str,
    bytes: &[u8],
    mode: &str,
    dry_run: bool,
    token: &str,
) -> (StatusCode, Value, axum::http::HeaderMap) {
    let encoded = STANDARD.encode(bytes);
    call(
        state,
        Method::POST,
        "/api/v1/tuya/local/ir/import",
        Some(token),
        Some(json!({
            "deviceId": device_id,
            "libraryBase64": encoded,
            "dryRun": dry_run,
            "onConflict": mode,
        })),
    )
    .await
}

async fn post_import(
    state: &AppState,
    device_id: &str,
    doc: &Value,
    mode: &str,
    dry_run: bool,
    token: &str,
) -> (StatusCode, Value, axum::http::HeaderMap) {
    post_import_bytes(
        state,
        device_id,
        doc.to_string().as_bytes(),
        mode,
        dry_run,
        token,
    )
    .await
}

#[tokio::test]
async fn ir_library_export_import_roundtrip_unicode_selective_empty_and_codec() {
    let state = test_state();
    let source_native = "source-ir-native";
    let source_canonical = seed_ir_device(
        &state,
        source_native,
        crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM,
    )
    .await;
    seed_code(
        &state,
        &source_canonical,
        "AC Rumah 🏠",
        "Power",
        "AQIDBA==",
        Some("head-one"),
    )
    .await;
    seed_code(
        &state,
        &source_canonical,
        "AC Rumah 🏠",
        "Dingin",
        "BQYHCA==",
        None,
    )
    .await;
    seed_code(&state, &source_canonical, "TV", "Bisu", "CQoLDA==", None).await;
    {
        let db = state.db.lock().await;
        db.execute(
            "INSERT INTO tuya_cloud_config(id,region,client_id,client_secret,uid,enabled,last_sync_status,config_revision,updated_at) VALUES('default','sg','client-sentinel','cloud-secret-sentinel','u',1,'configured',1,'2026-01-01T00:00:00Z')",
            [],
        )
        .unwrap();
    }
    let (status, exported, headers) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/export",
        Some(ADMIN),
        Some(json!({"deviceId": source_canonical})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{exported}");
    assert!(headers
        .get("content-type")
        .unwrap()
        .to_str()
        .unwrap()
        .contains("application/json"));
    assert!(headers
        .get("content-disposition")
        .unwrap()
        .to_str()
        .unwrap()
        .contains("attachment"));
    assert!(headers
        .get("content-disposition")
        .unwrap()
        .to_str()
        .unwrap()
        .contains("ruangkit-ir-library.ruangkit-ir.json"));
    assert_eq!(headers.get("cache-control").unwrap(), "no-store");
    assert_eq!(exported["format"], "ruangkit-ir-library");
    assert_eq!(exported["schemaVersion"], 1);
    assert_eq!(exported["remotes"].as_array().unwrap().len(), 2);
    let text = exported.to_string();
    for sentinel in [
        source_native,
        source_canonical.as_str(),
        "cloud-secret-sentinel",
    ] {
        assert!(
            !text.contains(sentinel),
            "export leaked source identity: {sentinel}"
        );
    }
    assert!(text.contains("AQIDBA=="));

    // Selective export and empty library.
    let (status, selected, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/export",
        Some(ADMIN),
        Some(json!({"deviceId": source_canonical, "remotes": ["TV"]})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{selected}");
    assert_eq!(selected["remotes"].as_array().unwrap().len(), 1);
    assert_eq!(selected["remotes"][0]["name"], "TV");
    let (status, command_selected, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/export",
        Some(ADMIN),
        Some(json!({"deviceId": source_canonical, "commands": ["Power"]})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{command_selected}");
    assert_eq!(command_selected["remotes"].as_array().unwrap().len(), 1);
    assert_eq!(
        command_selected["remotes"][0]["commands"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let (status, missing, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/export",
        Some(ADMIN),
        Some(json!({"deviceId": source_canonical, "remotes": ["Missing"]})),
    )
    .await;
    assert!(!status.is_success(), "{missing}");
    assert_eq!(missing["errorCode"], "TUYA_IR_SELECTION_NOT_FOUND");

    // Fresh target Core with a different canonical native device.
    let target = test_state();
    let target_canonical = seed_ir_device(
        &target,
        "target-ir-native",
        crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM,
    )
    .await;
    assert_ne!(source_canonical, target_canonical);
    let mut events = target.events.subscribe();
    let (status, imported, _) = post_import(
        &target,
        &target_canonical,
        &exported,
        "reject",
        false,
        ADMIN,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{imported}");
    assert_eq!(imported["createdRemotes"], 2);
    assert_eq!(imported["createdCommands"], 3);
    assert_eq!(imported["rawIncluded"], false);
    assert_eq!(imported["transmitted"], false);
    let import_text = imported.to_string();
    for raw in ["AQIDBA==", "BQYHCA==", "CQoLDA==", "head-one"] {
        assert!(
            !import_text.contains(raw),
            "import summary leaked raw payload"
        );
    }
    let event = events.try_recv().expect("library event after commit");
    assert_eq!(event.event_type, "device_updated");
    let (status, re_exported, _) = call(
        &target,
        Method::POST,
        "/api/v1/tuya/local/ir/export",
        Some(ADMIN),
        Some(json!({"deviceId": target_canonical})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{re_exported}");
    assert_eq!(re_exported["remotes"], exported["remotes"]);
    // Same codec yields identical playback payloads.
    let source_payload = crate::tuya_ir::playback_payload("AQIDBA==", Some("head-one"), 1).unwrap();
    let target_compat = crate::tuya_ir::playback_payload("AQIDBA==", Some("head-one"), 1).unwrap();
    assert_eq!(source_payload, target_compat);

    // Ordinary metadata responses never include raw payloads.
    let (status, remotes, _) = call(
        &target,
        Method::GET,
        &format!("/api/v1/tuya/local/ir/remotes?deviceId={target_canonical}"),
        Some(READ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{remotes}");
    let remote_id = remotes["remotes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == "AC Rumah 🏠")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let (status, codes, _) = call(
        &target,
        Method::GET,
        &format!("/api/v1/tuya/local/ir/remotes/{remote_id}/codes"),
        Some(READ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{codes}");
    for surface in [remotes.to_string(), codes.to_string()] {
        for raw in ["AQIDBA==", "BQYHCA==", "CQoLDA=="] {
            assert!(!surface.contains(raw));
        }
    }
    // Empty library roundtrip.
    let empty_target = test_state();
    let empty_canonical = seed_ir_device(
        &empty_target,
        "empty-ir",
        crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM,
    )
    .await;
    let (status, empty_doc, _) = call(
        &empty_target,
        Method::POST,
        "/api/v1/tuya/local/ir/export",
        Some(ADMIN),
        Some(json!({"deviceId": empty_canonical})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{empty_doc}");
    assert_eq!(empty_doc["remotes"].as_array().unwrap().len(), 0);
    let (status, empty_import, _) = post_import(
        &target,
        &target_canonical,
        &empty_doc,
        "reject",
        false,
        ADMIN,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{empty_import}");
    assert_eq!(empty_import["createdCommands"], 0);
}

#[tokio::test]
async fn ir_library_preview_conflicts_modes_stable_ids_and_atomic_rollback() {
    let state = test_state();
    let canonical = seed_ir_device(
        &state,
        "conflict-ir",
        crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM,
    )
    .await;
    let (_, existing_code_id) =
        seed_code(&state, &canonical, "AC", "Power", "AQIDBA==", None).await;
    let existing_cap = crate::registry::ir_capability_id(&existing_code_id);
    let doc = document(json!([
        {"name":"AC","commands":[
            command("Power","BQYHCA==",Some("new-head")),
            command("Baru","CQoLDA==",None)
        ]},
        {"name":"TV","commands":[command("Mute","BwgJCg==",None)]}
    ]));
    let mut events = state.events.subscribe();
    let (status, preview, _) = post_import(&state, &canonical, &doc, "reject", true, ADMIN).await;
    assert_eq!(status, StatusCode::OK, "{preview}");
    assert_eq!(preview["dryRun"], true);
    assert_eq!(preview["conflictCount"], 2);
    assert!(events.try_recv().is_err(), "dry run must not emit events");
    let (count_remotes, count_codes): (i64, i64) = {
        let db = state.db.lock().await;
        (
            db.query_row("SELECT COUNT(*) FROM tuya_ir_remotes", [], |r| r.get(0))
                .unwrap(),
            db.query_row("SELECT COUNT(*) FROM tuya_ir_codes", [], |r| r.get(0))
                .unwrap(),
        )
    };
    assert_eq!((count_remotes, count_codes), (1, 1));
    let (status, rejected, _) = post_import(&state, &canonical, &doc, "reject", false, ADMIN).await;
    assert_eq!(status, StatusCode::CONFLICT, "{rejected}");
    assert_eq!(rejected["errorCode"], "TUYA_IR_IMPORT_CONFLICT");
    assert!(events.try_recv().is_err());
    let (status, skipped, _) = post_import(&state, &canonical, &doc, "skip", false, ADMIN).await;
    assert_eq!(status, StatusCode::OK, "{skipped}");
    assert_eq!(skipped["reusedRemotes"], 1);
    assert_eq!(skipped["createdRemotes"], 1);
    assert_eq!(skipped["createdCommands"], 2);
    assert_eq!(skipped["skippedCommands"], 1);
    let (status, skipped_again, _) =
        post_import(&state, &canonical, &doc, "skip", false, ADMIN).await;
    assert_eq!(status, StatusCode::OK, "{skipped_again}");
    assert_eq!(skipped_again["createdRemotes"], 0);
    assert_eq!(skipped_again["createdCommands"], 0);
    let old_after_skip = {
        let db = state.db.lock().await;
        crate::registry::get_ir_code(&db, &existing_code_id)
            .unwrap()
            .unwrap()
    };
    assert_eq!(old_after_skip.raw_code, "AQIDBA==");
    let (status, overwritten, _) =
        post_import(&state, &canonical, &doc, "overwrite", false, ADMIN).await;
    assert_eq!(status, StatusCode::OK, "{overwritten}");
    assert_eq!(overwritten["updatedCommands"], 3);
    assert_eq!(overwritten["createdCommands"], 0);
    let (updated_code_id, updated_action_id): (String, String) = {
        let db = state.db.lock().await;
        let remote = crate::registry::list_ir_remotes(&db, &canonical)
            .unwrap()
            .into_iter()
            .find(|remote| remote.name == "AC")
            .unwrap();
        let codes = crate::registry::list_ir_codes(&db, &remote.id).unwrap();
        let power = codes
            .into_iter()
            .find(|code| code.command_name == "Power")
            .unwrap();
        let action = crate::registry::load_capabilities(&db, &canonical)
            .unwrap()
            .into_iter()
            .find(|(_, cap)| cap.id == existing_cap)
            .map(|(_, cap)| cap.id)
            .unwrap();
        (power.id, action)
    };
    assert_eq!(updated_code_id, existing_code_id);
    assert_eq!(updated_action_id, existing_cap);
    let overwritten_record = {
        let db = state.db.lock().await;
        crate::registry::get_ir_code(&db, &existing_code_id)
            .unwrap()
            .unwrap()
    };
    assert_eq!(overwritten_record.raw_code, "BQYHCA==");
    assert_eq!(overwritten_record.view.head.as_deref(), Some("new-head"));
    let (status, overwrite_again, _) =
        post_import(&state, &canonical, &doc, "overwrite", false, ADMIN).await;
    assert_eq!(status, StatusCode::OK, "{overwrite_again}");
    assert_eq!(overwrite_again["createdRemotes"], 0);
    assert_eq!(overwrite_again["createdCommands"], 0);
    let final_counts: (i64, i64) = {
        let db = state.db.lock().await;
        (
            db.query_row("SELECT COUNT(*) FROM tuya_ir_remotes", [], |r| r.get(0))
                .unwrap(),
            db.query_row("SELECT COUNT(*) FROM tuya_ir_codes", [], |r| r.get(0))
                .unwrap(),
        )
    };
    assert_eq!(final_counts, (2, 3));

    // Induced midway failure rolls back all library/action changes and emits no event.
    while events.try_recv().is_ok() {}
    {
        let db = state.db.lock().await;
        db.execute_batch(
            "CREATE TRIGGER fail_ir_import BEFORE INSERT ON tuya_ir_codes WHEN NEW.command_name='FailMe' BEGIN SELECT RAISE(ABORT, 'induced import failure'); END;",
        )
        .unwrap();
    }
    let bad = document(json!([
        {"name":"New Remote One","commands":[command("OkCode","CgsMDQ==",None)]},
        {"name":"New Remote Two","commands":[command("FailMe","DhAQ==",None)]}
    ]));
    let (status, failed, _) =
        post_import(&state, &canonical, &bad, "overwrite", false, ADMIN).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{failed}");
    assert!(
        events.try_recv().is_err(),
        "failed transaction must not emit event"
    );
    let rollback_counts: (i64, i64, i64) = {
        let db = state.db.lock().await;
        (
            db.query_row("SELECT COUNT(*) FROM tuya_ir_remotes", [], |r| r.get(0))
                .unwrap(),
            db.query_row("SELECT COUNT(*) FROM tuya_ir_codes", [], |r| r.get(0))
                .unwrap(),
            db.query_row(
                "SELECT COUNT(*) FROM capability_mappings WHERE capability_id LIKE 'ir_%'",
                [],
                |r| r.get(0),
            )
            .unwrap(),
        )
    };
    assert_eq!(rollback_counts, (2, 3, 3));
    {
        let db = state.db.lock().await;
        db.execute_batch("DROP TRIGGER fail_ir_import").unwrap();
    }
}

#[tokio::test]
async fn ir_library_validation_scope_arbiter_and_sentinel_checks() {
    let state = test_state();
    let canonical = seed_ir_device(
        &state,
        "validation-ir",
        crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM,
    )
    .await;
    let doc = document(json!([{"name":"AC","commands":[command("Power","AQIDBA==",None)]}]));
    let mut events = state.events.subscribe();
    let mut invalid_docs: Vec<String> = vec![
        "{\"format\":\"ruangkit-ir-library\",\"schemaVersion\":1,\"exportedAt\":\"2026-12-31T00:00:00Z\",\"remotes\":[],\"format\":\"ruangkit-ir-library\"}".into(),
        document(json!([{"name":"AC","commands":[]}])).to_string().replace("schemaVersion\":1", "schemaVersion\":2"),
        document(json!([{"name":"AC","commands":[{"commandName":"Power","profile":"other","encodingFormat":"wifi_system_dp_base64_v1","rawCode":"AQIDBA=="}]}])).to_string(),
        document(json!([{"name":"AC","commands":[{"commandName":"Power","profile":crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM,"encodingFormat":"other","rawCode":"AQIDBA=="}]}])).to_string(),
        document(json!([{"name":"AC","commands":[{"commandName":"Power","profile":crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM,"encodingFormat":crate::tuya_ir::IR_ENCODING_WIFI_SYSTEM_BASE64,"rawCode":"not-base64!"}]}])).to_string(),
        document(json!([{"name":"AC","commands":[command("Power","AQIDBA==",None)]},{"name":"AC","commands":[]}])).to_string(),
        document(json!([{"name":"AC","commands":[command("Power","AQIDBA==",None),command("Power","BQYHCA==",None)]}])).to_string(),
        document(json!([{"name":"AC","commands":[command("Power","AQIDBA==",Some("bad\nhead"))]}])).to_string(),
        document(json!([{"name":"Bad\u{0001}","commands":[]}])).to_string(),
        "{\"format\":\"ruangkit-ir-library\",\"schemaVersion\":1,\"exportedAt\":\"2026-12-31T00:00:00Z\",\"remotes\":[],\"extra\":true}".into(),
        "{\"format\":\"ruangkit-ir-library\",\"schemaVersion\":1,\"remotes\":[]}".into(),
    ];
    let too_many_remotes = document(Value::Array(
        (0..65)
            .map(|index| json!({"name":format!("R{index}"),"commands":[]}))
            .collect(),
    ));
    let too_many_commands = document(
        json!([{"name":"AC","commands":Value::Array((0..257).map(|index| command(&format!("C{index}"),"AQIDBA==",None)).collect())}]),
    );
    let oversized = format!("{} ", " ".repeat(300 * 1024));
    invalid_docs.push(too_many_remotes.to_string());
    invalid_docs.push(too_many_commands.to_string());
    invalid_docs.push(oversized);
    for raw in &invalid_docs {
        let (status, body, _) =
            post_import_bytes(&state, &canonical, raw.as_bytes(), "reject", false, ADMIN).await;
        assert!(
            !status.is_success(),
            "expected rejection: {raw:.120} => {status} {body}"
        );
        assert!(
            status == StatusCode::BAD_REQUEST
                || status == StatusCode::UNPROCESSABLE_ENTITY
                || status == StatusCode::PAYLOAD_TOO_LARGE,
            "unexpected status {status}: {body}"
        );
    }
    assert!(events.try_recv().is_err());
    let counts: (i64, i64) = {
        let db = state.db.lock().await;
        (
            db.query_row("SELECT COUNT(*) FROM tuya_ir_remotes", [], |r| r.get(0))
                .unwrap(),
            db.query_row("SELECT COUNT(*) FROM tuya_ir_codes", [], |r| r.get(0))
                .unwrap(),
        )
    };
    assert_eq!(counts, (0, 0));

    // Scope: admin required for raw export/import; metadata reads still work with read scope.
    for (method, path, body, token, expected) in [
        (
            Method::POST,
            "/api/v1/tuya/local/ir/export",
            Some(json!({"deviceId": canonical})),
            None,
            StatusCode::UNAUTHORIZED,
        ),
        (
            Method::POST,
            "/api/v1/tuya/local/ir/export",
            Some(json!({"deviceId": canonical})),
            Some(READ),
            StatusCode::FORBIDDEN,
        ),
        (
            Method::POST,
            "/api/v1/tuya/local/ir/export",
            Some(json!({"deviceId": canonical})),
            Some(CONTROL),
            StatusCode::FORBIDDEN,
        ),
        (
            Method::POST,
            "/api/v1/tuya/local/ir/import",
            Some(doc.clone()),
            Some(READ),
            StatusCode::FORBIDDEN,
        ),
    ] {
        let (status, _, _) = call(&state, method, path, token, body).await;
        assert_eq!(status, expected, "{path}");
    }
    let (status, remotes, _) = call(
        &state,
        Method::GET,
        &format!("/api/v1/tuya/local/ir/remotes?deviceId={canonical}"),
        Some(READ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{remotes}");

    // Unsupported target profile and removed/ambiguous devices fail closed.
    let other_profile = seed_ir_device(&state, "other-profile", "legacy_ir").await;
    let (status, _, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/export",
        Some(ADMIN),
        Some(json!({"deviceId": other_profile})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _, _) = post_import(&state, &other_profile, &doc, "reject", false, ADMIN).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let cloud_canonical = {
        let db = state.db.lock().await;
        crate::registry::ensure_binding(
            &db,
            crate::registry::ADAPTER_TUYA_CLOUD,
            "cloud-only-ir",
            "",
            90,
            "Cloud Only",
            "",
            "",
            "",
        )
        .unwrap()
        .0
    };
    let (status, _, _) = post_import(&state, &cloud_canonical, &doc, "reject", false, ADMIN).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // Arbiter conflicts reject lifecycle/learning/import without writes.
    let lease = state
        .device_arbiter
        .try_acquire(
            &canonical,
            crate::runtime::operations::OperationKind::IrLearn,
            None,
        )
        .unwrap();
    let (status, busy, _) = post_import(&state, &canonical, &doc, "reject", false, ADMIN).await;
    assert_eq!(status, StatusCode::CONFLICT, "{busy}");
    assert_eq!(busy["errorCode"], "TUYA_IR_SESSION_BUSY");
    drop(lease);
    let lease = state
        .device_arbiter
        .try_acquire(
            &canonical,
            crate::runtime::operations::OperationKind::Lifecycle,
            None,
        )
        .unwrap();
    let (status, busy, _) = post_import(&state, &canonical, &doc, "reject", false, ADMIN).await;
    assert_eq!(status, StatusCode::CONFLICT, "{busy}");
    assert_eq!(busy["errorCode"], "TUYA_DEVICE_BUSY");
    drop(lease);
    let lease = state
        .device_arbiter
        .try_acquire(
            &canonical,
            crate::runtime::operations::OperationKind::RawWrite,
            None,
        )
        .unwrap();
    let (status, busy, _) = post_import(&state, &canonical, &doc, "reject", false, ADMIN).await;
    assert_eq!(status, StatusCode::CONFLICT, "{busy}");
    assert_eq!(busy["errorCode"], "TUYA_DEVICE_BUSY");
    drop(lease);
    assert!(events.try_recv().is_err());

    // Sentinel raw payload appears only in explicit export and not in other surfaces/errors.
    let raw_sentinel = "U0VOVElORUxSQ09ERTEyMzQ1Njc4OTA=";
    let sentinel_doc = document(
        json!([{"name":"Sentinel","commands":[command("Raw",raw_sentinel,Some("sentinel-head"))]}]),
    );
    let (status, imported, _) =
        post_import(&state, &canonical, &sentinel_doc, "reject", false, ADMIN).await;
    assert_eq!(status, StatusCode::OK, "{imported}");
    let exported = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/export",
        Some(ADMIN),
        Some(json!({"deviceId": canonical})),
    )
    .await
    .1;
    assert!(exported.to_string().contains(raw_sentinel));
    let bad_raw = "INVALID_SENTINEL_RAW";
    let bad = sentinel_doc.to_string().replace(raw_sentinel, bad_raw);
    let (_, error_body, _) =
        post_import_bytes(&state, &canonical, bad.as_bytes(), "reject", false, ADMIN).await;
    assert!(!error_body.to_string().contains(bad_raw));
    for path in [
        "/api/v1/state".to_owned(),
        "/api/v1/tuya/local/status".to_owned(),
        "/api/v1/tuya/local/diagnostics".to_owned(),
        "/api/v1/logs".to_owned(),
        "/api/v1/admin/db?table=core_logs".to_owned(),
    ] {
        let (_, surface, _) = call(&state, Method::GET, &path, Some(ADMIN), None).await;
        let text = surface.to_string();
        assert!(!text.contains(raw_sentinel), "{path} leaked raw sentinel");
        assert!(!text.contains("sentinel-head"), "{path} leaked raw head");
    }
}

#[path = "tuya_ir_transfer/j1_j3.rs"]
mod j1_j3;
