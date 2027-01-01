use super::*;

pub(super) async fn handle_ir_operation_action(
    action: &str,
    args: &[String],
    stdout: &mut dyn Write,
) -> CliResult<()> {
    match action {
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
        "remediate" => {
            let parsed = ParsedArgs::parse(args, &[], &[])?;
            let positionals = parsed.require_positionals("tuya local ir remediate", 1)?;
            validate_ir_op_id(&positionals[0])?;
            let (status, value) = api_request(
                "POST",
                &format!(
                    "/api/v1/tuya/local/ir/operations/{}/remediate",
                    positionals[0]
                ),
                Some(json!({})),
            )
            .await?;
            if !(200..300).contains(&status) {
                return Err(format!("HTTP {status}: {}", error_summary(&value)).into());
            }
            writeln!(stdout, "{}", serde_json::to_string_pretty(&value)?)?;
            Ok(())
        }
        _ => usage("unsupported IR operation action"),
    }
}

use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::time::{SystemTime, UNIX_EPOCH};

pub(super) async fn handle_ir_transfer_action(
    action: &str,
    args: &[String],
    stdout: &mut dyn Write,
) -> CliResult<()> {
    match action {
        "export" => export_library(args, stdout).await,
        "import" => import_library(args, stdout).await,
        _ => usage("unsupported IR transfer action"),
    }
}

fn valid_transfer_mode(value: &str) -> bool {
    matches!(value, "reject" | "skip" | "overwrite")
}

async fn export_library(args: &[String], stdout: &mut dyn Write) -> CliResult<()> {
    let parsed = ParsedArgs::parse(args, &["--output", "--remote", "--command"], &["--force"])?;
    let positionals = parsed.require_positionals("tuya local ir export", 1)?;
    let device_id = &positionals[0];
    validate_canonical(device_id)?;
    let Some(output) = parsed.value("--output") else {
        return usage("tuya local ir export requires --output <file|->");
    };
    let force = parsed.has("--force");
    let output_path = if output == "-" {
        None
    } else {
        Some(std::path::PathBuf::from(output))
    };
    if let Some(path) = &output_path {
        if fs::symlink_metadata(path).is_ok() && !force {
            return Err(format!(
                "output file already exists: {} (use --force to overwrite)",
                path.display()
            )
            .into());
        }
        if path.is_dir() {
            return Err(format!("output path is a directory: {}", path.display()).into());
        }
    }
    let mut body = json!({"deviceId": device_id});
    if let Some(remote) = parsed.value("--remote") {
        body["remotes"] = json!([remote]);
    }
    if let Some(command) = parsed.value("--command") {
        body["commands"] = json!([command]);
    }
    let (status, document) =
        api_request("POST", "/api/v1/tuya/local/ir/export", Some(body)).await?;
    if !(200..300).contains(&status) {
        return Err(format!("HTTP {status}: {}", error_summary(&document)).into());
    }
    if !document.get("remotes").and_then(Value::as_array).is_some() {
        return Err("Core returned an invalid IR library document".into());
    }
    let remotes = document["remotes"].as_array().cloned().unwrap_or_default();
    let commands: usize = remotes
        .iter()
        .map(|remote| {
            remote
                .get("commands")
                .and_then(Value::as_array)
                .map_or(0, Vec::len)
        })
        .sum();
    let serialized = serde_json::to_vec_pretty(&document)?;
    match output_path {
        None => {
            // Explicit stdout mode: the user requested portable raw file output.
            stdout.write_all(&serialized)?;
            stdout.write_all(b"\n")?;
            Ok(())
        }
        Some(path) => {
            write_atomic_private(&path, &serialized, force)?;
            writeln!(
                stdout,
                "{}",
                serde_json::to_string_pretty(&json!({
                    "ok": true,
                    "deviceId": device_id,
                    "output": path.display().to_string(),
                    "remoteCount": remotes.len(),
                    "commandCount": commands,
                    "rawWrittenToFile": true,
                    "rawPrintedToStdout": false,
                }))?
            )?;
            Ok(())
        }
    }
}

