//! Portable Local IR library document validation and serialization.
//! Strictly bounded UTF-8 JSON; duplicate object keys and excessive nesting
//! are rejected before any storage write. Raw payloads are never included in
//! errors, logs, summaries or preview metadata.

use crate::registry::{IrTransferCommand, IrTransferRemote};
use crate::tuya_ir::{
    parse_learned_report, IR_ENCODING_WIFI_SYSTEM_BASE64, IR_PROFILE_WIFI_SYSTEM,
};
use serde::de::{self, DeserializeSeed, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value};
use std::fmt;

pub const IR_LIBRARY_FORMAT: &str = "ruangkit-ir-library";
pub const IR_LIBRARY_SCHEMA_VERSION: u64 = 1;
pub const MAX_IR_IMPORT_FILE_BYTES: usize = 256 * 1024;
pub const MAX_IR_IMPORT_TOTAL_DECODED_BYTES: usize = 512 * 1024;
pub const MAX_IR_IMPORT_REMOTES: usize = 64;
pub const MAX_IR_IMPORT_COMMANDS_PER_REMOTE: usize = 256;
pub const MAX_IR_IMPORT_TOTAL_COMMANDS: usize = 1024;
pub const MAX_IR_IMPORT_JSON_DEPTH: usize = 32;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IrTransferError {
    pub status: u16,
    pub code: &'static str,
    pub detail: String,
}

impl IrTransferError {
    fn new(status: u16, code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            status,
            code,
            detail: detail.into(),
        }
    }

    pub fn invalid_json() -> Self {
        Self::new(
            400,
            "TUYA_IR_IMPORT_INVALID_JSON",
            "IR library must be valid UTF-8 JSON without duplicate keys or excessive nesting",
        )
    }

    pub fn invalid_format(detail: impl Into<String>) -> Self {
        Self::new(422, "TUYA_IR_IMPORT_INVALID_FORMAT", detail)
    }

    pub fn too_large(detail: impl Into<String>) -> Self {
        Self::new(413, "TUYA_IR_IMPORT_TOO_LARGE", detail)
    }

    pub fn unsupported(detail: impl Into<String>) -> Self {
        Self::new(422, "TUYA_IR_IMPORT_UNSUPPORTED", detail)
    }
}

impl fmt::Display for IrTransferError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.detail)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IrLibraryDocument {
    pub exported_at: String,
    pub remotes: Vec<IrTransferRemote>,
}

struct NoDupSeed {
    depth: usize,
}

impl<'de> DeserializeSeed<'de> for NoDupSeed {
    type Value = Value;

    fn deserialize<D>(self, deserializer: D) -> Result<Self::Value, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        deserializer.deserialize_any(NoDupVisitor { depth: self.depth })
    }
}

struct NoDupVisitor {
    depth: usize,
}

impl<'de> Visitor<'de> for NoDupVisitor {
    type Value = Value;

    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("a JSON value")
    }

    fn visit_bool<E>(self, value: bool) -> Result<Value, E> {
        Ok(Value::Bool(value))
    }

    fn visit_i64<E>(self, value: i64) -> Result<Value, E> {
        Ok(Value::Number(value.into()))
    }

    fn visit_u64<E>(self, value: u64) -> Result<Value, E> {
        Ok(Value::Number(value.into()))
    }

    fn visit_f64<E: de::Error>(self, value: f64) -> Result<Value, E> {
        serde_json::Number::from_f64(value)
            .map(Value::Number)
            .ok_or_else(|| de::Error::custom("non-finite number"))
    }

    fn visit_str<E>(self, value: &str) -> Result<Value, E> {
        Ok(Value::String(value.to_owned()))
    }

    fn visit_string<E>(self, value: String) -> Result<Value, E> {
        Ok(Value::String(value))
    }

    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_none<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }

    fn visit_seq<A>(self, mut sequence: A) -> Result<Value, A::Error>
    where
        A: SeqAccess<'de>,
    {
        if self.depth >= MAX_IR_IMPORT_JSON_DEPTH {
            return Err(de::Error::custom("JSON nesting exceeds limit"));
        }
        let mut values = Vec::new();
        while let Some(value) = sequence.next_element_seed(NoDupSeed {
            depth: self.depth + 1,
        })? {
            values.push(value);
            if values.len() > MAX_IR_IMPORT_TOTAL_COMMANDS + 128 {
                return Err(de::Error::custom("JSON array too large"));
            }
        }
        Ok(Value::Array(values))
    }

    fn visit_map<A>(self, mut map: A) -> Result<Value, A::Error>
    where
        A: MapAccess<'de>,
    {
        if self.depth >= MAX_IR_IMPORT_JSON_DEPTH {
            return Err(de::Error::custom("JSON nesting exceeds limit"));
        }
        let mut object = Map::new();
        while let Some(key) = map.next_key::<String>()? {
            if object.contains_key(&key) {
                return Err(de::Error::custom("duplicate JSON object key"));
            }
            let value = map.next_value_seed(NoDupSeed {
                depth: self.depth + 1,
            })?;
            object.insert(key, value);
        }
        Ok(Value::Object(object))
    }
}

