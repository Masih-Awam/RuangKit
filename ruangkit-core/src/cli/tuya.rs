//! Tuya Local and Tuya Cloud CLI operations through the local Core API.
//! Local and Cloud commands are independent; legacy aliases are preserved.

use super::args::{credential_from, wants_help, CliResult, ParsedArgs};
use super::standalone::{api_request, expect_success};
use super::usage;
use serde_json::{json, Value};
use std::io::Write;
use std::time::Duration;

fn print_tuya_help(out: &mut dyn Write) -> CliResult<()> {
    writeln!(
        out,
        "RuangKitCore Tuya CLI (requires a running local Core; Local and Cloud are independent):\n\
  tuya local status | diagnostics\n\
  tuya local discover [--subnet CIDR] [--interface IFACE] [--timeout-ms N] [--fast] [--force-scan] [--scan-subnet CIDR]\n\
  tuya local connect <deviceId> --ip <LAN_IP> [--version 3.3|3.4|3.5|auto] [--local-key-file PATH] [--import-cloud-key] [--name NAME] [--ir-profile PROFILE]\n\
  tuya local disconnect <deviceId>\n\
  tuya local dps <deviceId> <dpIndex> <json-value>\n\
  tuya local ir learn <canonicalDeviceId> --remote NAME --command NAME [--timeout SECONDS] [--overwrite]\n\
  tuya local ir list <canonicalDeviceId>\n\
  tuya local ir send <commandId> [--request-id ID]\n\
  tuya local ir delete <commandId>\n\
  tuya local ir operation <operationId> | cancel <operationId>\n\
  tuya cloud status | devices | diagnostics\n\
  tuya cloud configure --client-id ID [--client-secret-file PATH] [--region REGION] [--uid UID] [--disable]\n\
  tuya cloud sync\n\
  tuya cloud command <nativeId> <code> <json-value>\n\
Legacy aliases: tuya status, tuya cloud-sync, tuya discover, tuya connect, tuya dps, tuya disconnect.\n\
Local key: use --local-key-file (or TUYA_LOCAL_KEY) or explicit --import-cloud-key from already encrypted Cloud inventory; no implicit Cloud fallback.\n\
Cloud secret: use --client-secret-file or TUYA_CLIENT_SECRET; never a plaintext argument.\n\
All commands accept --env PATH (or RUANGKIT_ENV_PATH); JSON output is written to stdout."
    )?;
    Ok(())
}

pub(crate) fn validate_tuya_id(id: &str) -> CliResult<()> {
    if (4..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        Ok(())
    } else {
        usage(format!(
            "invalid Tuya device ID '{id}': expected 4-64 alphanumeric, '_' or '-' characters"
        ))
    }
}

pub(crate) fn parse_tuya_version_arg(raw: &str) -> CliResult<&'static str> {
    match raw.trim() {
        "3.3" => Ok("3.3"),
        "3.4" => Ok("3.4"),
        "3.5" => Ok("3.5"),
        "auto" | "AUTO" | "Auto" => Ok("auto"),
        other => usage(format!(
            "invalid --version '{other}': expected 3.3, 3.4, 3.5 or auto"
        )),
    }
}

fn validate_canonical(id: &str) -> CliResult<()> {
    if ruangkit_core::domain::valid_device_id(id) {
        Ok(())
    } else {
        usage(format!(
            "invalid canonical device ID '{id}': expected opaque d_<24 lowercase alphanumeric>"
        ))
    }
}

fn validate_ir_command_id(id: &str) -> CliResult<()> {
    if id.starts_with("irc_") && id.len() == 36 && id[4..].bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        usage(format!(
            "invalid IR command ID '{id}': expected opaque irc_ identifier"
        ))
    }
}

fn validate_ir_op_id(id: &str) -> CliResult<()> {
    if id.starts_with("iro_") && id.len() == 36 && id[4..].bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        usage(format!(
            "invalid IR operation ID '{id}': expected opaque iro_ identifier"
        ))
    }
}

fn validate_remote_id(id: &str) -> CliResult<()> {
    if id.starts_with("irr_") && id.len() == 36 && id[4..].bytes().all(|b| b.is_ascii_hexdigit()) {
        Ok(())
    } else {
        usage(format!(
            "invalid IR remote ID '{id}': expected opaque irr_ identifier"
        ))
    }
}

