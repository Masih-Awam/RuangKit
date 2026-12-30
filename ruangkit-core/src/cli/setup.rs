use super::env::{default_env_path, set_env_path};
use super::tui::tui_command;
use super::usage;
use ruangkit_core::config::CoreConfig;
use std::{
    io::{self, Write},
    path::{Path, PathBuf},
};

pub(crate) fn native_paths() -> Result<(PathBuf, PathBuf), Box<dyn std::error::Error + Send + Sync>>
{
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(PathBuf::from))
        .ok_or("home directory is unavailable")?;
    if cfg!(windows) {
        let data = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData/Local"));
        let root = data.join("RuangKitCore");
        Ok((root.clone(), root.join("bin")))
    } else if cfg!(target_os = "macos") {
        let root = if is_root() {
            PathBuf::from("/Library/Application Support/RuangKitCore")
        } else {
            home.join("Library/Application Support/RuangKitCore")
        };
        let bin = if is_root() {
            PathBuf::from("/usr/local/bin")
        } else {
            home.join(".local/bin")
        };
        Ok((root, bin))
    } else {
        let root = if is_root() {
            PathBuf::from("/var/lib/ruangkit-core")
        } else {
            std::env::var_os("XDG_DATA_HOME")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".local/share"))
                .join("ruangkit-core")
        };
        let bin = if is_root() {
            PathBuf::from("/usr/local/bin")
        } else {
            home.join(".local/bin")
        };
        Ok((root, bin))
    }
}

pub(crate) fn is_root() -> bool {
    #[cfg(unix)]
    {
        unsafe { libc::geteuid() == 0 }
    }
    #[cfg(not(unix))]
    {
        false
    }
}

pub(crate) fn install_command(
    cloud_url: Option<&str>,
    cloud_mqtt: Option<&str>,
    seed_config: Option<&Path>,
    no_tui: bool,
    yes: bool,
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let (data_dir, bin_dir) = native_paths()?;
    let options = InstallOptions {
        cloud_url,
        cloud_mqtt,
        seed_config,
        no_tui,
        yes,
    };
    install_command_at(&data_dir, &bin_dir, &options, stdout, stderr)
}

pub(crate) struct InstallOptions<'a> {
    pub(crate) cloud_url: Option<&'a str>,
    pub(crate) cloud_mqtt: Option<&'a str>,
    pub(crate) seed_config: Option<&'a Path>,
    pub(crate) no_tui: bool,
    pub(crate) yes: bool,
}

pub(crate) fn install_command_at(
    data_dir: &Path,
    bin_dir: &Path,
    options: &InstallOptions<'_>,
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    install_command_at_inner(data_dir, bin_dir, options, stdout, stderr)
}

