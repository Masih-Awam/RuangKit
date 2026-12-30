//! Compatibility facade for the application-owned canonical command router.

use crate::AppState;
use rk_domain::{CommandRequest, DeviceView};

pub use rk_application::{CommandError, CommandLocks, SubmitOutcome};

pub async fn submit_command(
    state: &AppState,
    device_id: &str,
    principal: &str,
    request: CommandRequest,
) -> Result<SubmitOutcome, CommandError> {
    crate::runtime::command::submit_command(state, device_id, principal, request).await
}

/// Load a device view with a bounded per-device capability check used by the
/// MQTT/HA transports to validate target identities.
pub fn device_view_for_target(
    db: &rusqlite::Connection,
    core_id: &str,
    device_id: &str,
) -> Result<Option<DeviceView>, String> {
    crate::runtime::command::device_view_for_target(db, core_id, device_id)
}
