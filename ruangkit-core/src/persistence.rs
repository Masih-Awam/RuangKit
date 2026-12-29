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
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    #[test]
    fn sqlite_schema_is_compatible_and_pragmas_are_enabled() {
        let db = open(Path::new(":memory:")).unwrap();
        let count: i64 = db.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('mqtt_config','cloud_mqtt_config','tuya_cloud_config','tuya_cloud_devices','tuya_local_devices','zigbee_config','zigbee_devices','core_logs')", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 8);
        let mode: String = db
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap();
        assert_eq!(mode, "memory");
    }

    #[cfg(unix)]
    #[test]
    fn persistent_database_and_sqlite_sidecars_are_private_before_use() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("core.db");
        let store = crate::secret_store::SecretStore::from_environment(true).unwrap();
        let db = open_with_secrets(&path, &store).unwrap();
        db.execute("INSERT INTO core_logs(id,timestamp,level,module,message) VALUES('permission-test','now','info','test','write')", []).unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        for suffix in ["-wal", "-shm"] {
            let sidecar = sidecar_path(&path, suffix);
            assert!(sidecar.exists(), "SQLite must have created {suffix}");
            assert_eq!(
                fs::metadata(sidecar).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        drop(db);
    }

    #[cfg(unix)]
    #[test]
    fn persistent_database_recovers_rows_after_reopen_without_cloud_credentials() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("data/ruangkit-core.db");
        let store = crate::secret_store::SecretStore::from_environment(true).unwrap();
        {
            let db = open_with_secrets(&path, &store).unwrap();
            db.execute(
                "INSERT INTO cloud_mqtt_config(id,broker_url,username,password,core_key,coalesce_ms,updated_at) VALUES('default','mqtts://broker.example:8883','user','pass','core_key_local',120,'2026-01-01T00:00:00Z')",
                [],
            )
            .unwrap();
            let mode: String = db
                .query_row("PRAGMA journal_mode", [], |row| row.get(0))
                .unwrap();
            assert_eq!(mode, "wal");
        }
        let reopened = open_with_secrets(&path, &store).unwrap();
        let row: (String, String, String, i64) = reopened
            .query_row(
                "SELECT broker_url,username,password,coalesce_ms FROM cloud_mqtt_config WHERE id='default'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!(row.0, "mqtts://broker.example:8883");
        assert_eq!(row.3, 120);
        assert_eq!(store.decrypt(&row.1).unwrap(), "user");
        assert_eq!(store.decrypt(&row.2).unwrap(), "pass");
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[cfg(unix)]
    #[test]
    fn persistent_database_protects_files_in_existing_shared_directory() {
        let directory = tempfile::tempdir().unwrap();
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o755)).unwrap();
        let path = directory.path().join("core.db");
        let store = crate::secret_store::SecretStore::from_environment(true).unwrap();
        let db = open_with_secrets(&path, &store).unwrap();
        db.execute("INSERT INTO core_logs(id,timestamp,level,module,message) VALUES('shared-parent','now','info','test','private')", []).unwrap();
        for file in [
            &path,
            &sidecar_path(&path, "-wal"),
            &sidecar_path(&path, "-shm"),
        ] {
            assert_eq!(
                fs::metadata(file).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn bare_database_filename_uses_current_directory_and_private_sidecars() {
        let directory = tempfile::tempdir().unwrap();
        let original = std::env::current_dir().unwrap();
        std::env::set_current_dir(directory.path()).unwrap();
        let store = crate::secret_store::SecretStore::from_environment(true).unwrap();
        let db = open_with_secrets(Path::new("core.db"), &store).unwrap();
        db.execute("INSERT INTO core_logs(id,timestamp,level,module,message) VALUES('bare','now','info','test','private')", []).unwrap();
        assert_eq!(
            fs::metadata("core.db").unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            fs::metadata("core.db-wal").unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            fs::metadata("core.db-shm").unwrap().permissions().mode() & 0o777,
            0o600
        );
        drop(db);
        std::env::set_current_dir(original).unwrap();
    }
}
