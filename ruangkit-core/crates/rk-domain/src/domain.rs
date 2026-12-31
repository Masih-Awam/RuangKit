//! Canonical, transport-neutral device domain model for the standalone Core.
//!
//! Nothing in this module knows about HTTP, MQTT, SQLite, Home Assistant or
//! RuangKit Web. Adapters translate vendor payloads into these types; the
//! registry, state service and command router operate only on them.

use rand::{rngs::SysRng, TryRng};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub const CONTRACT_SCHEMA_VERSION: u32 = 1;
pub const ADAPTER_TUYA_LOCAL: &str = "tuya_local";
pub const ADAPTER_TUYA_CLOUD: &str = "tuya_cloud";
pub const ADAPTER_ZIGBEE: &str = "zigbee";
pub const ADAPTER_GENERIC_MQTT: &str = "generic_mqtt";

#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Availability {
    Online,
    Offline,
    Unknown,
    Stale,
}

impl Availability {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Online => "online",
            Self::Offline => "offline",
            Self::Unknown => "unknown",
            Self::Stale => "stale",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "online" => Some(Self::Online),
            "offline" => Some(Self::Offline),
            "unknown" => Some(Self::Unknown),
            "stale" => Some(Self::Stale),
            _ => None,
        }
    }
}

#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityKind {
    Property,
    Action,
    Event,
}

impl CapabilityKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Property => "property",
            Self::Action => "action",
            Self::Event => "event",
        }
    }
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "property" => Some(Self::Property),
            "action" => Some(Self::Action),
            "event" => Some(Self::Event),
            _ => None,
        }
    }
}

#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CapabilityAccess {
    ReadOnly,
    WriteOnly,
    ReadWrite,
}

impl CapabilityAccess {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ReadOnly => "read_only",
            Self::WriteOnly => "write_only",
            Self::ReadWrite => "read_write",
        }
    }
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "read_only" => Some(Self::ReadOnly),
            "write_only" => Some(Self::WriteOnly),
            "read_write" => Some(Self::ReadWrite),
            _ => None,
        }
    }
    pub fn readable(self) -> bool {
        matches!(self, Self::ReadOnly | Self::ReadWrite)
    }
    pub fn writable(self) -> bool {
        matches!(self, Self::WriteOnly | Self::ReadWrite)
    }
}

#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ValueType {
    Boolean,
    Number,
    Integer,
    String,
    Object,
}

impl ValueType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Boolean => "boolean",
            Self::Number => "number",
            Self::Integer => "integer",
            Self::String => "string",
            Self::Object => "object",
        }
    }
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "boolean" => Some(Self::Boolean),
            "number" => Some(Self::Number),
            "integer" => Some(Self::Integer),
            "string" => Some(Self::String),
            "object" => Some(Self::Object),
            _ => None,
        }
    }
}

#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Capability {
    pub id: String,
    pub kind: CapabilityKind,
    pub access: CapabilityAccess,
    pub value_type: ValueType,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<f64>,
    #[serde(rename = "enum", skip_serializing_if = "Option::is_none")]
    pub enum_values: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device_class: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fields: Option<Vec<String>>,
}

impl Capability {
    pub fn simple(
        id: &str,
        kind: CapabilityKind,
        access: CapabilityAccess,
        value_type: ValueType,
    ) -> Self {
        Self {
            id: id.to_owned(),
            kind,
            access,
            value_type,
            unit: None,
            min: None,
            max: None,
            step: None,
            enum_values: None,
            device_class: None,
            display_name: None,
            fields: None,
        }
    }

    pub fn readable(&self) -> bool {
        self.access.readable() && self.kind != CapabilityKind::Action
    }
}

#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceView {
    pub schema_version: u32,
    pub core_id: String,
    pub id: String,
    pub name: String,
    pub adapter: String,
    #[serde(rename = "type")]
    pub device_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manufacturer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub capabilities: Vec<Capability>,
    pub availability: Availability,
    pub revision: u64,
    pub state: Map<String, Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub observed_at: Option<String>,
}

