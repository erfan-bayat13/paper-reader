use crate::paths::{resolve_models_dir, resolve_python, resolve_tts_worker, RuntimePaths};
use crate::speech_headings::heading_pace;
use crate::tts_setup::{hf_env, speech_paths};
use crate::voices::get_voice;
use crate::word_timings::{estimate_word_timings, timings_from_alignment, timings_from_word_segments};
use base64::Engine;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex};

pub struct TtsWorker {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    next_id: u64,
    pending: Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>,
}

impl TtsWorker {
    pub fn new() -> Self {
        Self {
            child: None,
            stdin: None,
            next_id: 1,
            pending: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub async fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill().await;
        }
        self.stdin = None;
        self.pending.lock().await.clear();
    }

    async fn ensure(&mut self, paths: &RuntimePaths) -> Result<(), String> {
        if self.child.as_mut().and_then(|child| child.id()).is_some() && self.stdin.is_some() {
            return Ok(());
        }
        let python = resolve_python(paths);
        let worker = resolve_tts_worker(paths);
        let models = resolve_models_dir(paths);
        let speech = speech_paths(&paths.app_root, &models);
        let mut command = Command::new(python);
        command
            .arg(&worker)
            .current_dir(worker.parent().and_then(|p| p.parent()).unwrap_or(&paths.app_root))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .env("PYTHONUNBUFFERED", "1")
            .env("PAPER_READER_TTS_MODELS", &speech.models_dir)
            .env("HF_HOME", &speech.hf_home)
            .env("HUGGINGFACE_HUB_CACHE", speech.hf_home.join("hub"));
        for (key, value) in hf_env(&speech) {
            command.env(key, value);
        }
        let mut child = command.spawn().map_err(|error| error.to_string())?;
        let stdout = child.stdout.take().ok_or_else(|| "TTS worker stdout missing".to_string())?;
        self.stdin = child.stdin.take();
        let pending = self.pending.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                if let Ok(message) = serde_json::from_str::<Value>(line) {
                    if let Some(id) = message.get("id").and_then(|v| v.as_u64()) {
                        if let Some(sender) = pending.lock().await.remove(&id) {
                            let _ = sender.send(message);
                        }
                    }
                }
            }
            let mut pending = pending.lock().await;
            for (_, sender) in pending.drain() {
                let _ = sender.send(json!({"ok": false, "error": "TTS worker exited"}));
            }
        });
        self.child = Some(child);
        Ok(())
    }

    pub async fn request(&mut self, paths: &RuntimePaths, payload: Value) -> Result<Value, String> {
        self.ensure(paths).await?;
        let id = self.next_id;
        self.next_id += 1;
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);
        let mut message = payload;
        message["id"] = json!(id);
        if let Err(error) = write_worker_message(self, &message).await {
            self.pending.lock().await.remove(&id);
            self.stop().await;
            self.ensure(paths).await?;
            let retry_id = self.next_id;
            self.next_id += 1;
            let (retry_tx, retry_rx) = oneshot::channel();
            self.pending.lock().await.insert(retry_id, retry_tx);
            message["id"] = json!(retry_id);
            write_worker_message(self, &message)
                .await
                .map_err(|retry_error| format!("{error}; {retry_error}"))?;
            return retry_rx.await.map_err(|_| "TTS worker stopped".to_string());
        }
        rx.await.map_err(|_| "TTS worker stopped".to_string())
    }
}

async fn write_worker_message(worker: &mut TtsWorker, message: &Value) -> Result<(), String> {
    let stdin = worker.stdin.as_mut().ok_or_else(|| "TTS worker is not running".to_string())?;
    stdin
        .write_all(format!("{}\n", message).as_bytes())
        .await
        .map_err(|error| error.to_string())?;
    stdin.flush().await.map_err(|error| error.to_string())
}

fn heading_adjusted(body: &Value, min: f64, max: f64) -> Option<f64> {
    let pace = body.get("pace").or_else(|| body.get("speed")).and_then(|v| v.as_f64());
    if body.get("heading").and_then(|v| v.as_bool()) != Some(true) {
        return pace;
    }
    Some(heading_pace(pace.unwrap_or(1.0), min, max))
}

