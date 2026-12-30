use crate::desktop::wav::{decode_wav, duration_seconds, pad_heading};
use crate::paths::RuntimePaths;
use crate::speech_cache::{load_position, save_chunk, save_position, CachedAudio};
use crate::speech_headings::{detect_pdf_heading_ranges, filter_heading_ranges, find_heading_ranges_in_words};
use crate::speech_plan::{
    align_timings_to_range, chunk_index_for_word, engine_duration, even_word_timings, extend_last_timing,
    readable_word_count, saved_playback_target, saved_ranges_match, seek_target, sentence_ranges, shift_timings,
    speech_request, split_speech_words, timings_need_estimate, RangeTiming, SentenceRange, TimedWord,
};
use crate::speech_skip::{body_word_count, front_matter_range, strip_speech_text, FrontMatterRange, SpeechWord};
use crate::tts::{synthesize, TtsWorker};
use base64::Engine;
use regex::Regex;
use serde_json::{json, Value};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::OnceLock;
use std::thread;

#[derive(Clone)]
pub struct SpeechSettings {
    pub provider: String,
    pub engine: String,
    pub voice: String,
    pub pace: f64,
    pub speed: f64,
    pub source: String,
}

impl SpeechSettings {
    pub fn local_kokoro() -> Self {
        Self {
            provider: "local".into(),
            engine: "kokoro".into(),
            voice: "af_heart".into(),
            pace: 1.0,
            speed: 1.0,
            source: "pdf".into(),
        }
    }

    pub fn to_json(&self, text_key: &str) -> Value {
        json!({
            "provider": self.provider,
            "engine": self.engine,
            "voice": self.voice,
            "pace": self.pace,
            "speed": self.speed,
            "source": self.source,
            "textKey": text_key,
        })
    }
}

#[derive(Clone)]
pub struct PreparedChunk {
    pub wav: Vec<u8>,
    pub duration: f64,
    pub timings: Vec<RangeTiming>,
    pub range: SentenceRange,
    pub engine: String,
    pub timing: String,
}

pub enum SpeechCommand {
    Prepare {
        paper_id: String,
        words: Vec<SpeechWord>,
        settings: SpeechSettings,
        secrets: Value,
        arxiv_text: String,
        arxiv_headings: Vec<Value>,
        jump: Option<usize>,
    },
}

pub enum SpeechEvent {
    Status(String),
    Chunk {
        index: usize,
        chunk: PreparedChunk,
    },
    Plan {
        count: usize,
        source: String,
        start: usize,
        offset: f64,
        jump: Option<usize>,
    },
    Done,
    Failed(String),
}

pub struct SpeechWorker {
    tx: Sender<(SpeechCommand, Sender<SpeechEvent>)>,
    pub rx: Receiver<SpeechEvent>,
}

impl SpeechWorker {
    pub fn start(paths: RuntimePaths) -> Self {
        let (tx, commands) = mpsc::channel();
        thread::spawn(move || {
            let runtime = tokio::runtime::Runtime::new().expect("speech runtime");
            runtime.block_on(run_worker(paths, commands));
        });
        Self {
            tx,
            rx: mpsc::channel().1,
        }
    }

    // Each request owns its reply channel. Dropping the receiver cancels
    // old work without consuming a replacement command from the queue.
    pub fn cancel(&mut self) {
        self.rx = mpsc::channel().1;
    }

    pub fn submit(&mut self, command: SpeechCommand) {
        let (events, rx) = mpsc::channel();
        self.rx = rx;
        if let Err(error) = self.tx.send((command, events)) {
            let (_, sender) = error.0;
            let _ = sender.send(SpeechEvent::Failed("Speech worker stopped".into()));
        }
    }
}

