use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_NOTE_LENGTH: usize = 20000;
const MAX_HIGHLIGHT_TEXT: usize = 8000;
const MAX_ID_LENGTH: usize = 80;
const MAX_PAPER_ID_LENGTH: usize = 200;
const MAX_ITEMS: usize = 5000;
const MAX_EXPLANATION_TEXT: usize = 20000;

fn as_string(value: &Value, max: usize) -> String {
    value.as_str().unwrap_or("").chars().take(max).collect()
}

fn as_id(value: &Value) -> String {
    as_string(value, MAX_ID_LENGTH).trim().to_string()
}

fn as_paper_id(value: &Value) -> String {
    let paper_id = as_string(value, MAX_PAPER_ID_LENGTH).trim().to_string();
    if paper_id.is_empty() {
        "default".into()
    } else {
        paper_id
    }
}

fn as_iso(value: &Value) -> String {
    if let Some(text) = value.as_str() {
        if let Ok(parsed) = DateTime::parse_from_rfc3339(text) {
            return parsed.with_timezone(&Utc).to_rfc3339();
        }
        if let Ok(parsed) = text.parse::<DateTime<Utc>>() {
            return parsed.to_rfc3339();
        }
    }
    Utc::now().to_rfc3339()
}

fn as_offset(value: &Value) -> Option<i64> {
    let number = value.as_f64()?;
    if !number.is_finite() {
        return None;
    }
    let offset = number.trunc() as i64;
    if offset < 0 {
        None
    } else {
        Some(offset)
    }
}

pub fn empty_state() -> Value {
    json!({
        "version": 1,
        "notes": [],
        "highlights": [],
        "comments": [],
        "explanations": [],
    })
}

fn normalize_note(raw: &Value) -> Option<Value> {
    if !raw.is_object() {
        return None;
    }
    let id = as_id(raw.get("id").unwrap_or(&Value::Null));
    let body = as_string(raw.get("body").unwrap_or(&Value::Null), MAX_NOTE_LENGTH).trim().to_string();
    if id.is_empty() || body.is_empty() {
        return None;
    }
    let created = as_iso(raw.get("createdAt").unwrap_or(&Value::Null));
    Some(json!({
        "id": id,
        "paperId": as_paper_id(raw.get("paperId").unwrap_or(&Value::Null)),
        "body": body,
        "createdAt": created,
        "updatedAt": as_iso(raw.get("updatedAt").unwrap_or(&Value::String(created.clone()))),
    }))
}

fn normalize_highlight(raw: &Value) -> Option<Value> {
    if !raw.is_object() {
        return None;
    }
    let id = as_id(raw.get("id").unwrap_or(&Value::Null));
    let text = as_string(raw.get("text").unwrap_or(&Value::Null), MAX_HIGHLIGHT_TEXT).trim().to_string();
    if id.is_empty() || text.is_empty() {
        return None;
    }
    let color = as_string(raw.get("color").unwrap_or(&Value::Null), 32).trim().to_string();
    let mut highlight = json!({
        "id": id,
        "paperId": as_paper_id(raw.get("paperId").unwrap_or(&Value::Null)),
        "text": text,
        "color": if color.is_empty() { "yellow".to_string() } else { color },
        "createdAt": as_iso(raw.get("createdAt").unwrap_or(&Value::Null)),
    });
    if let (Some(start), Some(end)) = (
        as_offset(raw.get("start").unwrap_or(&Value::Null)),
        as_offset(raw.get("end").unwrap_or(&Value::Null)),
    ) {
        if end > start {
            highlight["start"] = json!(start);
            highlight["end"] = json!(end);
        }
    }
    Some(highlight)
}

fn normalize_comment(raw: &Value) -> Option<Value> {
    if !raw.is_object() {
        return None;
    }
    let id = as_id(raw.get("id").unwrap_or(&Value::Null));
    let highlight_id = as_id(raw.get("highlightId").unwrap_or(&Value::Null));
    let body = as_string(raw.get("body").unwrap_or(&Value::Null), MAX_NOTE_LENGTH).trim().to_string();
    if id.is_empty() || highlight_id.is_empty() || body.is_empty() {
        return None;
    }
    Some(json!({
        "id": id,
        "highlightId": highlight_id,
        "paperId": as_paper_id(raw.get("paperId").unwrap_or(&Value::Null)),
        "body": body,
        "createdAt": as_iso(raw.get("createdAt").unwrap_or(&Value::Null)),
    }))
}

