use crate::AppState;
use axum::{
    http::{header, HeaderValue, StatusCode},
    middleware::{self},
    routing::{delete, get, patch, post, put},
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
mod tuya_cloud_ir;
mod tuya_cloud_ir_keys;
mod tuya_cloud_ir_learn;
mod tuya_cloud_manual;
mod tuya_cloud_sync;
mod tuya_ir;
mod tuya_ir_helpers;
mod tuya_ir_transfer;
mod tuya_local;
mod tuya_local_auth;
mod tuya_local_status;
mod util;
pub(crate) mod zigbee;

use auth::trace_and_auth;
use brokers::configure;
pub(crate) use cloud::cloud_configure;
use openapi::{documented_health, openapi, root_meta};
use state::{admin_console, admin_db, get_logs, get_state};
use tuya::{discover, discover_named};
use tuya_cloud::{
    cloud_devices, cloud_diagnostics, cloud_status, tuya_cloud_command, tuya_cloud_configure,
};
use tuya_cloud_manual::{cloud_refresh_device, cloud_sync_action, cloud_usage, cloud_verify};
use tuya_ir::{
    cancel as ir_cancel, create_code as ir_create_code, create_remote as ir_create_remote,
    delete_code as ir_delete_code, delete_remote as ir_delete_remote,
    get_operation as ir_get_operation, get_remote as ir_get_remote, learn as ir_learn,
    list_codes as ir_list_codes, list_operations as ir_list_operations,
    list_remotes as ir_list_remotes, remediate_operation_handler as ir_remediate,
    rename_code as ir_rename_code, rename_remote as ir_rename_remote, send_code as ir_send_code,
};
use tuya_ir_transfer::{
    copy as ir_copy, copy_preview as ir_copy_preview, export as ir_export, import as ir_import,
    import_preview as ir_import_preview,
};
use tuya_local::{connect, disconnect, tuya_dps};
use tuya_local_status::{local_diagnostics, local_status};
use zigbee::{mqtt_publish, permit_join, zigbee_command};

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
        .route("/api/v1/tuya/cloud/sync", post(cloud_sync_action))
        .route("/api/v1/tuya/cloud/command", post(tuya_cloud_command))
        .route("/api/v1/tuya/cloud/verify", post(cloud_verify))
        .route("/api/v1/tuya/cloud/usage", get(cloud_usage))
        .route(
            "/api/v1/tuya/cloud/devices/{id}/refresh",
            post(cloud_refresh_device),
        )
        .route("/api/v1/tuya/cloud/status", get(cloud_status))
        .route("/api/v1/tuya/cloud/devices", get(cloud_devices))
        .route("/api/v1/tuya/cloud/diagnostics", get(cloud_diagnostics))
        .route(
            "/api/v1/tuya/cloud/ir/remotes",
            get(tuya_cloud_ir::list_remotes),
        )
        .route(
            "/api/v1/tuya/cloud/ir/remotes/refresh",
            post(tuya_cloud_ir::refresh_remotes),
        )
        .route(
            "/api/v1/tuya/cloud/ir/remotes/{id}/keys",
            get(tuya_cloud_ir::list_keys),
        )
        .route(
            "/api/v1/tuya/cloud/ir/remotes/{id}/keys/refresh",
            post(tuya_cloud_ir::refresh_keys),
        )
        .route(
            "/api/v1/tuya/cloud/ir/remotes/{id}/send",
            post(tuya_cloud_ir::send_command),
        )
        .route(
            "/api/v1/tuya/cloud/ir/operations",
            get(tuya_cloud_ir_learn::list_operations),
        )
        .route(
            "/api/v1/tuya/cloud/ir/learn/start",
            post(tuya_cloud_ir_learn::learn_start),
        )
        .route(
            "/api/v1/tuya/cloud/ir/learn/check",
            post(tuya_cloud_ir_learn::learn_check),
        )
        .route(
            "/api/v1/tuya/cloud/ir/learn/save",
            post(tuya_cloud_ir_learn::learn_save),
        )
        .route(
            "/api/v1/tuya/cloud/ir/operations/{id}",
            delete(tuya_cloud_ir_learn::cancel_operation),
        )
        .route(
            "/api/v1/tuya/cloud/ir/operations/{id}/remediate",
            post(tuya_cloud_ir_learn::remediate_operation),
        )
        .route("/api/v1/tuya/discover", post(discover))
        .route("/api/v1/tuya/connect", post(connect))
        .route("/api/v1/tuya/dps", post(tuya_dps))
        .route("/api/v1/tuya/devices/{id}", delete(disconnect))
        .route("/api/v1/tuya/local/status", get(local_status))
        .route("/api/v1/tuya/local/diagnostics", get(local_diagnostics))
        .route("/api/v1/tuya/local/discover", post(discover_named))
        .route("/api/v1/tuya/local/connect", post(connect))
        .route("/api/v1/tuya/local/dps", post(tuya_dps))
        .route("/api/v1/tuya/local/devices/{id}", delete(disconnect))
        .route("/api/v1/tuya/local/ir/learn", post(ir_learn))
        .route("/api/v1/tuya/local/ir/operations", get(ir_list_operations))
        .route(
            "/api/v1/tuya/local/ir/operations/{id}",
            get(ir_get_operation).delete(ir_cancel),
        )
        .route(
            "/api/v1/tuya/local/ir/operations/{id}/remediate",
            post(ir_remediate),
        )
        .route(
            "/api/v1/tuya/local/ir/remotes",
            get(ir_list_remotes).post(ir_create_remote),
        )
        .route(
            "/api/v1/tuya/local/ir/remotes/{id}",
            get(ir_get_remote)
                .patch(ir_rename_remote)
                .delete(ir_delete_remote),
        )
        .route(
            "/api/v1/tuya/local/ir/remotes/{id}/codes",
            get(ir_list_codes).post(ir_create_code),
        )
        .route(
            "/api/v1/tuya/local/ir/codes/{id}",
            patch(ir_rename_code).delete(ir_delete_code),
        )
        .route("/api/v1/tuya/local/ir/codes/{id}/send", post(ir_send_code))
        .route("/api/v1/tuya/local/ir/export", post(ir_export))
        .route("/api/v1/tuya/local/ir/import", post(ir_import))
        .route(
            "/api/v1/tuya/local/ir/import/preview",
            post(ir_import_preview),
        )
        .route("/api/v1/tuya/local/ir/copy", post(ir_copy))
        .route("/api/v1/tuya/local/ir/copy/preview", post(ir_copy_preview))
        .route("/api/v1/zigbee/configure", post(configure))
        .route("/api/v1/zigbee/permit-join", post(permit_join))
        .route("/api/v1/zigbee/command", post(zigbee_command))
        .route("/api/v1/devices", get(devices::list_devices))
        .route(
            "/api/v1/devices/{id}",
            get(devices::get_device).delete(admin::remove_device),
        )
        .route("/api/v1/devices/{id}/state", get(devices::get_device_state))
        .route(
            "/api/v1/devices/{id}/command",
            post(devices::post_device_command),
        )
        .route("/api/v1/commands/{id}", get(devices::get_command))
        .route("/api/v1/adapters", get(devices::get_adapters))
        .route("/api/v1/capabilities", get(devices::get_capabilities))
        .route(
            "/api/v1/admin/devices/{id}/profile",
            put(admin::put_device_profile),
        )
        .route(
            "/api/v1/admin/devices/{id}/restore",
            post(admin::restore_device),
        )
        .route(
            "/api/v1/admin/devices/{id}/ha-export",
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
        .route("/api/v1/tokens/{id}", delete(integrations::delete_token))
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
        .layer(GovernorLayer::new(governor))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

#[cfg(test)]
#[path = "../test/api.rs"]
mod tests;
