//! Runtime session lifecycle: local MQTT/Zigbee telemetry subscriptions,
//! Cloud MQTT restore callback wiring, and Tuya Local polling sessions.

use crate::runtime::adapters::local_mqtt_client;
use crate::AppState;
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::time::Duration;

fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub(crate) async fn start_local_telemetry(
    state: &AppState,
    zigbee: bool,
    filter: &str,
) -> Result<(), String> {
    let status_key = if zigbee { "zigbee" } else { "mqtt" };
    state
        .local_status
        .lock()
        .await
        .insert(status_key.to_owned(), "connecting".into());
    let table = if zigbee {
        "zigbee_config"
    } else {
        "mqtt_config"
    };
    let row = {
        let db = state.db.lock().await;
        db.query_row(
            &format!("SELECT broker_url,username,password FROM {table} WHERE id='default'"),
            [],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("read local MQTT configuration: {error}"))?
    };
    let Some((url, encrypted_user, encrypted_password)) = row else {
        state
            .local_status
            .lock()
            .await
            .insert(status_key.to_owned(), "error".into());
        return Err("local MQTT configuration is missing".into());
    };
    let username = state
        .secrets
        .decrypt(&encrypted_user)
        .map_err(|_| "cannot decrypt local MQTT username")?;
    let password = state
        .secrets
        .decrypt(&encrypted_password)
        .map_err(|_| "cannot decrypt local MQTT password")?;
    let parsed = reqwest::Url::parse(&url).map_err(|_| "invalid local MQTT broker URL")?;
    let Some(host) = parsed.host_str() else {
        state
            .local_status
            .lock()
            .await
            .insert(status_key.to_owned(), "error".into());
        return Err("local MQTT broker URL has no host".into());
    };
    let (Some(port), tls) = (
        parsed.port().or_else(|| match parsed.scheme() {
            "mqtt" => Some(1883),
            "mqtts" => Some(8883),
            _ => None,
        }),
        parsed.scheme() == "mqtts",
    ) else {
        state
            .local_status
            .lock()
            .await
            .insert(status_key.to_owned(), "error".into());
        return Err("local MQTT broker URL must use mqtt:// or mqtts://".into());
    };
    let settings = crate::mqtt::BrokerSettings {
        host: host.to_owned(),
        port,
        tls,
        websocket_path: None,
        client_id: format!("ruangkit-sub-{}", uuid::Uuid::new_v4()),
    };
    let (client, mut event_loop) = local_mqtt_client(&settings, &username, &password);
    let stop = tokio_util::sync::CancellationToken::new();
    if let Some(previous) = state
        .local_mqtt_stop
        .lock()
        .await
        .insert(status_key.to_owned(), stop.clone())
    {
        previous.cancel();
    }
    let telemetry = state.telemetry.clone();
    let status = state.local_status.clone();
    let database = state.db.clone();
    let events = state.events.clone();
    let core_id = state.core_id.clone();
    let status_key = status_key.to_owned();
    let filter = filter.to_owned();
    let base_topic = filter.trim_end_matches("/#").to_owned();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = stop.cancelled() => break,
                event = event_loop.poll() => match event {
                    Ok(rumqttc::Event::Incoming(rumqttc::Incoming::ConnAck(_))) => {
                        if client.subscribe(filter.clone(), rumqttc::QoS::AtMostOnce).await.is_err() {
                            status.lock().await.insert(status_key.clone(), "error".into());
                            break;
                        }
                        status.lock().await.insert(status_key.clone(), "connected".into());
                    }
                    Ok(rumqttc::Event::Incoming(rumqttc::Incoming::Publish(packet))) => {
                        if packet.payload.len() > 64 * 1024 { continue; }
                        let topic = packet.topic;
                        let kind = if zigbee { "zigbee" } else { "mqtt" };
                        let payload_text = String::from_utf8_lossy(&packet.payload).to_string();
                        let device_id = topic.rsplit('/').next().unwrap_or("").to_owned();
                        let item = json!({"kind":kind,"topic":topic,"payloadText":payload_text,"deviceId":device_id,"receivedAtIso":now_iso()});
                        let safe_log = format!("topic={topic} payloadBytes={}", packet.payload.len());
                        let (persisted, canonical_events) = {
                            let db = database.lock().await;
                            let persisted = insert_core_log(&db, kind, &device_id, &safe_log);
                            let mut canonical_events = Vec::new();
                            if persisted.is_ok() {
                                if zigbee {
                                    if let Ok(events) = crate::registry::update_zigbee_metrics(
                                        &db,
                                        &core_id,
                                        &base_topic,
                                        &topic,
                                        &payload_text,
                                    ) {
                                        canonical_events.extend(events);
                                    }
                                } else if let Ok(events) =
                                    crate::registry::handle_generic_mqtt_state(
                                        &db,
                                        &core_id,
                                        &topic,
                                        &packet.payload,
                                    )
                                {
                                    canonical_events.extend(events);
                                }
                            }
                            (persisted, canonical_events)
                        };
                        if persisted.is_err() {
                            status.lock().await.insert(status_key.clone(), "error".into());
                            break;
                        }
                        for event in canonical_events {
                            let _ = events.send(event);
                        }
                        if let Some(sender) = telemetry.lock().await.clone() {
                            let key = format!("{kind}:{topic}:{device_id}:");
                            let _ = sender.try_send(key, item);
                        }
                    }
                    Ok(_) => {},
                    Err(_) => {
                        status.lock().await.insert(status_key.clone(), "disconnected".into());
                        tokio::select! { _ = stop.cancelled() => break, _ = tokio::time::sleep(std::time::Duration::from_secs(1)) => {} }
                    }
                }
            }
        }
        let _ = client.disconnect().await;
        status
            .lock()
            .await
            .insert(status_key, "disconnected".into());
    });
    Ok(())
}