fn valid_command_id(id: &str) -> bool {
    id.len() == 36 && id.starts_with("cmd_") && id[4..].bytes().all(|b| b.is_ascii_hexdigit())
}

async fn get_json(path: &str, out: &mut dyn Write) -> CliResult<()> {
    let (status, value) = api_request("GET", path, None).await?;
    if !(200..300).contains(&status) {
        return Err(format!("HTTP {status}: {}", error_summary(&value)).into());
    }
    writeln!(out, "{}", serde_json::to_string_pretty(&value)?)?;
    Ok(())
}

fn error_summary(value: &Value) -> String {
    let detail = value
        .get("detail")
        .and_then(Value::as_str)
        .or_else(|| value.get("error").and_then(Value::as_str))
        .unwrap_or("Core API request failed");
    let code = value
        .get("errorCode")
        .and_then(Value::as_str)
        .filter(|code| !code.is_empty());
    let trace = value
        .get("traceId")
        .and_then(Value::as_str)
        .filter(|trace| !trace.is_empty() && *trace != "--------");
    let mut text = detail.to_owned();
    if let Some(code) = code {
        text = format!("{code}: {text}");
    }
    if let Some(trace) = trace {
        text = format!("{text} (traceId {trace})");
    }
    text
}

async fn post_json(method: &str, path: &str, body: Value, out: &mut dyn Write) -> CliResult<()> {
    let (status, value) = api_request(method, path, Some(body)).await?;
    if !(200..300).contains(&status) {
        return Err(format!("HTTP {status}: {}", error_summary(&value)).into());
    }
    writeln!(out, "{}", serde_json::to_string_pretty(&value)?)?;
    Ok(())
}

async fn discover_command(rest: &[String], stdout: &mut dyn Write) -> CliResult<()> {
    let parsed = ParsedArgs::parse(
        rest,
        &[
            "--subnet",
            "--interface",
            "--timeout-ms",
            "--scan-subnet",
            "--max-hosts",
            "--concurrency",
        ],
        &["--fast", "--force-scan"],
    )?;
    parsed.require_positionals("tuya local discover", 0)?;
    let mut body = json!({});
    if let Some(subnet) = parsed.value("--subnet") {
        body["subnet"] = json!(subnet);
    }
    if let Some(interface) = parsed.value("--interface") {
        body["interface"] = json!(interface);
    }
    if let Some(timeout) = parsed.value("--timeout-ms") {
        let value: u64 = timeout
            .parse()
            .map_err(|_| super::UsageError("invalid --timeout-ms".into()))?;
        body["timeoutMs"] = json!(value);
    }
    if parsed.has("--fast") {
        body["fast"] = json!(true);
    }
    if parsed.has("--force-scan") {
        body["forceScan"] = json!(true);
    }
    if let Some(subnet) = parsed.value("--scan-subnet") {
        body["scanSubnet"] = json!(subnet);
    }
    if let Some(value) = parsed.value("--max-hosts") {
        let value: u64 = value
            .parse()
            .map_err(|_| super::UsageError("invalid --max-hosts".into()))?;
        body["maxHosts"] = json!(value);
    }
    if let Some(value) = parsed.value("--concurrency") {
        let value: u64 = value
            .parse()
            .map_err(|_| super::UsageError("invalid --concurrency".into()))?;
        body["concurrency"] = json!(value);
    }
    post_json("POST", "/api/v1/tuya/local/discover", body, stdout).await
}

