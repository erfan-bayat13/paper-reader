use crate::paths::{resolve_python, venv_python, RuntimePaths};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

const KOKORO_MODEL: &str = "kokoro-v1.0.onnx";
const KOKORO_FALLBACKS: &[&str] = &["kokoro-v1.0.onnx", "kokoro-v1.0.fp16.onnx", "kokoro-v1.0.int8.onnx"];
const KOKORO_VOICES: &str = "voices-v1.0.bin";
const KOKORO_BASE: &str = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1";

#[derive(Clone, Debug)]
pub struct SpeechPaths {
    pub root: PathBuf,
    pub models_dir: PathBuf,
    pub requirements: PathBuf,
    pub kokoro_model: PathBuf,
    pub kokoro_voices: PathBuf,
    pub hf_home: PathBuf,
    pub phonon_marker: PathBuf,
    pub pocket_marker: PathBuf,
}

pub fn resolve_kokoro_model(models_dir: &Path) -> PathBuf {
    for name in KOKORO_FALLBACKS {
        let candidate = models_dir.join(name);
        if file_ready(&candidate) {
            return candidate;
        }
    }
    models_dir.join(KOKORO_MODEL)
}

pub fn speech_paths(root: &Path, models_dir: &Path) -> SpeechPaths {
    SpeechPaths {
        root: root.to_path_buf(),
        models_dir: models_dir.to_path_buf(),
        requirements: root.join("tts/requirements.txt"),
        kokoro_model: resolve_kokoro_model(models_dir),
        kokoro_voices: models_dir.join(KOKORO_VOICES),
        hf_home: models_dir.join("hf"),
        phonon_marker: models_dir.join("phonon/.ready"),
        pocket_marker: models_dir.join("pocket/.ready"),
    }
}

pub fn hf_env(paths: &SpeechPaths) -> Vec<(String, String)> {
    vec![
        ("HF_HOME".into(), paths.hf_home.display().to_string()),
        ("HUGGINGFACE_HUB_CACHE".into(), paths.hf_home.join("hub").display().to_string()),
        ("PAPER_READER_TTS_MODELS".into(), paths.models_dir.display().to_string()),
        ("PYTHONUNBUFFERED".into(), "1".into()),
    ]
}

fn file_ready(path: &Path) -> bool {
    fs::metadata(path).map(|meta| meta.is_file() && meta.len() > 0).unwrap_or(false)
}

async fn python_can_import(python: &Path, module: &str, paths: &SpeechPaths) -> bool {
    if !python.is_file() && python != Path::new("python3") && python != Path::new("python") {
        if !python.exists() {
            return false;
        }
    }
    let mut command = Command::new(python);
    command.arg("-c").arg(format!("import {module}")).stdout(Stdio::null()).stderr(Stdio::null());
    for (key, value) in hf_env(paths) {
        command.env(key, value);
    }
    command.status().await.map(|status| status.success()).unwrap_or(false)
}

fn kokoro_models_ready(paths: &SpeechPaths) -> bool {
    file_ready(&paths.kokoro_model) && file_ready(&paths.kokoro_voices)
}

pub async fn inspect_local_speech(runtime: &RuntimePaths) -> Value {
    let models = crate::paths::resolve_models_dir(runtime);
    let paths = speech_paths(&runtime.app_root, &models);
    let python = venv_python(&runtime.app_root)
        .or_else(|| venv_python(&runtime.user_data))
        .unwrap_or_else(|| resolve_python(runtime));
    let kokoro_package = python_can_import(&python, "kokoro_onnx", &paths).await;
    let phonon_package = python_can_import(&python, "ptts", &paths).await;
    let pocket_package = python_can_import(&python, "pocket_tts_timestamped", &paths).await
        || python_can_import(&python, "pocket_tts", &paths).await;
    let kokoro_ready = kokoro_models_ready(&paths) && kokoro_package;
    let phonon_ready = phonon_package && file_ready(&paths.phonon_marker);
    let pocket_ready = pocket_package && file_ready(&paths.pocket_marker);
    json!({
        "ok": true,
        "defaultEngine": "kokoro",
        "defaultVoice": "af_heart",
        "setupReady": kokoro_ready,
        "engines": [
            {
                "id": "kokoro",
                "label": "Kokoro",
                "available": kokoro_ready,
                "default": true,
                "timing": "phoneme",
                "pace": true,
                "voices": crate::voices::KOKORO_FALLBACK_VOICES,
                "reason": if kokoro_ready { Value::Null } else if !kokoro_models_ready(&paths) { json!("Kokoro model files are not installed") } else { json!("Kokoro is not installed") },
            },
            {
                "id": "phonon",
                "label": "Phonon",
                "available": phonon_ready,
                "default": false,
                "timing": "estimated",
                "voices": ["default"],
                "pace": false,
                "reason": if phonon_ready { Value::Null } else { json!("Phonon (ptts) is not installed") },
            },
            {
                "id": "pocket",
                "label": "Pocket TTS",
                "available": pocket_ready,
                "default": false,
                "timing": "native-or-estimated",
                "voices": crate::voices::POCKET_VOICES,
                "pace": false,
                "reason": if pocket_ready { Value::Null } else { json!("Pocket TTS is not installed") },
            }
        ]
    })
}

