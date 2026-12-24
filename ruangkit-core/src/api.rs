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
        .route("/api/v1/tuya/dps", post(tuya_dps))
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
    let cloud_key = cloud
        .as_ref()
        .and_then(|value| state.secrets.decrypt(&value.2).ok());
    let tuya_config = db
        .query_row(
            "SELECT region,client_id FROM tuya_cloud_config WHERE id='default'",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    !row.get::<_, String>(1)?.is_empty(),
                ))
            },
        )
        .ok();
    let tuya_cloud_devices = db
        .prepare("SELECT id,name,category,product_name,online,ip,local_key,status_json,updated_at FROM tuya_cloud_devices ORDER BY name LIMIT 1000")
        .and_then(|mut stmt| stmt.query_map([], |row| {
            let status: String = row.get(7)?;
            Ok(json!({"id":row.get::<_,String>(0)?,"name":row.get::<_,String>(1)?,"category":row.get::<_,String>(2)?,"productName":row.get::<_,String>(3)?,"online":row.get::<_,i64>(4)?!=0,"ip":row.get::<_,String>(5)?,"hasLocalKey":!row.get::<_,String>(6)?.is_empty(),"status":serde_json::from_str::<Value>(&status).unwrap_or_else(|_| json!([])),"updatedAtIso":row.get::<_,String>(8)?}))
        }).and_then(|rows| rows.collect::<rusqlite::Result<Vec<_>>>()))
        .unwrap_or_default();
    let tuya_devices = db
        .prepare("SELECT device_id,name,ip,version,dp_index,dp_code,dps_json,online FROM tuya_local_devices ORDER BY name LIMIT 1000")
        .and_then(|mut stmt| stmt.query_map([], |row| {
            let dps: String = row.get(6)?;
            Ok(json!({"deviceId":row.get::<_,String>(0)?,"name":row.get::<_,String>(1)?,"ip":row.get::<_,String>(2)?,"version":row.get::<_,String>(3)?,"dpIndex":row.get::<_,i64>(4)?,"dpCode":row.get::<_,String>(5)?,"dps":serde_json::from_str::<Value>(&dps).unwrap_or_else(|_| json!({})),"online":row.get::<_,i64>(7)?!=0}))
        }).and_then(|rows| rows.collect::<rusqlite::Result<Vec<_>>>()))
        .unwrap_or_default();
    let tuya_local_online = tuya_devices
        .iter()
        .filter(|device| device["online"] == true)
        .count();
    let zigbee_devices = db
        .prepare("SELECT ieee_address,friendly_name,online,metrics_json,model,updated_at FROM zigbee_devices ORDER BY friendly_name LIMIT 1000")
        .and_then(|mut stmt| stmt.query_map([], |row| {
            let metrics: String = row.get(3)?;
            Ok(json!({"ieeeAddress":row.get::<_,String>(0)?,"friendlyName":row.get::<_,String>(1)?,"online":row.get::<_,i64>(2)?!=0,"metrics":serde_json::from_str::<Value>(&metrics).unwrap_or_else(|_| json!({})),"model":row.get::<_,String>(4)?,"receivedAtIso":row.get::<_,String>(5)?}))
        }).and_then(|rows| rows.collect::<rusqlite::Result<Vec<_>>>()))
        .unwrap_or_default();
    let logs = db
        .prepare("SELECT id,timestamp,level,module,device_id,message,traceparent FROM core_logs ORDER BY seq DESC LIMIT 120")
        .and_then(|mut stmt| stmt.query_map([], |row| Ok(json!({"id":row.get::<_,String>(0)?,"timestamp":row.get::<_,String>(1)?,"level":row.get::<_,String>(2)?,"module":row.get::<_,String>(3)?,"deviceId":row.get::<_,String>(4)?,"message":row.get::<_,String>(5)?,"traceparent":row.get::<_,String>(6)?}))).and_then(|rows| rows.collect::<rusqlite::Result<Vec<_>>>()))
        .unwrap_or_default();
    let local_status = state.local_status.lock().await;
    let mqtt_state = local_status
        .get("mqtt")
        .map(String::as_str)
        .unwrap_or(if mqtt.is_some() {
            "connecting"
        } else {
            "needs_credentials"
        });
    let zigbee_state = local_status
        .get("zigbee")
        .map(String::as_str)
        .unwrap_or("disconnected");
    Json(json!({
        "version": env!("CARGO_PKG_VERSION"), "coreName": state.config.name, "uptimeSec": state.booted_at.elapsed().as_secs(),
        "coreKey": cloud_key.as_deref(),
        "mqttStatus": {"status":mqtt_state,"brokerUrl":mqtt.as_ref().map(|v|v.0.as_str()).unwrap_or(""),"usernameSet":mqtt.as_ref().is_some_and(|v|v.1),"protocolVersion":5,"messageCount":0,"topicsSeen":[]},
        "cloudMqttStatus":{"status":if cloud.is_some(){"connecting"}else{"disconnected"},"brokerUrl":cloud.as_ref().map(|v|v.0.as_str()).unwrap_or(""),"coreKey":cloud_key.as_deref().unwrap_or(""),"usernameSet":cloud.as_ref().is_some_and(|v|v.1),"coalesceMs":cloud.as_ref().map(|v|v.3).unwrap_or(120),"bridgedCount":0,"droppedCount":0,"commandsCount":0},
        "tuyaCloudStatus":{"cloudStatus":if tuya_config.as_ref().is_some_and(|config| config.1){"configured"}else{"needs_credentials"},"region":tuya_config.as_ref().map(|config|config.0.as_str()).unwrap_or("sg"),"pulsarStatus":"disconnected","clientIdSet":tuya_config.as_ref().is_some_and(|config|config.1)},"tuyaCloudDevices":tuya_cloud_devices,"tuyaLocalOnline":tuya_local_online,"discoveredLan":[],"tuyaDevices":tuya_devices,"zigbeeOnline":zigbee_state=="connected","zigbeePermitJoinSeconds":0,"zigbeeDevices":zigbee_devices,"logs":logs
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
                    let safe = if [
                        "username",
                        "password",
                        "client_secret",
                        "local_key",
                        "token",
                        "core_key",
                    ]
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
    let persist_result = if is_zigbee {
        let topic = body
            .get("baseTopic")
            .and_then(Value::as_str)
            .unwrap_or("zigbee2mqtt");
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
    start_local_telemetry(&state, is_zigbee, &zigbee_filter).await;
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

async fn start_local_telemetry(state: &AppState, zigbee: bool, filter: &str) {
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
        .ok()
    };
    let Some((url, encrypted_user, encrypted_password)) = row else {
        state
            .local_status
            .lock()
            .await
            .insert(status_key.to_owned(), "error".into());
        return;
    };
    let (Ok(username), Ok(password), Ok(parsed)) = (
        state.secrets.decrypt(&encrypted_user),
        state.secrets.decrypt(&encrypted_password),
        reqwest::Url::parse(&url),
    ) else {
        state
            .local_status
            .lock()
            .await
            .insert(status_key.to_owned(), "error".into());
        return;
    };
    let Some(host) = parsed.host_str() else {
        state
            .local_status
            .lock()
            .await
            .insert(status_key.to_owned(), "error".into());
        return;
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
        return;
    };
    let settings = crate::mqtt::BrokerSettings {
        host: host.to_owned(),
        port,
        tls,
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
    let status_key = status_key.to_owned();
    let filter = filter.to_owned();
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
}

pub(crate) async fn restore_saved_sessions(state: &AppState) {
    let (mqtt_configured, zigbee_base, cloud) = {
        let db = state.db.lock().await;
        let mqtt = db
            .query_row(
                "SELECT broker_url FROM mqtt_config WHERE id='default'",
                [],
                |row| row.get::<_, String>(0),
            )
            .ok();
        let zigbee = db
            .query_row(
                "SELECT broker_url,base_topic FROM zigbee_config WHERE id='default'",
                [],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .ok();
        let cloud = db.query_row("SELECT broker_url,username,password,core_key,coalesce_ms FROM cloud_mqtt_config WHERE id='default'", [], |row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?,row.get::<_,String>(3)?,row.get::<_,i64>(4)?))).ok();
        (mqtt, zigbee, cloud)
    };
    if mqtt_configured
        .as_deref()
        .is_some_and(|url| !url.is_empty())
    {
        start_local_telemetry(state, false, "#").await;
    }
    if let Some((url, base)) = zigbee_base.filter(|(url, _)| !url.is_empty()) {
        let _ = url;
        start_local_telemetry(state, true, &format!("{base}/#")).await;
    }
    if let Some((broker, username, password, stored_key, coalesce)) =
        cloud.filter(|(url, ..)| !url.is_empty())
    {
        let (Ok(username), Ok(password), Ok(key)) = (
            state.secrets.decrypt(&username),
            state.secrets.decrypt(&password),
            state.secrets.decrypt(&stored_key),
        ) else {
            return;
        };
        let _ = cloud_configure(State(state.clone()), Json(json!({"brokerUrl":broker,"username":username,"password":password,"coreKey":key,"coalesceMs":coalesce}))).await;
    }
    let devices = {
        let db = state.db.lock().await;
        let mut stmt = match db.prepare(
            "SELECT device_id,local_key,ip,version FROM tuya_local_devices WHERE online!=0",
        ) {
            Ok(stmt) => stmt,
            Err(_) => return,
        };
        let mapped = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        });
        match mapped {
            Ok(rows) => rows.flatten().collect::<Vec<_>>(),
            Err(_) => return,
        }
    };
    for (device_id, encrypted_key, ip, version) in devices {
        let (Ok(key_text), Ok(version)) = (
            state.secrets.decrypt(&encrypted_key),
            crate::tuya_local::parse_version(&version),
        ) else {
            continue;
        };
        if let Some(key) = decode_tuya_local_key(&key_text) {
            start_tuya_session(state, device_id, ip, key, version).await;
        }
    }
}

async fn cloud_configure(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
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
async fn tuya_cloud_configure(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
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
        return (StatusCode::BAD_REQUEST, Json(
            json!({"ok":false,"devices":[],"error":"Tuya Access ID and Secret are required","tuyaCloudStatus":{"cloudStatus":"needs_credentials","region":region,"pulsarStatus":"disconnected","clientIdSet":false}}),
        )).into_response();
    }
    if crate::tuya_cloud::TuyaCloudClient::new(
        region,
        client_id.to_owned(),
        SecretString::new(client_secret.to_owned().into()),
    )
    .is_err()
    {
        return (StatusCode::BAD_REQUEST, Json(
            json!({"ok":false,"devices":[],"error":"Unsupported Tuya region","tuyaCloudStatus":{"cloudStatus":"error","region":region,"pulsarStatus":"disconnected","clientIdSet":false}}),
        )).into_response();
    }
    let encrypted_secret = match state.secrets.encrypt(client_secret) {
        Ok(secret) => secret,
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"ok":false,"error":"Could not protect Tuya credentials"})),
            )
                .into_response()
        }
    };
    let db = state.db.lock().await;
    if db.execute("INSERT INTO tuya_cloud_config(id,region,client_id,client_secret,uid,updated_at) VALUES('default',?1,?2,?3,?4,?5) ON CONFLICT(id) DO UPDATE SET region=excluded.region,client_id=excluded.client_id,client_secret=excluded.client_secret,uid=excluded.uid,updated_at=excluded.updated_at",rusqlite::params![region,client_id,encrypted_secret,body.get("uid").and_then(Value::as_str).unwrap_or(""),now_iso()]).is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"ok":false,"error":"Could not persist Tuya Cloud configuration"}))).into_response();
    }
    Json(
        json!({"ok":true,"devices":[],"tuyaCloudStatus":{"cloudStatus":"configured","region":region,"pulsarStatus":"disconnected","clientIdSet":true}}),
    ).into_response()
}
async fn tuya_cloud_sync(State(state): State<AppState>) -> Response {
    let (client, uid, region) = match tuya_cloud_client(&state).await {
        Ok(value) => value,
        Err(error) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"ok":false,"error":error})),
            )
                .into_response()
        }
    };
    let devices = match client
        .sync_devices(if uid.is_empty() { None } else { Some(&uid) })
        .await
    {
        Ok(devices) => devices,
        Err(_) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(json!({"ok":false,"error":"Tuya Cloud sync failed"})),
            )
                .into_response()
        }
    };
    let now = now_iso();
    let db = state.db.lock().await;
    for device in &devices {
        let status = serde_json::to_string(&device.status).unwrap_or_else(|_| "[]".into());
        if db.execute("INSERT INTO tuya_cloud_devices(id,name,category,product_name,online,ip,status_json,local_key,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,'',?8) ON CONFLICT(id) DO UPDATE SET name=excluded.name,category=excluded.category,product_name=excluded.product_name,online=excluded.online,ip=excluded.ip,status_json=excluded.status_json,updated_at=excluded.updated_at", rusqlite::params![device.id,device.name,device.category,device.product_name,device.online as i64,device.ip,status,now]).is_err() {
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"ok":false,"error":"Could not persist Tuya Cloud devices"}))).into_response();
        }
    }
    drop(db);
    if let Some(sender) = state.telemetry.lock().await.clone() {
        for device in &devices {
            let metrics: serde_json::Map<String, Value> = device
                .status
                .iter()
                .map(|status| (status.code.clone(), status.value.clone()))
                .collect();
            let packet = json!({"kind":"tuya_conn","deviceId":device.id,"metrics":metrics,"online":device.online,"receivedAtIso":now});
            let _ = sender.try_send(format!("tuya_conn::{}:", device.id), packet);
        }
    }
    Json(json!({"ok":true,"devices":devices,"tuyaCloudStatus":{"cloudStatus":"connected","region":region,"pulsarStatus":"disconnected","clientIdSet":true}})).into_response()
}
async fn tuya_cloud_command(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let device_id = body.get("deviceId").and_then(Value::as_str).unwrap_or("");
    let commands = body.get("commands").and_then(Value::as_array);
    if device_id.is_empty() || commands.is_none_or(|list| list.is_empty() || list.len() > 128) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Device ID and 1-128 commands are required"})),
        )
            .into_response();
    }
    let commands: Vec<crate::tuya_cloud::TuyaCloudCommand> =
        match parse_tuya_commands(&Value::Array(commands.cloned().unwrap_or_default())) {
            Ok(commands) => commands,
            Err(_) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({"ok":false,"error":"Invalid Tuya commands"})),
                )
                    .into_response()
            }
        };
    let (client, _, _) = match tuya_cloud_client(&state).await {
        Ok(value) => value,
        Err(error) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"ok":false,"error":error})),
            )
                .into_response()
        }
    };
    match client.send_commands(device_id, &commands).await {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(_) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({"ok":false,"error":"Tuya Cloud command failed"})),
        )
            .into_response(),
    }
}
async fn discover(Json(body): Json<Value>) -> Response {
    let subnet = body.get("subnet").and_then(Value::as_str).unwrap_or("");
    let target = match discovery_broadcast(subnet) {
        Ok(target) => target,
        Err(error) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"ok":false,"error":error})),
            )
                .into_response()
        }
    };
    match discover_on_udp(target, 6667).await {
        Ok(devices) => Json(json!({"ok":true,"devices":devices})).into_response(),
        Err(_) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({"ok":false,"error":"Tuya LAN discovery failed"})),
        )
            .into_response(),
    }
}

