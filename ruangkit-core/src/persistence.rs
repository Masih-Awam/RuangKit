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
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
    }
    let mut db = Connection::open(path)?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;")?;
    db.execute_batch(SCHEMA)?;
    secrets.migrate_database(&mut db)?;
    #[cfg(unix)]
    if path != Path::new(":memory:") {
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(db)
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
}
