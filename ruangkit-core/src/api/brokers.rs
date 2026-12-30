use crate::AppState;
use axum::{
    extract::{OriginalUri, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};

use super::cloud::cloud_configure;
use super::util::{now_iso, problem};

use super::tuya_local::{decode_tuya_local_key, start_tuya_session};
use super::zigbee::{local_mqtt_client, valid_zigbee_base_topic};
pub(crate) async fn configure(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    Json(body): Json<Value>,
) -> Response {
    let broker = body
        .get("brokerUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if broker.is_empty() || !(broker.starts_with("mqtt://") || broker.starts_with("mqtts://")) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Valid MQTT broker URL required"})),
        )
            .into_response();
    }
    let Ok(parsed_broker) = reqwest::Url::parse(broker) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Valid MQTT broker URL required"})),
        )
            .into_response();
    };
    if parsed_broker.host_str().is_none()
        || !matches!(parsed_broker.scheme(), "mqtt" | "mqtts")
        || !parsed_broker.username().is_empty()
        || parsed_broker.password().is_some()
    {
        return (StatusCode::BAD_REQUEST, Json(
            json!({"ok":false,"error":"MQTT broker URL must contain a host and no embedded credentials"}),
        )).into_response();
    }
    let username = body.get("username").and_then(Value::as_str).unwrap_or("");
    let password = body.get("password").and_then(Value::as_str).unwrap_or("");
    let encrypted_username = match state.secrets.encrypt(username) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"ok":false,"error":"Could not protect MQTT credentials"})),
            )
                .into_response()
        }
    };
    let encrypted_password = match state.secrets.encrypt(password) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"ok":false,"error":"Could not protect MQTT credentials"})),
            )
                .into_response()
        }
    };
    let now = now_iso();
    let db = state.db.lock().await;
    let is_zigbee = uri.path().contains("zigbee");
    let topic = body
        .get("baseTopic")
        .and_then(Value::as_str)
        .unwrap_or("zigbee2mqtt");
    if is_zigbee && !valid_zigbee_base_topic(topic) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Invalid or reserved Zigbee base topic"})),
        )
            .into_response();
    }
    let persist_result = if is_zigbee {
        db.execute("INSERT INTO zigbee_config(id,broker_url,username,password,base_topic,updated_at) VALUES('default',?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET username=CASE WHEN excluded.broker_url != zigbee_config.broker_url THEN excluded.username WHEN excluded.username!='' THEN excluded.username ELSE zigbee_config.username END,password=CASE WHEN excluded.broker_url != zigbee_config.broker_url THEN excluded.password WHEN excluded.password!='' THEN excluded.password ELSE zigbee_config.password END,broker_url=excluded.broker_url,base_topic=excluded.base_topic,updated_at=excluded.updated_at",rusqlite::params![broker,encrypted_username,encrypted_password,topic,now])
    } else {
        db.execute("INSERT INTO mqtt_config(id,broker_url,username,password,updated_at) VALUES('default',?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET username=CASE WHEN excluded.broker_url != mqtt_config.broker_url THEN excluded.username WHEN excluded.username!='' THEN excluded.username ELSE mqtt_config.username END,password=CASE WHEN excluded.broker_url != mqtt_config.broker_url THEN excluded.password WHEN excluded.password!='' THEN excluded.password ELSE mqtt_config.password END,broker_url=excluded.broker_url,updated_at=excluded.updated_at",rusqlite::params![broker,encrypted_username,encrypted_password,now])
    };
    if persist_result.is_err() {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({"ok":false,"error":"Could not persist broker configuration"})),
        )
            .into_response();
    }
    drop(db);
    let zigbee_filter = if is_zigbee {
        body.get("baseTopic")
            .and_then(Value::as_str)
            .unwrap_or("zigbee2mqtt")
            .to_owned()
            + "/#"
    } else {
        "#".to_owned()
    };
    if let Err(error) = start_local_telemetry(&state, is_zigbee, &zigbee_filter).await {
        return problem(StatusCode::BAD_GATEWAY, "Broker unavailable", &error, "");
    }
    if is_zigbee {
        Json(
            json!({"ok":true,"zigbeeStatus":{"status":"connecting","brokerUrl":broker,"baseTopic":body.get("baseTopic").and_then(Value::as_str).unwrap_or("zigbee2mqtt")}}),
        ).into_response()
    } else {
        Json(
            json!({"ok":true,"mqttStatus":{"status":"connecting","brokerUrl":broker,"usernameSet":!username.is_empty(),"protocolVersion":5,"messageCount":0,"topicsSeen":[]}}),
        ).into_response()
    }
}

async fn start_local_telemetry(state: &AppState, zigbee: bool, filter: &str) -> Result<(), String> {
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

#[cfg(test)]
pub(crate) fn persist_zigbee_packet(
    db: &rusqlite::Connection,
    base_topic: &str,
    topic: &str,
    payload: &str,
) -> rusqlite::Result<()> {
    let Some(rest) = topic
        .strip_prefix(base_topic)
        .and_then(|rest| rest.strip_prefix('/'))
    else {
        return Ok(());
    };
    let Some(ieee) = rest
        .split('/')
        .next()
        .filter(|device| !device.is_empty() && *device != "bridge")
    else {
        return Ok(());
    };
    let parsed =
        serde_json::from_str::<Value>(payload).unwrap_or_else(|_| json!({"payloadText":payload}));
    let friendly_name = parsed
        .get("friendly_name")
        .and_then(Value::as_str)
        .unwrap_or(ieee)
        .to_owned();
    let model = parsed
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let metrics = parsed.get("values").cloned().unwrap_or(parsed);
    db.execute(
        "INSERT INTO zigbee_devices(ieee_address,friendly_name,online,metrics_json,model,updated_at) VALUES(?1,?2,1,?3,?4,?5) ON CONFLICT(ieee_address) DO UPDATE SET friendly_name=excluded.friendly_name,online=1,metrics_json=excluded.metrics_json,model=CASE WHEN excluded.model!='' THEN excluded.model ELSE zigbee_devices.model END,updated_at=excluded.updated_at",
        rusqlite::params![ieee, friendly_name, metrics.to_string(), model, now_iso()],
    )?;
    Ok(())
}

pub(crate) async fn restore_saved_sessions(state: &AppState) -> Result<(), String> {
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
                let response = cloud_configure(State(state.clone()), Json(body)).await;
                if !response.status().is_success() {
                    state
                        .local_status
                        .lock()
                        .await
                        .insert("cloud-mqtt".into(), "error".into());
                    errors.push(format!(
                        "restore Cloud MQTT session failed with HTTP {}",
                        response.status()
                    ));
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
            decode_tuya_local_key(&key_text)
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

#[cfg(test)]
#[path = "../../test/api/brokers.rs"]
mod tests;
