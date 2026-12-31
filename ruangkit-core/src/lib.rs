#![recursion_limit = "512"]

pub mod api;
pub mod command;
pub mod config;
pub mod diagnostics;
pub mod runtime;
mod time_util;
pub use rk_domain as domain;
pub mod envfile;
pub use rk_integration_ha as home_assistant;
pub use rk_mqtt as mqtt;
pub mod northbound;
pub use rk_security as security;
pub use rk_storage as storage;
pub use rk_storage::persistence;
pub use rk_storage::registry;
pub use rk_storage::secret_store;
pub mod service;
pub use rk_adapter_tuya_cloud::tuya_cloud;
pub use rk_adapter_tuya_local::discovery as tuya_discovery;
pub use rk_adapter_tuya_local::error as tuya_local_error;
pub use rk_adapter_tuya_local::ir as tuya_ir;
pub use rk_adapter_tuya_local::session as tuya_session;
pub use rk_adapter_tuya_local::tuya;
pub use rk_adapter_tuya_local::tuya_local;
pub mod tuya_cloud_mapping;
pub mod updater;

/// Install the process-wide rustls crypto provider once before any TLS client
/// or server configuration is built. `rustls-no-provider` delegates provider
/// selection to the process, while RuangKit links only the ring provider.
pub fn ensure_rustls_crypto_provider() {
    static INIT: std::sync::Once = std::sync::Once::new();
    INIT.call_once(|| {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    });
}

use axum::Router;
use secrecy::ExposeSecret;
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
        tokio::sync::Mutex<
            std::collections::HashMap<String, rk_adapter_tuya_local::session::LocalSession>,
        >,
    >,
    pub tuya_ir_cancels: Arc<
        tokio::sync::Mutex<std::collections::HashMap<String, tokio_util::sync::CancellationToken>>,
    >,
    pub tuya_bridges:
        Arc<tokio::sync::Mutex<std::collections::HashMap<String, tokio::task::JoinHandle<()>>>>,
    pub local_status: Arc<tokio::sync::Mutex<std::collections::HashMap<String, String>>>,
    pub secrets: Arc<secret_store::SecretStore>,
    pub core_id: String,
    pub events: tokio::sync::broadcast::Sender<domain::CanonicalEvent>,
    pub command_locks: Arc<command::CommandLocks>,
    pub device_arbiter: Arc<runtime::operations::DeviceArbiter>,
    pub northbound: Arc<tokio::sync::Mutex<Option<northbound::NorthboundHandle>>>,
    pub cloud_policy: Arc<runtime::tuya_cloud_policy::CloudPolicy>,
    pub shutdown: tokio_util::sync::CancellationToken,
}

impl AppState {
    pub fn emit_events(&self, events: impl IntoIterator<Item = domain::CanonicalEvent>) {
        for event in events {
            let _ = self.events.send(event);
        }
    }

