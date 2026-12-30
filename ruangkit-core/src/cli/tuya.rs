//! Tuya Cloud seed + Tuya Local control CLI operations through the local Core API.

use super::args::{credential_from, wants_help, CliResult, ParsedArgs};
use super::standalone::{api_request, expect_success};
use super::usage;
use serde_json::{json, Value};
use std::io::Write;

fn print_tuya_help(out: &mut dyn Write) -> CliResult<()> {
    writeln!(
        out,
        "RuangKitCore Tuya CLI (requires a running local Core):\n\
  tuya status\n\
  tuya cloud-sync\n\
  tuya discover [--subnet CIDR]\n\
  tuya connect <deviceId> --ip <LAN_IP> [--version 3.3|3.4|3.5|auto] [--local-key-file PATH] [--name NAME]\n\
  tuya dps <deviceId> <dpIndex> <json-value>\n\
  tuya disconnect <deviceId>\n\
If --local-key-file is omitted, Core uses the encrypted local_key saved from `tuya cloud-sync`.\n\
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
        "status" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("tuya status", 0)?;
            let (status, value) = api_request("GET", "/api/v1/state", None).await?;
            if !(200..300).contains(&status) {
                let detail = value
                    .get("detail")
                    .and_then(Value::as_str)
                    .or_else(|| value.get("error").and_then(Value::as_str))
                    .unwrap_or("Core API request failed");
                return Err(format!("HTTP {status}: {detail}").into());
            }
            let summary = json!({
                "coreId": value.get("coreId").cloned().unwrap_or(Value::Null),
                "tuyaCloudStatus": value.get("tuyaCloudStatus").cloned().unwrap_or(Value::Null),
                "tuyaCloudDevices": value.get("tuyaCloudDevices").cloned().unwrap_or(json!([])),
                "tuyaLocalDevices": value.get("tuyaLocalDevices").cloned().unwrap_or(json!([])),
            });
            writeln!(stdout, "{}", serde_json::to_string_pretty(&summary)?)?;
            Ok(())
        }
        "cloud-sync" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("tuya cloud-sync", 0)?;
            expect_success("POST", "/api/v1/tuya/cloud/sync", Some(json!({})), stdout).await
        }
        "discover" => {
            let parsed = ParsedArgs::parse(rest, &["--subnet"], &[])?;
            parsed.require_positionals("tuya discover", 0)?;
            let body = match parsed.value("--subnet") {
                Some(subnet) => json!({ "subnet": subnet }),
                None => json!({}),
            };
            expect_success("POST", "/api/v1/tuya/discover", Some(body), stdout).await
        }
        "connect" => {
            let parsed = ParsedArgs::parse(
                rest,
                &["--ip", "--version", "--local-key-file", "--name"],
                &[],
            )?;
            let positionals = parsed.require_positionals("tuya connect", 1)?;
            let device_id = &positionals[0];
            validate_tuya_id(device_id)?;
            let Some(ip) = parsed.value("--ip") else {
                return usage("tuya connect requires --ip <LAN_IP>");
            };
            let version = parse_tuya_version_arg(parsed.value("--version").unwrap_or("auto"))?;
            let mut body = json!({
                "deviceId": device_id,
                "ip": ip,
                "version": version,
            });
            if let Some(name) = parsed.value("--name") {
                body["name"] = Value::String(name.to_owned());
            }
            if let Some(local_key) = credential_from(&parsed, "--local-key-file", "TUYA_LOCAL_KEY")?
            {
                body["localKey"] = Value::String(local_key);
            }
            expect_success("POST", "/api/v1/tuya/connect", Some(body), stdout).await
        }
        "dps" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            let positionals = parsed.require_positionals("tuya dps", 3)?;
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
            let body = json!({
                "deviceId": device_id,
                "dpIndex": dp_index,
                "value": value,
            });
            expect_success("POST", "/api/v1/tuya/dps", Some(body), stdout).await
        }
        "disconnect" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            let positionals = parsed.require_positionals("tuya disconnect", 1)?;
            let device_id = &positionals[0];
            validate_tuya_id(device_id)?;
            expect_success(
                "DELETE",
                &format!("/api/v1/tuya/devices/{device_id}"),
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
