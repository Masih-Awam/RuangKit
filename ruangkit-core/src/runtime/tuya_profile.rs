//! Explicit Local IR profile constants/policy shared by Core ingress and
//! egress paths. Profiles are never inferred from category or DP index.

pub(crate) const IR_PROFILE_WIFI_SYSTEM: &str = "wifi_system_dp201_202_v1";

pub(crate) fn is_ir_profile(profile: &str) -> bool {
    profile == IR_PROFILE_WIFI_SYSTEM
}
