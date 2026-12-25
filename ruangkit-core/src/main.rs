use clap::{Parser, Subcommand};
use ruangkit_core::{config::CoreConfig, security};
use std::{
    io::{self, Write},
    net::SocketAddr,
    path::{Path, PathBuf},
};

#[derive(Parser)]
#[command(
    name = "ruangkit-core",
    version,
    about = "RuangKit native edge gateway"
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    Serve,
    #[command(name = "service-run", hide = true)]
    ServiceRun {
        #[arg(long)]
        env: Option<PathBuf>,
    },
    Tui,
    Install {
        #[arg(long)]
        cloud_url: Option<String>,
        #[arg(long)]
        cloud_mqtt: Option<String>,
        #[arg(long)]
        config: Option<PathBuf>,
        #[arg(long)]
        no_tui: bool,
        #[arg(long)]
        yes: bool,
    },
    Setup {
        #[arg(long)]
        env: Option<PathBuf>,
        #[arg(long)]
        cloud_url: Option<String>,
        #[arg(long)]
        cloud_mqtt: Option<String>,
        #[arg(long)]
        service: bool,
        #[arg(long)]
        mosquitto: bool,
        #[arg(long)]
        zigbee2mqtt: bool,
    },
    Service {
        action: String,
        #[arg(long)]
        env: Option<PathBuf>,
    },
    Addon {
        action: String,
        name: Option<String>,
        #[arg(long)]
        env: Option<PathBuf>,
    },
    Update {
        #[arg(long)]
        check: bool,
        #[arg(long)]
        url: Option<String>,
        #[arg(long)]
        env: Option<PathBuf>,
    },
    #[command(name = "update-helper", hide = true)]
    UpdateHelper {
        #[arg(long)]
        source: String,
        #[arg(long)]
        target: String,
        #[arg(long)]
        proof: String,
    },
    Env {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
    Version,
    Healthcheck,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let _ = tracing_subscriber::fmt().with_env_filter("info").try_init();
    let cli = Cli::parse();
    match cli.command.unwrap_or(Command::Serve) {
        Command::Serve => {
            ruangkit_core::envfile::seed_process_env();
            serve().await?;
        }
        Command::ServiceRun { env } => {
            let _guard = set_env_path(env.as_deref());
            ruangkit_core::envfile::seed_process_env();
            #[cfg(windows)]
            run_windows_service_dispatcher()?;
            #[cfg(not(windows))]
            return Err("service-run is available only to Windows Service Control Manager".into());
        }
        Command::Version => println!("ruangkit-core v{}", env!("CARGO_PKG_VERSION")),
        Command::Healthcheck => healthcheck().await?,
        Command::Env { args } => env_command(&args, &mut io::stdout(), &mut io::stderr())?,
        Command::Tui => tui_command()?,
        Command::Install {
            cloud_url,
            cloud_mqtt,
            config,
            no_tui,
            yes,
        } => {
            install_command(
                cloud_url.as_deref(),
                cloud_mqtt.as_deref(),
                config.as_deref(),
                no_tui,
                yes,
                &mut io::stdout(),
                &mut io::stderr(),
            )?;
        }
        Command::Setup {
            env,
            cloud_url,
            cloud_mqtt,
            service,
            mosquitto,
            zigbee2mqtt,
        } => {
            let mut args = Vec::new();
            if let Some(path) = env {
                args.extend(["--env".into(), path.display().to_string()]);
            }
            if let Some(url) = cloud_url {
                args.extend(["--cloud-url".into(), url]);
            }
            if let Some(url) = cloud_mqtt {
                args.extend(["--cloud-mqtt".into(), url]);
            }
            if service {
                args.push("--service".into());
            }
            if mosquitto {
                args.push("--mosquitto".into());
            }
            if zigbee2mqtt {
                args.push("--zigbee2mqtt".into());
            }
            setup_command(&args, false, &mut io::stdout(), &mut io::stderr())?;
        }
        Command::Service { action, env } => {
            let _guard = set_env_path(env.as_deref());
            println!("{}", ruangkit_core::service::run_service_action(&action)?)
        }
        Command::Addon { action, name, env } => {
            let _guard = set_env_path(env.as_deref());
            println!(
                "{}",
                ruangkit_core::service::run_addon_action(&action, name.as_deref().unwrap_or(""))?
            )
        }
        Command::Update { check, url, env } => {
            let _guard = set_env_path(env.as_deref());
            ruangkit_core::envfile::seed_process_env();
            update_command(check, url.as_deref()).await?
        }
        Command::UpdateHelper {
            source,
            target,
            proof,
        } => {
            #[cfg(windows)]
            ruangkit_core::updater::apply_windows_update_helper(
                std::path::Path::new(&source),
                std::path::Path::new(&target),
                std::path::Path::new(&proof),
            )?;
            #[cfg(not(windows))]
            {
                let _ = (source, target, proof);
                return Err("detached update helper is available only on Windows".into());
            }
        }
    }
    Ok(())
}

