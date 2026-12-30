use base64::Engine;
use chrono::Utc;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

const DIR_NAME: &str = "speech";
const MANIFEST_NAME: &str = "manifest.json";
const POSITION_NAME: &str = "position.json";
const MAX_PAPER_ID: usize = 200;
const MAX_CHUNKS: i64 = 4000;
const MAX_WAV_BYTES: usize = 12 * 1024 * 1024;

fn speech_root(user_data: &Path) -> PathBuf {
    user_data.join(DIR_NAME)
}

pub fn safe_paper_id(value: &str) -> String {
    let id = value.trim();
    if id.is_empty() || id.len() > MAX_PAPER_ID {
        return String::new();
    }
    if !id.chars().all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-')) {
        return String::new();
    }
    id.to_string()
}

fn as_finite(value: &Value, fallback: f64) -> f64 {
    value.as_f64().filter(|n| n.is_finite()).or_else(|| value.as_i64().map(|n| n as f64)).unwrap_or(fallback)
}

#[derive(Debug, Clone)]
pub struct Settings {
    pub provider: String,
    pub engine: String,
    pub voice: String,
    pub pace: f64,
    pub speed: f64,
    pub source: String,
    pub text_key: String,
}

impl Settings {
    pub fn to_json(&self) -> Value {
        json!({
            "provider": self.provider,
            "engine": self.engine,
            "voice": self.voice,
            "pace": self.pace,
            "speed": self.speed,
            "source": self.source,
            "textKey": self.text_key,
        })
    }
}

pub fn normalize_settings(raw: &Value) -> Settings {
    let source = if raw.get("source").and_then(|v| v.as_str()) == Some("arxiv") {
        "arxiv"
    } else {
        "pdf"
    };
    let pace = (as_finite(raw.get("pace").unwrap_or(&Value::Null), 1.0) * 1000.0).round() / 1000.0;
    let speed = (as_finite(raw.get("speed").unwrap_or(&Value::Null), 1.0) * 1000.0).round() / 1000.0;
    Settings {
        provider: raw.get("provider").and_then(|v| v.as_str()).unwrap_or("local").chars().take(40).collect(),
        engine: raw.get("engine").and_then(|v| v.as_str()).unwrap_or("kokoro").chars().take(40).collect(),
        voice: raw.get("voice").and_then(|v| v.as_str()).unwrap_or("").chars().take(120).collect(),
        pace,
        speed,
        source: source.to_string(),
        text_key: raw.get("textKey").and_then(|v| v.as_str()).unwrap_or("").chars().take(80).collect(),
    }
}

pub fn synthesis_identity(settings: &Settings) -> String {
    format!(
        "{}|{}|{}|{:.3}|{}|{}",
        settings.provider, settings.engine, settings.voice, settings.pace, settings.source, settings.text_key
    )
}

pub fn settings_key(raw: &Value) -> String {
    let settings = normalize_settings(raw);
    let mut hasher = Sha256::new();
    hasher.update(synthesis_identity(&settings).as_bytes());
    hex::encode(hasher.finalize())[..24].to_string()
}

fn paper_dir(user_data: &Path, paper_id: &str) -> Option<PathBuf> {
    let id = safe_paper_id(paper_id);
    if id.is_empty() {
        return None;
    }
    let root = fs::canonicalize(speech_root(user_data)).unwrap_or_else(|_| speech_root(user_data));
    let dir = root.join(&id);
    Some(dir)
}

fn audio_dir(user_data: &Path, paper_id: &str, key: &str) -> Option<PathBuf> {
    let dir = paper_dir(user_data, paper_id)?;
    if key.len() != 24 || !key.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return None;
    }
    Some(dir.join("audio").join(key))
}

fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let temp_path = PathBuf::from(format!("{}.tmp", path.to_string_lossy()));
    fs::write(&temp_path, data)?;
    fs::rename(&temp_path, path)?;
    Ok(())
}

fn read_json(path: &Path) -> Option<Value> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn chunk_stem(index: usize) -> String {
    format!("{index:04}")
}

fn wav_path(dir: &Path, index: usize) -> PathBuf {
    dir.join(format!("{}.wav", chunk_stem(index)))
}

fn chunk_meta_path(dir: &Path, index: usize) -> PathBuf {
    dir.join(format!("{}.json", chunk_stem(index)))
}

