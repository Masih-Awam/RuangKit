use super::*;

async fn seed_cloud_device_as(state: &AppState, canonical: &str, native: &str, revision: i64) {
    let db = state.db.lock().await;
    db.execute(
        "INSERT INTO devices(id,name,type,availability,revision,state_json,removed,created_at,updated_at) VALUES(?1,'Second Plug','light','unknown',0,'{}',0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
        [canonical],
    )
    .unwrap();
    db.execute(
        "INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES(?1,'tuya_cloud',?2,'',10,'2026-01-01T00:00:00Z')",
        rusqlite::params![canonical, native],
    )
    .unwrap();
    db.execute(
        "INSERT INTO device_capabilities(device_id,endpoint,capability_id,kind,access,value_type,device_class) VALUES(?1,'','power','property','read_write','boolean','switch')",
        [canonical],
    )
    .unwrap();
    db.execute(
        "INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES(?1,'','power','tuya_cloud','{\"code\":\"switch_1\"}')",
        [canonical],
    )
    .unwrap();
    db.execute(
        "INSERT INTO tuya_cloud_devices(id,name,category,product_name,online,status_json,account_revision,updated_at) VALUES(?1,'Second Plug','cz','p-second',1,'[]',?2,'2026-01-01T00:00:00Z')",
        rusqlite::params![native, revision],
    )
    .unwrap();
}

fn inventory_with_ids(entries: &[(&str, &str)]) -> String {
    let devices: Vec<Value> = entries
        .iter()
        .map(|(id, product)| {
            json!({
                "id": id,
                "name": id,
                "category": "cz",
                "online": true,
                "product_id": product,
                "status": []
            })
        })
        .collect();
    json!({"devices": devices, "has_more": false, "last_row_key": ""}).to_string()
}

