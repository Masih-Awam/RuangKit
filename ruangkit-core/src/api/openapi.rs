#![allow(dead_code)]
use crate::domain::{
    Availability, Capability, CapabilityAccess, CapabilityKind, CommandRequest, CommandStatus,
    CommandView, DeviceStateView, DeviceView, ValueType,
};
use axum::{extract::State, Json};
use serde_json::{json, Value};
use utoipa::OpenApi;

use super::devices::{CapabilitiesResponse, DeviceListResponse};
use super::integrations::{HaIntegrationRequest, MqttIntegrationRequest};
use super::util::now_iso;

pub(super) async fn root_meta(State(state): State<AppState>) -> Json<Value> {
    Json(json!({
        "service": "ruangkit-core",
        "mode": "headless",
        "version": env!("CARGO_PKG_VERSION"),
        "coreName": state.config.name,
        "coreId": state.core_id,
        "status": "ok",
        "openapi": "/openapi.json",
        "cli": "ruangkit-core devices|integration|tokens|identity help",
        "endpoints": [
            "GET /health", "GET /openapi.json", "GET /api/v1/devices",
            "GET /api/v1/devices/{id}", "GET /api/v1/devices/{id}/state",
            "POST /api/v1/devices/{id}/command", "GET /api/v1/commands/{id}",
            "GET /api/v1/adapters", "GET /api/v1/capabilities",
            "GET /api/v1/state", "GET /api/v1/logs", "GET /api/v1/admin/db",
            "POST /api/v1/admin/console", "POST /api/v1/cloud-mqtt/configure",
            "POST /api/v1/mqtt/configure", "POST /api/v1/mqtt/publish",
            "POST /api/v1/tuya/cloud/configure", "POST /api/v1/tuya/cloud/sync",
            "POST /api/v1/tuya/cloud/command", "POST /api/v1/tuya/discover",
            "POST /api/v1/tuya/connect", "POST /api/v1/tuya/dps",
            "DELETE /api/v1/tuya/devices/{id}", "POST /api/v1/zigbee/configure",
            "POST /api/v1/zigbee/permit-join", "POST /api/v1/zigbee/command",
            "GET /api/v1/integrations", "PUT /api/v1/integrations/mqtt",
            "PUT /api/v1/integrations/home-assistant", "GET/POST /api/v1/tokens"
        ]
    }))
}

use crate::AppState;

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

#[derive(serde::Serialize, utoipa::ToSchema)]
pub(super) struct ProblemDetailSchema {
    #[schema(example = "https://ruangkit.io/problems/invalid-command-request")]
    pub r#type: String,
    #[schema(example = "Invalid command request")]
    pub title: String,
    #[schema(example = 422)]
    pub status: u16,
    #[schema(example = "Value is above maximum 100")]
    pub detail: String,
    #[schema(example = "3f9a1b2c")]
    pub trace_id: String,
}

#[utoipa::path(get, path = "/api/v1/devices", params(
    ("limit" = Option<u32>, Query, description = "Page size 1-200 (default 50)"),
    ("cursor" = Option<String>, Query, description = "Opaque device ID cursor"),
    ("adapter" = Option<String>, Query, description = "Filter by adapter kind"),
    ("type" = Option<String>, Query, description = "Filter by canonical device type"),
    ("availability" = Option<String>, Query, description = "online|offline|unknown|stale")
), responses(
    (status = 200, body = DeviceListResponse, description = "Paginated canonical device inventory"),
    (status = 400, body = ProblemDetailSchema, description = "Invalid query"),
    (status = 401, body = ProblemDetailSchema, description = "Missing or invalid bearer token"),
    (status = 429, body = ProblemDetailSchema, description = "Rate limited")
), security(("BearerAuth" = [])))]
fn doc_list_devices() {}

#[utoipa::path(get, path = "/api/v1/devices/{id}", params(("id" = String, Path, description = "Opaque device ID")), responses(
    (status = 200, body = DeviceView, description = "Device metadata, capabilities and state"),
    (status = 400, body = ProblemDetailSchema, description = "Malformed device ID"),
    (status = 404, body = ProblemDetailSchema, description = "Unknown device"),
    (status = 401, body = ProblemDetailSchema, description = "Missing or invalid token"),
    (status = 403, body = ProblemDetailSchema, description = "Insufficient scope")
), security(("BearerAuth" = [])))]
fn doc_get_device() {}

