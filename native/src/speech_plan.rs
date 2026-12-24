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

pub fn playback_rate(speed: f64) -> f64 {
    if !speed.is_finite() {
        return 1.0;
    }
    speed.max(0.75).min(2.0)
}

pub fn output_latency(output_latency: f64, base_latency: f64) -> f64 {
    let latency = finite_or_zero(output_latency) + finite_or_zero(base_latency);
    if !latency.is_finite() || latency < 0.0 {
        return 0.0;
    }
    latency.min(0.08)
}

fn finite_or_zero(value: f64) -> f64 {
    if value.is_finite() { value } else { 0.0 }
}

pub fn playback_time(
    has_context: bool,
    playing: bool,
    paused: bool,
    offset: f64,
    context_time: f64,
    started_at: f64,
    speed: f64,
    raw_output_latency: f64,
    raw_base_latency: f64,
) -> f64 {
    if !has_context || !playing || paused {
        return offset;
    }
    let rate = playback_rate(speed);
    let elapsed = (context_time - started_at) * rate;
    (offset + elapsed - output_latency(raw_output_latency, raw_base_latency) * rate).max(0.0)
}

#[derive(Debug, Clone, Serialize)]
pub struct HighlightTick {
    pub done: bool,
    pub index: i32,
    #[serde(rename = "delayMs")]
    pub delay_ms: f64,
}

pub fn highlight_tick(time: f64, duration: f64, timings: &[RangeTiming], speed: f64) -> HighlightTick {
    if time >= duration {
        return HighlightTick {
            done: true,
            index: -1,
            delay_ms: 0.0,
        };
    }
    let rate = playback_rate(speed);
    let delay_ms = (next_word_change(timings, time, duration) / rate) * 1000.0;
    HighlightTick {
        done: false,
        index: index_for_time(timings, time),
        delay_ms: (delay_ms + 2.0).max(4.0),
    }
}

pub fn highlight_role(word_index: usize, active_index: i32) -> &'static str {
    if active_index < 0 {
        return "";
    }
    let active = active_index as usize;
    if word_index == active {
        "active"
    } else if word_index < active {
        "read"
    } else {
        ""
    }
}

pub fn play_start_index(range_start: usize, offset: f64, timings: &[RangeTiming]) -> i32 {
    if offset == 0.0 || !offset.is_finite() {
        return range_start as i32;
    }
    index_for_time(timings, offset)
}

pub fn resume_reaches_end(offset: f64, duration: f64) -> bool {
    offset >= (duration - 0.02).max(0.0)
}

#[derive(Debug, Clone, Serialize)]
pub struct SeekTarget {
    #[serde(rename = "chunkIndex")]
    pub chunk_index: usize,
    pub offset: f64,
}

fn chunk_duration(durations: &[f64], index: usize) -> f64 {
    durations.get(index).copied().unwrap_or(0.0)
}

pub fn seek_target(chunk_index: usize, offset: f64, delta: f64, durations: &[f64]) -> SeekTarget {
    let mut index = chunk_index;
    let mut offset = offset;
    if delta < 0.0 {
        let mut remaining = -delta;
        while index > 0 && offset < remaining {
            remaining -= offset;
            index -= 1;
            offset = chunk_duration(durations, index);
        }
        offset = (offset - remaining).max(0.0);
    } else if delta > 0.0 {
        let mut ahead = delta;
        while index + 1 < durations.len() {
            let left = (chunk_duration(durations, index) - offset).max(0.0);
            if ahead <= left {
                break;
            }
            ahead -= left;
            index += 1;
            offset = 0.0;
        }
        offset = chunk_duration(durations, index).min(offset + ahead);
    }
    SeekTarget { chunk_index: index, offset }
}

#[derive(Debug, Clone, Serialize)]
pub struct SavedPlaybackTarget {
    #[serde(rename = "chunkIndex")]
    pub chunk_index: usize,
    pub offset: f64,
    #[serde(rename = "wordIndex")]
    pub word_index: usize,
}

