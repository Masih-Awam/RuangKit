use super::usage;
use ruangkit_core::security;
use std::{
    io::Write,
    path::{Path, PathBuf},
};

const ENV_SPECS: &[(&str, bool)] = &[
    ("CORE_PORT", false),
    ("CORE_BIND_HOST", false),
    ("CORE_NAME", false),
    ("CORE_AUTH_TOKEN", true),
    ("CORE_READ_TOKEN", true),
    ("CORE_CONTROL_TOKEN", true),
    ("CORE_DB_PATH", false),
    ("CORE_TLS_CERT", false),
    ("CORE_TLS_KEY", false),
    ("CORE_COMMAND_TIMEOUT_SECONDS", false),
    ("CORE_COMMAND_RETENTION_SECONDS", false),
    ("DEVICE_STALE_AFTER_SECONDS", false),
    ("CLOUD_MQTT_URL", false),
    ("CLOUD_MQTT_USER", false),
    ("CLOUD_MQTT_PASS", true),
    ("CLOUD_MQTT_CORE_KEY", true),
    ("CLOUD_MQTT_COMMAND_KEY", true),
    ("CLOUD_MQTT_COALESCE_MS", false),
    ("LOCAL_MQTT_URL", false),
    ("LOCAL_MQTT_USER", false),
    ("LOCAL_MQTT_PASS", true),
    ("ZIGBEE_MQTT_URL", false),
    ("ZIGBEE_MQTT_USER", false),
    ("ZIGBEE_MQTT_PASS", true),
    ("ZIGBEE_BASE_TOPIC", false),
    ("ZIGBEE_SERIAL_PORT", false),
    ("ZIGBEE_USB_DEVICE", false),
    ("TUYA_REGION", false),
    ("TUYA_CLIENT_ID", false),
    ("TUYA_CLIENT_SECRET", true),
    ("TUYA_UID", false),
    ("TUYA_LAN_SUBNET", false),
    ("NGROK_AUTHTOKEN", true),
    ("RUANGKIT_SECRET_KEY", true),
    ("NORTHBOUND_MQTT_URL", false),
    ("NORTHBOUND_MQTT_USERNAME", false),
    ("NORTHBOUND_MQTT_PASSWORD", true),
    ("NORTHBOUND_TOPIC_ROOT", false),
    ("NORTHBOUND_MQTT_ENABLED", false),
    ("HA_MQTT_DISCOVERY", false),
    ("HA_DISCOVERY_PREFIX", false),
    ("HA_STATUS_TOPIC", false),
    ("HA_EXPORT_ZIGBEE", false),
];