#[utoipa::path(get, path = "/api/v1/devices/{id}/state", params(("id" = String, Path, description = "Opaque device ID")), responses(
    (status = 200, body = DeviceStateView, description = "Confirmed state, revision, availability and observation timestamp"),
    (status = 404, body = ProblemDetailSchema, description = "Unknown device"),
    (status = 401, body = ProblemDetailSchema, description = "Missing or invalid token")
), security(("BearerAuth" = [])))]
fn doc_get_device_state() {}

#[utoipa::path(post, path = "/api/v1/devices/{id}/command", params(("id" = String, Path, description = "Opaque device ID")), request_body = CommandRequest, responses(
    (status = 202, body = CommandView, description = "Command accepted for asynchronous dispatch"),
    (status = 200, body = CommandView, description = "Idempotent replay for the same principal, requestId and payload"),
    (status = 400, body = ProblemDetailSchema, description = "Malformed JSON or request fields"),
    (status = 401, body = ProblemDetailSchema, description = "Missing or invalid token"),
    (status = 403, body = ProblemDetailSchema, description = "Read-only scope cannot control devices"),
    (status = 404, body = ProblemDetailSchema, description = "Unknown device"),
    (status = 409, body = ProblemDetailSchema, description = "requestId already used with a different payload"),
    (status = 422, body = ProblemDetailSchema, description = "Unknown, read-only, out-of-range or unsupported capability value"),
    (status = 503, body = ProblemDetailSchema, description = "Adapter unavailable or unconfigured")
), security(("BearerAuth" = [])))]
fn doc_post_device_command() {}

#[utoipa::path(get, path = "/api/v1/commands/{id}", params(("id" = String, Path, description = "Opaque command ID")), responses(
    (status = 200, body = CommandView, description = "Retained command status and result"),
    (status = 404, body = ProblemDetailSchema, description = "Unknown or expired command"),
    (status = 401, body = ProblemDetailSchema, description = "Missing or invalid token"),
    (status = 403, body = ProblemDetailSchema, description = "Read-only scope cannot read command status")
), security(("BearerAuth" = [])))]
fn doc_get_command() {}

#[utoipa::path(get, path = "/api/v1/adapters", responses(
    (status = 200, description = "Redacted adapter health and supported operations"),
    (status = 401, body = ProblemDetailSchema, description = "Missing or invalid token")
), security(("BearerAuth" = [])))]
fn doc_get_adapters() {}

#[utoipa::path(get, path = "/api/v1/capabilities", responses(
    (status = 200, body = CapabilitiesResponse, description = "Canonical capability catalogue"),
    (status = 401, body = ProblemDetailSchema, description = "Missing or invalid token")
), security(("BearerAuth" = [])))]
fn doc_get_capabilities() {}

#[utoipa::path(put, path = "/api/v1/admin/devices/{id}/profile", params(("id" = String, Path, description = "Opaque device ID")), request_body = Value, responses(
    (status = 200, body = DeviceView, description = "Profile applied"),
    (status = 400, body = ProblemDetailSchema, description = "Invalid profile or capability mapping"),
    (status = 403, body = ProblemDetailSchema, description = "Admin scope required"),
    (status = 404, body = ProblemDetailSchema, description = "Unknown or removed device")
), security(("BearerAuth" = [])))]
fn doc_put_device_profile() {}

#[utoipa::path(delete, path = "/api/v1/devices/{id}", params(("id" = String, Path, description = "Opaque device ID")), responses(
    (status = 200, description = "Device tombstoned and retained-topic cleanup queued"),
    (status = 403, body = ProblemDetailSchema, description = "Admin scope required"),
    (status = 404, body = ProblemDetailSchema, description = "Unknown device")
), security(("BearerAuth" = [])))]
fn doc_delete_device() {}

#[utoipa::path(post, path = "/api/v1/admin/devices/{id}/restore", params(("id" = String, Path, description = "Opaque device ID")), responses(
    (status = 200, body = DeviceView, description = "Tombstoned device restored"),
    (status = 403, body = ProblemDetailSchema, description = "Admin scope required"),
    (status = 404, body = ProblemDetailSchema, description = "No removed device")
), security(("BearerAuth" = [])))]
fn doc_restore_device() {}

