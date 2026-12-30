//! Kokoro synthesis using the same full model, voices, and 24 kHz output as the previous worker.

use libloading::Library;
use ndarray::{Array1, Array2};
use ort::session::Session;
use ort::value::Tensor;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::ffi::{CStr, CString};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const SAMPLE_RATE: u32 = 24_000;
const MAX_PHONEME_LENGTH: usize = 510;
const HEADING_PACE_SCALE: f64 = 0.85;

struct KokoroEngine {
    _env: ort::environment::Environment,
    session: Session,
    voices: HashMap<String, Vec<f32>>,
    vocab: HashMap<char, i64>,
    espeak: Espeak,
}

struct Espeak {
    _lib: Library,
    text_to_phonemes: unsafe extern "C" fn(*mut *const libc_char, i32, i32) -> *const i8,
}

// libloading needs a C char alias without depending on the libc crate name clash.
#[allow(non_camel_case_types)]
type libc_char = std::os::raw::c_char;

static ENGINE: OnceLock<Mutex<Option<KokoroEngine>>> = OnceLock::new();

fn engine_slot() -> &'static Mutex<Option<KokoroEngine>> {
    ENGINE.get_or_init(|| Mutex::new(None))
}

pub fn kokoro_ready(models_dir: &Path) -> bool {
    model_path(models_dir).is_file() && models_dir.join("voices-v1.0.bin").is_file()
}

pub fn kokoro_voices(models_dir: &Path) -> Result<Vec<String>, String> {
    let voices = load_voices(&models_dir.join("voices-v1.0.bin"))?;
    let mut names: Vec<String> = voices.keys().cloned().collect();
    names.sort();
    Ok(names)
}

pub fn warm_kokoro(app_root: &Path, models_dir: &Path) -> Result<(), String> {
    let mut slot = engine_slot().lock().map_err(|error| error.to_string())?;
    if slot.is_none() {
        *slot = Some(KokoroEngine::load(app_root, models_dir)?);
    }
    Ok(())
}

pub fn synthesize_kokoro(
    app_root: &Path,
    models_dir: &Path,
    text: &str,
    voice: &str,
    speed: f64,
    heading: bool,
) -> Result<Value, String> {
    let mut slot = engine_slot().lock().map_err(|error| error.to_string())?;
    if slot.is_none() {
        *slot = Some(KokoroEngine::load(app_root, models_dir)?);
    }
    let engine = slot.as_mut().ok_or_else(|| "Kokoro did not start".to_string())?;
    let mut speed = if speed.is_finite() && speed > 0.0 { speed } else { 1.0 };
    if heading {
        speed *= HEADING_PACE_SCALE;
    }
    speed = speed.clamp(0.5, 2.0);
    let voice = if voice.is_empty() { "af_heart" } else { voice };
    let (samples, words) = engine.create_timed(text, voice, speed as f32)?;
    let duration = samples.len() as f64 / SAMPLE_RATE as f64;
    Ok(json!({
        "ok": true,
        "engine": "kokoro",
        "voice": voice,
        "sampleRate": SAMPLE_RATE,
        "duration": duration,
        "timing": "phoneme",
        "wavBase64": wav_base64(&samples, SAMPLE_RATE),
        "audioBase64": wav_base64(&samples, SAMPLE_RATE),
        "mimeType": "audio/wav",
        "words": words,
        "heading": heading,
        "headingPace": true,
    }))
}

impl KokoroEngine {
    fn load(app_root: &Path, models_dir: &Path) -> Result<Self, String> {
        let dylib = find_onnxruntime(app_root)?;
        let env = ort::init_from(&dylib)
            .map_err(|error| error.to_string())?
            .build()
            .map_err(|error| error.to_string())?;
        let model = model_path(models_dir);
        let session = Session::builder(&env)
            .map_err(|error| error.to_string())?
            .with_config_entry("session.intra_op.allow_spinning", "0")
            .map_err(|error| error.to_string())?
            .with_config_entry("session.inter_op.allow_spinning", "0")
            .map_err(|error| error.to_string())?
            .commit_from_file(&model)
            .map_err(|error| error.to_string())?;
        let config = session
            .metadata()
            .map_err(|error| error.to_string())?
            .custom("kokoro_config")
            .ok_or_else(|| "Kokoro model is missing its vocabulary".to_string())?;
        let parsed: Value = serde_json::from_str(&config).map_err(|error| error.to_string())?;
        let vocab_json = parsed
            .get("vocab")
            .and_then(|value| value.as_object())
            .ok_or_else(|| "Kokoro vocabulary is missing".to_string())?;
        let mut vocab = HashMap::new();
        for (key, value) in vocab_json {
            if let (Some(ch), Some(id)) = (key.chars().next(), value.as_i64()) {
                if key.chars().count() == 1 {
                    vocab.insert(ch, id);
                }
            }
        }
        Ok(Self {
            _env: env,
            session,
            voices: load_voices(&models_dir.join("voices-v1.0.bin"))?,
            vocab,
            espeak: Espeak::load(app_root)?,
        })
    }