async fn run_worker(paths: RuntimePaths, commands: Receiver<(SpeechCommand, Sender<SpeechEvent>)>) {
    let mut worker = TtsWorker::new();
    while let Ok((command, events)) = commands.recv() {
        match command {
            SpeechCommand::Prepare {
                paper_id,
                words,
                settings,
                secrets,
                arxiv_text,
                arxiv_headings,
                jump,
            } => {
                if events.send(SpeechEvent::Status("Generating audio".into())).is_err() {
                    continue;
                }
                match prepare(
                    &paths,
                    &mut worker,
                    &paper_id,
                    &words,
                    &settings,
                    &secrets,
                    &arxiv_text,
                    &arxiv_headings,
                    jump,
                    &events,
                )
                .await
                {
                    Ok(()) => {
                        let _ = events.send(SpeechEvent::Done);
                    }
                    Err(error) => {
                        let _ = events.send(SpeechEvent::Failed(error));
                    }
                }
            }
        }
    }
    worker.stop().await;
}

async fn prepare(
    paths: &RuntimePaths,
    worker: &mut TtsWorker,
    paper_id: &str,
    words: &[SpeechWord],
    settings: &SpeechSettings,
    secrets: &Value,
    arxiv_text: &str,
    arxiv_headings: &[Value],
    jump: Option<usize>,
    events: &Sender<SpeechEvent>,
) -> Result<(), String> {
    let use_arxiv = settings.source == "arxiv" && !arxiv_text.trim().is_empty();
    let speech_words = if use_arxiv {
        split_speech_words(&strip_speech_text(arxiv_text))
    } else {
        Vec::new()
    };
    let source = if speech_words.is_empty() { "pdf" } else { "arxiv" };
    let body_limit = body_word_count(words);
    let readable = readable_word_count(0, body_limit, words.len());
    let front = front_matter_range(words);
    let mut headings = detect_pdf_heading_ranges(words);
    if source == "arxiv" && !arxiv_headings.is_empty() {
        for heading in find_heading_ranges_in_words(words, arxiv_headings) {
            headings.retain(|h| h.end <= heading.start || h.start >= heading.end);
            headings.push(heading);
        }
        headings.sort_by_key(|h| h.start);
    }
    let headings = filter_heading_ranges(&headings, readable, front.as_ref());
    let text_key = speech_text_key(words, &speech_words, readable, front.as_ref());
    let mut settings = settings.clone();
    settings.source = source.to_string();
    let ranges = sentence_ranges(words, readable, 0, true, front.as_ref(), &headings);
    if ranges.is_empty() {
        return Err("No words to read".into());
    }
    let (speech_words, speech_map) = align_html(words, &ranges, &speech_words);
    // Keep indices stable when jumping so saved audio always covers the same words.
    let (start, offset) = if let Some(word) = jump {
        let index = usize::try_from(chunk_index_for_word(&ranges, word))
            .map_err(|_| "This word is outside the read-aloud text.".to_string())?;
        (index, 0.0)
    } else {
        let (index, offset, _) = restored_target(paths, paper_id, &ranges, readable, &settings, source);
        (index, offset)
    };
    if events
        .send(SpeechEvent::Plan {
            count: ranges.len(),
            source: source.into(),
            start,
            offset,
            jump,
        })
        .is_err()
    {
        return Ok(());
    }

    let saved = CachedAudio::open(&paths.user_data, paper_id, &settings.to_json(&text_key))
        .filter(|cache| saved_ranges_match(&ranges, &ranges_from_json(&cache.ranges)));
    let mut missing = Vec::new();
    for index in (start..ranges.len()).chain(0..start) {
        let restored = saved
            .as_ref()
            .and_then(|cache| cache.chunk(index))
            .and_then(|(meta, bytes)| restored_chunk(&meta, bytes, &ranges[index]));
        if let Some(chunk) = restored {
            if events.send(SpeechEvent::Chunk { index, chunk }).is_err() {
                return Ok(());
            }
        } else if index >= start {
            missing.push(index);
        }
    }
    drop(saved);
    for index in missing {
        if events.send(SpeechEvent::Status("Generating audio".into())).is_err() {
            return Ok(());
        }
        let range = &ranges[index];
        let text = spoken_text(&range_speech_text(
            words,
            range.start,
            range.end,
            &speech_words,
            &speech_map,
        ));
        let request = speech_request(
            &text,
            &settings.provider,
            &settings.engine,
            &settings.voice,
            &settings.voice,
            settings.pace,
            range.heading,
        );
        let payload = serde_json::to_value(&request).unwrap_or(json!({}));
        let result = synthesize(&payload, secrets, worker, paths, |_| async {}).await;
        if result.get("ok").and_then(|v| v.as_bool()) == Some(false) {
            return Err(result
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Could not generate audio")
                .to_string());
        }
        let chunk = chunk_from_result(words, range, &result)?;
        let _ = save_chunk(
            &paths.user_data,
            &json!({
                "paperId": paper_id,
                "settings": settings.to_json(&text_key),
                "index": index,
                "ranges": ranges,
                "range": range,
                "timings": chunk.timings,
                "wavBase64": base64::engine::general_purpose::STANDARD.encode(&chunk.wav),
                "result": {
                    "engine": chunk.engine,
                    "voice": settings.voice,
                    "timing": chunk.timing,
                    "sampleRate": result.get("sampleRate").and_then(Value::as_u64).unwrap_or(24000),
                    "duration": chunk.duration,
                    "mimeType": result.get("mimeType").and_then(Value::as_str).unwrap_or("audio/wav"),
                    "words": result.get("words").cloned().unwrap_or(json!([])),
                }
            }),
        );
        let _ = events.send(SpeechEvent::Chunk { index, chunk });
    }
    Ok(())
}

