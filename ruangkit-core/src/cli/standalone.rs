//! Standalone Core CLI operations that work without RuangKit Web:
//! device inventory/state/commands, integration configuration, scoped token
//! management, and public Core identity controls.

pub(crate) use super::args::extract_env_arg;
use super::args::{
    credential_from, read_json_source, validate_command_id, validate_device_id, validate_token_id,
    wants_help, CliResult, ParsedArgs,
};
use super::usage;
use ruangkit_core::config::CoreConfig;
use ruangkit_core::domain::{self, PrincipalScope, CONTRACT_SCHEMA_VERSION};
use ruangkit_core::northbound;
use ruangkit_core::registry;
use ruangkit_core::secret_store::SecretStore;
use secrecy::ExposeSecret;
use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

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

pub(crate) async fn api_request(
    method: &str,
    path: &str,
    body: Option<Value>,
) -> CliResult<(u16, Value)> {
    let config = config()?;
    let base = local_api_base(&config)?;
    ruangkit_core::ensure_rustls_crypto_provider();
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

pub(crate) async fn expect_success(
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

fn print_devices_help(out: &mut dyn Write) -> CliResult<()> {
    writeln!(out, "RuangKitCore standalone device CLI (requires a running local Core):\n  devices adapters\n  devices capabilities\n  devices list [--adapter A] [--type T] [--availability online|offline|unknown|stale] [--limit 1-200] [--cursor DEVICE_ID]\n  devices get <deviceId>\n  devices state <deviceId>\n  devices command <deviceId> <capability> <json-value> [--endpoint E] [--request-id ID]\n  devices command-status <commandId>\n  devices remove <deviceId>\n  devices restore <deviceId>\n  devices profile <deviceId> <profile.json|->\n  devices register-generic <config.json|->\nAll standalone commands accept --env PATH (or RUANGKIT_ENV_PATH); JSON output is written to stdout.")?;
    Ok(())
}

fn print_integration_help(out: &mut dyn Write) -> CliResult<()> {
    writeln!(out, "RuangKitCore standalone integration CLI:\n  integration status\n  integration configure-mqtt --url URL [--topic-root ROOT] [--username-file PATH] [--password-file PATH] [--enable|--disable]\n  integration configure-ha [--enable|--disable] [--prefix PREFIX] [--status-topic TOPIC] [--export-zigbee true|false]\nEnvironment alternatives for credentials (never pass secrets as arguments): NORTHBOUND_MQTT_USERNAME, NORTHBOUND_MQTT_PASSWORD\nAll standalone commands accept --env PATH (or RUANGKIT_ENV_PATH); JSON output is written to stdout.")?;
    Ok(())
}

fn print_tokens_help(out: &mut dyn Write) -> CliResult<()> {
    writeln!(out, "RuangKitCore scoped local token CLI:\n  tokens create --name NAME --scope read|control|admin --output FILE\n  tokens list\n  tokens revoke <tokenId>\nThe secret value is written only to the 0600 output file, never printed.\nAll standalone commands accept --env PATH (or RUANGKIT_ENV_PATH).")?;
    Ok(())
}

fn print_identity_help(out: &mut dyn Write) -> CliResult<()> {
    writeln!(out, "RuangKitCore identity CLI:\n  identity show\n  identity regenerate --confirm\nCore ID is a persisted non-secret opaque identifier distinct from legacy coreKey. Restoring a backup/clone reuses the same Core ID; regenerate deliberately for a second instance and remove old broker retained topics manually.\nAll standalone commands accept --env PATH (or RUANGKIT_ENV_PATH).")?;
    Ok(())
}

pub(crate) async fn devices_command(
    args: &[String],
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> CliResult<()> {
    let Some(action) = args.first().map(String::as_str) else {
        print_devices_help(stderr)?;
        return usage("missing devices subcommand");
    };
    if matches!(action, "help" | "--help" | "-h") {
        return print_devices_help(stdout);
    }
    if wants_help(args) {
        return print_devices_help(stdout);
    }
    let rest = &args[1..];
    match action {
        "list" => {
            let parsed = ParsedArgs::parse(
                rest,
                &[
                    "--adapter",
                    "--type",
                    "--availability",
                    "--limit",
                    "--cursor",
                ],
                &[],
            )?;
            parsed.require_positionals("devices list", 0)?;
            let mut query = Vec::new();
            for flag in ["--adapter", "--type", "--availability", "--cursor"] {
                if let Some(value) = parsed.value(flag) {
                    match flag {
                        "--availability" => {
                            if !matches!(value, "online" | "offline" | "unknown" | "stale") {
                                return usage(
                                    "--availability must be online, offline, unknown or stale",
                                );
                            }
                        }
                        "--cursor" => validate_device_id(value)?,
                        _ => {
                            if value.len() > 64
                                || !value
                                    .bytes()
                                    .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
                            {
                                return usage(format!("invalid {flag} value"));
                            }
                        }
                    }
                    query.push(format!("{}={}", flag.trim_start_matches("--"), value));
                }
            }
            if let Some(limit) = parsed.value("--limit") {
                let valid = limit
                    .parse::<usize>()
                    .ok()
                    .is_some_and(|value| (1..=200).contains(&value));
                if !valid {
                    return usage("--limit must be an integer between 1 and 200");
                }
                query.push(format!("limit={limit}"));
            }
            let path = if query.is_empty() {
                "/api/v1/devices".to_owned()
            } else {
                format!("/api/v1/devices?{}", query.join("&"))
            };
            expect_success("GET", &path, None, stdout).await?;
        }
        "adapters" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("devices adapters", 0)?;
            expect_success("GET", "/api/v1/adapters", None, stdout).await?;
        }
        "capabilities" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("devices capabilities", 0)?;
            expect_success("GET", "/api/v1/capabilities", None, stdout).await?;
        }
        "get" | "state" | "remove" | "restore" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            let positionals = parsed.require_positionals(&format!("devices {action}"), 1)?;
            let id = &positionals[0];
            validate_device_id(id)?;
            match action {
                "get" => {
                    expect_success("GET", &format!("/api/v1/devices/{id}"), None, stdout).await?
                }
                "state" => {
                    expect_success("GET", &format!("/api/v1/devices/{id}/state"), None, stdout)
                        .await?
                }
                "remove" => {
                    expect_success("DELETE", &format!("/api/v1/devices/{id}"), None, stdout).await?
                }
                _ => {
                    expect_success(
                        "POST",
                        &format!("/api/v1/admin/devices/{id}/restore"),
                        Some(json!({})),
                        stdout,
                    )
                    .await?
                }
            }
        }
        "command" => {
            let parsed = ParsedArgs::parse(rest, &["--endpoint", "--request-id"], &[])?;
            let positionals = parsed.require_positionals("devices command", 3)?;
            let id = &positionals[0];
            validate_device_id(id)?;
            let capability = &positionals[1];
            if !domain::valid_capability_id(capability) {
                return usage(format!(
                    "invalid capability '{capability}': use lowercase letters, digits and underscores"
                ));
            }
            let value: Value = match serde_json::from_str(&positionals[2]) {
                Ok(value) => value,
                Err(error) => return usage(format!("invalid JSON value: {error}")),
            };
            let request_id = match parsed.value("--request-id") {
                Some(request_id) => request_id.to_owned(),
                None => format!("cli-{}", uuid::Uuid::new_v4().simple()),
            };
            if !domain::valid_request_id(&request_id) {
                return usage(
                    "--request-id must be 1-128 printable characters without quotes or backslashes",
                );
            }
            if let Some(endpoint) = parsed.value("--endpoint") {
                if !domain::valid_endpoint(endpoint) {
                    return usage(
                        "--endpoint must be up to 32 lowercase letters, digits or underscores",
                    );
                }
            }
            let body = json!({
                "requestId": request_id,
                "capability": capability,
                "value": value,
                "endpoint": parsed.value("--endpoint"),
            });
            expect_success(
                "POST",
                &format!("/api/v1/devices/{id}/command"),
                Some(body),
                stdout,
            )
            .await?;
        }
        "command-status" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            let positionals = parsed.require_positionals("devices command-status", 1)?;
            let id = &positionals[0];
            validate_command_id(id)?;
            expect_success("GET", &format!("/api/v1/commands/{id}"), None, stdout).await?;
        }
        "profile" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            let positionals = parsed.require_positionals("devices profile", 2)?;
            let id = &positionals[0];
            validate_device_id(id)?;
            let profile = read_json_source(&positionals[1])?;
            expect_success(
                "PUT",
                &format!("/api/v1/admin/devices/{id}/profile"),
                Some(profile),
                stdout,
            )
            .await?;
        }
        "register-generic" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            let positionals = parsed.require_positionals("devices register-generic", 1)?;
            let body = read_json_source(&positionals[0])?;
            expect_success(
                "POST",
                "/api/v1/admin/devices/generic-mqtt",
                Some(body),
                stdout,
            )
            .await?;
        }
        other => return usage(format!("unknown devices subcommand: {other}")),
    }
    Ok(())
}

