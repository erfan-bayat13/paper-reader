use chrono::Utc;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

fn text_of(value: &Value) -> String {
    match value {
        Value::String(text) => text.trim().to_string(),
        Value::Number(number) => number.to_string(),
        _ => String::new(),
    }
}

fn normalize_note(note: &Value, index: usize) -> Option<Value> {
    if let Some(text) = note.as_str() {
        let text = text.trim();
        return if text.is_empty() { None } else { Some(json!({ "id": format!("note-{}", index + 1), "text": text })) };
    }
    let text = ["text", "body", "content", "note"]
        .iter()
        .find_map(|key| note.get(*key).map(text_of).filter(|value| !value.is_empty()))?;
    let mut item = json!({
        "id": note.get("id").map(text_of).filter(|value| !value.is_empty()).unwrap_or_else(|| format!("note-{}", index + 1)),
        "text": text,
    });
    for key in ["paperId", "paperTitle", "createdAt", "updatedAt", "source"] {
        if let Some(value) = note.get(key).map(text_of).filter(|value| !value.is_empty()) {
            item[key] = json!(value);
        }
    }
    if let Some(page) = note.get("page") {
        if !page.is_null() && page.as_str() != Some("") {
            item["page"] = page.clone();
        }
    }
    Some(item)
}

fn normalize_highlight(highlight: &Value, index: usize) -> Option<Value> {
    if let Some(text) = highlight.as_str() {
        let text = text.trim();
        return if text.is_empty() { None } else { Some(json!({ "id": format!("highlight-{}", index + 1), "text": text })) };
    }
    let text = ["text", "quote", "content", "excerpt"]
        .iter()
        .find_map(|key| highlight.get(*key).map(text_of).filter(|value| !value.is_empty()))?;
    let mut item = json!({
        "id": highlight.get("id").map(text_of).filter(|value| !value.is_empty()).unwrap_or_else(|| format!("highlight-{}", index + 1)),
        "text": text,
    });
    for key in ["paperId", "paperTitle", "color", "note", "createdAt", "source"] {
        if let Some(value) = highlight.get(key).map(text_of).filter(|value| !value.is_empty()) {
            item[key] = json!(value);
        }
    }
    if let Some(page) = highlight.get("page") {
        if !page.is_null() && page.as_str() != Some("") {
            item["page"] = page.clone();
        }
    }
    if let Some(start) = highlight.get("start") {
        item["start"] = start.clone();
    }
    if let Some(end) = highlight.get("end") {
        item["end"] = end.clone();
    }
    Some(item)
}

pub fn collect_from_record(record: &Value) -> (Vec<Value>, Vec<Value>) {
    let mut notes = Vec::new();
    let mut highlights = Vec::new();
    if let Some(items) = record.get("notes").and_then(|v| v.as_array()) {
        for (index, note) in items.iter().enumerate() {
            if let Some(item) = normalize_note(note, index) {
                notes.push(item);
            }
        }
    }
    if let Some(items) = record.get("highlights").and_then(|v| v.as_array()) {
        for (index, highlight) in items.iter().enumerate() {
            if let Some(item) = normalize_highlight(highlight, index) {
                highlights.push(item);
            }
        }
    }
    if let Some(comments) = record.get("comments").and_then(|v| v.as_array()) {
        for comment in comments {
            let highlight_id = comment.get("highlightId").and_then(|v| v.as_str()).unwrap_or("");
            let body = comment.get("body").or_else(|| comment.get("text")).map(text_of).unwrap_or_default();
            if let Some(highlight) = highlights.iter_mut().find(|item| item.get("id").and_then(|v| v.as_str()) == Some(highlight_id)) {
                if highlight.get("note").is_none() && !body.is_empty() {
                    highlight["note"] = json!(body);
                }
            }
        }
    }
    (notes, highlights)
}

pub fn write_export(record: &Value, out_dir: &Path) -> Result<Value, String> {
    let (notes, highlights) = collect_from_record(record);
    fs::create_dir_all(out_dir).map_err(|error| error.to_string())?;
    let exported_at = Utc::now().to_rfc3339();
    let payload = json!({
        "version": 1,
        "exportedAt": exported_at,
        "app": "Paper Reader",
        "paper": null,
        "notes": notes,
        "highlights": highlights,
    });
    let json_path = out_dir.join("notes-and-highlights.json");
    let md_path = out_dir.join("notes-and-highlights.md");
    fs::write(&json_path, serde_json::to_vec_pretty(&payload).unwrap_or_default()).map_err(|error| error.to_string())?;
    fs::write(&md_path, format_markdown(&payload)).map_err(|error| error.to_string())?;
    Ok(json!({
        "ok": true,
        "mdPath": md_path,
        "jsonPath": json_path,
        "notes": payload["notes"].as_array().map(|v| v.len()).unwrap_or(0),
        "highlights": payload["highlights"].as_array().map(|v| v.len()).unwrap_or(0),
    }))
}

fn format_markdown(payload: &Value) -> String {
    let mut lines = vec![
        "# Paper Reader notes and highlights".to_string(),
        String::new(),
        format!("Exported: {}", payload.get("exportedAt").and_then(|v| v.as_str()).unwrap_or("")),
        String::new(),
        "Paper: none open".to_string(),
        String::new(),
        "## Notes".to_string(),
        String::new(),
    ];
    let notes = payload.get("notes").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    if notes.is_empty() {
        lines.push("No notes.".into());
    } else {
        for (index, note) in notes.iter().enumerate() {
            lines.push(format!("{}. {}", index + 1, note.get("text").and_then(|v| v.as_str()).unwrap_or("")));
        }
    }
    lines.push(String::new());
    lines.push("## Highlights".into());
    lines.push(String::new());
    let highlights = payload.get("highlights").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    if highlights.is_empty() {
        lines.push("No highlights.".into());
    } else {
        for (index, highlight) in highlights.iter().enumerate() {
            lines.push(format!("{}. {}", index + 1, highlight.get("text").and_then(|v| v.as_str()).unwrap_or("")));
            if let Some(note) = highlight.get("note").and_then(|v| v.as_str()) {
                lines.push(format!("   Note: {note}"));
            }
        }
    }
    lines.push(String::new());
    lines.join("\n")
}