async fn connect_command(rest: &[String], stdout: &mut dyn Write) -> CliResult<()> {
    let parsed = ParsedArgs::parse(
        rest,
        &[
            "--ip",
            "--version",
            "--local-key-file",
            "--name",
            "--ir-profile",
            "--product-key",
            "--product-id",
            "--firmware",
            "--profile-id",
        ],
        &["--import-cloud-key"],
    )?;
    let positionals = parsed.require_positionals("tuya local connect", 1)?;
    let device_id = &positionals[0];
    validate_tuya_id(device_id)?;
    let Some(ip) = parsed.value("--ip") else {
        return usage("tuya connect requires --ip <LAN_IP>");
    };
    let version = parse_tuya_version_arg(parsed.value("--version").unwrap_or("auto"))?;
    let mut body = json!({"deviceId": device_id, "ip": ip, "version": version});
    if let Some(name) = parsed.value("--name") {
        body["name"] = json!(name);
    }
    if let Some(profile) = parsed.value("--ir-profile") {
        body["irProfile"] = json!(profile);
    }
    for flag in [
        "--product-key",
        "--product-id",
        "--firmware",
        "--profile-id",
    ] {
        if let Some(value) = parsed.value(flag) {
            let key = match flag {
                "--product-key" => "productKey",
                "--product-id" => "productId",
                "--firmware" => "firmware",
                _ => "profileId",
            };
            body[key] = json!(value);
        }
    }
    if parsed.has("--import-cloud-key") {
        body["importCloudKey"] = json!(true);
    }
    if let Some(local_key) = credential_from(&parsed, "--local-key-file", "TUYA_LOCAL_KEY")? {
        body["localKey"] = json!(local_key);
    }
    post_json("POST", "/api/v1/tuya/local/connect", body, stdout).await
}

async fn dps_command(rest: &[String], stdout: &mut dyn Write) -> CliResult<()> {
    let parsed = ParsedArgs::parse(rest, &[], &[])?;
    let positionals = parsed.require_positionals("tuya local dps", 3)?;
    let device_id = &positionals[0];
    validate_tuya_id(device_id)?;
    let dp_index: u32 = positionals[1]
        .parse()
        .ok()
        .filter(|index: &u32| *index > 0)
        .ok_or_else(|| {
            super::UsageError(format!(
                "invalid dpIndex '{}': expected a positive integer",
                positionals[1]
            ))
        })?;
    let value: Value = serde_json::from_str(&positionals[2]).map_err(|error| {
        super::UsageError(format!("invalid JSON value '{}': {error}", positionals[2]))
    })?;
    post_json(
        "POST",
        "/api/v1/tuya/local/dps",
        json!({"deviceId": device_id, "dpIndex": dp_index, "value": value}),
        stdout,
    )
    .await
}

