use crate::AppState;
use axum::{
    http::{header, HeaderValue, StatusCode},
    middleware::{self},
    routing::{delete, get, post, put},
    Router,
};
use std::sync::Arc;
use tower_governor::{governor::GovernorConfigBuilder, GovernorLayer};
use tower_http::{
    limit::RequestBodyLimitLayer, set_header::SetResponseHeaderLayer, timeout::TimeoutLayer,
    trace::TraceLayer,
};

mod admin;
mod auth;
mod brokers;
mod cloud;
mod devices;
mod integrations;
mod openapi;
mod state;
mod tuya;
mod tuya_cloud;
mod tuya_local;
mod util;
mod zigbee;

use auth::trace_and_auth;
use brokers::configure;
use cloud::cloud_configure;
use openapi::{documented_health, openapi, root_meta};
use state::{admin_console, admin_db, get_logs, get_state};
use tuya::discover;
use tuya_cloud::{tuya_cloud_command, tuya_cloud_configure, tuya_cloud_sync};
use tuya_local::{connect, disconnect, tuya_dps};
use zigbee::{mqtt_publish, permit_join, zigbee_command};

pub(crate) use brokers::restore_saved_sessions;

pub(crate) use cloud::tuya_cloud_client;
pub(crate) use tuya_local::decode_tuya_local_key;
pub(crate) use zigbee::{publish_configured_mqtt, zigbee_base_topic};

pub fn router(state: AppState) -> Router {
    let governor = Arc::new(
        GovernorConfigBuilder::default()
            // One token every 50 ms gives 20 requests/second per client IP.
            .per_millisecond(50)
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
        .route("/api/v1/devices", get(devices::list_devices))
        .route(
            "/api/v1/devices/:id",
            get(devices::get_device).delete(admin::remove_device),
        )
        .route("/api/v1/devices/:id/state", get(devices::get_device_state))
        .route(
            "/api/v1/devices/:id/command",
            post(devices::post_device_command),
        )
        .route("/api/v1/commands/:id", get(devices::get_command))
        .route("/api/v1/adapters", get(devices::get_adapters))
        .route("/api/v1/capabilities", get(devices::get_capabilities))
        .route(
            "/api/v1/admin/devices/:id/profile",
            put(admin::put_device_profile),
        )
        .route(
            "/api/v1/admin/devices/:id/restore",
            post(admin::restore_device),
        )
        .route(
            "/api/v1/admin/devices/:id/ha-export",
            post(admin::set_ha_export),
        )
        .route(
            "/api/v1/admin/devices/generic-mqtt",
            post(admin::register_generic_mqtt_device),
        )
        .route(
            "/api/v1/admin/devices/associate",
            post(admin::associate_device),
        )
        .route("/api/v1/integrations", get(integrations::get_integrations))
        .route(
            "/api/v1/integrations/mqtt",
            put(integrations::put_mqtt_integration),
        )
        .route(
            "/api/v1/integrations/home-assistant",
            put(integrations::put_ha_integration),
        )
        .route(
            "/api/v1/tokens",
            get(integrations::list_tokens).post(integrations::create_token),
        )
        .route("/api/v1/tokens/:id", delete(integrations::delete_token))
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

#[cfg(test)]
#[path = "../test/api.rs"]
mod tests;
