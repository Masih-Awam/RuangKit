//! Compatibility facade for the northbound integration crate. Runtime state
//! adapters are wired through the application-owned host port.

use crate::AppState;
use std::sync::Arc;

pub use rk_integration_northbound::*;

pub async fn start_northbound(state: &AppState) -> Result<(), String> {
    rk_integration_northbound::start_northbound(Arc::new(state.clone())).await
}

pub async fn stop_northbound(state: &AppState) {
    rk_integration_northbound::stop_northbound(Arc::new(state.clone())).await;
}

pub async fn restart_northbound(state: &AppState) -> Result<(), String> {
    rk_integration_northbound::restart_northbound(Arc::new(state.clone())).await
}
