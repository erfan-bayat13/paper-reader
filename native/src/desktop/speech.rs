use crate::desktop::wav::{decode_wav, duration_seconds, pad_heading};
use crate::paths::RuntimePaths;
use crate::speech_cache::{load_audio, load_position, save_chunk, save_position};
use crate::speech_headings::{detect_pdf_heading_ranges, filter_heading_ranges, find_heading_ranges_in_words, HeadingRange};
use crate::speech_plan::{
    align_speech_to_display, align_timings_to_range, chunk_index_for_word, engine_duration,
    even_word_timings, extend_last_timing, jump_is_readable, offset_for_word, readable_word_count,
    saved_playback_target, saved_ranges_match, seek_target, sentence_ranges, shift_timings,
    speech_request, split_speech_words, timings_need_estimate, RangeTiming, SentenceRange, TimedWord,
};
use crate::speech_skip::{
    body_word_count, front_matter_range, strip_speech_text, FrontMatterRange, SpeechWord,
};
use crate::tts::{synthesize, TtsWorker};
use base64::Engine;
use serde_json::{json, Value};
use std::sync::mpsc::{self, Receiver, Sender};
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
        from_index: usize,
        skip_authors: bool,
    },
    Cancel,
}

pub enum SpeechEvent {
    Status(String),
    Generating(bool),
    Chunk { index: usize, chunk: PreparedChunk },
    Ranges { ranges: Vec<SentenceRange>, source: String, text_key: String },
    Restored { chunks: Vec<Option<PreparedChunk>>, ranges: Vec<SentenceRange> },
    Done,
    Failed(String),
}

pub struct SpeechWorker {
    pub tx: Sender<SpeechCommand>,
    pub rx: Receiver<SpeechEvent>,
}

impl SpeechWorker {
    pub fn start(paths: RuntimePaths) -> Self {
        let (cmd_tx, cmd_rx) = mpsc::channel();
        let (event_tx, event_rx) = mpsc::channel();
        thread::spawn(move || {
            let runtime = tokio::runtime::Runtime::new().expect("speech runtime");
            runtime.block_on(run_worker(paths, cmd_rx, event_tx));
        });
        Self {
            tx: cmd_tx,
            rx: event_rx,
        }
    }
}

