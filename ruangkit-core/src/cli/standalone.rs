//! Standalone Core CLI operations that work without RuangKit Web:
//! device inventory/state/commands, integration configuration, scoped token
//! management, and public Core identity controls.

use ruangkit_core::config::CoreConfig;
use ruangkit_core::domain::{PrincipalScope, CONTRACT_SCHEMA_VERSION};
use ruangkit_core::northbound;
use ruangkit_core::registry;
use ruangkit_core::secret_store::SecretStore;
use secrecy::ExposeSecret;
use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

type CliResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

fn config() -> CliResult<CoreConfig> {
    CoreConfig::from_env()
        .map_err(std::io::Error::other)
        .map_err(Into::into)
}

fn open_local_db() -> CliResult<(CoreConfig, SecretStore, rusqlite::Connection, String)> {
    let config = config()?;
    let ephemeral = config.db_path == Path::new(":memory:");
    let secrets = SecretStore::from_environment(ephemeral).map_err(std::io::Error::other)?;
    let db = ruangkit_core::persistence::open_with_secrets(&config.db_path, &secrets)?;
    let core_id = registry::ensure_core_id(&db)?;
    Ok((config, secrets, db, core_id))
}

fn local_api_base(config: &CoreConfig) -> CliResult<String> {
    if let Ok(url) = std::env::var("CORE_LOCAL_URL") {
        if !url.trim().is_empty() {
            return Ok(url.trim_end_matches('/').to_owned());
        }
    }
    if std::env::var("CORE_TLS_CERT").is_ok() {
        return Err("CORE_TLS_CERT is configured: set CORE_LOCAL_URL to the HTTPS Core URL (with a trusted certificate).".into());
    }
    let host = match config.bind_host.as_str() {
        "0.0.0.0" | "::" | "[::]" => "127.0.0.1",
        other => other,
    };
    Ok(format!("http://{host}:{}", config.port))
}

async fn api_request(method: &str, path: &str, body: Option<Value>) -> CliResult<(u16, Value)> {
    let config = config()?;
    let base = local_api_base(&config)?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(std::io::Error::other)?;
    let url = format!("{base}{path}");
    let mut request = client
        .request(reqwest::Method::from_bytes(method.as_bytes())?, &url)
        .bearer_auth(config.token.expose_secret());
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request.send().await.map_err(|_| {
        std::io::Error::other(format!(
            "Could not reach the local Core API at {base}. Start it with `ruangkit-core serve`."
        ))
    })?;
    let status = response.status().as_u16();
    let value = response.json::<Value>().await.unwrap_or(Value::Null);
    Ok((status, value))
}

async fn expect_success(
    method: &str,
    path: &str,
    body: Option<Value>,
    out: &mut dyn Write,
) -> CliResult<()> {
    let (status, value) = api_request(method, path, body).await?;
    if !(200..300).contains(&status) {
        let detail = value
            .get("detail")
            .and_then(Value::as_str)
            .or_else(|| value.get("error").and_then(Value::as_str))
            .unwrap_or("Core API request failed");
        return Err(format!("HTTP {status}: {detail}").into());
    }
    writeln!(out, "{}", serde_json::to_string_pretty(&value)?)?;
    Ok(())
}

fn value_arg(args: &[String], flag: &str) -> Option<String> {
    args.windows(2)
        .find(|pair| pair[0] == flag)
        .map(|pair| pair[1].clone())
}

fn has_flag(args: &[String], flag: &str) -> bool {
    args.iter().any(|arg| arg == flag)
}

fn read_json_source(source: &str) -> CliResult<Value> {
    let text = if source == "-" {
        let mut buffer = String::new();
        std::io::stdin().read_to_string(&mut buffer)?;
        buffer
    } else {
        fs::read_to_string(source)?
    };
    Ok(serde_json::from_str(&text)?)
}

fn read_secret_file(path: &Path) -> CliResult<String> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(format!("{} must be a regular file (not a symlink)", path.display()).into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o077 != 0 {
            return Err(format!(
                "{} must not be readable by group/others (use chmod 600)",
                path.display()
            )
            .into());
        }
    }
    Ok(fs::read_to_string(path)?
        .trim_end_matches(['\r', '\n'])
        .to_owned())
}