async fn local_ir_command(rest: &[String], stdout: &mut dyn Write) -> CliResult<()> {
    let Some(action) = rest.first().map(String::as_str) else {
        return usage(
            "tuya local ir requires learn|list|send|delete|operation|cancel|remotes|codes",
        );
    };
    let args = &rest[1..];
    match action {
        "learn" => {
            let parsed = ParsedArgs::parse(
                args,
                &["--remote", "--command", "--timeout"],
                &["--overwrite"],
            )?;
            let positionals = parsed.require_positionals("tuya local ir learn", 1)?;
            let device_id = &positionals[0];
            validate_canonical(device_id)?;
            let Some(remote) = parsed.value("--remote") else {
                return usage("tuya local ir learn requires --remote NAME");
            };
            let Some(command) = parsed.value("--command") else {
                return usage("tuya local ir learn requires --command NAME");
            };
            let timeout = parsed
                .value("--timeout")
                .map(|value| {
                    value
                        .parse::<u64>()
                        .map_err(|_| super::UsageError("invalid --timeout".into()))
                })
                .transpose()?;
            if let Some(timeout) = timeout {
                if !(5..=120).contains(&timeout) {
                    return usage("--timeout must be within 5..120 seconds");
                }
            }
            let mut body = json!({"deviceId": device_id, "remote": remote, "command": command});
            if let Some(timeout) = timeout {
                body["timeoutSeconds"] = json!(timeout);
            }
            if parsed.has("--overwrite") {
                body["overwrite"] = json!(true);
            }
            let (status, value) =
                api_request("POST", "/api/v1/tuya/local/ir/learn", Some(body)).await?;
            if !(200..300).contains(&status) {
                return Err(format!("HTTP {status}: {}", error_summary(&value)).into());
            }
            let operation_id = value.get("id").and_then(Value::as_str).unwrap_or("");
            validate_ir_op_id(operation_id)?;
            writeln!(stdout, "IR learn accepted operation {operation_id}; polling until terminal (Ctrl-C only stops local polling; the daemon operation may continue until its deadline or bounded cleanup).")?;
            let deadline =
                tokio::time::Instant::now() + Duration::from_secs(timeout.unwrap_or(35) + 5);
            loop {
                let (get_status, operation) = api_request(
                    "GET",
                    &format!("/api/v1/tuya/local/ir/operations/{operation_id}"),
                    None,
                )
                .await?;
                if !(200..300).contains(&get_status) {
                    return Err(format!("HTTP {get_status}: {}", error_summary(&operation)).into());
                }
                let state = operation.get("state").and_then(Value::as_str).unwrap_or("");
                if matches!(
                    state,
                    "completed" | "failed" | "timed_out" | "cancelled" | "unknown"
                ) {
                    writeln!(stdout, "{}", serde_json::to_string_pretty(&operation)?)?;
                    return Ok(());
                }
                if tokio::time::Instant::now() >= deadline {
                    return Err("IR learn polling timed out; operation may still be active in Core; use `tuya local ir operation` or `cancel`".into());
                }
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        }
        "list" => {
            let parsed = ParsedArgs::parse(args, &[], &[])?;
            let positionals = parsed.require_positionals("tuya local ir list", 1)?;
            let device_id = &positionals[0];
            validate_canonical(device_id)?;
            let (status, remotes_value) = api_request(
                "GET",
                &format!("/api/v1/tuya/local/ir/remotes?deviceId={device_id}"),
                None,
            )
            .await?;
            if !(200..300).contains(&status) {
                return Err(format!("HTTP {status}: {}", error_summary(&remotes_value)).into());
            }
            let mut remotes = remotes_value
                .get("remotes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for remote in &mut remotes {
                if let Some(remote_id) = remote.get("id").and_then(Value::as_str) {
                    if let Ok((code_status, codes)) = api_request(
                        "GET",
                        &format!("/api/v1/tuya/local/ir/remotes/{remote_id}/codes"),
                        None,
                    )
                    .await
                    {
                        if (200..300).contains(&code_status) {
                            remote["codes"] =
                                codes.get("codes").cloned().unwrap_or_else(|| json!([]));
                        }
                    }
                }
            }
            writeln!(
                stdout,
                "{}",
                serde_json::to_string_pretty(&json!({"remotes": remotes}))?
            )?;
            Ok(())
        }
        "send" => {
            let parsed = ParsedArgs::parse(args, &["--request-id"], &[])?;
            let positionals = parsed.require_positionals("tuya local ir send", 1)?;
            let command_id = &positionals[0];
            validate_ir_command_id(command_id)?;
            let mut body = json!({});
            if let Some(request_id) = parsed.value("--request-id") {
                body["requestId"] = json!(request_id);
            }
            let (status, value) = api_request(
                "POST",
                &format!("/api/v1/tuya/local/ir/codes/{command_id}/send"),
                Some(body),
            )
            .await?;
            if !(200..300).contains(&status) {
                return Err(format!("HTTP {status}: {}", error_summary(&value)).into());
            }
            let journal_id = value.get("id").and_then(Value::as_str).unwrap_or("");
            if !valid_command_id(journal_id) {
                writeln!(stdout, "{}", serde_json::to_string_pretty(&value)?)?;
                return Ok(());
            }
            let deadline = tokio::time::Instant::now() + Duration::from_secs(35);
            loop {
                let (command_status, command) =
                    api_request("GET", &format!("/api/v1/commands/{journal_id}"), None).await?;
                if !(200..300).contains(&command_status) {
                    return Err(
                        format!("HTTP {command_status}: {}", error_summary(&command)).into(),
                    );
                }
                let state = command.get("status").and_then(Value::as_str).unwrap_or("");
                if matches!(state, "confirmed" | "failed" | "timeout" | "unknown") {
                    writeln!(stdout, "{}", serde_json::to_string_pretty(&command)?)?;
                    return Ok(());
                }
                if tokio::time::Instant::now() >= deadline {
                    writeln!(stdout, "{}", serde_json::to_string_pretty(&command)?)?;
                    return Err(
                        "IR command remains pending; canonical journal retained status above"
                            .into(),
                    );
                }
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
        }
        "delete" => {
            let parsed = ParsedArgs::parse(args, &[], &[])?;
            let positionals = parsed.require_positionals("tuya local ir delete", 1)?;
            let command_id = &positionals[0];
            validate_ir_command_id(command_id)?;
            post_json(
                "DELETE",
                &format!("/api/v1/tuya/local/ir/codes/{command_id}"),
                json!({}),
                stdout,
            )
            .await
        }
        "operation" => {
            let parsed = ParsedArgs::parse(args, &[], &[])?;
            let positionals = parsed.require_positionals("tuya local ir operation", 1)?;
            validate_ir_op_id(&positionals[0])?;
            get_json(
                &format!("/api/v1/tuya/local/ir/operations/{}", positionals[0]),
                stdout,
            )
            .await
        }
        "cancel" => {
            let parsed = ParsedArgs::parse(args, &[], &[])?;
            let positionals = parsed.require_positionals("tuya local ir cancel", 1)?;
            validate_ir_op_id(&positionals[0])?;
            let (status, value) = api_request(
                "DELETE",
                &format!("/api/v1/tuya/local/ir/operations/{}", positionals[0]),
                None,
            )
            .await?;
            if !(200..300).contains(&status) {
                return Err(format!("HTTP {status}: {}", error_summary(&value)).into());
            }
            writeln!(stdout, "{}", serde_json::to_string_pretty(&value)?)?;
            Ok(())
        }
        "remotes" | "codes" => {
            if action == "remotes" {
                match args.first().map(String::as_str) {
                    Some("list") => {
                        let parsed = ParsedArgs::parse(&args[1..], &[], &[])?;
                        let pos = parsed.require_positionals("tuya local ir remotes list", 1)?;
                        validate_canonical(&pos[0])?;
                        get_json(
                            &format!("/api/v1/tuya/local/ir/remotes?deviceId={}", pos[0]),
                            stdout,
                        )
                        .await
                    }
                    Some("create") => {
                        let parsed = ParsedArgs::parse(&args[1..], &["--name"], &[])?;
                        let pos = parsed.require_positionals("tuya local ir remotes create", 1)?;
                        validate_canonical(&pos[0])?;
                        let Some(name) = parsed.value("--name") else {
                            return usage("remotes create requires --name");
                        };
                        post_json(
                            "POST",
                            "/api/v1/tuya/local/ir/remotes",
                            json!({"deviceId": pos[0], "name": name}),
                            stdout,
                        )
                        .await
                    }
                    Some("rename") => {
                        let parsed = ParsedArgs::parse(&args[1..], &["--name"], &[])?;
                        let pos = parsed.require_positionals("tuya local ir remotes rename", 1)?;
                        validate_remote_id(&pos[0])?;
                        let Some(name) = parsed.value("--name") else {
                            return usage("remotes rename requires --name");
                        };
                        post_json(
                            "PATCH",
                            &format!("/api/v1/tuya/local/ir/remotes/{}", pos[0]),
                            json!({"name": name}),
                            stdout,
                        )
                        .await
                    }
                    Some("delete") => {
                        let parsed = ParsedArgs::parse(&args[1..], &[], &[])?;
                        let pos = parsed.require_positionals("tuya local ir remotes delete", 1)?;
                        validate_remote_id(&pos[0])?;
                        post_json(
                            "DELETE",
                            &format!("/api/v1/tuya/local/ir/remotes/{}", pos[0]),
                            json!({}),
                            stdout,
                        )
                        .await
                    }
                    _ => usage("tuya local ir remotes requires list|create|rename|delete"),
                }
            } else {
                match args.first().map(String::as_str) {
                    Some("list") => {
                        let parsed = ParsedArgs::parse(&args[1..], &[], &[])?;
                        let pos = parsed.require_positionals("tuya local ir codes list", 1)?;
                        validate_remote_id(&pos[0])?;
                        get_json(
                            &format!("/api/v1/tuya/local/ir/remotes/{}/codes", pos[0]),
                            stdout,
                        )
                        .await
                    }
                    Some("create") => {
                        let parsed = ParsedArgs::parse(
                            &args[1..],
                            &["--name", "--raw-file", "--head"],
                            &["--overwrite"],
                        )?;
                        let pos = parsed.require_positionals("tuya local ir codes create", 1)?;
                        validate_remote_id(&pos[0])?;
                        let Some(name) = parsed.value("--name") else {
                            return usage("codes create requires --name");
                        };
                        let raw = credential_from(&parsed, "--raw-file", "TUYA_IR_RAW_CODE")?
                            .ok_or_else(|| {
                                super::UsageError(
                                    "codes create requires --raw-file or TUYA_IR_RAW_CODE".into(),
                                )
                            })?;
                        let mut body = json!({"commandName": name, "rawCode": raw.trim()});
                        if let Some(head) = parsed.value("--head") {
                            body["head"] = json!(head);
                        }
                        if parsed.has("--overwrite") {
                            body["overwrite"] = json!(true);
                        }
                        post_json(
                            "POST",
                            &format!("/api/v1/tuya/local/ir/remotes/{}/codes", pos[0]),
                            body,
                            stdout,
                        )
                        .await
                    }
                    Some("rename") => {
                        let parsed = ParsedArgs::parse(&args[1..], &["--name"], &[])?;
                        let pos = parsed.require_positionals("tuya local ir codes rename", 1)?;
                        validate_ir_command_id(&pos[0])?;
                        let Some(name) = parsed.value("--name") else {
                            return usage("codes rename requires --name");
                        };
                        post_json(
                            "PATCH",
                            &format!("/api/v1/tuya/local/ir/codes/{}", pos[0]),
                            json!({"commandName": name}),
                            stdout,
                        )
                        .await
                    }
                    Some("delete") => {
                        let parsed = ParsedArgs::parse(&args[1..], &[], &[])?;
                        let pos = parsed.require_positionals("tuya local ir codes delete", 1)?;
                        validate_ir_command_id(&pos[0])?;
                        post_json(
                            "DELETE",
                            &format!("/api/v1/tuya/local/ir/codes/{}", pos[0]),
                            json!({}),
                            stdout,
                        )
                        .await
                    }
                    _ => usage("tuya local ir codes requires list|create|rename|delete"),
                }
            }
        }
        other => usage(format!("unknown tuya local ir subcommand: {other}")),
    }
}

async fn local_command(args: &[String], stdout: &mut dyn Write) -> CliResult<()> {
    let Some(action) = args.first().map(String::as_str) else {
        return usage("tuya local requires status|diagnostics|discover|connect|disconnect|dps|ir");
    };
    let rest = &args[1..];
    match action {
        "status" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("tuya local status", 0)?;
            get_json("/api/v1/tuya/local/status", stdout).await
        }
        "diagnostics" => {
            let parsed = ParsedArgs::parse(rest, &["--limit"], &[])?;
            parsed.require_positionals("tuya local diagnostics", 0)?;
            let mut path = "/api/v1/tuya/local/diagnostics".to_owned();
            if let Some(limit) = parsed.value("--limit") {
                path.push_str(&format!("?limit={limit}"));
            }
            get_json(&path, stdout).await
        }
        "discover" => discover_command(rest, stdout).await,
        "connect" => connect_command(rest, stdout).await,
        "dps" => dps_command(rest, stdout).await,
        "disconnect" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            let positionals = parsed.require_positionals("tuya local disconnect", 1)?;
            validate_tuya_id(&positionals[0])?;
            post_json(
                "DELETE",
                &format!("/api/v1/tuya/local/devices/{}", positionals[0]),
                json!({}),
                stdout,
            )
            .await
        }
        "ir" => local_ir_command(rest, stdout).await,
        other => usage(format!("unknown tuya local subcommand: {other}")),
    }
}

