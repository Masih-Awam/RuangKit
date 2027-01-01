use super::*;
use std::io;

#[test]
fn typed_errors_classify_io_and_bound_sanitized_detail() {
    let timeout = TuyaLocalError::from_io(
        &io::Error::new(io::ErrorKind::TimedOut, "secret key\nvalue"),
        "read",
        true,
    );
    assert_eq!(timeout.code, TuyaLocalErrorCode::LanTimeout);
    assert!(timeout.retryable);
    assert!(timeout.write_may_be_sent);
    assert!(!timeout.detail.contains('\n'));
    let refused = TuyaLocalError::from_io(
        &io::Error::new(io::ErrorKind::ConnectionRefused, "nope"),
        "connect",
        false,
    );
    assert_eq!(refused.code, TuyaLocalErrorCode::LanUnreachable);
    assert!(!refused.write_may_be_sent);
    let auth = TuyaLocalError::new(TuyaLocalErrorCode::AuthFailed, "handshake", "bad proof");
    assert!(!auth.retryable);
    assert_eq!(auth.code_str(), "TUYA_AUTH_FAILED");
    let long = sanitize_detail(&"x".repeat(1000));
    assert_eq!(long.len(), 256);
}
