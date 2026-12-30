use super::*;

fn mapping_number(mapping: &Value, key: &str) -> Option<f64> {
    mapping.get(key).and_then(Value::as_f64)
}

pub fn convert_from_device(capability: &Capability, raw: &Value, mapping: &Value) -> Option<Value> {
    match capability.value_type {
        ValueType::Boolean => match raw {
            Value::Bool(value) => Some(Value::Bool(*value)),
            Value::String(text) => {
                let on = mapping
                    .get("onValue")
                    .and_then(Value::as_str)
                    .unwrap_or("ON");
                let off = mapping
                    .get("offValue")
                    .and_then(Value::as_str)
                    .unwrap_or("OFF");
                if text.eq_ignore_ascii_case(on) || text == "true" || text == "1" {
                    Some(Value::Bool(true))
                } else if text.eq_ignore_ascii_case(off) || text == "false" || text == "0" {
                    Some(Value::Bool(false))
                } else {
                    None
                }
            }
            Value::Number(number) => number.as_i64().map(|value| Value::Bool(value != 0)),
            _ => None,
        },
        ValueType::Number | ValueType::Integer => {
            let number = raw
                .as_f64()
                .or_else(|| raw.as_str().and_then(|text| text.parse::<f64>().ok()))?;
            if !number.is_finite() {
                return None;
            }
            let conversion = mapping.get("conversion").and_then(Value::as_str);
            let scale = mapping
                .get("scale")
                .and_then(Value::as_f64)
                .filter(|scale| scale.is_finite() && *scale != 0.0)
                .unwrap_or(1.0);
            let scaled = number * scale;
            let value = match conversion {
                Some("percent") => {
                    let min = mapping_number(mapping, "deviceMin")?;
                    let max = mapping_number(mapping, "deviceMax")?;
                    if max <= min {
                        return None;
                    }
                    ((number - min) / (max - min) * 100.0)
                        .round()
                        .clamp(0.0, 100.0)
                }
                Some("mired_to_kelvin") => {
                    if number <= 0.0 {
                        return None;
                    }
                    (1_000_000.0 / number).round()
                }
                _ => scaled,
            };
            let value = if let Some(min) = capability.min {
                value.max(min)
            } else {
                value
            };
            let value = if let Some(max) = capability.max {
                value.min(max)
            } else {
                value
            };
            if capability.value_type == ValueType::Integer {
                Some(json!(value.round() as i64))
            } else {
                Some(serde_json::Number::from_f64(value).map(Value::Number)?)
            }
        }
        ValueType::String => raw.as_str().map(|text| Value::String(text.to_owned())),
        ValueType::Object => {
            let object = raw.as_object()?;
            let mut output = Map::new();
            if let Some(fields) = &capability.fields {
                for field in fields {
                    output.insert(field.clone(), object.get(field)?.clone());
                }
            } else {
                output = object.clone();
            }
            Some(Value::Object(output))
        }
    }
}

pub fn convert_to_device(
    capability: &Capability,
    canonical: &Value,
    mapping: &Value,
) -> Result<Value, String> {
    if capability.value_type == ValueType::Boolean {
        if let Some(on) = mapping.get("onValue").and_then(Value::as_str) {
            let off = mapping
                .get("offValue")
                .and_then(Value::as_str)
                .unwrap_or("OFF");
            return Ok(Value::String(if canonical.as_bool().unwrap_or(false) {
                on.to_owned()
            } else {
                off.to_owned()
            }));
        }
        return Ok(canonical.clone());
    }
    if matches!(
        capability.value_type,
        ValueType::Number | ValueType::Integer
    ) {
        let number = canonical
            .as_f64()
            .ok_or_else(|| "Numeric capability value required".to_owned())?;
        match mapping.get("conversion").and_then(Value::as_str) {
            Some("percent") => {
                let min = mapping_number(mapping, "deviceMin").unwrap_or(0.0);
                let max = mapping_number(mapping, "deviceMax").unwrap_or(100.0);
                let device = min + (number.clamp(0.0, 100.0) / 100.0) * (max - min);
                if min.fract() == 0.0 && max.fract() == 0.0 {
                    return Ok(json!(device.round() as i64));
                }
                return serde_json::Number::from_f64(device)
                    .map(Value::Number)
                    .ok_or_else(|| "Invalid converted value".to_owned());
            }
            Some("mired_to_kelvin") => {
                if number <= 0.0 {
                    return Err("Kelvin value must be positive".into());
                }
                return Ok(json!((1_000_000.0 / number).round() as i64));
            }
            _ => {
                if let Some(scale) = mapping
                    .get("scale")
                    .and_then(Value::as_f64)
                    .filter(|scale| scale.is_finite() && *scale != 0.0)
                {
                    let raw = number / scale;
                    if capability.value_type == ValueType::Integer {
                        return Ok(json!(raw.round() as i64));
                    }
                    return serde_json::Number::from_f64(raw)
                        .map(Value::Number)
                        .ok_or_else(|| "Invalid converted value".to_owned());
                }
            }
        }
    }
    Ok(canonical.clone())
}