async fn cloud_command(args: &[String], stdout: &mut dyn Write) -> CliResult<()> {
    let Some(action) = args.first().map(String::as_str) else {
        return usage("tuya cloud requires status|configure|sync|devices|diagnostics|command");
    };
    let rest = &args[1..];
    match action {
        "status" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("tuya cloud status", 0)?;
            get_json("/api/v1/tuya/cloud/status", stdout).await
        }
        "devices" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("tuya cloud devices", 0)?;
            get_json("/api/v1/tuya/cloud/devices", stdout).await
        }
        "diagnostics" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("tuya cloud diagnostics", 0)?;
            get_json("/api/v1/tuya/cloud/diagnostics", stdout).await
        }
        "configure" => {
            let parsed = ParsedArgs::parse(
                rest,
                &["--client-id", "--client-secret-file", "--region", "--uid"],
                &["--disable"],
            )?;
            parsed.require_positionals("tuya cloud configure", 0)?;
            let Some(client_id) = parsed.value("--client-id") else {
                return usage("tuya cloud configure requires --client-id");
            };
            let secret = credential_from(&parsed, "--client-secret-file", "TUYA_CLIENT_SECRET")?
                .ok_or_else(|| super::UsageError("tuya cloud configure requires --client-secret-file or TUYA_CLIENT_SECRET (never plaintext arguments)".into()))?;
            let mut body = json!({
                "clientId": client_id,
                "clientSecret": secret,
                "region": parsed.value("--region").unwrap_or("sg"),
                "enabled": !parsed.has("--disable"),
            });
            if let Some(uid) = parsed.value("--uid") {
                body["uid"] = json!(uid);
            }
            post_json("POST", "/api/v1/tuya/cloud/configure", body, stdout).await
        }
        "sync" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("tuya cloud sync", 0)?;
            post_json("POST", "/api/v1/tuya/cloud/sync", json!({}), stdout).await
        }
        "command" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            let pos = parsed.require_positionals("tuya cloud command", 3)?;
            validate_tuya_id(&pos[0])?;
            let value: Value = serde_json::from_str(&pos[2]).map_err(|error| {
                super::UsageError(format!("invalid JSON value '{}': {error}", pos[2]))
            })?;
            post_json(
                "POST",
                "/api/v1/tuya/cloud/command",
                json!({"deviceId": pos[0], "commands": [{"code": pos[1], "value": value}]}),
                stdout,
            )
            .await
        }
        other => usage(format!("unknown tuya cloud subcommand: {other}")),
    }
}

