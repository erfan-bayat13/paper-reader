//! Saved-audio identity for the open paper. The hash matches the previous reader.

use crate::speech_plan::speech_index_for_display;
use crate::speech_skip::{words_from_json, FrontMatterRange, SpeechWord};
use serde_json::Value;

pub fn hash_text(text: &str) -> String {
    let mut hash: u32 = 2166136261;
    for unit in text.encode_utf16() {
        hash ^= u32::from(unit);
        hash = hash.wrapping_mul(16777619);
    }
    format!("{:x}:{}", hash, text.encode_utf16().count())
}

pub fn speech_text_key(
    words: &[SpeechWord],
    speech_words: &[String],
    limit: usize,
    front: Option<&FrontMatterRange>,
) -> String {
    if !speech_words.is_empty() {
        return format!("arxiv:{}", hash_text(&speech_words.join(" ")));
    }
    let mut spoken = Vec::new();
    let limit = limit.min(words.len());
    for (index, word) in words.iter().take(limit).enumerate() {
        if let Some(front) = front {
            if index >= front.title_end && index < front.abstract_index {
                continue;
            }
        }
        spoken.push(word.text.as_str());
    }
    format!("pdf:{}", hash_text(&spoken.join(" ")))
}

pub fn settings_fingerprint(provider: &str, engine: &str, voice: &str, pace: &str, source: &str) -> String {
    [provider, engine, voice, pace, source].join("|")
}

pub fn range_speech_text(
    words: &[SpeechWord],
    start: usize,
    end: usize,
    speech_words: &[String],
    map: &[usize],
) -> String {
    if !speech_words.is_empty() {
        let speech_start = speech_index_for_display(map, speech_words.len(), start);
        let speech_end = speech_index_for_display(map, speech_words.len(), end).max(speech_start + 1);
        let speech_end = speech_end.min(speech_words.len());
        let speech_start = speech_start.min(speech_end);
        return speech_words[speech_start..speech_end].join(" ");
    }
    let start = start.min(words.len());
    let end = end.min(words.len()).max(start);
    words[start..end]
        .iter()
        .map(|word| word.text.as_str())
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn words(value: &Value) -> Vec<SpeechWord> {
    words_from_json(value)
}
