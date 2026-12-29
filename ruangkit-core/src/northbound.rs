//! Optional northbound MQTT integration and Home Assistant discovery worker.
//!
//! One worker owns the outbound MQTT connection, publishes generic gateway
//! topics under `{topic_root}/{coreId}`, optionally publishes HA discovery and
//! translates HA commands, and subscribes to generic/HA set topics using a
//! clean session. It is independent from the legacy RuangKit Cloud MQTT bridge
//! and southbound Zigbee/local MQTT brokers.

use crate::domain::{Availability, CanonicalEvent, CommandRequest, DeviceStateView, DeviceView};
use crate::home_assistant::{self, HaConfig, HaEntity};
use crate::registry::{self, now_iso};
use crate::AppState;
use bytes::Bytes;
use rumqttc::{
    AsyncClient, Event, EventLoop, Incoming, LastWill, MqttOptions, QoS, TlsConfiguration,
    Transport,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub const INTEGRATION_MQTT: &str = "northbound_mqtt";
pub const INTEGRATION_HA: &str = "home_assistant";
pub const DEFAULT_TOPIC_ROOT: &str = "ruangkit/v1/gateways";
pub const DEFAULT_TARGET: &str = "generic_mqtt";
const MAX_SNAPSHOT_DEVICES: usize = 1000;
const MAX_PAYLOAD_BYTES: usize = 128 * 1024;

mod commands;
mod config;
mod topics;
mod worker;

pub use config::*;
pub use topics::*;
pub use worker::{restart_northbound, start_northbound, stop_northbound, NorthboundHandle};

#[cfg(test)]
use commands::{ack_payload, validate_inbound_timestamp};

#[cfg(test)]
#[path = "../test/northbound.rs"]
mod tests;