#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStateView {
    pub schema_version: u32,
    pub core_id: String,
    pub id: String,
    pub availability: Availability,
    pub revision: u64,
    pub state: Map<String, Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub observed_at: Option<String>,
    pub stale: bool,
}

#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CommandRequest {
    pub request_id: String,
    pub capability: String,
    pub value: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub endpoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
}

#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandStatus {
    Accepted,
    Dispatched,
    Confirmed,
    Failed,
    Timeout,
    Unknown,
}

impl CommandStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Accepted => "accepted",
            Self::Dispatched => "dispatched",
            Self::Confirmed => "confirmed",
            Self::Failed => "failed",
            Self::Timeout => "timeout",
            Self::Unknown => "unknown",
        }
    }
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "accepted" => Some(Self::Accepted),
            "dispatched" => Some(Self::Dispatched),
            "confirmed" => Some(Self::Confirmed),
            "failed" => Some(Self::Failed),
            "timeout" => Some(Self::Timeout),
            "unknown" => Some(Self::Unknown),
            _ => None,
        }
    }
    pub fn terminal(self) -> bool {
        matches!(
            self,
            Self::Confirmed | Self::Failed | Self::Timeout | Self::Unknown
        )
    }
}

#[cfg_attr(feature = "schema", derive(utoipa::ToSchema))]
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandView {
    pub id: String,
    pub device_id: String,
    pub request_id: String,
    pub capability: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endpoint: Option<String>,
    pub value: Value,
    pub status: CommandStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_stage: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_kind: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub expires_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub execution_expires_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub idempotent_replay: Option<bool>,
    #[serde(skip)]
    #[cfg_attr(feature = "schema", schema(ignore))]
    pub principal: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CanonicalEvent {
    pub event_type: String,
    pub core_id: String,
    pub device_id: String,
    pub payload: Value,
    pub timestamp: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PrincipalScope {
    Read,
    Control,
    Admin,
}

impl PrincipalScope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Control => "control",
            Self::Admin => "admin",
        }
    }
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "read" => Some(Self::Read),
            "control" => Some(Self::Control),
            "admin" => Some(Self::Admin),
            _ => None,
        }
    }
    pub fn allows(self, required: Self) -> bool {
        match required {
            Self::Read => true,
            Self::Control => matches!(self, Self::Control | Self::Admin),
            Self::Admin => self == Self::Admin,
        }
    }
}

pub fn generate_core_id() -> Result<String, String> {
    let mut bytes = [0u8; 12];
    SysRng
        .try_fill_bytes(&mut bytes)
        .map_err(|_| "secure random source unavailable".to_owned())?;
    Ok(format!("c_{}", hex(&bytes)))
}

pub fn generate_device_id() -> Result<String, String> {
    let mut bytes = [0u8; 12];
    SysRng
        .try_fill_bytes(&mut bytes)
        .map_err(|_| "secure random source unavailable".to_owned())?;
    Ok(format!("d_{}", hex(&bytes)))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn valid_device_id(value: &str) -> bool {
    value.len() == 26
        && value.starts_with("d_")
        && value[2..]
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

pub fn valid_core_id(value: &str) -> bool {
    value.len() == 26
        && value.starts_with("c_")
        && value[2..]
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

pub fn valid_capability_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

pub fn valid_endpoint(value: &str) -> bool {
    value.len() <= 32
        && (value.is_empty()
            || value
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_'))
}

pub fn valid_request_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b'"' | b'\\'))
}

/// Compare JSON values with numeric equivalence (55 and 55.0 are equal).
pub fn values_equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(a), Value::Number(b)) => match (a.as_f64(), b.as_f64()) {
            (Some(a), Some(b)) => a == b,
            _ => a == b,
        },
        _ => left == right,
    }
}

pub fn state_key(endpoint: &str, capability: &str) -> String {
    if endpoint.is_empty() {
        capability.to_owned()
    } else {
        format!("{endpoint}/{capability}")
    }
}

