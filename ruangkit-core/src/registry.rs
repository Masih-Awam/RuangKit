//! Canonical core identity, device registry, capability/state persistence,
//! scoped token storage, command journal, and legacy-table synchronization.

use crate::domain::{
    generate_core_id, generate_device_id, state_key, valid_capability_id, valid_endpoint,
    valid_request_id, Availability, CanonicalEvent, Capability, CapabilityAccess, CapabilityKind,
    CommandStatus, CommandView, DeviceStateView, DeviceView, PrincipalScope, ValueType,
    CONTRACT_SCHEMA_VERSION,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};

pub const ADAPTER_TUYA_LOCAL: &str = "tuya_local";
pub const ADAPTER_TUYA_CLOUD: &str = "tuya_cloud";
pub const ADAPTER_ZIGBEE: &str = "zigbee";
pub const ADAPTER_GENERIC_MQTT: &str = "generic_mqtt";
pub const PRIORITY_TUYA_LOCAL: i64 = 10;
pub const PRIORITY_ZIGBEE: i64 = 20;
pub const PRIORITY_GENERIC_MQTT: i64 = 30;
pub const PRIORITY_TUYA_CLOUD: i64 = 90;

mod convert;
mod devices;
mod identity;
mod journal;
mod legacy;
mod observations;
mod profiles;
mod sync;
mod zigbee;

pub use convert::*;
pub use devices::*;
pub use identity::*;
pub use journal::*;
pub use legacy::*;
pub use observations::*;
pub use profiles::*;
pub use sync::*;
pub use zigbee::*;

#[cfg(test)]
#[path = "../test/registry.rs"]
mod tests;