    fn create_timed(&mut self, text: &str, voice: &str, speed: f32) -> Result<(Vec<f32>, Vec<Value>), String> {
        let style_bank = self
            .voices
            .get(voice)
            .ok_or_else(|| format!("Voice {voice} not found"))?
            .clone();
        let phonemes = self.phonemize(text)?;
        let batches = split_phonemes(&phonemes, MAX_PHONEME_LENGTH);
        if batches.is_empty() {
            return Err(format!("Nothing to synthesize, {text:?} produced no phonemes"));
        }
        let mut audio = Vec::new();
        let mut spoken = Vec::new();
        for (index, batch) in batches.iter().enumerate() {
            let pause = if index + 1 == batches.len() {
                0.0
            } else {
                pause_after(batch, 0.25, 0.1)
            };
            let (part, timings) = self.create_batch(batch, &style_bank, speed, pause)?;
            let offset = audio.len() as f64 / SAMPLE_RATE as f64;
            for mut timing in timings {
                timing.start += offset;
                timing.end += offset;
                spoken.push(timing);
            }
            audio.extend(part);
        }
        let (audio, spoken) = insert_pauses(audio, spoken, 0.25, 0.1);
        let grouped = group_phoneme_words(&spoken);
        let words = align_words(text, &grouped, audio.len() as f64 / SAMPLE_RATE as f64, &mut self.espeak, &self.vocab);
        Ok((audio, words))
    }

    fn phonemize(&mut self, text: &str) -> Result<String, String> {
        let raw = phonemize_text(text, &mut self.espeak)?;
        let filtered: String = raw.chars().filter(|ch| self.vocab.contains_key(ch)).collect();
        let collapsed = filtered.split_whitespace().collect::<Vec<_>>().join(" ");
        if collapsed.is_empty() {
            return Err(format!("Nothing to synthesize, {text:?} produced no phonemes"));
        }
        Ok(collapsed)
    }

    fn create_batch(
        &mut self,
        phonemes: &str,
        style_bank: &[f32],
        speed: f32,
        pause: f32,
    ) -> Result<(Vec<f32>, Vec<PhonemeTiming>), String> {
        let tokens: Vec<i64> = phonemes.chars().filter_map(|ch| self.vocab.get(&ch).copied()).collect();
        if tokens.is_empty() {
            return Err("No phonemes are in the model vocabulary".into());
        }
        let style = style_for(style_bank, tokens.len());
        let (mut audio, duration) = infer(&mut self.session, &tokens, &style, speed)?;
        let mut edges = token_edges(&duration, audio.len());
        if !edges.is_empty() {
            edges.remove(0);
        }
        let (trimmed, head) = trim_audio(&audio);
        audio = trimmed;
        for edge in &mut edges {
            *edge = edge.saturating_sub(head).min(audio.len());
        }
        if pause > 0.0 {
            audio.extend(std::iter::repeat(0.0).take((pause * SAMPLE_RATE as f32) as usize));
        }
        let known: String = phonemes.chars().filter(|ch| self.vocab.contains_key(ch)).collect();
        Ok((audio, timings(&known, &edges)))
    }
}