fn discovery_broadcast(cidr: &str) -> Result<std::net::SocketAddr, &'static str> {
    use std::net::{Ipv4Addr, SocketAddr};
    let (address, prefix) = cidr
        .split_once('/')
        .ok_or("A private IPv4 subnet (CIDR) is required")?;
    let ip: Ipv4Addr = address.parse().map_err(|_| "Invalid IPv4 subnet")?;
    let prefix: u32 = prefix.parse().map_err(|_| "Invalid subnet prefix")?;
    let private = ip.is_private();
    if !private || !(24..=32).contains(&prefix) {
        return Err("Discovery is restricted to private IPv4 subnets of /24 or smaller");
    }
    let mask = if prefix == 32 {
        u32::MAX
    } else {
        u32::MAX << (32 - prefix)
    };
    let network = u32::from(ip) & mask;
    let broadcast = network | !mask;
    Ok(SocketAddr::from((Ipv4Addr::from(broadcast), 6667)))
}

async fn discover_on_udp(target: std::net::SocketAddr, port: u16) -> std::io::Result<Vec<Value>> {
    discover_on_udp_inner(target, port, false).await
}

async fn discover_on_udp_inner(
    target: std::net::SocketAddr,
    port: u16,
    allow_loopback_test: bool,
) -> std::io::Result<Vec<Value>> {
    use tokio::net::UdpSocket;
    let socket = UdpSocket::bind("0.0.0.0:0").await?;
    socket.set_broadcast(true)?;
    let target = std::net::SocketAddr::new(target.ip(), port);
    let probe = br#"{"from":"app","ip":"0.0.0.0","uuid":"ruangkit-core","mtime":0,"encrypt":false,"productKey":""}"#;
    socket.send_to(probe, target).await?;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
    let mut devices = std::collections::BTreeMap::new();
    let mut buffer = [0u8; 4096];
    loop {
        let now = tokio::time::Instant::now();
        if now >= deadline || devices.len() >= 256 {
            break;
        }
        let Ok(Ok((size, peer))) =
            tokio::time::timeout(deadline - now, socket.recv_from(&mut buffer)).await
        else {
            break;
        };
        if size == 0 || size > buffer.len() {
            continue;
        }
        if let Some((id, device)) =
            parse_discovery_response(&buffer[..size], peer.ip(), allow_loopback_test)
        {
            devices.insert(id, device);
        }
    }
    Ok(devices.into_values().collect())
}