#[utoipa::path(post, path = "/api/v1/admin/devices/generic-mqtt", request_body = Value, responses(
    (status = 201, body = DeviceView, description = "Explicit generic MQTT device registered"),
    (status = 400, body = ProblemDetailSchema, description = "Invalid explicit topic/payload mapping"),
    (status = 403, body = ProblemDetailSchema, description = "Admin scope required")
), security(("BearerAuth" = [])))]
fn doc_register_generic_mqtt_device() {}

#[utoipa::path(post, path = "/api/v1/admin/devices/{id}/ha-export", params(("id" = String, Path, description = "Opaque device ID")), request_body = Value, responses(
    (status = 200, body = DeviceView, description = "Per-device Home Assistant export setting"),
    (status = 403, body = ProblemDetailSchema, description = "Admin scope required"),
    (status = 404, body = ProblemDetailSchema, description = "Unknown device")
), security(("BearerAuth" = [])))]
fn doc_set_ha_export() {}

#[utoipa::path(post, path = "/api/v1/admin/devices/associate", request_body = Value, responses(
    (status = 200, body = DeviceView, description = "Adapter binding associated explicitly"),
    (status = 400, body = ProblemDetailSchema, description = "Invalid association"),
    (status = 403, body = ProblemDetailSchema, description = "Admin scope required")
), security(("BearerAuth" = [])))]
fn doc_associate_device() {}

#[utoipa::path(get, path = "/api/v1/integrations", responses(
    (status = 200, description = "Redacted northbound MQTT and Home Assistant integration status"),
    (status = 403, body = ProblemDetailSchema, description = "Admin scope required")
), security(("BearerAuth" = [])))]
fn doc_get_integrations() {}

#[utoipa::path(put, path = "/api/v1/integrations/mqtt", request_body = MqttIntegrationRequest, responses(
    (status = 200, description = "Updated redacted integration status"),
    (status = 400, body = ProblemDetailSchema, description = "Invalid broker URL, credentials or topic root"),
    (status = 403, body = ProblemDetailSchema, description = "Admin scope required")
), security(("BearerAuth" = [])))]
fn doc_put_mqtt_integration() {}

#[utoipa::path(put, path = "/api/v1/integrations/home-assistant", request_body = HaIntegrationRequest, responses(
    (status = 200, description = "Updated redacted integration status"),
    (status = 400, body = ProblemDetailSchema, description = "Invalid discovery prefix/status topic or missing MQTT configuration"),
    (status = 403, body = ProblemDetailSchema, description = "Admin scope required")
), security(("BearerAuth" = [])))]
fn doc_put_ha_integration() {}

#[utoipa::path(get, path = "/api/v1/tokens", responses(
    (status = 200, description = "Scoped token metadata (never hashes or secret values)"),
    (status = 403, body = ProblemDetailSchema, description = "Admin scope required")
), security(("BearerAuth" = [])))]
fn doc_list_tokens() {}

#[utoipa::path(post, path = "/api/v1/tokens", request_body = Value, responses(
    (status = 201, description = "Token issued once; secret value appears only in this response"),
    (status = 400, body = ProblemDetailSchema, description = "Invalid name or scope"),
    (status = 403, body = ProblemDetailSchema, description = "Admin scope required")
), security(("BearerAuth" = [])))]
fn doc_create_token() {}

#[utoipa::path(delete, path = "/api/v1/tokens/{id}", params(("id" = String, Path, description = "Opaque token ID")), responses(
    (status = 200, description = "Token revoked"),
    (status = 403, body = ProblemDetailSchema, description = "Admin scope required"),
    (status = 404, body = ProblemDetailSchema, description = "Unknown token")
), security(("BearerAuth" = [])))]
fn doc_delete_token() {}

#[derive(utoipa::OpenApi)]
#[openapi(
    paths(
        documented_health,
        doc_list_devices,
        doc_get_device,
        doc_get_device_state,
        doc_post_device_command,
        doc_get_command,
        doc_get_adapters,
        doc_get_capabilities,
        doc_put_device_profile,
        doc_delete_device,
        doc_restore_device,
        doc_register_generic_mqtt_device,
        doc_set_ha_export,
        doc_associate_device,
        doc_get_integrations,
        doc_put_mqtt_integration,
        doc_put_ha_integration,
        doc_list_tokens,
        doc_create_token,
        doc_delete_token
    ),
    components(schemas(
        HealthResponse,
        ProblemDetailSchema,
        DeviceListResponse,
        CapabilitiesResponse,
        DeviceView,
        DeviceStateView,
        Capability,
        CapabilityKind,
        CapabilityAccess,
        ValueType,
        Availability,
        CommandRequest,
        CommandView,
        CommandStatus,
        MqttIntegrationRequest,
        HaIntegrationRequest
    ))
)]
pub struct ApiDoc;

