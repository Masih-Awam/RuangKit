use crate::AppState;
use axum::{
    extract::{Extension, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use rusqlite::OptionalExtension;
use secrecy::SecretString;
use serde_json::{json, Value};
use std::sync::Arc;

use super::tuya_cloud::{tuya_cloud_configure, tuya_cloud_sync};
use super::util::now_iso;
use super::zigbee::{publish_configured_mqtt, zigbee_base_topic};

use super::tuya_local::{connect, disconnect, tuya_dps};
pub(crate) async fn cloud_configure(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Response {
    let broker = body.get("brokerUrl").and_then(Value::as_str).unwrap_or("");
    let broker_settings = match crate::mqtt::parse_cloud_broker(broker) {
        Ok(settings) => settings,
        Err(error) => return (
            StatusCode::BAD_REQUEST,
            Json(
                json!({"ok":false,"cloudMqttStatus":{"status":"error","error":error,"coreKey":""}}),
            ),
        )
            .into_response(),
    };
    let approved_addresses = match crate::mqtt::validate_public_broker(&broker_settings).await {
        Ok(addresses) => addresses,
        Err(error) => return (
            StatusCode::BAD_REQUEST,
            Json(
                json!({"ok":false,"cloudMqttStatus":{"status":"error","error":error,"coreKey":""}}),
            ),
        )
            .into_response(),
    };
    let key = body
        .get("coreKey")
        .and_then(Value::as_str)
        .filter(|s| s.len() >= 32)
        .map(str::to_owned)
        .unwrap_or_else(|| state.core_key.clone());
    let requested_username = body.get("username").and_then(Value::as_str).unwrap_or("");
    let requested_password = body.get("password").and_then(Value::as_str).unwrap_or("");
    let previous = {
        let db = state.db.lock().await;
        db.query_row(
            "SELECT broker_url,username,password FROM cloud_mqtt_config WHERE id='default'",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .ok()
    };
    let same_broker = previous.as_ref().is_some_and(|row| row.0 == broker);
    let (username, password) = match resolve_cloud_credentials(
        same_broker,
        previous
            .as_ref()
            .map(|row| (row.1.as_str(), row.2.as_str())),
        requested_username,
        requested_password,
        &state.secrets,
    ) {
        Ok(credentials) => credentials,
        Err(error) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"ok":false,"error":error})),
            )
                .into_response()
        }
    };
    let status = json!({"status":"connecting","brokerUrl":broker,"coreKey":key,"usernameSet":!username.is_empty(),"coalesceMs":body.get("coalesceMs").and_then(Value::as_u64).unwrap_or(120).clamp(20,5000),"bridgedCount":0,"droppedCount":0,"commandsCount":0});
    let encrypted_username = match state.secrets.encrypt(&username) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"ok":false,"error":"Could not protect broker credentials"})),
            )
                .into_response()
        }
    };
    let encrypted_password = match state.secrets.encrypt(&password) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"ok":false,"error":"Could not protect broker credentials"})),
            )
                .into_response()
        }
    };
    let encrypted_key = match state.secrets.encrypt(&key) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"ok":false,"error":"Could not protect core key"})),
            )
                .into_response()
        }
    };
    let db = state.db.lock().await;
    if db.execute("INSERT INTO cloud_mqtt_config(id,broker_url,username,password,core_key,coalesce_ms,updated_at) VALUES('default',?1,?2,?3,?4,?5,?6) ON CONFLICT(id) DO UPDATE SET username=CASE WHEN excluded.broker_url != cloud_mqtt_config.broker_url THEN excluded.username WHEN excluded.username!='' THEN excluded.username ELSE cloud_mqtt_config.username END,password=CASE WHEN excluded.broker_url != cloud_mqtt_config.broker_url THEN excluded.password WHEN excluded.password!='' THEN excluded.password ELSE cloud_mqtt_config.password END,broker_url=excluded.broker_url,core_key=excluded.core_key,coalesce_ms=excluded.coalesce_ms,updated_at=excluded.updated_at",rusqlite::params![broker,encrypted_username,encrypted_password,encrypted_key,body.get("coalesceMs").and_then(Value::as_i64).unwrap_or(120),now_iso()]).is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"ok":false,"error":"Could not persist Cloud MQTT configuration"}))).into_response();
    }
    drop(db);
    let (client, event_loop) = match crate::mqtt::client_with_pinned_addresses(
        &broker_settings,
        &approved_addresses,
        (!username.is_empty()).then_some(username.as_str()),
        (!password.is_empty()).then_some(password.as_str()),
        &key,
    ) {
        Ok(connection) => connection,
        Err(error) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({"ok":false,"error":error})),
            )
                .into_response()
        }
    };
    let stop = tokio_util::sync::CancellationToken::new();
    let command_key = std::env::var("CLOUD_MQTT_COMMAND_KEY")
        .ok()
        .map(|value| SecretString::new(value.into()));
    let command_client = client.clone();
    let command_core_key = key.clone();
    let command_core_name = state.config.name.clone();
    let command_state = state.clone();
    let handler: crate::mqtt::CloudCommandHandler = Arc::new(move |command| {
        let client = command_client.clone();
        let key = command_core_key.clone();
        let name = command_core_name.clone();
        let state = command_state.clone();
        Box::pin(async move {
            dispatch_cloud_command(state, client, key, name, command.action, command.payload).await
        })
    });
    tokio::spawn(crate::mqtt::run_core_event_loop_with_handler(
        event_loop,
        client.clone(),
        stop.clone(),
        key.clone(),
        state.config.name.clone(),
        command_key,
        handler,
    ));
    let snapshot_state = state.clone();
    let snapshot_client = client.clone();
    let snapshot_key = key.clone();
    let snapshot_name = state.config.name.clone();
    let snapshot_stop = stop.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(30));
        loop {
            tokio::select! {
                _ = snapshot_stop.cancelled() => break,
                _ = interval.tick() => {
                    if publish_node_state(&snapshot_state, &snapshot_client, &snapshot_key, &snapshot_name).await.is_err() {
                        snapshot_state.local_status.lock().await.insert("cloud-mqtt-snapshot".into(), "degraded".into());
                        tokio::select! {
                            _ = snapshot_stop.cancelled() => break,
                            _ = tokio::time::sleep(std::time::Duration::from_secs(3)) => {}
                        }
                    } else {
                        snapshot_state.local_status.lock().await.insert("cloud-mqtt-snapshot".into(), "connected".into());
                    }
                }
            }
        }
    });
    let telemetry = crate::mqtt::start_telemetry_publisher(
        client.clone(),
        key.clone(),
        stop.clone(),
        256,
        std::time::Duration::from_millis(120),
    );
    *state.telemetry.lock().await = Some(telemetry);
    let mut session = state.cloud_mqtt.lock().await;
    if let Some(previous) = session.take() {
        previous.stop.cancel();
        let _ = previous.client.disconnect().await;
    }
    *session = Some(crate::mqtt::CloudMqttSession { client, stop });
    Json(json!({"ok":true,"cloudMqttStatus":status})).into_response()
}