pub(crate) fn default_env_path() -> PathBuf {
    std::env::var_os("RUANGKIT_ENV_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(".env"))
}

pub(crate) struct EnvPathGuard(Option<std::ffi::OsString>);
impl Drop for EnvPathGuard {
    fn drop(&mut self) {
        unsafe {
            match self.0.take() {
                Some(value) => std::env::set_var("RUANGKIT_ENV_PATH", value),
                None => std::env::remove_var("RUANGKIT_ENV_PATH"),
            }
        }
    }
}

pub(crate) fn set_env_path(path: Option<&Path>) -> EnvPathGuard {
    let old = std::env::var_os("RUANGKIT_ENV_PATH");
    if let Some(path) = path {
        unsafe { std::env::set_var("RUANGKIT_ENV_PATH", path) };
    }
    EnvPathGuard(old)
}

pub(crate) fn env_command(
    args: &[String],
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let mut words = Vec::new();
    let mut env_path = None;
    let mut reveal = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--reveal" => {
                reveal = true;
                i += 1;
            }
            "--env" => {
                let Some(path) = args.get(i + 1) else {
                    writeln!(stderr, "--env requires a path")?;
                    return usage("invalid env arguments: --env requires a path");
                };
                env_path = Some(PathBuf::from(path));
                i += 2;
            }
            value if value.starts_with("--env=") => {
                let path = &value[6..];
                if path.is_empty() {
                    writeln!(stderr, "--env requires a path")?;
                    return usage("invalid env arguments: --env requires a path");
                }
                env_path = Some(PathBuf::from(path));
                i += 1;
            }
            value => {
                words.push(value.to_owned());
                i += 1;
            }
        }
    }
    let _guard = set_env_path(env_path.as_deref());
    let action = words.first().map(String::as_str).unwrap_or("help");
    let values = ruangkit_core::envfile::read();
    let get = |key: &str| values.get(key).cloned().unwrap_or_default();
    match action {
        "help" | "-h" | "--help" => writeln!(stdout, "RuangKitCore .env CLI Manager:\n  ruangkit-core env init [--env .env] [--reveal]\n  ruangkit-core env list [--env .env] [--reveal]\n  ruangkit-core env set [--env .env] KEY=VALUE [...]\n  ruangkit-core env get [--env .env] [--reveal] KEY\n  ruangkit-core env gen-token [--env .env]\n  ruangkit-core env path [--env .env]")?,
        "path" => writeln!(stdout, "{} (exists={})", default_env_path().display(), default_env_path().exists())?,
        "get" => {
            if words.len() != 2 { writeln!(stderr, "Usage: ruangkit-core env get [--env .env] [--reveal] KEY")?; return usage("invalid env get arguments"); }
            let key = words[1].trim(); let value = get(key);
            let secret = ENV_SPECS.iter().any(|(name, secret)| *name == key && *secret);
            writeln!(stdout, "{}", if secret && !reveal { mask_secret(&value) } else { value })?;
        }
        "list" | "show" => {
            writeln!(stdout, "# File: {} (exists={})", default_env_path().display(), default_env_path().exists())?;
            for (key, secret) in ENV_SPECS { let value = get(key); writeln!(stdout, "  {key:<30} = {}", if *secret && !reveal { mask_secret(&value) } else { value })?; }
        }
        "set" => {
            if words.len() < 2 { writeln!(stderr, "Usage: ruangkit-core env set [--env .env] KEY=VALUE ...")?; return usage("invalid env set arguments"); }
            let mut updates = Vec::new();
            for pair in &words[1..] {
                let Some((key, value)) = pair.split_once('=') else { writeln!(stderr, "Expected KEY=VALUE")?; return usage("invalid env pair"); };
                if !valid_env_key(key) || value.contains(['\n', '\r', '\0']) { writeln!(stderr, "Invalid environment key or value")?; return usage("invalid env pair"); }
                updates.push((key.to_owned(), value.to_owned()));
            }
            ruangkit_core::envfile::set_many(&updates)?;
            writeln!(stdout, "Saved {} variable(s) to {}", updates.len(), default_env_path().display())?;
        }
        "init" => {
            let mut updates = Vec::new();
            if get("CORE_AUTH_TOKEN").trim().is_empty() || get("CORE_AUTH_TOKEN") == "replace-with-strong-random-token" { updates.push(("CORE_AUTH_TOKEN".into(), generate_auth_token()?)); }
            if get("CLOUD_MQTT_CORE_KEY").trim().is_empty() { updates.push(("CLOUD_MQTT_CORE_KEY".into(), security::random_core_key()?)); }
            if !updates.is_empty() { ruangkit_core::envfile::set_many(&updates)?; }
            writeln!(stdout, "Initialized {} (mode 0600; secrets redacted)", default_env_path().display())?;
        }
        "gen-token" => { ruangkit_core::envfile::set_many(&[("CORE_AUTH_TOKEN".into(), generate_auth_token()?)])?; writeln!(stdout, "Updated CORE_AUTH_TOKEN in {} (value redacted)", default_env_path().display())?; }
        "generate" => writeln!(stdout, "{}", security::random_core_key()?)?,
        _ => { writeln!(stderr, "unknown env subcommand: {action}")?; return usage("unknown env command"); }
    }
    Ok(())
}

pub(crate) fn valid_env_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}
pub(crate) fn mask_secret(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    if chars.is_empty() {
        String::new()
    } else if chars.len() <= 6 {
        "••••••".into()
    } else {
        format!(
            "{}••••••{}",
            chars[..2].iter().collect::<String>(),
            chars[chars.len() - 2..].iter().collect::<String>()
        )
    }
}
pub(crate) fn generate_auth_token() -> Result<String, std::io::Error> {
    use rand::{rngs::SysRng, TryRng};
    let mut bytes = [0u8; 24];
    SysRng
        .try_fill_bytes(&mut bytes)
        .map_err(std::io::Error::other)?;
    Ok(format!(
        "rkc_{}",
        bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
    ))
}

#[cfg(test)]
#[path = "../../test/cli/env.rs"]
mod tests;
