use rusqlite::Connection;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::{fs, path::Path};

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let store = crate::secret_store::SecretStore::from_environment(path == Path::new(":memory:"))
        .map_err(|_| rusqlite::Error::InvalidQuery)?;
    open_with_secrets(path, &store)
}

pub fn open_with_secrets(
    path: &Path,
    secrets: &crate::secret_store::SecretStore,
) -> rusqlite::Result<Connection> {
    if path != Path::new(":memory:") {
        let parent = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        #[cfg(unix)]
        let parent_existed = parent.exists();
        fs::create_dir_all(parent).map_err(|_| rusqlite::Error::InvalidQuery)?;
        #[cfg(unix)]
        {
            if !parent_existed {
                fs::set_permissions(parent, fs::Permissions::from_mode(0o700))
                    .map_err(|_| rusqlite::Error::InvalidQuery)?;
            }
            for file in [
                path.to_owned(),
                sidecar_path(path, "-wal"),
                sidecar_path(path, "-shm"),
            ] {
                match fs::symlink_metadata(&file) {
                    Ok(metadata) if metadata.file_type().is_symlink() => {
                        return Err(rusqlite::Error::InvalidQuery)
                    }
                    Ok(_) => fs::set_permissions(&file, fs::Permissions::from_mode(0o600))
                        .map_err(|_| rusqlite::Error::InvalidQuery)?,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        use std::fs::OpenOptions;
                        use std::os::unix::fs::OpenOptionsExt;
                        OpenOptions::new()
                            .write(true)
                            .create_new(true)
                            .mode(0o600)
                            .open(&file)
                            .map_err(|_| rusqlite::Error::InvalidQuery)?;
                    }
                    Err(_) => return Err(rusqlite::Error::InvalidQuery),
                }
            }
        }
    }
    let mut db = Connection::open(path)?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")?;
    secure_database_files(path)?;
    db.execute_batch(SCHEMA)?;
    secrets.migrate_database(&mut db)?;
    secure_database_files(path)?;
    Ok(db)
}

fn secure_database_files(path: &Path) -> rusqlite::Result<()> {
    #[cfg(unix)]
    if path != Path::new(":memory:") {
        for file in [
            path.to_owned(),
            sidecar_path(path, "-wal"),
            sidecar_path(path, "-shm"),
        ] {
            match fs::set_permissions(&file, fs::Permissions::from_mode(0o600)) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(rusqlite::Error::InvalidQuery),
            }
        }
    }
    Ok(())
}

#[cfg(unix)]
fn sidecar_path(path: &Path, suffix: &str) -> std::path::PathBuf {
    let mut value = path.as_os_str().to_os_string();
    value.push(suffix);
    value.into()
}

pub const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS mqtt_config(id TEXT PRIMARY KEY,broker_url TEXT NOT NULL,username TEXT NOT NULL DEFAULT '',password TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cloud_mqtt_config(id TEXT PRIMARY KEY,broker_url TEXT NOT NULL,username TEXT NOT NULL DEFAULT '',password TEXT NOT NULL DEFAULT '',core_key TEXT NOT NULL,coalesce_ms INTEGER NOT NULL DEFAULT 120,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tuya_cloud_config(id TEXT PRIMARY KEY,region TEXT NOT NULL,client_id TEXT NOT NULL,client_secret TEXT NOT NULL,uid TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tuya_cloud_devices(id TEXT PRIMARY KEY,name TEXT NOT NULL,category TEXT NOT NULL DEFAULT '',product_name TEXT NOT NULL DEFAULT '',online INTEGER NOT NULL DEFAULT 0,ip TEXT NOT NULL DEFAULT '',local_key TEXT NOT NULL DEFAULT '',status_json TEXT NOT NULL DEFAULT '[]',updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tuya_local_devices(device_id TEXT PRIMARY KEY,local_key TEXT NOT NULL,ip TEXT NOT NULL,version TEXT NOT NULL,name TEXT NOT NULL DEFAULT '',dp_index INTEGER NOT NULL DEFAULT 1,dp_code TEXT NOT NULL DEFAULT '',dps_json TEXT NOT NULL DEFAULT '{}',online INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS zigbee_config(id TEXT PRIMARY KEY,broker_url TEXT NOT NULL,username TEXT NOT NULL DEFAULT '',password TEXT NOT NULL DEFAULT '',base_topic TEXT NOT NULL DEFAULT 'zigbee2mqtt',updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS zigbee_devices(ieee_address TEXT PRIMARY KEY,friendly_name TEXT NOT NULL,online INTEGER NOT NULL DEFAULT 0,metrics_json TEXT NOT NULL DEFAULT '{}',model TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS core_logs(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,timestamp TEXT NOT NULL,level TEXT NOT NULL,module TEXT NOT NULL,device_id TEXT NOT NULL DEFAULT '',message TEXT NOT NULL,traceparent TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_core_logs_seq ON core_logs(seq DESC);
CREATE INDEX IF NOT EXISTS idx_core_logs_mod_lvl ON core_logs(module,level,seq DESC);
"#;

#[cfg(test)]
#[path = "../test/persistence.rs"]
mod tests;
