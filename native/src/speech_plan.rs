//! Read-aloud planning: sentence ranges, arXiv-to-page alignment, and word timing.

use crate::speech_headings::{heading_range_at, heading_starts_inside, HeadingRange};
use crate::speech_skip::{ends_spoken_sentence, FrontMatterRange, SpeechWord};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SentenceRange {
    pub start: usize,
    pub end: usize,
    #[serde(default)]
    pub heading: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimedWord {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub start: Option<f64>,
    #[serde(default)]
    pub end: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RangeTiming {
    pub text: String,
    pub start: f64,
    pub end: f64,
    pub index: usize,
}

pub fn shift_timings(timings: &[RangeTiming], lead_seconds: f64) -> Vec<RangeTiming> {
    let lead = if lead_seconds.is_finite() && lead_seconds > 0.0 {
        lead_seconds
    } else {
        0.0
    };
    if lead == 0.0 {
        return timings.to_vec();
    }
    timings
        .iter()
        .map(|item| RangeTiming {
            text: item.text.clone(),
            start: item.start + lead,
            end: item.end + lead,
            index: item.index,
        })
        .collect()
}

pub fn pace_range(provider: &str, engine: &str) -> Option<(f64, f64, f64)> {
    if provider == "elevenlabs" {
        return Some((0.7, 1.2, 0.05));
    }
    if provider == "openai" || provider == "custom" {
        return Some((0.5, 2.0, 0.05));
    }
    if provider == "gradium" || (provider == "local" && engine == "kokoro") {
        return Some((0.5, 2.0, 0.05));
    }
    None
}

fn normalize_spoken_token(value: &str) -> String {
    value
        .to_lowercase()
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect()
}

fn hyphenated(value: &str) -> bool {
    value.chars().any(|ch| matches!(ch, '-' | '‐' | '‑' | '–'))
}

pub fn tokens_match(left: &str, right: &str) -> bool {
    let a = normalize_spoken_token(left);
    let b = normalize_spoken_token(right);
    if a.is_empty() && b.is_empty() {
        return true;
    }
    if a.is_empty() || b.is_empty() {
        return false;
    }
    if a == b {
        return true;
    }
    (hyphenated(left) || hyphenated(right)) && (a.starts_with(&b) || b.starts_with(&a))
}

fn keeps_spoken_word(display_text: &str, spoken_text: &str) -> bool {
    let display = normalize_spoken_token(display_text);
    let spoken = normalize_spoken_token(spoken_text);
    if display.is_empty() || spoken.is_empty() || display == spoken {
        return false;
    }
    spoken.starts_with(&display) && display_text.chars().last().map(|ch| matches!(ch, '-' | '‐' | '‑' | '–')).unwrap_or(false)
}

fn spoken_index(index: usize, skip_authors: bool, front: Option<&FrontMatterRange>) -> usize {
    if skip_authors {
        if let Some(front) = front {
            if index >= front.title_end && index < front.abstract_index {
                return front.abstract_index;
            }
        }
    }
    index
}

pub fn sentence_ranges(
    words: &[SpeechWord],
    limit: usize,
    from_index: usize,
    skip_authors: bool,
    front: Option<&FrontMatterRange>,
    headings: &[HeadingRange],
) -> Vec<SentenceRange> {
    let mut ranges = Vec::new();
    let limit = limit.min(words.len());
    let mut index = spoken_index(from_index, skip_authors, front);
    if index >= limit {
        return ranges;
    }
    while index < limit {
        if let Some(heading) = heading_range_at(headings, index) {
            if heading.end > heading.start {
                let heading_end = limit.min(heading.end);
                ranges.push(SentenceRange {
                    start: heading.start,
                    end: heading_end,
                    heading: true,
                });
                index = spoken_index(heading_end, skip_authors, front);
                continue;
            }
        }
        let start = index;
        while index < limit {
            let at_title_end = skip_authors
                && front
                    .map(|front| index + 1 == front.title_end)
                    .unwrap_or(false);
            let next_is_heading = index + 1 < limit && heading_starts_inside(headings, index + 1);
            let text = words.get(index).map(|word| word.text.as_str()).unwrap_or("");
            let next = if index + 1 < limit {
                words.get(index + 1).map(|word| word.text.as_str()).unwrap_or("")
            } else {
                ""
            };
            if ends_spoken_sentence(text, next) || index == limit - 1 || at_title_end || next_is_heading {
                index += 1;
                break;
            }
            index += 1;
        }
        ranges.push(SentenceRange {
            start,
            end: index,
            heading: false,
        });
        index = spoken_index(index, skip_authors, front);
    }
    ranges
}

pub fn align_speech_to_display(
    words: &[SpeechWord],
    speech_words: &[String],
    spoken_limit: usize,
    front: Option<&FrontMatterRange>,
) -> Vec<usize> {
    let mut map = Vec::new();
    let mut display_index = 0usize;
    let spoken_limit = spoken_limit.min(words.len());
    for spoken in speech_words {
        let needle = normalize_spoken_token(spoken);
        if needle.is_empty() {
            map.push(display_index.saturating_sub(1));
            continue;
        }
        let mut found = None;
        for i in display_index..spoken_limit {
            if let Some(front) = front {
                if i >= front.title_end && i < front.abstract_index {
                    continue;
                }
            }
            let text = words.get(i).map(|word| word.text.as_str()).unwrap_or("");
            if tokens_match(text, spoken) {
                found = Some(i);
                break;
            }
        }
        let found = found.unwrap_or_else(|| spoken_limit.saturating_sub(1).min(display_index));
        map.push(found);
        let display_text = words.get(found).map(|word| word.text.as_str()).unwrap_or("");
        if !keeps_spoken_word(display_text, spoken) {
            display_index = found + 1;
        } else {
            display_index = found;
        }
    }
    map
}

pub fn align_timings_to_range(
    words: &[SpeechWord],
    range: &SentenceRange,
    source_words: &[TimedWord],
    buffer_duration: f64,
    engine_duration: f64,
) -> Vec<RangeTiming> {
    let display: Vec<&str> = words
        .get(range.start..range.end.min(words.len()))
        .unwrap_or(&[])
        .iter()
        .map(|word| word.text.as_str())
        .collect();
    let scale = if engine_duration > 0.0 && buffer_duration > 0.0 {
        buffer_duration / engine_duration
    } else {
        1.0
    };
    let mut timings = Vec::new();
    let mut spoken_index = 0usize;
    for (offset, word) in display.iter().enumerate() {
        let needle = normalize_spoken_token(word);
        let mut found = None;
        if needle.is_empty() {
            found = Some(spoken_index.saturating_sub(1));
        } else {
            for i in spoken_index..source_words.len() {
                if tokens_match(word, &source_words[i].text) {
                    found = Some(i);
                    break;
                }
            }
        }
        let item = found
            .and_then(|index| source_words.get(index))
            .or_else(|| source_words.get(spoken_index.min(source_words.len().saturating_sub(1))));
        let fallback_start = (offset as f64 / display.len().max(1) as f64) * buffer_duration;
        let fallback_end = ((offset + 1) as f64 / display.len().max(1) as f64) * buffer_duration;
        let start = item
            .and_then(|item| item.start)
            .map(|value| value * scale)
            .unwrap_or(fallback_start);
        let end = item
            .and_then(|item| item.end)
            .map(|value| value * scale)
            .unwrap_or(fallback_end);
        timings.push(RangeTiming {
            text: (*word).to_string(),
            start,
            end: start.max(end),
            index: range.start + offset,
        });
        if let Some(found) = found {
            if !needle.is_empty() {
                let spoken = source_words.get(found).map(|item| item.text.as_str()).unwrap_or("");
                if !keeps_spoken_word(word, spoken) {
                    spoken_index = found + 1;
                } else {
                    spoken_index = found;
                }
            }
        }
    }
    if let Some(first) = timings.first_mut() {
        first.start = first.start.max(0.0);
    }
    if let Some(last) = timings.last_mut() {
        last.end = last.end.max(buffer_duration);
    }
    timings
}

pub fn index_for_time(timings: &[RangeTiming], time: f64) -> i32 {
    if timings.is_empty() {
        return -1;
    }
    if time < timings[0].start {
        return timings[0].index as i32;
    }
    let mut chosen = &timings[0];
    for timing in timings {
        if time + 0.01 < timing.start {
            break;
        }
        chosen = timing;
        if time < timing.end {
            return timing.index as i32;
        }
    }
    chosen.index as i32
}

pub fn next_word_change(timings: &[RangeTiming], time: f64, duration: f64) -> f64 {
    let mut next = duration;
    for timing in timings {
        let start = timing.start - 0.01;
        if start > time && start < next {
            next = start;
        }
        if timing.end > time && timing.end < next {
            next = timing.end;
        }
    }
    (next - time).max(0.0)
}

pub fn chunk_index_for_word(ranges: &[SentenceRange], word_index: usize) -> i32 {
    ranges
        .iter()
        .position(|range| word_index >= range.start && word_index < range.end)
        .map(|index| index as i32)
        .unwrap_or(-1)
}

pub fn offset_for_word(timings: &[RangeTiming], word_index: usize) -> f64 {
    timings
        .iter()
        .find(|timing| timing.index == word_index)
        .map(|timing| timing.start.max(0.0))
        .unwrap_or(0.0)
}

pub fn speech_index_for_display(speech_to_display: &[usize], speech_len: usize, display_index: usize) -> usize {
    if speech_to_display.is_empty() {
        return display_index;
    }
    speech_to_display
        .iter()
        .position(|mapped| *mapped >= display_index)
        .unwrap_or(speech_len)
}
