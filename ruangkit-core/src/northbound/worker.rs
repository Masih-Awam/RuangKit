use super::commands::{
    ack_payload, handle_generic_set, handle_ha_set, load_ha_entities_for_device,
};
use super::*;

struct DeviceSnapshot {
    view: DeviceView,
    state: DeviceStateView,
    capabilities: Vec<(String, crate::domain::Capability)>,
    ha_export: Option<bool>,
}

async fn load_snapshots(state: &AppState) -> Result<Vec<DeviceSnapshot>, String> {
    let db = state.db.lock().await;
    let mut statement = db
        .prepare("SELECT id FROM devices WHERE removed=0 ORDER BY id LIMIT ?1")
        .map_err(|error| error.to_string())?;
    let ids = statement
        .query_map([MAX_SNAPSHOT_DEVICES as i64], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    let mut snapshots = Vec::new();
    for id in ids {
        let Some(view) = registry::device_view(&db, &state.core_id, &id)? else {
            continue;
        };
        let Some(state_view) = registry::device_state_view(&db, &state.core_id, &id)? else {
            continue;
        };
        let capabilities = registry::load_capabilities(&db, &id)?;
        let ha_export = registry::ha_export_override(&db, &id)?;
        snapshots.push(DeviceSnapshot {
            view,
            state: state_view,
            capabilities,
            ha_export,
        });
    }
    Ok(snapshots)
}

fn generic_availability_payload(availability: Availability) -> &'static str {
    match availability {
        Availability::Online => "online",
        Availability::Offline | Availability::Stale | Availability::Unknown => "offline",
    }
}

fn info_payload(core_id: &str, view: &DeviceView) -> Value {
    json!({
        "schemaVersion": 1,
        "coreId": core_id,
        "id": view.id,
        "name": view.name,
        "adapter": view.adapter,
        "type": view.device_type,
        "manufacturer": view.manufacturer,
        "model": view.model,
        "capabilities": view.capabilities,
        "availability": view.availability,
    })
}

async fn publish_retained_bytes(
    client: &AsyncClient,
    topic: &str,
    payload: Vec<u8>,
    dropped: &mut u64,
) -> bool {
    if topic.len() > 255 || payload.len() > MAX_PAYLOAD_BYTES {
        *dropped += 1;
        return false;
    }
    match client.publish(topic, QoS::AtLeastOnce, true, payload).await {
        Ok(()) => true,
        Err(_) => {
            *dropped += 1;
            false
        }
    }
}

async fn publish_snapshot(
    state: &AppState,
    client: &AsyncClient,
    base: &str,
    ha: &HaConfig,
    dropped: &mut u64,
) {
    let snapshots = match load_snapshots(state).await {
        Ok(snapshots) => snapshots,
        Err(_) => return,
    };
    for snapshot in &snapshots {
        let device_id = &snapshot.view.id;
        let info = info_payload(&state.core_id, &snapshot.view);
        let _ = publish_retained_bytes(
            client,
            &format!("{base}/devices/{device_id}/info"),
            info.to_string().into_bytes(),
            dropped,
        )
        .await;
        let _ = publish_retained_bytes(
            client,
            &format!("{base}/devices/{device_id}/state"),
            serde_json::to_vec(&snapshot.state).unwrap_or_default(),
            dropped,
        )
        .await;
        let _ = publish_retained_bytes(
            client,
            &format!("{base}/devices/{device_id}/availability"),
            generic_availability_payload(snapshot.state.availability)
                .as_bytes()
                .to_vec(),
            dropped,
        )
        .await;
    }
    let _ = ha;
}

async fn publish_ha_state_for_snapshot(
    client: &AsyncClient,
    base: &str,
    core_id: &str,
    ha: &HaConfig,
    snapshot: &DeviceSnapshot,
    dropped: &mut u64,
) {
    let entities = home_assistant::build_entities_for_device(
        base,
        core_id,
        &ha.discovery_prefix,
        &snapshot.view,
        snapshot.ha_export,
        ha.export_zigbee,
        &snapshot.capabilities,
    );
    for entity in &entities {
        if entity.component == "event" {
            continue;
        }
        if let Some(payload) = home_assistant::state_payload(entity, &snapshot.state.state) {
            let _ = publish_retained_bytes(client, &entity.state_topic, payload, dropped).await;
        }
    }
}

