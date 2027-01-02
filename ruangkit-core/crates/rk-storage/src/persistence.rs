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
    migrate_schema(&mut db)?;
    secure_database_files(path)?;
    Ok(db)
}

/// Additive, idempotent schema migrations for existing SQLite files. Never
/// drops or rewrites legacy tables/rows; only creates new tables and adds
/// nullable/defaulted columns.
pub fn migrate_schema(db: &mut Connection) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    tx.execute_batch(CANONICAL_SCHEMA)?;
    let mut legacy_local_enabled_added = false;
    for (table, column, definition) in [
        ("zigbee_devices", "exposes_json", "TEXT NOT NULL DEFAULT ''"),
        ("devices", "ha_export", "INTEGER"),
        ("command_journal", "dispatched_at", "TEXT"),
        (
            "tuya_local_devices",
            "enabled",
            "INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "tuya_local_devices",
            "connection_state",
            "TEXT NOT NULL DEFAULT 'unknown'",
        ),
        ("tuya_local_devices", "last_success_at", "TEXT"),
        ("tuya_local_devices", "last_failure_at", "TEXT"),
        ("tuya_local_devices", "last_error_code", "TEXT"),
        (
            "tuya_local_devices",
            "product_key",
            "TEXT NOT NULL DEFAULT ''",
        ),
        (
            "tuya_local_devices",
            "product_id",
            "TEXT NOT NULL DEFAULT ''",
        ),
        ("tuya_local_devices", "firmware", "TEXT NOT NULL DEFAULT ''"),
        (
            "tuya_local_devices",
            "profile_id",
            "TEXT NOT NULL DEFAULT ''",
        ),
        (
            "tuya_local_devices",
            "ir_profile",
            "TEXT NOT NULL DEFAULT ''",
        ),
        ("tuya_cloud_config", "enabled", "INTEGER NOT NULL DEFAULT 1"),
        ("tuya_cloud_config", "last_sync_at", "TEXT"),
        (
            "tuya_cloud_config",
            "last_sync_status",
            "TEXT NOT NULL DEFAULT ''",
        ),
        ("tuya_cloud_config", "last_error_code", "TEXT"),
        ("tuya_cloud_config", "last_error_message", "TEXT"),
        (
            "tuya_cloud_devices",
            "product_id",
            "TEXT NOT NULL DEFAULT ''",
        ),
        (
            "tuya_cloud_devices",
            "spec_version",
            "TEXT NOT NULL DEFAULT ''",
        ),
        ("device_profiles", "source", "TEXT NOT NULL DEFAULT 'user'"),
        ("command_journal", "error_code", "TEXT"),
        ("command_journal", "error_stage", "TEXT"),
        ("command_journal", "error_kind", "TEXT"),
        ("command_journal", "dispatch_generation", "INTEGER"),
        ("tuya_cloud_ir_keys", "vendor_key_id", "INTEGER"),
        (
            "tuya_ir_operations",
            "request_id",
            "TEXT NOT NULL DEFAULT ''",
        ),
        (
            "tuya_cloud_ir_remotes",
            "remote_kind",
            "TEXT NOT NULL DEFAULT 'unknown'",
        ),
        (
            "tuya_ir_operations",
            "timeout_seconds",
            "INTEGER NOT NULL DEFAULT 30",
        ),
        (
            "tuya_cloud_specifications",
            "category",
            "TEXT NOT NULL DEFAULT ''",
        ),
        (
            "tuya_cloud_specifications",
            "product_id",
            "TEXT NOT NULL DEFAULT ''",
        ),
        ("tuya_cloud_config", "last_command_at", "TEXT"),
        (
            "tuya_cloud_config",
            "last_command_status",
            "TEXT NOT NULL DEFAULT ''",
        ),
        ("tuya_cloud_config", "last_command_error_code", "TEXT"),
        ("device_capabilities", "display_name", "TEXT"),
        (
            "tuya_cloud_config",
            "config_revision",
            "INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "tuya_cloud_devices",
            "account_revision",
            "INTEGER NOT NULL DEFAULT 0",
        ),
        ("command_journal", "dispatch_config_revision", "INTEGER"),
        ("command_journal", "execution_expires_at", "TEXT"),
        ("command_journal", "dispatch_boundary_sequence", "INTEGER"),
        ("devices", "availability_at", "TEXT"),
        ("devices", "observation_adapter", "TEXT NOT NULL DEFAULT ''"),
        ("devices", "observation_generation", "INTEGER"),
        ("devices", "observation_event_sequence", "INTEGER"),
        ("tuya_cloud_config", "local_daily_budget", "INTEGER"),
        (
            "tuya_cloud_config",
            "refresh_cooldown_seconds",
            "INTEGER NOT NULL DEFAULT 5",
        ),
        (
            "tuya_ir_remotes",
            "remote_type",
            "TEXT NOT NULL DEFAULT 'generic'",
        ),
        ("tuya_ir_codes", "climate_state_json", "TEXT"),
        ("tuya_ir_codes", "climate_tuple_key", "TEXT"),
        ("tuya_ir_operations", "climate_state_json", "TEXT"),
    ] {
        if !column_exists(&tx, table, column)? {
            tx.execute(
                &format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"),
                [],
            )?;
            if table == "tuya_local_devices" && column == "enabled" {
                legacy_local_enabled_added = true;
            }
        }
    }
    tx.execute_batch("CREATE TABLE IF NOT EXISTS device_capability_observations(device_id TEXT NOT NULL, capability_key TEXT NOT NULL, value_json TEXT NOT NULL, observed_at TEXT NOT NULL, adapter TEXT NOT NULL DEFAULT '', generation INTEGER, event_sequence INTEGER, observation_revision INTEGER, PRIMARY KEY(device_id, capability_key))")?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS tuya_cloud_usage(config_identity TEXT NOT NULL, period_day TEXT NOT NULL, period_month TEXT NOT NULL, category TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0, coalesced INTEGER NOT NULL DEFAULT 0, last_attempt_at TEXT, PRIMARY KEY(config_identity, period_day, period_month, category))")?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS tuya_cloud_policy_state(config_identity TEXT PRIMARY KEY, retry_after_until TEXT, exhausted_code TEXT, blocked_reason TEXT, last_refresh_at TEXT, last_successful_refresh_at TEXT, last_refresh_error_code TEXT, last_refresh_error_at TEXT, updated_at TEXT NOT NULL)")?;
    tx.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS idx_tuya_ir_operations_request ON tuya_ir_operations(request_id) WHERE request_id!=''")?;
    tx.execute_batch("CREATE UNIQUE INDEX IF NOT EXISTS idx_tuya_ir_codes_climate_tuple ON tuya_ir_codes(remote_id, climate_tuple_key) WHERE climate_tuple_key IS NOT NULL")?;
    if legacy_local_enabled_added {
        // Conservative migration: only rows that were online at the old
        // snapshot start automatically; old online=0 could mean an explicit
        // user disconnect or a transient outage, so it stays disabled until
        // explicitly re-enabled. Existing IDs/keys/profile/history are kept.
        tx.execute(
            "UPDATE tuya_local_devices SET enabled=CASE WHEN online!=0 THEN 1 ELSE 0 END",
            [],
        )?;
    }
    let applied_at = crate::time_util::now_iso();
    tx.execute(
        "INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(2, ?1)",
        [&applied_at],
    )?;
    tx.execute(
        "INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(3, ?1)",
        [&applied_at],
    )?;
    tx.execute(
        "INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(4, ?1)",
        [&applied_at],
    )?;
    tx.execute(
        "INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(5, ?1)",
        [&applied_at],
    )?;
    tx.pragma_update(None, "user_version", 5)?;
    tx.commit()
}

