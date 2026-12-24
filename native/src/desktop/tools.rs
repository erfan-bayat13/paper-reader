//! Search, citation text, and annotation helpers for the Rust window.

#[path = "../../speech-wasm/src/citation.rs"]
mod citation;
#[path = "../../speech-wasm/src/paper_search.rs"]
mod paper_search;

use crate::desktop::pdf::PlacedWord;
use serde_json::{json, Value};

pub use citation::{extract_citation_details, CitationDetails};
pub use paper_search::{find_matches, normalize_query, SearchMatch};

pub fn joined_word_text(words: &[PlacedWord]) -> String {
    words
        .iter()
        .map(|word| word.text.as_str())
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn word_offsets(words: &[PlacedWord]) -> Vec<(usize, usize)> {
    let mut offsets = Vec::with_capacity(words.len());
    let mut cursor = 0usize;
    for word in words {
        let len = word.text.encode_utf16().count();
        offsets.push((cursor, cursor + len));
        cursor += len + 1;
    }
    offsets
}

pub fn words_overlapping(offsets: &[(usize, usize)], start: usize, end: usize) -> Vec<usize> {
    offsets
        .iter()
        .enumerate()
        .filter_map(|(index, (word_start, word_end))| {
            if *word_start < end && start < *word_end {
                Some(index)
            } else {
                None
            }
        })
        .collect()
}

pub fn page_texts(words: &[PlacedWord], page_count: usize) -> Vec<String> {
    let mut pages = vec![String::new(); page_count.max(1)];
    let mut last_page = None;
    let mut last_y = 0.0f32;
    for word in words {
        let Some(text) = pages.get_mut(word.page) else { continue };
        if last_page == Some(word.page) {
            if (word.y - last_y).abs() > 4.0 {
                text.push('\n');
            } else if !text.is_empty() {
                text.push(' ');
            }
        }
        text.push_str(&word.text);
        last_page = Some(word.page);
        last_y = word.y;
    }
    pages
}

pub fn selection_range(words: &[PlacedWord], start: usize, end: usize) -> Option<(String, usize, usize)> {
    if words.is_empty() {
        return None;
    }
    let from = start.min(end).min(words.len() - 1);
    let to = start.max(end).min(words.len() - 1);
    let offsets = word_offsets(words);
    let text = words[from..=to]
        .iter()
        .map(|word| word.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    if text.trim().is_empty() {
        return None;
    }
    Some((text, offsets[from].0, offsets[to].1))
}

pub fn new_id(prefix: &str) -> String {
    format!("{prefix}-{}", uuid::Uuid::new_v4())
}

pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339()
}

pub fn paper_notes<'a>(state: &'a Value, paper_id: &str) -> Vec<&'a Value> {
    state
        .get("notes")
        .and_then(|value| value.as_array())
        .map(|notes| {
            notes
                .iter()
                .filter(|note| note.get("paperId").and_then(|value| value.as_str()).unwrap_or("default") == paper_id)
                .collect()
        })
        .unwrap_or_default()
}

pub fn paper_highlights<'a>(state: &'a Value, paper_id: &str) -> Vec<&'a Value> {
    state
        .get("highlights")
        .and_then(|value| value.as_array())
        .map(|highlights| {
            highlights
                .iter()
                .filter(|item| item.get("paperId").and_then(|value| value.as_str()).unwrap_or("default") == paper_id)
                .collect()
        })
        .unwrap_or_default()
}

pub fn highlight_color(name: &str) -> [u8; 3] {
    match name {
        "green" | "#b6e89a" => [182, 232, 154],
        "blue" | "#9fd4f5" => [159, 212, 245],
        "pink" | "#f7b6d2" => [247, 182, 210],
        "orange" | "#ffc48a" => [255, 196, 138],
        _ => [255, 229, 102],
    }
}

pub fn note_value(paper_id: &str, body: &str) -> Value {
    let now = now_iso();
    json!({
        "id": new_id("note"),
        "paperId": paper_id,
        "body": body,
        "createdAt": now,
        "updatedAt": now,
    })
}

pub fn highlight_value(paper_id: &str, text: &str, start: usize, end: usize, color: &str) -> Value {
    json!({
        "id": new_id("highlight"),
        "paperId": paper_id,
        "text": text,
        "start": start,
        "end": end,
        "color": color,
        "createdAt": now_iso(),
    })
}