/// Synchronize retained HA discovery and state topics with the current device
/// registry. Removes stale owned topics via empty retained publishes and
/// updates the persisted manifest. When HA is disabled, all owned topics are
/// cleared.
async fn sync_ha_discovery(
    state: &AppState,
    client: &AsyncClient,
    base: &str,
    ha: &HaConfig,
    dropped: &mut u64,
) {
    let snapshots = match load_snapshots(state).await {
        Ok(snapshots) => snapshots,
        Err(_) => return,
    };
    let mut desired: BTreeMap<String, (Vec<u8>, String, String, bool)> = BTreeMap::new();
    // (payload, entity_key, device_id, retained_state)
    let mut entities_by_key: HashMap<String, HaEntity> = HashMap::new();
    if ha.enabled {
        for snapshot in &snapshots {
            let entities = home_assistant::build_entities_for_device(
                base,
                &state.core_id,
                &ha.discovery_prefix,
                &snapshot.view,
                snapshot.ha_export,
                ha.export_zigbee,
                &snapshot.capabilities,
            );
            for entity in entities {
                let key = entity.entity_key();
                let config_payload = entity.config.to_string().into_bytes();
                desired.insert(
                    entity.config_topic.clone(),
                    (config_payload, key.clone(), snapshot.view.id.clone(), false),
                );
                if (entity.component != "event" && entity.command_topic.is_some())
                    || matches!(entity.component.as_str(), "sensor" | "binary_sensor")
                {
                    desired.insert(
                        entity.state_topic.clone(),
                        (
                            Vec::new(),
                            format!("state:{key}"),
                            snapshot.view.id.clone(),
                            true,
                        ),
                    );
                }
                entities_by_key.insert(key, entity);
            }
        }
    }
    let manifest: Vec<(String, String, String)> = {
        let db = state.db.lock().await;
        let mut statement = match db
            .prepare("SELECT topic,entity_key,device_id FROM ha_discovery_manifest ORDER BY topic")
        {
            Ok(statement) => statement,
            Err(_) => return,
        };
        let rows = statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        });
        match rows {
            Ok(rows) => rows
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap_or_default(),
            Err(_) => return,
        }
    };
    for (topic, _entity_key, _device_id) in &manifest {
        if desired.contains_key(topic) {
            continue;
        }
        if publish_retained_bytes(client, topic, Vec::new(), dropped).await {
            let db = state.db.lock().await;
            let _ = db.execute("DELETE FROM ha_discovery_manifest WHERE topic=?1", [topic]);
        }
    }
    for (topic, (payload, entity_key, device_id, _is_state)) in &desired {
        if payload.is_empty() {
            continue;
        }
        if publish_retained_bytes(client, topic, payload.clone(), dropped).await {
            let db = state.db.lock().await;
            let _ = db.execute(
                "INSERT INTO ha_discovery_manifest(topic,entity_key,device_id,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(topic) DO UPDATE SET entity_key=excluded.entity_key,device_id=excluded.device_id,updated_at=excluded.updated_at",
                params![topic, entity_key, device_id, now_iso()],
            );
        }
    }
    // Publish confirmed HA state for retained state topics.
    for snapshot in &snapshots {
        let entities = home_assistant::build_entities_for_device(
            base,
            &state.core_id,
            &ha.discovery_prefix,
            &snapshot.view,
            snapshot.ha_export,
            ha.export_zigbee,
            &snapshot.capabilities,
        );
        for entity in entities {
            if entity.component == "event" {
                continue;
            }
            if let Some(payload) = home_assistant::state_payload(&entity, &snapshot.state.state) {
                if publish_retained_bytes(client, &entity.state_topic, payload, dropped).await {
                    let key = entity.entity_key();
                    let db = state.db.lock().await;
                    let _ = db.execute(
                        "INSERT INTO ha_discovery_manifest(topic,entity_key,device_id,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(topic) DO UPDATE SET entity_key=excluded.entity_key,device_id=excluded.device_id,updated_at=excluded.updated_at",
                        params![&entity.state_topic, format!("state:{key}"), snapshot.view.id, now_iso()],
                    );
                }
            }
        }
    }
}

async fn flush_cleanup(state: &AppState, client: &AsyncClient) {
    let topics: Vec<String> = {
        let db = state.db.lock().await;
        let mut statement = match db
            .prepare("SELECT topic FROM mqtt_pending_cleanup ORDER BY created_at LIMIT 2000")
        {
            Ok(statement) => statement,
            Err(_) => return,
        };
        let rows = statement.query_map([], |row| row.get::<_, String>(0));
        match rows {
            Ok(rows) => rows
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap_or_default(),
            Err(_) => return,
        }
    };
    for topic in topics {
        if client
            .publish(&topic, QoS::AtLeastOnce, true, Vec::new())
            .await
            .is_ok()
        {
            let db = state.db.lock().await;
            let _ = db.execute("DELETE FROM mqtt_pending_cleanup WHERE topic=?1", [&topic]);
        }
    }
}