pub(crate) fn insert_core_log(
    db: &rusqlite::Connection,
    module: &str,
    device_id: &str,
    message: &str,
) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO core_logs(id,timestamp,level,module,device_id,message,traceparent) VALUES(?1,?2,'info',?3,?4,?5,'')",
        rusqlite::params![uuid::Uuid::new_v4().to_string(), now_iso(), module, device_id, message.chars().take(2048).collect::<String>()],
    )?;
    Ok(())
}

pub(crate) async fn restore_saved_sessions<F, Fut>(
    state: &AppState,
    configure_cloud: F,
) -> Result<(), String>
where
    F: FnOnce(AppState, Value) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let mut errors: Vec<String> = Vec::new();
    let (mqtt_configured, zigbee_base, cloud) = {
        let db = state.db.lock().await;
        let mqtt = db
            .query_row(
                "SELECT broker_url FROM mqtt_config WHERE id='default'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|error| format!("read local MQTT session: {error}"))?;
        let zigbee = db
            .query_row(
                "SELECT broker_url,base_topic FROM zigbee_config WHERE id='default'",
                [],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(|error| format!("read Zigbee MQTT session: {error}"))?;
        let cloud = db.query_row("SELECT broker_url,username,password,core_key,coalesce_ms FROM cloud_mqtt_config WHERE id='default'", [], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?,row.get::<_,String>(3)?,row.get::<_,i64>(4)?))).optional().map_err(|error| format!("read Cloud MQTT session: {error}"))?;
        (mqtt, zigbee, cloud)
    };
    if mqtt_configured
        .as_deref()
        .is_some_and(|url| !url.is_empty())
    {
        if let Err(error) = start_local_telemetry(state, false, "#").await {
            state
                .local_status
                .lock()
                .await
                .insert("mqtt".into(), "error".into());
            errors.push(error);
        }
    }
    if let Some((url, base)) = zigbee_base.filter(|(url, _)| !url.is_empty()) {
        let _ = url;
        if let Err(error) = start_local_telemetry(state, true, &format!("{base}/#")).await {
            state
                .local_status
                .lock()
                .await
                .insert("zigbee".into(), "error".into());
            errors.push(error);
        }
    }
    if let Some((broker, username, password, stored_key, coalesce)) =
        cloud.filter(|(url, ..)| !url.is_empty())
    {
        let restored = (|| -> Result<serde_json::Value, String> {
            let username = state
                .secrets
                .decrypt(&username)
                .map_err(|_| "decrypt saved Cloud MQTT username".to_owned())?;
            let password = state
                .secrets
                .decrypt(&password)
                .map_err(|_| "decrypt saved Cloud MQTT password".to_owned())?;
            let key = state
                .secrets
                .decrypt(&stored_key)
                .map_err(|_| "decrypt saved Cloud MQTT core key".to_owned())?;
            Ok(
                json!({"brokerUrl":broker,"username":username,"password":password,"coreKey":key,"coalesceMs":coalesce}),
            )
        })();
        match restored {
            Ok(body) => {
                if let Err(error) = configure_cloud(state.clone(), body).await {
                    state
                        .local_status
                        .lock()
                        .await
                        .insert("cloud-mqtt".into(), "error".into());
                    errors.push(error);
                }
            }
            Err(error) => {
                state
                    .local_status
                    .lock()
                    .await
                    .insert("cloud-mqtt".into(), "error".into());
                errors.push(error);
            }
        }
    }
    let sessions = {
        let db = state.db.lock().await;
        crate::registry::list_enabled_local_sessions(&db)
            .map_err(|error| format!("read Tuya Local restore sessions: {error}"))?
    };
    for record in sessions {
        let restored = (|| -> Result<[u8; 16], String> {
            let key_text = state
                .secrets
                .decrypt(&record.encrypted_key)
                .map_err(|_| format!("decrypt saved Tuya key for {}", record.device_id))?;
            let _ = crate::tuya_local::parse_version(&record.version).map_err(|error| {
                format!(
                    "invalid saved Tuya version for {}: {error}",
                    record.device_id
                )
            })?;
            crate::tuya_local::decode_local_key(&key_text)
                .ok_or_else(|| format!("invalid saved Tuya key for {}", record.device_id))
        })();
        match restored {
            Ok(key) => {
                let version = crate::tuya_local::parse_version(&record.version)
                    .expect("saved Tuya version was validated");
                if let Err(error) =
                    start_tuya_session(state, record.device_id, record.ip, key, version).await
                {
                    errors.push(error);
                }
            }
            Err(error) => {
                if let Ok(db) = state.db.try_lock() {
                    let _ = crate::registry::update_local_connection_state(
                        &db,
                        &record.device_id,
                        "config_error",
                        Some(false),
                        false,
                        Some("TUYA_LOCAL_KEY_INVALID"),
                    );
                }
                errors.push(error);
            }
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

pub(crate) fn tuya_test_seams() -> (bool, u16) {
    let allow_loopback = cfg!(test)
        || std::env::var("RUANGKIT_TUYA_ALLOW_LOOPBACK_TEST")
            .ok()
            .as_deref()
            == Some("1");
    let port = if allow_loopback {
        std::env::var("RUANGKIT_TUYA_TEST_PORT")
            .ok()
            .and_then(|value| value.parse::<u16>().ok())
            .filter(|port| *port > 0)
            .unwrap_or(6668)
    } else {
        6668
    };
    (allow_loopback, port)
}

/// Serialized lifecycle guard for one Local device. Holding this guard prevents
/// a competing connect/rotate/disconnect/remove/shutdown and cancels/waits for
/// an active IR study session before any lifecycle mutation starts.
pub(crate) struct TuyaLifecycleGuard {
    _lock: tokio::sync::OwnedMutexGuard<()>,
    _lease: crate::runtime::operations::OperationLease,
}

pub(crate) async fn acquire_tuya_lifecycle(
    state: &AppState,
    native_id: &str,
) -> Result<TuyaLifecycleGuard, String> {
    let lock = state
        .command_locks
        .lock_for(&format!("tuya-lifecycle:{native_id}"))
        .lock_owned()
        .await;
    let arbiter_key = {
        let db = state.db.lock().await;
        crate::runtime::tuya_observation::canonical_for_native(
            &db,
            crate::registry::ADAPTER_TUYA_LOCAL,
            native_id,
        )?
        .unwrap_or_else(|| format!("tuya-local:{native_id}"))
    };
    let lease = crate::runtime::operations::acquire_lifecycle(
        &state.device_arbiter,
        &arbiter_key,
        Duration::from_secs(12),
    )
    .await
    .map_err(|busy| busy.code().to_owned())?;
    Ok(TuyaLifecycleGuard {
        _lock: lock,
        _lease: lease,
    })
}

/// Replace the single owner for an enrolled Local device. Callers already
/// holding a lifecycle guard for the same native id use the `_locked` variant.
pub(crate) async fn start_tuya_session(
    state: &AppState,
    device_id: String,
    ip: String,
    local_key: [u8; 16],
    version: crate::tuya::TuyaProtocolVersion,
) -> Result<(), String> {
    let _guard = acquire_tuya_lifecycle(state, &device_id).await?;
    start_tuya_session_locked(state, device_id, ip, local_key, version).await
}

/// Start/replace the session while the caller owns `acquire_tuya_lifecycle`.
pub(crate) async fn start_tuya_session_locked(
    state: &AppState,
    device_id: String,
    ip: String,
    local_key: [u8; 16],
    version: crate::tuya::TuyaProtocolVersion,
) -> Result<(), String> {
    stop_tuya_session_locked(state, &device_id).await;
    let (allow_loopback_test, port) = tuya_test_seams();
    let mut config =
        crate::tuya_session::SessionConfig::new(device_id.clone(), ip, local_key, version);
    config.port = port;
    config.allow_loopback_test = allow_loopback_test;
    match crate::tuya_session::LocalSession::spawn(config) {
        Ok(handle) => {
            let events = handle.subscribe();
            let instance_id = handle.instance_id();
            state
                .tuya_sessions
                .lock()
                .await
                .insert(device_id.clone(), handle);
            let state_clone = state.clone();
            let bridge_id = device_id.clone();
            let bridge = tokio::spawn(async move {
                bridge_tuya_session(state_clone, bridge_id, instance_id, events).await;
            });
            state.tuya_bridges.lock().await.insert(device_id, bridge);
            Ok(())
        }
        Err(error) => {
            let db = state.db.lock().await;
            let _ = crate::registry::update_local_connection_state(
                &db,
                &device_id,
                "config_error",
                Some(false),
                false,
                Some(error.code_str()),
            );
            Err(error.code_str().to_owned())
        }
    }
}

pub(crate) async fn stop_tuya_session_locked(state: &AppState, device_id: &str) -> bool {
    let handle = state.tuya_sessions.lock().await.remove(device_id);
    let bridge = state.tuya_bridges.lock().await.remove(device_id);
    if let Some(handle) = handle {
        handle.shutdown().await;
        if let Some(bridge) = bridge {
            let _ = bridge.await;
        }
        true
    } else {
        if let Some(bridge) = bridge {
            bridge.abort();
        }
        false
    }
}

async fn bridge_tuya_session(
    state: AppState,
    native_id: String,
    instance_id: u64,
    mut events: tokio::sync::broadcast::Receiver<crate::tuya_session::SessionEvent>,
) {
    use crate::runtime::tuya_observation::{
        filter_local_dps, local_ir_profile_locked, observe_local_availability_locked,
        observe_local_dps_locked,
    };
    use crate::tuya_session::{SessionEventKind, SessionEventSource, SessionState};
    loop {
        let event = match events.recv().await {
            Ok(event) => event,
            Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                let db = state.db.lock().await;
                let _ = insert_core_log(
                    &db,
                    "tuya_local",
                    &native_id,
                    &format!("session event stream lagged; skipped {skipped} updates"),
                );
                continue;
            }
            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
        };
        // Ignore any event from a session generation that has already been
        // replaced or removed. This prevents an old task from updating state
        // for a newer session owner.
        let active = state.tuya_sessions.lock().await.get(&native_id).cloned();
        let Some(active) = active.filter(|item| item.instance_id() == instance_id) else {
            break;
        };
        match event.kind {
            SessionEventKind::Liveness => {
                if active.status().generation != event.generation {
                    continue;
                }
                let mut canonical = Vec::new();
                {
                    let db = state.db.lock().await;
                    if let Ok(list) = observe_local_availability_locked(
                        &db,
                        &state.core_id,
                        &native_id,
                        crate::domain::Availability::Online,
                        &event.timestamp,
                        Some(event.generation),
                        "heartbeat_liveness",
                    ) {
                        canonical.extend(list);
                    }
                }
                for event in canonical {
                    let _ = state.events.send(event);
                }
            }
            SessionEventKind::SendBoundary { .. } => {}
            SessionEventKind::State(status) => {
                let online = match status.state {
                    SessionState::Ready => Some(true),
                    SessionState::Reconnecting
                    | SessionState::AuthError
                    | SessionState::ConfigError
                    | SessionState::Disconnected
                    | SessionState::Stopped => Some(false),
                    _ => None,
                };
                let success = status.state == SessionState::Ready;
                let state_text = status.state.as_str();
                let error_code = status.last_error_code.clone();
                let mut canonical = Vec::new();
                {
                    let db = state.db.lock().await;
                    let _ = crate::registry::update_local_connection_state(
                        &db,
                        &native_id,
                        state_text,
                        online,
                        success,
                        error_code.as_deref(),
                    );
                    if let Some(is_online) = online {
                        let availability = if is_online {
                            crate::domain::Availability::Online
                        } else {
                            crate::domain::Availability::Offline
                        };
                        if let Ok(list) = observe_local_availability_locked(
                            &db,
                            &state.core_id,
                            &native_id,
                            availability,
                            &event.timestamp,
                            Some(event.generation),
                            "session_state",
                        ) {
                            canonical.extend(list);
                        }
                    }
                }
                state
                    .local_status
                    .lock()
                    .await
                    .insert(format!("tuya-local:{native_id}"), state_text.to_owned());
                for event in canonical {
                    let _ = state.events.send(event);
                }
                if status.state == SessionState::Stopped {
                    break;
                }
            }
            SessionEventKind::Dps(dps) => {
                let Some(dps) = dps.as_object().cloned() else {
                    continue;
                };
                // Only the active generation's actual protocol frames can
                // contribute evidence; old-generation events are discarded.
                if active.status().generation != event.generation {
                    continue;
                }
                let source = match event.source {
                    SessionEventSource::UnsolicitedStatus => "unsolicited_status",
                    SessionEventSource::QueryResponse => "query_response",
                    SessionEventSource::Session => "session",
                };
                let mut canonical = Vec::new();
                let filtered;
                {
                    let db = state.db.lock().await;
                    let ir_profile = local_ir_profile_locked(&db, &native_id);
                    filtered = filter_local_dps(&ir_profile, &dps);
                    if let Ok(list) = observe_local_dps_locked(
                        &db,
                        &state.core_id,
                        &native_id,
                        &dps,
                        Some(event.generation),
                        Some(event.sequence),
                        source,
                        &event.timestamp,
                    ) {
                        canonical.extend(list);
                    }
                }
                if !filtered.is_empty() {
                    if let Some(sender) = state.telemetry.lock().await.clone() {
                        let packet = json!({
                            "kind":"tuya_local",
                            "deviceId":native_id,
                            "dps":Value::Object(filtered),
                            "online":true,
                            "generation":event.generation,
                            "source":source,
                            "receivedAtIso":event.timestamp,
                        });
                        let _ = sender.try_send(format!("tuya_local:::{}:", native_id), packet);
                    }
                }
                for event in canonical {
                    let _ = state.events.send(event);
                }
            }
        }
    }
}