fn restored_chunk(item: &Value, wav: Vec<u8>, expected: &SentenceRange) -> Option<PreparedChunk> {
    let range = range_from_json(&item["range"])?;
    if range.start != expected.start || range.end != expected.end {
        return None;
    }
    let duration = match decode_wav(&wav) {
        Ok(pcm) => duration_seconds(&pcm),
        Err(_) => {
            rodio::Decoder::try_from(std::io::Cursor::new(wav.clone())).ok()?;
            item["result"]["duration"].as_f64().filter(|duration| *duration > 0.0)?
        }
    };
    let timings = timings_from_json(item.get("timings").unwrap_or(&Value::Null));
    if timings.is_empty()
        || timings
            .iter()
            .any(|t| !(expected.start..expected.end).contains(&t.index))
    {
        return None;
    }
    Some(PreparedChunk {
        duration,
        wav,
        timings,
        range: expected.clone(),
        engine: item
            .get("result")
            .and_then(|v| v.get("engine"))
            .and_then(|v| v.as_str())
            .unwrap_or("kokoro")
            .to_string(),
        timing: item
            .get("result")
            .and_then(|v| v.get("timing"))
            .and_then(|v| v.as_str())
            .unwrap_or("phoneme")
            .to_string(),
    })
}

fn chunk_from_result(words: &[SpeechWord], range: &SentenceRange, result: &Value) -> Result<PreparedChunk, String> {
    let encoded = result
        .get("wavBase64")
        .or_else(|| result.get("audioBase64"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let mut wav = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "Could not read the generated audio.".to_string())?;
    let mut pcm = decode_wav(&wav).or_else(|_| {
        // Cloud voices may return mp3. Keep the bytes and estimate duration from the result.
        Err("mp3".to_string())
    });
    let mut duration = result.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
    if let Ok(decoded) = &pcm {
        duration = duration_seconds(decoded);
    } else if duration <= 0.0 {
        // Cloud speech often returns mp3. 128 kbps is the usual payload size.
        duration = (wav.len() as f64 * 8.0) / 128_000.0;
    }
    let mut source_words = timed_words(result.get("words").unwrap_or(&Value::Null));
    if source_words.is_empty() || timings_need_estimate(&source_words.iter().map(|word| word.end).collect::<Vec<_>>()) {
        let texts: Vec<String> = if source_words.is_empty() {
            split_speech_words(&range_speech_text(words, range.start, range.end, &[], &[]))
        } else {
            source_words.iter().map(|word| word.text.clone()).collect()
        };
        source_words = even_word_timings(&texts, duration.max(0.05));
    }
    let engine_dur = engine_duration(
        result.get("duration").and_then(|v| v.as_f64()).unwrap_or(duration),
        duration,
    );
    let mut timings = align_timings_to_range(words, range, &source_words, duration.max(0.05), engine_dur);
    if range.heading {
        if pcm.is_ok() {
            let (padded, lead, padded_duration) = pad_heading(&wav, 0.4, 0.4)?;
            wav = padded;
            duration = padded_duration;
            timings = shift_timings(&timings, lead);
            extend_last_timing(&mut timings, duration);
            pcm = decode_wav(&wav);
        }
    }
    let _ = pcm;
    Ok(PreparedChunk {
        wav,
        duration: duration.max(0.05),
        timings,
        range: range.clone(),
        engine: result
            .get("engine")
            .and_then(|v| v.as_str())
            .unwrap_or("kokoro")
            .to_string(),
        timing: result
            .get("timing")
            .and_then(|v| v.as_str())
            .unwrap_or("phoneme")
            .to_string(),
    })
}

fn timed_words(value: &Value) -> Vec<TimedWord> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .map(|item| TimedWord {
                    text: item.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    start: item.get("start").and_then(|v| v.as_f64()),
                    end: item.get("end").and_then(|v| v.as_f64()),
                })
                .collect()
        })
        .unwrap_or_default()
}