pub fn saved_playback_target(
    has_position: bool,
    finished: bool,
    ranges: &[SentenceRange],
    word_index: f64,
    readable: usize,
    saved_chunk_index: f64,
    saved_offset: f64,
    has_settings: bool,
    saved_provider: Option<&str>,
    saved_engine: Option<&str>,
    saved_voice: Option<&str>,
    saved_pace: Option<f64>,
    saved_source: &str,
    provider: &str,
    engine: &str,
    voice: &str,
    pace: f64,
    source: &str,
) -> SavedPlaybackTarget {
    let start = SavedPlaybackTarget { chunk_index: 0, offset: 0.0, word_index: 0 };
    if !has_position || finished || ranges.is_empty() {
        return start;
    }
    let coerced = if word_index.is_finite() && word_index != 0.0 { word_index } else { 0.0 };
    let word_index = coerced.max(0.0) as usize;
    if word_index >= readable {
        return start;
    }
    let mut chunk_index = chunk_index_for_word(ranges, word_index);
    if chunk_index < 0 {
        chunk_index = 0;
    }
    let same_audio = has_settings
        && saved_provider == Some(provider)
        && saved_engine == Some(engine)
        && saved_voice == Some(voice)
        && saved_pace == Some(pace)
        && saved_source == source;
    let offset = if same_audio && saved_chunk_index == chunk_index as f64 && saved_offset > 0.0 {
        saved_offset
    } else {
        0.0
    };
    SavedPlaybackTarget {
        chunk_index: chunk_index as usize,
        offset,
        word_index,
    }
}

pub fn even_word_timings(texts: &[String], duration: f64) -> Vec<TimedWord> {
    let span = if texts.is_empty() { duration } else { duration / texts.len() as f64 };
    texts
        .iter()
        .enumerate()
        .map(|(index, text)| TimedWord {
            text: text.clone(),
            start: Some(index as f64 * span),
            end: Some((index as f64 + 1.0) * span),
        })
        .collect()
}

pub fn extend_last_timing(timings: &mut [RangeTiming], duration: f64) {
    if let Some(last) = timings.last_mut() {
        last.end = last.end.max(duration);
    }
}

pub fn audio_key(provider: &str, engine: &str, voice: &str, pace: &str, word_count: usize, source: &str, text_key: &str) -> String {
    format!("{provider}|{engine}|{voice}|{pace}|{word_count}|{source}|{text_key}")
}

pub fn restored_word_index(active_index: i32, has_saved: bool, saved_finished: bool, saved_word_index: f64) -> f64 {
    if active_index >= 0 {
        return active_index as f64;
    }
    if has_saved && !saved_finished && saved_word_index.is_finite() && saved_word_index != 0.0 {
        return saved_word_index;
    }
    0.0
}

pub fn playback_source(speech_word_count: usize) -> &'static str {
    if speech_word_count > 0 { "arxiv" } else { "pdf" }
}

pub fn readable_word_count(body_word_limit: usize, body_limit: usize, word_count: usize) -> usize {
    if body_word_limit > 0 {
        body_word_limit
    } else if body_limit > 0 {
        body_limit
    } else {
        word_count
    }
}

pub fn skip_seconds(seconds: f64) -> f64 {
    if seconds.is_finite() && seconds != 0.0 { seconds } else { 15.0 }
}

pub fn timings_need_estimate(ends: &[Option<f64>]) -> bool {
    !ends.is_empty() && ends.iter().all(|end| match end {
        Some(value) => !value.is_finite() || *value == 0.0,
        None => true,
    })
}

pub fn engine_duration(result_duration: f64, buffer_duration: f64) -> f64 {
    if result_duration.is_finite() && result_duration != 0.0 {
        result_duration
    } else {
        buffer_duration
    }
}

pub fn saved_ranges_match(current: &[SentenceRange], saved: &[SentenceRange]) -> bool {
    if saved.len() != current.len() || current.is_empty() {
        return false;
    }
    current.iter().zip(saved.iter()).all(|(left, right)| left.start == right.start && left.end == right.end)
}

pub fn next_missing_chunk(ready: &[bool]) -> i32 {
    ready.iter().position(|item| !*item).map(|index| index as i32).unwrap_or(-1)
}

pub fn toggle_play_action(playing: bool, paused: bool, generating: bool, prepared_ready: bool, saved_finished: bool, active_index: i32) -> &'static str {
    if playing && !paused {
        return "pause";
    }
    if paused {
        return "resume";
    }
    if generating && !prepared_ready {
        return "ignore";
    }
    if saved_finished {
        return "restart";
    }
    if active_index >= 0 {
        return "start-active";
    }
    "start"
}

