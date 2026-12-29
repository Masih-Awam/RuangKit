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
    let mut db = persistence::open_with_secrets(&config.db_path, &secrets)?;
    seed_environment_config(&mut db, &config, &secrets)?;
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
    api::restore_saved_sessions(&state)
        .await
        .map_err(std::io::Error::other)?;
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
        db.execute("INSERT OR IGNORE INTO mqtt_config(id,broker_url,username,password,updated_at) VALUES('default',?1,?2,?3,?4)", rusqlite::params![local_url,user,pass,chrono::Utc::now().to_rfc3339()])?;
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
        db.execute("INSERT OR IGNORE INTO zigbee_config(id,broker_url,username,password,base_topic,updated_at) VALUES('default',?1,?2,?3,?4,?5)", rusqlite::params![zigbee_url,user,pass,topic,chrono::Utc::now().to_rfc3339()])?;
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
        db.execute("INSERT OR IGNORE INTO cloud_mqtt_config(id,broker_url,username,password,core_key,coalesce_ms,updated_at) VALUES('default',?1,?2,?3,?4,?5,?6)", rusqlite::params![url,username,password,key,config.coalesce_ms as i64,chrono::Utc::now().to_rfc3339()])?;
    }
    let client_id = env.get("TUYA_CLIENT_ID").map(String::as_str).unwrap_or("");
    let client_secret = env
        .get("TUYA_CLIENT_SECRET")
        .map(String::as_str)
        .unwrap_or("");
    if !client_id.is_empty() && !client_secret.is_empty() {
        let encrypted = encrypt(client_secret)?;
        db.execute("INSERT OR IGNORE INTO tuya_cloud_config(id,region,client_id,client_secret,uid,updated_at) VALUES('default',?1,?2,?3,?4,?5)", rusqlite::params![env.get("TUYA_REGION").map(String::as_str).unwrap_or("sg"),client_id,encrypted,env.get("TUYA_UID").map(String::as_str).unwrap_or(""),chrono::Utc::now().to_rfc3339()])?;
    }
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

    #[test]
    fn environment_seed_is_idempotent_and_keeps_secrets_encrypted() {
        let secrets = secret_store::SecretStore::from_environment(true).unwrap();
        let mut db =
            persistence::open_with_secrets(std::path::Path::new(":memory:"), &secrets).unwrap();
        let config = config::CoreConfig {
            bind_host: "127.0.0.1".into(),
            port: 0,
            token: secrecy::SecretString::new("test-token".into()),
            name: "test-core".into(),
            db_path: std::path::PathBuf::from(":memory:"),
            cloud_mqtt_url: Some("mqtts://cloud.example:8883".into()),
            cloud_mqtt_username: Some("cloud-user".into()),
            cloud_mqtt_password: Some(secrecy::SecretString::new("cloud-pass".into())),
            cloud_mqtt_core_key: Some("core_0123456789abcdef0123456789abcdef".into()),
            coalesce_ms: 120,
        };
        let first = std::collections::BTreeMap::from([
            ("LOCAL_MQTT_URL".into(), "mqtt://127.0.0.1:1883".into()),
            ("LOCAL_MQTT_USER".into(), "seed-user".into()),
            ("LOCAL_MQTT_PASS".into(), "seed-pass".into()),
            ("ZIGBEE_MQTT_URL".into(), "mqtt://127.0.0.1:1884".into()),
            ("ZIGBEE_MQTT_USER".into(), "zigbee-user".into()),
            ("ZIGBEE_MQTT_PASS".into(), "zigbee-pass".into()),
            ("ZIGBEE_BASE_TOPIC".into(), "zigbee2mqtt".into()),
            ("TUYA_CLIENT_ID".into(), "client-1".into()),
            ("TUYA_CLIENT_SECRET".into(), "tuya-secret".into()),
        ]);
        seed_environment_config_from(&mut db, &config, &secrets, first).unwrap();
        let changed = std::collections::BTreeMap::from([
            ("LOCAL_MQTT_URL".into(), "mqtt://changed:1883".into()),
            ("LOCAL_MQTT_USER".into(), "new-user".into()),
            ("LOCAL_MQTT_PASS".into(), "new-pass".into()),
        ]);
        seed_environment_config_from(&mut db, &config, &secrets, changed).unwrap();
        let local: (String, String, String) = db
            .query_row(
                "SELECT broker_url,username,password FROM mqtt_config WHERE id='default'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(local.0, "mqtt://127.0.0.1:1883");
        assert_ne!(local.1, "seed-user");
        assert_eq!(secrets.decrypt(&local.1).unwrap(), "seed-user");
        assert_eq!(secrets.decrypt(&local.2).unwrap(), "seed-pass");
        let tuya: String = db
            .query_row(
                "SELECT client_secret FROM tuya_cloud_config WHERE id='default'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(secrets.decrypt(&tuya).unwrap(), "tuya-secret");
        let cloud: (String, String, String, String) = db
            .query_row(
                "SELECT broker_url,username,password,core_key FROM cloud_mqtt_config WHERE id='default'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(cloud.0, "mqtts://cloud.example:8883");
        assert_eq!(secrets.decrypt(&cloud.1).unwrap(), "cloud-user");
        assert_eq!(secrets.decrypt(&cloud.2).unwrap(), "cloud-pass");
        assert_eq!(
            secrets.decrypt(&cloud.3).unwrap(),
            "core_0123456789abcdef0123456789abcdef"
        );
    }

    #[test]
    fn process_environment_overrides_dotenv_for_container_settings() {
        let file = std::collections::BTreeMap::from([
            ("LOCAL_MQTT_URL".into(), "mqtt://file:1883".into()),
            ("LOCAL_MQTT_PASS".into(), "file-password".into()),
        ]);
        let process = std::collections::BTreeMap::from([
            ("LOCAL_MQTT_URL".into(), "mqtts://process:8883".into()),
            ("LOCAL_MQTT_PASS".into(), "process-password".into()),
            ("ZIGBEE_MQTT_URL".into(), "mqtt://zigbee:1883".into()),
            ("TUYA_CLIENT_ID".into(), "compose-client".into()),
            ("TUYA_CLIENT_SECRET".into(), "compose-secret".into()),
        ]);
        let merged = merge_env_sources(file, process);
        assert_eq!(merged["LOCAL_MQTT_URL"], "mqtts://process:8883");
        assert_eq!(merged["LOCAL_MQTT_PASS"], "process-password");
        assert_eq!(merged["ZIGBEE_MQTT_URL"], "mqtt://zigbee:1883");
        assert_eq!(merged["TUYA_CLIENT_ID"], "compose-client");
    }
}