pub(super) async fn openapi() -> Json<Value> {
    let generated = serde_json::to_value(ApiDoc::openapi()).unwrap_or_else(|_| json!({}));
    let mut paths = generated.get("paths").cloned().unwrap_or_else(|| json!({}));
    let legacy: Value = json!({
        "/api/v1/state":{"get":{"summary":"Read current Core state","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Core state"}}}},
        "/api/v1/logs":{"get":{"summary":"Read Core logs","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Recent logs"}}}},
        "/api/v1/admin/db":{"get":{"summary":"Inspect allowlisted database tables","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Redacted database rows"}}}},
        "/api/v1/admin/console":{"post":{"summary":"Run allowlisted administrative command","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Command result"}}}},
        "/api/v1/mqtt/configure":{"post":{"summary":"Configure local MQTT","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Configuration status"}}}},
        "/api/v1/mqtt/publish":{"post":{"summary":"Publish an allowed MQTT message","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Publish status"}}}},
        "/api/v1/cloud-mqtt/configure":{"post":{"summary":"Configure cloud MQTT","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Cloud connection status"}}}},
        "/api/v1/tuya/cloud/configure":{"post":{"summary":"Configure Tuya Cloud credentials","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Configuration status"}}}},
        "/api/v1/tuya/cloud/sync":{"post":{"summary":"Synchronize Tuya Cloud devices","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Device list"}}}},
        "/api/v1/tuya/cloud/command":{"post":{"summary":"Send a Tuya Cloud command (manual explicit vendor call; no hidden confirmation fetch)","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Command status"}}}},
        "/api/v1/tuya/cloud/devices/{id}/refresh":{"post":{"summary":"Explicit manual single-device status refresh (one vendor request; admin)","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Observed metadata"},"409":{"description":"Configuration/binding/inventory fence"},"429":{"description":"Rate limit, cooldown or local budget guard"}}}},
        "/api/v1/tuya/cloud/verify":{"post":{"summary":"Explicit manual credential verification (local read may avoid a request when token cached)","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Verified"},"429":{"description":"Rate limit or local policy guard"}}}},
        "/api/v1/tuya/cloud/usage":{"get":{"summary":"Read Core-local estimated vendor request counters and manual-policy state (zero vendor calls)","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Local estimate counters"}}}},
        "/api/v1/tuya/discover":{"post":{"summary":"Discover LAN Tuya devices","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Discovered devices"}}}},
        "/api/v1/tuya/connect":{"post":{"summary":"Connect and read Tuya device DPS","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"DPS values"}}}},
        "/api/v1/tuya/dps":{"post":{"summary":"Read Tuya device DPS","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"DPS values"}}}},
        "/api/v1/tuya/devices/{id}":{"delete":{"summary":"Disconnect a Tuya device","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Disconnect status"}}}},
        "/api/v1/tuya/local/status":{"get":{"summary":"Read independent Tuya Local status","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Local status and health"}}}},
        "/api/v1/tuya/local/diagnostics":{"get":{"summary":"Read redacted Tuya Local diagnostics","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Local diagnostics"}}}},
        "/api/v1/tuya/local/discover":{"post":{"summary":"Discover Tuya LAN candidates","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Unverified discovery candidates and port diagnostics"}}}},
        "/api/v1/tuya/local/connect":{"post":{"summary":"Enroll/connect Tuya Local device","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Local enrollment result"}}}},
        "/api/v1/tuya/local/dps":{"post":{"summary":"Raw Tuya Local DP write through session owner","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Protocol acknowledgement only"}}}},
        "/api/v1/tuya/local/devices/{id}":{"delete":{"summary":"Explicitly disconnect/disable Tuya Local device","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Disabled status"}}}},
        "/api/v1/tuya/cloud/status":{"get":{"summary":"Read independent Tuya Cloud health","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Cloud status"}}}},
        "/api/v1/tuya/cloud/devices":{"get":{"summary":"Read redacted Tuya Cloud inventory","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Cloud devices"}}}},
        "/api/v1/tuya/cloud/diagnostics":{"get":{"summary":"Read Tuya Cloud specification mapping diagnostics","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Mapping diagnostics"}}}},
        "/api/v1/tuya/local/ir/learn":{"post":{"summary":"Start bounded Local IR learn operation","security":[{"BearerAuth":[]}],"responses":{"202":{"description":"Operation accepted"}}}},
        "/api/v1/tuya/local/ir/operations":{"get":{"summary":"List IR operations","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Operations"}}}},
        "/api/v1/tuya/local/ir/operations/{id}":{"get":{"summary":"Read IR operation","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Operation"}}},"delete":{"summary":"Cancel IR operation","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Cancel status"}}}}, "/api/v1/tuya/local/ir/operations/{id}/remediate":{"post":{"summary":"Retry pending IR cleanup","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Operation"}}}},
        "/api/v1/tuya/local/ir/remotes":{"get":{"summary":"List IR remotes","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Remotes"}}},"post":{"summary":"Create IR remote","security":[{"BearerAuth":[]}],"responses":{"201":{"description":"Created"}}}},
        "/api/v1/tuya/local/ir/remotes/{id}":{"get":{"summary":"Read IR remote","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Remote"}}},"patch":{"summary":"Rename IR remote","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Renamed"}}},"delete":{"summary":"Delete IR remote and its action capabilities","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Deleted"}}}},
        "/api/v1/tuya/local/ir/remotes/{id}/codes":{"get":{"summary":"List IR code metadata","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Codes"}}},"post":{"summary":"Create/overwrite IR code","security":[{"BearerAuth":[]}],"responses":{"201":{"description":"Created"}}}},
        "/api/v1/tuya/local/ir/codes/{id}":{"patch":{"summary":"Rename IR code preserving stable action ID","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Renamed"}}},"delete":{"summary":"Delete IR code and action","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Deleted"}}}},
        "/api/v1/tuya/local/ir/codes/{id}/send":{"post":{"summary":"Play back IR code through canonical command journal","security":[{"BearerAuth":[]}],"responses":{"202":{"description":"Command accepted"}}}},
        "/api/v1/tuya/local/ir/export":{"post":{"summary":"Privileged admin export of portable raw IR library attachment (no-store)","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"IR library JSON attachment"},"403":{"description":"Admin scope required"}}}},
        "/api/v1/tuya/local/ir/import":{"post":{"summary":"Transactional portable IR library import (raw file validated before writes)","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Metadata-only import summary"},"409":{"description":"Conflict or busy arbiter"},"413":{"description":"Bounded size exceeded"},"422":{"description":"Invalid/unsupported library"}}}},
        "/api/v1/tuya/local/ir/import/preview":{"post":{"summary":"Dry-run metadata-only IR import preview (no writes/events/transmission)","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Preview summary"},"422":{"description":"Invalid/unsupported library"}}}},
        "/api/v1/zigbee/configure":{"post":{"summary":"Configure Zigbee","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Configuration status"}}}},
        "/api/v1/zigbee/permit-join":{"post":{"summary":"Set Zigbee permit join window","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Permit join status"}}}},
        "/api/v1/zigbee/command":{"post":{"summary":"Send Zigbee command","security":[{"BearerAuth":[]}],"responses":{"200":{"description":"Command status"}}}}
    });
    if let (Some(target), Some(source)) = (paths.as_object_mut(), legacy.as_object()) {
        for (path, item) in source {
            target.entry(path.clone()).or_insert_with(|| item.clone());
        }
    }
    let mut components = generated
        .get("components")
        .cloned()
        .unwrap_or_else(|| json!({}));
    if let Some(object) = components.as_object_mut() {
        object.insert(
            "securitySchemes".into(),
            json!({
                "BearerAuth": {
                    "type": "http", "scheme": "bearer", "bearerFormat": "Core token",
                    "description": "CORE_AUTH_TOKEN (admin), CORE_CONTROL_TOKEN, CORE_READ_TOKEN or scoped token from `ruangkit-core tokens create`."
                }
            }),
        );
    }
    Json(json!({
        "openapi": "3.1.0",
        "info": {
            "title": "RuangKit Core API",
            "version": env!("CARGO_PKG_VERSION"),
            "description": "Standalone local-first Core REST API. State is reported from confirmed observations; commands are asynchronous and idempotent per principal and requestId."
        },
        "servers": [{"url": "/"}],
        "paths": paths,
        "components": components
    }))
}

#[cfg(test)]
#[path = "../../test/api/openapi.rs"]
mod tests;