fn parse_discovery_response(
    bytes: &[u8],
    peer: std::net::IpAddr,
    allow_loopback_test: bool,
) -> Option<(String, Value)> {
    if !(allow_loopback_test && peer.is_loopback()) {
        crate::tuya_local::validate_target(&peer.to_string()).ok()?;
    }
    let value: Value = serde_json::from_slice(bytes).ok()?;
    let id = value
        .get("gwId")
        .or_else(|| value.get("id"))
        .and_then(Value::as_str)?;
    if id.is_empty() || id.len() > 128 {
        return None;
    }
    Some((
        id.to_owned(),
        json!({"id":id,"ip":peer.to_string(),"version":value.get("version").and_then(Value::as_str).unwrap_or("")}),
    ))
}
async fn connect(State(state): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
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
        Ok(dps) => {
            let device_id = body
                .get("deviceId")
                .and_then(Value::as_str)
                .unwrap_or(ip)
                .to_owned();
            let encrypted_key = match state.secrets.encrypt(key_text) {
                Ok(value) => value,
                Err(_) => {
                    return Json(json!({"dps":{} ,"error":"Could not protect Tuya local key"}))
                }
            };
            let dps_json = serde_json::to_string(&dps).unwrap_or_else(|_| "{}".to_owned());
            let db = state.db.lock().await;
            if db.execute(
                "INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,dp_index,dp_code,dps_json,online,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,1,?9) ON CONFLICT(device_id) DO UPDATE SET local_key=excluded.local_key,ip=excluded.ip,version=excluded.version,name=excluded.name,dp_index=excluded.dp_index,dp_code=excluded.dp_code,dps_json=excluded.dps_json,online=1,updated_at=excluded.updated_at",
                rusqlite::params![device_id, encrypted_key, ip, body.get("version").and_then(Value::as_str).unwrap_or(""), body.get("name").and_then(Value::as_str).unwrap_or(""), body.get("dpIndex").and_then(Value::as_i64).unwrap_or(1), body.get("dpCode").and_then(Value::as_str).unwrap_or(""), dps_json, now_iso()],
            ).is_err() {
                return Json(json!({"dps":{} ,"error":"Could not persist Tuya local session"}));
            }
            drop(db);
            start_tuya_session(&state, device_id.clone(), ip.to_owned(), local_key, version).await;
            if let Some(sender) = state.telemetry.lock().await.clone() {
                let packet = json!({"kind":"tuya_local","deviceId":device_id,"dps":dps,"online":true,"receivedAtIso":now_iso()});
                let _ = sender
                    .send(format!("tuya_local:::{}:", device_id), packet)
                    .await;
            }
            Json(json!({"dps":dps}))
        }
        Err(_) => Json(json!({"dps":{},"error":"Tuya device exchange failed"})),
    }
}