pub fn validate_capability_value(capability: &Capability, value: &Value) -> Result<(), String> {
    if !capability.access.writable() {
        return Err("Capability is read-only".into());
    }
    if capability.kind == CapabilityKind::Event {
        return Err("Event capabilities cannot be commanded".into());
    }
    match capability.value_type {
        ValueType::Boolean => {
            if !value.is_boolean() {
                return Err("Value must be a boolean".into());
            }
        }
        ValueType::String => {
            if !value.is_string() {
                return Err("Value must be a string".into());
            }
        }
        ValueType::Number => {
            let Some(number) = value.as_f64().filter(|number| number.is_finite()) else {
                return Err("Value must be a finite number".into());
            };
            validate_numeric_bounds(capability, number)?;
        }
        ValueType::Integer => {
            let Some(number) = value
                .as_i64()
                .map(|number| number as f64)
                .or_else(|| value.as_u64().map(|number| number as f64))
            else {
                return Err("Value must be an integer".into());
            };
            validate_numeric_bounds(capability, number)?;
        }
        ValueType::Object => {
            let Some(object) = value.as_object() else {
                return Err("Value must be an object".into());
            };
            if object.len() > 32 {
                return Err("Object value has too many fields".into());
            }
            if let Some(fields) = &capability.fields {
                for field in fields {
                    if !object.contains_key(field) {
                        return Err(format!("Missing required field: {field}"));
                    }
                }
                for key in object.keys() {
                    if !fields.contains(key) {
                        return Err(format!("Unknown object field: {key}"));
                    }
                }
            }
            if capability.id == "color_rgb" {
                for field in ["r", "g", "b"] {
                    let Some(channel) = object.get(field).and_then(Value::as_i64) else {
                        return Err("color_rgb requires integer r, g and b channels".into());
                    };
                    if !(0..=255).contains(&channel) {
                        return Err("color_rgb channels must be 0..255".into());
                    }
                }
            }
        }
    }
    if let Some(allowed) = &capability.enum_values {
        if !allowed.iter().any(|candidate| candidate == value) {
            return Err("Value is not one of the supported enum values".into());
        }
    }
    Ok(())
}

fn validate_numeric_bounds(capability: &Capability, number: f64) -> Result<(), String> {
    if let Some(min) = capability.min {
        if number < min {
            return Err(format!("Value is below minimum {min}"));
        }
    }
    if let Some(max) = capability.max {
        if number > max {
            return Err(format!("Value is above maximum {max}"));
        }
    }
    if let Some(step) = capability.step.filter(|step| *step > 0.0) {
        let base = capability.min.unwrap_or(0.0);
        let steps = (number - base) / step;
        if (steps - steps.round()).abs() > 1e-6 {
            return Err(format!("Value must align to step {step}"));
        }
    }
    Ok(())
}