fn audio_payload(engine: &str, voice: &str, mime: &str, audio: &[u8], timing: &str, words: Value, duration: f64, text: &str) -> Value {
    json!({
        "ok": true,
        "engine": engine,
        "voice": voice,
        "mimeType": mime,
        "audioBase64": base64::engine::general_purpose::STANDARD.encode(audio),
        "timing": timing,
        "words": if words.as_array().map(|a| !a.is_empty()).unwrap_or(false) { words } else { json!(estimate_word_timings(text, duration)) },
        "duration": duration,
    })
}

pub fn requested_provider(body: &Value, secrets: &Value) -> String {
    body.get("provider")
        .and_then(|v| v.as_str())
        .unwrap_or(secrets["tts"]["provider"].as_str().unwrap_or("local"))
        .to_string()
}

pub async fn synthesize<E, Fut>(body: &Value, secrets: &Value, worker: &mut TtsWorker, paths: &RuntimePaths, emit: E) -> Value
where
    E: Fn(Value) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    let provider = requested_provider(body, secrets);
    if provider != "local" {
        return match synthesize_external(body, secrets, &provider, &emit).await {
            Ok(value) => value,
            Err(error) => json!({ "ok": false, "error": error }),
        };
    }
    if let Some(voice_id) = body.get("voiceId").and_then(|v| v.as_str()) {
        if let Some(selected) = get_voice(voice_id) {
            if selected.get("backend").and_then(|v| v.as_str()) == Some("elevenlabs") {
                let mut cloned = body.clone();
                cloned["provider"] = json!("elevenlabs");
                cloned["voiceId"] = selected.get("voiceId").cloned().unwrap_or(json!(""));
                return match synthesize_external(&cloned, secrets, "elevenlabs", &emit).await {
                    Ok(value) => value,
                    Err(error) => json!({ "ok": false, "error": error }),
                };
            }
        }
    }
    let text = body.get("text").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if text.is_empty() {
        return json!({ "ok": false, "error": "Nothing to read" });
    }
    let engine = body
        .get("engine")
        .and_then(|v| v.as_str())
        .unwrap_or("kokoro")
        .to_ascii_lowercase();
    let voice = body.get("voice").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let speed = body.get("speed").or_else(|| body.get("pace")).and_then(|v| v.as_f64()).unwrap_or(1.0);
    let heading = body.get("heading").and_then(|v| v.as_bool()).unwrap_or(false);
    if engine == "phonon" {
        let models = resolve_models_dir(paths);
        let hf_home = crate::tts_setup::speech_paths(&paths.app_root, &models).hf_home;
        let voice_name = if voice.is_empty() { "default".to_string() } else { voice };
        return match tokio::task::spawn_blocking(move || {
            crate::phonon::synthesize_phonon(&models, &hf_home, &text, &voice_name, heading)
        })
        .await
        {
            Ok(Ok(value)) => value,
            Ok(Err(error)) => json!({ "ok": false, "error": error }),
            Err(error) => json!({ "ok": false, "error": error.to_string() }),
        };
    }
    if engine == "kokoro" || engine.is_empty() {
        let models = resolve_models_dir(paths);
        let app_root = [&paths.app_root, &paths.resources, &paths.user_data]
            .into_iter()
            .find(|root| crate::kokoro::kokoro_runtime_ready(root, &models))
            .cloned()
            .unwrap_or_else(|| paths.app_root.clone());
        let voice_name = if voice.is_empty() { "af_heart".to_string() } else { voice };
        return match tokio::task::spawn_blocking(move || {
            crate::kokoro::synthesize_kokoro(&app_root, &models, &text, &voice_name, speed, heading)
        })
        .await
        {
            Ok(Ok(value)) => value,
            Ok(Err(error)) => json!({ "ok": false, "error": error }),
            Err(error) => json!({ "ok": false, "error": error.to_string() }),
        };
    }
    match worker
        .request(
            paths,
            json!({
                "cmd": "synthesize",
                "text": text,
                "engine": engine,
                "voice": if voice.is_empty() { "af_heart".to_string() } else { voice },
                "speed": speed,
                "heading": heading,
            }),
        )
        .await
    {
        Ok(value) => value,
        Err(error) => json!({ "ok": false, "error": error }),
    }
}