async fn start_tuya_session(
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

async fn tuya_dps(State(state): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    connect(State(state), Json(body)).await
}
async fn disconnect(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    if id.is_empty() || id.len() > 128 || id.contains(['/', '\\', '\0']) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Invalid Tuya device ID"})),
        )
            .into_response();
    }
    let cancelled = {
        let mut sessions = state.tuya_sessions.lock().await;
        cancel_tuya_session(&mut sessions, &id)
    };
    match cancelled {
        true => {
            let db = state.db.lock().await;
            if db
                .execute(
                    "UPDATE tuya_local_devices SET online=0,updated_at=?2 WHERE device_id=?1",
                    rusqlite::params![id, now_iso()],
                )
                .is_err()
            {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({"ok":false,"error":"Could not persist Tuya disconnect"})),
                )
                    .into_response();
            }
            Json(json!({"ok":true,"deviceId":id})).into_response()
        }
        false => (
            StatusCode::NOT_FOUND,
            Json(json!({"ok":false,"error":"Tuya session not found"})),
        )
            .into_response(),
    }
}

fn cancel_tuya_session(
    sessions: &mut std::collections::HashMap<String, tokio_util::sync::CancellationToken>,
    id: &str,
) -> bool {
    if let Some(stop) = sessions.remove(id) {
        stop.cancel();
        true
    } else {
        false
    }
}
async fn permit_join(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let seconds = body.get("seconds").and_then(Value::as_i64).unwrap_or(-1);
    if !(0..=254).contains(&seconds) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"seconds must be between 0 and 254"})),
        )
            .into_response();
    }
    let base = match zigbee_base_topic(&state).await {
        Ok(base) => base,
        Err(message) => return unsupported(&message).into_response(),
    };
    match publish_configured_mqtt(
        &state,
        true,
        &format!("{base}/bridge/request/permit_join"),
        json!({"time":seconds}),
    )
    .await
    {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(message) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({"ok":false,"error":message})),
        )
            .into_response(),
    }
}
async fn mqtt_publish(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let topic = body.get("topic").and_then(Value::as_str).unwrap_or("");
    if topic.is_empty() || topic.contains('#') || topic.contains('+') || topic.contains('\0') {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Invalid MQTT topic"})),
        )
            .into_response();
    }
    let payload = body.get("payload").cloned().unwrap_or(Value::Null);
    match publish_configured_mqtt(&state, false, topic, payload).await {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(message) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({"ok":false,"error":message})),
        )
            .into_response(),
    }
}
async fn zigbee_command(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let device = body.get("device").and_then(Value::as_str).unwrap_or("");
    if device.is_empty()
        || device.contains('#')
        || device.contains('+')
        || device.split('/').any(|s| s == "..")
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"error":"Invalid Zigbee device/topic"})),
        )
            .into_response();
    }
    let base = match zigbee_base_topic(&state).await {
        Ok(base) => base,
        Err(message) => return unsupported(&message).into_response(),
    };
    let payload = body.get("payload").cloned().unwrap_or(Value::Null);
    match publish_configured_mqtt(&state, true, &format!("{base}/{device}/set"), payload).await {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(message) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({"ok":false,"error":message})),
        )
            .into_response(),
    }
}

