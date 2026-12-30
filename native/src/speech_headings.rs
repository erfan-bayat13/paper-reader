use crate::speech_skip::{normalize_token, SpeechWord};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::OnceLock;

fn cached_regex(lock: &'static OnceLock<Regex>, pattern: &'static str) -> &'static Regex {
    lock.get_or_init(|| Regex::new(pattern).expect("heading pattern"))
}

pub const HEADING_PAUSE_SECONDS: f64 = 0.4;
pub const HEADING_PACE_SCALE: f64 = 0.85;

fn token_text(word: &SpeechWord) -> &str {
    &word.text
}

fn font_size_of(word: &SpeechWord) -> f64 {
    word.font_size.filter(|size| size.is_finite() && *size > 0.0).unwrap_or(0.0)
}

fn line_key(word: &SpeechWord) -> String {
    match word.line.as_ref() {
        Some(serde_json::Value::String(line)) if !line.is_empty() => line.clone(),
        Some(serde_json::Value::Number(line)) => line.to_string(),
        _ => String::new(),
    }
}

fn median(values: &[f64]) -> f64 {
    let mut list: Vec<f64> = values.iter().copied().filter(|value| value.is_finite() && *value > 0.0).collect();
    if list.is_empty() {
        return 0.0;
    }
    list.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mid = list.len() / 2;
    if list.len() % 2 == 1 {
        list[mid]
    } else {
        (list[mid - 1] + list[mid]) / 2.0
    }
}

struct LineSlice {
    start: usize,
    end: usize,
    words: Vec<SpeechWord>,
}

fn line_slices(words: &[SpeechWord]) -> Vec<LineSlice> {
    let mut lines = Vec::new();
    let mut index = 0;
    while index < words.len() {
        let key = line_key(&words[index]);
        let start = index;
        index += 1;
        if !key.is_empty() {
            while index < words.len() && line_key(&words[index]) == key {
                index += 1;
            }
        }
        lines.push(LineSlice {
            start,
            end: index,
            words: words[start..index].to_vec(),
        });
    }
    lines
}

pub fn body_font_size(words: &[SpeechWord]) -> f64 {
    let mut sizes = Vec::new();
    for line in line_slices(words) {
        if line.words.len() < 6 {
            continue;
        }
        for word in &line.words {
            let size = font_size_of(word);
            if size > 0.0 {
                sizes.push(size);
            }
        }
    }
    if !sizes.is_empty() {
        return median(&sizes);
    }
    for word in words {
        let size = font_size_of(word);
        if size > 0.0 {
            sizes.push(size);
        }
    }
    median(&sizes)
}

