use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Clone, Serialize)]
pub struct WordTiming {
    pub text: String,
    pub start: f64,
    pub end: f64,
}

pub fn split_words(text: &str) -> Vec<String> {
    text.split_whitespace().map(|word| word.to_string()).collect()
}

pub fn estimate_word_timings(text: &str, duration: f64) -> Vec<WordTiming> {
    let words = split_words(text);
    let total_chars: usize = words.iter().map(|word| word.len().max(1)).sum::<usize>().max(1);
    let safe_duration = duration.max(0.05);
    let mut cursor = 0.0;
    words
        .into_iter()
        .map(|word| {
            let span = (word.len().max(1) as f64 / total_chars as f64) * safe_duration;
            let start = cursor;
            cursor += span;
            WordTiming {
                text: word,
                start,
                end: cursor,
            }
        })
        .collect()
}

fn normalize_token(value: &str) -> String {
    value
        .to_lowercase()
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect()
}

pub fn timings_from_alignment(text: &str, alignment: &Value) -> Vec<WordTiming> {
    let words = split_words(text);
    let characters = alignment
        .get("characters")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let starts = alignment
        .get("character_start_times_seconds")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let ends = alignment
        .get("character_end_times_seconds")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if characters.is_empty() || characters.len() != starts.len() {
        return Vec::new();
    }
    let joined: String = characters
        .iter()
        .map(|item| item.as_str().unwrap_or("").to_string())
        .collect();
    let mut result = Vec::new();
    let mut search_from = 0usize;
    for word in &words {
        if let Some(index) = joined[search_from..].find(word) {
            let abs = search_from + index;
            let last = (abs + word.len().saturating_sub(1)).min(characters.len().saturating_sub(1));
            let start = starts.get(abs).and_then(|v| v.as_f64()).unwrap_or(0.0);
            let end = ends
                .get(last)
                .and_then(|v| v.as_f64())
                .or_else(|| starts.get(last).and_then(|v| v.as_f64()))
                .unwrap_or(0.0);
            result.push(Some(WordTiming {
                text: word.clone(),
                start,
                end,
            }));
            search_from = abs + word.len();
        } else {
            result.push(None);
        }
    }
    if result.iter().any(|item| item.is_none()) {
        return Vec::new();
    }
    result.into_iter().flatten().collect()
}

pub fn timings_from_word_segments(text: &str, segments: &Value) -> Vec<WordTiming> {
    let words = split_words(text);
    let items = segments.as_array().cloned().unwrap_or_default();
    if words.is_empty() || items.is_empty() {
        return Vec::new();
    }
    let mut result: Vec<Option<WordTiming>> = Vec::new();
    let mut search_from = 0usize;
    for word in &words {
        let needle = normalize_token(word);
        let mut found = None;
        for (index, item) in items.iter().enumerate().skip(search_from) {
            let hay = normalize_token(
                item.get("text")
                    .or_else(|| item.get("word"))
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
            );
            if needle.is_empty() || hay == needle || hay.contains(&needle) || needle.contains(&hay) {
                found = Some(index);
                break;
            }
        }
        if let Some(index) = found {
            let item = &items[index];
            let start = item
                .get("start")
                .or_else(|| item.get("start_s"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let end = item
                .get("end")
                .or_else(|| item.get("stop_s"))
                .or_else(|| item.get("start"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            result.push(Some(WordTiming {
                text: word.clone(),
                start,
                end,
            }));
            search_from = index + 1;
        } else {
            result.push(None);
        }
    }
    if result.iter().any(|item| item.is_none()) {
        if items.len() == words.len() {
            return words
                .into_iter()
                .enumerate()
                .map(|(index, word)| {
                    let item = &items[index];
                    let start = item
                        .get("start")
                        .or_else(|| item.get("start_s"))
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0);
                    let end = item
                        .get("end")
                        .or_else(|| item.get("stop_s"))
                        .or_else(|| item.get("start"))
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0);
                    WordTiming {
                        text: word,
                        start,
                        end,
                    }
                })
                .collect();
        }
        return Vec::new();
    }
    result.into_iter().flatten().collect()
}