fn column_exists(db: &Connection, table: &str, column: &str) -> rusqlite::Result<bool> {
    let mut statement = db.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let name: String = row.get(1)?;
        if name == column {
            return Ok(true);
        }
    }
    Ok(false)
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
CREATE TABLE IF NOT EXISTS tuya_cloud_config(id TEXT PRIMARY KEY,region TEXT NOT NULL,client_id TEXT NOT NULL,client_secret TEXT NOT NULL,uid TEXT NOT NULL DEFAULT '',enabled INTEGER NOT NULL DEFAULT 1,last_sync_at TEXT,last_sync_status TEXT NOT NULL DEFAULT '',last_error_code TEXT,last_error_message TEXT,last_command_at TEXT,last_command_status TEXT NOT NULL DEFAULT '',last_command_error_code TEXT,config_revision INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tuya_cloud_devices(id TEXT PRIMARY KEY,name TEXT NOT NULL,category TEXT NOT NULL DEFAULT '',product_name TEXT NOT NULL DEFAULT '',product_id TEXT NOT NULL DEFAULT '',spec_version TEXT NOT NULL DEFAULT '',online INTEGER NOT NULL DEFAULT 0,ip TEXT NOT NULL DEFAULT '',local_key TEXT NOT NULL DEFAULT '',status_json TEXT NOT NULL DEFAULT '[]',account_revision INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tuya_local_devices(device_id TEXT PRIMARY KEY,local_key TEXT NOT NULL,ip TEXT NOT NULL,version TEXT NOT NULL,name TEXT NOT NULL DEFAULT '',dp_index INTEGER NOT NULL DEFAULT 1,dp_code TEXT NOT NULL DEFAULT '',dps_json TEXT NOT NULL DEFAULT '{}',online INTEGER NOT NULL DEFAULT 0,enabled INTEGER NOT NULL DEFAULT 1,connection_state TEXT NOT NULL DEFAULT 'unknown',last_success_at TEXT,last_failure_at TEXT,last_error_code TEXT,product_key TEXT NOT NULL DEFAULT '',product_id TEXT NOT NULL DEFAULT '',firmware TEXT NOT NULL DEFAULT '',profile_id TEXT NOT NULL DEFAULT '',ir_profile TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS zigbee_config(id TEXT PRIMARY KEY,broker_url TEXT NOT NULL,username TEXT NOT NULL DEFAULT '',password TEXT NOT NULL DEFAULT '',base_topic TEXT NOT NULL DEFAULT 'zigbee2mqtt',updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS zigbee_devices(ieee_address TEXT PRIMARY KEY,friendly_name TEXT NOT NULL,online INTEGER NOT NULL DEFAULT 0,metrics_json TEXT NOT NULL DEFAULT '{}',model TEXT NOT NULL DEFAULT '',updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS core_logs(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,timestamp TEXT NOT NULL,level TEXT NOT NULL,module TEXT NOT NULL,device_id TEXT NOT NULL DEFAULT '',message TEXT NOT NULL,traceparent TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_core_logs_seq ON core_logs(seq DESC);
CREATE INDEX IF NOT EXISTS idx_core_logs_mod_lvl ON core_logs(module,level,seq DESC);
"#;

pub const CANONICAL_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS core_identity(id INTEGER PRIMARY KEY CHECK(id=1), core_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS api_tokens(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK(scope IN ('read','control','admin')),
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS devices(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT '',
  manufacturer TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  availability TEXT NOT NULL DEFAULT 'unknown',
  revision INTEGER NOT NULL DEFAULT 0,
  state_json TEXT NOT NULL DEFAULT '{}',
  observed_at TEXT,
  availability_at TEXT,
  observation_adapter TEXT NOT NULL DEFAULT '',
  observation_generation INTEGER,
  observation_event_sequence INTEGER,
  removed INTEGER NOT NULL DEFAULT 0,
  ha_export INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS device_bindings(
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  adapter TEXT NOT NULL,
  native_id TEXT NOT NULL,
  endpoint TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 100,
  created_at TEXT NOT NULL,
  PRIMARY KEY(adapter,native_id,endpoint)
);
CREATE INDEX IF NOT EXISTS idx_device_bindings_device ON device_bindings(device_id);
CREATE TABLE IF NOT EXISTS device_capabilities(
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL DEFAULT '',
  capability_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  access TEXT NOT NULL,
  value_type TEXT NOT NULL,
  unit TEXT,
  min REAL,
  max REAL,
  step REAL,
  enum_json TEXT,
  device_class TEXT,
  display_name TEXT,
  fields_json TEXT,
  PRIMARY KEY(device_id, endpoint, capability_id)
);
CREATE TABLE IF NOT EXISTS capability_mappings(
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL DEFAULT '',
  capability_id TEXT NOT NULL,
  adapter TEXT NOT NULL,
  mapping_json TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY(device_id, endpoint, capability_id, adapter)
);
CREATE TABLE IF NOT EXISTS device_profiles(
  device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  profile_json TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'user',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS command_journal(
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  principal TEXT NOT NULL,
  request_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  endpoint TEXT NOT NULL DEFAULT '',
  value_json TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  dispatched_at TEXT,
  error_code TEXT,
  error_stage TEXT,
  error_kind TEXT,
  dispatch_generation INTEGER,
  dispatch_config_revision INTEGER,
  execution_expires_at TEXT,
  dispatch_boundary_sequence INTEGER,
  UNIQUE(principal, request_id)
);
CREATE TABLE IF NOT EXISTS device_capability_observations(
  device_id TEXT NOT NULL,
  capability_key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  adapter TEXT NOT NULL DEFAULT '',
  generation INTEGER,
  event_sequence INTEGER,
  observation_revision INTEGER,
  PRIMARY KEY(device_id, capability_key)
);
CREATE TABLE IF NOT EXISTS tuya_cloud_usage(
  config_identity TEXT NOT NULL,
  period_day TEXT NOT NULL,
  period_month TEXT NOT NULL,
  category TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  blocked INTEGER NOT NULL DEFAULT 0,
  coalesced INTEGER NOT NULL DEFAULT 0,
  last_attempt_at TEXT,
  PRIMARY KEY(config_identity, period_day, period_month, category)
);
CREATE TABLE IF NOT EXISTS tuya_cloud_policy_state(
  config_identity TEXT PRIMARY KEY,
  retry_after_until TEXT,
  exhausted_code TEXT,
  blocked_reason TEXT,
  last_refresh_at TEXT,
  last_successful_refresh_at TEXT,
  last_refresh_error_code TEXT,
  last_refresh_error_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_command_device ON command_journal(device_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_command_expires ON command_journal(expires_at);
CREATE TABLE IF NOT EXISTS integration_config(
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  url TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  password TEXT NOT NULL DEFAULT '',
  settings_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS generic_mqtt_devices(
  device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  config_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ha_discovery_manifest(
  topic TEXT PRIMARY KEY,
  entity_key TEXT NOT NULL,
  device_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mqtt_pending_cleanup(
  topic TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tuya_cloud_specifications(
  device_id TEXT PRIMARY KEY,
  specification_json TEXT NOT NULL,
  provenance TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  product_id TEXT NOT NULL DEFAULT '',
  fetched_at TEXT NOT NULL,
  stale INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tuya_ir_remotes(
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(device_id, name)
);
CREATE INDEX IF NOT EXISTS idx_tuya_ir_remotes_device ON tuya_ir_remotes(device_id);
CREATE TABLE IF NOT EXISTS tuya_ir_codes(
  id TEXT PRIMARY KEY,
  remote_id TEXT NOT NULL REFERENCES tuya_ir_remotes(id) ON DELETE CASCADE,
  command_name TEXT NOT NULL,
  encoding_format TEXT NOT NULL,
  raw_code TEXT NOT NULL,
  head TEXT,
  profile TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(remote_id, command_name)
);
CREATE INDEX IF NOT EXISTS idx_tuya_ir_codes_remote ON tuya_ir_codes(remote_id);
CREATE TABLE IF NOT EXISTS tuya_ir_operations(
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE RESTRICT,
  remote_name TEXT NOT NULL,
  command_name TEXT,
  state TEXT NOT NULL,
  error_code TEXT,
  cleanup_required INTEGER NOT NULL DEFAULT 0,
  overwrite INTEGER NOT NULL DEFAULT 0,
  request_id TEXT NOT NULL DEFAULT '',
  timeout_seconds INTEGER NOT NULL DEFAULT 30,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deadline_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tuya_ir_operations_device ON tuya_ir_operations(device_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS tuya_cloud_ir_remotes(
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  remote_id TEXT NOT NULL,
  config_identity TEXT NOT NULL,
  remote_name TEXT NOT NULL,
  category_id INTEGER NOT NULL DEFAULT 0,
  brand_id INTEGER NOT NULL DEFAULT 0,
  brand_name TEXT NOT NULL DEFAULT '',
  remote_index INTEGER NOT NULL DEFAULT 0,
  is_diy INTEGER NOT NULL DEFAULT 0,
  remote_kind TEXT NOT NULL DEFAULT 'unknown',
  single_air INTEGER,
  duplicate_power INTEGER,
  keys_fetched_at TEXT,
  stale INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(device_id, remote_id)
);
CREATE INDEX IF NOT EXISTS idx_tuya_cloud_ir_remotes_device ON tuya_cloud_ir_remotes(device_id, config_identity);
CREATE TABLE IF NOT EXISTS tuya_cloud_ir_keys(
  device_id TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  key_id TEXT NOT NULL,
  vendor_key_id INTEGER,
  key_code TEXT NOT NULL,
  key_name TEXT NOT NULL,
  standard_key INTEGER NOT NULL DEFAULT 1,
  opaque_code TEXT NOT NULL DEFAULT '',
  climate_state_json TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(device_id, remote_id, key_id),
  FOREIGN KEY(device_id, remote_id) REFERENCES tuya_cloud_ir_remotes(device_id, remote_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS tuya_cloud_ir_operations(
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  config_identity TEXT NOT NULL,
  remote_id TEXT,
  remote_name TEXT NOT NULL,
  category_id INTEGER NOT NULL DEFAULT 0,
  key_name TEXT NOT NULL,
  climate_state_json TEXT,
  learning_time INTEGER,
  captured_code TEXT,
  state TEXT NOT NULL,
  error_code TEXT,
  cleanup_required INTEGER NOT NULL DEFAULT 0,
  request_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deadline_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tuya_cloud_ir_ops_device ON tuya_cloud_ir_operations(device_id, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tuya_cloud_ir_active_op ON tuya_cloud_ir_operations(device_id) WHERE state IN ('arming','waiting','captured','saving') OR cleanup_required != 0;
"#;

#[cfg(test)]
#[path = "../test/persistence.rs"]
mod tests;
