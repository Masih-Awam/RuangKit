use super::*;

pub(super) async fn cloud_command(args: &[String], stdout: &mut dyn Write) -> CliResult<()> {
    let Some(action) = args.first().map(String::as_str) else {
        return usage("tuya cloud requires status|configure|sync|refresh|verify|usage|devices|diagnostics|command");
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
        "usage" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            parsed.require_positionals("tuya cloud usage", 0)?;
            get_json("/api/v1/tuya/cloud/usage", stdout).await
        }
        "configure" => {
            let parsed = ParsedArgs::parse(
                rest,
                &[
                    "--client-id",
                    "--client-secret-file",
                    "--region",
                    "--uid",
                    "--daily-budget",
                    "--refresh-cooldown-seconds",
                ],
                &["--disable"],
            )?;
            parsed.require_positionals("tuya cloud configure", 0)?;
            let Some(client_id) = parsed.value("--client-id") else {
                return usage("tuya cloud configure requires --client-id");
            };
            let secret = credential_from(&parsed, "--client-secret-file", "TUYA_CLIENT_SECRET")?
                .ok_or_else(|| crate::cli::UsageError("tuya cloud configure requires --client-secret-file or TUYA_CLIENT_SECRET (never plaintext arguments)".into()))?;
            let mut body = json!({
                "clientId": client_id,
                "clientSecret": secret,
                "region": parsed.value("--region").unwrap_or("sg"),
                "enabled": !parsed.has("--disable"),
            });
            if let Some(uid) = parsed.value("--uid") {
                body["uid"] = json!(uid);
            }
            if let Some(value) = parsed.value("--daily-budget") {
                let budget: u64 = value
                    .parse()
                    .map_err(|_| crate::cli::UsageError("invalid --daily-budget".into()))?;
                if budget > 1_000_000 {
                    return usage("--daily-budget must be at most 1000000");
                }
                body["localDailyBudget"] = json!(budget);
            }
            if let Some(value) = parsed.value("--refresh-cooldown-seconds") {
                let cooldown: u64 = value.parse().map_err(|_| {
                    crate::cli::UsageError("invalid --refresh-cooldown-seconds".into())
                })?;
                if cooldown > 3600 {
                    return usage("--refresh-cooldown-seconds must be at most 3600");
                }
                body["refreshCooldownSeconds"] = json!(cooldown);
            }
            post_json("POST", "/api/v1/tuya/cloud/configure", body, stdout).await
        }
        "sync" => {
            let parsed = ParsedArgs::parse(rest, &[], &["--force", "--refresh-specs"])?;
            parsed.require_positionals("tuya cloud sync", 0)?;
            post_json(
                "POST",
                "/api/v1/tuya/cloud/sync",
                json!({
                    "force": parsed.has("--force"),
                    "refreshSpecifications": parsed.has("--refresh-specs"),
                }),
                stdout,
            )
            .await
        }
        "refresh" => {
            let parsed = ParsedArgs::parse(rest, &[], &["--force"])?;
            let pos = parsed.require_positionals("tuya cloud refresh", 1)?;
            validate_canonical(&pos[0])?;
            post_json(
                "POST",
                &format!("/api/v1/tuya/cloud/devices/{}/refresh", pos[0]),
                json!({"force": parsed.has("--force")}),
                stdout,
            )
            .await
        }
        "verify" => {
            let parsed = ParsedArgs::parse(rest, &[], &["--force"])?;
            parsed.require_positionals("tuya cloud verify", 0)?;
            post_json(
                "POST",
                "/api/v1/tuya/cloud/verify",
                json!({"force": parsed.has("--force")}),
                stdout,
            )
            .await
        }
        "command" => {
            let parsed = ParsedArgs::parse(rest, &[], &[])?;
            let pos = parsed.require_positionals("tuya cloud command", 3)?;
            validate_tuya_id(&pos[0])?;
            let value: Value = serde_json::from_str(&pos[2]).map_err(|error| {
                crate::cli::UsageError(format!("invalid JSON value '{}': {error}", pos[2]))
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
