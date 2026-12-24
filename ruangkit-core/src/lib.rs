pub mod api;
pub mod config;
pub mod envfile;
pub mod mqtt;
pub mod persistence;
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
}

pub async fn router(
    config: config::CoreConfig,
) -> Result<Router, Box<dyn std::error::Error + Send + Sync>> {
    let db = persistence::open(&config.db_path)?;
    let state = AppState {
        config: Arc::new(config),
        db: Arc::new(tokio::sync::Mutex::new(db)),
        booted_at: std::time::Instant::now(),
        core_key: security::random_core_key()?,
        cloud_mqtt: Arc::new(tokio::sync::Mutex::new(None)),
    };
    Ok(api::router(state))
}