fn normalize_explanation(raw: &Value) -> Option<Value> {
    if !raw.is_object() {
        return None;
    }
    let id = as_id(raw.get("id").unwrap_or(&Value::Null));
    let source = as_string(raw.get("source").unwrap_or(&Value::Null), MAX_HIGHLIGHT_TEXT).trim().to_string();
    let question = as_string(raw.get("question").unwrap_or(&Value::Null), MAX_NOTE_LENGTH).trim().to_string();
    if id.is_empty() || (source.is_empty() && question.is_empty()) {
        return None;
    }
    Some(json!({
        "id": id,
        "paperId": as_paper_id(raw.get("paperId").unwrap_or(&Value::Null)),
        "source": if source.is_empty() { question.clone() } else { source },
        "question": if question.is_empty() { raw.get("source").and_then(|v| v.as_str()).unwrap_or("").to_string() } else { question },
        "answer": as_string(raw.get("answer").unwrap_or(&Value::Null), MAX_EXPLANATION_TEXT).trim(),
        "createdAt": as_iso(raw.get("createdAt").unwrap_or(&Value::Null)),
    }))
}

fn unique_by_id(items: Vec<Value>) -> Vec<Value> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if !seen.insert(id) {
            continue;
        }
        out.push(item);
    }
    out
}

pub fn normalize_state(raw: &Value) -> Value {
    if !raw.is_object() {
        return empty_state();
    }
    let notes = unique_by_id(
        raw.get("notes")
            .and_then(|v| v.as_array())
            .map(|items| items.iter().filter_map(normalize_note).collect())
            .unwrap_or_default(),
    );
    let highlights = unique_by_id(
        raw.get("highlights")
            .and_then(|v| v.as_array())
            .map(|items| items.iter().filter_map(normalize_highlight).collect())
            .unwrap_or_default(),
    );
    let comments = unique_by_id(
        raw.get("comments")
            .and_then(|v| v.as_array())
            .map(|items| items.iter().filter_map(normalize_comment).collect())
            .unwrap_or_default(),
    );
    let explanations = unique_by_id(
        raw.get("explanations")
            .and_then(|v| v.as_array())
            .map(|items| items.iter().filter_map(normalize_explanation).collect())
            .unwrap_or_default(),
    );
    json!({
        "version": 1,
        "notes": notes.into_iter().take(MAX_ITEMS).collect::<Vec<_>>(),
        "highlights": highlights.into_iter().take(MAX_ITEMS).collect::<Vec<_>>(),
        "comments": comments.into_iter().take(MAX_ITEMS).collect::<Vec<_>>(),
        "explanations": explanations.into_iter().take(MAX_ITEMS).collect::<Vec<_>>(),
    })
}

pub struct AnnotationStore {
    path: PathBuf,
}

impl AnnotationStore {
    pub fn new(path: impl AsRef<Path>) -> Self {
        Self {
            path: path.as_ref().to_path_buf(),
        }
    }

    pub fn load(&self) -> Value {
        match fs::read_to_string(&self.path) {
            Ok(raw) => serde_json::from_str(&raw).map(|value| normalize_state(&value)).unwrap_or_else(|_| empty_state()),
            Err(_) => empty_state(),
        }
    }

    pub fn save(&self, raw: &Value) -> Value {
        let state = normalize_state(raw);
        if let Some(parent) = self.path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let temp = PathBuf::from(format!("{}.tmp", self.path.to_string_lossy()));
        let mut bytes = serde_json::to_vec_pretty(&state).unwrap_or_default();
        bytes.push(b'\n');
        let _ = fs::write(&temp, bytes);
        let _ = fs::rename(&temp, &self.path);
        state
    }
}