pub(crate) fn install_command_at_inner(
    data_dir: &Path,
    bin_dir: &Path,
    options: &InstallOptions<'_>,
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let cloud_url = options.cloud_url;
    let cloud_mqtt = options.cloud_mqtt;
    let seed_config = options.seed_config;
    let env_path = data_dir.join(".env");
    std::fs::create_dir_all(data_dir)?;
    std::fs::create_dir_all(bin_dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // The data directory holds .env and the SQLite database/secret material.
        std::fs::set_permissions(data_dir, std::fs::Permissions::from_mode(0o700))?;
    }
    let mut selected_cloud_mqtt = cloud_mqtt.map(str::to_owned);
    if selected_cloud_mqtt.is_none() {
        if let Some(path) = seed_config {
            let content = std::fs::read(path)?;
            let value: serde_json::Value = serde_json::from_slice(&content)?;
            selected_cloud_mqtt = value
                .get("cloudMqttUrl")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned);
        }
    }
    if selected_cloud_mqtt.is_none() {
        selected_cloud_mqtt = std::env::var("CLOUD_MQTT_URL").ok();
    }
    if let Some(url) = selected_cloud_mqtt.as_deref() {
        if !(url.starts_with("mqtts://") || url.starts_with("wss://")) {
            return Err("cloud MQTT URL must use mqtts:// or wss://".into());
        }
    }
    let exe = std::env::current_exe()?;
    let target_name = if cfg!(windows) {
        "ruangkit-core.exe"
    } else {
        "ruangkit-core"
    };
    let target = bin_dir.join(target_name);
    if exe != target {
        let mut staged = tempfile::NamedTempFile::new_in(bin_dir)?;
        let mut source = std::fs::File::open(&exe)?;
        io::copy(&mut source, staged.as_file_mut())?;
        staged.as_file().sync_all()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            staged
                .as_file()
                .set_permissions(std::fs::Permissions::from_mode(0o755))?;
        }
        if target.exists() {
            std::fs::remove_file(&target)?;
        }
        staged.persist(&target).map_err(|error| error.error)?;
    }
    let db_path = data_dir.join("data/ruangkit-core.db");
    let mut setup_args = vec!["--env".into(), env_path.display().to_string()];
    setup_args.extend(["--core-db-path".into(), db_path.display().to_string()]);
    if let Some(url) = cloud_url {
        setup_args.extend(["--cloud-url".into(), url.to_owned()]);
    }
    if let Some(url) = selected_cloud_mqtt {
        setup_args.extend(["--cloud-mqtt".into(), url]);
    }
    setup_command(&setup_args, false, stdout, stderr)?;
    writeln!(
        stdout,
        "Installed RuangKitCore binary at {}",
        target.display()
    )?;
    if options.yes {
        if cfg!(target_os = "macos") {
            writeln!(stderr, "Service registration is unavailable on macOS in this Rust build; binary and configuration are installed.")?;
        } else {
            let output = std::process::Command::new(&target)
                .args(["service", "install", "--env"])
                .arg(&env_path)
                .output()?;
            if !output.status.success() {
                return Err(format!(
                    "service registration failed: {}",
                    String::from_utf8_lossy(&output.stderr).trim()
                )
                .into());
            }
            stdout.write_all(&output.stdout)?;
        }
    }
    if !options.no_tui {
        tui_command()?;
    }
    Ok(())
}
pub(crate) fn setup_command(
    args: &[String],
    force_service: bool,
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let mut env_path = None;
    let mut cloud_mqtt = None;
    let mut core_db_path = None;
    let mut service = force_service;
    let mut addons = Vec::new();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--env" | "--cloud-url" | "--cloud-mqtt" | "--core-db-path" => {
                let Some(value) = args.get(i + 1) else {
                    writeln!(stderr, "{} requires a value", args[i])?;
                    return usage("invalid setup arguments");
                };
                match args[i].as_str() {
                    "--env" => env_path = Some(PathBuf::from(value)),
                    "--cloud-mqtt" => cloud_mqtt = Some(value.clone()),
                    "--core-db-path" => core_db_path = Some(value.clone()),
                    _ => {}
                }
                i += 2;
            }
            "--service" => {
                service = true;
                i += 1;
            }
            "--mosquitto" => {
                addons.push("mosquitto");
                i += 1;
            }
            "--zigbee2mqtt" => {
                addons.push("zigbee2mqtt");
                i += 1;
            }
            "--config" => {
                if args.get(i + 1).is_none() {
                    return usage("--config requires a path");
                }
                i += 2;
            }
            value => {
                writeln!(stderr, "Unknown setup argument: {value}")?;
                return usage("invalid setup arguments");
            }
        }
    }
    let _guard = set_env_path(env_path.as_deref());
    if let Some(path) = core_db_path {
        ruangkit_core::envfile::set_many(&[("CORE_DB_PATH".into(), path)])?;
    } else if std::env::var_os("CORE_DB_PATH").is_none()
        && ruangkit_core::envfile::read()
            .get("CORE_DB_PATH")
            .is_none_or(|path| path.trim().is_empty())
    {
        let default_db = default_env_path()
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("data/ruangkit-core.db");
        ruangkit_core::envfile::set_many(&[(
            "CORE_DB_PATH".into(),
            default_db.display().to_string(),
        )])?;
    }
    if let Some(url) = cloud_mqtt {
        if !(url.starts_with("mqtts://") || url.starts_with("wss://")) {
            return Err("cloud MQTT URL must use mqtts:// or wss://".into());
        }
        ruangkit_core::envfile::set_many(&[("CLOUD_MQTT_URL".into(), url)])?;
    }
    let config = CoreConfig::from_env().map_err(std::io::Error::other)?;
    let secrets = ruangkit_core::secret_store::SecretStore::from_environment(false)
        .map_err(std::io::Error::other)?;
    let _db = ruangkit_core::persistence::open_with_secrets(&config.db_path, &secrets)?;
    writeln!(
        stdout,
        "RuangKitCore v{} setup ready; environment and database initialized (secrets redacted).",
        env!("CARGO_PKG_VERSION")
    )?;
    if service {
        writeln!(
            stdout,
            "{}",
            ruangkit_core::service::run_service_action("install").map_err(std::io::Error::other)?
        )?;
    }
    for addon in addons {
        writeln!(
            stdout,
            "{}",
            ruangkit_core::service::run_addon_action("install", addon)
                .map_err(std::io::Error::other)?
        )?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "../../test/cli/setup.rs"]
mod tests;
