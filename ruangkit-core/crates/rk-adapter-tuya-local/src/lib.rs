//! Tuya LAN protocol framing/crypto and bounded local transport adapter.
//!
//! This crate intentionally contains no HTTP server, SQLite, MQTT, CLI, Home
//! Assistant or Tuya Cloud dependency so protocol and LAN transport changes can
//! be checked and tested independently.

pub mod discovery;
pub mod error;
pub mod ir;
pub mod session;
mod session_transport;
mod time_util;
pub mod tuya;
pub mod tuya_local;
pub use error::{TuyaLocalError, TuyaLocalErrorCode};