async fn synthesize_external<E, Fut>(body: &Value, secrets: &Value, provider: &str, emit: &E) -> Result<Value, String>
where
    E: Fn(Value) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    let slot = &secrets["tts"]["providers"][provider];
    let text = body.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
    match provider {
        "elevenlabs" => {
            let api_key = slot.get("key").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if api_key.is_empty() {
                return Err("ElevenLabs API key is not configured. Add a key in Settings.".into());
            }
            let voice = body.get("voiceId").and_then(|v| v.as_str()).or_else(|| slot.get("voice").and_then(|v| v.as_str())).unwrap_or("JBFqnCBsd6RMkjVDRZzb");
            let base = slot.get("endpoint").and_then(|v| v.as_str()).unwrap_or("https://api.elevenlabs.io").trim_end_matches('/');
            let speed = heading_adjusted(body, 0.7, 1.2);
            let url = format!("{base}/v1/text-to-speech/{voice}/with-timestamps?output_format=mp3_44100_128");
            let mut payload = json!({ "text": text, "model_id": "eleven_flash_v2_5" });
            if let Some(speed) = speed {
                payload["voice_settings"] = json!({ "speed": speed.max(0.7).min(1.2) });
            }
            let response = reqwest::Client::new()
                .post(url)
                .header("xi-api-key", api_key.clone())
                .json(&payload)
                .send()
                .await
                .map_err(|error| error.to_string())?;
            if response.status().is_success() {
                let data: Value = response.json().await.map_err(|error| error.to_string())?;
                let audio = base64::engine::general_purpose::STANDARD
                    .decode(data.get("audio_base64").and_then(|v| v.as_str()).unwrap_or(""))
                    .unwrap_or_default();
                let alignment = data.get("alignment").or_else(|| data.get("normalized_alignment")).cloned().unwrap_or(Value::Null);
                let aligned = timings_from_alignment(&text, &alignment);
                return Ok(audio_payload(
                    "elevenlabs",
                    voice,
                    "audio/mpeg",
                    &audio,
                    if aligned.is_empty() { "estimated" } else { "native" },
                    json!(aligned),
                    0.0,
                    &text,
                ));
            }
            let fallback = format!("{base}/v1/text-to-speech/{voice}?output_format=mp3_44100_128");
            let response = reqwest::Client::new()
                .post(fallback)
                .header("xi-api-key", api_key)
                .json(&payload)
                .send()
                .await
                .map_err(|error| error.to_string())?;
            if !response.status().is_success() {
                return Err(format!("ElevenLabs TTS failed ({})", response.status().as_u16()));
            }
            let audio = response.bytes().await.map_err(|error| error.to_string())?;
            Ok(audio_payload("elevenlabs", voice, "audio/mpeg", &audio, "estimated", json!([]), 0.0, &text))
        }
        "gradium" => {
            let api_key = slot.get("key").and_then(|v| v.as_str()).unwrap_or("");
            if api_key.is_empty() {
                return Err("Add a Gradium API key in Settings.".into());
            }
            let voice = body.get("voiceId").and_then(|v| v.as_str()).or_else(|| slot.get("voice").and_then(|v| v.as_str())).unwrap_or("Bla6SbVMczYnOhfK");
            let pace = heading_adjusted(body, 0.5, 2.0).unwrap_or(1.0).max(0.5).min(2.0);
            let mut request_body = json!({
                "text": text,
                "voice_id": voice,
                "output_format": "pcm",
                "only_audio": false,
                "model_name": "default",
            });
            if (pace - 1.0).abs() >= 0.001 {
                let bonus = if pace > 1.0 { (-(pace - 1.0) * 2.0).max(-2.0).min(-0.1) } else { ((1.0 - pace) * 2.0).max(0.1).min(4.0) };
                request_body["json_config"] = json!({ "padding_bonus": bonus });
            }
            let base = slot.get("endpoint").and_then(|v| v.as_str()).unwrap_or("https://api.gradium.ai").trim_end_matches('/');
            let url = if base.ends_with("/api/speech/tts") { base.to_string() } else if base.ends_with("/api") { format!("{base}/speech/tts") } else { format!("{base}/api/speech/tts") };
            let response = reqwest::Client::new()
                .post(url)
                .header("x-api-key", api_key)
                .json(&request_body)
                .send()
                .await
                .map_err(|error| error.to_string())?;
            if !response.status().is_success() {
                return Err(format!("Gradium TTS failed ({})", response.status().as_u16()));
            }
            let stream_id = body.get("streamId").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let (pcm, words) = read_gradium_stream(response, &stream_id, emit).await?;
            if pcm.is_empty() {
                return Err("Gradium returned empty audio.".into());
            }
            let wav = pcm_to_wav(&pcm, 48000);
            let aligned = timings_from_word_segments(&text, &json!(words));
            Ok(audio_payload(
                "gradium",
                voice,
                "audio/wav",
                &wav,
                if aligned.is_empty() { "estimated" } else { "native" },
                json!(aligned),
                pcm.len() as f64 / (48000.0 * 2.0),
                &text,
            ))
        }
        "openai" | "custom" => {
            let url = slot.get("endpoint").and_then(|v| v.as_str()).unwrap_or(if provider == "openai" { "https://api.openai.com/v1/audio/speech" } else { "" });
            if url.is_empty() {
                return Err("Add a speech endpoint in Settings.".into());
            }
            let api_key = slot.get("key").and_then(|v| v.as_str()).unwrap_or("");
            if provider == "openai" && api_key.is_empty() {
                return Err("Add a speech API key in Settings.".into());
            }
            let voice = body.get("voice").and_then(|v| v.as_str()).or_else(|| slot.get("voice").and_then(|v| v.as_str())).unwrap_or(if provider == "openai" { "alloy" } else { "" });
            let speed = heading_adjusted(body, 0.25, 4.0);
            let openai_like = provider == "openai" || url.to_lowercase().contains("openai.com") || url.to_lowercase().contains("/audio/speech");
            let mut request = reqwest::Client::new().post(url);
            if !api_key.is_empty() {
                request = request.bearer_auth(api_key);
            }
            let payload = if openai_like {
                let mut body_json = json!({ "model": "tts-1", "voice": voice, "input": text });
                if let Some(speed) = speed {
                    body_json["speed"] = json!(speed.max(0.25).min(4.0));
                }
                body_json
            } else {
                let mut body_json = json!({ "text": text, "input": text, "voice": voice });
                if let Some(speed) = speed {
                    body_json["speed"] = json!(speed);
                }
                body_json
            };
            let response = request.json(&payload).send().await.map_err(|error| error.to_string())?;
            if !response.status().is_success() {
                return Err(format!("Speech request failed ({})", response.status().as_u16()));
            }
            let content_type = response.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("audio/mpeg").to_string();
            if content_type.contains("json") {
                let data: Value = response.json().await.map_err(|error| error.to_string())?;
                let encoded = data.get("audio_base64").or_else(|| data.get("audioBase64")).or_else(|| data.get("wavBase64")).and_then(|v| v.as_str()).unwrap_or("");
                let audio = base64::engine::general_purpose::STANDARD.decode(encoded).unwrap_or_default();
                let words = data.get("words").cloned().unwrap_or(json!([]));
                return Ok(audio_payload(provider, voice, data.get("mimeType").and_then(|v| v.as_str()).unwrap_or("audio/mpeg"), &audio, if words.as_array().map(|a| !a.is_empty()).unwrap_or(false) { "native" } else { "estimated" }, words, 0.0, &text));
            }
            let audio = response.bytes().await.map_err(|error| error.to_string())?;
            Ok(audio_payload(provider, voice, &content_type, &audio, "estimated", json!([]), 0.0, &text))
        }
        _ => Err("External speech failed".into()),
    }
}

