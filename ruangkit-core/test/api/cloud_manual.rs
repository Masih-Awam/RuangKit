use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, Semaphore};

struct Counters {
    token: AtomicUsize,
    inventory: AtomicUsize,
    status: AtomicUsize,
    specification: AtomicUsize,
    command: AtomicUsize,
    other: AtomicUsize,
}

impl Counters {
    fn new() -> Self {
        Self {
            token: AtomicUsize::new(0),
            inventory: AtomicUsize::new(0),
            status: AtomicUsize::new(0),
            specification: AtomicUsize::new(0),
            command: AtomicUsize::new(0),
            other: AtomicUsize::new(0),
        }
    }
    fn total(&self) -> usize {
        self.token.load(Ordering::SeqCst)
            + self.inventory.load(Ordering::SeqCst)
            + self.status.load(Ordering::SeqCst)
            + self.specification.load(Ordering::SeqCst)
            + self.command.load(Ordering::SeqCst)
            + self.other.load(Ordering::SeqCst)
    }
}

struct Knobs {
    status_body: Mutex<String>,
    inventory_body: Mutex<String>,
    status_429: AtomicBool,
    status_retry_after: AtomicUsize,
    status_subscription_error: AtomicBool,
    inventory_429: AtomicBool,
    inventory_retry_after: AtomicUsize,
    inventory_subscription_error: AtomicBool,
    inventory_permission_error: AtomicBool,
    spec_429: AtomicBool,
    spec_retry_after: AtomicUsize,
    spec_subscription_error: AtomicBool,
    spec_permission_error: AtomicBool,
    token_429: AtomicBool,
    token_retry_after: AtomicUsize,
    hold_status: AtomicBool,
    hold_inventory: AtomicBool,
    hold_command: AtomicBool,
}

impl Default for Knobs {
    fn default() -> Self {
        Self {
            status_body: Mutex::new(r#"[{"code":"switch_1","value":true}]"#.into()),
            inventory_body: Mutex::new(r#"{"devices":[{"id":"cloud-manual","name":"Manual Plug","category":"cz","online":true,"product_id":"p-manual","status":[{"code":"switch_1","value":true}]}],"has_more":false,"last_row_key":""}"#.into()),
            status_429: AtomicBool::new(false),
            status_retry_after: AtomicUsize::new(0),
            status_subscription_error: AtomicBool::new(false),
            inventory_429: AtomicBool::new(false),
            inventory_retry_after: AtomicUsize::new(0),
            inventory_subscription_error: AtomicBool::new(false),
            inventory_permission_error: AtomicBool::new(false),
            spec_429: AtomicBool::new(false),
            spec_retry_after: AtomicUsize::new(0),
            spec_subscription_error: AtomicBool::new(false),
            spec_permission_error: AtomicBool::new(false),
            token_429: AtomicBool::new(false),
            token_retry_after: AtomicUsize::new(0),
            hold_status: AtomicBool::new(false),
            hold_inventory: AtomicBool::new(false),
            hold_command: AtomicBool::new(false),
        }
    }
}

struct MockCloud {
    base_url: String,
    counts: Arc<Counters>,
    knobs: Arc<Knobs>,
    inventory_paths: Arc<Mutex<Vec<String>>>,
    entered: mpsc::UnboundedReceiver<String>,
    status_release: Arc<Semaphore>,
    inventory_release: Arc<Semaphore>,
    command_release: Arc<Semaphore>,
}

async fn read_request(stream: &mut tokio::net::TcpStream) -> Option<(String, String)> {
    let mut buffer = Vec::new();
    let mut header_end;
    loop {
        let mut chunk = [0u8; 4096];
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(position) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = position + 4;
            let headers = String::from_utf8_lossy(&buffer[..position]);
            let content_length = headers
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().ok())
                        .flatten()
                })
                .unwrap_or(0);
            if buffer.len() >= header_end + content_length {
                break;
            }
        }
    }
    let text = String::from_utf8_lossy(&buffer[..header_end]);
    let mut parts = text.lines().next()?.split_whitespace();
    Some((parts.next()?.to_owned(), parts.next()?.to_owned()))
}