fn parse_strict_json(bytes: &[u8]) -> Result<Value, IrTransferError> {
    let text = std::str::from_utf8(bytes).map_err(|_| IrTransferError::invalid_json())?;
    if text.trim().is_empty() {
        return Err(IrTransferError::invalid_json());
    }
    let mut deserializer = serde_json::Deserializer::from_slice(bytes);
    let value = NoDupSeed { depth: 0 }
        .deserialize(&mut deserializer)
        .map_err(|_| IrTransferError::invalid_json())?;
    deserializer
        .end()
        .map_err(|_| IrTransferError::invalid_json())?;
    Ok(value)
}

fn object_with_fields<'a>(
    value: &'a Value,
    allowed: &[&str],
    context: &str,
) -> Result<&'a Map<String, Value>, IrTransferError> {
    let object = value
        .as_object()
        .ok_or_else(|| IrTransferError::invalid_format(format!("{context} must be an object")))?;
    if object.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err(IrTransferError::invalid_format(format!(
            "{context} contains an unsupported field"
        )));
    }
    Ok(object)
}

fn required_string<'a>(
    object: &'a Map<String, Value>,
    key: &str,
    context: &str,
) -> Result<&'a str, IrTransferError> {
    object
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| IrTransferError::invalid_format(format!("{context}.{key} must be a string")))
}

pub fn parse_library_bytes(bytes: &[u8]) -> Result<IrLibraryDocument, IrTransferError> {
    if bytes.len() > MAX_IR_IMPORT_FILE_BYTES {
        return Err(IrTransferError::too_large(
            "IR library file exceeds the bounded size limit",
        ));
    }
    let value = parse_strict_json(bytes)?;
    let root = object_with_fields(
        &value,
        &["format", "schemaVersion", "exportedAt", "remotes"],
        "IR library",
    )?;
    if required_string(root, "format", "IR library")? != IR_LIBRARY_FORMAT {
        return Err(IrTransferError::unsupported(
            "Unsupported IR library format identifier",
        ));
    }
    let version = root
        .get("schemaVersion")
        .and_then(Value::as_u64)
        .ok_or_else(|| IrTransferError::invalid_format("schemaVersion must be an integer"))?;
    if version != IR_LIBRARY_SCHEMA_VERSION {
        return Err(IrTransferError::unsupported(
            "Unsupported IR library schemaVersion",
        ));
    }
    let exported_at = required_string(root, "exportedAt", "IR library")?;
    crate::time_util::parse_rfc3339(exported_at)
        .ok_or_else(|| IrTransferError::invalid_format("exportedAt must be RFC 3339 UTC"))?;
    let remotes_value = root
        .get("remotes")
        .and_then(Value::as_array)
        .ok_or_else(|| IrTransferError::invalid_format("remotes must be an array"))?;
    if remotes_value.len() > MAX_IR_IMPORT_REMOTES {
        return Err(IrTransferError::too_large(
            "IR library exceeds the remote count limit",
        ));
    }
    let mut remotes = Vec::with_capacity(remotes_value.len());
    let mut remote_names = std::collections::BTreeSet::new();
    let mut total_commands = 0usize;
    let mut total_decoded = 0usize;
    for remote_value in remotes_value {
        let remote = object_with_fields(
            remote_value,
            &["name", "remoteType", "commands"],
            "IR library remote",
        )?;
        let remote_type = match remote.get("remoteType") {
            None | Some(Value::Null) => None,
            Some(Value::String(value)) if crate::registry::valid_remote_type(value) => {
                Some(value.clone())
            }
            Some(_) => {
                return Err(IrTransferError::invalid_format(
                    "IR remoteType must be 'generic' or 'ac'",
                ))
            }
        };
        let name = required_string(remote, "name", "IR library remote")?;
        if !crate::registry::valid_ir_name(name) {
            return Err(IrTransferError::invalid_format("IR remote name is invalid"));
        }
        if !remote_names.insert(name.to_owned()) {
            return Err(IrTransferError::invalid_format(
                "Duplicate IR remote name in import",
            ));
        }
        let commands_value = remote
            .get("commands")
            .and_then(Value::as_array)
            .ok_or_else(|| IrTransferError::invalid_format("remote.commands must be an array"))?;
        if commands_value.len() > MAX_IR_IMPORT_COMMANDS_PER_REMOTE {
            return Err(IrTransferError::too_large(
                "IR library exceeds the per-remote command limit",
            ));
        }
        total_commands += commands_value.len();
        if total_commands > MAX_IR_IMPORT_TOTAL_COMMANDS {
            return Err(IrTransferError::too_large(
                "IR library exceeds the total command limit",
            ));
        }
        let mut command_names = std::collections::BTreeSet::new();
        let mut commands = Vec::with_capacity(commands_value.len());
        for command_value in commands_value {
            let command = object_with_fields(
                command_value,
                &[
                    "commandName",
                    "profile",
                    "encodingFormat",
                    "rawCode",
                    "head",
                    "climateState",
                ],
                "IR library command",
            )?;
            let command_name = required_string(command, "commandName", "IR library command")?;
            if !crate::registry::valid_ir_name(command_name) {
                return Err(IrTransferError::invalid_format(
                    "IR command name is invalid",
                ));
            }
            if !command_names.insert(command_name.to_owned()) {
                return Err(IrTransferError::invalid_format(
                    "Duplicate IR command name within remote",
                ));
            }
            let profile = required_string(command, "profile", "IR library command")?;
            if profile != IR_PROFILE_WIFI_SYSTEM {
                return Err(IrTransferError::unsupported(
                    "Unsupported IR profile in import",
                ));
            }
            let encoding = required_string(command, "encodingFormat", "IR library command")?;
            if encoding != IR_ENCODING_WIFI_SYSTEM_BASE64 {
                return Err(IrTransferError::unsupported(
                    "Unsupported IR encoding format in import",
                ));
            }
            let raw_code = required_string(command, "rawCode", "IR library command")?;
            let report = parse_learned_report(&Value::String(raw_code.to_owned()))
                .map_err(|_| IrTransferError::invalid_format("IR code payload is invalid"))?;
            if report.raw_base64 != raw_code {
                return Err(IrTransferError::invalid_format(
                    "rawCode must be the exact stored base64 payload",
                ));
            }
            total_decoded = total_decoded.saturating_add(report.decoded.len());
            if total_decoded > MAX_IR_IMPORT_TOTAL_DECODED_BYTES {
                return Err(IrTransferError::too_large(
                    "IR library exceeds the total decoded byte limit",
                ));
            }
            let head = match command.get("head") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) => {
                    if value.len() > 1024 || value.chars().any(char::is_control) {
                        return Err(IrTransferError::invalid_format("IR head value is invalid"));
                    }
                    Some(value.clone())
                }
                Some(_) => {
                    return Err(IrTransferError::invalid_format(
                        "IR command head must be a string",
                    ))
                }
            };
            let climate_state = match command.get("climateState") {
                None | Some(Value::Null) => None,
                Some(value) => {
                    let parsed: crate::registry::ClimateIrState =
                        serde_json::from_value(value.clone()).map_err(|_| {
                            IrTransferError::invalid_format("IR climateState is invalid")
                        })?;
                    let (canonical, _, _) = crate::registry::canonicalize_climate_state(&parsed)
                        .map_err(IrTransferError::invalid_format)?;
                    Some(canonical)
                }
            };
            commands.push(IrTransferCommand {
                command_name: command_name.to_owned(),
                profile: profile.to_owned(),
                encoding_format: encoding.to_owned(),
                raw_code: raw_code.to_owned(),
                head,
                climate_state,
            });
        }
        remotes.push(IrTransferRemote {
            name: name.to_owned(),
            remote_type,
            commands,
        });
    }
    Ok(IrLibraryDocument {
        exported_at: exported_at.to_owned(),
        remotes,
    })
}