fn apply_gradium_message(message: &Value, pcm: &mut Vec<u8>, words: &mut Vec<Value>) -> Result<Option<Value>, String> {
    if message["type"] == "error" {
        return Err(message
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("Gradium TTS failed.")
            .to_string());
    }
    if message["type"] == "audio" {
        if let Some(encoded) = message.get("audio").and_then(|v| v.as_str()) {
            let decoded = base64::engine::general_purpose::STANDARD.decode(encoded).unwrap_or_default();
            if !decoded.is_empty() {
                pcm.extend_from_slice(&decoded);
                return Ok(Some(json!({
                    "kind": "audio",
                    "pcmBase64": encoded,
                    "sampleRate": 48000,
                    "start": message.get("start_s").and_then(|v| v.as_f64()).unwrap_or(0.0),
                    "end": message.get("stop_s").and_then(|v| v.as_f64()).unwrap_or(0.0),
                })));
            }
        }
    }
    if message["type"] == "text" {
        let word = json!({
            "text": message.get("text").and_then(|v| v.as_str()).unwrap_or(""),
            "start": message.get("start_s").and_then(|v| v.as_f64()).unwrap_or(0.0),
            "end": message.get("stop_s").and_then(|v| v.as_f64()).unwrap_or(0.0),
        });
        words.push(word.clone());
        return Ok(Some(json!({
            "kind": "text",
            "text": word["text"],
            "start": word["start"],
            "end": word["end"],
        })));
    }
    Ok(None)
}