fn normalize_range(range: &Value) -> Option<Value> {
    if !range.is_object() {
        return None;
    }
    let start = range.get("start").and_then(|v| v.as_i64()).unwrap_or(0).max(0);
    let end = range.get("end").and_then(|v| v.as_i64()).unwrap_or(0).max(start);
    Some(json!({ "start": start, "end": end }))
}

fn normalize_timings(timings: &Value) -> Value {
    let Some(items) = timings.as_array() else {
        return json!([]);
    };
    let mapped: Vec<Value> = items
        .iter()
        .filter_map(|item| {
            if !item.is_object() {
                return None;
            }
            Some(json!({
                "text": item.get("text").and_then(|v| v.as_str()).unwrap_or("").chars().take(200).collect::<String>(),
                "start": as_finite(item.get("start").unwrap_or(&Value::Null), 0.0),
                "end": as_finite(item.get("end").unwrap_or(&Value::Null), 0.0),
                "index": item.get("index").and_then(|v| v.as_i64()).unwrap_or(0).max(0),
            }))
        })
        .collect();
    json!(mapped)
}

fn decode_wav(encoded: &str) -> Option<Vec<u8>> {
    if encoded.is_empty() {
        return None;
    }
    let buffer = base64::engine::general_purpose::STANDARD.decode(encoded).ok()?;
    if buffer.is_empty() || buffer.len() > MAX_WAV_BYTES {
        return None;
    }
    Some(buffer)
}

fn chunk_ready(dir: &Path, index: usize) -> bool {
    wav_path(dir, index).is_file() && chunk_meta_path(dir, index).is_file()
}

pub fn saved_audio_status(user_data: &Path, paper_id: &str, settings: &Value) -> Value {
    let key = settings_key(settings);
    let dir = audio_dir(user_data, paper_id, &key);
    let manifest = dir.as_ref().and_then(|path| read_json(&path.join(MANIFEST_NAME)));
    let Some(manifest) = manifest else {
        return json!({ "ok": true, "found": false, "key": key, "complete": false, "chunkCount": 0, "readyCount": 0 });
    };
    let chunk_count = manifest.get("ranges").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
    let mut ready = 0usize;
    if let Some(dir) = dir.as_ref() {
        for i in 0..chunk_count {
            if chunk_ready(dir, i) {
                ready += 1;
            }
        }
    }
    json!({
        "ok": true,
        "found": ready > 0,
        "key": key,
        "complete": manifest.get("complete").and_then(|v| v.as_bool()).unwrap_or(false) && ready == chunk_count && chunk_count > 0,
        "chunkCount": chunk_count,
        "readyCount": ready,
        "settings": manifest.get("settings").cloned().unwrap_or_else(|| normalize_settings(settings).to_json()),
    })
}