async fn publish_configured_mqtt(
    state: &AppState,
    zigbee: bool,
    topic: &str,
    payload: Value,
) -> Result<(), String> {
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
        .map_err(|_| "MQTT broker is not configured".to_owned())?
    };
    let username = state
        .secrets
        .decrypt(&row.1)
        .map_err(|_| "MQTT credentials cannot be decrypted".to_owned())?;
    let password = state
        .secrets
        .decrypt(&row.2)
        .map_err(|_| "MQTT credentials cannot be decrypted".to_owned())?;
    let parsed =
        reqwest::Url::parse(&row.0).map_err(|_| "MQTT broker URL is invalid".to_owned())?;
    if !matches!(parsed.scheme(), "mqtt" | "mqtts") {
        return Err("MQTT broker must use mqtt:// or mqtts://".into());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "MQTT broker host is missing".to_owned())?;
    let settings = crate::mqtt::BrokerSettings {
        host: host.to_owned(),
        port: parsed.port().unwrap_or(if parsed.scheme() == "mqtts" {
            8883
        } else {
            1883
        }),
        tls: parsed.scheme() == "mqtts",
        client_id: format!("ruangkit-pub-{}", uuid::Uuid::new_v4()),
    };
    let (client, mut event_loop) = local_mqtt_client(&settings, &username, &password);
    let payload = if payload.is_string() {
        payload.as_str().unwrap_or_default().as_bytes().to_vec()
    } else {
        payload.to_string().into_bytes()
    };
    if payload.len() > 64 * 1024 {
        return Err("MQTT payload exceeds 64 KiB".into());
    }
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        let mut published = false;
        loop {
            match event_loop
                .poll()
                .await
                .map_err(|_| "MQTT broker connection failed".to_owned())?
            {
                rumqttc::Event::Incoming(rumqttc::Incoming::ConnAck(_)) if !published => {
                    client
                        .publish(topic, rumqttc::QoS::AtLeastOnce, false, payload.clone())
                        .await
                        .map_err(|_| "MQTT publish failed".to_owned())?;
                    published = true;
                }
                rumqttc::Event::Incoming(rumqttc::Incoming::PubAck(_)) if published => {
                    return Ok(())
                }
                _ => {}
            }
        }
    })
    .await
    .map_err(|_| "MQTT connection timed out".to_owned())?
}

