use crate::AppState;
use axum::{extract::State, Json};
use serde_json::{json, Value};

use super::util::now_iso;
pub(super) async fn root_meta(State(state): State<AppState>) -> Json<Value> {
    Json(
        json!({"service":"ruangkit-core","mode":"headless","version":env!("CARGO_PKG_VERSION"),"coreName":state.config.name,"status":"ok","openapi":"/openapi.json","cli":"ruangkit-core tui","endpoints":["GET /health","GET /openapi.json","GET /api/v1/state","GET /api/v1/logs","GET /api/v1/admin/db","POST /api/v1/admin/console","POST /api/v1/cloud-mqtt/configure","POST /api/v1/mqtt/configure","POST /api/v1/mqtt/publish","POST /api/v1/tuya/cloud/configure","POST /api/v1/tuya/cloud/sync","POST /api/v1/tuya/cloud/command","POST /api/v1/tuya/discover","POST /api/v1/tuya/connect","POST /api/v1/tuya/dps","DELETE /api/v1/tuya/devices/{id}","POST /api/v1/zigbee/configure","POST /api/v1/zigbee/permit-join","POST /api/v1/zigbee/command"]}),
    )
}
#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct HealthResponse {
    status: String,
    timestamp: String,
}

#[utoipa::path(get, path = "/health", responses((status = 200, body = HealthResponse)))]
pub(super) async fn documented_health() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok".into(),
        timestamp: now_iso(),
    })
}

#[derive(utoipa::OpenApi)]
#[openapi(paths(documented_health), components(schemas(HealthResponse)))]
#[allow(dead_code)]
pub struct ApiDoc;

pub(super) async fn openapi() -> Json<Value> {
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