#[tokio::test]
async fn cloud_j1_inventory_sync_empty_status_has_zero_status_calls_and_preserves_cache() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock = start_cloud().await;
    let _base = guard();
    let (state, canonical) = configured_state(&mock, json!({})).await;
    {
        let db = state.db.lock().await;
        db.execute(
            "UPDATE tuya_cloud_devices SET status_json=?1,updated_at='2026-01-01T00:00:00Z' WHERE id='cloud-manual'",
            [r#"[{"code":"switch_1","value":true}]"#],
        )
        .unwrap();
    }
    *mock.knobs.inventory_body.lock().unwrap() = inventory_with_ids(&[
        ("cloud-manual", "p-manual"),
        ("cloud-empty-1", "p-empty-1"),
        ("cloud-empty-2", "p-empty-2"),
        ("cloud-empty-3", "p-empty-3"),
        ("cloud-empty-4", "p-empty-4"),
    ]);
    let (status, body, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/sync",
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(mock.counts.inventory.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 0);
    assert_eq!(mock.counts.other.load(Ordering::SeqCst), 0);
    let db = state.db.lock().await;
    let (status_json, updated_at): (String, String) = db
        .query_row(
            "SELECT status_json,updated_at FROM tuya_cloud_devices WHERE id='cloud-manual'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(status_json, r#"[{"code":"switch_1","value":true}]"#);
    assert_eq!(updated_at, "2026-01-01T00:00:00Z");
    let observed_at: Option<String> = db
        .query_row(
            "SELECT observed_at FROM devices WHERE id=?1",
            [&canonical],
            |row| row.get(0),
        )
        .unwrap();
    assert!(
        observed_at.is_none(),
        "empty inventory status must not manufacture a fresh observed timestamp"
    );
    let count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM tuya_cloud_devices WHERE id LIKE 'cloud-empty-%'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 4);
    drop(db);
    state.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_j1_inventory_errors_do_not_probe_fallback_inventory_endpoint() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    for mode in ["rate", "permission", "subscription"] {
        let mock = start_cloud().await;
        let _base = guard();
        let (state, _) = configured_state(&mock, json!({})).await;
        match mode {
            "rate" => {
                mock.knobs.inventory_429.store(true, Ordering::SeqCst);
                mock.knobs.inventory_retry_after.store(60, Ordering::SeqCst);
            }
            "permission" => {
                mock.knobs
                    .inventory_permission_error
                    .store(true, Ordering::SeqCst);
            }
            _ => {
                mock.knobs
                    .inventory_subscription_error
                    .store(true, Ordering::SeqCst);
            }
        }
        let (status, body, _) = call(
            &state,
            Method::POST,
            "/api/v1/tuya/cloud/sync",
            Some(ADMIN),
            Some(json!({})),
        )
        .await;
        if mode == "rate" {
            assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{mode}: {body}");
            assert_eq!(body["errorCode"], "TUYA_CLOUD_RATE_LIMITED");
        } else if mode == "permission" {
            assert_eq!(status, StatusCode::BAD_GATEWAY, "{mode}: {body}");
            assert_eq!(body["errorCode"], "TUYA_CLOUD_PERMISSION_DENIED");
        } else {
            assert_eq!(status, StatusCode::BAD_GATEWAY, "{mode}: {body}");
            assert_eq!(body["errorCode"], "TUYA_CLOUD_SUBSCRIPTION_EXPIRED");
        }
        assert_eq!(mock.counts.inventory.load(Ordering::SeqCst), 1, "{mode}");
        let paths = mock.inventory_paths.lock().unwrap().clone();
        assert_eq!(paths.len(), 1, "{mode}: {paths:?}");
        assert!(
            paths[0].starts_with("/v1.0/users/uid-a/devices"),
            "{mode}: {paths:?}"
        );
        assert!(
            !paths[0].contains("associated-users") && !paths[0].contains("/cloud/thing/device"),
            "{mode}: fallback endpoint was probed: {paths:?}"
        );
        let (repeat_status, repeat, _) = call(
            &state,
            Method::POST,
            "/api/v1/tuya/cloud/sync",
            Some(ADMIN),
            Some(json!({})),
        )
        .await;
        assert_eq!(
            repeat_status,
            StatusCode::TOO_MANY_REQUESTS,
            "{mode}: {repeat}"
        );
        assert_eq!(mock.counts.inventory.load(Ordering::SeqCst), 1, "{mode}");
        state.shutdown_workers().await;
        crate::runtime::adapters::set_test_cloud_base(None);
    }
}

#[tokio::test]
async fn cloud_j1_inventory_429_force_does_not_bypass_retry_after() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock = start_cloud().await;
    let _base = guard();
    let (state, _) = configured_state(&mock, json!({})).await;
    mock.knobs.inventory_429.store(true, Ordering::SeqCst);
    mock.knobs.inventory_retry_after.store(60, Ordering::SeqCst);
    let (status, _, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/sync",
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(mock.counts.inventory.load(Ordering::SeqCst), 1);
    let (status, blocked, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/sync",
        Some(ADMIN),
        Some(json!({"force": true})),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{blocked}");
    assert_eq!(blocked["errorCode"], "TUYA_CLOUD_RETRY_AFTER");
    assert_eq!(mock.counts.inventory.load(Ordering::SeqCst), 1);
    state.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_j1_auth_429_stops_before_inventory_and_persists_guard() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock = start_cloud().await;
    let _base = guard();
    let (state, _) = configured_state(&mock, json!({})).await;
    mock.knobs.token_429.store(true, Ordering::SeqCst);
    mock.knobs.token_retry_after.store(60, Ordering::SeqCst);
    let (status, body, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/sync",
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{body}");
    assert_eq!(body["errorCode"], "TUYA_CLOUD_RATE_LIMITED");
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.inventory.load(Ordering::SeqCst), 0);
    let (status, blocked, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/sync",
        Some(ADMIN),
        Some(json!({"force": true})),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{blocked}");
    assert_eq!(blocked["errorCode"], "TUYA_CLOUD_RETRY_AFTER");
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.inventory.load(Ordering::SeqCst), 0);
    state.shutdown_workers().await;
}

async fn seed_cached_spec(state: &AppState, device_id: &str, product_id: &str) -> String {
    let db = state.db.lock().await;
    crate::registry::save_cloud_specification_versioned(
        &db,
        device_id,
        &json!({"category":"cz","functions":[{"code":"switch_1","type":"Boolean"}],"status":[]}),
        "test-cached",
        "cz",
        product_id,
    )
    .unwrap();
    db.query_row(
        "SELECT fetched_at FROM tuya_cloud_specifications WHERE device_id=?1",
        [device_id],
        |row| row.get(0),
    )
    .unwrap()
}

#[tokio::test]
async fn cloud_j1_first_spec_rate_limit_stops_further_calls_and_keeps_cached_specs() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    for mode in ["rate", "subscription"] {
        let mock = start_cloud().await;
        let _base = guard();
        let (state, _) = configured_state(&mock, json!({})).await;
        let fetched_at = seed_cached_spec(&state, "cloud-manual", "p-manual").await;
        *mock.knobs.inventory_body.lock().unwrap() = inventory_with_ids(&[
            ("cloud-manual", "p-manual"),
            ("cloud-spec-1", "p-spec-1"),
            ("cloud-spec-2", "p-spec-2"),
        ]);
        if mode == "rate" {
            mock.knobs.spec_429.store(true, Ordering::SeqCst);
            mock.knobs.spec_retry_after.store(60, Ordering::SeqCst);
        } else {
            mock.knobs
                .spec_subscription_error
                .store(true, Ordering::SeqCst);
        }
        let (status, body, _) = call(
            &state,
            Method::POST,
            "/api/v1/tuya/cloud/sync",
            Some(ADMIN),
            Some(json!({})),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{mode}: {body}");
        assert_eq!(
            body["ok"], false,
            "{mode} partial sync must not be labeled fresh success"
        );
        assert_eq!(mock.counts.inventory.load(Ordering::SeqCst), 1, "{mode}");
        assert_eq!(
            mock.counts.specification.load(Ordering::SeqCst),
            1,
            "{mode}"
        );
        assert_eq!(mock.counts.status.load(Ordering::SeqCst), 0, "{mode}");
        let diagnostics = body["diagnostics"].as_array().unwrap();
        assert_eq!(diagnostics.len(), 2, "{mode}: {diagnostics:?}");
        assert_eq!(body["specificationCalls"]["planned"], 2, "{mode}: {body}");
        assert_eq!(body["specificationCalls"]["executed"], 1, "{mode}: {body}");
        assert_eq!(body["specificationCalls"]["cached"], 1, "{mode}: {body}");
        assert_eq!(body["specificationCalls"]["notSent"], 1, "{mode}: {body}");
        let expected = if mode == "rate" {
            "TUYA_CLOUD_RATE_LIMITED"
        } else {
            "TUYA_CLOUD_SUBSCRIPTION_EXPIRED"
        };
        assert_eq!(diagnostics[0]["errorCode"], expected, "{mode}");
        {
            let db = state.db.lock().await;
            let (cached_fetched, stale, provenance): (String, i64, String) = db
                .query_row(
                    "SELECT fetched_at,stale,provenance FROM tuya_cloud_specifications WHERE device_id='cloud-manual'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .unwrap();
            assert_eq!(cached_fetched, fetched_at, "{mode}");
            assert_eq!(stale, 0, "{mode}");
            assert_eq!(provenance, "test-cached", "{mode}");
        }
        let force = mode == "rate";
        let expected_next = if force {
            "TUYA_CLOUD_RETRY_AFTER"
        } else {
            expected
        };
        let (next_status, next_body, _) = call(
            &state,
            Method::POST,
            "/api/v1/tuya/cloud/sync",
            Some(ADMIN),
            Some(json!({"force": force})),
        )
        .await;
        assert_eq!(
            next_status,
            StatusCode::TOO_MANY_REQUESTS,
            "{mode}: {next_body}"
        );
        assert_eq!(next_body["errorCode"], expected_next, "{mode}");
        assert_eq!(mock.counts.inventory.load(Ordering::SeqCst), 1, "{mode}");
        assert_eq!(
            mock.counts.specification.load(Ordering::SeqCst),
            1,
            "{mode}"
        );
        state.shutdown_workers().await;
        crate::runtime::adapters::set_test_cloud_base(None);
    }
}

#[tokio::test]
async fn cloud_j2_concurrent_last_budget_slot_is_admitted_once() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock = start_cloud().await;
    let _base = guard();
    let (state, canonical1) = configured_state(&mock, json!({"localDailyBudget": 2})).await;
    let canonical2 = "d_abcdef0123456789abcdef02";
    let revision = {
        let db = state.db.lock().await;
        crate::registry::cloud_config_revision(&db)
            .unwrap()
            .unwrap()
    };
    seed_cloud_device_as(&state, canonical2, "cloud-second", revision).await;
    let (status, verified, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/verify",
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{verified}");
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 1);
    mock.knobs.hold_status.store(true, Ordering::SeqCst);
    let path1 = format!("/api/v1/tuya/cloud/devices/{canonical1}/refresh");
    let path2 = format!("/api/v1/tuya/cloud/devices/{canonical2}/refresh");
    let state1 = state.clone();
    let state2 = state.clone();
    let first = tokio::spawn(async move {
        call(&state1, Method::POST, &path1, Some(ADMIN), Some(json!({}))).await
    });
    let second = tokio::spawn(async move {
        call(&state2, Method::POST, &path2, Some(ADMIN), Some(json!({}))).await
    });
    let mut entered = mock.entered;
    let _ = tokio::time::timeout(Duration::from_secs(3), entered.recv())
        .await
        .unwrap()
        .unwrap();
    mock.status_release.add_permits(1);
    let (result_a, result_b) = tokio::join!(first, second);
    let responses = [result_a.unwrap(), result_b.unwrap()];
    let ok_count = responses
        .iter()
        .filter(|(status, _, _)| *status == StatusCode::OK)
        .count();
    let blocked_count = responses
        .iter()
        .filter(|(status, body, _)| {
            *status == StatusCode::TOO_MANY_REQUESTS
                && body["errorCode"] == "TUYA_CLOUD_LOCAL_BUDGET_EXHAUSTED"
        })
        .count();
    assert_eq!(ok_count, 1, "{responses:?}");
    assert_eq!(blocked_count, 1, "{responses:?}");
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 1);
    let (_, usage, _) = call(
        &state,
        Method::GET,
        "/api/v1/tuya/cloud/usage",
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(usage["today"]["attempts"], 2);
    assert_eq!(usage["budget"]["exhausted"], true);
    state.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_j2_persistence_failure_fails_closed_before_http() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock = start_cloud().await;
    let _base = guard();
    let (state, canonical) = configured_state(&mock, json!({"localDailyBudget": 5})).await;
    let path = format!("/api/v1/tuya/cloud/devices/{canonical}/refresh");
    crate::runtime::tuya_cloud_usage::set_test_fail_usage_persistence(true);
    let (status, blocked, _) =
        call(&state, Method::POST, &path, Some(ADMIN), Some(json!({}))).await;
    crate::runtime::tuya_cloud_usage::set_test_fail_usage_persistence(false);
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{blocked}");
    assert_eq!(blocked["errorCode"], "TUYA_CLOUD_POLICY_STORAGE_ERROR");
    assert_eq!(
        mock.counts.total(),
        0,
        "no vendor HTTP before durable reservation"
    );
    let (_, usage, _) = call(
        &state,
        Method::GET,
        "/api/v1/tuya/cloud/usage",
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(usage["today"]["attempts"], 0);
    let (status, ok, _) = call(&state, Method::POST, &path, Some(ADMIN), Some(json!({}))).await;
    assert_eq!(status, StatusCode::OK, "{ok}");
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 1);
    let (_, usage, _) = call(
        &state,
        Method::GET,
        "/api/v1/tuya/cloud/usage",
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(usage["today"]["attempts"], 2);
    state.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_j2_restart_preserves_reserved_attempt_budget() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock = start_cloud().await;
    let _base = guard();
    let (state, canonical) = configured_state(&mock, json!({"localDailyBudget": 2})).await;
    mock.knobs.hold_status.store(true, Ordering::SeqCst);
    let path = format!("/api/v1/tuya/cloud/devices/{canonical}/refresh");
    let state_task = state.clone();
    let path_task = path.clone();
    let request = tokio::spawn(async move {
        call(
            &state_task,
            Method::POST,
            &path_task,
            Some(ADMIN),
            Some(json!({})),
        )
        .await
    });
    let mut entered = mock.entered;
    let _ = tokio::time::timeout(Duration::from_secs(3), entered.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 1);
    request.abort();
    let _ = request.await;
    mock.status_release.add_permits(1);
    let mut restarted = state.clone();
    restarted.cloud_policy = Arc::new(crate::runtime::tuya_cloud_policy::CloudPolicy::default());
    let (status, blocked, _) = call(
        &restarted,
        Method::POST,
        &path,
        Some(ADMIN),
        Some(json!({"force": true})),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{blocked}");
    assert_eq!(blocked["errorCode"], "TUYA_CLOUD_LOCAL_BUDGET_EXHAUSTED");
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 1);
    state.shutdown_workers().await;
    restarted.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_j2_same_account_reconfigure_preserves_retry_after_across_force_and_restart() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock = start_cloud().await;
    let _base = guard();
    let (state, canonical) = configured_state(&mock, json!({})).await;
    let path = format!("/api/v1/tuya/cloud/devices/{canonical}/refresh");
    mock.knobs.status_429.store(true, Ordering::SeqCst);
    mock.knobs.status_retry_after.store(60, Ordering::SeqCst);
    let (status, rate, _) = call(&state, Method::POST, &path, Some(ADMIN), Some(json!({}))).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{rate}");
    assert_eq!(rate["errorCode"], "TUYA_CLOUD_RATE_LIMITED");
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 1);
    configure(
        &state,
        json!({"region":"sg","clientId":"client-a","clientSecret":"secret-b","uid":"uid-a","refreshCooldownSeconds":0}),
    )
    .await;
    let revision = {
        let db = state.db.lock().await;
        crate::registry::cloud_config_revision(&db)
            .unwrap()
            .unwrap()
    };
    {
        let db = state.db.lock().await;
        db.execute(
            "UPDATE tuya_cloud_devices SET account_revision=?1 WHERE id='cloud-manual'",
            [revision],
        )
        .unwrap();
    }
    let (status, blocked, _) = call(
        &state,
        Method::POST,
        &path,
        Some(ADMIN),
        Some(json!({"force": true})),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{blocked}");
    assert_eq!(blocked["errorCode"], "TUYA_CLOUD_RETRY_AFTER");
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 1);
    let mut restarted = state.clone();
    restarted.cloud_policy = Arc::new(crate::runtime::tuya_cloud_policy::CloudPolicy::default());
    let (status, blocked, _) = call(
        &restarted,
        Method::POST,
        &path,
        Some(ADMIN),
        Some(json!({"force": true})),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{blocked}");
    assert_eq!(blocked["errorCode"], "TUYA_CLOUD_RETRY_AFTER");
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 1);
    state.shutdown_workers().await;
    restarted.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_j2_config_rotation_isolates_inflight_refresh_scope_and_revision() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock = start_cloud().await;
    let _base = guard();
    let (state, canonical) = configured_state(&mock, json!({})).await;
    mock.knobs.hold_status.store(true, Ordering::SeqCst);
    let path = format!("/api/v1/tuya/cloud/devices/{canonical}/refresh");
    let state_old = state.clone();
    let path_old = path.clone();
    let old = tokio::spawn(async move {
        call(
            &state_old,
            Method::POST,
            &path_old,
            Some(ADMIN),
            Some(json!({"force": true})),
        )
        .await
    });
    let mut entered = mock.entered;
    let _ = tokio::time::timeout(Duration::from_secs(3), entered.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 1);
    configure(
        &state,
        json!({"region":"sg","clientId":"client-a","clientSecret":"secret-a","uid":"uid-a","refreshCooldownSeconds":0}),
    )
    .await;
    let revision = {
        let db = state.db.lock().await;
        crate::registry::cloud_config_revision(&db)
            .unwrap()
            .unwrap()
    };
    {
        let db = state.db.lock().await;
        db.execute(
            "UPDATE tuya_cloud_devices SET account_revision=?1 WHERE id='cloud-manual'",
            [revision],
        )
        .unwrap();
    }
    let state_new = state.clone();
    let path_new = path.clone();
    let new = tokio::spawn(async move {
        call(
            &state_new,
            Method::POST,
            &path_new,
            Some(ADMIN),
            Some(json!({"force": true})),
        )
        .await
    });
    let _ = tokio::time::timeout(Duration::from_secs(3), entered.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        mock.counts.status.load(Ordering::SeqCst),
        2,
        "new revision must not join old in-flight scope"
    );
    mock.knobs.hold_status.store(false, Ordering::SeqCst);
    mock.status_release.add_permits(2);
    let (old_status, old_body, _) = old.await.unwrap();
    let (new_status, new_body, _) = new.await.unwrap();
    assert_eq!(old_status, StatusCode::CONFLICT, "{old_body}");
    assert_eq!(old_body["errorCode"], "TUYA_CLOUD_CONFIG_CHANGED");
    assert_eq!(new_status, StatusCode::OK, "{new_body}");
    assert_eq!(new_body["vendorRequestMade"], true);
    state.shutdown_workers().await;
}