async fn handle_canonical_event(
    state: &AppState,
    client: &AsyncClient,
    base: &str,
    ha: &HaConfig,
    event: &CanonicalEvent,
    dropped: &mut u64,
) {
    let device_id = event.device_id.clone();
    match event.event_type.as_str() {
        "state_changed" | "availability_changed" => {
            let snapshot = {
                let db = state.db.lock().await;
                let view = registry::device_view(&db, &state.core_id, &device_id)
                    .ok()
                    .flatten();
                let state_view = registry::device_state_view(&db, &state.core_id, &device_id)
                    .ok()
                    .flatten();
                let capabilities = registry::load_capabilities(&db, &device_id).unwrap_or_default();
                let ha_export = registry::ha_export_override(&db, &device_id).ok().flatten();
                view.zip(state_view)
                    .map(|(view, state_view)| DeviceSnapshot {
                        view,
                        state: state_view,
                        capabilities,
                        ha_export,
                    })
            };
            let Some(snapshot) = snapshot else {
                return;
            };
            if let Ok(payload) = serde_json::to_vec(&snapshot.state) {
                let _ = publish_retained_bytes(
                    client,
                    &format!("{base}/devices/{device_id}/state"),
                    payload,
                    dropped,
                )
                .await;
            }
            let _ = publish_retained_bytes(
                client,
                &format!("{base}/devices/{device_id}/availability"),
                generic_availability_payload(snapshot.state.availability)
                    .as_bytes()
                    .to_vec(),
                dropped,
            )
            .await;
            if ha.enabled {
                publish_ha_state_for_snapshot(client, base, &state.core_id, ha, &snapshot, dropped)
                    .await;
            }
        }
        "action" => {
            let payload = json!({
                "schemaVersion": 1,
                "coreId": state.core_id,
                "deviceId": device_id,
                "eventType": "action",
                "capability": event.payload.get("capability").cloned().unwrap_or(Value::Null),
                "value": event.payload.get("value").cloned().unwrap_or(Value::Null),
                "timestamp": event.timestamp,
            });
            let bytes = payload.to_string().into_bytes();
            if bytes.len() <= MAX_PAYLOAD_BYTES {
                let _ = client
                    .publish(
                        format!("{base}/devices/{device_id}/event"),
                        QoS::AtLeastOnce,
                        false,
                        bytes,
                    )
                    .await;
            }
            if ha.enabled {
                let entities = load_ha_entities_for_device(state, base, ha, &device_id)
                    .await
                    .unwrap_or_default();
                let capability = event
                    .payload
                    .get("capability")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let value = event.payload.get("value").cloned().unwrap_or(Value::Null);
                for entity in entities {
                    if entity.component != "event" {
                        continue;
                    }
                    let Some(cap) = entity.capabilities.first() else {
                        continue;
                    };
                    if cap.id != capability {
                        continue;
                    }
                    if let Some(payload) = home_assistant::event_payload(cap, &value) {
                        if payload.len() <= MAX_PAYLOAD_BYTES {
                            let _ = client
                                .publish(&entity.state_topic, QoS::AtLeastOnce, false, payload)
                                .await;
                        }
                    }
                }
            }
        }
        "device_removed" => {
            flush_cleanup(state, client).await;
            let _ = client
                .publish(
                    format!("{base}/devices/{device_id}/removed"),
                    QoS::AtLeastOnce,
                    false,
                    json!({"schemaVersion": 1, "coreId": state.core_id, "deviceId": device_id, "removedAt": now_iso()})
                        .to_string(),
                )
                .await;
            if ha.enabled {
                sync_ha_discovery(state, client, base, ha, dropped).await;
            }
        }
        "device_updated" => {
            if let Some(view) = {
                let db = state.db.lock().await;
                registry::device_view(&db, &state.core_id, &device_id)
                    .ok()
                    .flatten()
            } {
                let _ = publish_retained_bytes(
                    client,
                    &format!("{base}/devices/{device_id}/info"),
                    info_payload(&state.core_id, &view).to_string().into_bytes(),
                    dropped,
                )
                .await;
            }
            if ha.enabled {
                sync_ha_discovery(state, client, base, ha, dropped).await;
            }
        }
        "command_updated" => {
            let principal = event
                .payload
                .get("principal")
                .and_then(Value::as_str)
                .unwrap_or("");
            let status = event
                .payload
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("");
            if principal == "mqtt-gateway"
                && matches!(status, "confirmed" | "failed" | "timeout" | "unknown")
            {
                let request_id = event
                    .payload
                    .get("requestId")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let command_id = event.payload.get("id").and_then(Value::as_str);
                let error = event.payload.get("error").and_then(Value::as_str);
                let payload = ack_payload(
                    &state.core_id,
                    &device_id,
                    request_id,
                    command_id,
                    status,
                    error,
                );
                let _ = client
                    .publish(
                        format!("{base}/devices/{device_id}/ack"),
                        QoS::AtLeastOnce,
                        false,
                        payload,
                    )
                    .await;
            }
        }
        _ => {}
    }
}