async fn read_gradium_stream<E, Fut>(mut response: reqwest::Response, stream_id: &str, emit: &E) -> Result<(Vec<u8>, Vec<Value>), String>
where
    E: Fn(Value) -> Fut,
    Fut: std::future::Future<Output = ()>,
{
    let mut pending = Vec::new();
    let mut pcm = Vec::new();
    let mut words = Vec::new();
    let mut raw = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
        raw.extend_from_slice(&chunk);
        pending.extend_from_slice(&chunk);
        while let Some(newline) = pending.iter().position(|byte| *byte == b'\n') {
            let line = pending.drain(..=newline).collect::<Vec<u8>>();
            let text = String::from_utf8_lossy(&line);
            let trimmed = text.trim();
            if trimmed.is_empty() || trimmed.starts_with('[') {
                continue;
            }
            if let Ok(message) = serde_json::from_str::<Value>(trimmed) {
                if let Some(event) = apply_gradium_message(&message, &mut pcm, &mut words)? {
                    if !stream_id.is_empty() {
                        let mut payload = event;
                        payload["streamId"] = json!(stream_id);
                        emit(payload).await;
                    }
                }
            }
        }
    }
    if pcm.is_empty() {
        let text = String::from_utf8_lossy(&raw);
        let trimmed = text.trim();
        let messages: Vec<Value> = if trimmed.starts_with('[') {
            serde_json::from_str(trimmed).unwrap_or_default()
        } else {
            trimmed
                .lines()
                .filter(|line| !line.trim().is_empty())
                .filter_map(|line| serde_json::from_str(line).ok())
                .collect()
        };
        for message in messages {
            if let Some(event) = apply_gradium_message(&message, &mut pcm, &mut words)? {
                if !stream_id.is_empty() {
                    let mut payload = event;
                    payload["streamId"] = json!(stream_id);
                    emit(payload).await;
                }
            }
        }
    } else if !pending.is_empty() {
        let text = String::from_utf8_lossy(&pending);
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            if let Ok(message) = serde_json::from_str::<Value>(trimmed) {
                if let Some(event) = apply_gradium_message(&message, &mut pcm, &mut words)? {
                    if !stream_id.is_empty() {
                        let mut payload = event;
                        payload["streamId"] = json!(stream_id);
                        emit(payload).await;
                    }
                }
            }
        }
    }
    if !stream_id.is_empty() {
        emit(json!({ "streamId": stream_id, "kind": "end" })).await;
    }
    Ok((pcm, words))
}

fn pcm_to_wav(pcm: &[u8], sample_rate: u32) -> Vec<u8> {
    let mut header = Vec::with_capacity(44 + pcm.len());
    header.extend_from_slice(b"RIFF");
    header.extend_from_slice(&(36 + pcm.len() as u32).to_le_bytes());
    header.extend_from_slice(b"WAVE");
    header.extend_from_slice(b"fmt ");
    header.extend_from_slice(&16u32.to_le_bytes());
    header.extend_from_slice(&1u16.to_le_bytes());
    header.extend_from_slice(&1u16.to_le_bytes());
    header.extend_from_slice(&sample_rate.to_le_bytes());
    header.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    header.extend_from_slice(&2u16.to_le_bytes());
    header.extend_from_slice(&16u16.to_le_bytes());
    header.extend_from_slice(b"data");
    header.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
    header.extend_from_slice(pcm);
    header
}
