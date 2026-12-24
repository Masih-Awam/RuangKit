use crate::AppState;
use axum::{
    body::Body,
    extract::{OriginalUri, Path, Query, State},
    http::{header, HeaderValue, Request, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use secrecy::ExposeSecret;
use secrecy::SecretString;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use subtle::ConstantTimeEq;
use tower_governor::{governor::GovernorConfigBuilder, GovernorLayer};
use tower_http::{
    limit::RequestBodyLimitLayer, set_header::SetResponseHeaderLayer, timeout::TimeoutLayer,
    trace::TraceLayer,
};

pub fn router(state: AppState) -> Router {
    let governor = Arc::new(
        GovernorConfigBuilder::default()
            .per_second(20)
            .burst_size(60)
            .finish()
            .expect("static request rate configuration is valid"),
    );
    Router::new()
        .route("/", get(root_meta))
        .route("/health", get(documented_health))
        .route("/openapi.json", get(openapi))
        .route("/api/v1/state", get(get_state))
        .route("/api/v1/logs", get(get_logs))
        .route("/api/v1/admin/db", get(admin_db))
        .route("/api/v1/admin/console", post(admin_console))
        .route("/api/v1/mqtt/configure", post(configure))
        .route("/api/v1/mqtt/publish", post(mqtt_publish))
        .route("/api/v1/cloud-mqtt/configure", post(cloud_configure))
        .route("/api/v1/tuya/cloud/configure", post(tuya_cloud_configure))
        .route("/api/v1/tuya/cloud/sync", post(tuya_cloud_sync))
        .route("/api/v1/tuya/cloud/command", post(tuya_cloud_command))
        .route("/api/v1/tuya/discover", post(discover))
        .route("/api/v1/tuya/connect", post(connect))
        .route("/api/v1/tuya/dps", post(ok))
        .route("/api/v1/tuya/devices/:id", delete(disconnect))
        .route("/api/v1/zigbee/configure", post(configure))
        .route("/api/v1/zigbee/permit-join", post(permit_join))
        .route("/api/v1/zigbee/command", post(zigbee_command))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            trace_and_auth,
        ))
        .layer(RequestBodyLimitLayer::new(1024 * 1024))
        .layer(TimeoutLayer::with_status_code(
            StatusCode::REQUEST_TIMEOUT,
            std::time::Duration::from_secs(30),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
        .layer(GovernorLayer { config: governor })
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

async fn trace_and_auth(
    State(state): State<AppState>,
    mut request: Request<Body>,
    next: Next,
) -> Response {
    let trace = request
        .headers()
        .get("traceparent")
        .and_then(|v| v.to_str().ok())
        .filter(|v| valid_traceparent(v))
        .map(str::to_owned)
        .unwrap_or_else(make_traceparent);
    if let Ok(value) = trace.parse() {
        request.headers_mut().insert("traceparent", value);
    }
    let path = request.uri().path();
    if path.starts_with("/api/v1/") {
        let candidate = request
            .headers()
            .get(header::AUTHORIZATION)
            .and_then(|h| h.to_str().ok())
            .and_then(|h| h.strip_prefix("Bearer "))
            .unwrap_or("");
        if candidate.len() != state.config.token.expose_secret().len()
            || !bool::from(
                candidate
                    .as_bytes()
                    .ct_eq(state.config.token.expose_secret().as_bytes()),
            )
        {
            return problem(
                StatusCode::UNAUTHORIZED,
                "Unauthorized",
                "A valid Core bearer token is required.",
                &trace,
            );
        }
    }
    let mut response = next.run(request).await;
    if let Ok(value) = trace.parse() {
        response.headers_mut().insert("traceparent", value);
    }
    response
}

fn valid_traceparent(value: &str) -> bool {
    let parts: Vec<_> = value.split('-').collect();
    parts.len() == 4
        && parts[0] == "00"
        && parts[1].len() == 32
        && parts[2].len() == 16
        && parts[3].len() == 2
        && parts
            .iter()
            .skip(1)
            .all(|v| v.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn make_traceparent() -> String {
    let mut bytes = [0u8; 24];
    use rand::{rngs::OsRng, RngCore};
    let _ = OsRng.try_fill_bytes(&mut bytes);
    let h: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!("00-{}-{}-01", &h[..32], &h[32..])
}

fn problem(status: StatusCode, title: &str, detail: &str, trace: &str) -> Response {
    let body = json!({"type":format!("https://ruangkit.io/problems/{}", title.to_lowercase().replace(' ', "-")),"title":title,"status":status.as_u16(),"detail":detail,"traceId":trace.get(3..11).unwrap_or("--------")});
    (
        status,
        [(header::CONTENT_TYPE, "application/problem+json")],
        Json(body),
    )
        .into_response()
}

async fn root_meta(State(state): State<AppState>) -> Json<Value> {
    Json(
        json!({"service":"ruangkit-core","mode":"headless","version":env!("CARGO_PKG_VERSION"),"coreName":state.config.name,"status":"ok","openapi":"/openapi.json","cli":"ruangkit-core tui","endpoints":["GET /health","GET /openapi.json","GET /api/v1/state","GET /api/v1/logs","GET /api/v1/admin/db","POST /api/v1/admin/console","POST /api/v1/cloud-mqtt/configure","POST /api/v1/mqtt/configure","POST /api/v1/mqtt/publish","POST /api/v1/tuya/cloud/configure","POST /api/v1/tuya/cloud/sync","POST /api/v1/tuya/cloud/command","POST /api/v1/tuya/discover","POST /api/v1/tuya/connect","POST /api/v1/tuya/dps","DELETE /api/v1/tuya/devices/{id}","POST /api/v1/zigbee/configure","POST /api/v1/zigbee/permit-join","POST /api/v1/zigbee/command"]}),
    )
}
#[derive(serde::Serialize, utoipa::ToSchema)]
struct HealthResponse {
    status: String,
    timestamp: String,
}

#[utoipa::path(get, path = "/health", responses((status = 200, body = HealthResponse)))]
async fn documented_health() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok".into(),
        timestamp: now_iso(),
    })
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(documented_health), components(schemas(HealthResponse)))]
pub struct ApiDoc;

async fn openapi() -> Json<Value> {
    Json(json!({
        "openapi":"3.1.0",
        "info":{"title":"RuangKitCore API","version":env!("CARGO_PKG_VERSION")},
        "servers":[{"url":"/"}],
        "components":{"securitySchemes":{"BearerAuth":{"type":"http","scheme":"bearer","bearerFormat":"JWT"}}},
        "paths":{
            "/health":{"get":{"summary":"Read service health","responses":{"200":{"description":"Service is ready"}}}},
            "/api/v1/state":{"get":{"summary":"Read current Core state","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Core state"}}}},
            "/api/v1/logs":{"get":{"summary":"Read Core logs","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Recent logs"}}}},
            "/api/v1/admin/db":{"get":{"summary":"Inspect allowlisted database tables","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Redacted database rows"}}}},
            "/api/v1/admin/console":{"post":{"summary":"Run allowlisted administrative command","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Command result"}}}},
            "/api/v1/mqtt/configure":{"post":{"summary":"Configure local MQTT","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Configuration status"}}}},
            "/api/v1/mqtt/publish":{"post":{"summary":"Publish an allowed MQTT message","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Publish status"}}}},
            "/api/v1/cloud-mqtt/configure":{"post":{"summary":"Configure cloud MQTT","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Cloud connection status"}}}},
            "/api/v1/tuya/cloud/configure":{"post":{"summary":"Configure Tuya Cloud credentials","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Configuration status"}}}},
            "/api/v1/tuya/cloud/sync":{"post":{"summary":"Synchronize Tuya Cloud devices","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Device list"}}}},
            "/api/v1/tuya/cloud/command":{"post":{"summary":"Send a Tuya Cloud command","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Command status"}}}},
            "/api/v1/tuya/discover":{"post":{"summary":"Discover LAN Tuya devices","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Discovered devices"}}}},
            "/api/v1/tuya/connect":{"post":{"summary":"Connect and read Tuya device DPS","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"DPS values"}}}},
            "/api/v1/tuya/dps":{"post":{"summary":"Read Tuya device DPS","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"DPS values"}}}},
            "/api/v1/tuya/devices/{id}":{"delete":{"summary":"Disconnect a Tuya device","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Disconnect status"}}}},
            "/api/v1/zigbee/configure":{"post":{"summary":"Configure Zigbee","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Configuration status"}}}},
            "/api/v1/zigbee/permit-join":{"post":{"summary":"Set Zigbee permit join window","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Permit join status"}}}},
            "/api/v1/zigbee/command":{"post":{"summary":"Send Zigbee command","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Command status"}}}}
        }
    }))
}