pub(crate) fn integration_command(
    args: &[String],
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> CliResult<()> {
    let Some(action) = args.first().map(String::as_str) else {
        print_integration_help(stderr)?;
        return usage("missing integration subcommand");
    };
    if matches!(action, "help" | "--help" | "-h") || wants_help(args) {
        return print_integration_help(stdout);
    }
    let rest = &args[1..];
    match action {
        "status" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("integration status", 0)?;
            let (_config, secrets, db, core_id) = open_local_db()?;
            let status =
                northbound::integration_status(&db, &secrets, &core_id, &Default::default());
            writeln!(stdout, "{}", serde_json::to_string_pretty(&status)?)?;
        }
        "configure-mqtt" => {
            let parsed = ParsedArgs::parse(
                rest,
                &[
                    "--url",
                    "--topic-root",
                    "--username-file",
                    "--password-file",
                ],
                &["--enable", "--disable"],
            )?;
            parsed.require_positionals("integration configure-mqtt", 0)?;
            if parsed.has("--enable") && parsed.has("--disable") {
                return usage("--enable and --disable cannot be used together");
            }
            let url = parsed.value("--url").map(str::to_owned);
            let topic_root = parsed.value("--topic-root").map(str::to_owned);
            let username = credential_from(&parsed, "--username-file", "NORTHBOUND_MQTT_USERNAME")?;
            let password = credential_from(&parsed, "--password-file", "NORTHBOUND_MQTT_PASSWORD")?;
            let enabled = if parsed.has("--enable") {
                Some(true)
            } else if parsed.has("--disable") {
                Some(false)
            } else {
                None
            };
            if url.is_none()
                && topic_root.is_none()
                && username.is_none()
                && password.is_none()
                && enabled.is_none()
            {
                return usage(
                    "configure-mqtt requires at least one of --url, --topic-root, --enable, --disable, credentials",
                );
            }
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
                stderr,
                "Saved; restart the Core service if it is already running."
            )?;
        }
        "configure-ha" => {
            let parsed = ParsedArgs::parse(
                rest,
                &["--prefix", "--status-topic", "--export-zigbee"],
                &["--enable", "--disable"],
            )?;
            parsed.require_positionals("integration configure-ha", 0)?;
            if parsed.has("--enable") && parsed.has("--disable") {
                return usage("--enable and --disable cannot be used together");
            }
            let mut update = serde_json::Map::new();
            if parsed.has("--enable") {
                update.insert("enabled".into(), Value::Bool(true));
            }
            if parsed.has("--disable") {
                update.insert("enabled".into(), Value::Bool(false));
            }
            if let Some(prefix) = parsed.value("--prefix") {
                update.insert("discoveryPrefix".into(), Value::String(prefix.to_owned()));
            }
            if let Some(topic) = parsed.value("--status-topic") {
                update.insert("statusTopic".into(), Value::String(topic.to_owned()));
            }
            if let Some(value) = parsed.value("--export-zigbee") {
                let parsed_flag = match value {
                    "true" | "1" | "yes" => true,
                    "false" | "0" | "no" => false,
                    _ => return usage("--export-zigbee must be true or false"),
                };
                update.insert("exportZigbee".into(), Value::Bool(parsed_flag));
            }
            if update.is_empty() {
                return usage(
                    "configure-ha requires at least one of --enable, --disable, --prefix, --status-topic, --export-zigbee",
                );
            }
            let (_config, secrets, db, core_id) = open_local_db()?;
            if update.get("enabled") == Some(&Value::Bool(true)) {
                let mqtt =
                    northbound::load_mqtt_config(&db, &secrets).map_err(std::io::Error::other)?;
                if !mqtt.enabled || mqtt.url.is_empty() {
                    return Err("enable the northbound MQTT integration before enabling Home Assistant discovery export".into());
                }
            }
            northbound::update_ha_config(&db, &Value::Object(update))
                .map_err(std::io::Error::other)?;
            let status =
                northbound::integration_status(&db, &secrets, &core_id, &Default::default());
            writeln!(stdout, "{}", serde_json::to_string_pretty(&status)?)?;
            writeln!(
                stderr,
                "Saved; restart the Core service if it is already running."
            )?;
        }
        other => return usage(format!("unknown integration subcommand: {other}")),
    }
    Ok(())
}

