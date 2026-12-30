//! Strict argument parsing, credential-file handling, and identifier validation
//! for standalone CLI commands.

use super::usage;
use ruangkit_core::domain;
use serde_json::Value;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

pub(crate) type CliResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Debug)]
pub(crate) struct ParsedArgs {
    positionals: Vec<String>,
    values: Vec<(String, String)>,
    flags: Vec<String>,
}

impl ParsedArgs {
    pub(crate) fn parse(
        args: &[String],
        value_flags: &[&str],
        bool_flags: &[&str],
    ) -> CliResult<Self> {
        let mut parsed = Self {
            positionals: Vec::new(),
            values: Vec::new(),
            flags: Vec::new(),
        };
        let mut index = 0;
        let mut positional_only = false;
        while index < args.len() {
            let token = &args[index];
            if positional_only {
                parsed.positionals.push(token.clone());
                index += 1;
                continue;
            }
            if token == "--" {
                positional_only = true;
                index += 1;
                continue;
            }
            if let Some(rest) = token.strip_prefix("--") {
                let (flag, inline_value) = match rest.split_once('=') {
                    Some((flag, value)) => (format!("--{flag}"), Some(value.to_owned())),
                    None => (token.clone(), None),
                };
                if value_flags.contains(&flag.as_str()) {
                    if parsed.values.iter().any(|(seen, _)| seen == &flag) {
                        return usage(format!("{flag} may be specified only once"));
                    }
                    let value = match inline_value {
                        Some(value) => value,
                        None => {
                            index += 1;
                            let Some(value) = args.get(index) else {
                                return usage(format!("{flag} requires a value"));
                            };
                            if value.starts_with("--") {
                                return usage(format!("{flag} requires a value"));
                            }
                            value.clone()
                        }
                    };
                    if value.is_empty() {
                        return usage(format!("{flag} requires a non-empty value"));
                    }
                    parsed.values.push((flag, value));
                    index += 1;
                    continue;
                }
                if bool_flags.contains(&flag.as_str()) {
                    if inline_value.is_some() {
                        return usage(format!("{flag} does not take a value"));
                    }
                    if parsed.flags.iter().any(|seen| seen == &flag) {
                        return usage(format!("{flag} may be specified only once"));
                    }
                    parsed.flags.push(flag);
                    index += 1;
                    continue;
                }
                return usage(format!("unknown or unsupported option: {token}"));
            }
            parsed.positionals.push(token.clone());
            index += 1;
        }
        Ok(parsed)
    }

    pub(crate) fn value(&self, flag: &str) -> Option<&str> {
        self.values
            .iter()
            .find(|(seen, _)| seen == flag)
            .map(|(_, value)| value.as_str())
    }

    pub(crate) fn has(&self, flag: &str) -> bool {
        self.flags.iter().any(|seen| seen == flag)
    }

    pub(crate) fn require_positionals(&self, context: &str, count: usize) -> CliResult<&[String]> {
        if self.positionals.len() != count {
            return usage(format!(
                "{context} expects {count} positional argument(s), got {}",
                self.positionals.len()
            ));
        }
        Ok(&self.positionals)
    }
}

pub(crate) fn wants_help(args: &[String]) -> bool {
    args.iter()
        .skip(1)
        .any(|arg| arg == "--help" || arg == "-h")
}

pub(crate) fn extract_env_arg(args: &[String]) -> CliResult<(Option<PathBuf>, Vec<String>)> {
    let mut env_path = None;
    let mut rest = Vec::new();
    let mut index = 0;
    while index < args.len() {
        let token = &args[index];
        let candidate = if token == "--env" {
            index += 1;
            let Some(path) = args.get(index) else {
                return usage("--env requires a path");
            };
            if path.is_empty() || path.starts_with("--") {
                return usage("--env requires a path");
            }
            Some(path.clone())
        } else if let Some(path) = token.strip_prefix("--env=") {
            if path.is_empty() {
                return usage("--env requires a path");
            }
            Some(path.to_owned())
        } else {
            None
        };
        if let Some(path) = candidate {
            if env_path.is_some() {
                return usage("--env may be specified only once");
            }
            env_path = Some(PathBuf::from(path));
            index += 1;
        } else {
            rest.push(token.clone());
            index += 1;
        }
    }
    Ok((env_path, rest))
}

pub(crate) fn read_json_source(source: &str) -> CliResult<Value> {
    let text = if source == "-" {
        let mut buffer = String::new();
        std::io::stdin().read_to_string(&mut buffer)?;
        buffer
    } else {
        fs::read_to_string(source)?
    };
    Ok(serde_json::from_str(&text)?)
}

pub(crate) fn read_secret_file(path: &Path) -> CliResult<String> {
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

pub(crate) fn credential_from(
    parsed: &ParsedArgs,
    file_flag: &str,
    env_name: &str,
) -> CliResult<Option<String>> {
    if let Some(path) = parsed.value(file_flag) {
        return Ok(Some(read_secret_file(Path::new(path))?));
    }
    if let Ok(value) = std::env::var(env_name) {
        if !value.is_empty() {
            return Ok(Some(value));
        }
    }
    Ok(None)
}

pub(crate) fn validate_device_id(id: &str) -> CliResult<()> {
    if domain::valid_device_id(id) {
        Ok(())
    } else {
        usage(format!(
            "invalid device ID '{id}': expected an opaque d_<24 lowercase alphanumeric> identifier"
        ))
    }
}

pub(crate) fn valid_command_id(id: &str) -> bool {
    id.len() == 36 && id.starts_with("cmd_") && id[4..].bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(crate) fn valid_token_id(id: &str) -> bool {
    id.len() == 36 && id.starts_with("tok_") && id[4..].bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(crate) fn validate_command_id(id: &str) -> CliResult<()> {
    if valid_command_id(id) {
        Ok(())
    } else {
        usage(format!(
            "invalid command ID '{id}': expected an opaque cmd_<32 hex> identifier"
        ))
    }
}

pub(crate) fn validate_token_id(id: &str) -> CliResult<()> {
    if valid_token_id(id) {
        Ok(())
    } else {
        usage(format!(
            "invalid token ID '{id}': expected an opaque tok_<32 hex> identifier"
        ))
    }
}

#[cfg(test)]
#[path = "../../test/cli/args.rs"]
mod tests;
