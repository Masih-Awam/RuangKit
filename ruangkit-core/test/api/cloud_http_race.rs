use super::*;
use rk_application::CommandDispatcher;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, Semaphore};

struct CloudBaseGuard;
impl Drop for CloudBaseGuard {
    fn drop(&mut self) {
        crate::runtime::adapters::set_test_cloud_base(None);
    }
}

struct MockCloud {
    base_url: String,
    command_hits: Arc<AtomicUsize>,
    status_hits: Arc<AtomicUsize>,
    entered: mpsc::UnboundedReceiver<()>,
    release: Arc<Semaphore>,
}

async fn read_http_request(stream: &mut tokio::net::TcpStream) -> Option<(String, String)> {
    let mut buffer = Vec::new();
    let mut header_end;
    loop {
        let mut chunk = [0u8; 4096];
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if let Some(position) = buffer.windows(4).position(|window| window == b"\r\n\r\n") {
            header_end = position + 4;
            let headers = String::from_utf8_lossy(&buffer[..position]);
            let content_length = headers
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    if name.eq_ignore_ascii_case("content-length") {
                        value.trim().parse::<usize>().ok()
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            if buffer.len() >= header_end + content_length {
                break;
            }
        }
    }
    let header_text = String::from_utf8_lossy(&buffer[..header_end]);
    let line = header_text.lines().next()?;
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_owned();
    let path = parts.next()?.to_owned();
    Some((method, path))
}

async fn start_mock_cloud(block_commands: bool, status_body: &'static str) -> MockCloud {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let command_hits = Arc::new(AtomicUsize::new(0));
    let status_hits = Arc::new(AtomicUsize::new(0));
    let (entered_tx, entered_rx) = mpsc::unbounded_channel();
    let release = Arc::new(Semaphore::new(0));
    let commands_task = command_hits.clone();
    let status_task = status_hits.clone();
    let release_task = release.clone();
    let entered_task = entered_tx.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let command_hits = commands_task.clone();
            let status_hits = status_task.clone();
            let release = release_task.clone();
            let entered = entered_task.clone();
            tokio::spawn(async move {
                let Some((method, path)) = read_http_request(&mut stream).await else {
                    return;
                };
                let body = if path.starts_with("/v1.0/token") && method == "GET" {
                    r#"{"success":true,"result":{"access_token":"tok","expire_time":7200}}"#
                        .to_owned()
                } else if path.contains("/commands") && method == "POST" {
                    command_hits.fetch_add(1, Ordering::SeqCst);
                    if block_commands {
                        let _ = entered.send(());
                        let _ = release.acquire().await;
                    }
                    r#"{"success":true,"result":true}"#.to_owned()
                } else if path.contains("/status") && method == "GET" {
                    status_hits.fetch_add(1, Ordering::SeqCst);
                    format!(r#"{{"success":true,"result":{status_body}}}"#)
                } else if path.contains("/specification") && method == "GET" {
                    r#"{"success":true,"result":{"category":"cz","functions":[{"code":"switch_1","type":"Boolean","values":"{}"}],"status":[{"code":"switch_1","type":"Boolean","values":"{}"}]}}"#.to_owned()
                } else if path.contains("/associated-users/devices") && method == "GET" {
                    r#"{"success":true,"result":{"devices":[{"id":"cloud-race","name":"Race Plug","category":"cz","online":true,"product_id":"p-race","status":[{"code":"switch_1","value":true}]}],"has_more":false,"last_row_key":""}}"#.to_owned()
                } else {
                    r#"{"success":true,"result":{}}"#.to_owned()
                };
                let response = format!(
                    "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes()).await;
            });
        }
    });
    MockCloud {
        base_url: format!("http://{address}"),
        command_hits,
        status_hits,
        entered: entered_rx,
        release,
    }
}