impl Espeak {
    fn load(app_root: &Path) -> Result<Self, String> {
        let lib_path = find_espeak_library(app_root)
            .ok_or_else(|| "espeak-ng library for Kokoro is missing".to_string())?;
        let data_path = find_site_file(app_root, "espeakng_loader/espeak-ng-data")
            .ok_or_else(|| "espeak-ng data for Kokoro is missing".to_string())?;
        let lib = unsafe { Library::new(&lib_path) }.map_err(|error| format!("Could not load espeak-ng: {error}"))?;
        unsafe {
            let initialize: libloading::Symbol<unsafe extern "C" fn(i32, i32, *const i8, i32) -> i32> =
                lib.get(b"espeak_Initialize").map_err(|error| error.to_string())?;
            let data = CString::new(data_path.to_string_lossy().as_bytes()).map_err(|error| error.to_string())?;
            // AUDIO_OUTPUT_SYNCHRONOUS = 2, no callback, path to espeak-ng-data
            if initialize(2, 0, data.as_ptr(), 0) < 0 {
                return Err("espeak-ng failed to start".into());
            }
            let set_voice: libloading::Symbol<unsafe extern "C" fn(*const i8) -> i32> =
                lib.get(b"espeak_SetVoiceByName").map_err(|error| error.to_string())?;
            let voice = CString::new("en-us").unwrap();
            if set_voice(voice.as_ptr()) != 0 {
                return Err("espeak-ng voice en-us is unavailable".into());
            }
            let text_to_phonemes = *lib
                .get::<unsafe extern "C" fn(*mut *const libc_char, i32, i32) -> *const i8>(b"espeak_TextToPhonemes")
                .map_err(|error| error.to_string())?;
            Ok(Self {
                _lib: lib,
                text_to_phonemes,
            })
        }
    }

    fn phonemes(&mut self, text: &str) -> Result<String, String> {
        let encoded = CString::new(text).map_err(|error| error.to_string())?;
        let mut cursor = encoded.as_ptr();
        let mut parts = Vec::new();
        let mode = ((b'_' as i32) << 8) | 0x02;
        unsafe {
            while !cursor.is_null() {
                let result = (self.text_to_phonemes)(&mut cursor, 1, mode);
                if !result.is_null() {
                    parts.push(CStr::from_ptr(result).to_string_lossy().into_owned());
                }
                if cursor.is_null() {
                    break;
                }
            }
        }
        Ok(parts.join(" "))
    }
}

#[derive(Clone)]
struct PhonemeTiming {
    phoneme: String,
    start: f64,
    end: f64,
}

fn model_path(models_dir: &Path) -> PathBuf {
    for name in ["kokoro-v1.0.onnx", "kokoro-v1.0.fp16.onnx", "kokoro-v1.0.int8.onnx"] {
        let candidate = models_dir.join(name);
        if candidate.is_file() {
            return candidate;
        }
    }
    models_dir.join("kokoro-v1.0.onnx")
}

fn site_package_roots(app_root: &Path) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let bundled = app_root.join("kokoro-runtime");
    if bundled.is_dir() {
        roots.push(bundled);
    }
    if let Ok(entries) = std::fs::read_dir(app_root.join(".venv/lib")) {
        for entry in entries.flatten() {
            roots.push(entry.path().join("site-packages"));
        }
    }
    roots
}

fn find_site_file(app_root: &Path, relative: &str) -> Option<PathBuf> {
    for root in site_package_roots(app_root) {
        let candidate = root.join(relative);
        if candidate.exists() {
            return Some(candidate);
        }
    }
    None
}

fn find_espeak_library(app_root: &Path) -> Option<PathBuf> {
    const NAMES: [&str; 4] = [
        "espeakng_loader/libespeak-ng.dylib",
        "espeakng_loader/libespeak-ng.so",
        "espeakng_loader/espeak-ng.dll",
        "espeakng_loader/libespeak-ng.dll",
    ];
    NAMES.iter().find_map(|name| find_site_file(app_root, name))
}

fn is_onnxruntime_library(name: &str) -> bool {
    name.starts_with("libonnxruntime.so")
        || (name.starts_with("libonnxruntime") && name.ends_with(".dylib"))
        || name.eq_ignore_ascii_case("onnxruntime.dll")
}

fn find_onnxruntime(app_root: &Path) -> Result<PathBuf, String> {
    if let Ok(path) = std::env::var("ORT_DYLIB_PATH") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Ok(path);
        }
    }
    if let Some(dir) = find_site_file(app_root, "onnxruntime/capi") {
        if let Ok(entries) = std::fs::read_dir(dir) {
            let mut found: Vec<PathBuf> = entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| {
                    path.file_name()
                        .and_then(|name| name.to_str())
                        .map(is_onnxruntime_library)
                        .unwrap_or(false)
                })
                .collect();
            found.sort();
            if let Some(path) = found.into_iter().next_back() {
                return Ok(path);
            }
        }
    }
    Err("ONNX Runtime library for Kokoro is missing".into())
}

