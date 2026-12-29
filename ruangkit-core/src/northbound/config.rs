use super::*;

pub struct NorthboundBroker {
    pub host: String,
    pub port: u16,
    pub tls: bool,
}

#[derive(Clone)]
pub struct NorthboundConfig {
    pub enabled: bool,
    pub url: String,
    pub username: String,
    pub password: String,
    pub topic_root: String,
}

impl std::fmt::Debug for NorthboundConfig {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("NorthboundConfig")
            .field("enabled", &self.enabled)
            .field("url", &self.url)
            .field("usernameSet", &!self.username.is_empty())
            .field("passwordSet", &!self.password.is_empty())
            .field("topic_root", &self.topic_root)
            .finish()
    }
}

impl Default for NorthboundConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            url: String::new(),
            username: String::new(),
            password: String::new(),
            topic_root: DEFAULT_TOPIC_ROOT.to_owned(),
        }
    }
}

pub struct MqttConfigUpdate {
    pub enabled: Option<bool>,
    pub url: Option<String>,
    pub username: Option<String>,
    pub password: Option<String>,
    pub topic_root: Option<String>,
}

pub fn validate_topic_root(root: &str) -> Result<(), String> {
    if root.is_empty()
        || root.len() > 128
        || root.starts_with('/')
        || root.ends_with('/')
        || root.starts_with("$SYS")
        || root == "homeassistant"
        || root.starts_with("homeassistant/")
        || root.starts_with("ruangkit/v1/cores")
        || root.contains(['#', '+', '\0'])
        || root.split('/').any(|part| {
            part.is_empty()
                || part == "."
                || part == ".."
                || !part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        })
    {
        return Err(
            "Topic root must be a safe MQTT path distinct from legacy cores and HA prefixes".into(),
        );
    }
    Ok(())
}

fn private_or_lan_host(host: &str) -> bool {
    let lowered = host.trim_end_matches('.').to_ascii_lowercase();
    if lowered == "localhost"
        || lowered.ends_with(".local")
        || lowered.ends_with(".lan")
        || lowered.ends_with(".home.arpa")
    {
        return true;
    }
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => ip.is_private() || ip.is_loopback() || ip.is_link_local(),
        Ok(std::net::IpAddr::V6(ip)) => {
            ip.is_loopback()
                || ip.is_unique_local()
                || ip.is_unicast_link_local()
                || ip.to_ipv4_mapped().is_some_and(|mapped| {
                    mapped.is_private() || mapped.is_loopback() || mapped.is_link_local()
                })
        }
        Err(_) => false,
    }
}

/// Parse and validate a northbound broker URL. Private/LAN targets may opt in
/// to plaintext `mqtt://` only with explicit credentials; all other endpoints
/// must use TLS (`mqtts://`). Credentials embedded in the URL are rejected.
pub fn parse_northbound_broker(url: &str, username: &str) -> Result<NorthboundBroker, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "Invalid broker URL".to_owned())?;
    if !matches!(parsed.scheme(), "mqtt" | "mqtts") {
        return Err("Northbound broker URL must use mqtt:// (trusted LAN only) or mqtts://".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Broker URL must not embed credentials".into());
    }
    if parsed.path() != "/" && !parsed.path().is_empty() {
        return Err("Broker URL must not include a path".into());
    }
    let host = parsed
        .host_str()
        .filter(|host| !host.is_empty())
        .ok_or_else(|| "Broker URL has no host".to_owned())?
        .to_owned();
    let tls = parsed.scheme() == "mqtts";
    if !tls {
        if !private_or_lan_host(&host) {
            return Err("WAN broker endpoints require TLS (mqtts://)".into());
        }
        if username.is_empty() {
            return Err("LAN mqtt:// requires explicit broker credentials (username)".into());
        }
    }
    if username.is_empty() {
        return Err("Northbound MQTT requires authenticated broker credentials (username)".into());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("Broker URL must not include query or fragment".into());
    }
    Ok(NorthboundBroker {
        host,
        port: parsed.port().unwrap_or(if tls { 8883 } else { 1883 }),
        tls,
    })
}

