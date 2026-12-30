//! Explicit Cloud specification -> canonical capability profile translation.
//! Only documented semantic codes with confirmable specification evidence are
//! mapped. Unknown codes stay unmapped diagnostics; conflicts fail safe.

use crate::tuya_cloud::{TuyaCloudSpecItem, TuyaCloudSpecification};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, Default)]
pub struct CloudProfileBuild {
    pub profile: Option<Value>,
    pub mapped: Vec<String>,
    pub unmapped: Vec<Value>,
}

#[derive(Clone, Debug, Default)]
struct SpecMeta {
    value_type: String,
    min: Option<f64>,
    max: Option<f64>,
    step: Option<f64>,
    scale: Option<f64>,
    unit: Option<String>,
    enum_values: Vec<Value>,
}

fn parse_meta(item: &TuyaCloudSpecItem) -> SpecMeta {
    let mut meta = SpecMeta {
        value_type: item.value_type.clone(),
        ..SpecMeta::default()
    };
    let Some(object) = item.values.as_object() else {
        return meta;
    };
    if let Some(kind) = object.get("type").and_then(Value::as_str) {
        meta.value_type = kind.to_owned();
    }
    meta.min = object
        .get("min")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite());
    meta.max = object
        .get("max")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite());
    meta.step = object
        .get("step")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite());
    meta.scale = object
        .get("scale")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite());
    if let Some(unit) = object.get("unit").and_then(Value::as_str) {
        if unit.len() <= 16 && !unit.chars().any(char::is_control) {
            meta.unit = Some(unit.to_owned());
        }
    }
    if let Some(values) = object
        .get("range")
        .or_else(|| object.get("values"))
        .and_then(Value::as_array)
    {
        meta.enum_values = values.iter().take(64).cloned().collect();
    }
    meta
}

fn compatible_meta(left: &SpecMeta, right: &SpecMeta) -> bool {
    if left.value_type != right.value_type {
        return false;
    }
    if left.min.map(f64::to_bits) != right.min.map(f64::to_bits) {
        return false;
    }
    if left.max.map(f64::to_bits) != right.max.map(f64::to_bits) {
        return false;
    }
    if left.scale.map(f64::to_bits) != right.scale.map(f64::to_bits) {
        return false;
    }
    left.unit == right.unit
}

fn mapping_with(code: &str, meta: &SpecMeta) -> Value {
    let mut mapping = Map::new();
    mapping.insert("code".into(), Value::String(code.to_owned()));
    if let Some(scale) = meta.scale {
        if (meta.value_type == "value"
            || meta.value_type == "integer"
            || meta.value_type.is_empty())
            && (-9..=9).contains(&(scale as i32))
        {
            let factor = 10f64.powi(-(scale as i32));
            mapping.insert("scale".into(), json!(factor));
        }
    }
    Value::Object(mapping)
}

fn capability(
    id: &str,
    kind: &str,
    access: &str,
    value_type: &str,
    meta: &SpecMeta,
    code: &str,
    extra: Option<(&str, Value)>,
) -> Value {
    let mut object = Map::new();
    object.insert("id".into(), json!(id));
    object.insert("kind".into(), json!(kind));
    object.insert("access".into(), json!(access));
    object.insert("valueType".into(), json!(value_type));
    if let Some(unit) = &meta.unit {
        object.insert("unit".into(), json!(unit));
    }
    if matches!(value_type, "number" | "integer") {
        if let Some(min) = meta.min {
            object.insert("min".into(), json!(min));
        }
        if let Some(max) = meta.max {
            object.insert("max".into(), json!(max));
        }
        if let Some(step) = meta.step.filter(|step| *step > 0.0) {
            object.insert("step".into(), json!(step));
        }
    }
    if value_type == "string" && !meta.enum_values.is_empty() {
        object.insert(
            "enum".into(),
            Value::Array(
                meta.enum_values
                    .iter()
                    .filter(|value| value.is_string())
                    .cloned()
                    .collect(),
            ),
        );
    }
    let mut mapping = mapping_with(code, meta);
    if let Some((key, value)) = extra {
        if let Some(map) = mapping.as_object_mut() {
            map.insert(key.to_owned(), value);
        }
    }
    object.insert("mapping".into(), json!({"tuya_cloud": mapping}));
    Value::Object(object)
}

fn presence_enum(meta: &SpecMeta) -> Option<(String, String)> {
    let values: Vec<&str> = meta.enum_values.iter().filter_map(Value::as_str).collect();
    let on = ["presence", "pir", "occupied", "detected", "present"]
        .into_iter()
        .find(|candidate| {
            values
                .iter()
                .any(|value| value.eq_ignore_ascii_case(candidate))
        })?;
    let off = ["none", "unoccupied", "not_present", "absent", "clear"]
        .into_iter()
        .find(|candidate| {
            values
                .iter()
                .any(|value| value.eq_ignore_ascii_case(candidate))
        })?;
    Some((on.to_owned(), off.to_owned()))
}