async fn seed_cloud_device(state: &AppState, account_revision: i64) -> String {
    let canonical = "d_0123456789abcdef01234567".to_owned();
    let db = state.db.lock().await;
    db.execute(
        "INSERT INTO devices(id,name,type,availability,revision,state_json,removed,created_at,updated_at) VALUES(?1,'Race Plug','light','unknown',0,'{}',0,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')",
        [&canonical],
    )
    .unwrap();
    db.execute(
        "INSERT INTO device_bindings(device_id,adapter,native_id,endpoint,priority,created_at) VALUES(?1,'tuya_cloud','cloud-race','',10,'2026-01-01T00:00:00Z')",
        [&canonical],
    )
    .unwrap();
    db.execute(
        "INSERT INTO device_capabilities(device_id,endpoint,capability_id,kind,access,value_type) VALUES(?1,'','power','property','read_write','boolean')",
        [&canonical],
    )
    .unwrap();
    db.execute(
        "INSERT INTO capability_mappings(device_id,endpoint,capability_id,adapter,mapping_json) VALUES(?1,'','power','tuya_cloud','{\"code\":\"switch_1\"}')",
        [&canonical],
    )
    .unwrap();
    db.execute(
        "INSERT INTO tuya_cloud_devices(id,name,category,product_name,online,status_json,account_revision,updated_at) VALUES('cloud-race','Race Plug','cz','p-race',1,'[]',?1,'2026-01-01T00:00:00Z')",
        [account_revision],
    )
    .unwrap();
    canonical
}

