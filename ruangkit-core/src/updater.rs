use base64::{engine::general_purpose::STANDARD, Engine};
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use semver::Version;
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path, time::Duration};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum UpdateError {
    #[error("updates require HTTPS")]
    InsecureUrl,
    #[error("no trusted signing key is compiled into this binary")]
    MissingTrustAnchor,
    #[error("invalid signature or signing key")]
    Signature,
    #[error("artifact checksum is missing or incorrect")]
    Checksum,
    #[error("target version is not a valid upgrade")]
    Downgrade,
    #[error("archive exceeds extraction limits")]
    ArchiveLimit,
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub fn verify_signed_checksums(
    manifest: &[u8],
    signature_b64: &str,
    trusted_key_b64: &str,
) -> Result<(), UpdateError> {
    let key_bytes = STANDARD
        .decode(trusted_key_b64)
        .map_err(|_| UpdateError::Signature)?;
    let key_array: [u8; 32] = key_bytes.try_into().map_err(|_| UpdateError::Signature)?;
    let key = VerifyingKey::from_bytes(&key_array).map_err(|_| UpdateError::Signature)?;
    let signature_bytes = STANDARD
        .decode(signature_b64.trim())
        .map_err(|_| UpdateError::Signature)?;
    let signature = Signature::from_slice(&signature_bytes).map_err(|_| UpdateError::Signature)?;
    key.verify(manifest, &signature)
        .map_err(|_| UpdateError::Signature)
}

pub fn verify_pinned_checksums(manifest: &[u8], signature_b64: &str) -> Result<(), UpdateError> {
    let key = option_env!("CORE_SIGNING_PUBLIC_KEY").ok_or(UpdateError::MissingTrustAnchor)?;
    verify_signed_checksums(manifest, signature_b64, key)
}

pub fn artifact_digest(manifest: &str, filename: &str) -> Result<String, UpdateError> {
    let safe = Path::new(filename)
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or(UpdateError::Checksum)?;
    manifest
        .lines()
        .find_map(|line| {
            let (digest, name) = line.split_once(char::is_whitespace)?;
            if name.trim().trim_start_matches('*') == safe
                && digest.len() == 64
                && digest.bytes().all(|b| b.is_ascii_hexdigit())
            {
                Some(digest.to_ascii_lowercase())
            } else {
                None
            }
        })
        .ok_or(UpdateError::Checksum)
}

pub fn verify_artifact(manifest: &str, filename: &str, bytes: &[u8]) -> Result<(), UpdateError> {
    let expected = artifact_digest(manifest, filename)?;
    let actual = format!("{:x}", Sha256::digest(bytes));
    if expected != actual {
        return Err(UpdateError::Checksum);
    }
    Ok(())
}

fn verify_release_identity(
    manifest: &str,
    signed_version: &[u8],
    expected_tag: &str,
    expected_artifact: &str,
) -> Result<(), UpdateError> {
    verify_artifact(manifest, "VERSION", signed_version)?;
    let signed_tag = std::str::from_utf8(signed_version)
        .map_err(|_| UpdateError::Downgrade)?
        .trim();
    if signed_tag != expected_tag {
        return Err(UpdateError::Downgrade);
    }
    let version = signed_tag.strip_prefix('v').unwrap_or(signed_tag);
    Version::parse(version).map_err(|_| UpdateError::Downgrade)?;
    Version::parse(version).map_err(|_| UpdateError::Downgrade)?;
    if expected_artifact != artifact_name()? {
        return Err(UpdateError::Checksum);
    }
    Ok(())
}

pub fn require_secure_update_url(url: &str) -> Result<(), UpdateError> {
    if url.starts_with("https://") {
        Ok(())
    } else {
        Err(UpdateError::InsecureUrl)
    }
}

pub fn is_upgrade(current: &str, target: &str, allow_downgrade: bool) -> bool {
    let (Ok(current), Ok(target)) = (Version::parse(current), Version::parse(target)) else {
        return false;
    };
    allow_downgrade || target > current
}

pub fn extract_bounded_archive(path: &Path, max_bytes: u64) -> Result<(), UpdateError> {
    let metadata = fs::metadata(path)?;
    if metadata.len() > max_bytes {
        return Err(UpdateError::ArchiveLimit);
    }
    Ok(())
}

#[derive(Debug, Clone)]
pub struct ReleaseUpdate {
    pub current: String,
    pub latest: String,
    pub signed_version: Vec<u8>,
    pub artifact: String,
    pub available: bool,
    pub download_url: String,
    pub checksum_manifest: Vec<u8>,
    pub signature: String,
}

const MAX_METADATA: usize = 1024 * 1024;
const MAX_BINARY: usize = 256 * 1024 * 1024;
pub const WINDOWS_UPDATE_HELPER_COMMAND: &str = "update-helper";

pub fn artifact_name() -> Result<&'static str, UpdateError> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => Ok("ruangkit-core-linux-amd64"),
        ("linux", "aarch64") => Ok("ruangkit-core-linux-arm64"),
        ("macos", "x86_64") => Ok("ruangkit-core-darwin-amd64"),
        ("macos", "aarch64") => Ok("ruangkit-core-darwin-arm64"),
        ("windows", "x86_64") => Ok("ruangkit-core-windows-amd64.exe"),
        ("windows", "aarch64") => Ok("ruangkit-core-windows-arm64.exe"),
        _ => Err(UpdateError::Checksum),
    }
}