pub fn kokoro_runtime_ready(app_root: &Path, models_dir: &Path) -> bool {
    kokoro_ready(models_dir)
        && find_onnxruntime(app_root).is_ok()
        && find_espeak_library(app_root).is_some()
}

fn load_voices(path: &Path) -> Result<HashMap<String, Vec<f32>>, String> {
    let file = std::fs::File::open(path).map_err(|error| error.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|error| error.to_string())?;
    let mut voices = HashMap::new();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
        let name = entry.name().trim_end_matches(".npy").to_string();
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).map_err(|error| error.to_string())?;
        voices.insert(name, read_npy_f32(&bytes)?);
    }
    Ok(voices)
}

fn read_npy_f32(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if bytes.len() < 10 || &bytes[..6] != b"\x93NUMPY" {
        return Err("Voice file is not a NumPy array".into());
    }
    let header_len = u16::from_le_bytes([bytes[8], bytes[9]]) as usize;
    let start = 10 + header_len;
    if start > bytes.len() {
        return Err("Voice array header is truncated".into());
    }
    Ok(bytes[start..]
        .chunks_exact(4)
        .map(|chunk| f32::from_le_bytes(chunk.try_into().unwrap()))
        .collect())
}

fn style_for(voice: &[f32], length: usize) -> Vec<f32> {
    let rows = voice.len() / 256;
    let row = length.min(rows).saturating_sub(1);
    voice[row * 256..(row + 1) * 256].to_vec()
}

fn infer(session: &mut Session, tokens: &[i64], style: &[f32], speed: f32) -> Result<(Vec<f32>, Vec<i64>), String> {
    let mut ids = Vec::with_capacity(tokens.len() + 2);
    ids.push(0);
    ids.extend_from_slice(tokens);
    ids.push(0);
    let input_ids = Array2::from_shape_vec((1, ids.len()), ids).map_err(|error| error.to_string())?;
    let style = Array2::from_shape_vec((1, style.len()), style.to_vec()).map_err(|error| error.to_string())?;
    let speed = Array1::from_vec(vec![speed]);
    let outputs = session
        .run(ort::inputs![
            "input_ids" => Tensor::from_array(input_ids).map_err(|error| error.to_string())?,
            "style" => Tensor::from_array(style).map_err(|error| error.to_string())?,
            "speed" => Tensor::from_array(speed).map_err(|error| error.to_string())?,
        ])
        .map_err(|error| error.to_string())?;
    let (_, audio) = outputs["waveform"].try_extract_tensor::<f32>().map_err(|error| error.to_string())?;
    let (_, duration) = outputs["duration"].try_extract_tensor::<i64>().map_err(|error| error.to_string())?;
    Ok((audio.to_vec(), duration.to_vec()))
}

fn is_mark(ch: char) -> bool {
    matches!(ch, ';' | ':' | ',' | '.' | '!' | '?' | '¡' | '¿' | '—' | '…' | '"' | '«' | '»' | '“' | '”' | '(' | ')' | '{' | '}' | '[' | ']')
}

fn punctuation_spans(text: &str) -> Vec<(usize, usize)> {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    let mut spans = Vec::new();
    let mut index = 0;
    while index < chars.len() {
        let mut start = index;
        while start < chars.len() && chars[start].1.is_whitespace() {
            start += 1;
        }
        let mark_start = start;
        let mut mark_end = mark_start;
        let mut saw = false;
        while mark_end < chars.len() {
            let ch = chars[mark_end].1;
            if !is_mark(ch) {
                break;
            }
            if (ch == ',' || ch == '.') && mark_end > 0 && mark_end + 1 < chars.len() && chars[mark_end - 1].1.is_ascii_digit() && chars[mark_end + 1].1.is_ascii_digit() {
                break;
            }
            saw = true;
            mark_end += 1;
        }
        if !saw {
            index += 1;
            continue;
        }
        while mark_end < chars.len() && chars[mark_end].1.is_whitespace() {
            mark_end += 1;
        }
        // Include the whitespace that belongs to this mark run, matching phonemizer.
        let span_start = {
            let mut cursor = mark_start;
            while cursor > 0 && chars[cursor - 1].1.is_whitespace() {
                cursor -= 1;
            }
            chars[cursor].0
        };
        let span_end = if mark_end < chars.len() { chars[mark_end].0 } else { text.len() };
        spans.push((span_start, span_end));
        index = mark_end.max(index + 1);
    }
    spans
}

