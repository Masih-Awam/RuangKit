fn is_allowed_release_redirect(url: &str) -> bool {
    reqwest::Url::parse(url).ok().is_some_and(|url| {
        url.scheme() == "https"
            && matches!(
                url.host_str(),
                Some(
                    "api.github.com"
                        | "github.com"
                        | "release-assets.githubusercontent.com"
                        | "objects.githubusercontent.com"
                )
            )
    })
}

use super::*;
use ed25519_dalek::{Signer, SigningKey};
#[test]
fn signed_version_and_platform_identity_are_bound_to_checksums() {
    let version = b"v9.8.7\n";
    let digest: String = Sha256::digest(version)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let manifest = format!("{digest}  VERSION\n");
    let artifact = artifact_name().unwrap();
    assert!(verify_release_identity(&manifest, version, "v9.8.7", artifact).is_ok());
    assert!(verify_release_identity(&manifest, version, "v9.8.8", artifact).is_err());
    assert!(verify_release_identity(&manifest, b"v9.8.7\n", "v9.8.7", "wrong.exe").is_err());
    assert!(verify_release_identity(&manifest, b"v9.8.6\n", "v9.8.6", artifact).is_err());
}

#[test]
fn signed_checksums_fail_closed_on_tamper_and_empty_digest() {
    assert_eq!(WINDOWS_UPDATE_HELPER_COMMAND, "update-helper");
    assert_eq!(windows_service_args("stop"), ["stop", "RuangKitCore"]);
    assert_eq!(windows_service_args("start"), ["start", "RuangKitCore"]);
    let signing = SigningKey::from_bytes(&[7; 32]);
    let manifest = b"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  core.bin\n";
    let sig = STANDARD.encode(signing.sign(manifest).to_bytes());
    assert!(verify_signed_checksums(
        manifest,
        &sig,
        &STANDARD.encode(signing.verifying_key().to_bytes())
    )
    .is_ok());
    assert!(verify_signed_checksums(
        b"tampered",
        &sig,
        &STANDARD.encode(signing.verifying_key().to_bytes())
    )
    .is_err());
    for placeholder in ["", "CHANGE_ME", "REPLACE_WITH_PUBLIC_KEY", "not-a-key"] {
        assert!(verify_signed_checksums(manifest, &sig, placeholder).is_err());
    }
    assert!(artifact_digest("", "core.bin").is_err());
    assert!(!is_upgrade("1.3.0", "1.2.9", false));
    assert!(is_upgrade("1.3.0", "1.4.0", false));
    assert!(is_upgrade("1.3.0", "1.2.9", true));
    assert!(require_secure_update_url("http://example.test").is_err());
    assert!(require_https_url("https://example.test/releases").is_ok());
    assert!(require_https_url("http://example.test/releases").is_err());
}

#[test]
fn release_redirects_are_https_and_allowlisted() {
    assert!(is_allowed_release_redirect(
        "https://github.com/Masih-Awam/RuangKit/releases/download/v1/SHA256SUMS"
    ));
    assert!(is_allowed_release_redirect(
        "https://release-assets.githubusercontent.com/asset"
    ));
    assert!(is_allowed_release_redirect(
        "https://objects.githubusercontent.com/asset"
    ));
    assert!(!is_allowed_release_redirect(
        "http://release-assets.githubusercontent.com/asset"
    ));
    assert!(!is_allowed_release_redirect(
        "https://attacker.example/asset"
    ));
    assert!(!is_allowed_release_redirect(
        "https://github.com.attacker.example/asset"
    ));
}