/// Static, documented canonical capability catalogue exposed by
/// `GET /api/v1/capabilities`.
pub fn capability_catalog() -> Vec<Value> {
    let entries = [
        (
            "power",
            "boolean",
            None,
            None,
            None,
            Some("switch"),
            "Primary power state",
        ),
        (
            "brightness",
            "number",
            Some("%"),
            Some(0.0),
            Some(100.0),
            Some("light"),
            "Brightness percentage (0-100, rounded from device range)",
        ),
        (
            "color_temperature",
            "number",
            Some("K"),
            Some(1000.0),
            Some(10000.0),
            Some("light"),
            "Color temperature in kelvin",
        ),
        (
            "color_rgb",
            "object",
            None,
            None,
            None,
            Some("light"),
            "RGB color object with integer r, g, b channels 0-255",
        ),
        (
            "color_mode",
            "string",
            None,
            None,
            None,
            Some("light"),
            "Supported light color mode",
        ),
        (
            "temperature",
            "number",
            Some("°C"),
            Some(-100.0),
            Some(200.0),
            Some("sensor"),
            "Ambient temperature",
        ),
        (
            "humidity",
            "number",
            Some("%"),
            Some(0.0),
            Some(100.0),
            Some("sensor"),
            "Relative humidity",
        ),
        (
            "battery",
            "number",
            Some("%"),
            Some(0.0),
            Some(100.0),
            Some("sensor"),
            "Battery level, only when reported by the device",
        ),
        (
            "power_consumption",
            "number",
            Some("W"),
            Some(0.0),
            None,
            Some("sensor"),
            "Real-time active power",
        ),
        (
            "energy",
            "number",
            Some("kWh"),
            Some(0.0),
            None,
            Some("sensor"),
            "Cumulative energy (total_increasing)",
        ),
        (
            "voltage",
            "number",
            Some("V"),
            Some(0.0),
            None,
            Some("sensor"),
            "Voltage",
        ),
        (
            "current",
            "number",
            Some("A"),
            Some(0.0),
            None,
            Some("sensor"),
            "Current",
        ),
        (
            "contact",
            "boolean",
            None,
            None,
            None,
            Some("binary_sensor"),
            "Contact state (true = closed/contact)",
        ),
        (
            "occupancy",
            "boolean",
            None,
            None,
            None,
            Some("binary_sensor"),
            "Occupancy/motion state",
        ),
        (
            "action",
            "string",
            None,
            None,
            None,
            Some("event"),
            "Transient device action/event",
        ),
    ];
    entries
        .into_iter()
        .map(
            |(id, value_type, unit, min, max, device_class, description)| {
                let kind = if id == "action" {
                    CapabilityKind::Event
                } else {
                    CapabilityKind::Property
                };
                let access = if kind == CapabilityKind::Event {
                    CapabilityAccess::ReadOnly
                } else {
                    CapabilityAccess::ReadWrite
                };
                let mut value = serde_json::json!({
                    "id": id,
                    "kind": kind.as_str(),
                    "access": access.as_str(),
                    "valueType": value_type,
                    "description": description,
                });
                if let Some(unit) = unit {
                    value["unit"] = Value::String(unit.to_owned());
                }
                if let Some(min) = min {
                    value["min"] = Value::from(min);
                }
                if let Some(max) = max {
                    value["max"] = Value::from(max);
                }
                if let Some(device_class) = device_class {
                    value["deviceClass"] = Value::String(device_class.to_owned());
                }
                if id == "brightness" {
                    value["step"] = Value::from(1);
                }
                if id == "color_rgb" {
                    value["fields"] = serde_json::json!(["r", "g", "b"]);
                }
                value
            },
        )
        .collect()
}

/// Validate an MQTT topic owned by the canonical device/registry layer.
pub fn validate_device_topic(topic: &str) -> Result<(), String> {
    if topic.is_empty()
        || topic.len() > 255
        || topic.starts_with('/')
        || topic.ends_with('/')
        || topic.contains(['#', '+', '\0'])
        || topic
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
        || topic.starts_with("$SYS")
        || topic.starts_with("ruangkit/v1/cores/")
        || topic == "ruangkit/v1/cores"
    {
        return Err("Invalid or reserved MQTT topic".into());
    }
    Ok(())
}

/// Validate command request identity fields before persistence.
pub fn validate_command_identity(
    request_id: &str,
    capability: &str,
    endpoint: &str,
) -> Result<(), String> {
    if !valid_request_id(request_id) {
        return Err("requestId must be 1-128 printable, non-control characters".into());
    }
    if !valid_capability_id(capability) {
        return Err("Invalid capability identifier".into());
    }
    if !valid_endpoint(endpoint) {
        return Err("Invalid endpoint identifier".into());
    }
    Ok(())
}

/// Parse an optional command expiry timestamp with bounded clock horizon.
pub fn parse_expiry(expires_at: &str) -> Result<Option<String>, String> {
    let parsed =
        time::OffsetDateTime::parse(expires_at, &time::format_description::well_known::Rfc3339)
            .map_err(|_| "expiresAt must be RFC 3339 UTC".to_owned())?;
    let now = time::OffsetDateTime::now_utc();
    if parsed < now {
        return Err("Command request is expired".into());
    }
    if (parsed - now).whole_seconds() > 3600 {
        return Err("expiresAt must be within one hour".into());
    }
    let parsed = parsed.to_offset(time::UtcOffset::UTC);
    Ok(Some(format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        parsed.year(),
        u8::from(parsed.month()),
        parsed.day(),
        parsed.hour(),
        parsed.minute(),
        parsed.second(),
        parsed.millisecond()
    )))
}

#[cfg(test)]
#[path = "../test/domain.rs"]
mod tests;