fn phonemize_text(text: &str, espeak: &mut Espeak) -> Result<String, String> {
    let mut chunks = Vec::new();
    let mut parts: Vec<Part> = Vec::new();
    let mut cursor = 0;
    for (start, end) in punctuation_spans(text) {
        if start > cursor {
            parts.push(Part::Chunk(chunks.len()));
            chunks.push(text[cursor..start].to_string());
        }
        parts.push(Part::Mark(text[start..end].to_string()));
        cursor = end;
    }
    if cursor < text.len() {
        parts.push(Part::Chunk(chunks.len()));
        chunks.push(text[cursor..].to_string());
    }
    let mut phonemized = Vec::new();
    for chunk in &chunks {
        phonemized.push(postprocess_line(&espeak.phonemes(chunk)?));
    }
    let mut punctuated = String::new();
    let mut mark = None;
    for part in parts {
        match part {
            Part::Mark(value) => {
                if punctuated.ends_with(' ') {
                    punctuated.pop();
                }
                punctuated.push_str(&value);
                mark = Some(value);
            }
            Part::Chunk(index) => {
                let chunk = &phonemized[index];
                if !chunk.is_empty() {
                    punctuated.push_str(chunk);
                    mark = None;
                }
            }
        }
    }
    if let Some(mark) = mark {
        if !mark.ends_with(' ') {
            punctuated.push(' ');
        }
    }
    Ok(punctuated)
}

enum Part {
    Chunk(usize),
    Mark(String),
}

fn postprocess_line(line: &str) -> String {
    let mut line = line.trim().replace('\n', " ").replace("  ", " ");
    while line.contains("__") {
        line = line.replace("__", "_");
    }
    line = line.replace("_ ", " ");
    let words: Vec<String> = line
        .split(' ')
        .map(|word| word.trim().replace('_', ""))
        .filter(|word| !word.is_empty())
        .collect();
    if words.is_empty() {
        String::new()
    } else {
        format!("{} ", words.join(" "))
    }
}

fn split_phonemes(phonemes: &str, max_length: usize) -> Vec<String> {
    let atoms = atoms(phonemes.trim(), max_length);
    if atoms.is_empty() {
        return Vec::new();
    }
    let lengths: Vec<usize> = atoms.iter().map(|atom| atom.chars().count()).collect();
    let fewest = pack(&lengths, max_length).len();
    let mut low = *lengths.iter().max().unwrap_or(&1);
    let mut high = max_length;
    while low < high {
        let middle = (low + high) / 2;
        if pack(&lengths, middle).len() <= fewest {
            high = middle;
        } else {
            low = middle + 1;
        }
    }
    pack(&lengths, low)
        .into_iter()
        .map(|(start, end)| atoms[start..end].join(" "))
        .collect()
}

fn atoms(phonemes: &str, max_length: usize) -> Vec<String> {
    if phonemes.is_empty() {
        return Vec::new();
    }
    if phonemes.chars().count() <= max_length {
        return vec![phonemes.to_string()];
    }
    // Split after punctuation followed by whitespace, retaining the pause mark.
    for marks in [".!?…", ",;:", ""] {
        let mut pieces = Vec::new();
        let mut start = 0;
        for (index, ch) in phonemes.char_indices() {
            if ch.is_whitespace() && index > start
                && (marks.is_empty() || phonemes[..index].ends_with(|c| marks.contains(c)))
            {
                let piece = phonemes[start..index].trim();
                if !piece.is_empty() {
                    pieces.push(piece);
                }
                start = index + ch.len_utf8();
            }
        }
        let tail = phonemes[start..].trim();
        if !tail.is_empty() {
            pieces.push(tail);
        }
        if pieces.len() > 1 {
            return pieces.into_iter().flat_map(|piece| atoms(piece, max_length)).collect();
        }
    }
    phonemes
        .chars()
        .collect::<Vec<_>>()
        .chunks(max_length)
        .map(|chunk| chunk.iter().collect())
        .collect()
}

fn pack(lengths: &[usize], limit: usize) -> Vec<(usize, usize)> {
    let mut batches = Vec::new();
    let mut start = 0;
    let mut size = 0;
    for (index, length) in lengths.iter().enumerate() {
        let candidate = if index == start { *length } else { size + 1 + length };
        if candidate > limit && index > start {
            batches.push((start, index));
            start = index;
            size = *length;
        } else {
            size = candidate;
        }
    }
    if !lengths.is_empty() {
        batches.push((start, lengths.len()));
    }
    batches
}

