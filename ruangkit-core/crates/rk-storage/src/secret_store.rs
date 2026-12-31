//! AES-256-GCM at-rest secret storage compatible with the Node `rksec:v1:` format.
use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use rand::{rngs::SysRng, TryRng};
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
                SysRng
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
        SysRng
            .try_fill_bytes(&mut nonce)
            .map_err(|_| io::Error::other("secure random source unavailable"))?;
        let nonce_array: Nonce<_> = Nonce::from(nonce);
        let ciphertext = cipher
            .encrypt(&nonce_array, value.as_bytes())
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
        let nonce_bytes: [u8; 12] = nonce.as_slice().try_into().map_err(|_| invalid_secret())?;
        let nonce_array: Nonce<_> = Nonce::from(nonce_bytes);
        let cipher = Aes256Gcm::new_from_slice(&self.key).map_err(|_| invalid_secret())?;
        let plaintext = cipher
            .decrypt(&nonce_array, sealed.as_ref())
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
#[path = "../test/secret_store.rs"]
mod tests;
