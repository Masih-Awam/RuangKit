use super::*;
use std::path::Path;
#[test]
fn node_compatible_round_trip_and_fail_closed_restart_key() {
    let store = SecretStore { key: [7; 32] };
    let encrypted = store.encrypt("secret-value").unwrap();
    assert!(encrypted.starts_with(PREFIX));
    assert_eq!(store.decrypt(&encrypted).unwrap(), "secret-value");
    assert!(SecretStore { key: [8; 32] }.decrypt(&encrypted).is_err());
}

#[test]
fn literal_ciphertext_prefix_is_encrypted_as_plaintext_and_migrated() {
    let store = SecretStore { key: [5; 32] };
    let literal = "rksec:v1:this-is-a-literal-secret";
    let encrypted = store.encrypt(literal).unwrap();
    assert_ne!(encrypted, literal);
    assert_eq!(store.decrypt(&encrypted).unwrap(), literal);

    let mut db = crate::persistence::open(Path::new(":memory:")).unwrap();
    db.execute("INSERT INTO mqtt_config(id,broker_url,username,password,updated_at) VALUES('default','mqtts://test',?1,'','now')", [literal]).unwrap();
    store.migrate_database(&mut db).unwrap();
    let persisted: String = db
        .query_row("SELECT username FROM mqtt_config", [], |row| row.get(0))
        .unwrap();
    assert_ne!(persisted, literal);
    assert_eq!(store.decrypt(&persisted).unwrap(), literal);
}

#[test]
fn migration_encrypts_legacy_rows_and_validates_existing_ciphertext() {
    let store = SecretStore { key: [9; 32] };
    let mut db = crate::persistence::open(Path::new(":memory:")).unwrap();
    db.execute("INSERT INTO mqtt_config(id,broker_url,username,password,updated_at) VALUES('default','mqtts://broker.test','user','pass','now')", []).unwrap();
    store.migrate_database(&mut db).unwrap();
    let encrypted: String = db
        .query_row("SELECT password FROM mqtt_config", [], |r| r.get(0))
        .unwrap();
    assert!(encrypted.starts_with(PREFIX));
    assert_eq!(store.decrypt(&encrypted).unwrap(), "pass");
    assert!(SecretStore { key: [2; 32] }
        .migrate_database(&mut db)
        .is_err());
}

#[test]
fn decrypts_ciphertext_fixture_emitted_by_node_secret_store() {
    let store = SecretStore { key: [7; 32] };
    let ciphertext = "rksec:v1:AAECAwQFBgcICQoL:0WpE0muq2_qC1tEUzieUIQ:du6NFTBvsDEDx5f5zysJmZNZwg";
    assert_eq!(store.decrypt(ciphertext).unwrap(), "node-fixture-secret");
}

#[test]
fn migrates_seeded_go_schema_rows_and_existing_node_ciphertext() {
    let store = SecretStore { key: [7; 32] };
    let mut db = Connection::open_in_memory().unwrap();
    db.execute_batch(
            "CREATE TABLE mqtt_config(id TEXT PRIMARY KEY,broker_url TEXT NOT NULL,username TEXT NOT NULL,password TEXT NOT NULL,updated_at TEXT NOT NULL);
             CREATE TABLE cloud_mqtt_config(id TEXT PRIMARY KEY,broker_url TEXT NOT NULL,username TEXT NOT NULL,password TEXT NOT NULL,core_key TEXT NOT NULL,coalesce_ms INTEGER NOT NULL,updated_at TEXT NOT NULL);
             CREATE TABLE tuya_cloud_config(id TEXT PRIMARY KEY,region TEXT NOT NULL,client_id TEXT NOT NULL,client_secret TEXT NOT NULL,uid TEXT NOT NULL,updated_at TEXT NOT NULL);
             CREATE TABLE tuya_cloud_devices(id TEXT PRIMARY KEY,name TEXT NOT NULL,category TEXT NOT NULL,product_name TEXT NOT NULL,online INTEGER NOT NULL,ip TEXT NOT NULL,local_key TEXT NOT NULL,status_json TEXT NOT NULL,updated_at TEXT NOT NULL);
             CREATE TABLE tuya_local_devices(device_id TEXT PRIMARY KEY,local_key TEXT NOT NULL,ip TEXT NOT NULL,version TEXT NOT NULL,name TEXT NOT NULL,dp_index INTEGER NOT NULL,dp_code TEXT NOT NULL,dps_json TEXT NOT NULL,online INTEGER NOT NULL,updated_at TEXT NOT NULL);
             CREATE TABLE zigbee_config(id TEXT PRIMARY KEY,broker_url TEXT NOT NULL,username TEXT NOT NULL,password TEXT NOT NULL,base_topic TEXT NOT NULL,updated_at TEXT NOT NULL);
             CREATE TABLE core_logs(seq INTEGER PRIMARY KEY,id TEXT NOT NULL,timestamp TEXT NOT NULL,level TEXT NOT NULL,module TEXT NOT NULL,device_id TEXT NOT NULL,message TEXT NOT NULL,traceparent TEXT NOT NULL);",
        )
        .unwrap();
    db.execute("INSERT INTO mqtt_config VALUES('default','mqtts://broker.test','legacy-user','legacy-pass','now')", []).unwrap();
    db.execute("INSERT INTO cloud_mqtt_config VALUES('default','mqtts://cloud.test','', '', 'rksec:v1:AAECAwQFBgcICQoL:0WpE0muq2_qC1tEUzieUIQ:du6NFTBvsDEDx5f5zysJmZNZwg',120,'now')", []).unwrap();
    db.execute("INSERT INTO tuya_cloud_config VALUES('default','sg','client','legacy-cloud-secret','','now')", []).unwrap();
    store.migrate_database(&mut db).unwrap();
    let username: String = db
        .query_row("SELECT username FROM mqtt_config", [], |r| r.get(0))
        .unwrap();
    assert_eq!(store.decrypt(&username).unwrap(), "legacy-user");
    let core_key: String = db
        .query_row("SELECT core_key FROM cloud_mqtt_config", [], |r| r.get(0))
        .unwrap();
    assert_eq!(store.decrypt(&core_key).unwrap(), "node-fixture-secret");
    let cloud_secret: String = db
        .query_row("SELECT client_secret FROM tuya_cloud_config", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(store.decrypt(&cloud_secret).unwrap(), "legacy-cloud-secret");
}

#[test]
fn persistent_storage_requires_explicit_key() {
    let old = env::var_os("RUANGKIT_SECRET_KEY");
    env::remove_var("RUANGKIT_SECRET_KEY");
    assert!(SecretStore::from_environment(false).is_err());
    assert!(SecretStore::from_environment(true).is_ok());
    if let Some(value) = old {
        env::set_var("RUANGKIT_SECRET_KEY", value);
    }
}