async fn run_logged<F>(command: &mut Command, mut on_line: F) -> Result<(), String>
where
    F: FnMut(String),
{
    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    if let Some(stdout) = stdout {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let trimmed = line.trim().to_string();
            if !trimmed.is_empty() {
                on_line(trimmed);
            }
        }
    }
    let mut err = String::new();
    if let Some(stderr) = stderr {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            err.push_str(&line);
            err.push('\n');
            let trimmed = line.trim().to_string();
            if !trimmed.is_empty() {
                on_line(trimmed);
            }
        }
    }
    let status = child.wait().await.map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(err.trim().to_string())
    }
}

async fn download(url: &str, dest: &Path, on_progress: &impl Fn(Value)) -> Result<(), String> {
    if file_ready(dest) {
        return Ok(());
    }
    on_progress(json!({ "message": format!("Downloading {}…", dest.file_name().and_then(|v| v.to_str()).unwrap_or("file")), "percent": 0 }));
    let response = reqwest::Client::new().get(url).send().await.map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("Download failed: {url} ({})", response.status().as_u16()));
    }
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let bytes = response.bytes().await.map_err(|error| error.to_string())?;
    if bytes.is_empty() {
        return Err("Download failed: file was empty".into());
    }
    let partial = PathBuf::from(format!("{}.part", dest.display()));
    fs::write(&partial, &bytes).map_err(|error| error.to_string())?;
    fs::rename(partial, dest).map_err(|error| error.to_string())?;
    Ok(())
}

async fn ensure_venv(paths: &SpeechPaths, on_progress: &impl Fn(Value)) -> Result<PathBuf, String> {
    if let Some(python) = venv_python(&paths.root) {
        return Ok(python);
    }
    on_progress(json!({ "message": "Creating the local speech environment…" }));
    let venv = paths.root.join(".venv");
    let status = Command::new(if cfg!(windows) { "python" } else { "python3" })
        .args(["-m", "venv", venv.to_str().unwrap_or(".venv")])
        .current_dir(&paths.root)
        .status()
        .await
        .map_err(|error| error.to_string())?;
    if !status.success() {
        let _ = Command::new(if cfg!(windows) { "python" } else { "python3" })
            .args(["-m", "venv", "--without-pip", venv.to_str().unwrap_or(".venv")])
            .current_dir(&paths.root)
            .status()
            .await;
    }
    venv_python(&paths.root).ok_or_else(|| format!("Could not create a virtual environment at {}", venv.display()))
}

pub async fn setup_speech(runtime: &RuntimePaths, on_progress: impl Fn(Value) + Send + Sync) -> Result<Value, String> {
    let models = crate::paths::resolve_models_dir(runtime);
    let paths = speech_paths(&runtime.app_root, &models);
    let python = ensure_venv(&paths, &on_progress).await?;
    on_progress(json!({ "message": "Installing Kokoro speech packages…" }));
    let mut pip = Command::new(&python);
    pip.args(["-m", "pip", "install", "-r"]).arg(&paths.requirements).current_dir(&paths.root);
    for (key, value) in hf_env(&paths) {
        pip.env(key, value);
    }
    run_logged(&mut pip, |line| {
        if line.starts_with("Collecting ") || line.starts_with("Downloading ") || line.starts_with("Installing ") || line.contains("Successfully installed") {
            on_progress(json!({ "message": line }));
        }
    })
    .await?;
    fs::create_dir_all(&paths.models_dir).map_err(|error| error.to_string())?;
    download(&format!("{KOKORO_BASE}/{KOKORO_MODEL}"), &paths.models_dir.join(KOKORO_MODEL), &on_progress).await?;
    download(&format!("{KOKORO_BASE}/{KOKORO_VOICES}"), &paths.kokoro_voices, &on_progress).await?;
    if !python_can_import(&python, "kokoro_onnx", &paths).await {
        return Err("Kokoro packages installed, but kokoro_onnx still cannot be imported.".into());
    }
    on_progress(json!({ "message": "Local speech is ready", "percent": 100 }));
    Ok(inspect_local_speech(runtime).await)
}