    pub async fn shutdown_workers(&self) {
        self.shutdown.cancel();
        northbound::stop_northbound(self).await;
        for (_, token) in self.local_mqtt_stop.lock().await.drain() {
            token.cancel();
        }
        let ir_tokens: Vec<_> = self
            .tuya_ir_cancels
            .lock()
            .await
            .drain()
            .map(|(_, t)| t)
            .collect();
        for token in ir_tokens {
            token.cancel();
        }
        let wait_deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(7);
        while self.device_arbiter.has_ir_leases() && tokio::time::Instant::now() < wait_deadline {
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        let sessions: Vec<_> = self
            .tuya_sessions
            .lock()
            .await
            .drain()
            .map(|(_, h)| h)
            .collect();
        for handle in sessions {
            handle.shutdown().await;
        }
        let bridges: Vec<_> = self
            .tuya_bridges
            .lock()
            .await
            .drain()
            .map(|(_, handle)| handle)
            .collect();
        for bridge in bridges {
            let _ = bridge.await;
        }
        if let Some(session) = self.cloud_mqtt.lock().await.take() {
            session.stop.cancel();
            let _ = session.client.disconnect().await;
        }
        let db = self.db.lock().await;
        let _ = db.execute_batch("PRAGMA wal_checkpoint(PASSIVE);");
    }
}

pub async fn build_state(
    config: config::CoreConfig,
) -> Result<AppState, Box<dyn std::error::Error + Send + Sync>> {
    let secrets = Arc::new(
        secret_store::SecretStore::from_environment(
            config.db_path == std::path::Path::new(":memory:"),
        )
        .map_err(std::io::Error::other)?,
    );
    let mut db = persistence::open_with_secrets(&config.db_path, &secrets)?;
    seed_environment_config(&mut db, &config, &secrets)?;
    let core_key = resolve_core_key(
        &db,
        &secrets,
        config.cloud_mqtt_core_key.as_deref(),
        config.db_path == std::path::Path::new(":memory:"),
    )?;
    let core_id = registry::ensure_core_id(&db)?;
    registry::sync_legacy_devices(&db, &core_id).map_err(std::io::Error::other)?;
    registry::recover_ir_operations(&db).map_err(std::io::Error::other)?;
    registry::recover_interrupted_commands(&db).map_err(std::io::Error::other)?;
    registry::reset_local_observation_epoch(&db).map_err(std::io::Error::other)?;
    runtime::tuya_observation::sanitize_sensitive_ir_caches(&db).map_err(std::io::Error::other)?;
    let (events, _) = tokio::sync::broadcast::channel(512);
    let state = AppState {
        config: Arc::new(config),
        db: Arc::new(tokio::sync::Mutex::new(db)),
        booted_at: std::time::Instant::now(),
        core_key,
        cloud_mqtt: Arc::new(tokio::sync::Mutex::new(None)),
        telemetry: Arc::new(tokio::sync::Mutex::new(None)),
        local_mqtt_stop: Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        tuya_sessions: Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        tuya_ir_cancels: Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        tuya_bridges: Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        local_status: Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        secrets,
        core_id,
        events,
        command_locks: Arc::new(command::CommandLocks::default()),
        device_arbiter: Arc::new(runtime::operations::DeviceArbiter::default()),
        northbound: Arc::new(tokio::sync::Mutex::new(None)),
        cloud_policy: Arc::new(runtime::tuya_cloud_policy::CloudPolicy::default()),
        shutdown: tokio_util::sync::CancellationToken::new(),
    };
    // Optional adapter/session restoration failures are recorded as degraded
    // adapter status and must not prevent the local REST API from starting.
    if let Err(error) =
        runtime::sessions::restore_saved_sessions(&state, |state, body| async move {
            let response =
                api::cloud_configure(axum::extract::State(state), axum::Json(body)).await;
            if response.status().is_success() {
                Ok(())
            } else {
                Err(format!(
                    "restore Cloud MQTT session failed with HTTP {}",
                    response.status()
                ))
            }
        })
        .await
    {
        state
            .local_status
            .lock()
            .await
            .insert("restore".into(), "degraded".into());
        tracing::warn!(%error, "optional Core session restore was incomplete");
    }
    if let Err(error) = northbound::start_northbound(&state).await {
        state
            .local_status
            .lock()
            .await
            .insert("northbound".into(), "error".into());
        tracing::warn!(%error, "northbound MQTT integration did not start");
    }
    Ok(state)
}

pub async fn router(
    config: config::CoreConfig,
) -> Result<Router, Box<dyn std::error::Error + Send + Sync>> {
    let state = build_state(config).await?;
    Ok(api::router(state))
}

fn seed_environment_config(
    db: &mut rusqlite::Connection,
    config: &config::CoreConfig,
    secrets: &secret_store::SecretStore,
) -> rusqlite::Result<()> {
    let env = merge_env_sources(crate::envfile::read(), std::env::vars().collect());
    seed_environment_config_from(db, config, secrets, env)
}

fn merge_env_sources(
    mut file_values: std::collections::BTreeMap<String, String>,
    process_values: std::collections::BTreeMap<String, String>,
) -> std::collections::BTreeMap<String, String> {
    file_values.extend(process_values);
    file_values
}

fn seed_environment_config_from(
    db: &mut rusqlite::Connection,
    config: &config::CoreConfig,
    secrets: &secret_store::SecretStore,
    env: std::collections::BTreeMap<String, String>,
) -> rusqlite::Result<()> {
    let encrypt = |value: &str| {
        secrets
            .encrypt(value)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))
    };
    let local_url = env.get("LOCAL_MQTT_URL").cloned().unwrap_or_default();
    if !local_url.is_empty() {
        let user = encrypt(env.get("LOCAL_MQTT_USER").map(String::as_str).unwrap_or(""))?;
        let pass = encrypt(env.get("LOCAL_MQTT_PASS").map(String::as_str).unwrap_or(""))?;
        db.execute("INSERT OR IGNORE INTO mqtt_config(id,broker_url,username,password,updated_at) VALUES('default',?1,?2,?3,?4)", rusqlite::params![local_url,user,pass,time_util::now_iso()])?;
    }
    let zigbee_url = env.get("ZIGBEE_MQTT_URL").cloned().unwrap_or_default();
    if !zigbee_url.is_empty() {
        let user = encrypt(
            env.get("ZIGBEE_MQTT_USER")
                .map(String::as_str)
                .unwrap_or(""),
        )?;
        let pass = encrypt(
            env.get("ZIGBEE_MQTT_PASS")
                .map(String::as_str)
                .unwrap_or(""),
        )?;
        let topic = env
            .get("ZIGBEE_BASE_TOPIC")
            .map(String::as_str)
            .unwrap_or("zigbee2mqtt");
        db.execute("INSERT OR IGNORE INTO zigbee_config(id,broker_url,username,password,base_topic,updated_at) VALUES('default',?1,?2,?3,?4,?5)", rusqlite::params![zigbee_url,user,pass,topic,time_util::now_iso()])?;
    }
    if let Some(url) = config
        .cloud_mqtt_url
        .as_deref()
        .filter(|url| !url.is_empty())
    {
        let username = encrypt(config.cloud_mqtt_username.as_deref().unwrap_or(""))?;
        let password = encrypt(
            config
                .cloud_mqtt_password
                .as_ref()
                .map(|secret| secret.expose_secret())
                .unwrap_or(""),
        )?;
        let key = encrypt(config.cloud_mqtt_core_key.as_deref().unwrap_or(""))?;
        db.execute("INSERT OR IGNORE INTO cloud_mqtt_config(id,broker_url,username,password,core_key,coalesce_ms,updated_at) VALUES('default',?1,?2,?3,?4,?5,?6)", rusqlite::params![url,username,password,key,config.coalesce_ms as i64,time_util::now_iso()])?;
    }
    let client_id = env.get("TUYA_CLIENT_ID").map(String::as_str).unwrap_or("");
    let client_secret = env
        .get("TUYA_CLIENT_SECRET")
        .map(String::as_str)
        .unwrap_or("");
    if !client_id.is_empty() && !client_secret.is_empty() {
        let encrypted = encrypt(client_secret)?;
        db.execute("INSERT OR IGNORE INTO tuya_cloud_config(id,region,client_id,client_secret,uid,updated_at) VALUES('default',?1,?2,?3,?4,?5)", rusqlite::params![env.get("TUYA_REGION").map(String::as_str).unwrap_or("sg"),client_id,encrypted,env.get("TUYA_UID").map(String::as_str).unwrap_or(""),time_util::now_iso()])?;
    }
    northbound::seed_integration_config(db, secrets, &env).map_err(|error| {
        rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::other(error)))
    })?;
    Ok(())
}

