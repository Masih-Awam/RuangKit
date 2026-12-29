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
    let db = persistence::open_with_secrets(std::path::Path::new(":memory:"), &secrets).unwrap();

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
        read_token: None,
        control_token: None,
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