fn pause_after(phonemes: &str, sentence: f32, clause: f32) -> f32 {
    match phonemes.trim_end().chars().last() {
        Some(mark) if ".!?…".contains(mark) => sentence,
        Some(mark) if ",;:".contains(mark) => clause,
        _ => 0.0,
    }
}

fn token_edges(duration: &[i64], samples: usize) -> Vec<usize> {
    let mut frames = Vec::with_capacity(duration.len() + 1);
    frames.push(0i64);
    let mut sum = 0i64;
    for value in duration {
        sum += *value;
        frames.push(sum);
    }
    let scale = if sum == 0 { 0.0 } else { samples as f64 / sum as f64 };
    frames.iter().map(|frame| (*frame as f64 * scale).round() as usize).collect()
}

fn timings(phonemes: &str, edges: &[usize]) -> Vec<PhonemeTiming> {
    phonemes
        .chars()
        .enumerate()
        .filter(|(index, _)| index + 1 < edges.len())
        .map(|(index, phoneme)| PhonemeTiming {
            phoneme: phoneme.to_string(),
            start: edges[index] as f64 / SAMPLE_RATE as f64,
            end: edges[index + 1] as f64 / SAMPLE_RATE as f64,
        })
        .collect()
}

fn trim_audio(audio: &[f32]) -> (Vec<f32>, usize) {
    let frame_length = 2048usize;
    let hop = 512usize;
    let pad = frame_length / 2;
    let mut padded = vec![0.0f32; pad];
    padded.extend_from_slice(audio);
    padded.extend(std::iter::repeat(0.0).take(pad));
    let mut rms = Vec::new();
    let mut start = 0;
    while start + frame_length <= padded.len() {
        let frame = &padded[start..start + frame_length];
        let power = frame.iter().map(|sample| sample * sample).sum::<f32>() / frame_length as f32;
        rms.push(power.sqrt());
        start += hop;
    }
    let peak = rms.iter().copied().fold(0.0f32, f32::max).max(1e-5);
    let nonsilent: Vec<usize> = rms
        .iter()
        .enumerate()
        .filter(|(_, value)| {
            let db = 20.0 * ((**value).max(1e-5) / peak).log10();
            db > -60.0
        })
        .map(|(index, _)| index)
        .collect();
    if nonsilent.is_empty() {
        return (audio.to_vec(), 0);
    }
    let start = nonsilent[0] * hop;
    let end = audio.len().min((nonsilent[nonsilent.len() - 1] + 1) * hop);
    let start = start.min(audio.len());
    let end = end.max(start);
    (audio[start..end].to_vec(), start)
}

fn insert_pauses(audio: Vec<f32>, timings: Vec<PhonemeTiming>, sentence: f64, clause: f64) -> (Vec<f32>, Vec<PhonemeTiming>) {
    if timings.is_empty() {
        return (audio, timings);
    }
    let frame = ((0.01 * SAMPLE_RATE as f64) as usize).max(1);
    let usable = audio.len() / frame * frame;
    let mut loudness = Vec::new();
    for chunk in audio[..usable].chunks(frame) {
        let mean = chunk.iter().map(|sample| sample * sample).sum::<f32>() / chunk.len() as f32;
        loudness.push(mean.sqrt());
    }
    let peak = loudness.iter().copied().fold(0.0f32, f32::max);
    let quiet: Vec<bool> = loudness
        .iter()
        .map(|value| *value <= peak * 10f32.powf(-40.0 / 20.0))
        .collect();
    let reach = 15usize;
    let mut parts: Vec<f32> = Vec::new();
    let mut moved = Vec::new();
    let mut cut = 0usize;
    let mut shift = 0.0;
    for timing in timings {
        moved.push(PhonemeTiming {
            phoneme: timing.phoneme.clone(),
            start: timing.start + shift,
            end: timing.end + shift,
        });
        let target = if ".!?…".contains(&timing.phoneme) {
            sentence
        } else if ",;:".contains(&timing.phoneme) {
            clause
        } else {
            0.0
        };
        if target == 0.0 {
            continue;
        }
        let at = ((timing.end * SAMPLE_RATE as f64) as usize) / frame;
        let (start, length) = quiet_run(&quiet, at, reach);
        let missing = target - length as f64 * 0.01;
        if length == 0 || missing <= 0.0 {
            continue;
        }
        let middle = (start + length / 2) * frame;
        parts.extend_from_slice(&audio[cut..middle.min(audio.len())]);
        parts.extend(std::iter::repeat(0.0).take((missing * SAMPLE_RATE as f64) as usize));
        cut = middle.min(audio.len());
        shift += missing;
    }
    if parts.is_empty() {
        return (audio, moved);
    }
    parts.extend_from_slice(&audio[cut..]);
    (parts, moved)
}

