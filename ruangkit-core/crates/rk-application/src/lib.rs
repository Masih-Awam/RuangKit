//! Application services and application-owned ports for the canonical command
//! router. Concrete storage and adapter integrations are injected by the
//! composition root.

pub mod command;
pub use command::*;
