use super::*;
use crate::cli::UsageError as CliUsageError;

struct EnvGuard(Vec<(&'static str, Option<std::ffi::OsString>)>);
impl EnvGuard {
    fn capture(keys: &[&'static str]) -> Self {
        Self(
            keys.iter()
                .map(|key| (*key, std::env::var_os(key)))
                .collect(),
        )
    }
}
impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (key, value) in self.0.drain(..) {
            unsafe {
                match value {
                    Some(value) => std::env::set_var(key, value),
                    None => std::env::remove_var(key),
                }
            }
        }
    }
}

#[test]
fn standalone_tokens_identity_and_integration_commands_work_without_web() {
    let _lock = crate::CLI_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _guard = EnvGuard::capture(&[
        "RUANGKIT_ENV_PATH",
        "RUANGKIT_SECRET_KEY",
        "CORE_DB_PATH",
        "CORE_AUTH_TOKEN",
        "CORE_READ_TOKEN",
        "CORE_CONTROL_TOKEN",
        "CORE_PORT",
        "CORE_BIND_HOST",
        "CORE_NAME",
        "NORTHBOUND_MQTT_URL",
        "NORTHBOUND_MQTT_USERNAME",
        "NORTHBOUND_MQTT_PASSWORD",
        "NORTHBOUND_MQTT_ENABLED",
        "HA_MQTT_DISCOVERY",
    ]);
    let dir = tempfile::tempdir().unwrap();
    let secret_key = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, [7u8; 32]);
    unsafe {
        std::env::set_var("RUANGKIT_ENV_PATH", dir.path().join(".env"));
        std::env::set_var("RUANGKIT_SECRET_KEY", secret_key);
        std::env::set_var("CORE_DB_PATH", dir.path().join("core.db"));
        std::env::set_var("CORE_AUTH_TOKEN", "cli-admin-token-0123456789abcdef");
        std::env::set_var("CORE_BIND_HOST", "127.0.0.1");
        std::env::set_var("CORE_PORT", "0");
        std::env::remove_var("NORTHBOUND_MQTT_URL");
        std::env::remove_var("HA_MQTT_DISCOVERY");
    }
    let token_path = dir.path().join("read.token");
    let mut out = Vec::new();
    let mut err = Vec::new();
    tokens_command(
        &[
            "create".into(),
            "--name".into(),
            "cli-read".into(),
            "--scope".into(),
            "read".into(),
            "--output".into(),
            token_path.display().to_string(),
        ],
        &mut out,
        &mut err,
    )
    .unwrap();
    let printed = String::from_utf8(out).unwrap();
    assert!(printed.contains("Created token"));
    let token_value = fs::read_to_string(&token_path).unwrap();
    let token_value = token_value.trim();
    assert!(token_value.starts_with("rkt_"));
    assert!(
        !printed.contains(token_value),
        "secret token must not be printed"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&token_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    let mut duplicate_out = Vec::new();
    let original_token_file = fs::read_to_string(&token_path).unwrap();
    assert!(tokens_command(
        &[
            "create".into(),
            "--name".into(),
            "cli-read-2".into(),
            "--scope".into(),
            "read".into(),
            "--output".into(),
            token_path.display().to_string(),
        ],
        &mut duplicate_out,
        &mut Vec::new(),
    )
    .is_err());
    let mut out = Vec::new();
    tokens_command(&["list".into()], &mut out, &mut Vec::new()).unwrap();
    let listed = String::from_utf8(out).unwrap();
    assert!(!listed.contains(token_value));
    assert!(listed.contains("cli-read"));
    let listed: Value = serde_json::from_str(&listed).unwrap();
    assert_eq!(listed["tokens"].as_array().unwrap().len(), 1);
    assert_eq!(
        fs::read_to_string(&token_path).unwrap(),
        original_token_file
    );
    let mut out = Vec::new();
    let error = tokens_command(
        &["revoke".into(), "not-a-token".into()],
        &mut out,
        &mut Vec::new(),
    )
    .unwrap_err();
    assert!(error.downcast_ref::<CliUsageError>().is_some());

    let mut out = Vec::new();
    debug_assert!(identity_command(&["show".into()], &mut out, &mut Vec::new()).is_ok());
    let shown: Value = serde_json::from_slice(&out).unwrap();
    let core_id = shown["coreId"].as_str().unwrap().to_owned();
    assert!(ruangkit_core::domain::valid_core_id(&core_id));
    let mut out = Vec::new();
    identity_command(
        &["regenerate".into(), "--confirm".into()],
        &mut out,
        &mut Vec::new(),
    )
    .unwrap();
    let regenerated = String::from_utf8(out).unwrap();
    assert!(regenerated.contains("Regenerated Core ID"));
    let mut out = Vec::new();
    identity_command(&["show".into()], &mut out, &mut Vec::new()).unwrap();
    let after: Value = serde_json::from_slice(&out).unwrap();
    assert_ne!(after["coreId"], core_id.as_str());

    let mut out = Vec::new();
    let mut err = Vec::new();
    integration_command(
        &[
            "configure-mqtt".into(),
            "--url".into(),
            "mqtt://192.168.1.10:1883".into(),
            "--username-file".into(),
            {
                let path = dir.path().join("broker-user");
                fs::write(&path, "broker-user\n").unwrap();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
                }
                path.display().to_string()
            },
            "--password-file".into(),
            {
                let path = dir.path().join("broker-pass");
                fs::write(&path, "broker-pass\n").unwrap();
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
                }
                path.display().to_string()
            },
        ],
        &mut out,
        &mut err,
    )
    .unwrap();
    let status_text = String::from_utf8(out).unwrap();
    let status: Value = serde_json::from_str(&status_text).unwrap();
    assert!(!status_text.contains("broker-pass"));
    assert_eq!(status["northboundMqtt"]["usernameSet"], true);
    assert_eq!(status["northboundMqtt"]["passwordSet"], true);
    assert!(status_text.contains("\"usernameSet\": true"));
    assert!(status_text.contains("\"passwordSet\": true"));
    assert!(String::from_utf8(err)
        .unwrap()
        .contains("Saved; restart the Core service"));

    let mut out = Vec::new();
    let mut err = Vec::new();
    let error = integration_command(
        &[
            "configure-mqtt".into(),
            "--enable".into(),
            "--disable".into(),
        ],
        &mut out,
        &mut err,
    )
    .unwrap_err();
    assert!(error.downcast_ref::<CliUsageError>().is_some());
    assert!(integration_command(&["status".into(), "--json".into()], &mut out, &mut err).is_err());
    let mut out = Vec::new();
    let error =
        identity_command(&["show".into(), "extra".into()], &mut out, &mut Vec::new()).unwrap_err();
    assert!(error.downcast_ref::<CliUsageError>().is_some());
}