fn local_mqtt_client(
    settings: &crate::mqtt::BrokerSettings,
    username: &str,
    password: &str,
) -> (rumqttc::AsyncClient, rumqttc::EventLoop) {
    let mut options = rumqttc::MqttOptions::new(&settings.client_id, &settings.host, settings.port);
    if !username.is_empty() {
        options.set_credentials(username, password);
    }
    if settings.tls {
        options.set_transport(rumqttc::Transport::Tls(rumqttc::TlsConfiguration::default()));
    }
    options.set_keep_alive(std::time::Duration::from_secs(30));
    rumqttc::AsyncClient::new(options, 128)
}

async fn zigbee_base_topic(state: &AppState) -> Result<String, String> {
    let db = state.db.lock().await;
    db.query_row(
        "SELECT base_topic FROM zigbee_config WHERE id='default'",
        [],
        |row| row.get(0),
    )
    .map_err(|_| "Zigbee coordinator is not configured".to_owned())
}

async fn tuya_cloud_client(
    state: &AppState,
) -> Result<(crate::tuya_cloud::TuyaCloudClient, String, String), String> {
    let row = {
        let db = state.db.lock().await;
        db.query_row(
            "SELECT region,client_id,client_secret,uid FROM tuya_cloud_config WHERE id='default'",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )
        .map_err(|_| "Tuya Cloud credentials are not configured".to_owned())?
    };
    let secret = state
        .secrets
        .decrypt(&row.2)
        .map_err(|_| "Tuya Cloud credential cannot be decrypted".to_owned())?;
    let client =
        crate::tuya_cloud::TuyaCloudClient::new(&row.0, row.1, SecretString::new(secret.into()))
            .map_err(|_| "Tuya Cloud region or credentials are invalid".to_owned())?;
    Ok((client, row.3, row.0))
}