async fn update_command(
    check_only: bool,
    override_url: Option<&str>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let configured = override_url
        .map(str::to_owned)
        .or_else(|| std::env::var("RUANGKIT_UPDATE_URL").ok());
    let update = tokio::select! {
        result = ruangkit_core::updater::check_release_update(configured.as_deref()) => result?,
        signal = tokio::signal::ctrl_c() => { signal?; return Err("update cancelled".into()); }
    };
    if check_only {
        println!(
            "Current: v{} | Latest: v{} | Update available: {} | Artifact: {}",
            update.current, update.latest, update.available, update.artifact
        );
        return Ok(());
    }
    let message = tokio::select! {
        result = ruangkit_core::updater::install_release_update(&update) => result?,
        signal = tokio::signal::ctrl_c() => { signal?; return Err("update cancelled".into()); }
    };
    println!("{message}");
    Ok(())
}

async fn healthcheck() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let bind = std::env::var("CORE_BIND_HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port = std::env::var("PORT")
        .or_else(|_| std::env::var("CORE_PORT"))
        .unwrap_or_else(|_| "8080".into());
    let cert = std::env::var("CORE_TLS_CERT").ok();
    let key = std::env::var("CORE_TLS_KEY").ok();
    let scheme = match (cert.is_some(), key.is_some()) {
        (true, true) => "https",
        (false, false) => "http",
        _ => return Err("CORE_TLS_CERT and CORE_TLS_KEY must be configured together".into()),
    };
    let response = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()?
        .get(format!("{scheme}://{bind}:{port}/health"))
        .send()
        .await?;
    if response.status().is_success() {
        Ok(())
    } else {
        Err(format!("Core health endpoint returned {}", response.status()).into())
    }
}

const ENV_SPECS: &[(&str, bool)] = &[
    ("CORE_PORT", false),
    ("CORE_NAME", false),
    ("CORE_AUTH_TOKEN", true),
    ("CORE_DB_PATH", false),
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
    ("NGROK_AUTHTOKEN", true),
    ("RUANGKIT_SECRET_KEY", true),
];

