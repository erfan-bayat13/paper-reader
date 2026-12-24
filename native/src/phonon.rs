//! Phonon synthesis through the same Rust runtime the previous Python package wrapped.

use ptts::checkpoint::{Checkpoint, ResolveOptions};
use ptts::preprocess::Lang;
use ptts::synth::{DeviceKind, Quant, SpeechOptions, Synth};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const HEADING_DURATION_DELTA: &str = "0.8";

struct PhononEngine {
    normal: Synth,
    heading: Synth,
}

static ENGINE: OnceLock<Mutex<Option<PhononEngine>>> = OnceLock::new();

fn engine_slot() -> &'static Mutex<Option<PhononEngine>> {
    ENGINE.get_or_init(|| Mutex::new(None))
}

pub fn phonon_cached(models_dir: &Path) -> bool {
    models_dir.join("phonon/.ready").is_file()
        || local_checkpoint(models_dir).is_some()
        || hf_snapshot_present()
}

pub fn prepare_phonon(models_dir: &Path, hf_home: &Path) -> Result<(), String> {
    configure_cache(hf_home);
    let mut slot = engine_slot().lock().map_err(|error| error.to_string())?;
    if slot.is_none() {
        *slot = Some(PhononEngine::load(models_dir)?);
    }
    std::fs::create_dir_all(models_dir.join("phonon")).map_err(|error| error.to_string())?;
    std::fs::write(models_dir.join("phonon/.ready"), "ready\n").map_err(|error| error.to_string())?;
    Ok(())
}

pub fn synthesize_phonon(
    models_dir: &Path,
    hf_home: &Path,
    text: &str,
    voice: &str,
    heading: bool,
) -> Result<Value, String> {
    configure_cache(hf_home);
    let mut slot = engine_slot().lock().map_err(|error| error.to_string())?;
    if slot.is_none() {
        *slot = Some(PhononEngine::load(models_dir)?);
    }
    let engine = slot.as_mut().ok_or_else(|| "Phonon did not start".to_string())?;
    let synth = if heading { &engine.heading } else { &engine.normal };
    let voice = if voice.is_empty() { "default" } else { voice };
    let pcm = if voice == "default" {
        synth.say(text).map_err(|error| error.to_string())?
    } else {
        synth
            .say_with(text, &SpeechOptions::default().voice(voice))
            .map_err(|error| error.to_string())?
    };
    let sample_rate = synth.sample_rate();
    let duration = if sample_rate == 0 {
        0.0
    } else {
        pcm.len() as f64 / sample_rate as f64
    };
    Ok(json!({
        "ok": true,
        "engine": "phonon",
        "voice": voice,
        "sampleRate": sample_rate,
        "duration": duration,
        "timing": "estimated",
        "wavBase64": crate::kokoro::wav_base64(&pcm, sample_rate),
        "words": proportional_words(text, duration),
        "note": "Phonon does not emit word timestamps; highlight timing is estimated from word length.",
        "heading": heading,
        "headingPace": true,
    }))
}

impl PhononEngine {
    fn load(models_dir: &Path) -> Result<Self, String> {
        Ok(Self {
            normal: load_synth(models_dir, false)?,
            heading: load_synth(models_dir, true)?,
        })
    }
}

fn load_synth(models_dir: &Path, heading: bool) -> Result<Synth, String> {
    let source = local_checkpoint(models_dir)
        .map(|path| path.display().to_string())
        .unwrap_or_else(|| ptts::checkpoint::DEFAULT_MODEL.to_string());
    let checkpoint = Checkpoint::locate(
        &source,
        ResolveOptions {
            quant: Quant::F32,
            weights: None,
        },
    )
    .or_else(|_| {
        Checkpoint::locate(
            ptts::checkpoint::DEFAULT_MODEL,
            ResolveOptions {
                quant: Quant::F32,
                weights: None,
            },
        )
    })
    .map_err(|error| error.to_string())?;
    let mut synth = checkpoint
        .builder(Lang::En)
        .device(DeviceKind::Cpu)
        .build()
        .map_err(|error| error.to_string())?;
    checkpoint.register_voices(&mut synth);
    if heading {
        let mut conditions = HashMap::new();
        conditions.insert("duration_delta".to_string(), HEADING_DURATION_DELTA.to_string());
        synth.set_conditions(conditions).map_err(|error| error.to_string())?;
    }
    Ok(synth)
}

fn local_checkpoint(models_dir: &Path) -> Option<PathBuf> {
    let dir = models_dir.join("phonon");
    if dir.join("model.safetensors").is_file() || dir.join("config.json").is_file() {
        Some(dir)
    } else {
        None
    }
}

fn hf_snapshot_present() -> bool {
    let home = std::env::var("HF_HOME")
        .map(PathBuf::from)
        .or_else(|_| std::env::var("HOME").map(|home| PathBuf::from(home).join(".cache/huggingface")))
        .unwrap_or_else(|_| PathBuf::from(".cache/huggingface"));
    let hub = std::env::var("HUGGINGFACE_HUB_CACHE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home.join("hub"));
    hub.join("models--gradium--phonon-31m-en").is_dir()
}

fn configure_cache(hf_home: &Path) {
    std::env::set_var("HF_HOME", hf_home);
    std::env::set_var("HUGGINGFACE_HUB_CACHE", hf_home.join("hub"));
}

fn proportional_words(text: &str, duration: f64) -> Vec<Value> {
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.is_empty() {
        return Vec::new();
    }
    let weights: Vec<usize> = words
        .iter()
        .map(|word| word.chars().filter(|ch| ch.is_alphanumeric()).count().max(1))
        .collect();
    let total: usize = weights.iter().sum::<usize>().max(1);
    let span = duration.max(0.0);
    let mut cursor = 0.0;
    let mut out = Vec::new();
    for (word, weight) in words.iter().zip(weights) {
        let piece = span * (weight as f64 / total as f64);
        out.push(json!({
            "text": word,
            "start": cursor,
            "end": cursor + piece,
            "estimated": true,
        }));
        cursor += piece;
    }
    if let Some(last) = out.last_mut() {
        last["end"] = json!(duration);
    }
    out
}
