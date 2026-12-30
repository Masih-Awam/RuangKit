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