async fn configure_cloud(state: &AppState, client: &str, secret: &str) {
    let (status, body, _) = call(
        state,
        Method::POST,
        "/api/v1/tuya/cloud/configure",
        Some(ADMIN),
        Some(json!({"region":"sg","clientId":client,"clientSecret":secret,"uid":"uid-1","enabled":true})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
}

async fn wait_command_status(state: &AppState, command_id: &str, expected: &str) -> Value {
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

#[tokio::test]
async fn cloud_http_rotation_during_inflight_response_fences_old_command_and_health() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let state = test_state();
    configure_cloud(&state, "client-a", "secret-a").await;
    let revision = {
        let db = state.db.lock().await;
        crate::registry::cloud_config_revision(&db)
            .unwrap()
            .unwrap()
    };
    let canonical = seed_cloud_device(&state, revision).await;
    let mock = start_mock_cloud(true, r#"[{"code":"switch_1","value":true}]"#).await;
    crate::runtime::adapters::set_test_cloud_base(Some(mock.base_url.clone()));
    let _guard = CloudBaseGuard;
    let (status, accepted, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/devices/{canonical}/command"),
        Some(ADMIN),
        Some(json!({"requestId":"race-old","capability":"power","value":true})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{accepted}");
    let command_id = accepted["id"].as_str().unwrap().to_owned();
    let mut entered = mock.entered;
    tokio::time::timeout(Duration::from_secs(3), entered.recv())
        .await
        .expect("command reached mock Cloud HTTP")
        .expect("mock command signal");
    configure_cloud(&state, "client-b", "secret-b").await;
    mock.release.add_permits(1);
    let terminal = wait_command_status(&state, &command_id, "unknown").await;
    assert_eq!(terminal["errorCode"], "TUYA_CLOUD_CONFIG_CHANGED");
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(mock.command_hits.load(Ordering::SeqCst), 1);
    assert_eq!(mock.status_hits.load(Ordering::SeqCst), 0);
    let db = state.db.lock().await;
    let (client_id, config_revision, last_status): (String, i64, String) = db
        .query_row(
            "SELECT client_id,config_revision,last_command_status FROM tuya_cloud_config WHERE id='default'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(client_id, "client-b");
    assert_eq!(config_revision, revision + 1);
    assert_eq!(last_status, "");
    let state_json: String = db
        .query_row(
            "SELECT state_json FROM devices WHERE id=?1",
            [&canonical],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(state_json, "{}");
    let evidence: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM device_capability_observations WHERE device_id=?1",
            [&canonical],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(evidence, 0);
    drop(db);
    state.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_http_fresh_current_revision_confirms_only_on_explicit_refresh_and_missing_receipt_never_fetches(
) {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let state = test_state();
    configure_cloud(&state, "client-a", "secret-a").await;
    let revision = {
        let db = state.db.lock().await;
        crate::registry::cloud_config_revision(&db)
            .unwrap()
            .unwrap()
    };
    let canonical = seed_cloud_device(&state, revision).await;
    let mock = start_mock_cloud(false, r#"[{"code":"switch_1","value":true}]"#).await;
    crate::runtime::adapters::set_test_cloud_base(Some(mock.base_url.clone()));
    let _guard = CloudBaseGuard;
    // Missing persisted dispatch receipt/revision cannot trigger a status query.
    let legacy = {
        let db = state.db.lock().await;
        let command = crate::registry::insert_command(
            &db,
            &canonical,
            "admin",
            "legacy-missing-rev",
            "power",
            "",
            &json!(true),
            3600,
            None,
        )
        .unwrap();
        crate::registry::update_command_outcome(
            &db,
            &command.id,
            crate::domain::CommandStatus::Dispatched,
            None,
            None,
            None,
            None,
            None,
            Some("2026-01-01T00:00:00.000Z"),
            None,
            None,
        )
        .unwrap();
        command.id
    };
    let binding = rk_application::DispatchBinding {
        adapter: "tuya_cloud".into(),
        native_id: "cloud-race".into(),
        mapping: json!({"code": "switch_1"}),
    };
    CommandDispatcher::confirm(&state, &legacy, &canonical, &binding).await;
    assert_eq!(mock.status_hits.load(Ordering::SeqCst), 0);
    let legacy_status = {
        let db = state.db.lock().await;
        crate::registry::get_command(&db, &legacy)
            .unwrap()
            .unwrap()
            .status
    };
    assert_eq!(legacy_status, crate::domain::CommandStatus::Dispatched);
    // A fresh HTTP command on the active revision confirms only itself.
    let (status, accepted, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/devices/{canonical}/command"),
        Some(ADMIN),
        Some(json!({"requestId":"fresh-current","capability":"power","value":true})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{accepted}");
    let command_id = accepted["id"].as_str().unwrap().to_owned();
    let dispatched = wait_command_status(&state, &command_id, "dispatched").await;
    assert_eq!(dispatched["status"], "dispatched");
    tokio::time::sleep(Duration::from_millis(80)).await;
    assert_eq!(mock.command_hits.load(Ordering::SeqCst), 1);
    assert_eq!(mock.status_hits.load(Ordering::SeqCst), 0);
    let (refresh_status, refresh_body, _) = call(
        &state,
        Method::POST,
        &format!("/api/v1/tuya/cloud/devices/{canonical}/refresh"),
        Some(ADMIN),
        Some(json!({})),
    )
    .await;
    assert_eq!(refresh_status, StatusCode::OK, "{refresh_body}");
    assert_eq!(refresh_body["vendorRequestMade"], true);
    let terminal = wait_command_status(&state, &command_id, "confirmed").await;
    assert_eq!(terminal["status"], "confirmed");
    assert_eq!(mock.command_hits.load(Ordering::SeqCst), 1);
    assert_eq!(mock.status_hits.load(Ordering::SeqCst), 1);
    let legacy_after = {
        let db = state.db.lock().await;
        crate::registry::get_command(&db, &legacy)
            .unwrap()
            .unwrap()
            .status
    };
    assert_eq!(legacy_after, crate::domain::CommandStatus::Dispatched);
    state.shutdown_workers().await;
}

#[tokio::test]
async fn cloud_raw_http_rotation_during_inflight_response_cannot_overwrite_new_health() {
    let _serial = CLOUD_TEST_LOCK.lock().await;
    let state = test_state();
    configure_cloud(&state, "client-a", "secret-a").await;
    let revision = {
        let db = state.db.lock().await;
        crate::registry::cloud_config_revision(&db)
            .unwrap()
            .unwrap()
    };
    let _canonical = seed_cloud_device(&state, revision).await;
    let mock = start_mock_cloud(true, r#"[{"code":"switch_1","value":true}]"#).await;
    crate::runtime::adapters::set_test_cloud_base(Some(mock.base_url.clone()));
    let _guard = CloudBaseGuard;
    let state_task = state.clone();
    let raw_task = tokio::spawn(async move {
        call(
            &state_task,
            Method::POST,
            "/api/v1/tuya/cloud/command",
            Some(ADMIN),
            Some(json!({"deviceId":"cloud-race","commands":[{"code":"switch_1","value":true}]})),
        )
        .await
    });
    let mut entered = mock.entered;
    tokio::time::timeout(Duration::from_secs(3), entered.recv())
        .await
        .expect("raw command reached mock Cloud HTTP")
        .expect("mock command signal");
    configure_cloud(&state, "client-b", "secret-b").await;
    mock.release.add_permits(1);
    let (status, body, _) = raw_task.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(mock.command_hits.load(Ordering::SeqCst), 1);
    let db = state.db.lock().await;
    let (client_id, last_status): (String, String) = db
        .query_row(
            "SELECT client_id,last_command_status FROM tuya_cloud_config WHERE id='default'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(client_id, "client-b");
    assert_eq!(last_status, "");
    drop(db);
    state.shutdown_workers().await;
}
