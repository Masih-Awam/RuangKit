pub(crate) mod args;
pub(crate) mod env;
pub(crate) mod maintenance;
pub(crate) mod setup;
pub(crate) mod standalone;
pub(crate) mod tui;
pub(crate) mod tuya;

use std::fmt;

/// Invalid command-line usage; the binary maps this to exit code 2.
#[derive(Debug)]
pub(crate) struct UsageError(pub String);

impl fmt::Display for UsageError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for UsageError {}

pub(crate) fn usage<T>(
    message: impl Into<String>,
) -> Result<T, Box<dyn std::error::Error + Send + Sync>> {
    Err(Box::new(UsageError(message.into())))
}
