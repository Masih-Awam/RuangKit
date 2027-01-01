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

#[test]
fn legacy_schema_migration_is_additive_idempotent_and_preserves_rows() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("legacy.db");
    {
        // Build a database that only has the original legacy tables/rows.
        let legacy = rusqlite::Connection::open(&path).unwrap();
        legacy
                .execute_batch(
                    "CREATE TABLE tuya_local_devices(device_id TEXT PRIMARY KEY,local_key TEXT NOT NULL,ip TEXT NOT NULL,version TEXT NOT NULL,name TEXT NOT NULL DEFAULT '',dp_index INTEGER NOT NULL DEFAULT 1,dp_code TEXT NOT NULL DEFAULT '',dps_json TEXT NOT NULL DEFAULT '{}',online INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL);
                     CREATE TABLE zigbee_devices(ieee_address TEXT PRIMARY KEY,friendly_name TEXT NOT NULL,online INTEGER NOT NULL DEFAULT 0,metrics_json TEXT NOT NULL DEFAULT '{}',model TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL);
                     INSERT INTO tuya_local_devices(device_id,local_key,ip,version,name,online,updated_at) VALUES('legacy-tuya','0123456789abcdef','192.168.1.5','3.3','Legacy Lamp',1,'2026-01-01T00:00:00Z');
                     INSERT INTO zigbee_devices(ieee_address,friendly_name,online,updated_at) VALUES('0x00124b0000000001','Legacy Zigbee',1,'2026-01-01T00:00:00Z');",
                )
                .unwrap();
    }
    let store = crate::secret_store::SecretStore::from_environment(true).unwrap();
    {
        let db = open_with_secrets(&path, &store).unwrap();
        let name: String = db
            .query_row(
                "SELECT name FROM tuya_local_devices WHERE device_id='legacy-tuya'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(name, "Legacy Lamp");
        let friendly: String = db
            .query_row(
                "SELECT friendly_name FROM zigbee_devices WHERE ieee_address='0x00124b0000000001'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(friendly, "Legacy Zigbee");
        let exposes: String = db
            .query_row(
                "SELECT exposes_json FROM zigbee_devices WHERE ieee_address='0x00124b0000000001'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(exposes, "");
        let version: i64 = db
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, 5);
    }
    // Re-opening applies the same migration without errors or duplicates.
    let reopened = open_with_secrets(&path, &store).unwrap();
    let migrated: i64 = reopened
        .query_row("SELECT COUNT(*) FROM schema_migrations", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(migrated, 4);
    let devices: i64 = reopened
        .query_row("SELECT COUNT(*) FROM devices", [], |row| row.get(0))
        .unwrap();
    assert_eq!(devices, 0);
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