fn parse_tuya_commands(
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

async fn dispatch_cloud_command(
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
            let response = tuya_cloud_configure(State(state.clone()), Json(payload.clone())).await;
            if !response.status().is_success() {
                Err("Tuya Cloud configuration failed".into())
            } else {
                let synced = tuya_cloud_sync(State(state.clone())).await;
                if synced.status().is_success() {
                    Ok(())
                } else {
                    Err("Tuya Cloud device sync failed".into())
                }
            }
        }
        "tuya:cloud:sync" => {
            let response = tuya_cloud_sync(State(state.clone())).await;
            if response.status().is_success() {
                Ok(())
            } else {
                Err("Tuya Cloud device sync failed".into())
            }
        }
        "tuya:local:discover" => {
            let subnet = std::env::var("TUYA_LAN_SUBNET").map_err(|_| "TUYA_LAN_SUBNET must specify a private /24-or-smaller LAN for cloud-triggered discovery")?;
            let response = discover(Json(json!({"subnet":subnet}))).await;
            if response.status().is_success() {
                Ok(())
            } else {
                Err("Tuya LAN discovery failed".into())
            }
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
                    .ok()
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
            let response = connect(State(state.clone()), Json(body)).await;
            if response.0.get("error").is_some() {
                Err("Tuya local connect failed".into())
            } else {
                Ok(())
            }
        }
        "tuya:local:disconnect" => {
            let device_id = payload
                .get("deviceId")
                .and_then(Value::as_str)
                .ok_or("Tuya device ID is required")?;
            let response = disconnect(State(state.clone()), Path(device_id.to_owned())).await;
            if response.status().is_success() {
                Ok(())
            } else {
                Err("Tuya local session not found".into())
            }
        }
        "tuya:dps" => {
            let ip = payload
                .get("ip")
                .and_then(Value::as_str)
                .ok_or("Tuya LAN IP is required")?;
            let key = payload
                .get("localKey")
                .and_then(Value::as_str)
                .and_then(decode_tuya_local_key)
                .ok_or("Tuya local key must be 16 bytes")?;
            let version = crate::tuya_local::parse_version(
                payload.get("version").and_then(Value::as_str).unwrap_or(""),
            )
            .map_err(|_| "Unsupported Tuya protocol version")?;
            let dps = crate::tuya_local::query_dps(ip, key, version)
                .await
                .map_err(|_| "Tuya device exchange failed".to_owned())?;
            let device_id = payload
                .get("deviceId")
                .and_then(Value::as_str)
                .unwrap_or(ip)
                .to_owned();
            start_tuya_session(&state, device_id.clone(), ip.to_owned(), key, version).await;
            if let Some(sender) = state.telemetry.lock().await.clone() {
                let packet = json!({"kind":"tuya_local","deviceId":device_id,"dps":dps,"online":true,"receivedAtIso":now_iso()});
                let _ = sender
                    .send(format!("tuya_local::{}:", device_id), packet)
                    .await;
            }
            Ok(())
        }
        _ => Err(format!("Unsupported cloud command action: {action}")),
    };
    if result.is_ok() && action != "state:sync" {
        publish_node_state(&state, &client, &core_key, &core_name).await?;
    }
    result
}