pub async fn install_voice(runtime: &RuntimePaths, engine: &str, on_progress: impl Fn(Value) + Send + Sync) -> Result<Value, String> {
    let id = engine.to_lowercase();
    if id == "kokoro" {
        return setup_speech(runtime, on_progress).await;
    }
    if id != "phonon" && id != "pocket" {
        return Err(format!("Unknown local voice: {engine}"));
    }
    let models = crate::paths::resolve_models_dir(runtime);
    let paths = speech_paths(&runtime.app_root, &models);
    let python = ensure_venv(&paths, &on_progress).await?;
    if id == "phonon" {
        on_progress(json!({ "message": "Installing Phonon…" }));
        let mut pip = Command::new(&python);
        pip.args(["-m", "pip", "install", "ptts"]).current_dir(&paths.root);
        run_logged(&mut pip, |line| on_progress(json!({ "message": line }))).await?;
        if !python_can_import(&python, "ptts", &paths).await {
            return Err("Phonon installed, but ptts still cannot be imported.".into());
        }
        on_progress(json!({ "message": "Downloading the Phonon model…" }));
        fs::create_dir_all(paths.models_dir.join("phonon")).ok();
        let script = r#"
import os
from pathlib import Path
import ptts
model_dir = Path(os.environ["PAPER_READER_TTS_MODELS"]) / "phonon"
model_dir.mkdir(parents=True, exist_ok=True)
tts = None
errors = []
for candidate in (str(model_dir), None):
    try:
        tts = ptts.TTS(candidate, lang="en") if candidate else ptts.TTS(lang="en")
        break
    except Exception as error:
        errors.append(str(error))
if tts is None:
    raise RuntimeError("; ".join(errors) or "Phonon model download failed")
print("phonon-ready", getattr(tts, "sample_rate", 24000))
"#;
        let mut command = Command::new(&python);
        command.args(["-c", script]).current_dir(&paths.root);
        for (key, value) in hf_env(&paths) {
            command.env(key, value);
        }
        run_logged(&mut command, |line| on_progress(json!({ "message": line }))).await?;
        fs::create_dir_all(paths.phonon_marker.parent().unwrap()).ok();
        fs::write(&paths.phonon_marker, "ready\n").map_err(|error| error.to_string())?;
        on_progress(json!({ "message": "Phonon is ready", "percent": 100 }));
    } else {
        on_progress(json!({ "message": "Installing Pocket TTS…" }));
        let mut pip = Command::new(&python);
        pip.args(["-m", "pip", "install", "pocket-tts", "tokenizers>=0.20,<1"]);
        if cfg!(target_os = "linux") {
            pip.args(["--extra-index-url", "https://download.pytorch.org/whl/cpu"]);
        }
        pip.current_dir(&paths.root);
        run_logged(&mut pip, |line| on_progress(json!({ "message": line }))).await?;
        if !python_can_import(&python, "pocket_tts", &paths).await && !python_can_import(&python, "pocket_tts_timestamped", &paths).await {
            return Err("Pocket TTS installed, but pocket_tts still cannot be imported.".into());
        }
        on_progress(json!({ "message": "Downloading the Pocket TTS model…" }));
        fs::create_dir_all(paths.models_dir.join("pocket")).ok();
        let mut command = Command::new(&python);
        command.args(["-c", "from pocket_tts import TTSModel\nmodel = TTSModel.load_model()\nprint('pocket-ready', getattr(model, 'sample_rate', 24000))"]).current_dir(&paths.root);
        for (key, value) in hf_env(&paths) {
            command.env(key, value);
        }
        run_logged(&mut command, |line| on_progress(json!({ "message": line }))).await?;
        fs::create_dir_all(paths.pocket_marker.parent().unwrap()).ok();
        fs::write(&paths.pocket_marker, "ready\n").map_err(|error| error.to_string())?;
        on_progress(json!({ "message": "Pocket TTS is ready", "percent": 100 }));
    }
    Ok(inspect_local_speech(runtime).await)
}