pub(super) fn write_atomic_private(
    path: &std::path::Path,
    bytes: &[u8],
    force: bool,
) -> CliResult<()> {
    let parent = path
        .parent()
        .filter(|value| !value.as_os_str().is_empty())
        .unwrap_or_else(|| std::path::Path::new("."));
    let file_name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| "invalid output path".to_owned())?;
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or_default();
    let mut temp_path = None;
    for attempt in 0..16u32 {
        let candidate = parent.join(format!(
            ".{file_name}.tmp-{}-{nonce}-{attempt}",
            std::process::id()
        ));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        match options.open(&candidate) {
            Ok(file) => {
                temp_path = Some((candidate, file));
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(format!("could not create temporary output file: {error}").into())
            }
        }
    }
    let Some((temp_path, mut file)) = temp_path else {
        return Err("could not allocate a temporary output file".into());
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(error) = file.set_permissions(fs::Permissions::from_mode(0o600)) {
            drop(file);
            let _ = fs::remove_file(&temp_path);
            return Err(format!("could not secure IR export file permissions: {error}").into());
        }
    }
    if let Err(error) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        drop(file);
        let _ = fs::remove_file(&temp_path);
        return Err(format!("could not write IR export file: {error}").into());
    }
    drop(file);
    if force {
        if let Err(error) = fs::rename(&temp_path, path) {
            let _ = fs::remove_file(&temp_path);
            return Err(format!("could not finalize IR export file: {error}").into());
        }
        return Ok(());
    }
    if let Err(error) = fs::hard_link(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            return Err(format!(
                "output file already exists: {} (use --force to overwrite)",
                path.display()
            )
            .into());
        }
        return Err(format!("could not finalize IR export file: {error}").into());
    }
    if let Err(error) = fs::remove_file(&temp_path) {
        return Err(format!("could not clean temporary IR export file: {error}").into());
    }
    Ok(())
}

async fn import_library(args: &[String], stdout: &mut dyn Write) -> CliResult<()> {
    let parsed = ParsedArgs::parse(
        args,
        &["--input", "--on-conflict"],
        &["--dry-run", "--force"],
    )?;
    let positionals = parsed.require_positionals("tuya local ir import", 1)?;
    let device_id = &positionals[0];
    validate_canonical(device_id)?;
    let Some(input) = parsed.value("--input") else {
        return usage("tuya local ir import requires --input <file|->");
    };
    let mode = parsed.value("--on-conflict").unwrap_or("reject");
    if !valid_transfer_mode(mode) {
        return usage("--on-conflict must be reject, skip or overwrite");
    }
    let dry_run = parsed.has("--dry-run");
    let bytes = if input == "-" {
        let mut buffer = Vec::new();
        std::io::stdin().read_to_end(&mut buffer)?;
        buffer
    } else {
        let path = std::path::Path::new(input);
        let metadata = fs::symlink_metadata(path)?;
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err("--input must be a regular file (or - for stdin)".into());
        }
        if metadata.len() > 256 * 1024 {
            return Err("IR library file exceeds the bounded 256 KiB limit".into());
        }
        fs::read(path)?
    };
    if bytes.len() > 256 * 1024 {
        return Err("IR library file exceeds the bounded 256 KiB limit".into());
    }
    let encoded = STANDARD.encode(bytes);
    let body = json!({
        "deviceId": device_id,
        "libraryBase64": encoded,
        "dryRun": dry_run,
        "onConflict": mode,
    });
    let (status, response) =
        api_request("POST", "/api/v1/tuya/local/ir/import", Some(body)).await?;
    if !(200..300).contains(&status) {
        return Err(format!("HTTP {status}: {}", error_summary(&response)).into());
    }
    writeln!(stdout, "{}", serde_json::to_string_pretty(&response)?)?;
    Ok(())
}
