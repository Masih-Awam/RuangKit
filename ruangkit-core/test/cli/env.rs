use super::*;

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
        "NORTHBOUND_MQTT_PASSWORD=hidden-broker-password".into(),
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
    let mut broker_password = Vec::new();
    env_command(
        &[
            "get".into(),
            "--env".into(),
            path.display().to_string(),
            "NORTHBOUND_MQTT_PASSWORD".into(),
        ],
        &mut broker_password,
        &mut Vec::new(),
    )
    .unwrap();
    let broker_password = String::from_utf8(broker_password).unwrap();
    assert!(!broker_password.contains("hidden-broker-password"));
    assert!(broker_password.contains("hi••••••rd"));
    let mut listing = Vec::new();
    env_command(
        &["list".into(), "--env".into(), path.display().to_string()],
        &mut listing,
        &mut Vec::new(),
    )
    .unwrap();
    let listing = String::from_utf8(listing).unwrap();
    assert!(!listing.contains("super-secret-token"));
    assert!(!listing.contains("hidden-broker-password"));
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
fn env_set_reports_invalid_arguments() {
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
