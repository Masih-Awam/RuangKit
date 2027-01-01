//! Shared validation and error translation for namespaced IR API handlers.
use crate::api::util::problem_typed;
use crate::registry;
use crate::runtime::ir::IrRuntimeError;
use crate::tuya_ir::IR_PROFILE_WIFI_SYSTEM;
use crate::AppState;
use axum::{http::StatusCode, response::Response};

pub(crate) fn runtime_failure(error: IrRuntimeError, trace: &str) -> Response {
    let status = match error {
        IrRuntimeError::NotFound(_) => StatusCode::NOT_FOUND,
        IrRuntimeError::Conflict(_) => StatusCode::CONFLICT,
        IrRuntimeError::Unprocessable(_) => StatusCode::UNPROCESSABLE_ENTITY,
        IrRuntimeError::Unavailable(_) => StatusCode::SERVICE_UNAVAILABLE,
    };
    let title = match status {
        StatusCode::NOT_FOUND => "IR resource not found",
        StatusCode::CONFLICT => "IR operation conflict",
        StatusCode::UNPROCESSABLE_ENTITY => "IR operation unsupported",
        _ => "IR device unavailable",
    };
    problem_typed(
        status,
        title,
        error.message(),
        trace,
        error.code(),
        "ir",
        matches!(status, StatusCode::SERVICE_UNAVAILABLE),
    )
}

pub(crate) fn bad_request(detail: &str, trace: &str, code: &str) -> Response {
    problem_typed(
        StatusCode::BAD_REQUEST,
        "Invalid IR request",
        detail,
        trace,
        code,
        "validate",
        false,
    )
}

pub(crate) fn valid_canonical(device_id: &str) -> bool {
    crate::domain::valid_device_id(device_id)
}

pub(crate) async fn ensure_local_ir_capable(
    state: &AppState,
    device_id: &str,
    trace: &str,
) -> Result<(), Response> {
    let db = state.db.lock().await;
    if !valid_canonical(device_id) {
        return Err(bad_request(
            "Invalid canonical device ID",
            trace,
            "TUYA_INVALID_REQUEST",
        ));
    }
    if !registry::device_exists(&db, device_id).unwrap_or(false) {
        return Err(problem_typed(
            StatusCode::NOT_FOUND,
            "Device not found",
            "No active canonical device with this ID exists",
            trace,
            "TUYA_DEVICE_NOT_FOUND",
            "lookup",
            false,
        ));
    }
    if let Err(message) = registry::ensure_device_isolation(&db, device_id) {
        return Err(problem_typed(
            StatusCode::CONFLICT,
            "Adapter binding conflict",
            &message,
            trace,
            "TUYA_BINDING_CONFLICT",
            "isolation",
            false,
        ));
    }
    let bindings = registry::load_device_bindings(&db, device_id).unwrap_or_default();
    let Some(binding) = bindings
        .iter()
        .find(|binding| binding.0 == registry::ADAPTER_TUYA_LOCAL)
    else {
        return Err(problem_typed(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Not a Tuya Local device",
            "IR operations are only available on a Tuya Local canonical device",
            trace,
            "TUYA_IR_UNSUPPORTED",
            "validate",
            false,
        ));
    };
    let profile: Option<String> = db
        .query_row(
            "SELECT ir_profile FROM tuya_local_devices WHERE device_id=?1",
            [&binding.1],
            |row| row.get(0),
        )
        .ok();
    if profile.as_deref() != Some(IR_PROFILE_WIFI_SYSTEM) {
        return Err(problem_typed(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Unsupported IR profile",
            "TUYA_IR_UNSUPPORTED_PROFILE: explicit verified IR profile is required; legacy DP1-13/RF/BLE/Zigbee/cloud IR are unsupported",
            trace,
            "TUYA_IR_UNSUPPORTED_PROFILE",
            "profile",
            false,
        ));
    }
    Ok(())
}
