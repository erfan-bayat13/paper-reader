use crate::annotations::AnnotationStore;
use crate::chat::ask_paper;
use crate::export::write_export;
use crate::library::{preview_link, Library};
use crate::paths::RuntimePaths;
use crate::providers::catalog;
use crate::secrets::SecretStore;
use crate::speech_cache::{load_audio, load_position, save_chunk, save_position, saved_audio_status};
use crate::speech_skip::{strip_speech_text, words_from_json, skip_front_matter_words, skip_trailing_words, front_matter_range};
use crate::tts::{requested_provider, synthesize, TtsWorker};
use crate::tts_setup::{inspect_local_speech, install_voice, setup_speech};
use crate::voices;
use base64::Engine;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::sync::{oneshot, Mutex};

static KOKORO_WARM_STARTED: AtomicBool = AtomicBool::new(false);

fn start_kokoro_warm(paths: &RuntimePaths) {
    if KOKORO_WARM_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let warm_paths = paths.clone();
    tokio::task::spawn_blocking(move || {
        let models = crate::paths::resolve_models_dir(&warm_paths);
        let app_root = [&warm_paths.app_root, &warm_paths.resources, &warm_paths.user_data]
            .into_iter()
            .find(|root| crate::kokoro::kokoro_runtime_ready(root, &models))
            .cloned()
            .unwrap_or_else(|| warm_paths.app_root.clone());
        let _ = crate::kokoro::warm_kokoro(&app_root, &models);
    });
}

pub async fn run_server() -> Result<(), String> {
    let paths = RuntimePaths::from_env();
    std::fs::create_dir_all(&paths.user_data).map_err(|error| error.to_string())?;
    let state = Arc::new(AppState {
        paths: paths.clone(),
        library: Library::new(&paths.user_data),
        annotations: AnnotationStore::new(paths.user_data.join("annotations.json")),
        secrets: SecretStore::new(paths.user_data.join("provider-secrets.json")),
        worker: Mutex::new(TtsWorker::new()),
        crypto_wait: Mutex::new(HashMap::new()),
        crypto_next: Mutex::new(1),
        install_busy: Mutex::new(false),
        stdout: Mutex::new(tokio::io::stdout()),
    });

    let stdin = BufReader::new(tokio::io::stdin());
    let mut lines = stdin.lines();
    while let Some(line) = lines.next_line().await.map_err(|error| error.to_string())? {
        let line = line.trim().to_string();
        if line.is_empty() {
            continue;
        }
        let message: Value = match serde_json::from_str(&line) {
            Ok(value) => value,
            Err(_) => continue,
        };
        if message.get("cryptoResult").and_then(|v| v.as_bool()) == Some(true) {
            if let Some(id) = message.get("id").and_then(|v| v.as_u64()) {
                if let Some(sender) = state.crypto_wait.lock().await.remove(&id) {
                    let _ = sender.send(message);
                }
            }
            continue;
        }
        let state = state.clone();
        tokio::spawn(async move {
            let id = message.get("id").cloned().unwrap_or(Value::Null);
            let method = message.get("method").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let params = message.get("params").cloned().unwrap_or(Value::Null);
            let result = handle(&state, &method, params).await;
            let reply = match result {
                Ok(value) => json!({ "id": id, "ok": true, "result": value }),
                Err(error) => json!({ "id": id, "ok": false, "error": error }),
            };
            let mut stdout = state.stdout.lock().await;
            let _ = stdout.write_all(format!("{reply}\n").as_bytes()).await;
            let _ = stdout.flush().await;
        });
    }
    state.worker.lock().await.stop().await;
    Ok(())
}

struct AppState {
    paths: RuntimePaths,
    library: Library,
    annotations: AnnotationStore,
    secrets: SecretStore,
    worker: Mutex<TtsWorker>,
    crypto_wait: Mutex<HashMap<u64, oneshot::Sender<Value>>>,
    crypto_next: Mutex<u64>,
    install_busy: Mutex<bool>,
    stdout: Mutex<tokio::io::Stdout>,
}