pub(crate) fn parse_tuya_commands(
    value: &Value,
) -> Result<Vec<crate::tuya_cloud::TuyaCloudCommand>, &'static str> {
    let rows = value.as_array().ok_or("commands must be an array")?;
    if rows.is_empty() || rows.len() > 128 {
        return Err("commands must contain 1-128 values");
    }
    rows.iter()
        .map(|row| {
            let code = row
                .get("code")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty() && value.len() <= 128)
                .ok_or("invalid command code")?;
            let value = row.get("value").cloned().ok_or("missing command value")?;
            Ok(crate::tuya_cloud::TuyaCloudCommand {
                code: code.to_owned(),
                value,
            })
        })
        .collect()
}

pub(crate) use crate::runtime::adapters::tuya_cloud_client;

pub(super) async fn dispatch_cloud_command(
    state: AppState,
    client: rumqttc::AsyncClient,
    core_key: String,
    core_name: String,
    action: String,
    payload: Value,
) -> Result<(), String> {
    let result = match action.as_str() {
        "state:sync" => publish_node_state(&state, &client, &core_key, &core_name).await,
        "mqtt:publish" => {
            let topic = payload
                .get("topic")
                .and_then(Value::as_str)
                .ok_or("MQTT topic is required")?;
            if topic.is_empty() || topic.contains(['#', '+', '\0']) {
                return Err("Invalid MQTT topic".into());
            }
            publish_configured_mqtt(
                &state,
                false,
                topic,
                payload.get("payload").cloned().unwrap_or(Value::Null),
            )
            .await
        }
        "zigbee:permit-join" => {
            let seconds = payload
                .get("seconds")
                .and_then(Value::as_u64)
                .filter(|seconds| *seconds <= 254)
                .ok_or("Invalid permit-join seconds")?;
            let base = zigbee_base_topic(&state).await?;
            publish_configured_mqtt(
                &state,
                true,
                &format!("{base}/bridge/request/permit_join"),
                json!({"time":seconds}),
            )
            .await
        }
        "zigbee:command" => {
            let device = payload
                .get("device")
                .and_then(Value::as_str)
                .filter(|device| {
                    !device.is_empty()
                        && !device.contains(['#', '+', '\0'])
                        && !device.split('/').any(|part| part == "..")
                        && !device
                            .split('/')
                            .any(|part| matches!(part, "bridge" | "request" | "response"))
                })
                .ok_or("Invalid Zigbee device")?;
            let base = zigbee_base_topic(&state).await?;
            publish_configured_mqtt(
                &state,
                true,
                &format!("{base}/{device}/set"),
                payload.get("payload").cloned().unwrap_or(Value::Null),
            )
            .await
        }
        "tuya:cloud:command" => {
            let device_id = payload
                .get("deviceId")
                .and_then(Value::as_str)
                .ok_or("Tuya device ID is required")?;
            let commands = parse_tuya_commands(
                payload
                    .get("commands")
                    .ok_or("Tuya commands are required")?,
            )?;
            let (client, _, _) = tuya_cloud_client(&state).await?;
            client
                .send_commands(device_id, &commands)
                .await
                .map_err(|_| "Tuya Cloud command failed".to_owned())
        }
        "tuya:cloud:configure" => {
            let response = tuya_cloud_configure(
                State(state.clone()),
                Extension(super::auth::TraceContext {
                    traceparent: "00-00000000000000000000000000000000-0000000000000000-01".into(),
                }),
                Json(payload.clone()),
            )
            .await;
            if !response.status().is_success() {
                Err("Tuya Cloud configuration failed".into())
            } else {
                let synced = tuya_cloud_sync(
                    State(state.clone()),
                    Extension(super::auth::TraceContext {
                        traceparent: "00-00000000000000000000000000000000-0000000000000000-01"
                            .into(),
                    }),
                )
                .await;
                if synced.status().is_success() {
                    Ok(())
                } else {
                    Err("Tuya Cloud device sync failed".into())
                }
            }
        }
        "tuya:cloud:sync" => {
            let response = tuya_cloud_sync(
                State(state.clone()),
                Extension(super::auth::TraceContext {
                    traceparent: "00-00000000000000000000000000000000-0000000000000000-01".into(),
                }),
            )
            .await;
            if response.status().is_success() {
                Ok(())
            } else {
                Err("Tuya Cloud device sync failed".into())
            }
        }
        "tuya:local:discover" => {
            let options = crate::api::tuya::discovery_options(&state, &payload)
                .await
                .map_err(|err| format!("Invalid discovery request: {err}"))?;
            let request_id = payload
                .get("requestId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            let outcome = crate::tuya_discovery::discover(options)
                .await
                .map_err(|err| err.detail)?;
            let candidate_count = outcome
                .candidates
                .iter()
                .filter(|c| !c.id.is_empty())
                .count();
            if let Some(sender) = state.telemetry.lock().await.clone() {
                for candidate in outcome.candidates.iter().filter(|c| !c.id.is_empty()) {
                    let device = candidate.to_json();
                    sender
                        .send(
                            format!("tuya_local_discovery::{}:", candidate.id),
                            json!({"kind":"tuya_local_discovery","requestId":request_id,"device":device,"receivedAtIso":now_iso()}),
                        )
                        .await
                        .map_err(|_| "Tuya discovery telemetry queue is unavailable")?;
                }
                let port_diags: Vec<Value> = outcome
                    .port_diagnostics
                    .iter()
                    .map(|p| json!({"port": p.port, "bound": p.bound, "errorCode": p.error_code}))
                    .collect();
                sender
                    .send(
                        format!("tuya_local_discovery_complete::{request_id}:"),
                        json!({
                            "kind": "tuya_local_discovery_complete",
                            "requestId": request_id,
                            "subnets": outcome.subnets,
                            "partialErrors": outcome.partial_errors,
                            "portDiagnostics": port_diags,
                            "candidateCount": candidate_count,
                            "receivedAtIso": now_iso(),
                        }),
                    )
                    .await
                    .map_err(|_| "Tuya discovery telemetry queue is unavailable")?;
            }
            Ok(())
        }
        "tuya:local:connect" => {
            let device_id = payload
                .get("deviceId")
                .and_then(Value::as_str)
                .ok_or("Tuya device ID is required")?;
            let mut body = payload.clone();
            if body.get("ip").and_then(Value::as_str).is_none() {
                let saved = {
                    let db = state.db.lock().await;
                    db.query_row(
                        "SELECT ip,local_key,version FROM tuya_local_devices WHERE device_id=?1",
                        [device_id],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, String>(1)?,
                                row.get::<_, String>(2)?,
                            ))
                        },
                    )
                    .optional()
                    .map_err(|_| "Could not load saved Tuya device".to_owned())?
                };
                let Some((ip, key, version)) = saved else {
                    return Err("Tuya local device IP/key is not configured".into());
                };
                let key = state
                    .secrets
                    .decrypt(&key)
                    .map_err(|_| "Tuya local key cannot be decrypted")?;
                body["ip"] = json!(ip);
                body["localKey"] = json!(key);
                body["version"] = json!(version);
            }
            let response = connect(
                State(state.clone()),
                Extension(super::auth::TraceContext {
                    traceparent: "00-00000000000000000000000000000000-0000000000000000-01".into(),
                }),
                Json(body),
            )
            .await;
            if response.status().is_success() {
                Ok(())
            } else {
                Err(format!(
                    "Tuya local connect failed with HTTP {}",
                    response.status()
                ))
            }
        }
        "tuya:local:disconnect" => {
            let device_id = payload
                .get("deviceId")
                .and_then(Value::as_str)
                .ok_or("Tuya device ID is required")?;
            let response = disconnect(
                State(state.clone()),
                Extension(super::auth::TraceContext {
                    traceparent: "00-00000000000000000000000000000000-0000000000000000-01".into(),
                }),
                Path(device_id.to_owned()),
            )
            .await;
            if response.status().is_success() {
                Ok(())
            } else {
                Err("Tuya local session not found".into())
            }
        }
        "tuya:dps" => {
            let response = tuya_dps(
                State(state.clone()),
                Extension(super::auth::TraceContext {
                    traceparent: "00-00000000000000000000000000000000-0000000000000000-01".into(),
                }),
                Json(payload.clone()),
            )
            .await;
            if response.status().is_success() {
                Ok(())
            } else {
                Err("Tuya DPS write failed".into())
            }
        }
        _ => Err(format!("Unsupported cloud command action: {action}")),
    };
    if result.is_ok() && action != "state:sync" {
        publish_node_state(&state, &client, &core_key, &core_name).await?;
    }
    result
}

