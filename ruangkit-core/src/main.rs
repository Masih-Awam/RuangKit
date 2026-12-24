use clap::{Parser, Subcommand};
use ruangkit_core::{config::CoreConfig, security};
use std::net::SocketAddr;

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
    Tui,
    Install,
    Setup,
    Service {
        action: String,
    },
    Addon {
        action: String,
        name: Option<String>,
    },
    Update {
        #[arg(long)]
        check: bool,
        #[arg(long)]
        url: Option<String>,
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
        action: Option<String>,
    },
    Version,
    Healthcheck,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let _ = tracing_subscriber::fmt().with_env_filter("info").try_init();
    let cli = Cli::parse();
    match cli.command.unwrap_or(Command::Serve) {
        Command::Serve => serve().await?,
        Command::Version => println!("ruangkit-core v{}", env!("CARGO_PKG_VERSION")),
        Command::Healthcheck => healthcheck().await?,
        Command::Env { action } => env_command(action.as_deref())?,
        Command::Tui => tui_command()?,
        Command::Install | Command::Setup => {
            println!("Installer setup uses the platform installer script.")
        }
        Command::Service { action } => {
            println!("{}", ruangkit_core::service::run_service_action(&action)?)
        }
        Command::Addon { action, name } => println!(
            "{}",
            ruangkit_core::service::run_addon_action(&action, name.as_deref().unwrap_or(""))?
        ),
        Command::Update { check, url } => update_command(check, url.as_deref()).await?,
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
    let response = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(2))
        .build()?
        .get(format!("http://{bind}:{port}/health"))
        .send()
        .await?;
    if response.status().is_success() {
        Ok(())
    } else {
        Err(format!("Core health endpoint returned {}", response.status()).into())
    }
}

fn env_command(action: Option<&str>) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    match action.unwrap_or("help") {
        "generate" => println!("{}", security::random_core_key()?),
        "get" => println!(
            "CORE_AUTH_TOKEN is configured: {}",
            !std::env::var("CORE_AUTH_TOKEN")
                .unwrap_or_default()
                .is_empty()
        ),
        _ => println!("Usage: ruangkit-core env <generate|get|help>"),
    }
    Ok(())
}

async fn serve() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let config = CoreConfig::from_env().map_err(std::io::Error::other)?;
    let addr: SocketAddr = format!("{}:{}", config.bind_host, config.port).parse()?;
    let app = ruangkit_core::router(config).await?;
    if let (Ok(cert), Ok(key)) = (
        std::env::var("CORE_TLS_CERT"),
        std::env::var("CORE_TLS_KEY"),
    ) {
        let tls = axum_server::tls_rustls::RustlsConfig::from_pem_file(cert, key).await?;
        axum_server::bind_rustls(addr, tls)
            .serve(app.into_make_service())
            .await?;
    } else {
        let listener = tokio::net::TcpListener::bind(addr).await?;
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await?;
    }
    Ok(())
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
