use ruangkit_core::config::CoreConfig;

pub(crate) fn tui_command() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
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

pub(crate) fn dashboard_lines(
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
    let core_id = ruangkit_core::registry::ensure_core_id(&db)?;
    let status =
        ruangkit_core::northbound::integration_status(&db, &secrets, &core_id, &Default::default());
    let mqtt_status = status["northboundMqtt"]["status"]
        .as_str()
        .unwrap_or("unknown");
    let ha_status = status["homeAssistant"]["status"]
        .as_str()
        .unwrap_or("unknown");
    Ok(vec![
        format!("{} · v{} · ready", config.name, env!("CARGO_PKG_VERSION")),
        format!("Core ID: {core_id}"),
        format!("HTTP bind: {}:{}", config.bind_host, config.port),
        format!("SQLite: {}", config.db_path.display()),
        format!("Canonical devices: {}", count("devices")),
        format!(
            "Adapters: Tuya cloud {}, Tuya local {}, Zigbee {}, Generic MQTT {}",
            count("tuya_cloud_devices"),
            count("tuya_local_devices"),
            count("zigbee_devices"),
            count("generic_mqtt_devices")
        ),
        format!("Integrations: northbound MQTT={mqtt_status}, Home Assistant={ha_status}"),
        format!("Recent Core logs: {}", count("core_logs")),
        "Manage via CLI: ruangkit-core devices|integration|tokens|identity help".into(),
        "Press r to refresh · q or Esc to quit".into(),
    ])
}