pub(crate) async fn publish_node_state(
    state: &AppState,
    client: &rumqttc::AsyncClient,
    core_key: &str,
    core_name: &str,
) -> Result<(), String> {
    let snapshot = super::state::collect_state(state).await;
    let payload = json!({"online":true,"coreKey":core_key,"coreName":core_name,"timestamp":now_iso(),"snapshot":snapshot});
    crate::mqtt::publish_core_topic(
        client,
        core_key,
        crate::mqtt::CorePublishKind::State,
        payload.to_string().into_bytes(),
        true,
    )
    .await
}

pub(crate) fn resolve_cloud_credentials(
    same_broker: bool,
    stored: Option<(&str, &str)>,
    requested_username: &str,
    requested_password: &str,
    secrets: &crate::secret_store::SecretStore,
) -> Result<(String, String), &'static str> {
    let username = if same_broker && requested_username.is_empty() {
        match stored {
            Some((username, _)) => secrets
                .decrypt(username)
                .map_err(|_| "Stored Cloud MQTT username cannot be decrypted")?,
            None => String::new(),
        }
    } else {
        requested_username.to_owned()
    };
    let password = if same_broker && requested_password.is_empty() {
        match stored {
            Some((_, password)) => secrets
                .decrypt(password)
                .map_err(|_| "Stored Cloud MQTT password cannot be decrypted")?,
            None => String::new(),
        }
    } else {
        requested_password.to_owned()
    };
    Ok((username, password))
}

#[cfg(test)]
#[path = "../../test/api/cloud.rs"]
mod tests;