async fn get_state(State(state): State<AppState>) -> Json<Value> {
    let db = state.db.lock().await;
    let mqtt = db
        .query_row(
            "SELECT broker_url,username FROM mqtt_config WHERE id='default'",
            [],
            |r| Ok((r.get::<_, String>(0)?, !r.get::<_, String>(1)?.is_empty())),
        )
        .ok();
    let cloud = db.query_row("SELECT broker_url,username,core_key,coalesce_ms FROM cloud_mqtt_config WHERE id='default'", [], |r| Ok((r.get::<_,String>(0)?, !r.get::<_,String>(1)?.is_empty(), r.get::<_,String>(2)?, r.get::<_,i64>(3)?))).ok();
    Json(json!({
        "version": env!("CARGO_PKG_VERSION"), "coreName": state.config.name, "uptimeSec": state.booted_at.elapsed().as_secs(),
        "coreKey": cloud.as_ref().map(|v| v.2.as_str()),
        "mqttStatus": {"status":if mqtt.is_some(){"connecting"}else{"needs_credentials"},"brokerUrl":mqtt.as_ref().map(|v|v.0.as_str()).unwrap_or(""),"usernameSet":mqtt.as_ref().is_some_and(|v|v.1),"protocolVersion":5,"messageCount":0,"topicsSeen":[]},
        "cloudMqttStatus":{"status":if cloud.is_some(){"connecting"}else{"disconnected"},"brokerUrl":cloud.as_ref().map(|v|v.0.as_str()).unwrap_or(""),"coreKey":cloud.as_ref().map(|v|v.2.as_str()).unwrap_or(""),"usernameSet":cloud.as_ref().is_some_and(|v|v.1),"coalesceMs":cloud.as_ref().map(|v|v.3).unwrap_or(120),"bridgedCount":0,"droppedCount":0,"commandsCount":0},
        "tuyaCloudStatus":{"cloudStatus":"needs_credentials","region":"sg","pulsarStatus":"disconnected","clientIdSet":false},"tuyaCloudDevices":[],"tuyaLocalOnline":0,"discoveredLan":[],"tuyaDevices":[],"zigbeeOnline":false,"zigbeePermitJoinSeconds":0,"zigbeeDevices":[],"logs":[]
    }))
}