fn timings_from_json(value: &Value) -> Vec<RangeTiming> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .map(|item| RangeTiming {
                    text: item.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    start: item.get("start").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    end: item.get("end").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    index: item.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize,
                })
                .collect()
        })
        .unwrap_or_default()
}

fn range_from_json(value: &Value) -> Option<SentenceRange> {
    Some(SentenceRange {
        start: value.get("start").and_then(|v| v.as_u64())? as usize,
        end: value.get("end").and_then(|v| v.as_u64())? as usize,
        heading: value.get("heading").and_then(|v| v.as_bool()).unwrap_or(false),
    })
}

fn ranges_from_json(value: &Value) -> Vec<SentenceRange> {
    value
        .as_array()
        .map(|items| items.iter().filter_map(range_from_json).collect())
        .unwrap_or_default()
}

// Match each PDF sentence independently. PDF-only captions or HTML-only
// navigation must not pull the remaining audio into a later section.
fn align_html(words: &[SpeechWord], ranges: &[SentenceRange], html: &[String]) -> (Vec<String>, Vec<usize>) {
    if html.is_empty() {
        return (Vec::new(), Vec::new());
    }
    let normalize = |s: &str| {
        s.chars()
            .filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect::<String>()
    };
    let tokens: Vec<_> = html.iter().map(|word| normalize(word)).collect();
    let mut selected = Vec::new();
    let mut map = Vec::new();
    let mut cursor = 0;
    for range in ranges {
        let pdf = range_speech_text(words, range.start, range.end, &[], &[]);
        let expected: Vec<_> = pdf
            .split_whitespace()
            .map(normalize)
            .filter(|s| !s.is_empty())
            .collect();
        let Some(first) = expected.first() else { continue };
        // Preserve equations when an older HTML cache omitted the operators.
        let operators: Vec<_> = pdf.chars().filter(|c| "∈∉≤≥≠≈=∀∃∑√".contains(*c)).collect();
        // Require both endpoints and most interior words, in order. Never
        // advance the cursor for a failed match. Bound work for common words.
        let lookahead = if expected.len() < 3 { 4 } else { 128 };
        let mut best = None;
        let mut best_score = 0;
        for start in cursor..tokens.len().min(cursor + lookahead) {
            if tokens[start] != *first {
                continue;
            }
            let mut end = start + 1;
            let mut matched = 1;
            for token in &expected[1..] {
                if let Some(i) = (end..tokens.len().min(end + 10)).find(|&i| tokens[i] == *token) {
                    matched += 1;
                    end = i + 1;
                }
            }
            if matched * 3 < expected.len() * 2
                || tokens[end - 1] != *expected.last().unwrap()
                || end - start > expected.len() * 2 + 5
                || matched <= best_score
            {
                continue;
            }
            if operators
                .iter()
                .any(|op| !html[start..end].iter().any(|token| token.contains(*op)))
            {
                continue;
            }
            // Don't substitute an unrelated sentence that happens to contain
            // the same words on either side of a different sentence boundary.
            if html[start..end - 1].iter().any(|w| w.ends_with(['.', '?', '!']))
                && !pdf
                    .split_whitespace()
                    .take(expected.len() - 1)
                    .any(|w| w.ends_with(['.', '?', '!']))
            {
                continue;
            }
            best = Some(start..end);
            best_score = matched;
            if matched == expected.len() {
                break;
            }
        }
        if let Some(span) = best {
            cursor = span.end;
            selected.extend_from_slice(&html[span]);
            map.resize(selected.len(), range.start);
        }
    }
    (selected, map)
}

