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
        if value.is_empty() || value.starts_with(PREFIX) {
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
                let already_encrypted = value.starts_with(PREFIX);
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