pub fn save_chunk(user_data: &Path, payload: &Value) -> Value {
    let paper_id = safe_paper_id(payload.get("paperId").and_then(|v| v.as_str()).unwrap_or(""));
    let settings = normalize_settings(payload.get("settings").unwrap_or(&Value::Null));
    let key = settings_key(&settings.to_json());
    let dir = audio_dir(user_data, &paper_id, &key);
    let index = payload.get("index").and_then(|v| v.as_i64()).unwrap_or(-1);
    let wav = decode_wav(
        payload
            .get("wavBase64")
            .or_else(|| payload.get("audioBase64"))
            .and_then(|v| v.as_str())
            .unwrap_or(""),
    );
    let Some(dir) = dir else {
        return json!({ "ok": false, "error": "Could not save read-aloud audio." });
    };
    let Some(wav) = wav else {
        return json!({ "ok": false, "error": "Could not save read-aloud audio." });
    };
    if paper_id.is_empty() || index < 0 || index >= MAX_CHUNKS {
        return json!({ "ok": false, "error": "Could not save read-aloud audio." });
    }
    let index = index as usize;
    let ranges: Vec<Value> = payload
        .get("ranges")
        .and_then(|v| v.as_array())
        .map(|items| items.iter().filter_map(normalize_range).collect())
        .unwrap_or_default();
    let existing = read_json(&dir.join(MANIFEST_NAME)).unwrap_or(json!({}));
    let mut manifest = json!({
        "version": 1,
        "paperId": paper_id,
        "key": key,
        "settings": settings.to_json(),
        "ranges": if ranges.is_empty() { existing.get("ranges").cloned().unwrap_or(json!([])) } else { json!(ranges) },
        "complete": false,
        "updatedAt": Utc::now().to_rfc3339(),
    });
    if write_atomic(&wav_path(&dir, index), &wav).is_err() {
        return json!({ "ok": false, "error": "Could not save read-aloud audio." });
    }
    let meta = json!({
        "index": index,
        "range": payload.get("range").and_then(normalize_range).or_else(|| manifest.get("ranges").and_then(|v| v.get(index)).and_then(normalize_range)),
        "timings": normalize_timings(payload.get("timings").unwrap_or(&Value::Null)),
        "result": {
            "engine": payload.get("result").and_then(|v| v.get("engine")).and_then(|v| v.as_str()).unwrap_or(&settings.engine),
            "voice": payload.get("result").and_then(|v| v.get("voice")).and_then(|v| v.as_str()).unwrap_or(&settings.voice),
            "timing": payload.get("result").and_then(|v| v.get("timing")).and_then(|v| v.as_str()).unwrap_or(""),
            "sampleRate": as_finite(payload.get("result").and_then(|v| v.get("sampleRate")).unwrap_or(&Value::Null), 24000.0),
            "duration": as_finite(payload.get("result").and_then(|v| v.get("duration")).unwrap_or(&Value::Null), 0.0),
            "mimeType": payload.get("result").and_then(|v| v.get("mimeType")).and_then(|v| v.as_str()).unwrap_or("audio/wav"),
            "words": payload.get("result").and_then(|v| v.get("words")).cloned().unwrap_or(json!([])),
        }
    });
    let meta_bytes = serde_json::to_vec_pretty(&meta).unwrap_or_default();
    let mut meta_with_nl = meta_bytes;
    meta_with_nl.push(b'\n');
    if write_atomic(&chunk_meta_path(&dir, index), &meta_with_nl).is_err() {
        return json!({ "ok": false, "error": "Could not save read-aloud audio." });
    }
    let chunk_count = manifest.get("ranges").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
    let mut ready = 0usize;
    for i in 0..chunk_count {
        if chunk_ready(&dir, i) {
            ready += 1;
        }
    }
    manifest["complete"] = json!(chunk_count > 0 && ready == chunk_count);
    let mut manifest_bytes = serde_json::to_vec_pretty(&manifest).unwrap_or_default();
    manifest_bytes.push(b'\n');
    let _ = write_atomic(&dir.join(MANIFEST_NAME), &manifest_bytes);
    json!({
        "ok": true,
        "key": key,
        "complete": manifest["complete"],
        "readyCount": ready,
        "chunkCount": chunk_count,
    })
}

// The native reader can play the requested passage immediately, without
// serializing the entire recording into the Electron JSON transport.
#[cfg(feature = "desktop")]
pub(crate) struct CachedAudio {
    dir: PathBuf,
    pub ranges: Value,
}

#[cfg(feature = "desktop")]
impl CachedAudio {
    pub fn open(user_data: &Path, paper_id: &str, settings: &Value) -> Option<Self> {
        let dir = audio_dir(user_data, paper_id, &settings_key(settings))?;
        let mut manifest = read_json(&dir.join(MANIFEST_NAME))?;
        Some(Self { dir, ranges: manifest.get_mut("ranges")?.take() })
    }

    pub fn chunk(&self, index: usize) -> Option<(Value, Vec<u8>)> {
        let meta = read_json(&chunk_meta_path(&self.dir, index))?;
        let path = wav_path(&self.dir, index);
        if !(1..=MAX_WAV_BYTES as u64).contains(&fs::metadata(&path).ok()?.len()) {
            return None;
        }
        Some((meta, fs::read(path).ok()?))
    }
}

