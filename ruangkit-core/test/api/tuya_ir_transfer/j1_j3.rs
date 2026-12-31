use super::*;
use base64::engine::general_purpose::STANDARD;

fn raw_fill(fill: u8, decoded_len: usize) -> String {
    STANDARD.encode(vec![fill; decoded_len])
}

#[tokio::test]
async fn ir_export_rejects_bad_empty_and_partial_command_selections() {
    let state = test_state();
    let canonical = seed_ir_device(
        &state,
        "selection-ir",
        crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM,
    )
    .await;
    seed_code(&state, &canonical, "TV", "Power", "AQIDBA==", None).await;
    for body in [
        json!({"deviceId": canonical, "remotes": []}),
        json!({"deviceId": canonical, "commands": []}),
    ] {
        let (status, response, _) = call(
            &state,
            Method::POST,
            "/api/v1/tuya/local/ir/export",
            Some(ADMIN),
            Some(body),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{response}");
        assert_eq!(response["errorCode"], "TUYA_INVALID_REQUEST");
    }
    let (status, missing, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/export",
        Some(ADMIN),
        Some(json!({"deviceId": canonical, "commands": ["Power", "Missing"]})),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{missing}");
    assert_eq!(missing["errorCode"], "TUYA_IR_SELECTION_NOT_FOUND");
    assert!(missing.to_string().contains("Missing"));
}

#[tokio::test]
async fn ir_export_above_import_bounds_is_typed_and_selective_export_restores() {
    let state = test_state();
    let source = seed_ir_device(
        &state,
        "oversize-ir",
        crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM,
    )
    .await;
    let mut raws = Vec::new();
    for index in 0u8..5 {
        let raw = raw_fill(index + 1, 48 * 1024);
        seed_code(
            &state,
            &source,
            "Large Remote",
            &format!("Large{index}"),
            &raw,
            (index == 0).then_some("head-large-first"),
        )
        .await;
        raws.push(raw);
    }
    let (status, rejected, headers) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/export",
        Some(ADMIN),
        Some(json!({"deviceId": source})),
    )
    .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "{rejected}");
    assert_eq!(rejected["errorCode"], "TUYA_IR_EXPORT_TOO_LARGE");
    assert!(
        rejected["detail"]
            .as_str()
            .unwrap_or("")
            .contains("selected remotes or commands"),
        "{rejected}"
    );
    assert!(headers.get("content-disposition").is_none());
    assert!(!rejected.to_string().contains(&raws[0][..48]));
    let (status, selected, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/export",
        Some(ADMIN),
        Some(json!({"deviceId": source, "commands": ["Large2"]})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{selected}");
    let target = test_state();
    let target_canonical = seed_ir_device(
        &target,
        "oversize-target",
        crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM,
    )
    .await;
    let (status, imported, _) = post_import(
        &target,
        &target_canonical,
        &selected,
        "reject",
        false,
        ADMIN,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{imported}");
    let db = target.db.lock().await;
    let (raw_code, head): (String, Option<String>) = db
        .query_row(
            "SELECT raw_code,head FROM tuya_ir_codes WHERE command_name='Large2'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(raw_code, raws[2]);
    assert_eq!(head, None);
}

#[tokio::test]
async fn ir_largest_supported_export_roundtrips_exact_raw_and_head() {
    let state = test_state();
    let source = seed_ir_device(&state, "largest-ir", crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM).await;
    let mut expected = Vec::new();
    for index in 0u8..3 {
        let raw = raw_fill(0x40 + index, 48 * 1024);
        let head = (index == 1).then_some("head-exact-boundary");
        seed_code(
            &state,
            &source,
            "Boundary Remote",
            &format!("Boundary{index}"),
            &raw,
            head,
        )
        .await;
        expected.push((format!("Boundary{index}"), raw, head.map(str::to_owned)));
    }
    let (status, exported, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/local/ir/export",
        Some(ADMIN),
        Some(json!({"deviceId": source})),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "largest supported library must export"
    );
    let pretty = serde_json::to_vec_pretty(&exported).unwrap();
    assert!(pretty.len() > 190 * 1024);
    assert!(pretty.len() <= crate::runtime::ir_transfer::MAX_IR_IMPORT_FILE_BYTES);
    let target = test_state();
    let target_canonical = seed_ir_device(
        &target,
        "largest-target",
        crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM,
    )
    .await;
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
    assert_eq!(imported["createdCommands"], 3);
    let db = target.db.lock().await;
    for (name, raw, head) in expected {
        let (stored_raw, stored_head): (String, Option<String>) = db
            .query_row(
                "SELECT raw_code,head FROM tuya_ir_codes WHERE command_name=?1",
                [&name],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(stored_raw, raw, "{name}");
        assert_eq!(stored_head, head, "{name}");
    }
}
