use super::*;
#[test]
fn core_keys_are_128_bit_and_checksum_is_mandatory() {
    assert_eq!(random_core_key().unwrap().len(), 37);
    assert!(!verify_sha256(b"payload", ""));
    assert!(verify_sha256(b"payload", &sha256(b"payload")));
}