pub fn load_audio(user_data: &Path, paper_id: &str, settings: &Value) -> Value {
    let status = saved_audio_status(user_data, paper_id, settings);
    if status.get("found").and_then(|v| v.as_bool()) != Some(true) {
        return json!({ "ok": true, "found": false, "key": status["key"], "complete": false, "chunks": [] });
    }
    let key = status.get("key").and_then(|v| v.as_str()).unwrap_or("");
    let Some(dir) = audio_dir(user_data, paper_id, key) else {
        return json!({ "ok": true, "found": false, "key": key, "complete": false, "chunks": [] });
    };
    let mut manifest = read_json(&dir.join(MANIFEST_NAME)).unwrap_or(json!({}));
    let count = manifest.get("ranges").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
    let mut chunks = Vec::new();
    for i in 0..count {
        if !chunk_ready(&dir, i) {
            chunks.push(Value::Null);
            continue;
        }
        let meta = read_json(&chunk_meta_path(&dir, i)).unwrap_or(json!({}));
        let wav = fs::read(wav_path(&dir, i)).unwrap_or_default();
        chunks.push(json!({
            "index": i,
            "range": meta.get("range").and_then(normalize_range).or_else(|| manifest.get("ranges").and_then(|v| v.get(i)).and_then(normalize_range)),
            "timings": normalize_timings(meta.get("timings").unwrap_or(&Value::Null)),
            "wavBase64": base64::engine::general_purpose::STANDARD.encode(wav),
            "result": meta.get("result").cloned().unwrap_or(json!({})),
        }));
    }
    if let Some(stored) = manifest.get_mut("settings") {
        stored["speed"] = json!(normalize_settings(settings).speed);
        let mut bytes = serde_json::to_vec_pretty(&manifest).unwrap_or_default();
        bytes.push(b'\n');
        let _ = write_atomic(&dir.join(MANIFEST_NAME), &bytes);
    }
    json!({
        "ok": true,
        "found": true,
        "key": key,
        "complete": status["complete"],
        "settings": manifest.get("settings").cloned().unwrap_or_else(|| normalize_settings(settings).to_json()),
        "ranges": manifest.get("ranges").and_then(|v| v.as_array()).map(|items| items.iter().filter_map(normalize_range).collect::<Vec<_>>()).unwrap_or_default(),
        "chunks": chunks,
    })
}

pub fn save_position(user_data: &Path, payload: &Value) -> Value {
    let paper_id = safe_paper_id(payload.get("paperId").and_then(|v| v.as_str()).unwrap_or(""));
    let Some(dir) = paper_dir(user_data, &paper_id) else {
        return json!({ "ok": false, "error": "Could not save the reading position." });
    };
    if paper_id.is_empty() {
        return json!({ "ok": false, "error": "Could not save the reading position." });
    }
    let record = json!({
        "paperId": paper_id,
        "wordIndex": as_finite(payload.get("wordIndex").unwrap_or(&Value::Null), 0.0).max(0.0) as i64,
        "chunkIndex": as_finite(payload.get("chunkIndex").unwrap_or(&Value::Null), 0.0).max(0.0) as i64,
        "offset": as_finite(payload.get("offset").unwrap_or(&Value::Null), 0.0).max(0.0),
        "finished": payload.get("finished").and_then(|v| v.as_bool()).unwrap_or(false),
        "settings": normalize_settings(payload.get("settings").unwrap_or(&Value::Null)).to_json(),
        "updatedAt": Utc::now().to_rfc3339(),
    });
    let mut bytes = serde_json::to_vec_pretty(&record).unwrap_or_default();
    bytes.push(b'\n');
    if write_atomic(&dir.join(POSITION_NAME), &bytes).is_err() {
        return json!({ "ok": false, "error": "Could not save the reading position." });
    }
    json!({ "ok": true, "position": record })
}

pub fn load_position(user_data: &Path, paper_id: &str) -> Value {
    let Some(dir) = paper_dir(user_data, paper_id) else {
        return json!({ "ok": true, "found": false, "position": null });
    };
    let Some(parsed) = read_json(&dir.join(POSITION_NAME)) else {
        return json!({ "ok": true, "found": false, "position": null });
    };
    json!({
        "ok": true,
        "found": true,
        "position": {
            "paperId": safe_paper_id(parsed.get("paperId").and_then(|v| v.as_str()).unwrap_or(paper_id)),
            "wordIndex": as_finite(parsed.get("wordIndex").unwrap_or(&Value::Null), 0.0).max(0.0) as i64,
            "chunkIndex": as_finite(parsed.get("chunkIndex").unwrap_or(&Value::Null), 0.0).max(0.0) as i64,
            "offset": as_finite(parsed.get("offset").unwrap_or(&Value::Null), 0.0).max(0.0),
            "finished": parsed.get("finished").and_then(|v| v.as_bool()).unwrap_or(false),
            "settings": normalize_settings(parsed.get("settings").unwrap_or(&Value::Null)).to_json(),
            "updatedAt": parsed.get("updatedAt").and_then(|v| v.as_str()).unwrap_or(""),
        }
    })
}