fn credential_from(args: &[String], file_flag: &str, env_name: &str) -> CliResult<Option<String>> {
    if let Some(path) = value_arg(args, file_flag) {
        return Ok(Some(read_secret_file(Path::new(&path))?));
    }
    if let Ok(value) = std::env::var(env_name) {
        if !value.is_empty() {
            return Ok(Some(value));
        }
    }
    Ok(None)
}

pub(crate) async fn devices_command(
    args: &[String],
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> CliResult<()> {
    let Some(action) = args.first().map(String::as_str) else {
        writeln!(stderr, "Usage: ruangkit-core devices <list|get|state|command|remove|restore|profile|register-generic>")?;
        return Err("missing devices subcommand".into());
    };
    match action {
        "help" | "--help" | "-h" => {
            writeln!(stdout, "RuangKitCore standalone device CLI (requires a running local Core):\n  devices list [--adapter A] [--type T] [--availability V] [--limit N] [--cursor C]\n  devices get <deviceId>\n  devices state <deviceId>\n  devices command <deviceId> <capability> <json-value> [--endpoint E] [--request-id ID]\n  devices remove <deviceId>\n  devices restore <deviceId>\n  devices profile <deviceId> <profile.json|->\n  devices register-generic <config.json|->")?;
        }
        "list" => {
            let allowed = [
                "--adapter",
                "--type",
                "--availability",
                "--limit",
                "--cursor",
            ];
            let mut query = Vec::new();
            let mut index = 1;
            while index < args.len() {
                let flag = args[index].as_str();
                if !allowed.contains(&flag) || args.get(index + 1).is_none() {
                    return Err(
                        format!("unsupported or incomplete devices list flag: {flag}").into(),
                    );
                }
                let value = &args[index + 1];
                if value.len() > 64
                    || !value
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
                {
                    return Err("invalid filter value".into());
                }
                query.push(format!("{}={}", flag.trim_start_matches("--"), value));
                index += 2;
            }
            let path = if query.is_empty() {
                "/api/v1/devices".to_owned()
            } else {
                format!("/api/v1/devices?{}", query.join("&"))
            };
            expect_success("GET", &path, None, stdout).await?;
        }
        "get" => {
            let id = args.get(1).ok_or("deviceId is required")?;
            expect_success("GET", &format!("/api/v1/devices/{id}"), None, stdout).await?;
        }
        "state" => {
            let id = args.get(1).ok_or("deviceId is required")?;
            expect_success("GET", &format!("/api/v1/devices/{id}/state"), None, stdout).await?;
        }
        "command" => {
            let id = args.get(1).ok_or("deviceId is required")?;
            let capability = args.get(2).ok_or("capability is required")?;
            let raw = args.get(3).ok_or("JSON value is required")?;
            let value: Value = serde_json::from_str(raw)?;
            let request_id = value_arg(args, "--request-id")
                .unwrap_or_else(|| format!("cli-{}", uuid::Uuid::new_v4().simple()));
            let endpoint = value_arg(args, "--endpoint");
            let body = json!({
                "requestId": request_id,
                "capability": capability,
                "value": value,
                "endpoint": endpoint,
            });
            expect_success(
                "POST",
                &format!("/api/v1/devices/{id}/command"),
                Some(body),
                stdout,
            )
            .await?;
        }
        "remove" => {
            let id = args.get(1).ok_or("deviceId is required")?;
            expect_success("DELETE", &format!("/api/v1/devices/{id}"), None, stdout).await?;
        }
        "restore" => {
            let id = args.get(1).ok_or("deviceId is required")?;
            expect_success(
                "POST",
                &format!("/api/v1/admin/devices/{id}/restore"),
                Some(json!({})),
                stdout,
            )
            .await?;
        }
        "profile" => {
            let id = args.get(1).ok_or("deviceId is required")?;
            let source = args.get(2).ok_or("profile path or '-' is required")?;
            let profile = read_json_source(source)?;
            expect_success(
                "PUT",
                &format!("/api/v1/admin/devices/{id}/profile"),
                Some(profile),
                stdout,
            )
            .await?;
        }
        "register-generic" => {
            let source = args.get(1).ok_or("config path or '-' is required")?;
            let body = read_json_source(source)?;
            expect_success(
                "POST",
                "/api/v1/admin/devices/generic-mqtt",
                Some(body),
                stdout,
            )
            .await?;
        }
        other => return Err(format!("unknown devices subcommand: {other}").into()),
    }
    Ok(())
}

pub(crate) fn integration_command(
    args: &[String],
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> CliResult<()> {
    let Some(action) = args.first().map(String::as_str) else {
        writeln!(
            stderr,
            "Usage: ruangkit-core integration <status|configure-mqtt|configure-ha>"
        )?;
        return Err("missing integration subcommand".into());
    };
    match action {
        "help" | "--help" | "-h" => {
            writeln!(stdout, "RuangKitCore standalone integration CLI:\n  integration status [--json]\n  integration configure-mqtt --url URL [--topic-root ROOT] [--username-file PATH] [--password-file PATH] [--enable|--disable]\n  integration configure-ha [--enable|--disable] [--prefix PREFIX] [--status-topic TOPIC] [--export-zigbee true|false]\nEnvironment alternatives for credentials (never pass secrets as arguments): NORTHBOUND_MQTT_USERNAME, NORTHBOUND_MQTT_PASSWORD")?;
        }
        "status" => {
            let (_config, secrets, db, core_id) = open_local_db()?;
            let status =
                northbound::integration_status(&db, &secrets, &core_id, &Default::default());
            writeln!(stdout, "{}", serde_json::to_string_pretty(&status)?)?;
        }
        "configure-mqtt" => {
            let url = value_arg(args, "--url");
            let topic_root = value_arg(args, "--topic-root");
            let username = credential_from(args, "--username-file", "NORTHBOUND_MQTT_USERNAME")?;
            let password = credential_from(args, "--password-file", "NORTHBOUND_MQTT_PASSWORD")?;
            let enabled = if has_flag(args, "--enable") {
                Some(true)
            } else if has_flag(args, "--disable") {
                Some(false)
            } else {
                None
            };
            let (_config, secrets, db, core_id) = open_local_db()?;
            let update = northbound::MqttConfigUpdate {
                enabled,
                url,
                username,
                password,
                topic_root,
            };
            northbound::save_mqtt_config(&db, &secrets, &update).map_err(std::io::Error::other)?;
            let status =
                northbound::integration_status(&db, &secrets, &core_id, &Default::default());
            writeln!(stdout, "{}", serde_json::to_string_pretty(&status)?)?;
            writeln!(
                stdout,
                "Saved; restart the Core service if it is already running."
            )?;
        }
        "configure-ha" => {
            let mut update = serde_json::Map::new();
            if has_flag(args, "--enable") {
                update.insert("enabled".into(), Value::Bool(true));
            }
            if has_flag(args, "--disable") {
                update.insert("enabled".into(), Value::Bool(false));
            }
            if let Some(prefix) = value_arg(args, "--prefix") {
                update.insert("discoveryPrefix".into(), Value::String(prefix));
            }
            if let Some(topic) = value_arg(args, "--status-topic") {
                update.insert("statusTopic".into(), Value::String(topic));
            }
            if let Some(value) = value_arg(args, "--export-zigbee") {
                let parsed = match value.as_str() {
                    "true" | "1" | "yes" => true,
                    "false" | "0" | "no" => false,
                    _ => return Err("--export-zigbee must be true or false".into()),
                };
                update.insert("exportZigbee".into(), Value::Bool(parsed));
            }
            let (_config, secrets, db, core_id) = open_local_db()?;
            let config = northbound::update_ha_config(&db, &Value::Object(update))
                .map_err(std::io::Error::other)?;
            if config.enabled {
                let mqtt =
                    northbound::load_mqtt_config(&db, &secrets).map_err(std::io::Error::other)?;
                if !mqtt.enabled || mqtt.url.is_empty() {
                    return Err("enable the northbound MQTT integration before enabling Home Assistant discovery export".into());
                }
            }
            let status =
                northbound::integration_status(&db, &secrets, &core_id, &Default::default());
            writeln!(stdout, "{}", serde_json::to_string_pretty(&status)?)?;
            writeln!(
                stdout,
                "Saved; restart the Core service if it is already running."
            )?;
        }
        other => return Err(format!("unknown integration subcommand: {other}").into()),
    }
    Ok(())
}

pub(crate) fn tokens_command(
    args: &[String],
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> CliResult<()> {
    let Some(action) = args.first().map(String::as_str) else {
        writeln!(stderr, "Usage: ruangkit-core tokens <create|list|revoke>")?;
        return Err("missing tokens subcommand".into());
    };
    match action {
        "help" | "--help" | "-h" => {
            writeln!(stdout, "RuangKitCore scoped local token CLI:\n  tokens create --name NAME --scope read|control|admin --output FILE\n  tokens list\n  tokens revoke <tokenId>\nThe secret value is written only to the 0600 output file, never printed.")?;
        }
        "create" => {
            let name = value_arg(args, "--name").ok_or("--name is required")?;
            let scope_text = value_arg(args, "--scope").ok_or("--scope is required")?;
            let scope = PrincipalScope::parse(&scope_text)
                .ok_or("--scope must be read, control or admin")?;
            let output = PathBuf::from(value_arg(args, "--output").ok_or(
                "--output FILE is required (token values are never printed to the console)",
            )?);
            let (_config, _secrets, db, _core_id) = open_local_db()?;
            let issued = registry::issue_token(&db, &name, scope).map_err(std::io::Error::other)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                let mut options = fs::OpenOptions::new();
                options.write(true).create_new(true).mode(0o600);
                let mut file = options.open(&output)?;
                writeln!(file, "{}", issued.token)?;
            }
            #[cfg(not(unix))]
            {
                let mut file = fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&output)?;
                writeln!(file, "{}", issued.token)?;
            }
            writeln!(
                stdout,
                "Created token id={} scope={} (secret written to {} with private permissions)",
                issued.id,
                issued.scope.as_str(),
                output.display()
            )?;
        }
        "list" => {
            let (_config, _secrets, db, _core_id) = open_local_db()?;
            let tokens = registry::list_tokens(&db).map_err(std::io::Error::other)?;
            writeln!(
                stdout,
                "{}",
                serde_json::to_string_pretty(&json!({"tokens": tokens}))?
            )?;
        }
        "revoke" => {
            let id = args.get(1).ok_or("tokenId is required")?;
            let (_config, _secrets, db, _core_id) = open_local_db()?;
            if registry::revoke_token(&db, id).map_err(std::io::Error::other)? {
                writeln!(stdout, "Revoked token {id}")?;
            } else {
                return Err(format!("token not found or already revoked: {id}").into());
            }
        }
        other => return Err(format!("unknown tokens subcommand: {other}").into()),
    }
    Ok(())
}

pub(crate) fn identity_command(
    args: &[String],
    stdout: &mut dyn Write,
    _stderr: &mut dyn Write,
) -> CliResult<()> {
    let action = args.first().map(String::as_str).unwrap_or("show");
    match action {
        "help" | "--help" | "-h" => {
            writeln!(stdout, "RuangKitCore identity CLI:\n  identity show\n  identity regenerate --confirm\nCore ID is a persisted non-secret opaque identifier distinct from legacy coreKey. Restoring a backup/clone reuses the same Core ID; regenerate deliberately for a second instance and remove old broker retained topics manually.")?;
        }
        "show" => {
            let (_config, _secrets, _db, core_id) = open_local_db()?;
            writeln!(
                stdout,
                "{}",
                serde_json::to_string_pretty(
                    &json!({"schemaVersion": CONTRACT_SCHEMA_VERSION, "coreId": core_id})
                )?
            )?;
        }
        "regenerate" => {
            if !has_flag(args, "--confirm") {
                return Err("identity regenerate requires --confirm".into());
            }
            let (_config, _secrets, db, old_core_id) = open_local_db()?;
            let new_core_id = registry::regenerate_core_id(&db).map_err(std::io::Error::other)?;
            writeln!(
                stdout,
                "Regenerated Core ID: {} -> {} (old broker retained topics require manual cleanup; restart Core)",
                old_core_id, new_core_id
            )?;
        }
        other => return Err(format!("unknown identity subcommand: {other}").into()),
    }
    Ok(())
}

#[cfg(test)]
#[path = "../../test/cli/standalone.rs"]
mod tests;