pub fn jump_word_index(index: f64) -> usize {
    if index.is_finite() && index > 0.0 { index as usize } else { 0 }
}

pub fn jump_is_readable(word_index: usize, readable: usize) -> bool {
    word_index < readable
}

pub fn split_speech_words(text: &str) -> Vec<String> {
    text.split_whitespace().filter(|part| !part.is_empty()).map(|part| part.to_string()).collect()
}

pub fn playback_offset(offset: f64) -> f64 {
    if offset.is_finite() && offset > 0.0 { offset } else { 0.0 }
}

#[derive(Debug, Clone, Serialize)]
pub struct HeadingPad {
    pub lead: f64,
    pub trail: f64,
    #[serde(rename = "leadFrames")]
    pub lead_frames: u32,
    #[serde(rename = "trailFrames")]
    pub trail_frames: u32,
    #[serde(rename = "paddedLead")]
    pub padded_lead: f64,
}

pub fn heading_pad(lead_seconds: f64, trail_seconds: f64, sample_rate: f64) -> HeadingPad {
    let lead = if lead_seconds.is_finite() && lead_seconds > 0.0 { lead_seconds } else { 0.0 };
    let trail = if trail_seconds.is_finite() && trail_seconds > 0.0 { trail_seconds } else { 0.0 };
    let rate = if sample_rate.is_finite() && sample_rate > 0.0 { sample_rate } else { 24000.0 };
    let lead_frames = (lead * rate).round().max(0.0) as u32;
    let trail_frames = (trail * rate).round().max(0.0) as u32;
    HeadingPad {
        lead,
        trail,
        lead_frames,
        trail_frames,
        padded_lead: lead_frames as f64 / rate,
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SpeechRequest {
    pub text: String,
    pub engine: String,
    pub voice: String,
    pub pace: f64,
    pub speed: f64,
    pub provider: String,
    pub heading: bool,
    #[serde(rename = "voiceId", skip_serializing_if = "Option::is_none")]
    pub voice_id: Option<String>,
}

pub fn speech_request(text: &str, provider: &str, engine: &str, voice: &str, voice_id: &str, pace: f64, heading: bool) -> SpeechRequest {
    let provider = if provider.is_empty() { "local" } else { provider };
    let voice_id = if provider == "elevenlabs" || provider == "gradium" {
        Some(voice_id.to_string())
    } else {
        None
    };
    SpeechRequest {
        text: text.to_string(),
        engine: engine.to_string(),
        voice: voice.to_string(),
        pace,
        speed: pace,
        provider: provider.to_string(),
        heading,
        voice_id,
    }
}

pub fn persist_delay_ms(now_ms: f64, last_persist_ms: f64) -> f64 {
    (1500.0 - (now_ms - last_persist_ms)).max(0.0)
}

pub fn clamp_number(value: f64, min: f64, max: f64, fallback: f64) -> f64 {
    if !value.is_finite() {
        return fallback;
    }
    value.max(min).min(max)
}

pub fn kokoro_voice_allowed(engine: &str, voice: &str) -> bool {
    if engine != "kokoro" {
        return true;
    }
    voice.starts_with("af_") || voice.starts_with("am_") || voice.starts_with("bf_") || voice.starts_with("bm_")
}

pub fn speech_source_for(stored: &str, has_arxiv: bool) -> &'static str {
    if stored == "arxiv" && has_arxiv {
        "arxiv"
    } else {
        "pdf"
    }
}

pub fn normalize_highlight_color(value: &str) -> Option<String> {
    let color = value.trim().to_ascii_lowercase();
    if color == "yellow" {
        return Some("#ffe566".into());
    }
    let hex = color.strip_prefix('#')?;
    if hex.len() == 6 && hex.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return Some(format!("#{hex}"));
    }
    if hex.len() == 3 && hex.chars().all(|ch| ch.is_ascii_hexdigit()) {
        let mut expanded = String::from("#");
        for ch in hex.chars() {
            expanded.push(ch);
            expanded.push(ch);
        }
        return Some(expanded);
    }
    None
}
