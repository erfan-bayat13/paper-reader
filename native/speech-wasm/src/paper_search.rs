//! Case-insensitive paper search. Whitespace in the query matches any gap.
//! Match offsets are UTF-16 code units, the same indices the reader uses.

use regex::Regex;
use serde::Serialize;

#[derive(Serialize)]
pub struct SearchMatch {
    pub start: usize,
    pub end: usize,
    pub text: String,
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn byte_at_utf16(text: &str, index: usize) -> usize {
    let mut seen = 0;
    for (byte, ch) in text.char_indices() {
        if seen >= index {
            return byte;
        }
        seen += ch.len_utf16();
    }
    text.len()
}

pub fn normalize_query(query: &str) -> String {
    query.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn find_matches(text: &str, query: &str) -> Vec<SearchMatch> {
    let normalized = normalize_query(query);
    if normalized.is_empty() {
        return Vec::new();
    }
    let pattern = normalized
        .split(' ')
        .map(regex::escape)
        .collect::<Vec<_>>()
        .join(r"\s+");
    let Ok(regex) = Regex::new(&format!("(?i){pattern}")) else {
        return Vec::new();
    };
    let mut matches = Vec::new();
    let mut search_from = 0;
    while search_from <= text.len() {
        let Some(found) = regex.find(&text[search_from..]) else {
            break;
        };
        let start = search_from + found.start();
        let end = search_from + found.end();
        matches.push(SearchMatch {
            start: utf16_len(&text[..start]),
            end: utf16_len(&text[..end]),
            text: text[start..end].to_string(),
        });
        if found.end() == found.start() {
            search_from = start
                + text[start..]
                    .chars()
                    .next()
                    .map(|ch| ch.len_utf8())
                    .unwrap_or(1);
        } else {
            search_from = end;
        }
    }
    matches
}

pub fn snippet_around(text: &str, start: usize, end: usize, radius: usize) -> String {
    let length = utf16_len(text);
    let start = start.min(length);
    let end = end.min(length).max(start);
    let from = start.saturating_sub(radius);
    let to = (end + radius).min(length);
    let slice = &text[byte_at_utf16(text, from)..byte_at_utf16(text, to)];
    let mut snippet = slice.split_whitespace().collect::<Vec<_>>().join(" ");
    if from > 0 {
        snippet = format!("…{snippet}");
    }
    if to < length {
        snippet.push('…');
    }
    snippet
}
