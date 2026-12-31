use clap::{Parser, Subcommand};
use ruangkit_core::config::CoreConfig;
use std::{
    io::{self},
    net::SocketAddr,
    path::PathBuf,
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
    /// Run the headless Core daemon (default when no command is given)
    Serve,
    #[command(name = "service-run", hide = true)]
    ServiceRun {
        #[arg(long)]
        env: Option<PathBuf>,
    },
    /// Open the interactive terminal dashboard
    Tui,
    /// Install the binary, data directory, .env and optional service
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
    /// Initialize local storage, .env, credentials and optional addons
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
    /// Manage the native Core service (install|start|stop|restart|status|uninstall)
    Service {
        action: String,
        #[arg(long)]
        env: Option<PathBuf>,
    },
    /// Manage optional Linux user services (list|install|start|stop|restart|update|uninstall)
    Addon {
        action: String,
        name: Option<String>,
        #[arg(long)]
        env: Option<PathBuf>,
    },
    /// Verify and apply signed self-updates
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
    /// Manage .env configuration (run `ruangkit-core env help`)
    Env {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
    /// Inspect and control devices through the local REST API (run `devices help`)
    Devices {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
    /// Configure northbound MQTT and Home Assistant export (run `integration help`)
    Integration {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
    /// Create, list and revoke scoped local API tokens (run `tokens help`)
    Tokens {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
    /// Show or regenerate the public Core ID (run `identity help`)
    Identity {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
    /// Inspect, sync, discover and control Tuya devices (run `tuya help`)
    Tuya {
        #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
        args: Vec<String>,
    },
    /// Print the Core version
    Version,
    /// Container health probe against the local /health endpoint
    Healthcheck,
}

mod cli;

pub(crate) use cli::env::env_command;
use cli::env::set_env_path;
use cli::maintenance::{healthcheck, update_command};
use cli::setup::install_command;
pub(crate) use cli::setup::setup_command;
use cli::standalone::{
    devices_command, extract_env_arg, identity_command, integration_command, tokens_command,
};
use cli::tui::tui_command;
use cli::tuya::tuya_command;

#[tokio::main]
async fn main() {
    ruangkit_core::ensure_rustls_crypto_provider();
    if let Err(error) = run().await {
        eprintln!("Error: {error}");
        let exit_code = if error.downcast_ref::<cli::UsageError>().is_some() {
            2
        } else {
            1
        };
        std::process::exit(exit_code);
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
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
        Command::Devices { args } => {
            let (env, args) = extract_env_arg(&args)?;
            let _guard = set_env_path(env.as_deref());
            devices_command(&args, &mut io::stdout(), &mut io::stderr()).await?;
        }
        Command::Integration { args } => {
            let (env, args) = extract_env_arg(&args)?;
            let _guard = set_env_path(env.as_deref());
            integration_command(&args, &mut io::stdout(), &mut io::stderr())?;
        }
        Command::Tokens { args } => {
            let (env, args) = extract_env_arg(&args)?;
            let _guard = set_env_path(env.as_deref());
            tokens_command(&args, &mut io::stdout(), &mut io::stderr())?;
        }
        Command::Identity { args } => {
            let (env, args) = extract_env_arg(&args)?;
            let _guard = set_env_path(env.as_deref());
            identity_command(&args, &mut io::stdout(), &mut io::stderr())?;
        }
        Command::Tuya { args } => {
            let (env, args) = extract_env_arg(&args)?;
            let _guard = set_env_path(env.as_deref());
            tuya_command(&args, &mut io::stdout(), &mut io::stderr()).await?;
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

async fn serve() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut terminate = signal(SignalKind::terminate())?;
        serve_until(async move {
            tokio::select! {
                result = tokio::signal::ctrl_c() => result,
                _ = terminate.recv() => Ok(()),
            }
        })
        .await
    }
    #[cfg(not(unix))]
    {
        serve_until(tokio::signal::ctrl_c()).await
    }
}

async fn serve_until(
    shutdown: impl std::future::Future<Output = Result<(), std::io::Error>> + Send + 'static,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let config = CoreConfig::from_env().map_err(std::io::Error::other)?;
    let addr: SocketAddr = format!("{}:{}", config.bind_host, config.port).parse()?;
    let state = ruangkit_core::build_state(config).await?;
    let app = ruangkit_core::api::router(state.clone());
    let serve_result = match (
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
                .await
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
            .await
        }
        _ => {
            state.shutdown_workers().await;
            return Err("CORE_TLS_CERT and CORE_TLS_KEY must be configured together".into());
        }
    };
    state.shutdown_workers().await;
    serve_result?;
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

#[cfg(test)]
#[path = "../test/main.rs"]
mod cli_tests;

#[cfg(test)]
pub(crate) static CLI_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