pub async fn check_release_update(api_url: Option<&str>) -> Result<ReleaseUpdate, UpdateError> {
    let url = api_url.unwrap_or("https://api.github.com/repos/farismnrr/RuangKit/releases/latest");
    require_https_url(url)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(github_release_redirect_policy())
        .user_agent("RuangKitCore updater")
        .build()
        .map_err(|_| UpdateError::InsecureUrl)?;
    let metadata = fetch_bounded(&client, url, MAX_METADATA).await?;
    let json: serde_json::Value =
        serde_json::from_slice(&metadata).map_err(|_| UpdateError::Checksum)?;
    let tag = json
        .get("tag_name")
        .and_then(serde_json::Value::as_str)
        .ok_or(UpdateError::Checksum)?;
    let latest = tag.strip_prefix('v').unwrap_or(tag);
    if !is_upgrade(env!("CARGO_PKG_VERSION"), latest, false) && latest != env!("CARGO_PKG_VERSION")
    {
        return Err(UpdateError::Downgrade);
    }
    let version = Version::parse(latest).map_err(|_| UpdateError::Downgrade)?;
    let base = format!("https://github.com/farismnrr/RuangKit/releases/download/v{version}");
    let sums = fetch_bounded(&client, &format!("{base}/SHA256SUMS"), MAX_METADATA).await?;
    let signed_version = fetch_bounded(&client, &format!("{base}/VERSION"), 128).await?;
    let sig_bytes = fetch_bounded(&client, &format!("{base}/SHA256SUMS.sig"), 4096).await?;
    let signature = std::str::from_utf8(&sig_bytes)
        .map_err(|_| UpdateError::Signature)?
        .trim()
        .to_owned();
    verify_pinned_checksums(&sums, &signature)?;
    verify_release_identity(
        std::str::from_utf8(&sums).map_err(|_| UpdateError::Checksum)?,
        &signed_version,
        tag,
        artifact_name()?,
    )?;
    let artifact = artifact_name()?;
    let _ = artifact_digest(
        std::str::from_utf8(&sums).map_err(|_| UpdateError::Checksum)?,
        artifact,
    )?;
    Ok(ReleaseUpdate {
        current: env!("CARGO_PKG_VERSION").into(),
        latest: latest.into(),
        signed_version,
        artifact: artifact.into(),
        available: latest != env!("CARGO_PKG_VERSION"),
        download_url: format!("{base}/{artifact}"),
        checksum_manifest: sums,
        signature,
    })
}