fn quiet_run(quiet: &[bool], at: usize, reach: usize) -> (usize, usize) {
    let mut best = None;
    let mut distance = usize::MAX;
    let begin = at.saturating_sub(reach);
    let end = (at + reach + 1).min(quiet.len());
    for index in begin..end {
        if quiet[index] && index.abs_diff(at) < distance {
            best = Some(index);
            distance = index.abs_diff(at);
        }
    }
    let Some(inside) = best else {
        return (at, 0);
    };
    let mut start = inside;
    while start > 0 && quiet[start - 1] {
        start -= 1;
    }
    let mut end = inside;
    while end + 1 < quiet.len() && quiet[end + 1] {
        end += 1;
    }
    (start, end - start + 1)
}

fn group_phoneme_words(timings: &[PhonemeTiming]) -> Vec<(String, f64, f64)> {
    let mut words = Vec::new();
    let mut current: Option<(String, f64, f64)> = None;
    for timing in timings {
        if timing.phoneme.trim().is_empty() {
            if let Some(word) = current.take() {
                words.push(word);
            }
            continue;
        }
        match &mut current {
            Some(word) => {
                word.0.push_str(&timing.phoneme);
                word.2 = timing.end;
            }
            None => current = Some((timing.phoneme.clone(), timing.start, timing.end)),
        }
    }
    if let Some(word) = current {
        words.push(word);
    }
    words
}

fn bare_phonemes(text: &str) -> String {
    text.chars().filter(|ch| *ch != 'ˈ' && *ch != 'ˌ' && !ch.is_whitespace()).collect()
}

fn align_words(
    text: &str,
    spoken: &[(String, f64, f64)],
    duration: f64,
    espeak: &mut Espeak,
    vocab: &HashMap<char, i64>,
) -> Vec<Value> {
    let source: Vec<&str> = text.split_whitespace().collect();
    if source.is_empty() {
        return Vec::new();
    }
    if spoken.is_empty() {
        return proportional(&source, duration);
    }
    if source.len() == spoken.len() {
        return source
            .iter()
            .zip(spoken)
            .map(|(word, item)| json!({"text": word, "start": item.1, "end": item.2, "estimated": false}))
            .collect();
    }
    if let Some(repaired) = repair_merged(&source, spoken, espeak, vocab) {
        return repaired;
    }
    greedy(&source, spoken, duration)
}

fn phonemize_word(word: &str, espeak: &mut Espeak, vocab: &HashMap<char, i64>) -> String {
    let raw = phonemize_text(word, espeak).unwrap_or_default();
    raw.chars().filter(|ch| vocab.contains_key(ch)).collect::<String>().trim().to_string()
}

fn repair_merged(
    source: &[&str],
    spoken: &[(String, f64, f64)],
    espeak: &mut Espeak,
    vocab: &HashMap<char, i64>,
) -> Option<Vec<Value>> {
    let mut aligned = Vec::new();
    let mut word_index = 0;
    let mut group_index = 0;
    while word_index < source.len() && group_index < spoken.len() {
        let group = &spoken[group_index];
        let mut remaining = bare_phonemes(&group.0);
        let mut matched = Vec::new();
        while !remaining.is_empty() && word_index + matched.len() < source.len() && matched.len() < 4 {
            let candidate = source[word_index + matched.len()];
            let piece = bare_phonemes(&phonemize_word(candidate, espeak, vocab));
            if piece.is_empty() {
                matched.push(candidate);
                continue;
            }
            if remaining.starts_with(&piece) {
                matched.push(candidate);
                remaining = remaining[piece.len()..].to_string();
                continue;
            }
            if piece.starts_with(&remaining) && remaining.chars().count() <= 2 {
                matched.push(candidate);
                remaining.clear();
                break;
            }
            break;
        }
        if !remaining.is_empty() && !matched.is_empty() && remaining.chars().count() <= 2 {
            remaining.clear();
        }
        if matched.is_empty() || !remaining.is_empty() {
            return None;
        }
        aligned.extend(split_group(&matched, group, espeak, vocab, matched.len() > 1));
        word_index += matched.len();
        group_index += 1;
    }
    if word_index != source.len() || group_index != spoken.len() {
        return None;
    }
    Some(aligned)
}