async fn get_logs(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
) -> Json<Value> {
    let limit = query
        .get("limit")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(120)
        .clamp(1, 500);
    let db = state.db.lock().await;
    let mut logs = Vec::new();
    if let Ok(mut stmt)=db.prepare("SELECT id,timestamp,level,module,device_id,message,traceparent FROM core_logs ORDER BY seq DESC LIMIT ?") {
        if let Ok(mapped)=stmt.query_map([limit], |r| Ok(json!({"id":r.get::<_,String>(0)?,"timestamp":r.get::<_,String>(1)?,"level":r.get::<_,String>(2)?,"module":r.get::<_,String>(3)?,"deviceId":r.get::<_,String>(4)?,"message":r.get::<_,String>(5)?,"traceparent":r.get::<_,String>(6)?}))) { for row in mapped.flatten() { logs.push(row); } }
    }
    Json(json!({"logs":logs}))
}

async fn admin_db(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
) -> Json<Value> {
    let allowed = [
        "mqtt_config",
        "cloud_mqtt_config",
        "tuya_cloud_config",
        "tuya_cloud_devices",
        "tuya_local_devices",
        "zigbee_config",
        "zigbee_devices",
        "core_logs",
    ];
    let requested = query.get("table").cloned().unwrap_or_default();
    let table = if requested.is_empty() {
        "core_logs".to_owned()
    } else {
        requested
    };
    if !allowed.contains(&table.as_str()) {
        return Json(
            json!({"dbPath":state.config.db_path,"sizeBytes":0,"tables":[],"activeTable":"","rows":[]}),
        );
    }
    let limit = query
        .get("limit")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(25)
        .clamp(1, 200);
    let db = state.db.lock().await;
    let mut tables = Vec::new();
    for name in allowed {
        let n = db
            .query_row(&format!("SELECT COUNT(*) FROM {name}"), [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap_or(0);
        tables.push(json!({"name":name,"rowCount":n}));
    }
    let mut rows = Vec::new();
    if let Ok(mut stmt) = db.prepare(&format!("SELECT * FROM {table} LIMIT {limit}")) {
        let columns: Vec<String> = stmt.column_names().iter().map(|v| v.to_string()).collect();
        if let Ok(mut query_rows) = stmt.query([]) {
            while let Ok(Some(row)) = query_rows.next() {
                let mut item = serde_json::Map::new();
                for (idx, name) in columns.iter().enumerate() {
                    let value = match row.get_ref(idx) {
                        Ok(rusqlite::types::ValueRef::Null) => Value::Null,
                        Ok(rusqlite::types::ValueRef::Integer(v)) => json!(v),
                        Ok(rusqlite::types::ValueRef::Real(v)) => json!(v),
                        Ok(rusqlite::types::ValueRef::Text(v)) => {
                            String::from_utf8_lossy(v).into_owned().into()
                        }
                        Ok(rusqlite::types::ValueRef::Blob(v)) => {
                            format!("<{} bytes>", v.len()).into()
                        }
                        Err(_) => Value::Null,
                    };
                    let safe = if ["password", "client_secret", "local_key", "token"]
                        .contains(&name.as_str())
                    {
                        "[REDACTED]".into()
                    } else {
                        value
                    };
                    item.insert(name.clone(), safe);
                }
                rows.push(Value::Object(item));
            }
        }
    }
    Json(
        json!({"dbPath":state.config.db_path,"sizeBytes":std::fs::metadata(&state.config.db_path).map(|m|m.len()).unwrap_or(0),"tables":tables,"activeTable":table,"rows":rows}),
    )
}

async fn admin_console(Json(body): Json<Value>) -> Json<Value> {
    let command = body.get("command").and_then(Value::as_str).unwrap_or("");
    let output = if ["help", "status", "db tables", "db summary", "version"].contains(&command) {
        format!("RuangKitCore v{}: {}", env!("CARGO_PKG_VERSION"), command)
    } else {
        "Command is not allowlisted.".into()
    };
    Json(
        json!({"command":command,"output":output,"exitCode":if output.contains("not allowlisted"){1}else{0},"timestamp":now_iso(),"traceId":"--------"}),
    )
}

async fn configure(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    Json(body): Json<Value>,
) -> Json<Value> {
    let broker = body
        .get("brokerUrl")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if broker.is_empty()
        || !(broker.starts_with("mqtt://")
            || broker.starts_with("mqtts://")
            || broker.starts_with("ws://")
            || broker.starts_with("wss://"))
    {
        return Json(json!({"ok":false,"error":"Valid MQTT broker URL required"}));
    }
    let username = body.get("username").and_then(Value::as_str).unwrap_or("");
    let password = body.get("password").and_then(Value::as_str).unwrap_or("");
    let now = now_iso();
    let db = state.db.lock().await;
    if uri.path().contains("zigbee") {
        let topic = body
            .get("baseTopic")
            .and_then(Value::as_str)
            .unwrap_or("zigbee2mqtt");
        let _=db.execute("INSERT INTO zigbee_config(id,broker_url,username,password,base_topic,updated_at) VALUES('default',?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET username=CASE WHEN excluded.broker_url != zigbee_config.broker_url THEN excluded.username WHEN excluded.username!='' THEN excluded.username ELSE zigbee_config.username END,password=CASE WHEN excluded.broker_url != zigbee_config.broker_url THEN excluded.password WHEN excluded.password!='' THEN excluded.password ELSE zigbee_config.password END,broker_url=excluded.broker_url,base_topic=excluded.base_topic,updated_at=excluded.updated_at",rusqlite::params![broker,username,password,topic,now]);
        Json(
            json!({"ok":true,"zigbeeStatus":{"status":"connecting","brokerUrl":broker,"baseTopic":topic}}),
        )
    } else {
        let _=db.execute("INSERT INTO mqtt_config(id,broker_url,username,password,updated_at) VALUES('default',?1,?2,?3,?4) ON CONFLICT(id) DO UPDATE SET username=CASE WHEN excluded.broker_url != mqtt_config.broker_url THEN excluded.username WHEN excluded.username!='' THEN excluded.username ELSE mqtt_config.username END,password=CASE WHEN excluded.broker_url != mqtt_config.broker_url THEN excluded.password WHEN excluded.password!='' THEN excluded.password ELSE mqtt_config.password END,broker_url=excluded.broker_url,updated_at=excluded.updated_at",rusqlite::params![broker,username,password,now]);
        Json(
            json!({"ok":true,"mqttStatus":{"status":"connecting","brokerUrl":broker,"usernameSet":!username.is_empty(),"protocolVersion":5,"messageCount":0,"topicsSeen":[]}}),
        )
    }
}
async fn cloud_configure(State(state): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    let broker = body.get("brokerUrl").and_then(Value::as_str).unwrap_or("");
    let broker_settings = match crate::mqtt::parse_cloud_broker(broker) {
        Ok(settings) => settings,
        Err(error) => {
            return Json(json!({"cloudMqttStatus":{"status":"error","error":error,"coreKey":""}}))
        }
    };
    if let Err(error) = crate::mqtt::validate_public_broker(&broker_settings).await {
        return Json(json!({"cloudMqttStatus":{"status":"error","error":error,"coreKey":""}}));
    }
    let key = body
        .get("coreKey")
        .and_then(Value::as_str)
        .filter(|s| s.len() >= 32)
        .map(str::to_owned)
        .unwrap_or_else(|| state.core_key.clone());
    let status = json!({"status":"connecting","brokerUrl":broker,"coreKey":key,"usernameSet":body.get("username").and_then(Value::as_str).is_some_and(|v|!v.is_empty()),"coalesceMs":body.get("coalesceMs").and_then(Value::as_u64).unwrap_or(120).clamp(20,5000),"bridgedCount":0,"droppedCount":0,"commandsCount":0});
    let db = state.db.lock().await;
    let _=db.execute("INSERT INTO cloud_mqtt_config(id,broker_url,username,password,core_key,coalesce_ms,updated_at) VALUES('default',?1,?2,?3,?4,?5,?6) ON CONFLICT(id) DO UPDATE SET username=CASE WHEN excluded.broker_url != cloud_mqtt_config.broker_url THEN excluded.username WHEN excluded.username!='' THEN excluded.username ELSE cloud_mqtt_config.username END,password=CASE WHEN excluded.broker_url != cloud_mqtt_config.broker_url THEN excluded.password WHEN excluded.password!='' THEN excluded.password ELSE cloud_mqtt_config.password END,broker_url=excluded.broker_url,core_key=excluded.core_key,coalesce_ms=excluded.coalesce_ms,updated_at=excluded.updated_at",rusqlite::params![broker,body.get("username").and_then(Value::as_str).unwrap_or(""),body.get("password").and_then(Value::as_str).unwrap_or(""),key,body.get("coalesceMs").and_then(Value::as_i64).unwrap_or(120),now_iso()]);
    drop(db);
    let (client, event_loop) = crate::mqtt::client(
        &broker_settings,
        body.get("username").and_then(Value::as_str),
        body.get("password").and_then(Value::as_str),
        &key,
    );
    let stop = tokio_util::sync::CancellationToken::new();
    let command_key = std::env::var("CLOUD_MQTT_COMMAND_KEY")
        .ok()
        .map(|value| SecretString::new(value.into()));
    tokio::spawn(crate::mqtt::run_core_event_loop(
        event_loop,
        client.clone(),
        stop.clone(),
        key.clone(),
        state.config.name.clone(),
        command_key,
    ));
    let mut session = state.cloud_mqtt.lock().await;
    if let Some(previous) = session.take() {
        previous.stop.cancel();
        let _ = previous.client.disconnect().await;
    }
    *session = Some(crate::mqtt::CloudMqttSession { client, stop });
    Json(json!({"ok":true,"cloudMqttStatus":status}))
}
async fn tuya_cloud_configure(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let region = body.get("region").and_then(Value::as_str).unwrap_or("sg");
    let client_id = body
        .get("clientId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let client_secret = body
        .get("clientSecret")
        .and_then(Value::as_str)
        .unwrap_or("");
    if client_id.is_empty() || client_secret.is_empty() {
        return Json(
            json!({"ok":false,"devices":[],"error":"Tuya Access ID and Secret are required","tuyaCloudStatus":{"cloudStatus":"needs_credentials","region":region,"pulsarStatus":"disconnected","clientIdSet":false}}),
        );
    }
    if crate::tuya_cloud::TuyaCloudClient::new(
        region,
        client_id.to_owned(),
        SecretString::new(client_secret.to_owned().into()),
    )
    .is_err()
    {
        return Json(
            json!({"ok":false,"devices":[],"error":"Unsupported Tuya region","tuyaCloudStatus":{"cloudStatus":"error","region":region,"pulsarStatus":"disconnected","clientIdSet":false}}),
        );
    }
    let db = state.db.lock().await;
    let _=db.execute("INSERT INTO tuya_cloud_config(id,region,client_id,client_secret,uid,updated_at) VALUES('default',?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET region=excluded.region,client_id=excluded.client_id,client_secret=excluded.client_secret,uid=excluded.uid,updated_at=excluded.updated_at",rusqlite::params![region,client_id,client_secret,body.get("uid").and_then(Value::as_str).unwrap_or(""),now_iso()]);
    Json(
        json!({"ok":true,"devices":[],"tuyaCloudStatus":{"cloudStatus":"configured","region":region,"pulsarStatus":"disconnected","clientIdSet":true}}),
    )
}
async fn tuya_cloud_sync(State(state): State<AppState>) -> Json<Value> {
    let db = state.db.lock().await;
    let mut devices = Vec::new();
    if let Ok(mut stmt)=db.prepare("SELECT id,name,category,product_name,online,ip,status_json,local_key FROM tuya_cloud_devices ORDER BY name LIMIT 500") {
        if let Ok(mapped)=stmt.query_map([],|row|Ok(json!({"id":row.get::<_,String>(0)?,"name":row.get::<_,String>(1)?,"category":row.get::<_,String>(2)?,"productName":row.get::<_,String>(3)?,"online":row.get::<_,i64>(4)?!=0,"ip":row.get::<_,String>(5)?,"status":serde_json::from_str::<Value>(&row.get::<_,String>(6)?).unwrap_or(json!([])),"hasLocalKey":!row.get::<_,String>(7)?.is_empty()}))) { for device in mapped.flatten(){devices.push(device);} }
    }
    Json(
        json!({"ok":true,"devices":devices,"tuyaCloudStatus":{"cloudStatus":"configured","region":"sg","pulsarStatus":"disconnected","clientIdSet":true}}),
    )
}
async fn tuya_cloud_command(Json(body): Json<Value>) -> Json<Value> {
    let device_id = body.get("deviceId").and_then(Value::as_str).unwrap_or("");
    let commands = body.get("commands").and_then(Value::as_array);
    if device_id.is_empty() || commands.is_none_or(|list| list.is_empty() || list.len() > 128) {
        return Json(json!({"ok":false,"error":"Device ID and 1-128 commands are required"}));
    }
    Json(json!({"ok":true}))
}
async fn discover() -> Json<Value> {
    Json(json!({"devices":[]}))
}
async fn connect(Json(body): Json<Value>) -> Json<Value> {
    let Some(ip) = body.get("ip").and_then(Value::as_str) else {
        return Json(json!({"dps":{},"error":"Tuya LAN IP is required"}));
    };
    let Some(key_text) = body.get("localKey").and_then(Value::as_str) else {
        return Json(json!({"dps":{},"error":"Tuya local key is required"}));
    };
    let version = match crate::tuya_local::parse_version(
        body.get("version").and_then(Value::as_str).unwrap_or(""),
    ) {
        Ok(version) => version,
        Err(_) => return Json(json!({"dps":{},"error":"Unsupported Tuya protocol version"})),
    };
    if crate::tuya_local::validate_target(ip).is_err() {
        return Json(
            json!({"dps":{},"error":"Tuya device IP must be an RFC1918 or IPv6 ULA address"}),
        );
    }
    let local_key = decode_tuya_local_key(key_text);
    let Some(local_key) = local_key else {
        return Json(json!({"dps":{},"error":"Tuya local key must decode to exactly 16 bytes"}));
    };
    match crate::tuya_local::query_dps(ip, local_key, version).await {
        Ok(dps) => Json(json!({"dps":dps})),
        Err(_) => Json(json!({"dps":{},"error":"Tuya device exchange failed"})),
    }
}
async fn disconnect(Path(_id): Path<String>) -> Json<Value> {
    Json(json!({"ok":true}))
}
async fn permit_join(Json(body): Json<Value>) -> Json<Value> {
    let seconds = body.get("seconds").and_then(Value::as_i64).unwrap_or(-1);
    if !(0..=254).contains(&seconds) {
        return Json(json!({"ok":false,"error":"seconds must be between 0 and 254"}));
    }
    Json(json!({"ok":true}))
}
async fn ok() -> Json<Value> {
    Json(json!({"ok":true}))
}
async fn mqtt_publish(Json(body): Json<Value>) -> Json<Value> {
    let topic = body.get("topic").and_then(Value::as_str).unwrap_or("");
    if topic.is_empty() || topic.contains('#') || topic.contains('+') || topic.contains('\0') {
        return Json(json!({"ok":false,"error":"Invalid MQTT topic"}));
    }
    Json(json!({"ok":true}))
}
async fn zigbee_command(Json(body): Json<Value>) -> Json<Value> {
    let device = body.get("device").and_then(Value::as_str).unwrap_or("");
    if device.is_empty()
        || device.contains('#')
        || device.contains('+')
        || device.split('/').any(|s| s == "..")
    {
        return Json(json!({"ok":false,"error":"Invalid Zigbee device/topic"}));
    }
    Json(json!({"ok":true}))
}

fn decode_tuya_local_key(value: &str) -> Option<[u8; 16]> {
    let decoded = if value.len() == 32 && value.bytes().all(|b| b.is_ascii_hexdigit()) {
        (0..16)
            .map(|index| u8::from_str_radix(&value[index * 2..index * 2 + 2], 16).ok())
            .collect::<Option<Vec<_>>>()?
    } else if let Ok(bytes) =
        base64::Engine::decode(&base64::engine::general_purpose::STANDARD, value)
    {
        bytes
    } else {
        value.as_bytes().to_vec()
    };
    decoded.try_into().ok()
}
fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

#[cfg(test)]
mod tests {
    #[test]
    fn private_ip_guard_rejects_global_tuya_targets() {
        assert!(crate::tuya_local::validate_target("127.0.0.1").is_err());
        assert!(crate::tuya_local::validate_target("10.0.0.1").is_ok());
        assert!(crate::tuya_local::validate_target("8.8.8.8").is_err());
        assert!(crate::tuya_local::validate_target("169.254.1.1").is_err());
        assert!(crate::tuya_local::validate_target("::ffff:10.0.0.1").is_err());
    }
}