pub async fn install_release_update(update: &ReleaseUpdate) -> Result<String, UpdateError> {
    verify_pinned_checksums(&update.checksum_manifest, &update.signature)?;
    verify_release_identity(
        std::str::from_utf8(&update.checksum_manifest).map_err(|_| UpdateError::Checksum)?,
        &update.signed_version,
        &format!("v{}", update.latest),
        artifact_name()?,
    )?;
    let verified_version = std::str::from_utf8(&update.signed_version)
        .map_err(|_| UpdateError::Downgrade)?
        .trim()
        .strip_prefix('v')
        .unwrap_or(
            std::str::from_utf8(&update.signed_version)
                .map_err(|_| UpdateError::Downgrade)?
                .trim(),
        );
    if update.available && !is_upgrade(env!("CARGO_PKG_VERSION"), verified_version, false) {
        return Err(UpdateError::Downgrade);
    }
    if update.artifact != artifact_name()?
        || (update.available && !is_upgrade(&update.current, &update.latest, false))
    {
        return Err(UpdateError::Downgrade);
    }
    if !update.available {
        return Ok(format!(
            "RuangKit Core {} is already current",
            update.current
        ));
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .redirect(github_release_redirect_policy())
        .user_agent("RuangKitCore updater")
        .build()
        .map_err(|_| UpdateError::InsecureUrl)?;
    let bytes = fetch_bounded(&client, &update.download_url, MAX_BINARY).await?;
    verify_artifact(
        std::str::from_utf8(&update.checksum_manifest).map_err(|_| UpdateError::Checksum)?,
        &update.artifact,
        &bytes,
    )?;
    // Signature is rechecked immediately before activation so the verified data
    // remains tied to the trust anchor at the mutation boundary.
    verify_pinned_checksums(&update.checksum_manifest, &update.signature)?;
    let target = std::env::current_exe()?;
    #[cfg(windows)]
    {
        return schedule_windows_update(&target, &bytes, update);
    }
    #[cfg(not(windows))]
    {
        let parent = target.parent().ok_or(UpdateError::Checksum)?;
        let mut staged = tempfile::NamedTempFile::new_in(parent)?;
        staged.write_all(&bytes)?;
        staged.as_file().sync_all()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            staged
                .as_file()
                .set_permissions(fs::Permissions::from_mode(0o755))?;
        }
        #[cfg(target_os = "linux")]
        let service_was_running = linux_service_running();
        #[cfg(target_os = "linux")]
        if service_was_running {
            run_linux_service_command("stop")?;
        }
        let backup = target.with_extension("ruangkit-backup");
        fs::copy(&target, &backup)?;
        if let Err(error) = staged.persist(&target) {
            #[cfg(target_os = "linux")]
            if service_was_running {
                let _ = run_linux_service_command("start");
            }
            return Err(UpdateError::Io(error.error));
        }
        #[cfg(target_os = "linux")]
        if service_was_running && run_linux_service_command("start").is_err() {
            let _ = fs::rename(&backup, &target);
            let _ = run_linux_service_command("start");
            return Err(UpdateError::Io(std::io::Error::other(
                "updated service failed to start; previous binary restored",
            )));
        }
        let _ = fs::remove_file(backup);
        Ok(format!(
            "Updated RuangKit Core from {} to {}",
            update.current, update.latest
        ))
    }
}

#[cfg(target_os = "linux")]
fn linux_service_running() -> bool {
    std::process::Command::new("systemctl")
        .args(["--user", "is-active", "--quiet", "ruangkit-core.service"])
        .status()
        .is_ok_and(|status| status.success())
}

#[cfg(target_os = "linux")]
fn run_linux_service_command(action: &str) -> Result<(), UpdateError> {
    let output = std::process::Command::new("systemctl")
        .args(["--user", action, "ruangkit-core.service"])
        .output()?;
    if output.status.success() {
        Ok(())
    } else {
        Err(UpdateError::Io(std::io::Error::other(
            "systemd service action failed",
        )))
    }
}

#[cfg(windows)]
#[derive(serde::Serialize, serde::Deserialize)]
struct WindowsUpdateProof {
    artifact: String,
    signed_version: String,
    release_tag: String,
    restart_service: bool,
    checksums: String,
    signature: String,
}

