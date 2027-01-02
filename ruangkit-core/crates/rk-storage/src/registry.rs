//! Canonical core identity, device registry, capability/state persistence,
//! scoped token storage, command journal, and legacy-table synchronization.

use crate::domain::{
    generate_core_id, generate_device_id, state_key, valid_capability_id, valid_endpoint,
    Availability, CanonicalEvent, Capability, CapabilityAccess, CapabilityKind, CommandStatus,
    CommandView, DeviceStateView, DeviceView, PrincipalScope, ValueType, CONTRACT_SCHEMA_VERSION,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};

pub use crate::domain::{
    ADAPTER_GENERIC_MQTT, ADAPTER_TUYA_CLOUD, ADAPTER_TUYA_LOCAL, ADAPTER_ZIGBEE,
};
pub const PRIORITY_TUYA_LOCAL: i64 = 10;
pub const PRIORITY_ZIGBEE: i64 = 20;
pub const PRIORITY_GENERIC_MQTT: i64 = 30;
pub const PRIORITY_TUYA_CLOUD: i64 = 90;

mod cloud_ir;
mod cloud_usage;
mod convert;
mod devices;
mod identity;
mod ir;
mod ir_operations;
mod ir_transfer;
mod isolation;
mod journal;
mod legacy;
mod observations;
mod profiles;
mod spec_store;
mod sync;
mod zigbee;

pub use cloud_ir::*;
pub use cloud_usage::*;
pub use convert::*;
pub use devices::*;
pub use identity::*;
pub use ir::*;
pub use ir_operations::*;
pub use ir_transfer::*;
pub use isolation::*;
pub use journal::*;
pub use legacy::*;
pub use observations::*;
pub use profiles::*;
pub use spec_store::*;
pub use sync::*;
pub use zigbee::*;

#[cfg(test)]
#[path = "../test/registry.rs"]
mod tests;
