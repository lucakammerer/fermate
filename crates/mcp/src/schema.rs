//! Checks arguments against the part of JSON Schema that `tools.json` uses, with the messages of
//! zod in the TypeScript server.

use serde_json::Value;

const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

pub fn problems(schema: &Value, value: &Value) -> Vec<String> {
    let mut problems = Vec::new();
    check(schema, Some(value), "", &mut problems);
    problems
}

/// Returns false if the value is of another type, so its limits say nothing.
fn check(schema: &Value, value: Option<&Value>, path: &str, problems: &mut Vec<String>) -> bool {
    let at = match path {
        "" => String::new(),
        path => format!(" at {path}"),
    };
    if let Some(options) = schema["anyOf"].as_array() {
        let mut outside = Vec::new();
        for option in options {
            let mut found = Vec::new();
            let is_type = check(option, value, path, &mut found);
            if found.is_empty() {
                return true;
            }
            if is_type {
                outside.push(found);
            }
        }
        match outside.as_slice() {
            [found] => problems.extend_from_slice(found),
            _ => problems.push(format!("Invalid input{at}")),
        }
        return outside.len() == 1;
    }
    if let Some(options) = schema["enum"].as_array() {
        let is_option = value.is_some_and(|value| options.contains(value));
        if !is_option {
            let options: Vec<String> = options.iter().map(Value::to_string).collect();
            let options = options.join("|");
            problems.push(format!("Invalid option: expected one of {options}{at}"));
        }
        return is_option;
    }

    let expected = schema["type"].as_str().unwrap_or_default();
    let limit = |name: &str| schema[name].as_f64();
    let (min, max) = match expected {
        "string" => (limit("minLength"), limit("maxLength")),
        "array" => (limit("minItems"), limit("maxItems")),
        _ => (limit("minimum"), limit("maximum")),
    };
    // Limits of a length also count for a value of the wrong type, those of a number do not.
    let size = match value {
        _ if expected == "integer" => None,
        Some(Value::String(text)) => Some((text.chars().count() as f64, "string", " characters")),
        Some(Value::Array(items)) => Some((items.len() as f64, "array", " items")),
        _ => None,
    };
    let received = match value {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    };
    let wanted = if expected == "integer" {
        "number"
    } else {
        expected
    };
    let mut is_type = received == wanted;
    if !is_type {
        problems.push(format!(
            "Invalid input: expected {wanted}, received {received}{at}"
        ));
    }
    if let Some((size, what, unit)) = size {
        if let Some(min) = min.filter(|min| size < *min) {
            problems.push(format!(
                "Too small: expected {what} to have >={min}{unit}{at}"
            ));
        }
        if let Some(max) = max.filter(|max| size > *max) {
            problems.push(format!(
                "Too big: expected {what} to have <={max}{unit}{at}"
            ));
            return is_type;
        }
    }
    match value {
        Some(Value::Number(number)) if is_type => {
            let number = number.as_f64().unwrap_or(f64::NAN);
            if number.fract() != 0.0 {
                problems.push(format!("Invalid input: expected int, received number{at}"));
                is_type = false;
            } else {
                let limits = [
                    ("int", Some(-MAX_SAFE_INTEGER), Some(MAX_SAFE_INTEGER)),
                    ("number", min, max),
                ];
                for (what, min, max) in limits {
                    if let Some(min) = min.filter(|min| number < *min) {
                        problems.push(format!("Too small: expected {what} to be >={min}{at}"));
                    }
                    if let Some(max) = max.filter(|max| number > *max) {
                        problems.push(format!("Too big: expected {what} to be <={max}{at}"));
                    }
                }
            }
        }
        Some(Value::Array(items)) if is_type => {
            for (i, item) in items.iter().enumerate() {
                let path = format!("{path}[{i}]");
                check(&schema["items"], Some(item), &path, problems);
            }
        }
        Some(Value::Object(properties)) if is_type => {
            let required = schema["required"].as_array();
            let is_required =
                |name: &str| required.is_some_and(|all| all.iter().any(|n| n == name));
            for (name, schema) in schema["properties"].as_object().into_iter().flatten() {
                let value = properties.get(name);
                if value.is_some() || is_required(name) {
                    let path = match path {
                        "" => name.clone(),
                        path => format!("{path}.{name}"),
                    };
                    check(schema, value, &path, problems);
                }
            }
        }
        _ => {}
    }
    is_type
}