fn joined_text(words: &[SpeechWord]) -> String {
    words
        .iter()
        .map(token_text)
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn looks_like_author_line(words: &[SpeechWord]) -> bool {
    let joined = joined_text(words);
    if joined.is_empty() {
        return false;
    }
    if joined.contains('@') {
        return true;
    }
    static AUTHOR: OnceLock<Regex> = OnceLock::new();
    cached_regex(
        &AUTHOR,
        r"(?i)\b(affiliation|email|university|institute|department|college|laboratory|correspondence|preprint)\b",
    )
    .is_match(&joined)
}

fn numbered_heading(text: &str) -> bool {
    static NUMBERED: OnceLock<Regex> = OnceLock::new();
    cached_regex(&NUMBERED, r"^(?:\d+(?:\.\d+)*|[A-Z](?:\.\d+)+)\.?\s+[A-Za-z]").is_match(text.trim())
}

fn named_heading(text: &str) -> bool {
    static NAMED: OnceLock<Regex> = OnceLock::new();
    cached_regex(
        &NAMED,
        r"(?i)^(abstract|introduction|related work|background|preliminaries|method|methods|approach|model|experiments?|results?|evaluation|discussion|conclusion|conclusions|references|bibliography|acknowledgements?|acknowledgments?)$",
    )
    .is_match(text.trim().trim_end_matches(':').trim())
}

fn letter_count(text: &str) -> usize {
    text.chars().filter(|ch| ch.is_ascii_alphabetic()).count()
}

fn title_like_line(words: &[SpeechWord]) -> bool {
    let texts: Vec<&str> = words
        .iter()
        .map(token_text)
        .filter(|text| text.chars().any(|ch| ch.is_ascii_alphabetic()))
        .collect();
    if texts.is_empty() {
        return false;
    }
    static SMALL: OnceLock<Regex> = OnceLock::new();
    let small = cached_regex(&SMALL, r"(?i)^(?:a|an|the|of|for|and|or|to|in|on|with|from|by)$");
    let lower = texts
        .iter()
        .filter(|text| {
            text.chars().next().map(|ch| ch.is_ascii_lowercase()).unwrap_or(false) && !small.is_match(text)
        })
        .count();
    lower <= 1.max(texts.len() * 34 / 100)
}

fn line_looks_like_heading(words: &[SpeechWord], body_size: f64) -> bool {
    if words.is_empty() || words.len() > 14 || looks_like_author_line(words) {
        return false;
    }
    let text = joined_text(words);
    if text.is_empty() || letter_count(&text) < 3 {
        return false;
    }
    static YEAR: OnceLock<Regex> = OnceLock::new();
    static SENTENCE_END: OnceLock<Regex> = OnceLock::new();
    if text.contains('%') || cached_regex(&YEAR, r"^\d{4}\b").is_match(&text) {
        return false;
    }
    if cached_regex(&SENTENCE_END, r#"[.!?]["')\]]?$"#).is_match(&text) && !numbered_heading(&text) && !named_heading(&text) {
        return false;
    }
    let sizes: Vec<f64> = words.iter().map(font_size_of).filter(|size| *size > 0.0).collect();
    let size = if sizes.is_empty() { 0.0 } else { median(&sizes) };
    let larger = body_size > 0.0 && size > 0.0 && size >= body_size * 1.12;
    if numbered_heading(&text) && words.len() <= 10 && title_like_line(words) {
        return true;
    }
    if named_heading(&text) && words.len() <= 4 {
        return true;
    }
    static INNER_STOP: OnceLock<Regex> = OnceLock::new();
    larger && words.len() >= 2 && words.len() <= 12 && title_like_line(words) && !cached_regex(&INNER_STOP, r"[.!?].+\S").is_match(&text)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeadingRange {
    pub start: usize,
    pub end: usize,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<u32>,
    pub source: String,
}

pub fn detect_pdf_heading_ranges(words: &[SpeechWord]) -> Vec<HeadingRange> {
    let body = body_font_size(words);
    line_slices(words)
        .into_iter()
        .filter(|line| line_looks_like_heading(&line.words, body))
        .map(|line| HeadingRange {
            start: line.start,
            end: line.end,
            text: joined_text(&line.words),
            level: None,
            source: "pdf".into(),
        })
        .collect()
}

fn tokens_match(left: &SpeechWord, right: &str) -> bool {
    let a = normalize_token(left).to_lowercase().chars().filter(|ch| ch.is_ascii_alphanumeric()).collect::<String>();
    let b: String = right.to_lowercase().chars().filter(|ch| ch.is_ascii_alphanumeric()).collect();
    if a.is_empty() && b.is_empty() {
        return true;
    }
    !a.is_empty() && !b.is_empty() && a == b
}

fn match_heading_at(words: &[SpeechWord], index: usize, tokens: &[String]) -> bool {
    if tokens.is_empty() || index + tokens.len() > words.len() {
        return false;
    }
    tokens
        .iter()
        .enumerate()
        .all(|(offset, token)| tokens_match(&words[index + offset], token))
}

pub fn find_heading_ranges_in_words(words: &[SpeechWord], headings: &[serde_json::Value]) -> Vec<HeadingRange> {
    let mut ranges = Vec::new();
    let mut from = 0usize;
    for heading in headings {
        let text = heading
            .get("text")
            .and_then(|v| v.as_str())
            .or_else(|| heading.as_str())
            .unwrap_or("");
        let tokens: Vec<String> = text.split_whitespace().map(|part| part.to_string()).collect();
        if tokens.is_empty() {
            continue;
        }
        if words.len() < tokens.len() {
            continue;
        }
        for i in from..=words.len() - tokens.len() {
            if !match_heading_at(words, i, &tokens) {
                continue;
            }
            ranges.push(HeadingRange {
                start: i,
                end: i + tokens.len(),
                text: text.to_string(),
                level: heading.get("level").and_then(|v| v.as_u64()).map(|v| v as u32),
                source: "html".into(),
            });
            from = i + tokens.len();
            break;
        }
    }
    ranges
}

pub fn map_speech_ranges_to_display(
    speech_ranges: &[HeadingRange],
    speech_to_display: &[usize],
    display_count: usize,
) -> Vec<HeadingRange> {
    speech_ranges
        .iter()
        .filter_map(|range| {
            let start = if speech_to_display.is_empty() {
                range.start
            } else {
                speech_to_display[range.start.min(speech_to_display.len() - 1)]
            };
            let last_speech = range.end.saturating_sub(1).max(range.start);
            let last_display = if speech_to_display.is_empty() {
                last_speech
            } else {
                speech_to_display[last_speech.min(speech_to_display.len() - 1)]
            };
            let mut end = last_display.saturating_add(1).max(start + 1);
            if display_count > 0 {
                end = end.min(display_count);
            }
            if end <= start {
                return None;
            }
            Some(HeadingRange {
                start,
                end,
                text: range.text.clone(),
                level: range.level,
                source: range.source.clone(),
            })
        })
        .collect()
}

pub fn heading_range_at(ranges: &[HeadingRange], index: usize) -> Option<HeadingRange> {
    ranges.iter().find(|range| range.start == index).cloned()
}

pub fn heading_starts_inside(ranges: &[HeadingRange], index: usize) -> bool {
    ranges.iter().any(|range| range.start == index)
}

pub fn heading_pace(pace: f64, min: f64, max: f64) -> f64 {
    let body = if pace.is_finite() && pace > 0.0 { pace } else { 1.0 };
    let next = body * HEADING_PACE_SCALE;
    next.max(min).min(max)
}

#[derive(Debug, Clone, Deserialize)]
pub struct MeasuredWord {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub page: String,
    #[serde(default)]
    pub top: Option<f64>,
    #[serde(default)]
    pub height: f64,
    #[serde(default, rename = "fontSize")]
    pub font_size: f64,
}

pub fn assign_word_lines(words: &[MeasuredWord]) -> Vec<SpeechWord> {
    let mut line_tops: HashMap<String, (f64, usize)> = HashMap::new();
    words
        .iter()
        .map(|word| {
            let page = word.page.clone();
            let mut line = format!("{page}:none");
            if let Some(top) = word.top {
                let height = if word.height != 0.0 { word.height } else { 12.0 };
                let tolerance = 3.0_f64.max(height * 0.45);
                let next_id = line_tops.get(&page).map(|bucket| bucket.1 + 1).unwrap_or(0);
                let start_new = match line_tops.get(&page) {
                    Some(bucket) => (top - bucket.0).abs() > tolerance,
                    None => true,
                };
                if start_new {
                    line_tops.insert(page.clone(), (top, next_id));
                }
                let id = line_tops.get(&page).map(|bucket| bucket.1).unwrap_or(0);
                line = format!("{page}:{id}");
            }
            SpeechWord {
                text: word.text.clone(),
                page: Some(serde_json::Value::String(page)),
                line: Some(serde_json::Value::String(line)),
                font_size: Some(if word.font_size != 0.0 { word.font_size } else { 0.0 }),
            }
        })
        .collect()
}

pub fn filter_heading_ranges(
    ranges: &[HeadingRange],
    limit: usize,
    front: Option<&crate::speech_skip::FrontMatterRange>,
) -> Vec<HeadingRange> {
    ranges
        .iter()
        .filter(|range| {
            if range.end <= range.start {
                return false;
            }
            if range.start >= limit {
                return false;
            }
            if let Some(front) = front {
                if range.start >= front.title_end && range.start < front.abstract_index {
                    return false;
                }
            }
            true
        })
        .cloned()
        .collect()
}
