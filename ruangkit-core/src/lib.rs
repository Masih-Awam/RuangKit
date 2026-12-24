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
    let core_key = resolve_core_key(
        &db,
        &secrets,
        config.cloud_mqtt_core_key.as_deref(),
        config.db_path == std::path::Path::new(":memory:"),
    )?;
    let state = AppState {
        config: Arc::new(config),
        db: Arc::new(tokio::sync::Mutex::new(db)),
        booted_at: std::time::Instant::now(),
        core_key,
        cloud_mqtt: Arc::new(tokio::sync::Mutex::new(None)),
        telemetry: Arc::new(tokio::sync::Mutex::new(None)),
        local_mqtt_stop: Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        tuya_sessions: Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        local_status: Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new())),
        secrets,
    };
    api::restore_saved_sessions(&state).await;
    Ok(api::router(state))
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
mod tests {
    use super::*;
    use std::sync::Mutex;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn generated_core_key_survives_restart_from_env_file() {
        let _guard = ENV_LOCK.lock().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let old_path = std::env::var_os("RUANGKIT_ENV_PATH");
        unsafe { std::env::set_var("RUANGKIT_ENV_PATH", directory.path().join(".env")) };
        let secrets = secret_store::SecretStore::from_environment(true).unwrap();
        let db =
            persistence::open_with_secrets(std::path::Path::new(":memory:"), &secrets).unwrap();

        let first = resolve_core_key(&db, &secrets, None, false).unwrap();
        let env_file_key = crate::envfile::read()
            .remove("CLOUD_MQTT_CORE_KEY")
            .unwrap();
        assert_eq!(first, env_file_key);

        // A fresh process loads this persisted .env value and resolves the same topic identity.
        let restarted = resolve_core_key(&db, &secrets, Some(&env_file_key), false).unwrap();
        assert_eq!(restarted, first);
        assert_eq!(
            crate::mqtt::core_topics(&restarted).unwrap(),
            crate::mqtt::core_topics(&first).unwrap()
        );

        unsafe {
            if let Some(path) = old_path {
                std::env::set_var("RUANGKIT_ENV_PATH", path);
            } else {
                std::env::remove_var("RUANGKIT_ENV_PATH");
            }
        }
    }
}