pub fn load_mqtt_config(
    db: &Connection,
    secrets: &crate::secret_store::SecretStore,
) -> Result<NorthboundConfig, String> {
    let row: Option<(i64, String, String, String, String)> = db
        .query_row(
            "SELECT enabled,url,username,password,settings_json FROM integration_config WHERE id=?1",
            [INTEGRATION_MQTT],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("read northbound MQTT config: {error}"))?;
    let Some((enabled, url, username, password, settings_json)) = row else {
        return Ok(NorthboundConfig::default());
    };
    let username = secrets
        .decrypt(&username)
        .map_err(|_| "northbound MQTT username cannot be decrypted".to_owned())?;
    let password = secrets
        .decrypt(&password)
        .map_err(|_| "northbound MQTT password cannot be decrypted".to_owned())?;
    let settings: Value = serde_json::from_str(&settings_json).unwrap_or(Value::Null);
    let topic_root = settings
        .get("topicRoot")
        .and_then(Value::as_str)
        .filter(|root| validate_topic_root(root).is_ok())
        .unwrap_or(DEFAULT_TOPIC_ROOT)
        .to_owned();
    Ok(NorthboundConfig {
        enabled: enabled != 0,
        url,
        username,
        password,
        topic_root,
    })
}

pub fn load_ha_config(db: &Connection) -> HaConfig {
    let settings: Option<String> = db
        .query_row(
            "SELECT settings_json FROM integration_config WHERE id=?1",
            [INTEGRATION_HA],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    settings
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .map(|value| HaConfig::from_settings(&value))
        .unwrap_or_default()
}

pub fn save_ha_config(db: &Connection, config: &HaConfig) -> Result<HaConfig, String> {
    home_assistant::validate_discovery_prefix(&config.discovery_prefix)?;
    home_assistant::validate_status_topic(&config.status_topic)?;
    db.execute(
        "INSERT INTO integration_config(id,enabled,url,username,password,settings_json,updated_at) VALUES(?1,?2,'','','',?3,?4) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,settings_json=excluded.settings_json,updated_at=excluded.updated_at",
        params![
            INTEGRATION_HA,
            config.enabled as i64,
            config.to_settings().to_string(),
            now_iso()
        ],
    )
    .map_err(|error| format!("could not store Home Assistant integration config: {error}"))?;
    Ok(config.clone())
}

pub fn save_mqtt_config(
    db: &Connection,
    secrets: &crate::secret_store::SecretStore,
    update: &MqttConfigUpdate,
) -> Result<NorthboundConfig, String> {
    let previous = load_mqtt_config(db, secrets).ok();
    let existing_row: Option<(i64, String, String, String, String)> = db
        .query_row(
            "SELECT enabled,url,username,password,settings_json FROM integration_config WHERE id=?1",
            [INTEGRATION_MQTT],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()
        .map_err(|error| format!("read northbound MQTT config: {error}"))?;
    let existing_url = existing_row
        .as_ref()
        .map(|row| row.1.clone())
        .unwrap_or_default();
    let existing_enabled = existing_row.as_ref().map(|row| row.0 != 0).unwrap_or(false);
    let new_url = update
        .url
        .as_deref()
        .map(str::trim)
        .filter(|url| !url.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| existing_url.clone());
    let url_changed = !existing_url.is_empty() && existing_url != new_url
        || existing_url.is_empty() && !new_url.is_empty();
    let final_enabled = update.enabled.unwrap_or(existing_enabled);
    let final_username = match &update.username {
        Some(username) => username.clone(),
        None if url_changed => String::new(),
        None => previous
            .as_ref()
            .map(|config| config.username.clone())
            .unwrap_or_default(),
    };
    let final_password = match &update.password {
        Some(password) => password.clone(),
        None if url_changed => String::new(),
        None => previous
            .as_ref()
            .map(|config| config.password.clone())
            .unwrap_or_default(),
    };
    let final_topic_root = update.topic_root.clone().unwrap_or_else(|| {
        previous
            .as_ref()
            .map(|config| config.topic_root.clone())
            .unwrap_or_else(|| DEFAULT_TOPIC_ROOT.to_owned())
    });
    validate_topic_root(&final_topic_root)?;
    if final_enabled {
        if new_url.is_empty() {
            return Err("Enabling northbound MQTT requires a broker URL".into());
        }
        parse_northbound_broker(&new_url, &final_username)?;
    } else if !new_url.is_empty() {
        parse_northbound_broker(
            &new_url,
            if final_username.is_empty() {
                "unused"
            } else {
                &final_username
            },
        )?;
    }
    let encrypted_username = secrets
        .encrypt(&final_username)
        .map_err(|_| "could not protect broker username".to_owned())?;
    let encrypted_password = secrets
        .encrypt(&final_password)
        .map_err(|_| "could not protect broker password".to_owned())?;
    let settings = json!({"topicRoot": final_topic_root});
    db.execute(
        "INSERT INTO integration_config(id,enabled,url,username,password,settings_json,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,url=excluded.url,username=excluded.username,password=excluded.password,settings_json=excluded.settings_json,updated_at=excluded.updated_at",
        params![
            INTEGRATION_MQTT,
            final_enabled as i64,
            new_url,
            encrypted_username,
            encrypted_password,
            settings.to_string(),
            now_iso()
        ],
    )
    .map_err(|error| format!("could not store northbound MQTT config: {error}"))?;
    Ok(NorthboundConfig {
        enabled: final_enabled,
        url: new_url,
        username: final_username,
        password: final_password,
        topic_root: final_topic_root,
    })
}

pub fn update_ha_config(db: &Connection, update: &Value) -> Result<HaConfig, String> {
    let mut config = load_ha_config(db);
    if let Some(enabled) = update.get("enabled") {
        config.enabled = enabled
            .as_bool()
            .ok_or_else(|| "enabled must be a boolean".to_owned())?;
    }
    if let Some(prefix) = update.get("discoveryPrefix") {
        config.discovery_prefix = prefix
            .as_str()
            .ok_or_else(|| "discoveryPrefix must be a string".to_owned())?
            .to_owned();
    }
    if let Some(topic) = update.get("statusTopic") {
        config.status_topic = topic
            .as_str()
            .ok_or_else(|| "statusTopic must be a string".to_owned())?
            .to_owned();
    }
    if let Some(export_zigbee) = update.get("exportZigbee") {
        config.export_zigbee = export_zigbee
            .as_bool()
            .ok_or_else(|| "exportZigbee must be a boolean".to_owned())?;
    }
    save_ha_config(db, &config)
}

pub fn seed_integration_config(
    db: &Connection,
    secrets: &crate::secret_store::SecretStore,
    env: &BTreeMap<String, String>,
) -> Result<(), String> {
    let existing_mqtt: bool = db
        .query_row(
            "SELECT COUNT(*) FROM integration_config WHERE id=?1",
            [INTEGRATION_MQTT],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
        > 0;
    if !existing_mqtt {
        if let Some(url) = env
            .get("NORTHBOUND_MQTT_URL")
            .map(|value| value.trim())
            .filter(|value| !value.is_empty())
        {
            let enabled = env
                .get("NORTHBOUND_MQTT_ENABLED")
                .map(|value| !matches!(value.to_ascii_lowercase().as_str(), "0" | "false" | "no"))
                .unwrap_or(true);
            let username = env
                .get("NORTHBOUND_MQTT_USERNAME")
                .or_else(|| env.get("NORTHBOUND_MQTT_USER"))
                .cloned()
                .unwrap_or_default();
            let password = env
                .get("NORTHBOUND_MQTT_PASSWORD")
                .or_else(|| env.get("NORTHBOUND_MQTT_PASS"))
                .cloned()
                .unwrap_or_default();
            let topic_root = env
                .get("NORTHBOUND_TOPIC_ROOT")
                .filter(|root| validate_topic_root(root).is_ok())
                .cloned()
                .unwrap_or_else(|| DEFAULT_TOPIC_ROOT.to_owned());
            let settings = json!({"topicRoot": topic_root}).to_string();
            let encrypted_username = secrets.encrypt(&username).unwrap_or_default();
            let encrypted_password = secrets.encrypt(&password).unwrap_or_default();
            let _ = db.execute(
                "INSERT OR IGNORE INTO integration_config(id,enabled,url,username,password,settings_json,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![
                    INTEGRATION_MQTT,
                    enabled as i64,
                    url,
                    encrypted_username,
                    encrypted_password,
                    settings,
                    now_iso()
                ],
            );
        }
    }
    let existing_ha: bool = db
        .query_row(
            "SELECT COUNT(*) FROM integration_config WHERE id=?1",
            [INTEGRATION_HA],
            |row| row.get::<_, i64>(0),
        )
        .unwrap_or(0)
        > 0;
    if !existing_ha {
        let has_env = env.contains_key("HA_MQTT_DISCOVERY")
            || env.contains_key("HA_DISCOVERY_PREFIX")
            || env.contains_key("HA_STATUS_TOPIC")
            || env.contains_key("HA_EXPORT_ZIGBEE");
        if has_env {
            let mut config = HaConfig::default();
            if let Some(value) = env.get("HA_MQTT_DISCOVERY") {
                config.enabled = matches!(
                    value.to_ascii_lowercase().as_str(),
                    "1" | "true" | "yes" | "on"
                );
            }
            if let Some(prefix) = env.get("HA_DISCOVERY_PREFIX") {
                if home_assistant::validate_discovery_prefix(prefix).is_ok() {
                    config.discovery_prefix = prefix.clone();
                }
            }
            if let Some(topic) = env.get("HA_STATUS_TOPIC") {
                if home_assistant::validate_status_topic(topic).is_ok() {
                    config.status_topic = topic.clone();
                }
            }
            if let Some(value) = env.get("HA_EXPORT_ZIGBEE") {
                config.export_zigbee = matches!(
                    value.to_ascii_lowercase().as_str(),
                    "1" | "true" | "yes" | "on"
                );
            }
            let _ = save_ha_config(db, &config);
        }
    }
    Ok(())
}

pub fn integration_status(
    db: &Connection,
    secrets: &crate::secret_store::SecretStore,
    core_id: &str,
    local_status: &HashMap<String, String>,
) -> Value {
    let mqtt = load_mqtt_config(db, secrets);
    let ha = load_ha_config(db);
    let manifest_count: i64 = db
        .query_row("SELECT COUNT(*) FROM ha_discovery_manifest", [], |row| {
            row.get(0)
        })
        .unwrap_or(0);
    let pending_cleanup: i64 = db
        .query_row("SELECT COUNT(*) FROM mqtt_pending_cleanup", [], |row| {
            row.get(0)
        })
        .unwrap_or(0);
    let mqtt_status = match &mqtt {
        Ok(config) if !config.enabled => "disabled",
        Ok(_) => local_status
            .get("northbound")
            .map(String::as_str)
            .unwrap_or("starting"),
        Err(_) => "error",
    };
    let ha_status = if !ha.enabled {
        "disabled"
    } else if mqtt.as_ref().map(|config| !config.enabled).unwrap_or(true) {
        "blocked_requires_northbound_mqtt"
    } else {
        local_status
            .get("northbound")
            .map(String::as_str)
            .unwrap_or("starting")
    };
    json!({
        "coreId": core_id,
        "northboundMqtt": {
            "enabled": mqtt.as_ref().map(|config| config.enabled).unwrap_or(false),
            "brokerUrl": mqtt.as_ref().map(|config| config.url.clone()).unwrap_or_default(),
            "usernameSet": mqtt.as_ref().map(|config| !config.username.is_empty()).unwrap_or(false),
            "passwordSet": mqtt.as_ref().map(|config| !config.password.is_empty()).unwrap_or(false),
            "topicRoot": mqtt.as_ref().map(|config| config.topic_root.clone()).unwrap_or_else(|_| DEFAULT_TOPIC_ROOT.to_owned()),
            "gatewayBase": mqtt.as_ref().map(|config| format!("{}/{}", config.topic_root, core_id)).unwrap_or_default(),
            "status": mqtt_status,
            "error": mqtt.as_ref().err().cloned(),
            "pendingCleanupCount": pending_cleanup,
        },
        "homeAssistant": {
            "enabled": ha.enabled,
            "discoveryPrefix": ha.discovery_prefix,
            "statusTopic": ha.status_topic,
            "exportZigbee": ha.export_zigbee,
            "status": ha_status,
            "publishedDiscoveryTopics": manifest_count,
        }
    })
}

// ---------------------------------------------------------------------------
// Topic parsing helpers (pure, testable)
// ---------------------------------------------------------------------------