async fn write_response(
    stream: &mut tokio::net::TcpStream,
    status: u16,
    headers: &[(&str, &str)],
    body: &str,
) {
    let reason = match status {
        200 => "OK",
        429 => "Too Many Requests",
        _ => "Error",
    };
    let mut response = format!(
        "HTTP/1.1 {status} {reason}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n",
        body.len()
    );
    for (name, value) in headers {
        response.push_str(&format!("{name}: {value}\r\n"));
    }
    response.push_str("\r\n");
    response.push_str(body);
    let _ = stream.write_all(response.as_bytes()).await;
}

async fn start_cloud() -> MockCloud {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let counts = Arc::new(Counters::new());
    let knobs = Arc::new(Knobs::default());
    let inventory_paths = Arc::new(Mutex::new(Vec::new()));
    let (entered_tx, entered_rx) = mpsc::unbounded_channel();
    let status_release = Arc::new(Semaphore::new(0));
    let inventory_release = Arc::new(Semaphore::new(0));
    let command_release = Arc::new(Semaphore::new(0));
    let counts_task = counts.clone();
    let knobs_task = knobs.clone();
    let status_release_task = status_release.clone();
    let inventory_release_task = inventory_release.clone();
    let command_release_task = command_release.clone();
    let entered_task = entered_tx.clone();
    let inventory_paths_task = inventory_paths.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let counts = counts_task.clone();
            let knobs = knobs_task.clone();
            let status_release = status_release_task.clone();
            let inventory_release = inventory_release_task.clone();
            let command_release = command_release_task.clone();
            let entered = entered_task.clone();
            let inventory_paths = inventory_paths_task.clone();
            tokio::spawn(async move {
                let Some((method, path)) = read_request(&mut stream).await else {
                    return;
                };
                let mut extra_headers: Vec<(&str, &str)> = Vec::new();
                let mut status = 200u16;
                let body = if path.starts_with("/v1.0/token") && method == "GET" {
                    counts.token.fetch_add(1, Ordering::SeqCst);
                    if knobs.token_429.load(Ordering::SeqCst) {
                        status = 429;
                        if knobs.token_retry_after.load(Ordering::SeqCst) > 0 {
                            extra_headers.push(("retry-after", "60"));
                        }
                        r#"{"success":false,"code":28841002}"#.to_owned()
                    } else {
                        r#"{"success":true,"result":{"access_token":"tok","expire_time":7200}}"#
                            .to_owned()
                    }
                } else if path.contains("/commands") && method == "POST" {
                    counts.command.fetch_add(1, Ordering::SeqCst);
                    if knobs.hold_command.load(Ordering::SeqCst) {
                        let _ = entered.send("command".into());
                        let _ = command_release.acquire().await;
                    }
                    r#"{"success":true,"result":true}"#.to_owned()
                } else if path.contains("/status") && method == "GET" {
                    counts.status.fetch_add(1, Ordering::SeqCst);
                    if knobs.hold_status.load(Ordering::SeqCst) {
                        let _ = entered.send("status".into());
                        let _ = status_release.acquire().await;
                    }
                    if knobs.status_429.load(Ordering::SeqCst) {
                        status = 429;
                        let retry = knobs.status_retry_after.load(Ordering::SeqCst);
                        if retry > 0 {
                            extra_headers.push(("retry-after", "60"));
                        }
                        r#"{"success":false,"code":28841002}"#.to_owned()
                    } else if knobs.status_subscription_error.load(Ordering::SeqCst) {
                        r#"{"success":false,"code":28841002,"msg":"subscription expired"}"#
                            .to_owned()
                    } else {
                        let items = knobs.status_body.lock().unwrap().clone();
                        format!(r#"{{"success":true,"result":{items}}}"#)
                    }
                } else if path.contains("/specification") && method == "GET" {
                    counts.specification.fetch_add(1, Ordering::SeqCst);
                    if knobs.spec_429.load(Ordering::SeqCst) {
                        status = 429;
                        if knobs.spec_retry_after.load(Ordering::SeqCst) > 0 {
                            extra_headers.push(("retry-after", "60"));
                        }
                        r#"{"success":false,"code":28841002}"#.to_owned()
                    } else if knobs.spec_subscription_error.load(Ordering::SeqCst) {
                        r#"{"success":false,"code":28841002,"msg":"subscription expired"}"#
                            .to_owned()
                    } else if knobs.spec_permission_error.load(Ordering::SeqCst) {
                        r#"{"success":false,"code":1106,"msg":"permission deny"}"#.to_owned()
                    } else {
                        r#"{"success":true,"result":{"category":"cz","functions":[{"code":"switch_1","type":"Boolean","values":"{}"}],"status":[{"code":"switch_1","type":"Boolean","values":"{}"}]}}"#.to_owned()
                    }
                } else if path.contains("/associated-users/devices")
                    || path.contains("/users/")
                    || path.contains("/cloud/thing/device")
                {
                    counts.inventory.fetch_add(1, Ordering::SeqCst);
                    if let Ok(mut paths) = inventory_paths.lock() {
                        paths.push(path.clone());
                    }
                    if knobs.hold_inventory.load(Ordering::SeqCst) {
                        let _ = entered.send("inventory".into());
                        let _ = inventory_release.acquire().await;
                    }
                    if knobs.inventory_429.load(Ordering::SeqCst) {
                        status = 429;
                        if knobs.inventory_retry_after.load(Ordering::SeqCst) > 0 {
                            extra_headers.push(("retry-after", "60"));
                        }
                        r#"{"success":false,"code":28841002}"#.to_owned()
                    } else if knobs.inventory_subscription_error.load(Ordering::SeqCst) {
                        r#"{"success":false,"code":28841002,"msg":"subscription expired"}"#
                            .to_owned()
                    } else if knobs.inventory_permission_error.load(Ordering::SeqCst) {
                        r#"{"success":false,"code":1106,"msg":"permission deny"}"#.to_owned()
                    } else {
                        let body = knobs.inventory_body.lock().unwrap().clone();
                        format!(r#"{{"success":true,"result":{body}}}"#)
                    }
                } else {
                    counts.other.fetch_add(1, Ordering::SeqCst);
                    r#"{"success":true,"result":{}}"#.to_owned()
                };
                write_response(&mut stream, status, &extra_headers, &body).await;
            });
        }
    });
    MockCloud {
        base_url: format!("http://{address}"),
        counts,
        knobs,
        inventory_paths,
        entered: entered_rx,
        status_release,
        inventory_release,
        command_release,
    }
}