// ---------------------------------------------------------------------------
// Worker lifecycle
// ---------------------------------------------------------------------------

pub struct NorthboundHandle {
    pub stop: CancellationToken,
    pub join: tokio::task::JoinHandle<()>,
}

enum WorkerSignal {
    Event(Event),
    Disconnected,
}

async fn run_pump(
    mut event_loop: EventLoop,
    pump_stop: CancellationToken,
    sender: mpsc::Sender<WorkerSignal>,
) {
    let mut backoff = Duration::from_secs(1);
    loop {
        tokio::select! {
            _ = pump_stop.cancelled() => break,
            event = event_loop.poll() => match event {
                Ok(event) => {
                    if matches!(event, Event::Incoming(Incoming::ConnAck(_))) {
                        backoff = Duration::from_secs(1);
                    }
                    if sender.try_send(WorkerSignal::Event(event)).is_err() {
                        // Bounded signal queue: caller observes drops through
                        // its reconnect snapshot rather than blocking the
                        // network pump (prevents publish/poll deadlocks).
                    }
                }
                Err(_) => {
                    let _ = sender.try_send(WorkerSignal::Disconnected);
                    let jitter = rand::random::<u64>() % 250;
                    let sleep = backoff + Duration::from_millis(jitter);
                    tokio::select! {
                        _ = pump_stop.cancelled() => break,
                        _ = tokio::time::sleep(sleep) => {}
                    }
                    backoff = (backoff * 2).min(Duration::from_secs(30));
                }
            }
        }
    }
}

