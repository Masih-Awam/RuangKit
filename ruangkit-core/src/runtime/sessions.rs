//! Runtime session lifecycle: local MQTT/Zigbee telemetry subscriptions,
//! Cloud MQTT restore callback wiring, and Tuya Local polling sessions.

use crate::runtime::adapters::local_mqtt_client;
use crate::AppState;
use rusqlite::OptionalExtension;
use serde_json::{json, Value};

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
    let devices = {
        let db = state.db.lock().await;
        let mut stmt = db
            .prepare(
                "SELECT device_id,local_key,ip,version FROM tuya_local_devices WHERE online!=0",
            )
            .map_err(|error| format!("prepare Tuya session restore: {error}"))?;
        let mapped = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        });
        let restored = mapped
            .map_err(|error| format!("read Tuya session restore: {error}"))?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("decode Tuya session restore: {error}"))?;
        restored
    };
    for (device_id, encrypted_key, ip, version) in devices {
        let restored = (|| -> Result<[u8; 16], String> {
            let key_text = state
                .secrets
                .decrypt(&encrypted_key)
                .map_err(|_| format!("decrypt saved Tuya key for {device_id}"))?;
            crate::tuya_local::parse_version(&version)
                .map_err(|error| format!("invalid saved Tuya version for {device_id}: {error}"))?;
            crate::tuya_local::decode_local_key(&key_text)
                .ok_or_else(|| format!("invalid saved Tuya key for {device_id}"))
        })();
        match restored {
            Ok(key) => {
                let version = crate::tuya_local::parse_version(&version)
                    .expect("saved Tuya version was validated");
                start_tuya_session(state, device_id, ip, key, version).await;
            }
            Err(error) => {
                state
                    .local_status
                    .lock()
                    .await
                    .insert(format!("tuya-local:{device_id}"), "error".into());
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

pub(crate) async fn start_tuya_session(
    state: &AppState,
    device_id: String,
    ip: String,
    local_key: [u8; 16],
    version: crate::tuya::TuyaProtocolVersion,
) {
    let stop = tokio_util::sync::CancellationToken::new();
    if let Some(previous) = state
        .tuya_sessions
        .lock()
        .await
        .insert(device_id.clone(), stop.clone())
    {
        previous.cancel();
    }
    let telemetry = state.telemetry.clone();
    tokio::spawn(async move {
        let mut key = local_key;
        loop {
            tokio::select! {
                _ = stop.cancelled() => break,
                _ = tokio::time::sleep(std::time::Duration::from_secs(15)) => {
                    if let Ok(dps) = crate::tuya_local::query_dps(&ip, key, version).await {
                        if let Some(sender) = telemetry.lock().await.clone() {
                            let packet = json!({"kind":"tuya_local","deviceId":device_id,"dps":dps,"online":true,"receivedAtIso":now_iso()});
                            let _ = sender.try_send(format!("tuya_local:::{}:", device_id), packet);
                        }
                    }
                }
            }
        }
        use zeroize::Zeroize;
        key.zeroize();
    });
}