async fn publish_node_state(
    state: &AppState,
    client: &rumqttc::AsyncClient,
    core_key: &str,
    core_name: &str,
) -> Result<(), String> {
    let snapshot = get_state(State(state.clone())).await.0;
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

fn unsupported(message: &str) -> (StatusCode, Json<Value>) {
    (
        StatusCode::NOT_IMPLEMENTED,
        Json(json!({"ok":false,"error":message,"type":"about:blank","status":501})),
    )
}

fn resolve_cloud_credentials(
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
    fn cloud_credentials_reuse_only_on_same_broker_and_fail_closed_on_bad_ciphertext() {
        let secrets = crate::secret_store::SecretStore::from_environment(true).unwrap();
        let username = secrets.encrypt("broker-user").unwrap();
        let password = secrets.encrypt("broker-pass").unwrap();
        assert_eq!(
            super::resolve_cloud_credentials(true, Some((&username, &password)), "", "", &secrets)
                .unwrap(),
            ("broker-user".to_owned(), "broker-pass".to_owned())
        );
        assert_eq!(
            super::resolve_cloud_credentials(false, Some((&username, &password)), "", "", &secrets)
                .unwrap(),
            (String::new(), String::new())
        );
        assert!(super::resolve_cloud_credentials(
            true,
            Some(("rksec:v1:bad", "")),
            "",
            "",
            &secrets
        )
        .is_err());
    }

    #[test]
    fn private_ip_guard_rejects_global_tuya_targets() {
        assert!(crate::tuya_local::validate_target("127.0.0.1").is_err());
        assert!(crate::tuya_local::validate_target("10.0.0.1").is_ok());
        assert!(crate::tuya_local::validate_target("8.8.8.8").is_err());
        assert!(crate::tuya_local::validate_target("169.254.1.1").is_err());
        assert!(crate::tuya_local::validate_target("::ffff:10.0.0.1").is_err());
    }

    #[test]
    fn tuya_discovery_is_private_bounded_and_filters_untrusted_responses() {
        assert_eq!(
            super::discovery_broadcast("192.168.10.12/24")
                .unwrap()
                .to_string(),
            "192.168.10.255:6667"
        );
        assert!(super::discovery_broadcast("8.8.8.0/24").is_err());
        assert!(super::discovery_broadcast("192.168.10.0/16").is_err());
        let response = br#"{"gwId":"device-1","version":"3.5"}"#;
        assert!(
            super::parse_discovery_response(response, "192.168.10.4".parse().unwrap(), false)
                .is_some()
        );
        assert!(
            super::parse_discovery_response(response, "8.8.8.8".parse().unwrap(), false).is_none()
        );
        assert!(super::parse_discovery_response(
            b"not-json",
            "192.168.10.4".parse().unwrap(),
            false
        )
        .is_none());
    }

    #[tokio::test]
    async fn mock_udp_tuya_discovery_stays_on_requested_local_target() {
        use tokio::net::UdpSocket;
        let server = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let addr = server.local_addr().unwrap();
        let responder = tokio::spawn(async move {
            let mut probe = [0u8; 256];
            let (_, peer) = server.recv_from(&mut probe).await.unwrap();
            server
                .send_to(br#"{"gwId":"device-mock","version":"3.3"}"#, peer)
                .await
                .unwrap();
        });
        let devices = super::discover_on_udp_inner(addr, addr.port(), true)
            .await
            .unwrap();
        responder.await.unwrap();
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0]["id"], "device-mock");
    }

    #[tokio::test]
    async fn tuya_disconnect_cancels_the_tracked_device_task() {
        let token = tokio_util::sync::CancellationToken::new();
        let mut sessions = std::collections::HashMap::new();
        sessions.insert("device-1".into(), token.clone());
        assert!(super::cancel_tuya_session(&mut sessions, "device-1"));
        assert!(token.is_cancelled());
        assert!(!super::cancel_tuya_session(&mut sessions, "device-1"));
    }
}
