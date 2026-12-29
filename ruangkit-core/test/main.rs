use super::*;

#[test]
fn clap_preserves_env_service_and_setup_argument_forms() {
    assert!(
        Cli::try_parse_from(["ruangkit-core", "env", "get", "--reveal", "CORE_AUTH_TOKEN"]).is_ok()
    );
    assert!(Cli::try_parse_from([
        "ruangkit-core",
        "env",
        "set",
        "--env",
        "/tmp/core.env",
        "CORE_NAME=Test"
    ])
    .is_ok());
    assert!(Cli::try_parse_from([
        "ruangkit-core",
        "service",
        "install",
        "--env",
        "/tmp/core.env"
    ])
    .is_ok());
    assert!(
        Cli::try_parse_from(["ruangkit-core", "service-run", "--env", "/tmp/core.env"]).is_ok()
    );
    assert!(Cli::try_parse_from([
        "ruangkit-core",
        "setup",
        "--env",
        "/tmp/core.env",
        "--cloud-mqtt",
        "mqtts://broker.test:8883"
    ])
    .is_ok());
}

#[test]
fn env_commands_mutate_values_and_hide_secrets_without_reveal() {
    let _lock = crate::CLI_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("core.env");
    let args = vec![
        "set".into(),
        "CORE_AUTH_TOKEN=super-secret-token".into(),
        "CLOUD_MQTT_COMMAND_KEY=do-not-print-this-command-key".into(),
        "CORE_NAME=Test Core".into(),
        "--env".into(),
        path.display().to_string(),
    ];
    env_command(&args, &mut Vec::new(), &mut Vec::new()).unwrap();
    let mut output = Vec::new();
    env_command(
        &[
            "get".into(),
            "--env".into(),
            path.display().to_string(),
            "CORE_AUTH_TOKEN".into(),
        ],
        &mut output,
        &mut Vec::new(),
    )
    .unwrap();
    let output = String::from_utf8(output).unwrap();
    assert!(!output.contains("super-secret-token"));
    assert!(output.contains("su••••••en"));
    let mut command_key = Vec::new();
    env_command(
        &[
            "get".into(),
            "--env".into(),
            path.display().to_string(),
            "CLOUD_MQTT_COMMAND_KEY".into(),
        ],
        &mut command_key,
        &mut Vec::new(),
    )
    .unwrap();
    let command_key = String::from_utf8(command_key).unwrap();
    assert!(!command_key.contains("do-not-print-this-command-key"));
    assert!(command_key.contains("do••••••ey"));
    let mut revealed = Vec::new();
    env_command(
        &[
            "get".into(),
            "--reveal".into(),
            "--env".into(),
            path.display().to_string(),
            "CORE_AUTH_TOKEN".into(),
        ],
        &mut revealed,
        &mut Vec::new(),
    )
    .unwrap();
    assert_eq!(
        String::from_utf8(revealed).unwrap().trim(),
        "super-secret-token"
    );
    let mut listing = Vec::new();
    env_command(
        &["list".into(), "--env".into(), path.display().to_string()],
        &mut listing,
        &mut Vec::new(),
    )
    .unwrap();
    assert!(!String::from_utf8(listing)
        .unwrap()
        .contains("super-secret-token"));
    assert!(std::fs::read_to_string(&path)
        .unwrap()
        .contains("CORE_NAME=Test Core"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
}

#[test]
fn env_and_setup_report_invalid_arguments_and_initialize_without_secret_output() {
    let _lock = crate::CLI_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _vars = RestoreEnv::capture(&[
        "CORE_AUTH_TOKEN",
        "CLOUD_MQTT_CORE_KEY",
        "LOCAL_MQTT_USER",
        "LOCAL_MQTT_PASS",
        "RUANGKIT_SECRET_KEY",
        "CORE_DB_PATH",
        "CLOUD_MQTT_URL",
    ]);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("core.env");
    let mut stderr = Vec::new();
    assert!(env_command(
        &[
            "set".into(),
            "not valid=x".into(),
            "--env".into(),
            path.display().to_string()
        ],
        &mut Vec::new(),
        &mut stderr
    )
    .is_err());
    assert!(setup_command(
        &[
            "--cloud-mqtt".into(),
            "mqtt://insecure.test".into(),
            "--env".into(),
            path.display().to_string()
        ],
        false,
        &mut Vec::new(),
        &mut stderr
    )
    .is_err());
    let db_path = dir.path().join("data/core.db");
    env_command(
        &[
            "set".into(),
            format!("CORE_DB_PATH={}", db_path.display()),
            "--env".into(),
            path.display().to_string(),
        ],
        &mut Vec::new(),
        &mut Vec::new(),
    )
    .unwrap();
    let mut output = Vec::new();
    setup_command(
        &["--env".into(), path.display().to_string()],
        false,
        &mut output,
        &mut stderr,
    )
    .unwrap();
    let output = String::from_utf8(output).unwrap();
    assert!(output.contains("setup ready"));
    assert!(!output.contains("CORE_AUTH_TOKEN="));
    assert!(db_path.exists());
    assert!(setup_command(&["--unknown".into()], false, &mut Vec::new(), &mut stderr).is_err());
}
#[test]
fn install_copies_binary_and_bootstraps_native_data_without_launching_tui() {
    let _lock = crate::CLI_ENV_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let _vars = RestoreEnv::capture(&[
        "CORE_AUTH_TOKEN",
        "CLOUD_MQTT_CORE_KEY",
        "LOCAL_MQTT_USER",
        "LOCAL_MQTT_PASS",
        "RUANGKIT_SECRET_KEY",
        "CORE_DB_PATH",
        "CLOUD_MQTT_URL",
    ]);
    for key in [
        "CORE_AUTH_TOKEN",
        "CLOUD_MQTT_CORE_KEY",
        "LOCAL_MQTT_USER",
        "LOCAL_MQTT_PASS",
        "RUANGKIT_SECRET_KEY",
        "CORE_DB_PATH",
        "CLOUD_MQTT_URL",
    ] {
        unsafe {
            std::env::remove_var(key);
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let bin = dir.path().join("bin");
    let mut output = Vec::new();
    let options = InstallOptions {
        cloud_url: None,
        cloud_mqtt: None,
        seed_config: None,
        no_tui: true,
        yes: false,
    };
    install_command_at(&data, &bin, &options, &mut output, &mut Vec::new()).unwrap();
    assert!(bin
        .join(if cfg!(windows) {
            "ruangkit-core.exe"
        } else {
            "ruangkit-core"
        })
        .exists());
    assert!(data.join(".env").exists());
    let env_text = std::fs::read_to_string(data.join(".env")).unwrap();
    assert!(env_text.contains("CORE_AUTH_TOKEN="));
    assert!(!String::from_utf8(output).unwrap().contains("rkc_"));
    let invalid_dir = dir.path().join("invalid-install");
    let invalid_options = InstallOptions {
        cloud_url: None,
        cloud_mqtt: Some("mqtt://not-tls.test"),
        seed_config: None,
        no_tui: true,
        yes: false,
    };
    assert!(install_command_at(
        &invalid_dir,
        &invalid_dir.join("bin"),
        &invalid_options,
        &mut Vec::new(),
        &mut Vec::new(),
    )
    .is_err());
}

struct RestoreEnv(Vec<(&'static str, Option<std::ffi::OsString>)>);

impl RestoreEnv {
    fn capture(keys: &[&'static str]) -> Self {
        Self(
            keys.iter()
                .map(|key| (*key, std::env::var_os(key)))
                .collect(),
        )
    }
}

impl Drop for RestoreEnv {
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
fn clap_accepts_standalone_command_forms() {
    for args in [
        vec!["ruangkit-core", "devices", "list"],
        vec![
            "ruangkit-core",
            "devices",
            "command",
            "d_0123456789abcdef01234567",
            "power",
            "true",
        ],
        vec!["ruangkit-core", "integration", "status"],
        vec!["ruangkit-core", "tokens", "list"],
        vec!["ruangkit-core", "identity", "show"],
    ] {
        assert!(Cli::try_parse_from(args).is_ok());
    }
}