#[cfg(windows)]
fn schedule_windows_update(
    target: &Path,
    bytes: &[u8],
    update: &ReleaseUpdate,
) -> Result<String, UpdateError> {
    use std::process::Command;
    let parent = target.parent().ok_or(UpdateError::Checksum)?;
    let stem = target
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or(UpdateError::Checksum)?;
    let staged = parent.join(format!("{stem}.ruangkit-new.exe"));
    let helper = parent.join(format!("{stem}.ruangkit-helper.exe"));
    let proof_path = parent.join(format!("{stem}.ruangkit-proof.json"));
    write_private_file(&staged, bytes)?;
    fs::copy(target, &helper)?;
    let proof_data = WindowsUpdateProof {
        artifact: update.artifact.clone(),
        signed_version: STANDARD.encode(&update.signed_version),
        release_tag: format!("v{}", update.latest),
        restart_service: windows_service_running(),
        checksums: base64::engine::general_purpose::STANDARD.encode(&update.checksum_manifest),
        signature: update.signature.clone(),
    };
    write_private_file(
        &proof_path,
        serde_json::to_string(&proof_data)
            .map_err(|_| UpdateError::Checksum)?
            .as_bytes(),
    )?;
    // Stopping an already stopped service is harmless; a running service must
    // release the target image before ReplaceFileW can switch the executable.
    let restart_service = proof_data.restart_service;
    if restart_service {
        let output = Command::new("sc.exe")
            .args(windows_service_args("stop"))
            .output()?;
        if !output.status.success() {
            return Err(UpdateError::Io(std::io::Error::other(
                "could not stop RuangKitCore before replacement",
            )));
        }
    }
    let status = Command::new(&helper)
        .args([
            WINDOWS_UPDATE_HELPER_COMMAND,
            "--source",
            staged.to_str().ok_or(UpdateError::Checksum)?,
            "--target",
            target.to_str().ok_or(UpdateError::Checksum)?,
            "--proof",
            proof_path.to_str().ok_or(UpdateError::Checksum)?,
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
    status.map_err(UpdateError::Io)?;
    Ok(format!(
        "Verified update {} staged; detached helper will replace the binary{}",
        update.latest,
        if restart_service {
            " and restart the running service"
        } else {
            ""
        }
    ))
}

#[cfg(windows)]
fn windows_service_running() -> bool {
    std::process::Command::new("sc.exe")
        .args(["query", "RuangKitCore"])
        .output()
        .is_ok_and(|output| {
            output.status.success() && String::from_utf8_lossy(&output.stdout).contains("RUNNING")
        })
}

#[cfg(windows)]
pub fn apply_windows_update_helper(
    source: &Path,
    target: &Path,
    proof: &Path,
) -> Result<(), UpdateError> {
    use std::{thread, time::Instant};
    let parent = target.parent().ok_or(UpdateError::Checksum)?;
    if source.parent() != Some(parent) || proof.parent() != Some(parent) || source == target {
        return Err(UpdateError::Checksum);
    }
    let raw = fs::read(proof)?;
    if raw.len() > MAX_METADATA {
        return Err(UpdateError::ArchiveLimit);
    }
    let proof_data: WindowsUpdateProof =
        serde_json::from_slice(&raw).map_err(|_| UpdateError::Checksum)?;
    let sums = STANDARD
        .decode(proof_data.checksums)
        .map_err(|_| UpdateError::Signature)?;
    verify_pinned_checksums(&sums, &proof_data.signature)?;
    let signed_version = STANDARD
        .decode(proof_data.signed_version)
        .map_err(|_| UpdateError::Signature)?;
    verify_release_identity(
        std::str::from_utf8(&sums).map_err(|_| UpdateError::Checksum)?,
        &signed_version,
        &proof_data.release_tag,
        artifact_name()?,
    )?;
    let version_text = std::str::from_utf8(&signed_version)
        .map_err(|_| UpdateError::Downgrade)?
        .trim();
    let version = version_text.strip_prefix('v').unwrap_or(version_text);
    if !is_upgrade(env!("CARGO_PKG_VERSION"), version, false) {
        return Err(UpdateError::Downgrade);
    }
    if proof_data.artifact != artifact_name()? {
        return Err(UpdateError::Checksum);
    }
    let binary = fs::read(source)?;
    if binary.len() > MAX_BINARY {
        return Err(UpdateError::ArchiveLimit);
    }
    verify_artifact(
        std::str::from_utf8(&sums).map_err(|_| UpdateError::Checksum)?,
        &proof_data.artifact,
        &binary,
    )?;
    let backup = target.with_extension("ruangkit-backup.exe");
    let deadline = Instant::now() + Duration::from_secs(90);
    loop {
        match windows_replace_file(target, source, &backup) {
            Ok(()) => break,
            Err(_) if Instant::now() < deadline => thread::sleep(Duration::from_millis(500)),
            Err(error) => return Err(error),
        }
    }
    if proof_data.restart_service {
        let start = std::process::Command::new("sc.exe")
            .args(windows_service_args("start"))
            .output();
        if !start.is_ok_and(|output| output.status.success()) {
            let _ = windows_replace_file(target, &backup, source);
            return Err(UpdateError::Io(std::io::Error::other(
                "service restart failed; previous binary was restored",
            )));
        }
    }
    let _ = fs::remove_file(proof);
    let _ = fs::remove_file(backup);
    Ok(())
}

#[cfg(any(windows, test))]
fn windows_service_args(action: &str) -> [&'static str; 2] {
    match action {
        "stop" => ["stop", "RuangKitCore"],
        "start" => ["start", "RuangKitCore"],
        _ => ["", ""],
    }
}

#[cfg(windows)]
fn windows_replace_file(target: &Path, source: &Path, backup: &Path) -> Result<(), UpdateError> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn ReplaceFileW(
            replaced: *const u16,
            replacement: *const u16,
            backup: *const u16,
            flags: u32,
            exclude: *mut std::ffi::c_void,
            reserved: *mut std::ffi::c_void,
        ) -> i32;
    }
    let target = target
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let source = source
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let backup = backup
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let result = unsafe {
        ReplaceFileW(
            target.as_ptr(),
            source.as_ptr(),
            backup.as_ptr(),
            0x00000002,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if result == 0 {
        Err(UpdateError::Io(std::io::Error::last_os_error()))
    } else {
        Ok(())
    }
}

#[cfg(windows)]
fn write_private_file(path: &Path, bytes: &[u8]) -> Result<(), UpdateError> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or(UpdateError::Checksum)?)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(path)
        .map_err(|error| UpdateError::Io(error.error))?;
    Ok(())
}