fn resolve_core_key(
    db: &rusqlite::Connection,
    secrets: &secret_store::SecretStore,
    configured: Option<&str>,
    ephemeral: bool,
) -> std::io::Result<String> {
    let persisted = match db.query_row(
        "SELECT core_key FROM cloud_mqtt_config WHERE id='default'",
        [],
        |row| row.get::<_, String>(0),
    ) {
        Ok(ciphertext) => {
            let plaintext = secrets.decrypt(&ciphertext).map_err(|_| {
                std::io::Error::other("stored Cloud MQTT coreKey cannot be decrypted")
            })?;
            if plaintext.is_empty() {
                return Err(std::io::Error::other("stored Cloud MQTT coreKey is empty"));
            }
            Some(plaintext)
        }
        Err(rusqlite::Error::QueryReturnedNoRows) => None,
        Err(error) => {
            return Err(std::io::Error::other(format!(
                "read stored Cloud MQTT coreKey: {error}"
            )))
        }
    };
    let file_key = crate::envfile::read().remove("CLOUD_MQTT_CORE_KEY");
    let key = if let Some(key) = persisted
        .or_else(|| configured.map(str::to_owned))
        .or(file_key)
    {
        key
    } else {
        security::random_core_key()?
    };
    if !ephemeral {
        let current = crate::envfile::read()
            .get("CLOUD_MQTT_CORE_KEY")
            .cloned()
            .unwrap_or_default();
        if current != key {
            crate::envfile::set_many(&[("CLOUD_MQTT_CORE_KEY".into(), key.clone())]).map_err(
                |_| std::io::Error::other("could not persist stable Cloud MQTT coreKey"),
            )?;
        }
        unsafe { std::env::set_var("CLOUD_MQTT_CORE_KEY", &key) };
    }
    Ok(key)
}

#[cfg(test)]
pub(crate) static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
#[path = "../test/lib.rs"]
mod tests;