fn mapping_for_code(
    code: &str,
    meta: &SpecMeta,
    access: &str,
) -> Option<(String, Value, Vec<Value>)> {
    let switch = code
        .strip_prefix("switch")
        .map(|suffix| suffix.strip_prefix('_').unwrap_or(suffix));
    if let Some(suffix) = switch {
        let id = match suffix {
            "" | "1" => "power".to_owned(),
            other if other.chars().all(|ch| ch.is_ascii_digit()) => format!("power_{other}"),
            _ => return None,
        };
        if meta.value_type == "bool" || meta.value_type == "boolean" {
            let mut cap = capability(&id, "property", access, "boolean", meta, code, None);
            if let Some(object) = cap.as_object_mut() {
                object.insert("deviceClass".into(), json!("switch"));
            }
            return Some((id, cap, Vec::new()));
        }
        return None;
    }
    match code {
        "brightness" => {
            if matches!(meta.value_type.as_str(), "value" | "integer" | "") {
                let id = "brightness".to_owned();
                return Some((
                    id.clone(),
                    capability(&id, "property", access, "number", meta, code, None),
                    Vec::new(),
                ));
            }
            None
        }
        "temp_current" | "va_temperature" => {
            if matches!(meta.value_type.as_str(), "value" | "integer" | "") {
                let id = "temperature".to_owned();
                return Some((
                    id.clone(),
                    capability(&id, "property", access, "number", meta, code, None),
                    Vec::new(),
                ));
            }
            None
        }
        "humidity_value" | "va_humidity" => {
            if matches!(meta.value_type.as_str(), "value" | "integer" | "") {
                let id = "humidity".to_owned();
                return Some((
                    id.clone(),
                    capability(&id, "property", access, "number", meta, code, None),
                    Vec::new(),
                ));
            }
            None
        }
        "battery_percentage" => {
            if matches!(meta.value_type.as_str(), "value" | "integer" | "") {
                let id = "battery".to_owned();
                return Some((
                    id.clone(),
                    capability(&id, "property", access, "number", meta, code, None),
                    Vec::new(),
                ));
            }
            None
        }
        "residual_electricity" => {
            let confirmed = meta.min.is_some_and(|min| min >= 0.0)
                && meta.max.is_some_and(|max| max <= 100.0)
                && (meta.unit.as_deref() == Some("%")
                    || (meta.min == Some(0.0) && meta.max == Some(100.0)));
            if confirmed && matches!(meta.value_type.as_str(), "value" | "integer" | "") {
                let id = "battery".to_owned();
                return Some((
                    id.clone(),
                    capability(&id, "property", access, "number", meta, code, None),
                    Vec::new(),
                ));
            }
            None
        }
        "presence_state" => {
            let (on, off) = presence_enum(meta)?;
            let id = "occupancy".to_owned();
            let cap = capability(
                &id,
                "property",
                access,
                "boolean",
                &SpecMeta::default(),
                code,
                Some(("onValue", json!(on))),
            );
            let mut cap = cap;
            if let Some(object) = cap.as_object_mut() {
                object.insert("deviceClass".into(), json!("occupancy"));
                if let Some(mapping) = object
                    .get_mut("mapping")
                    .and_then(Value::as_object_mut)
                    .and_then(|m| m.get_mut("tuya_cloud"))
                    .and_then(Value::as_object_mut)
                {
                    mapping.insert("offValue".into(), json!(off));
                }
            }
            Some((id, cap, Vec::new()))
        }
        _ => None,
    }
}

pub fn build_cloud_profile(spec: &TuyaCloudSpecification) -> CloudProfileBuild {
    let mut build = CloudProfileBuild::default();
    let mut by_code: BTreeMap<String, (Option<SpecMeta>, Option<SpecMeta>)> = BTreeMap::new();
    for item in &spec.functions {
        by_code.entry(item.code.clone()).or_default().0 = Some(parse_meta(item));
    }
    for item in &spec.status {
        by_code.entry(item.code.clone()).or_default().1 = Some(parse_meta(item));
    }
    let mut capabilities = Vec::new();
    let mut seen_ids = BTreeSet::new();
    for (code, (function_meta, status_meta)) in by_code {
        if let (Some(function), Some(status)) = (&function_meta, &status_meta) {
            if !compatible_meta(function, status) {
                build.unmapped.push(json!({
                    "code": code,
                    "reason": "conflicting_function_status_metadata",
                }));
                continue;
            }
        }
        let access = match (&function_meta, &status_meta) {
            (Some(_), Some(_)) => "read_write",
            (Some(_), None) => "write_only",
            (None, Some(_)) => "read_only",
            (None, None) => continue,
        };
        let meta = function_meta.as_ref().or(status_meta.as_ref()).unwrap();
        match mapping_for_code(&code, meta, access) {
            Some((id, capability, diagnostics)) => {
                if !seen_ids.insert(id.clone()) {
                    build
                        .unmapped
                        .push(json!({"code": code, "reason": "duplicate_capability_id"}));
                    continue;
                }
                capabilities.push(capability);
                build.mapped.push(id);
                for diagnostic in diagnostics {
                    build.unmapped.push(diagnostic);
                }
            }
            None => build.unmapped.push(json!({
                "code": code,
                "reason": "unknown_or_unconfirmed_semantic_mapping",
                "access": access,
            })),
        }
    }
    if !capabilities.is_empty() {
        build.profile = Some(json!({"capabilities": capabilities}));
    }
    build
}

#[cfg(test)]
#[path = "../test/tuya_cloud_mapping.rs"]
mod tests;