pub(crate) async fn tuya_command(
    args: &[String],
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> CliResult<()> {
    let Some(action) = args.first().map(String::as_str) else {
        print_tuya_help(stderr)?;
        return usage("missing tuya subcommand");
    };
    if matches!(action, "help" | "--help" | "-h") || wants_help(args) {
        return print_tuya_help(stdout);
    }
    let rest = &args[1..];
    match action {
        "local" => local_command(rest, stdout).await,
        "cloud" => cloud_command(rest, stdout).await,
        "status" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("tuya status", 0)?;
            let (status, value) = api_request("GET", "/api/v1/state", None).await?;
            if !(200..300).contains(&status) {
                return Err(format!("HTTP {status}: {}", error_summary(&value)).into());
            }
            let summary = json!({
                "coreId": value.get("coreId").cloned().unwrap_or(Value::Null),
                "tuyaCloudStatus": value.get("tuyaCloudStatus").cloned().unwrap_or(Value::Null),
                "tuyaCloudDevices": value.get("tuyaCloudDevices").cloned().unwrap_or(json!([])),
                "tuyaLocalDevices": value.get("tuyaLocalDevices").cloned().or_else(|| value.get("tuyaDevices").cloned()).unwrap_or(json!([])),
            });
            writeln!(stdout, "{}", serde_json::to_string_pretty(&summary)?)?;
            Ok(())
        }
        "cloud-sync" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("tuya cloud-sync", 0)?;
            expect_success("POST", "/api/v1/tuya/cloud/sync", Some(json!({})), stdout).await
        }
        "discover" => discover_command(rest, stdout).await,
        "connect" => connect_command(rest, stdout).await,
        "dps" => dps_command(rest, stdout).await,
        "disconnect" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            let positionals = parsed.require_positionals("tuya disconnect", 1)?;
            validate_tuya_id(&positionals[0])?;
            expect_success(
                "DELETE",
                &format!("/api/v1/tuya/devices/{}", positionals[0]),
                None,
                stdout,
            )
            .await
        }
        other => {
            print_tuya_help(stderr)?;
            usage(format!("unknown tuya subcommand: {other}"))
        }
    }
}

#[cfg(test)]
#[path = "../../test/cli/tuya.rs"]
mod tests;