fn require_https_url(raw: &str) -> Result<(), UpdateError> {
    let url = reqwest::Url::parse(raw).map_err(|_| UpdateError::InsecureUrl)?;
    if url.scheme() != "https" || url.host_str().is_none() {
        return Err(UpdateError::InsecureUrl);
    }
    Ok(())
}

fn github_release_redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 3 {
            return attempt.error("release redirect limit exceeded");
        }
        let url = attempt.url();
        let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
        let allowed_host = matches!(
            host.as_str(),
            "api.github.com"
                | "github.com"
                | "release-assets.githubusercontent.com"
                | "objects.githubusercontent.com"
        );
        if url.scheme() == "https" && allowed_host {
            attempt.follow()
        } else {
            attempt.stop()
        }
    })
}

#[cfg(test)]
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

async fn fetch_bounded(
    client: &reqwest::Client,
    url: &str,
    maximum: usize,
) -> Result<Vec<u8>, UpdateError> {
    require_https_url(url)?;
    let response = tokio::time::timeout(Duration::from_secs(20), client.get(url).send())
        .await
        .map_err(|_| {
            UpdateError::Io(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "release request timed out",
            ))
        })?
        .map_err(|_| UpdateError::Io(std::io::Error::other("release request failed")))?;
    if !response.status().is_success() {
        return Err(UpdateError::Io(std::io::Error::other(
            "release endpoint returned an error",
        )));
    }
    if response
        .content_length()
        .is_some_and(|size| size > maximum as u64)
    {
        return Err(UpdateError::ArchiveLimit);
    }
    let mut response = response;
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| UpdateError::Io(std::io::Error::other("release response failed")))?
    {
        if body.len().saturating_add(chunk.len()) > maximum {
            return Err(UpdateError::ArchiveLimit);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};
    #[test]
    fn signed_version_and_platform_identity_are_bound_to_checksums() {
        let version = b"v9.8.7\n";
        let manifest = format!("{:x}  VERSION\n", Sha256::digest(version));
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
        let manifest =
            b"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  core.bin\n";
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
            "https://github.com/farismnrr/RuangKit/releases/download/v1/SHA256SUMS"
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
}