async fn run_worker(paths: RuntimePaths, commands: Receiver<SpeechCommand>, events: Sender<SpeechEvent>) {
    let mut worker = TtsWorker::new();
    let mut generation = 0u64;
    while let Ok(command) = commands.recv() {
        match command {
            SpeechCommand::Cancel => {
                generation += 1;
            }
            SpeechCommand::Prepare {
                paper_id,
                words,
                settings,
                secrets,
                arxiv_text,
                arxiv_headings,
                from_index,
                skip_authors,
            } => {
                generation += 1;
                let token = generation;
                let _ = events.send(SpeechEvent::Generating(true));
                let _ = events.send(SpeechEvent::Status("Generating audio".into()));
                match prepare(
                    &paths,
                    &mut worker,
                    &paper_id,
                    &words,
                    &settings,
                    &secrets,
                    &arxiv_text,
                    &arxiv_headings,
                    from_index,
                    skip_authors,
                    &events,
                    token,
                    &commands,
                    &mut generation,
                )
                .await
                {
                    Ok(()) => {
                        let _ = events.send(SpeechEvent::Generating(false));
                        let _ = events.send(SpeechEvent::Done);
                    }
                    Err(error) => {
                        let _ = events.send(SpeechEvent::Generating(false));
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
    from_index: usize,
    skip_authors: bool,
    events: &Sender<SpeechEvent>,
    token: u64,
    commands: &Receiver<SpeechCommand>,
    generation: &mut u64,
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
    let headings = if source == "arxiv" && !arxiv_headings.is_empty() {
        find_heading_ranges_in_words(words, arxiv_headings)
    } else {
        detect_pdf_heading_ranges(words)
    };
    let headings = filter_heading_ranges(&headings, readable, front.as_ref());
    let speech_map = if speech_words.is_empty() {
        Vec::new()
    } else {
        align_speech_to_display(words, &speech_words, readable, front.as_ref())
    };
    let text_key = speech_text_key(words, &speech_words, readable, front.as_ref());
    let mut settings = settings.clone();
    settings.source = source.to_string();
    let ranges = sentence_ranges(words, readable, from_index, skip_authors, front.as_ref(), &headings);
    if ranges.is_empty() {
        return Err("No words to read".into());
    }
    let _ = events.send(SpeechEvent::Ranges {
        ranges: ranges.clone(),
        source: source.to_string(),
        text_key: text_key.clone(),
    });

    let saved = load_audio(&paths.user_data, paper_id, &settings.to_json(&text_key));
    if saved.get("found").and_then(|v| v.as_bool()) == Some(true) {
        let saved_ranges = ranges_from_json(saved.get("ranges").unwrap_or(&Value::Null));
        if saved_ranges_match(&ranges, &saved_ranges) {
            let mut restored = Vec::new();
            if let Some(chunks) = saved.get("chunks").and_then(|v| v.as_array()) {
                for item in chunks {
                    restored.push(chunk_from_saved(item));
                }
            }
            if restored.iter().any(|chunk| chunk.is_some()) {
                let _ = events.send(SpeechEvent::Restored {
                    chunks: restored.clone(),
                    ranges: ranges.clone(),
                });
                if restored.iter().all(|chunk| chunk.is_some()) && restored.len() == ranges.len() {
                    return Ok(());
                }
            }
        }
    }

    for (index, range) in ranges.iter().enumerate() {
        if cancelled(commands, generation, token) {
            return Ok(());
        }
        if let Some(chunk) = restored_chunk(paths, paper_id, &settings, &text_key, index) {
            let _ = events.send(SpeechEvent::Chunk { index, chunk });
            continue;
        }
        let _ = events.send(SpeechEvent::Status("Generating audio".into()));
        let text = range_speech_text(words, range.start, range.end, &speech_words, &speech_map);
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
                    "sampleRate": 24000,
                    "duration": chunk.duration,
                    "mimeType": "audio/wav",
                    "words": result.get("words").cloned().unwrap_or(json!([])),
                }
            }),
        );
        let _ = events.send(SpeechEvent::Chunk { index, chunk });
    }
    Ok(())
}

fn cancelled(commands: &Receiver<SpeechCommand>, generation: &mut u64, token: u64) -> bool {
    while let Ok(command) = commands.try_recv() {
        if matches!(command, SpeechCommand::Cancel) {
            *generation += 1;
        }
    }
    *generation != token
}

fn restored_chunk(
    paths: &RuntimePaths,
    paper_id: &str,
    settings: &SpeechSettings,
    text_key: &str,
    index: usize,
) -> Option<PreparedChunk> {
    let saved = load_audio(&paths.user_data, paper_id, &settings.to_json(text_key));
    let item = saved.get("chunks")?.as_array()?.get(index)?;
    chunk_from_saved(item)
}

fn chunk_from_saved(item: &Value) -> Option<PreparedChunk> {
    if item.is_null() {
        return None;
    }
    let encoded = item.get("wavBase64").and_then(|v| v.as_str()).unwrap_or("");
    let wav = base64::engine::general_purpose::STANDARD.decode(encoded).ok()?;
    let pcm = decode_wav(&wav).ok()?;
    let timings = timings_from_json(item.get("timings").unwrap_or(&Value::Null));
    let range = range_from_json(item.get("range").unwrap_or(&Value::Null))?;
    Some(PreparedChunk {
        duration: duration_seconds(&pcm),
        wav,
        timings,
        range,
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
    let engine_dur = engine_duration(result.get("duration").and_then(|v| v.as_f64()).unwrap_or(duration), duration);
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
        engine: result.get("engine").and_then(|v| v.as_str()).unwrap_or("kokoro").to_string(),
        timing: result.get("timing").and_then(|v| v.as_str()).unwrap_or("phoneme").to_string(),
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

pub fn range_speech_text(
    words: &[SpeechWord],
    start: usize,
    end: usize,
    speech_words: &[String],
    map: &[usize],
) -> String {
    if !speech_words.is_empty() {
        let speech_start = crate::speech_plan::speech_index_for_display(map, speech_words.len(), start);
        let speech_end = crate::speech_plan::speech_index_for_display(map, speech_words.len(), end).max(speech_start + 1);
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

pub fn persist_position(paths: &RuntimePaths, paper_id: &str, word_index: usize, chunk_index: usize, offset: f64, finished: bool, settings: &Value) {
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
    let finished = position.and_then(|v| v.get("finished")).and_then(|v| v.as_bool()).unwrap_or(false);
    let word_index = position.and_then(|v| v.get("wordIndex")).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let saved_chunk = position.and_then(|v| v.get("chunkIndex")).and_then(|v| v.as_f64()).unwrap_or(0.0);
    let saved_offset = position.and_then(|v| v.get("offset")).and_then(|v| v.as_f64()).unwrap_or(0.0);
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
        saved_settings.and_then(|v| v.get("source")).and_then(|v| v.as_str()).unwrap_or(""),
        &settings.provider,
        &settings.engine,
        &settings.voice,
        settings.pace,
        source,
    );
    (target.chunk_index, target.offset, target.word_index)
}

pub fn jump_chunk(ranges: &[SentenceRange], word_index: usize, readable: usize, timings: &[RangeTiming]) -> Option<(usize, f64)> {
    if !jump_is_readable(word_index, readable) {
        return None;
    }
    let chunk = chunk_index_for_word(ranges, word_index);
    if chunk < 0 {
        return None;
    }
    Some((chunk as usize, offset_for_word(timings, word_index)))
}

pub fn skip_by(chunk_index: usize, offset: f64, delta: f64, durations: &[f64]) -> (usize, f64) {
    let target = seek_target(chunk_index, offset, delta, durations);
    (target.chunk_index, target.offset)
}

pub fn heading_ranges_for(words: &[SpeechWord], readable: usize, front: Option<&FrontMatterRange>) -> Vec<HeadingRange> {
    filter_heading_ranges(&detect_pdf_heading_ranges(words), readable, front)
}
