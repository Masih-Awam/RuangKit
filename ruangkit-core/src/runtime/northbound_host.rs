//! Composition-root implementation of the northbound integration host port.

use crate::AppState;
use futures_util::future::BoxFuture;
use rk_application::{CommandError, SubmitOutcome};
use rk_domain::{CanonicalEvent, Capability, CommandRequest};
use rk_integration_northbound::host::{DeviceSnapshot, NorthboundHandle, NorthboundHost};
use rusqlite::OptionalExtension;
use tokio::sync::broadcast;

const MAX_SNAPSHOT_DEVICES: usize = 1000;

impl NorthboundHost for AppState {
    fn core_id(&self) -> &str {
        &self.core_id
    }

    fn subscribe_events(&self) -> broadcast::Receiver<CanonicalEvent> {
        self.events.subscribe()
    }

    fn set_northbound_status<'a>(&'a self, status: String) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            self.local_status
                .lock()
                .await
                .insert("northbound".into(), status);
        })
    }

    fn load_snapshots(&self) -> BoxFuture<'_, Result<Vec<DeviceSnapshot>, String>> {
        Box::pin(async move {
            let db = self.db.lock().await;
            let mut statement = db
                .prepare("SELECT id FROM devices WHERE removed=0 ORDER BY id LIMIT ?1")
                .map_err(|error| error.to_string())?;
            let ids = statement
                .query_map([MAX_SNAPSHOT_DEVICES as i64], |row| row.get::<_, String>(0))
                .map_err(|error| error.to_string())?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|error| error.to_string())?;
            let mut snapshots = Vec::new();
            for id in ids {
                let Some(view) = crate::registry::device_view(&db, &self.core_id, &id)? else {
                    continue;
                };
                let Some(state_view) = crate::registry::device_state_view(&db, &self.core_id, &id)?
                else {
                    continue;
                };
                let capabilities = crate::registry::load_capabilities(&db, &id)?;
                let ha_export = crate::registry::ha_export_override(&db, &id)?;
                snapshots.push(DeviceSnapshot {
                    view,
                    state: state_view,
                    capabilities,
                    ha_export,
                });
            }
            Ok(snapshots)
        })
    }

    fn load_device_snapshot<'a>(
        &'a self,
        device_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<DeviceSnapshot>, String>> {
        Box::pin(async move {
            let db = self.db.lock().await;
            let Some(view) = crate::registry::device_view(&db, &self.core_id, device_id)? else {
                return Ok(None);
            };
            let Some(state_view) =
                crate::registry::device_state_view(&db, &self.core_id, device_id)?
            else {
                return Ok(None);
            };
            let capabilities = crate::registry::load_capabilities(&db, device_id)
                .unwrap_or_else(|_| Vec::<(String, Capability)>::new());
            let ha_export = crate::registry::ha_export_override(&db, device_id)?;
            Ok(Some(DeviceSnapshot {
                view,
                state: state_view,
                capabilities,
                ha_export,
            }))
        })
    }

    fn submit_command<'a>(
        &'a self,
        device_id: &'a str,
        principal: &'a str,
        request: CommandRequest,
    ) -> BoxFuture<'a, Result<SubmitOutcome, CommandError>> {
        Box::pin(async move {
            crate::runtime::command::submit_command(self, device_id, principal, request).await
        })
    }

    fn manifest_topics(&self) -> BoxFuture<'_, Result<Vec<String>, String>> {
        Box::pin(async move {
            let db = self.db.lock().await;
            let mut statement = db
                .prepare("SELECT topic FROM ha_discovery_manifest ORDER BY topic")
                .map_err(|error| error.to_string())?;
            let rows = statement
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|error| error.to_string())?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|error| error.to_string())
        })
    }

    fn delete_manifest_topic<'a>(&'a self, topic: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let db = self.db.lock().await;
            let _ = db.execute("DELETE FROM ha_discovery_manifest WHERE topic=?1", [topic]);
        })
    }

    fn upsert_manifest_topic<'a>(
        &'a self,
        topic: &'a str,
        entity_key: &'a str,
        device_id: &'a str,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let db = self.db.lock().await;
            let _ = db.execute(
                "INSERT INTO ha_discovery_manifest(topic,entity_key,device_id,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(topic) DO UPDATE SET entity_key=excluded.entity_key,device_id=excluded.device_id,updated_at=excluded.updated_at",
                rusqlite::params![topic, entity_key, device_id, crate::registry::now_iso()],
            );
        })
    }

    fn pending_cleanup_topics(&self) -> BoxFuture<'_, Result<Vec<String>, String>> {
        Box::pin(async move {
            let db = self.db.lock().await;
            let mut statement = db
                .prepare("SELECT topic FROM mqtt_pending_cleanup ORDER BY created_at LIMIT 2000")
                .map_err(|error| error.to_string())?;
            let rows = statement
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|error| error.to_string())?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|error| error.to_string())
        })
    }

    fn delete_cleanup_topic<'a>(&'a self, topic: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            let db = self.db.lock().await;
            let _ = db.execute("DELETE FROM mqtt_pending_cleanup WHERE topic=?1", [topic]);
        })
    }

    fn load_configs(
        &self,
    ) -> BoxFuture<
        '_,
        Result<
            (
                rk_integration_northbound::NorthboundConfig,
                rk_integration_ha::HaConfig,
            ),
            String,
        >,
    > {
        Box::pin(async move {
            let db = self.db.lock().await;
            let config = rk_integration_northbound::load_mqtt_config(&db, &self.secrets)
                .map_err(|_| "northbound configuration is invalid".to_owned())?;
            let ha = rk_integration_northbound::load_ha_config(&db);
            Ok((config, ha))
        })
    }

    fn take_handle(&self) -> BoxFuture<'_, Option<NorthboundHandle>> {
        Box::pin(async move { self.northbound.lock().await.take() })
    }

    fn store_handle<'a>(&'a self, handle: NorthboundHandle) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            *self.northbound.lock().await = Some(handle);
        })
    }
}

// Keep OptionalExtension in scope for future host extensions that use
// optional SQLite lookups without leaking rusqlite to the integration crate.
#[allow(dead_code)]
fn _optional_extension_used(db: &rusqlite::Connection) -> bool {
    db.query_row("SELECT 1", [], |row| row.get::<_, i64>(0))
        .optional()
        .is_ok()
}