// Expand only the narration. PDF selection, annotations and highlighting
// continue to use original display words.
fn spoken_text(text: &str) -> String {
    static REALS: OnceLock<Regex> = OnceLock::new();
    static MEMBER: OnceLock<Regex> = OnceLock::new();
    let text = REALS
        .get_or_init(|| Regex::new(r"\\mathbb\s*(?:\{\s*R\s*\}|R\b)").unwrap())
        .replace_all(text, "ℝ");
    let text = MEMBER
        .get_or_init(|| Regex::new(r"\\in\b|\\in(ℝ)").unwrap())
        .replace_all(&text, "∈$1");
    let text = text
        .replace("ﬃ", "ffi")
        .replace("ﬄ", "ffl")
        .replace("ﬁ", "fi")
        .replace("ﬂ", "fl")
        .replace("ﬀ", "ff");
    let mut out = String::new();
    for ch in text.chars() {
        let phrase = match ch {
            '∈' => "belongs to",
            '∉' => "does not belong to",
            'ℝ' => "the real numbers",
            'ℕ' => "the natural numbers",
            'ℤ' => "the integers",
            'ℂ' => "the complex numbers",
            '∀' => "for all",
            '∃' => "there exists",
            '≤' => "less than or equal to",
            '≥' => "greater than or equal to",
            '≠' => "does not equal",
            '≈' => "approximately equals",
            '=' => "equals",
            '×' => "times",
            '∑' => "sum",
            '∞' => "infinity",
            '²' => "squared",
            '³' => "cubed",
            '√' => "square root of",
            '𝑥' => "x",
            '𝑦' => "y",
            '𝑧' => "z",
            _ => {
                out.push(ch);
                continue;
            }
        };
        out.push(' ');
        out.push_str(phrase);
        out.push(' ');
    }
    out.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .replace(" .", ".")
        .replace(" ,", ",")
}

pub fn range_speech_text(
    words: &[SpeechWord],
    start: usize,
    end: usize,
    speech_words: &[String],
    map: &[usize],
) -> String {
    if !speech_words.is_empty() && map.len() == speech_words.len() && start < end {
        let from = map.partition_point(|&index| index < start);
        let to = map.partition_point(|&index| index < end);
        if from < to {
            let text = speech_words[from..to].join(" ");
            if !text.trim().is_empty() {
                return text;
            }
        }
    }
    let start = start.min(words.len());
    let end = end.min(words.len()).max(start);
    let mut text = String::new();
    for (i, word) in words[start..end].iter().enumerate() {
        if i > 0 {
            let prev = &words[start + i - 1];
            let line_break = prev.line != word.line || prev.page != word.page;
            let wrap = prev
                .text
                .strip_suffix(['-', '‐', '\u{ad}'])
                .is_some_and(|stem| stem.ends_with(char::is_alphabetic))
                && word.text.starts_with(char::is_lowercase);
            if wrap && !prev.text.trim_end_matches('-').contains('-') && (line_break || prev.text.ends_with('\u{ad}')) {
                text.pop();
            } else {
                text.push(' ');
            }
        }
        text.push_str(&word.text);
    }
    text.replace('\u{ad}', "")
}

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
        return format!("arxiv-v3:{}", hash_text(&speech_words.join(" ")));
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
    format!("pdf-v2:{}", hash_text(&spoken.join(" ")))
}

pub fn persist_position(
    paths: &RuntimePaths,
    paper_id: &str,
    word_index: usize,
    chunk_index: usize,
    offset: f64,
    finished: bool,
    settings: &Value,
) {
    let _ = save_position(
        &paths.user_data,
        &json!({
            "paperId": paper_id,
            "wordIndex": word_index,
            "chunkIndex": chunk_index,
            "offset": offset,
            "finished": finished,
            "settings": settings,
        }),
    );
}