async fn configure(state: &AppState, body: Value) {
    let (status, response, _) = call(
        state,
        Method::POST,
        "/api/v1/tuya/cloud/configure",
        Some(ADMIN),
        Some(body),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{response}");
}

async fn seed_device(state: &AppState, account_revision: i64) -> String {
    let canonical = "d_abcdef0123456789abcdef01".to_owned();
    let db = state.db.lock().await;
    db.execute(
        "INSERT INTO devices(id,name,type,availability,revision,state_json,removed,created_at,updated_at) VALUES(?1,'Manual Plug','light','unknown',0,'{}',0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
        [&canonical],
    )
    .unwrap();
    db.execute(
        "INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES(?1,'tuya_cloud','cloud-manual','',10,'2026-01-01T00:00:00Z')",
        [&canonical],
    )
    .unwrap();
    db.execute(
        "INSERT INTO device_capabilities(device_id,endpoint,capability_id,kind,access,value_type,device_class) VALUES(?1,'','power','property','read_write','boolean','switch')",
        [&canonical],
    )
    .unwrap();
    db.execute(
        "INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES(?1,'','power','tuya_cloud','{\"code\":\"switch_1\"}')",
        [&canonical],
    )
    .unwrap();
    db.execute(
        "INSERT INTO tuya_cloud_devices(id,name,category,product_name,online,status_json,account_revision,updated_at) VALUES('cloud-manual','Manual Plug','cz','p-manual',1,'[]',?1,'2026-01-01T00:00:00Z')",
        [account_revision],
    )
    .unwrap();
    canonical
}

async fn configured_state(mock: &MockCloud, extra: Value) -> (AppState, String) {
    let state = test_state();
    crate::runtime::adapters::set_test_cloud_base(Some(mock.base_url.clone()));
    let mut body = json!({
        "region":"sg","clientId":"client-a","clientSecret":"secret-a","uid":"uid-a","enabled":true,
        "refreshCooldownSeconds":0
    });
    if let (Some(target), Some(extra)) = (body.as_object_mut(), extra.as_object()) {
        for (key, value) in extra {
            target.insert(key.clone(), value.clone());
        }
    }
    configure(&state, body).await;
    let revision = {
        let db = state.db.lock().await;
        crate::registry::cloud_config_revision(&db)
            .unwrap()
            .unwrap()
    };
    let canonical = seed_device(&state, revision).await;
    (state, canonical)
}

fn guard() -> impl Drop {
    struct BaseGuard;
    impl Drop for BaseGuard {
        fn drop(&mut self) {
            crate::runtime::adapters::set_test_cloud_base(None);
        }
    }
    BaseGuard
}

#[tokio::test]
async fn cloud_manual_zero_vendor_requests_on_configure_reads_and_cached_verify() {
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
    assert_eq!(mock.counts.total(), 0);
    let revision = {
        let db = state.db.lock().await;
        crate::registry::cloud_config_revision(&db)
            .unwrap()
            .unwrap()
    };
    let _canonical = seed_device(&state, revision).await;
    for path in [
        "/api/v1/state",
        "/api/v1/tuya/cloud/status",
        "/api/v1/tuya/cloud/devices",
        "/api/v1/tuya/cloud/diagnostics",
        "/api/v1/tuya/cloud/usage",
    ] {
        let (status, body, _) = call(&state, Method::GET, path, Some(ADMIN), None).await;
        assert_eq!(status, StatusCode::OK, "{path}: {body}");
    }
    assert_eq!(mock.counts.total(), 0);
    let (status, _, _) = call(
        &state,
        Method::GET,
        "/api/v1/tuya/cloud/usage",
        Some(READ),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    for (path, token) in [
        ("/api/v1/tuya/cloud/verify", Some(READ)),
        ("/api/v1/tuya/cloud/sync", Some(CONTROL)),
        (
            &format!("/api/v1/tuya/cloud/devices/{_canonical}/refresh"),
            Some(READ),
        ),
        ("/api/v1/tuya/cloud/verify", None),
    ] {
        let (status, _, _) = call(&state, Method::POST, path, token, Some(json!({}))).await;
        assert!(
            status == StatusCode::FORBIDDEN || status == StatusCode::UNAUTHORIZED,
            "{path}: {status}"
        );
    }
    assert_eq!(mock.counts.total(), 0);
    let (status, body, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/verify",
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.total(), 1);
    let (status, _, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/verify",
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(mock.counts.total(), 1);
    // Config change clears cached token/client without issuing traffic itself.
    configure(
        &state,
        json!({"region":"sg","clientId":"a2","clientSecret":"b2","uid":"u2"}),
    )
    .await;
    assert_eq!(mock.counts.total(), 1);
    let (status, _, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/verify",
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 2);
    state.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_manual_sync_counts_cache_and_single_active_scope() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock = start_cloud().await;
    let _base = guard();
    let (state, _canonical) = configured_state(&mock, json!({})).await;
    let (status, first, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/sync",
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.inventory.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.specification.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 0);
    assert_eq!(mock.counts.other.load(Ordering::SeqCst), 0);
    let (status, _, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/sync",
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(mock.counts.inventory.load(Ordering::SeqCst), 2);
    assert_eq!(mock.counts.specification.load(Ordering::SeqCst), 1);
    let (status, refreshed, _) = call(
        &state,
        Method::POST,
        "/api/v1/tuya/cloud/sync",
        Some(ADMIN),
        Some(json!({"refreshSpecifications":true})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{refreshed}");
    assert_eq!(mock.counts.inventory.load(Ordering::SeqCst), 3);
    assert_eq!(mock.counts.specification.load(Ordering::SeqCst), 2);
    state.shutdown_workers().await;

    let mock2 = start_cloud().await;
    let (state2, _) = configured_state(&mock2, json!({})).await;
    mock2.knobs.hold_inventory.store(true, Ordering::SeqCst);
    let state_task = state2.clone();
    let first = tokio::spawn(async move {
        call(
            &state_task,
            Method::POST,
            "/api/v1/tuya/cloud/sync",
            Some(ADMIN),
            Some(json!({})),
        )
        .await
    });
    let mut entered = mock2.entered;
    let _ = tokio::time::timeout(Duration::from_secs(3), entered.recv())
        .await
        .unwrap()
        .unwrap();
    let (status, busy, _) = call(
        &state2,
        Method::POST,
        "/api/v1/tuya/cloud/sync",
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS, "{busy}");
    assert_eq!(busy["errorCode"], "TUYA_CLOUD_OPERATION_IN_PROGRESS");
    assert_eq!(mock2.counts.inventory.load(Ordering::SeqCst), 1);
    mock2.inventory_release.add_permits(1);
    let (status, _, _) = first.await.unwrap();
    assert_eq!(status, StatusCode::OK);
    assert_eq!(mock2.counts.inventory.load(Ordering::SeqCst), 1);
    state2.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_manual_usage_survives_policy_restart_and_clears_token_cache() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock = start_cloud().await;
    let _base = guard();
    let (state, canonical) = configured_state(&mock, json!({})).await;
    let path = format!("/api/v1/tuya/cloud/devices/{canonical}/refresh");
    let (status, first, _) = call(&state, Method::POST, &path, Some(ADMIN), Some(json!({}))).await;
    assert_eq!(status, StatusCode::OK, "{first}");
    assert_eq!(mock.counts.token.load(Ordering::SeqCst), 1);
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 1);
    let mut restarted = state.clone();
    restarted.cloud_policy = Arc::new(crate::runtime::tuya_cloud_policy::CloudPolicy::default());
    for path in [
        "/api/v1/state",
        "/api/v1/tuya/cloud/status",
        "/api/v1/tuya/cloud/usage",
    ] {
        let (status, body, _) = call(&restarted, Method::GET, path, Some(ADMIN), None).await;
        assert_eq!(status, StatusCode::OK, "{path}: {body}");
    }
    assert_eq!(mock.counts.total(), 2, "restart/read must not call vendor");
    let (status, usage, _) = call(
        &restarted,
        Method::GET,
        "/api/v1/tuya/cloud/usage",
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(usage["today"]["attempts"], 2);
    assert_eq!(usage["today"]["byCategory"]["auth"]["attempts"], 1);
    assert_eq!(usage["today"]["byCategory"]["status"]["attempts"], 1);
    assert!(usage["lastRefreshAt"].is_string());
    let (status, _, _) = call(
        &restarted,
        Method::POST,
        &path,
        Some(ADMIN),
        Some(json!({"force":true})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        mock.counts.token.load(Ordering::SeqCst),
        2,
        "restart must clear token cache"
    );
    assert_eq!(mock.counts.status.load(Ordering::SeqCst), 2);
    let (_, usage, _) = call(
        &restarted,
        Method::GET,
        "/api/v1/tuya/cloud/usage",
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(usage["today"]["attempts"], 4);
    state.shutdown_workers().await;
    restarted.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_manual_refresh_in_flight_config_change_cannot_write_old_state() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let mock = start_cloud().await;
    let _base = guard();
    let (state, canonical) = configured_state(&mock, json!({})).await;
    mock.knobs.hold_status.store(true, Ordering::SeqCst);
    let path = format!("/api/v1/tuya/cloud/devices/{canonical}/refresh");
    let state_task = state.clone();
    let path_task = path.clone();
    let refresh = tokio::spawn(async move {
        call(
            &state_task,
            Method::POST,
            &path_task,
            Some(ADMIN),
            Some(json!({"force":true})),
        )
        .await
    });
    let mut entered = mock.entered;
    let _ = tokio::time::timeout(Duration::from_secs(3), entered.recv())
        .await
        .unwrap()
        .unwrap();
    configure(&state, json!({"region":"sg","clientId":"rotated","clientSecret":"new-secret","uid":"u2","refreshCooldownSeconds":0})).await;
    mock.status_release.add_permits(1);
    let (status, body, _) = refresh.await.unwrap();
    assert_eq!(status, StatusCode::CONFLICT, "{body}");
    assert_eq!(body["errorCode"], "TUYA_CLOUD_CONFIG_CHANGED");
    let db = state.db.lock().await;
    let state_json: String = db
        .query_row(
            "SELECT state_json FROM devices WHERE id=?1",
            [&canonical],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state_json, "{}");
    let updated_at: String = db
        .query_row(
            "SELECT updated_at FROM tuya_cloud_devices WHERE id='cloud-manual'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(updated_at, "2026-01-01T00:00:00Z");
    drop(db);
    let (status, usage, _) = call(
        &state,
        Method::GET,
        "/api/v1/tuya/cloud/usage",
        Some(ADMIN),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{usage}");
    assert_eq!(usage["lastRefreshAt"], Value::Null);
    state.shutdown_workers().await;
}

#[path = "cloud_manual/extra.rs"]
mod extra;

#[path = "cloud_manual/j1_j2.rs"]
mod j1_j2;
