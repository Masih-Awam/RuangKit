//! AES-256-GCM at-rest secret storage compatible with the Node `rksec:v1:` format.
use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use rand::{rngs::OsRng, RngCore};
use rusqlite::Connection;
use std::{env, io};
use zeroize::Zeroize;

const PREFIX: &str = "rksec:v1:";

pub struct SecretStore {
    key: [u8; 32],
}

impl SecretStore {
    pub fn from_environment(ephemeral: bool) -> Result<Self, String> {
        match env::var("RUANGKIT_SECRET_KEY") {
            Ok(raw) => {
                let bytes = STANDARD
                    .decode(raw)
                    .map_err(|_| "RUANGKIT_SECRET_KEY must be base64 for 32 bytes")?;
                let key = bytes
                    .try_into()
                    .map_err(|_| "RUANGKIT_SECRET_KEY must be base64 for 32 bytes")?;
                Ok(Self { key })
            }
            Err(_) if ephemeral => {
                let mut key = [0u8; 32];
                OsRng
                    .try_fill_bytes(&mut key)
                    .map_err(|_| "secure secret key generation failed")?;
                Ok(Self { key })
            }
            Err(_) => {
                Err("RUANGKIT_SECRET_KEY is required to persist encrypted Core secrets".into())
            }
        }
    }

    pub fn encrypt(&self, value: &str) -> io::Result<String> {
        if value.is_empty() {
            return Ok(value.to_owned());
        }
        let cipher = Aes256Gcm::new_from_slice(&self.key)
            .map_err(|_| io::Error::other("invalid secret key"))?;
        let mut nonce = [0u8; 12];
        OsRng
            .try_fill_bytes(&mut nonce)
            .map_err(|_| io::Error::other("secure random source unavailable"))?;
        let ciphertext = cipher
            .encrypt(Nonce::from_slice(&nonce), value.as_bytes())
            .map_err(|_| io::Error::other("secret encryption failed"))?;
        Ok(format!(
            "{PREFIX}{}:{}:{}",
            URL_SAFE_NO_PAD.encode(nonce),
            URL_SAFE_NO_PAD.encode(ciphertext[ciphertext.len() - 16..].as_ref()),
            URL_SAFE_NO_PAD.encode(&ciphertext[..ciphertext.len() - 16])
        ))
    }

    pub fn decrypt(&self, value: &str) -> io::Result<String> {
        if !value.starts_with(PREFIX) {
            return Ok(value.to_owned());
        }
        let mut parts = value[PREFIX.len()..].split(':');
        let nonce = URL_SAFE_NO_PAD
            .decode(parts.next().unwrap_or_default())
            .map_err(|_| invalid_secret())?;
        let tag = URL_SAFE_NO_PAD
            .decode(parts.next().unwrap_or_default())
            .map_err(|_| invalid_secret())?;
        let body = URL_SAFE_NO_PAD
            .decode(parts.next().unwrap_or_default())
            .map_err(|_| invalid_secret())?;
        if parts.next().is_some() || nonce.len() != 12 || tag.len() != 16 {
            return Err(invalid_secret());
        }
        let mut sealed = body;
        sealed.extend_from_slice(&tag);
        let cipher = Aes256Gcm::new_from_slice(&self.key).map_err(|_| invalid_secret())?;
        let plaintext = cipher
            .decrypt(Nonce::from_slice(&nonce), sealed.as_ref())
            .map_err(|_| invalid_secret())?;
        String::from_utf8(plaintext).map_err(|_| invalid_secret())
    }

    pub fn migrate_database(&self, db: &mut Connection) -> rusqlite::Result<()> {
        const COLUMNS: &[(&str, &str)] = &[
            ("mqtt_config", "username"),
            ("mqtt_config", "password"),
            ("cloud_mqtt_config", "username"),
            ("cloud_mqtt_config", "password"),
            ("cloud_mqtt_config", "core_key"),
            ("tuya_cloud_config", "client_secret"),
            ("tuya_cloud_devices", "local_key"),
            ("tuya_local_devices", "local_key"),
            ("zigbee_config", "username"),
            ("zigbee_config", "password"),
        ];
        let tx = db.transaction()?;
        for (table, column) in COLUMNS {
            let sql = format!("SELECT rowid,{column} FROM {table} WHERE {column}!=''");
            let rows = {
                let mut stmt = tx.prepare(&sql)?;
                let mapped = stmt.query_map([], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })?;
                mapped.collect::<rusqlite::Result<Vec<_>>>()?
            };
            for (row_id, value) in rows {
                let already_encrypted = value.starts_with(PREFIX) && ciphertext_shape(&value);
                let encoded = if already_encrypted {
                    self.decrypt(&value)
                        .map_err(|_| rusqlite::Error::InvalidQuery)?;
                    value.clone()
                } else {
                    self.encrypt(&value)
                        .map_err(|_| rusqlite::Error::InvalidQuery)?
                };
                if !already_encrypted {
                    tx.execute(
                        &format!("UPDATE {table} SET {column}=?1 WHERE rowid=?2"),
                        rusqlite::params![encoded, row_id],
                    )?;
                }
            }
        }
        tx.commit()
    }
}

fn ciphertext_shape(value: &str) -> bool {
    let Some(encoded) = value.strip_prefix(PREFIX) else {
        return false;
    };
    let mut parts = encoded.split(':');
    let decoded = (
        URL_SAFE_NO_PAD.decode(parts.next().unwrap_or_default()),
        URL_SAFE_NO_PAD.decode(parts.next().unwrap_or_default()),
        URL_SAFE_NO_PAD.decode(parts.next().unwrap_or_default()),
    );
    match decoded {
        (Ok(nonce), Ok(tag), Ok(body)) => {
            parts.next().is_none() && nonce.len() == 12 && tag.len() == 16 && !body.is_empty()
        }
        _ => false,
    }
}

impl Drop for SecretStore {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

fn invalid_secret() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "encrypted secret is invalid or key is incorrect",
    )
}

#[cfg(test)]
mod tests {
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
        let ciphertext =
            "rksec:v1:AAECAwQFBgcICQoL:0WpE0muq2_qC1tEUzieUIQ:du6NFTBvsDEDx5f5zysJmZNZwg";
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
}