pub fn restored_target(
    paths: &RuntimePaths,
    paper_id: &str,
    ranges: &[SentenceRange],
    readable: usize,
    settings: &SpeechSettings,
    source: &str,
) -> (usize, f64, usize) {
    let loaded = load_position(&paths.user_data, paper_id);
    let position = loaded.get("position");
    let has = loaded.get("found").and_then(|v| v.as_bool()) == Some(true);
    let finished = position
        .and_then(|v| v.get("finished"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let word_index = position
        .and_then(|v| v.get("wordIndex"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let saved_chunk = position
        .and_then(|v| v.get("chunkIndex"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let saved_offset = position
        .and_then(|v| v.get("offset"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let saved_settings = position.and_then(|v| v.get("settings"));
    let target = saved_playback_target(
        has,
        finished,
        ranges,
        word_index,
        readable,
        saved_chunk,
        saved_offset,
        saved_settings.is_some(),
        saved_settings.and_then(|v| v.get("provider")).and_then(|v| v.as_str()),
        saved_settings.and_then(|v| v.get("engine")).and_then(|v| v.as_str()),
        saved_settings.and_then(|v| v.get("voice")).and_then(|v| v.as_str()),
        saved_settings.and_then(|v| v.get("pace")).and_then(|v| v.as_f64()),
        saved_settings
            .and_then(|v| v.get("source"))
            .and_then(|v| v.as_str())
            .unwrap_or(""),
        &settings.provider,
        &settings.engine,
        &settings.voice,
        settings.pace,
        source,
    );
    (target.chunk_index, target.offset, target.word_index)
}

pub fn skip_by(chunk_index: usize, offset: f64, delta: f64, durations: &[f64]) -> (usize, f64) {
    let target = seek_target(chunk_index, offset, delta, durations);
    (target.chunk_index, target.offset)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unmatched_sentences_fall_back_without_consuming_the_next_match() {
        let words = ["The", "results", "agree.", "Figure", "one.", "The", "model", "works."].map(SpeechWord::from_text);
        let ranges = [(0, 3), (3, 5), (5, 8)].map(|(start, end)| SentenceRange {
            start,
            end,
            heading: false,
        });
        let html = split_speech_words("Navigation model The results agree. The improved model works.");
        let (tokens, map) = align_html(&words, &ranges, &html);
        let read = |start, end| range_speech_text(&words, start, end, &tokens, &map);
        assert_eq!(read(0, 3), "The results agree.");
        assert_eq!(read(3, 5), "Figure one.");
        assert_eq!(read(5, 8), "The improved model works.");
        assert_eq!(range_speech_text(&words, 3, 5, &html, &[]), "Figure one.");
    }

    #[test]
    fn missing_html_equation_uses_pdf() {
        let words = ["Assume", "x", "∈", "ℝ", "for", "this", "example."].map(SpeechWord::from_text);
        let ranges = [SentenceRange {
            start: 0,
            end: words.len(),
            heading: false,
        }];
        let html = split_speech_words("Assume for this example.");
        let (tokens, map) = align_html(&words, &ranges, &html);
        let text = range_speech_text(&words, 0, words.len(), &tokens, &map);
        assert_eq!(
            spoken_text(&text),
            "Assume x belongs to the real numbers for this example."
        );
    }

    #[test]
    fn cancelled_request_isolated_from_replacement() {
        let (tx, requests) = mpsc::channel();
        let mut worker = SpeechWorker {
            tx,
            rx: mpsc::channel().1,
        };
        let request = |jump| SpeechCommand::Prepare {
            paper_id: "sample".into(),
            words: vec![],
            settings: SpeechSettings::local_kokoro(),
            secrets: Value::Null,
            arxiv_text: String::new(),
            arxiv_headings: vec![],
            jump,
        };
        worker.submit(request(None));
        let (_, first) = requests.recv().unwrap();
        first.send(SpeechEvent::Done).unwrap();
        worker.cancel();
        worker.submit(request(Some(42)));
        let (SpeechCommand::Prepare { jump, .. }, second) = requests.recv().unwrap();
        assert_eq!(jump, Some(42));
        assert!(first.send(SpeechEvent::Done).is_err());
        assert!(worker.rx.try_recv().is_err());
        second.send(SpeechEvent::Done).unwrap();
        assert!(matches!(worker.rx.try_recv(), Ok(SpeechEvent::Done)));
    }

    #[test]
    fn saved_audio_must_match_the_display_range() {
        use crate::desktop::wav::{encode_wav, WavPcm};
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let settings = SpeechSettings::local_kokoro().to_json("example");
        let range = SentenceRange {
            start: 4,
            end: 5,
            heading: true,
        };
        let bytes = encode_wav(&WavPcm {
            sample_rate: 24000,
            samples: vec![1; 2400],
        });
        let result = save_chunk(
            &dir,
            &json!({
                "paperId": "sample", "settings": settings, "index": 0, "ranges": [range],
                "range": range, "timings": [{"index": 4, "start": 0, "end": 0.1}],
                "wavBase64": base64::engine::general_purpose::STANDARD.encode(&bytes),
            }),
        );
        assert_eq!(result["ok"], true);
        let cache = CachedAudio::open(&dir, "sample", &settings).unwrap();
        let (meta, data) = cache.chunk(0).unwrap();
        assert_eq!(data, bytes);
        assert!(restored_chunk(&meta, data, &range).unwrap().range.heading);
        assert!(restored_chunk(&meta, bytes, &SentenceRange { start: 0, ..range }).is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn inline_math_and_ligatures() {
        assert_eq!(spoken_text("Let 𝑥∈ℝ."), "Let x belongs to the real numbers.");
        assert_eq!(spoken_text(r"x \in \mathbb{R}"), "x belongs to the real numbers");
        assert_eq!(spoken_text(r"x\in\mathbb{R}"), "x belongs to the real numbers");
        assert_eq!(spoken_text(r"x \in \mathbb R"), "x belongs to the real numbers");
        assert_eq!(spoken_text("efﬁcient ﬂow"), "efficient flow");
    }

    #[test]
    fn repair_line_wraps_without_changing_word_indices() {
        let mut words = ["A", "multi-", "modal", "state-of-the-art", "model."].map(SpeechWord::from_text);
        for (i, word) in words.iter_mut().enumerate() {
            word.line = Some(json!(i / 2));
        }
        assert_eq!(
            range_speech_text(&words, 0, 5, &[], &[]),
            "A multimodal state-of-the-art model."
        );
        assert_eq!(
            range_speech_text(&words, 2, 5, &[], &[]),
            "modal state-of-the-art model."
        );
    }

    #[test]
    #[ignore = "requires installed Kokoro runtime and voice files"]
    fn kokoro_heading_then_long_body() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let body = "The reader continues speaking after the introduction with enough words to exercise long phoneme batching. ".repeat(9);
        for (text, heading) in [("Introduction", true), (body.as_str(), false)] {
            let result =
                crate::kokoro::synthesize_kokoro(root, &root.join("models"), text, "af_heart", 1.0, heading).unwrap();
            let words: Vec<_> = text.split_whitespace().map(SpeechWord::from_text).collect();
            let range = SentenceRange {
                start: 0,
                end: words.len(),
                heading,
            };
            let chunk = chunk_from_result(&words, &range, &result).unwrap();
            assert!(chunk.duration > 0.8);
            assert!(!chunk.timings.is_empty());
            if heading {
                let pcm = decode_wav(&chunk.wav).unwrap();
                assert!(pcm.samples.iter().rev().take(9600).all(|s| *s == 0));
            }
        }
    }
}

#[cfg(test)]
mod local_model_tests {
    use super::*;

    #[test]
    #[ignore = "requires installed Phonon checkpoint"]
    fn phonon_reads_heading_and_math_with_word_timings() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let models = root.join("models");
        for (text, heading) in [("Introduction", true), ("Suppose x ∈ ℝ. We study this model.", false)] {
            let words: Vec<_> = text.split_whitespace().map(SpeechWord::from_text).collect();
            let result =
                crate::phonon::synthesize_phonon(&models, &models.join("hf"), &spoken_text(text), "default", heading)
                    .unwrap();
            let range = SentenceRange {
                start: 0,
                end: words.len(),
                heading,
            };
            let chunk = chunk_from_result(&words, &range, &result).unwrap();
            assert!(chunk.duration > 0.8);
            assert!(!chunk.timings.is_empty());
            assert!(chunk.timings.iter().all(|t| t.index < words.len()));
        }
    }
}
