use secrecy::SecretString;
use std::{env, path::PathBuf};

#[derive(Clone, Debug)]
pub struct CoreConfig {
    pub bind_host: String,
    pub port: u16,
    pub token: SecretString,
    pub name: String,
    pub db_path: PathBuf,
    pub cloud_mqtt_url: Option<String>,
    pub cloud_mqtt_username: Option<String>,
    pub cloud_mqtt_password: Option<SecretString>,
    pub cloud_mqtt_core_key: Option<String>,
    pub coalesce_ms: u64,
    pub read_token: Option<SecretString>,
    pub control_token: Option<SecretString>,
}

impl CoreConfig {
    pub fn from_env() -> Result<Self, String> {
        crate::envfile::seed_process_env();
        let port = env::var("PORT")
            .or_else(|_| env::var("CORE_PORT"))
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(8080);
        let mut token = env::var("CORE_AUTH_TOKEN").unwrap_or_default();
        if token.is_empty() || token == "replace-with-strong-random-token" {
            let mut random = [0u8; 32];
            use rand::{rngs::SysRng, TryRng};
            SysRng
                .try_fill_bytes(&mut random)
                .map_err(|_| "secure token generation failed")?;
            token = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, random);
            crate::envfile::set_many(&[("CORE_AUTH_TOKEN".into(), token.clone())])
                .map_err(|_| "could not securely persist generated Core credentials")?;
            unsafe {
                env::set_var("CORE_AUTH_TOKEN", &token);
            }
        }
        let mut setup_values = Vec::new();
        if env::var("CLOUD_MQTT_CORE_KEY")
            .unwrap_or_default()
            .is_empty()
        {
            setup_values.push((
                "CLOUD_MQTT_CORE_KEY".into(),
                crate::security::random_core_key()
                    .map_err(|_| "secure core key generation failed")?,
            ));
        }
        if env::var("LOCAL_MQTT_USER").unwrap_or_default().is_empty() {
            setup_values.push(("LOCAL_MQTT_USER".into(), "ruangkit".into()));
        }
        if env::var("LOCAL_MQTT_PASS").unwrap_or_default().is_empty() {
            let mut broker_pass = [0u8; 32];
            use rand::{rngs::SysRng, TryRng};
            SysRng
                .try_fill_bytes(&mut broker_pass)
                .map_err(|_| "secure broker credential generation failed")?;
            setup_values.push((
                "LOCAL_MQTT_PASS".into(),
                base64::Engine::encode(&base64::engine::general_purpose::STANDARD, broker_pass),
            ));
        }
        if env::var("RUANGKIT_SECRET_KEY")
            .unwrap_or_default()
            .is_empty()
        {
            let mut secret_key = [0u8; 32];
            use rand::{rngs::SysRng, TryRng};
            SysRng
                .try_fill_bytes(&mut secret_key)
                .map_err(|_| "secure at-rest key generation failed")?;
            setup_values.push((
                "RUANGKIT_SECRET_KEY".into(),
                base64::Engine::encode(&base64::engine::general_purpose::STANDARD, secret_key),
            ));
        }
        if !setup_values.is_empty() {
            crate::envfile::set_many(&setup_values)
                .map_err(|_| "could not securely persist generated Core credentials")?;
            for (key, value) in setup_values {
                unsafe {
                    env::set_var(key, value);
                }
            }
        }
        let db_path = env::var("CORE_DB_PATH").unwrap_or_else(|_| "./data/ruangkit-core.db".into());
        let coalesce_ms = env::var("CLOUD_MQTT_COALESCE_MS")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(120);
        Ok(Self {
            bind_host: env::var("CORE_BIND_HOST").unwrap_or_else(|_| "127.0.0.1".into()),
            port,
            token: SecretString::new(token.into()),
            name: env::var("CORE_NAME").unwrap_or_else(|_| "Home Core".into()),
            db_path: PathBuf::from(db_path),
            cloud_mqtt_url: env::var("CLOUD_MQTT_URL").ok(),
            cloud_mqtt_username: env::var("CLOUD_MQTT_USER").ok(),
            cloud_mqtt_password: env::var("CLOUD_MQTT_PASS")
                .ok()
                .map(|value| SecretString::new(value.into())),
            cloud_mqtt_core_key: env::var("CLOUD_MQTT_CORE_KEY").ok(),
            coalesce_ms: coalesce_ms.clamp(20, 5000),
            read_token: env::var("CORE_READ_TOKEN")
                .ok()
                .filter(|value| !value.trim().is_empty())
                .map(|value| SecretString::new(value.into())),
            control_token: env::var("CORE_CONTROL_TOKEN")
                .ok()
                .filter(|value| !value.trim().is_empty())
                .map(|value| SecretString::new(value.into())),
        })
    }
}