impl AppState {
    async fn emit(&self, event: &str, payload: Value) {
        let line = json!({ "event": event, "payload": payload });
        let mut stdout = self.stdout.lock().await;
        let _ = stdout.write_all(format!("{line}\n").as_bytes()).await;
        let _ = stdout.flush().await;
    }

    async fn crypto(&self, op: &str, value: String) -> Result<String, String> {
        if std::env::var("PAPER_READER_PLAINTEXT_KEYS").ok().as_deref() == Some("1") {
            return Ok(value);
        }
        let id = {
            let mut next = self.crypto_next.lock().await;
            let id = *next;
            *next += 1;
            id
        };
        let (tx, rx) = oneshot::channel();
        self.crypto_wait.lock().await.insert(id, tx);
        let line = json!({ "id": id, "crypto": op, "value": value });
        {
            let mut stdout = self.stdout.lock().await;
            stdout.write_all(format!("{line}\n").as_bytes()).await.map_err(|error| error.to_string())?;
            stdout.flush().await.map_err(|error| error.to_string())?;
        }
        let reply = rx.await.map_err(|_| "Secure key storage is unavailable on this computer.".to_string())?;
        if reply.get("ok").and_then(|v| v.as_bool()) == Some(true) {
            Ok(reply.get("value").and_then(|v| v.as_str()).unwrap_or("").to_string())
        } else {
            Err(reply.get("error").and_then(|v| v.as_str()).unwrap_or("Secure key storage is unavailable on this computer.").to_string())
        }
    }

    async fn load_secrets(&self) -> Result<Value, String> {
        self.secrets
            .load(
                |plain| {
                    let this = self;
                    async move { this.crypto("encrypt", plain).await }
                },
                |encoded| {
                    let this = self;
                    async move { this.crypto("decrypt", encoded).await }
                },
            )
            .await
    }
}