pub fn build_library_document(exported_at: String, remotes: &[IrTransferRemote]) -> Value {
    let remotes_json: Vec<Value> = remotes
        .iter()
        .map(|remote| {
            let commands: Vec<Value> = remote
                .commands
                .iter()
                .map(|command| {
                    let mut object = Map::new();
                    object.insert(
                        "commandName".into(),
                        Value::String(command.command_name.clone()),
                    );
                    object.insert("profile".into(), Value::String(command.profile.clone()));
                    object.insert(
                        "encodingFormat".into(),
                        Value::String(command.encoding_format.clone()),
                    );
                    object.insert("rawCode".into(), Value::String(command.raw_code.clone()));
                    if let Some(head) = &command.head {
                        object.insert("head".into(), Value::String(head.clone()));
                    }
                    if let Some(climate_state) = &command.climate_state {
                        if let Ok(val) = serde_json::to_value(climate_state) {
                            object.insert("climateState".into(), val);
                        }
                    }
                    Value::Object(object)
                })
                .collect();
            let mut remote_obj = Map::new();
            remote_obj.insert("name".into(), Value::String(remote.name.clone()));
            if let Some(remote_type) = &remote.remote_type {
                if remote_type != "generic" {
                    remote_obj.insert("remoteType".into(), Value::String(remote_type.clone()));
                }
            }
            remote_obj.insert("commands".into(), Value::Array(commands));
            Value::Object(remote_obj)
        })
        .collect();
    serde_json::json!({
        "format": IR_LIBRARY_FORMAT,
        "schemaVersion": IR_LIBRARY_SCHEMA_VERSION,
        "exportedAt": exported_at,
        "remotes": remotes_json,
    })
}