async fn run_worker(
    state: AppState,
    config: NorthboundConfig,
    ha: HaConfig,
    broker: NorthboundBroker,
    stop: CancellationToken,
) {
    let base = gateway_base(&config.topic_root, &state.core_id);
    let availability_topic = format!("{base}/availability");
    let client_id = format!(
        "rk-{}-{:08x}",
        &state.core_id[2..14.min(state.core_id.len())],
        rand::random::<u32>()
    );
    let mut options = MqttOptions::new(client_id, broker.host.clone(), broker.port);
    options.set_clean_session(true);
    options.set_keep_alive(Duration::from_secs(30));
    if !config.username.is_empty() {
        options.set_credentials(&config.username, &config.password);
    }
    options.set_last_will(LastWill::new(
        availability_topic.clone(),
        Bytes::from_static(b"offline"),
        QoS::AtLeastOnce,
        true,
    ));
    if broker.tls {
        options.set_transport(Transport::Tls(TlsConfiguration::default()));
    }
    let (client, event_loop) = AsyncClient::new(options, 512);
    let (signal_tx, mut signal_rx) = mpsc::channel::<WorkerSignal>(512);
    let pump_stop = CancellationToken::new();
    let pump_handle = tokio::spawn(run_pump(event_loop, pump_stop.clone(), signal_tx));
    let mut event_rx = state.events.subscribe();
    let mut dropped: u64 = 0;
    let mut ha_refresh_deadline: Option<tokio::time::Instant> = None;
    let mut ticker = tokio::time::interval(Duration::from_millis(250));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            _ = stop.cancelled() => {
                let _ = client.publish(&availability_topic, QoS::AtLeastOnce, true, "offline").await;
                let _ = client.disconnect().await;
                tokio::time::sleep(Duration::from_millis(250)).await;
                pump_stop.cancel();
                let _ = pump_handle.await;
                break;
            }
            signal = signal_rx.recv() => {
                match signal {
                    Some(WorkerSignal::Event(Event::Incoming(Incoming::ConnAck(_)))) => {
                        state.local_status.lock().await.insert("northbound".into(), "connected".into());
                        let _ = client.try_subscribe(format!("{base}/devices/+/set"), QoS::AtLeastOnce);
                        if ha.enabled {
                            let _ = client.try_subscribe(format!("{base}/ha/+/+/set"), QoS::AtLeastOnce);
                            let _ = client.try_subscribe(&ha.status_topic, QoS::AtLeastOnce);
                        }
                        let _ = publish_retained_bytes(&client, &availability_topic, b"online".to_vec(), &mut dropped).await;
                        flush_cleanup(&state, &client).await;
                        publish_snapshot(&state, &client, &base, &ha, &mut dropped).await;
                        sync_ha_discovery(&state, &client, &base, &ha, &mut dropped).await;
                    }
                    Some(WorkerSignal::Event(Event::Incoming(Incoming::Publish(packet)))) => {
                        if packet.topic == ha.status_topic && ha.enabled {
                            if std::str::from_utf8(&packet.payload).map(|value| value.trim() == "online").unwrap_or(false) {
                                let jitter = Duration::from_millis(150 + rand::random::<u64>() % 150);
                                ha_refresh_deadline = Some(tokio::time::Instant::now() + jitter);
                            }
                        } else if parse_device_set_topic(&base, &packet.topic).is_some() {
                            handle_generic_set(&state, &client, &base, &packet).await;
                        } else if ha.enabled && parse_ha_set_topic(&base, &packet.topic).is_some() {
                            handle_ha_set(&state, &client, &base, &ha, &packet).await;
                        }
                    }
                    Some(WorkerSignal::Event(_)) => {}
                    Some(WorkerSignal::Disconnected) => {
                        state.local_status.lock().await.insert("northbound".into(), "reconnecting".into());
                    }
                    None => {}
                }
            }
            event = event_rx.recv() => {
                match event {
                    Ok(event) => handle_canonical_event(&state, &client, &base, &ha, &event, &mut dropped).await,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        publish_snapshot(&state, &client, &base, &ha, &mut dropped).await;
                        sync_ha_discovery(&state, &client, &base, &ha, &mut dropped).await;
                    }
                    Err(_) => {}
                }
            }
            _ = ticker.tick() => {
                if let Some(deadline) = ha_refresh_deadline {
                    if tokio::time::Instant::now() >= deadline {
                        ha_refresh_deadline = None;
                        sync_ha_discovery(&state, &client, &base, &ha, &mut dropped).await;
                    }
                }
            }
        }
    }
    if dropped > 0 {
        state
            .local_status
            .lock()
            .await
            .insert("northbound".into(), format!("degraded (dropped={dropped})"));
    } else {
        state
            .local_status
            .lock()
            .await
            .insert("northbound".into(), "disconnected".into());
    }
}

pub async fn start_northbound(state: &AppState) -> Result<(), String> {
    let (config, ha) = {
        let db = state.db.lock().await;
        let config = load_mqtt_config(&db, &state.secrets).map_err(|error| {
            let _ = error;
            "northbound configuration is invalid".to_owned()
        });
        let ha = load_ha_config(&db);
        (config, ha)
    };
    let config = match config {
        Ok(config) => config,
        Err(error) => {
            state
                .local_status
                .lock()
                .await
                .insert("northbound".into(), "error".into());
            return Err(error);
        }
    };
    if !config.enabled {
        state
            .local_status
            .lock()
            .await
            .insert("northbound".into(), "disabled".into());
        return Ok(());
    }
    let broker = parse_northbound_broker(&config.url, &config.username)?;
    let stop = CancellationToken::new();
    let state_clone = state.clone();
    let stop_clone = stop.clone();
    let config_clone = config.clone();
    let join = tokio::spawn(async move {
        run_worker(state_clone, config_clone, ha, broker, stop_clone).await;
    });
    let mut handle = state.northbound.lock().await;
    if let Some(previous) = handle.take() {
        previous.stop.cancel();
        let _ = tokio::time::timeout(Duration::from_secs(2), previous.join).await;
    }
    *handle = Some(NorthboundHandle { stop, join });
    Ok(())
}

pub async fn stop_northbound(state: &AppState) {
    let handle = state.northbound.lock().await.take();
    if let Some(handle) = handle {
        handle.stop.cancel();
        let _ = tokio::time::timeout(Duration::from_secs(3), handle.join).await;
    }
}

pub async fn restart_northbound(state: &AppState) -> Result<(), String> {
    stop_northbound(state).await;
    start_northbound(state).await
}