fn default_env_path() -> PathBuf {
    std::env::var_os("RUANGKIT_ENV_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(".env"))
}

fn native_paths() -> Result<(PathBuf, PathBuf), Box<dyn std::error::Error + Send + Sync>> {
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

fn is_root() -> bool {
    #[cfg(unix)]
    {
        unsafe { libc::geteuid() == 0 }
    }
    #[cfg(not(unix))]
    {
        false
    }
}

fn install_command(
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

struct InstallOptions<'a> {
    cloud_url: Option<&'a str>,
    cloud_mqtt: Option<&'a str>,
    seed_config: Option<&'a Path>,
    no_tui: bool,
    yes: bool,
}

fn install_command_at(
    data_dir: &Path,
    bin_dir: &Path,
    options: &InstallOptions<'_>,
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    install_command_at_inner(data_dir, bin_dir, options, stdout, stderr)
}

fn install_command_at_inner(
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

struct EnvPathGuard(Option<std::ffi::OsString>);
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

fn set_env_path(path: Option<&Path>) -> EnvPathGuard {
    let old = std::env::var_os("RUANGKIT_ENV_PATH");
    if let Some(path) = path {
        unsafe { std::env::set_var("RUANGKIT_ENV_PATH", path) };
    }
    EnvPathGuard(old)
}

fn env_command(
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
                    return Err("invalid env arguments".into());
                };
                env_path = Some(PathBuf::from(path));
                i += 2;
            }
            value if value.starts_with("--env=") => {
                env_path = Some(PathBuf::from(&value[6..]));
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
            if words.len() != 2 { writeln!(stderr, "Usage: ruangkit-core env get [--env .env] [--reveal] KEY")?; return Err("invalid env get arguments".into()); }
            let key = words[1].trim(); let value = get(key);
            let secret = ENV_SPECS.iter().any(|(name, secret)| *name == key && *secret);
            writeln!(stdout, "{}", if secret && !reveal { mask_secret(&value) } else { value })?;
        }
        "list" | "show" => {
            writeln!(stdout, "# File: {} (exists={})", default_env_path().display(), default_env_path().exists())?;
            for (key, secret) in ENV_SPECS { let value = get(key); writeln!(stdout, "  {key:<24} = {}", if *secret && !reveal { mask_secret(&value) } else { value })?; }
        }
        "set" => {
            if words.len() < 2 { writeln!(stderr, "Usage: ruangkit-core env set [--env .env] KEY=VALUE ...")?; return Err("invalid env set arguments".into()); }
            let mut updates = Vec::new();
            for pair in &words[1..] {
                let Some((key, value)) = pair.split_once('=') else { writeln!(stderr, "Expected KEY=VALUE")?; return Err("invalid env pair".into()); };
                if !valid_env_key(key) || value.contains(['\n', '\r', '\0']) { writeln!(stderr, "Invalid environment key or value")?; return Err("invalid env pair".into()); }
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
        _ => { writeln!(stderr, "unknown env subcommand: {action}")?; return Err("unknown env command".into()); }
    }
    Ok(())
}

fn valid_env_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 64
        && key
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}
fn mask_secret(value: &str) -> String {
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
fn generate_auth_token() -> Result<String, std::io::Error> {
    use rand::{rngs::OsRng, RngCore};
    let mut bytes = [0u8; 24];
    OsRng
        .try_fill_bytes(&mut bytes)
        .map_err(std::io::Error::other)?;
    Ok(format!(
        "rkc_{}",
        bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
    ))
}

fn setup_command(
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
                    return Err("invalid setup arguments".into());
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
                    return Err("--config requires a path".into());
                }
                i += 2;
            }
            value => {
                writeln!(stderr, "Unknown setup argument: {value}")?;
                return Err("invalid setup arguments".into());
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

async fn serve() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    serve_until(tokio::signal::ctrl_c()).await
}

async fn serve_until(
    shutdown: impl std::future::Future<Output = Result<(), std::io::Error>> + Send + 'static,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let config = CoreConfig::from_env().map_err(std::io::Error::other)?;
    let addr: SocketAddr = format!("{}:{}", config.bind_host, config.port).parse()?;
    let app = ruangkit_core::router(config).await?;
    match (
        std::env::var("CORE_TLS_CERT").ok(),
        std::env::var("CORE_TLS_KEY").ok(),
    ) {
        (Some(cert), Some(key)) => {
            let tls = axum_server::tls_rustls::RustlsConfig::from_pem_file(cert, key).await?;
            let handle = axum_server::Handle::new();
            let shutdown_handle = handle.clone();
            tokio::spawn(async move {
                if shutdown.await.is_ok() {
                    shutdown_handle.graceful_shutdown(Some(std::time::Duration::from_secs(15)));
                }
            });
            axum_server::bind_rustls(addr, tls)
                .handle(handle)
                .serve(app.into_make_service_with_connect_info::<SocketAddr>())
                .await?;
        }
        (None, None) => {
            let listener = tokio::net::TcpListener::bind(addr).await?;
            axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = shutdown.await;
            })
            .await?;
        }
        _ => return Err("CORE_TLS_CERT and CORE_TLS_KEY must be configured together".into()),
    }
    Ok(())
}

#[cfg(windows)]
fn run_windows_service_dispatcher() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    windows_service::service_dispatcher::start("RuangKitCore", ffi_service_main)?;
    Ok(())
}

#[cfg(windows)]
windows_service::define_windows_service!(ffi_service_main, windows_service_main);

#[cfg(windows)]
fn windows_service_main(_arguments: Vec<std::ffi::OsString>) {
    use std::sync::mpsc;
    use windows_service::service::{
        ServiceControl, ServiceControlAccept, ServiceExitCode, ServiceState, ServiceStatus,
        ServiceType,
    };
    use windows_service::service_control_handler::ServiceControlHandlerResult;

    let (stop_tx, stop_rx) = mpsc::channel();
    let status_handle =
        match windows_service::service_control_handler::register("RuangKitCore", move |control| {
            match control {
                ServiceControl::Stop | ServiceControl::Shutdown => {
                    let _ = stop_tx.send(());
                    ServiceControlHandlerResult::NoError
                }
                ServiceControl::Interrogate => ServiceControlHandlerResult::NoError,
                _ => ServiceControlHandlerResult::NotImplemented,
            }
        }) {
            Ok(handle) => handle,
            Err(_) => return,
        };
    let set_status = |state, accepts| {
        status_handle.set_service_status(ServiceStatus {
            service_type: ServiceType::OWN_PROCESS,
            current_state: state,
            controls_accepted: accepts,
            exit_code: ServiceExitCode::Win32(0),
            checkpoint: 0,
            wait_hint: std::time::Duration::from_secs(15),
            process_id: None,
        })
    };
    if set_status(
        ServiceState::Running,
        ServiceControlAccept::STOP | ServiceControlAccept::SHUTDOWN,
    )
    .is_err()
    {
        return;
    }
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(_) => {
            let _ = set_status(ServiceState::Stopped, ServiceControlAccept::empty());
            return;
        }
    };
    let result = runtime.block_on(serve_until(async move {
        tokio::task::spawn_blocking(move || stop_rx.recv())
            .await
            .map_err(std::io::Error::other)?
            .map_err(std::io::Error::other)?;
        Ok(())
    }));
    let exit_code = if result.is_ok() { 0 } else { 1 };
    let _ = status_handle.set_service_status(ServiceStatus {
        service_type: ServiceType::OWN_PROCESS,
        current_state: ServiceState::Stopped,
        controls_accepted: ServiceControlAccept::empty(),
        exit_code: ServiceExitCode::Win32(exit_code),
        checkpoint: 0,
        wait_hint: std::time::Duration::default(),
        process_id: None,
    });
}

