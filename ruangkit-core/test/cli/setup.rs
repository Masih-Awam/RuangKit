use super::*;
use crate::env_command;

#[test]
fn setup_reports_invalid_arguments_and_initializes_without_secret_output() {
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
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(&data).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            std::fs::metadata(data.join(".env"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }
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
