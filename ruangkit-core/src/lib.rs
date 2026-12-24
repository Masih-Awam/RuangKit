pub mod api;
pub mod config;
pub mod envfile;
pub mod mqtt;
pub mod persistence;
pub mod secret_store;
pub mod security;
pub mod service;
pub mod tuya;
pub mod tuya_cloud;
pub mod tuya_local;
pub mod updater;

use axum::Router;
use std::sync::Arc;

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<config::CoreConfig>,
    pub db: Arc<tokio::sync::Mutex<rusqlite::Connection>>,
    pub booted_at: std::time::Instant,
    pub core_key: String,
    pub cloud_mqtt: Arc<tokio::sync::Mutex<Option<mqtt::CloudMqttSession>>>,
    pub telemetry: Arc<tokio::sync::Mutex<Option<mqtt::TelemetrySender>>>,
    pub local_mqtt_stop: Arc<
        tokio::sync::Mutex<std::collections::HashMap<String, tokio_util::sync::CancellationToken>>,
    >,
    pub tuya_sessions: Arc<
        tokio::sync::Mutex<std::collections::HashMap<String, tokio_util::sync::CancellationToken>>,
    >,
    pub local_status: Arc<tokio::sync::Mutex<std::collections::HashMap<String, String>>>,
    pub secrets: Arc<secret_store::SecretStore>,
}

pub async fn router(
    config: config::CoreConfig,
) -> Result<Router, Box<dyn std::error::Error + Send + Sync>> {
    let secrets = Arc::new(
        secret_store::SecretStore::from_environment(
            config.db_path == std::path::Path::new(":memory:"),
        )
        .map_err(std::io::Error::other)?,
    );
    let db = persistence::open_with_secrets(&config.db_path, &secrets)?;
    let state = AppState {
        config: Arc::new(config),
        db: Arc::new(tokio::sync::Mutex::new(db)),
        booted_at: std::time::Instant::now(),
        core_key: security::random_core_key()?,
        cloud_mqtt: Arc::new(tokio::sync::Mutex::new(None)),
        telemetry: Arc::new(tokio::sync::Mutex::new(None)),
        local_mqtt_stop: Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        tuya_sessions: Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        local_status: Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        secrets,
    };
    Ok(api::router(state))
}