fn tui_command() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    use crossterm::{
        event::{self, Event, KeyCode},
        execute,
        terminal::{disable_raw_mode, enable_raw_mode, EnterAlternateScreen, LeaveAlternateScreen},
    };
    use ratatui::{
        backend::CrosstermBackend,
        widgets::{Block, Borders, Paragraph},
        Terminal,
    };
    use std::io::{self, stdout, Write};
    let config = CoreConfig::from_env().map_err(std::io::Error::other)?;
    let mut dashboard = dashboard_lines(&config)?;
    enable_raw_mode()?;
    let mut out = stdout();
    execute!(out, EnterAlternateScreen)?;
    let mut terminal = Terminal::new(CrosstermBackend::new(out))?;
    let result = (|| -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        loop {
            terminal.draw(|frame| {
                frame.render_widget(
                    Paragraph::new(dashboard.join("\n")).block(
                        Block::default()
                            .title("RuangKitCore Dashboard")
                            .borders(Borders::ALL),
                    ),
                    frame.area(),
                );
            })?;
            if let Event::Key(key) = event::read()? {
                match key.code {
                    KeyCode::Char('q') | KeyCode::Esc => break,
                    KeyCode::Char('r') => dashboard = dashboard_lines(&config)?,
                    _ => {}
                }
            }
        }
        Ok(())
    })();
    let restore =
        disable_raw_mode().and_then(|_| execute!(terminal.backend_mut(), LeaveAlternateScreen));
    let _ = io::stdout().flush();
    result?;
    restore?;
    Ok(())
}

fn dashboard_lines(
    config: &CoreConfig,
) -> Result<Vec<String>, Box<dyn std::error::Error + Send + Sync>> {
    let secrets = ruangkit_core::secret_store::SecretStore::from_environment(
        config.db_path == std::path::Path::new(":memory:"),
    )
    .map_err(std::io::Error::other)?;
    let db = ruangkit_core::persistence::open_with_secrets(&config.db_path, &secrets)?;
    let count = |table: &str| -> i64 {
        let sql = format!("SELECT COUNT(*) FROM {table}");
        db.query_row(&sql, [], |row| row.get(0)).unwrap_or(0)
    };
    Ok(vec![
        format!("{} · v{} · ready", config.name, env!("CARGO_PKG_VERSION")),
        format!("HTTP bind: {}:{}", config.bind_host, config.port),
        format!("SQLite: {}", config.db_path.display()),
        format!("Tuya cloud devices: {}", count("tuya_cloud_devices")),
        format!("Tuya local devices: {}", count("tuya_local_devices")),
        format!("Zigbee devices: {}", count("zigbee_devices")),
        format!("Recent Core logs: {}", count("core_logs")),
        "Press r to refresh · q or Esc to quit".into(),
    ])
}

#[cfg(test)]
struct RestoreEnv(Vec<(&'static str, Option<std::ffi::OsString>)>);

#[cfg(test)]
impl RestoreEnv {
    fn capture(keys: &[&'static str]) -> Self {
        Self(
            keys.iter()
                .map(|key| (*key, std::env::var_os(key)))
                .collect(),
        )
    }
}

#[cfg(test)]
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

#[cfg(test)]
mod cli_tests {
    use super::*;
    use std::sync::Mutex;

    static ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn clap_preserves_env_service_and_setup_argument_forms() {
        assert!(Cli::try_parse_from([
            "ruangkit-core",
            "env",
            "get",
            "--reveal",
            "CORE_AUTH_TOKEN"
        ])
        .is_ok());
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
        let _lock = ENV_LOCK.lock().unwrap();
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
        let _lock = ENV_LOCK.lock().unwrap();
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
        let _lock = ENV_LOCK.lock().unwrap();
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
}