fn split_group(
    words: &[&str],
    group: &(String, f64, f64),
    espeak: &mut Espeak,
    vocab: &HashMap<char, i64>,
    estimated: bool,
) -> Vec<Value> {
    if words.len() == 1 {
        return vec![json!({"text": words[0], "start": group.1, "end": group.2, "estimated": estimated})];
    }
    let weights: Vec<usize> = words
        .iter()
        .map(|word| bare_phonemes(&phonemize_word(word, espeak, vocab)).chars().count().max(1))
        .collect();
    let total: usize = weights.iter().sum::<usize>().max(1);
    let span = (group.2 - group.1).max(0.0);
    let mut cursor = group.1;
    let mut out = Vec::new();
    for (index, (word, weight)) in words.iter().zip(weights).enumerate() {
        let end = if index + 1 == words.len() {
            group.2
        } else {
            cursor + span * (weight as f64 / total as f64)
        };
        out.push(json!({"text": word, "start": cursor, "end": end, "estimated": true}));
        cursor = end;
    }
    out
}

fn greedy(source: &[&str], spoken: &[(String, f64, f64)], duration: f64) -> Vec<Value> {
    let mut aligned = Vec::new();
    let mut spoken_index = 0;
    for word in source {
        if spoken_index >= spoken.len() {
            break;
        }
        let group = &spoken[spoken_index];
        spoken_index += 1;
        aligned.push(json!({"text": word, "start": group.1, "end": group.2, "estimated": true}));
    }
    if aligned.len() < source.len() {
        let tail = aligned.last().and_then(|word| word.get("end")).and_then(|value| value.as_f64()).unwrap_or(0.0);
        aligned.extend(proportional_from(&source[aligned.len()..], duration, tail));
    } else if spoken_index < spoken.len() {
        if let Some(last) = aligned.last_mut() {
            last["end"] = json!(spoken[spoken.len() - 1].2);
        }
    }
    aligned
}

fn proportional(words: &[&str], duration: f64) -> Vec<Value> {
    proportional_from(words, duration, 0.0)
}

fn proportional_from(words: &[&str], duration: f64, start: f64) -> Vec<Value> {
    let weights: Vec<usize> = words
        .iter()
        .map(|word| word.chars().filter(|ch| ch.is_alphanumeric()).count().max(1))
        .collect();
    let total: usize = weights.iter().sum::<usize>().max(1);
    let span = (duration - start).max(0.0);
    let mut cursor = start;
    let mut out = Vec::new();
    for (word, weight) in words.iter().zip(weights) {
        let piece = span * (weight as f64 / total as f64);
        out.push(json!({"text": word, "start": cursor, "end": cursor + piece, "estimated": true}));
        cursor += piece;
    }
    if let Some(last) = out.last_mut() {
        last["end"] = json!(duration);
    }
    out
}

pub(crate) fn wav_base64(samples: &[f32], sample_rate: u32) -> String {
    let peak = samples.iter().copied().map(f32::abs).fold(0.0f32, f32::max);
    let scale = if peak > 1.0 { 1.0 / peak } else { 1.0 };
    let mut pcm = Vec::with_capacity(samples.len() * 2);
    for sample in samples {
        let value = (sample * scale * 32767.0).clamp(-32767.0, 32767.0) as i16;
        pcm.extend_from_slice(&value.to_le_bytes());
    }
    let mut wav = Vec::new();
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + pcm.len() as u32).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
    wav.extend(pcm);
    base64::Engine::encode(&base64::engine::general_purpose::STANDARD, wav)
}

#[cfg(test)]
mod batching_tests {
    use super::*;

    #[test]
    fn long_phonemes_preserve_words_and_punctuation() {
        let input = "hɛləʊ… æ, b: c! ".repeat(80);
        let chunks = split_phonemes(&input, MAX_PHONEME_LENGTH);
        assert!(chunks.len() > 1);
        assert!(chunks.iter().all(|s| s.chars().count() <= MAX_PHONEME_LENGTH));
        assert_eq!(chunks.join(" "), input.trim());
        assert_eq!(atoms("a.   b, c", 4), ["a.", "b, c"]);
        assert_eq!(atoms("æææææ", 2), ["ææ", "ææ", "æ"]);
    }
}