#[tokio::test]
async fn devices_command_validates_arguments_and_prints_help_without_network() {
    let mut out = Vec::new();
    let mut err = Vec::new();
    for args in [
        vec!["get".to_string(), "not-a-device".to_string()],
        vec!["list".to_string(), "--limit".to_string(), "999".to_string()],
        vec!["list".to_string(), "--unknown".to_string()],
        vec![
            "list".to_string(),
            "--availability".to_string(),
            "bogus".to_string(),
        ],
        vec![
            "list".to_string(),
            "--cursor".to_string(),
            "bad".to_string(),
        ],
        vec![
            "command".to_string(),
            "d_0123456789abcdef01234567".to_string(),
            "power".to_string(),
            "not-json".to_string(),
        ],
        vec![
            "command".to_string(),
            "d_0123456789abcdef01234567".to_string(),
            "Power!".to_string(),
            "true".to_string(),
        ],
        vec!["command-status".to_string(), "bad".to_string()],
        vec![
            "get".to_string(),
            "d_0123456789abcdef01234567".to_string(),
            "--unknown".to_string(),
        ],
        vec!["adapters".into(), "extra".into()],
    ] {
        let error = devices_command(&args, &mut out, &mut err)
            .await
            .unwrap_err();
        assert!(
            error.downcast_ref::<crate::cli::UsageError>().is_some(),
            "{args:?}: {error}"
        );
    }
    devices_command(&["command".into(), "--help".into()], &mut out, &mut err)
        .await
        .unwrap();
    let help = String::from_utf8(out).unwrap();
    assert!(help.contains("devices command-status <commandId>"));
    assert!(help.contains("devices capabilities"));
}

#[test]
fn unknown_subcommands_and_missing_confirm_use_usage_errors() {
    let mut out = Vec::new();
    let error = tokens_command(&["unknown".into()], &mut out, &mut Vec::new()).unwrap_err();
    assert!(error.downcast_ref::<CliUsageError>().is_some());
    let error = identity_command(&["regenerate".into()], &mut out, &mut Vec::new()).unwrap_err();
    assert!(error.downcast_ref::<CliUsageError>().is_some());
}