async fn handle(state: &Arc<AppState>, method: &str, params: Value) -> Result<Value, String> {
    match method {
        "tts:catalog" => {
            let secrets = state.load_secrets().await.unwrap_or(json!({}));
            let eleven = secrets["tts"]["providers"]["elevenlabs"]["key"].as_str().unwrap_or("");
            let gradium = secrets["tts"]["providers"]["gradium"]["key"].as_str().unwrap_or("");
            Ok(voices::catalog(!eleven.is_empty() || std::env::var("ELEVENLABS_API_KEY").is_ok(), !gradium.is_empty() || std::env::var("GRADIUM_API_KEY").is_ok()))
        }
        "tts:status" => {
            start_kokoro_warm(&state.paths);
            Ok(inspect_local_speech(&state.paths).await)
        }
        "tts:setup" => {
            let mut busy = state.install_busy.lock().await;
            if *busy {
                return Ok(json!({ "ok": false, "error": "Speech setup is already running." }));
            }
            *busy = true;
            drop(busy);
            state.emit("tts:install-progress", json!({ "message": "Setting up local speech…" })).await;
            let state_emit = state;
            let result = setup_speech(&state.paths, |progress| {
                let _ = progress;
            })
            .await;
            *state.install_busy.lock().await = false;
            state.worker.lock().await.stop().await;
            match result {
                Ok(value) => Ok(value),
                Err(error) => Ok(json!({ "ok": false, "error": error })),
            }
            .map(|value| {
                let _ = state_emit;
                value
            })
        }
        "tts:install" => {
            let mut busy = state.install_busy.lock().await;
            if *busy {
                return Ok(json!({ "ok": false, "error": "A voice install is already running." }));
            }
            *busy = true;
            drop(busy);
            let engine = params.as_str().unwrap_or(params.get("engine").and_then(|v| v.as_str()).unwrap_or(""));
            state.emit("tts:install-progress", json!({ "message": "Installing voice…" })).await;
            let result = install_voice(&state.paths, engine, |_| {}).await;
            *state.install_busy.lock().await = false;
            state.worker.lock().await.stop().await;
            match result {
                Ok(value) => Ok(value),
                Err(error) => Ok(json!({ "ok": false, "error": error })),
            }
        }
        "tts:synthesize" => {
            let secrets = state.load_secrets().await.unwrap_or(json!({ "tts": { "provider": "local", "providers": {} } }));
            let provider = requested_provider(&params, &secrets);
            let emit_state = state.clone();
            let emit = |payload: Value| {
                let emit_state = emit_state.clone();
                async move {
                    emit_state.emit("tts:speech-stream", payload).await;
                }
            };
            if provider == "local" {
                let mut worker = state.worker.lock().await;
                Ok(synthesize(&params, &secrets, &mut worker, &state.paths, emit).await)
            } else {
                let mut worker = TtsWorker::new();
                Ok(synthesize(&params, &secrets, &mut worker, &state.paths, emit).await)
            }
        }
        "annotations:load" => Ok(state.annotations.load()),
        "annotations:save" => Ok(state.annotations.save(&params)),
        "annotations:export" => write_export(&state.annotations.load(), &state.paths.user_data.join("exports")),
        "library:list" => Ok(json!(state.library.list())),
        "library:import-bytes" => {
            let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("paper.pdf");
            let encoded = params.get("dataBase64").and_then(|v| v.as_str()).unwrap_or("");
            let bytes = base64::engine::general_purpose::STANDARD.decode(encoded).unwrap_or_default();
            state.library.import_pdf_buffer(name, &bytes).map_err(|error| error)
        }
        "library:import-path" => {
            let path = params.as_str().or_else(|| params.get("path").and_then(|v| v.as_str())).unwrap_or("");
            state.library.import_pdf_path(path)
        }
        "library:read-pdf" => {
            let id = params.as_str().unwrap_or("");
            let bytes = state.library.read_pdf(id)?;
            Ok(json!({ "bytesBase64": base64::engine::general_purpose::STANDARD.encode(bytes) }))
        }
        "library:import-arxiv" => {
            let raw = params.as_str().unwrap_or("");
            state.library.import_arxiv(raw).await
        }
        "library:read-tts-text" => Ok(json!(state.library.read_tts_text(params.as_str().unwrap_or("")))),
        "library:read-tts-headings" => Ok(json!(state.library.read_tts_headings(params.as_str().unwrap_or("")).await)),
        "speech:status" => Ok(saved_audio_status(
            &state.paths.user_data,
            params.get("paperId").and_then(|v| v.as_str()).unwrap_or(""),
            params.get("settings").unwrap_or(&Value::Null),
        )),
        "speech:load-audio" => Ok(load_audio(
            &state.paths.user_data,
            params.get("paperId").and_then(|v| v.as_str()).unwrap_or(""),
            params.get("settings").unwrap_or(&Value::Null),
        )),
        "speech:save-chunk" => Ok(save_chunk(&state.paths.user_data, &params)),
        "speech:load-position" => Ok(load_position(&state.paths.user_data, params.as_str().unwrap_or(""))),
        "speech:save-position" => Ok(save_position(&state.paths.user_data, &params)),
        "providers:status" => state
            .secrets
            .public_status(
                |plain| {
                    let this = state;
                    async move { this.crypto("encrypt", plain).await }
                },
                |encoded| {
                    let this = state;
                    async move { this.crypto("decrypt", encoded).await }
                },
            )
            .await
            .map_err(|error| error),
        "providers:catalog" => Ok(catalog()),
        "providers:save" => state
            .secrets
            .save(
                &params,
                |plain| {
                    let this = state;
                    async move { this.crypto("encrypt", plain).await }
                },
                |encoded| {
                    let this = state;
                    async move { this.crypto("decrypt", encoded).await }
                },
            )
            .await,
        "chat:ask" => {
            let secrets = state.load_secrets().await?;
            match ask_paper(&params, &secrets).await {
                Ok(answer) => Ok(json!({ "ok": true, "answer": answer })),
                Err(error) => Ok(json!({ "ok": false, "error": error })),
            }
        }
        "links:preview" => Ok(preview_link(params.as_str().unwrap_or("")).await),
        "speech:strip-text" => Ok(json!(strip_speech_text(params.as_str().unwrap_or("")))),
        "speech:front-matter" => {
            let words = words_from_json(&params);
            Ok(json!({
                "range": front_matter_range(&words),
                "spoken": skip_front_matter_words(&skip_trailing_words(&words)),
            }))
        }
        _ => Err(format!("Unknown method {method}")),
    }
}
