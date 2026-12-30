use super::*;

#[test]
fn diagnostics_strip_control_characters_bound_length_and_mask_trace_ids() {
    let dirty = "line1\nline2\r\u{0007}token=secret-value";
    let clean = sanitize_message(dirty);
    assert!(!clean.contains('\n'));
    assert!(!clean.contains('\r'));
    assert!(!clean.contains('\u{0007}'));
    assert!(sanitize_message(&"x".repeat(2000)).len() <= 512);
    let trace = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    assert_eq!(computed_trace_id(trace), "4bf92f3577b34da6");
    assert_eq!(computed_trace_id("bad"), "--------");
    let payload = diagnostic_payload("TUYA_LAN_TIMEOUT", "connect", true, trace);
    assert_eq!(payload["errorCode"], "TUYA_LAN_TIMEOUT");
    assert_eq!(payload["stage"], "connect");
    assert_eq!(payload["retryable"], true);
    assert_eq!(payload["traceId"], "4bf92f3577b34da6");
    assert_eq!(sanitize_identifier("abc\n\0def"), "abcdef");
}

#[test]
fn diagnostic_rate_limit_bounds_repeated_events_per_key() {
    let key = "rate-limit-test-module:device:TUYA_LAN_TIMEOUT";
    let allowed = (0..80).filter(|_| diagnostic_allowed(key)).count();
    assert_eq!(allowed, DIAGNOSTIC_LIMIT_PER_WINDOW as usize);
    assert!(diagnostic_allowed(
        "rate-limit-test-module:other-device:CODE"
    ));
}