fn open_private_output(path: &Path) -> CliResult<fs::File> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true).mode(0o600);
        Ok(options.open(path)?)
    }
    #[cfg(not(unix))]
    {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        Ok(options.open(path)?)
    }
}

pub(crate) fn tokens_command(
    args: &[String],
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> CliResult<()> {
    let Some(action) = args.first().map(String::as_str) else {
        print_tokens_help(stderr)?;
        return usage("missing tokens subcommand");
    };
    if matches!(action, "help" | "--help" | "-h") || wants_help(args) {
        return print_tokens_help(stdout);
    }
    let rest = &args[1..];
    match action {
        "create" => {
            let parsed = ParsedArgs::parse(rest, &["--name", "--scope", "--output"], &[])?;
            parsed.require_positionals("tokens create", 0)?;
            let Some(name) = parsed.value("--name") else {
                return usage("--name is required");
            };
            let Some(scope_text) = parsed.value("--scope") else {
                return usage("--scope is required");
            };
            let Some(scope) = PrincipalScope::parse(scope_text) else {
                return usage("--scope must be read, control or admin");
            };
            let Some(output_value) = parsed.value("--output") else {
                return usage(
                    "--output FILE is required (token values are never printed to the console)",
                );
            };
            let output = PathBuf::from(output_value);
            let (_config, _secrets, db, _core_id) = open_local_db()?;
            // Create the destination before issuing a secret so an existing or
            // unwritable path never leaves an unrecoverable token in the DB.
            let mut file = open_private_output(&output)?;
            let issued = match registry::issue_token(&db, name, scope) {
                Ok(issued) => issued,
                Err(error) => {
                    drop(file);
                    let _ = fs::remove_file(&output);
                    return Err(std::io::Error::other(error).into());
                }
            };
            if let Err(error) = writeln!(file, "{}", issued.token) {
                drop(file);
                let _ = fs::remove_file(&output);
                let _ = registry::revoke_token(&db, &issued.id);
                return Err(error.into());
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
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("tokens list", 0)?;
            let (_config, _secrets, db, _core_id) = open_local_db()?;
            let tokens = registry::list_tokens(&db).map_err(std::io::Error::other)?;
            writeln!(
                stdout,
                "{}",
                serde_json::to_string_pretty(&json!({"tokens": tokens}))?
            )?;
        }
        "revoke" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            let positionals = parsed.require_positionals("tokens revoke", 1)?;
            let id = &positionals[0];
            validate_token_id(id)?;
            let (_config, _secrets, db, _core_id) = open_local_db()?;
            if registry::revoke_token(&db, id).map_err(std::io::Error::other)? {
                writeln!(stdout, "Revoked token {id}")?;
            } else {
                return Err(format!("token not found or already revoked: {id}").into());
            }
        }
        other => return usage(format!("unknown tokens subcommand: {other}")),
    }
    Ok(())
}

pub(crate) fn identity_command(
    args: &[String],
    stdout: &mut dyn Write,
    _stderr: &mut dyn Write,
) -> CliResult<()> {
    let action = args.first().map(String::as_str).unwrap_or("show");
    if matches!(action, "help" | "--help" | "-h") || wants_help(args) {
        return print_identity_help(stdout);
    }
    let rest = if args.is_empty() { &[][..] } else { &args[1..] };
    match action {
        "show" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("identity show", 0)?;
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
            let parsed = ParsedArgs::parse(rest, &[], &["--confirm"])?;
            parsed.require_positionals("identity regenerate", 0)?;
            if !parsed.has("--confirm") {
                return usage("identity regenerate requires --confirm");
            }
            let (_config, _secrets, db, old_core_id) = open_local_db()?;
            let new_core_id = registry::regenerate_core_id(&db).map_err(std::io::Error::other)?;
            writeln!(
                stdout,
                "Regenerated Core ID: {} -> {} (old broker retained topics require manual cleanup; restart Core)",
                old_core_id, new_core_id
            )?;
        }
        other => return usage(format!("unknown identity subcommand: {other}")),
    }
    Ok(())
}

#[cfg(test)]
#[path = "../../test/cli/standalone.rs"]
mod tests;
