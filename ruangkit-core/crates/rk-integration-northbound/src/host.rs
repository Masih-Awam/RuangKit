//! Application/runtime ports required by the northbound MQTT worker.

use crate::command::{CommandError, SubmitOutcome};
use crate::domain::{CanonicalEvent, Capability, CommandRequest, DeviceStateView, DeviceView};
use crate::home_assistant::HaConfig;
use crate::northbound::NorthboundConfig;
use futures_util::future::BoxFuture;
use tokio::sync::broadcast;

#[derive(Clone, Debug)]
pub struct DeviceSnapshot {
    pub view: DeviceView,
    pub state: DeviceStateView,
    pub capabilities: Vec<(String, Capability)>,
    pub ha_export: Option<bool>,
}

pub struct NorthboundHandle {
    pub stop: tokio_util::sync::CancellationToken,
    pub join: tokio::task::JoinHandle<()>,
}

/// Applied by the composition root for the shared core runtime state.
pub trait NorthboundHost: Send + Sync {
    fn core_id(&self) -> &str;
    fn subscribe_events(&self) -> broadcast::Receiver<CanonicalEvent>;
    fn set_northbound_status<'a>(&'a self, status: String) -> BoxFuture<'a, ()>;
    fn load_snapshots(&self) -> BoxFuture<'_, Result<Vec<DeviceSnapshot>, String>>;
    fn load_device_snapshot<'a>(
        &'a self,
        device_id: &'a str,
    ) -> BoxFuture<'a, Result<Option<DeviceSnapshot>, String>>;
    fn submit_command<'a>(
        &'a self,
        device_id: &'a str,
        principal: &'a str,
        request: CommandRequest,
    ) -> BoxFuture<'a, Result<SubmitOutcome, CommandError>>;
    fn manifest_topics(&self) -> BoxFuture<'_, Result<Vec<String>, String>>;
    fn delete_manifest_topic<'a>(&'a self, topic: &'a str) -> BoxFuture<'a, ()>;
    fn upsert_manifest_topic<'a>(
        &'a self,
        topic: &'a str,
        entity_key: &'a str,
        device_id: &'a str,
    ) -> BoxFuture<'a, ()>;
    fn pending_cleanup_topics(&self) -> BoxFuture<'_, Result<Vec<String>, String>>;
    fn delete_cleanup_topic<'a>(&'a self, topic: &'a str) -> BoxFuture<'a, ()>;
    fn load_configs(&self) -> BoxFuture<'_, Result<(NorthboundConfig, HaConfig), String>>;
    fn take_handle(&self) -> BoxFuture<'_, Option<NorthboundHandle>>;
    fn store_handle<'a>(&'a self, handle: NorthboundHandle) -> BoxFuture<'a, ()>;
}
