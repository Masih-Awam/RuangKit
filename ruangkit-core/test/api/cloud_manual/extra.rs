use super::*;

#[tokio::test]
async fn cloud_manual_refresh_counts_cooldown_force_and_real_observation_only() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock = start_cloud().await;
    let _base = guard();
    let state = test_state();
    crate::runtime::adapters::set_test_cloud_base(Some(mock.base_url.clone()));
    configure(
        &state,
        json!({"region":"sg","clientId":"a","clientSecret":"b","uid":"u"}),
    )
    .await;
    let revision = {
        let db = state.db.lock().await;
        crate::registry::cloud_config_revision(&db)
            .unwrap()
            .unwrap()
    };
    let canonical = seed_device(&state, revision).await;
    let path = format!("/api/v1/tuya/cloud/devices/{canonical}/refresh");
    let (status, first, _) = call(&state, Method::POST, &path, Some(ADMIN), Some(json!({}))).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    let observed_at = first["observedAt"].as_str().unwrap().to_owned();
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.other.load(Ordering::SeqCst), 0);
    let (_, state_view, _) = call(
        &state,
        Method::GET,
        &format!("/api/v1/devices/{canonical}/state"),
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(state_view["state"]["power"], true);
    assert_eq!(state_view["observedAt"], observed_at);
    // Cache reads never trigger vendor traffic or restamp observedAt.
    for _ in 0..2 {
        let (s, devices, _) = call(
            &state,
            Method::GET,
            "/api/v1/tuya/cloud/devices",
            Some(ADMIN),
            None,
        )
        .await;
        assert_eq!(s, StatusCode::OK);
        assert!(devices["devices"][0]["updatedAtIso"].is_string());
    }
    assert_eq!(mock.counts.total(), 2);
    // Cooldown: second click inside 5s returns typed 429 and no vendor call.
    let (status, cool, _) = call(&state, Method::POST, &path, Some(ADMIN), Some(json!({}))).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{cool}");
    assert_eq!(cool["errorCode"], "TUYA_CLOUD_REFRESH_COOLDOWN");
    assert!(cool["nextAllowedAt"].is_string());
    assert_eq!(mock.counts.total(), 2);
    // Explicit force bypasses cooldown but reuses the cached token.
    let (status, forced, _) = call(
        &state,
        Method::POST,
        &path,
        Some(ADMIN),
        Some(json!({"force":true})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{forced}");
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 2);
    let (status, usage, _) = call(
        &state,
        Method::GET,
        "/api/v1/tuya/cloud/usage",
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(usage["localEstimate"], true);
    assert_eq!(usage["today"]["attempts"], 3);
    assert_eq!(usage["today"]["blocked"], 1);
    assert_eq!(usage["today"]["byCategory"]["auth"]["attempts"], 1);
    assert_eq!(usage["today"]["byCategory"]["status"]["attempts"], 2);
    assert!(usage["lastRefreshAt"].is_string());
    state.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_manual_refresh_single_flight_and_budget_block() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock1 = start_cloud().await;
    let _base1 = guard();
    let (state1, canonical1) = configured_state(&mock1, json!({})).await;
    mock1.knobs.hold_status.store(true, Ordering::SeqCst);
    let path = format!("/api/v1/tuya/cloud/devices/{canonical1}/refresh");
    let state_a = state1.clone();
    let path_a = path.clone();
    let first = tokio::spawn(async move {
        call(
            &state_a,
            Method::POST,
            &path_a,
            Some(ADMIN),
            Some(json!({"force":true})),
        )
        .await
    });
    let mut entered = mock1.entered;
    let _ = tokio::time::timeout(Duration::from_secs(3), entered.recv())
        .await
        .unwrap()
        .unwrap();
    let state_b = state1.clone();
    let path_b = path.clone();
    let second = tokio::spawn(async move {
        call(
            &state_b,
            Method::POST,
            &path_b,
            Some(ADMIN),
            Some(json!({"force":true})),
        )
        .await
    });
    tokio::time::sleep(Duration::from_millis(60)).await;
    mock1.status_release.add_permits(1);
    let (status_a, body_a, _) = first.await.unwrap();
    let (status_b, body_b, _) = second.await.unwrap();
    assert_eq!(status_a, StatusCode::OK, "{body_a}");
    assert_eq!(status_b, StatusCode::OK, "{body_b}");
    assert_eq!(body_a["refreshedAt"], body_b["refreshedAt"]);
    assert_eq!(mock1.counts.token.load(Ordering::SeqCst), 1);
    assert_eq!(mock1.counts.status.load(Ordering::SeqCst), 1);
    let (_, usage, _) = call(
        &state1,
        Method::GET,
        "/api/v1/tuya/cloud/usage",
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(usage["today"]["byCategory"]["status"]["coalesced"], 1);
    state1.shutdown_workers().await;
    crate::runtime::adapters::set_test_cloud_base(None);

    let mock2 = start_cloud().await;
    let (state2, canonical2) = configured_state(&mock2, json!({"localDailyBudget":2})).await;
    let path2 = format!("/api/v1/tuya/cloud/devices/{canonical2}/refresh");
    let (status, first, _) =
        call(&state2, Method::POST, &path2, Some(ADMIN), Some(json!({}))).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(mock2.counts.total(), 2);
    let (status, blocked, _) = call(
        &state2,
        Method::POST,
        &path2,
        Some(ADMIN),
        Some(json!({"force":true})),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{blocked}");
    assert_eq!(blocked["errorCode"], "TUYA_CLOUD_LOCAL_BUDGET_EXHAUSTED");
    assert_eq!(mock2.counts.total(), 2);
    let (_, usage, _) = call(
        &state2,
        Method::GET,
        "/api/v1/tuya/cloud/usage",
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(usage["budget"]["dailyLimit"], 2);
    assert_eq!(usage["budget"]["exhausted"], true);
    assert_eq!(usage["today"]["byCategory"]["status"]["blocked"], 1);
    state2.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_manual_retry_after_and_exhausted_guard_block_until_force_or_config() {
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
    assert_eq!(rate["retryAfterSeconds"], 60);
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 1);
    let (status, blocked, _) = call(
        &state,
        Method::POST,
        &path,
        Some(ADMIN),
        Some(json!({"force":true})),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{blocked}");
    assert_eq!(blocked["errorCode"], "TUYA_CLOUD_RETRY_AFTER");
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 1);

    // Subscription/permission exhaustion blocks repeat clicks; explicit force retries once.
    mock.knobs.status_429.store(false, Ordering::SeqCst);
    mock.knobs
        .status_subscription_error
        .store(true, Ordering::SeqCst);
    configure(&state, json!({"region":"sg","clientId":"client-quota","clientSecret":"secret","uid":"u","refreshCooldownSeconds":0})).await;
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
    let (status, quota, _) = call(&state, Method::POST, &path, Some(ADMIN), Some(json!({}))).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{quota}");
    assert_eq!(quota["errorCode"], "TUYA_CLOUD_SUBSCRIPTION_EXPIRED");
    let status_count = mock.counts.status.load(Ordering::SeqCst);
    let (status, guarded, _) =
        call(&state, Method::POST, &path, Some(ADMIN), Some(json!({}))).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{guarded}");
    assert_eq!(guarded["errorCode"], "TUYA_CLOUD_SUBSCRIPTION_EXPIRED");
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), status_count);
    let (status, forced, _) = call(
        &state,
        Method::POST,
        &path,
        Some(ADMIN),
        Some(json!({"force":true})),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{forced}");
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), status_count + 1);
    state.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_manual_command_no_auto_confirm_no_retry_and_terminal_immutable() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock = start_cloud().await;
    let _base = guard();
    let (state, canonical) = configured_state(&mock, json!({})).await;
    let (status, accepted, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/devices/{canonical}/command"),
        Some(ADMIN),
        Some(json!({"requestId":"manual-ok","capability":"power","value":true})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{accepted}");
    let command_id = accepted["id"].as_str().unwrap().to_owned();
    wait_for_command_status(&state, &command_id, "dispatched").await;
    tokio::time::sleep(Duration::from_millis(60)).await;
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.command.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 0);
    let (status, refresh, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/tuya/cloud/devices/{canonical}/refresh"),
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{refresh}");
    wait_for_command_status(&state, &command_id, "confirmed").await;
    assert_eq!(mock.counts.command.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 1);

    // Lost command ACK: bounded timeout, exactly one command request, no retry.
    mock.knobs.hold_command.store(true, Ordering::SeqCst);
    let expires_at = (chrono::Utc::now() + chrono::Duration::milliseconds(400))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let (status, accepted_timeout, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/devices/{canonical}/command"),
        Some(ADMIN),
        Some(json!({
            "requestId":"manual-timeout","capability":"power","value":false,"expiresAt":expires_at
        })),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{accepted_timeout}");
    let timeout_id = accepted_timeout["id"].as_str().unwrap().to_owned();
    wait_for_command_status(&state, &timeout_id, "unknown").await;
    assert_eq!(mock.counts.command.load(Ordering::SeqCst), 2);
    mock.command_release.add_permits(1);
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert_eq!(mock.counts.command.load(Ordering::SeqCst), 2);
    let (status, _, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/tuya/cloud/devices/{canonical}/refresh"),
        Some(ADMIN),
        Some(json!({"force":true})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let terminal = wait_for_command_status(&state, &timeout_id, "unknown").await;
    assert_eq!(terminal["status"], "unknown");
    state.shutdown_workers().await;
}

async fn wait_for_command_status(state: &AppState, command_id: &str, expected: &str) -> Value {
    for _ in 0..200 {
        let db = state.db.lock().await;
        let status: Option<String> = db
            .query_row(
                "SELECT status FROM command_journal WHERE id=?1",
                [command_id],
                |row| row.get(0),
            )
            .ok();
        if status.as_deref() == Some(expected) {
            let view = crate::registry::get_command(&db, command_id)
                .unwrap()
                .unwrap();
            return serde_json::to_value(view).unwrap();
        }
        drop(db);
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("command {command_id} did not reach {expected}");
}
