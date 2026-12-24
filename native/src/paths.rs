use std::env;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct RuntimePaths {
    pub app_root: PathBuf,
    pub user_data: PathBuf,
    pub resources: PathBuf,
}

impl RuntimePaths {
    pub fn from_env() -> Self {
        let app_root = env::var("PAPER_READER_APP_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(|_| env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
        let user_data = env::var("PAPER_READER_USER_DATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| app_root.join(".paper-reader-data"));
        let resources = env::var("PAPER_READER_RESOURCES")
            .map(PathBuf::from)
            .unwrap_or_else(|_| app_root.clone());
        Self {
            app_root,
            user_data,
            resources,
        }
    }
}

fn existing(path: &Path) -> bool {
    path.is_file()
}

pub fn venv_python(root: &Path) -> Option<PathBuf> {
    let candidates = [
        root.join(".venv/bin/python"),
        root.join(".venv/bin/python3"),
        root.join(".venv/Scripts/python.exe"),
        root.join(".venv/Scripts/python"),
    ];
    candidates.into_iter().find(|path| existing(path))
}

pub fn resolve_python(paths: &RuntimePaths) -> PathBuf {
    if let Ok(env_python) = env::var("PAPER_READER_PYTHON") {
        let path = PathBuf::from(env_python);
        if existing(&path) {
            return path;
        }
    }
    for root in [&paths.app_root, &paths.resources, &paths.user_data] {
        if let Some(found) = venv_python(root) {
            return found;
        }
    }
    if cfg!(windows) {
        PathBuf::from("python")
    } else {
        PathBuf::from("python3")
    }
}

fn models_ready(dir: &Path) -> bool {
    dir.join("voices-v1.0.bin").is_file()
        && (dir.join("kokoro-v1.0.onnx").is_file()
            || dir.join("kokoro-v1.0.fp16.onnx").is_file()
            || dir.join("kokoro-v1.0.int8.onnx").is_file())
}

pub fn resolve_models_dir(paths: &RuntimePaths) -> PathBuf {
    let mut candidates = Vec::new();
    if let Ok(env_models) = env::var("PAPER_READER_TTS_MODELS") {
        candidates.push(PathBuf::from(env_models));
    }
    for root in [&paths.app_root, &paths.resources, &paths.user_data] {
        candidates.push(root.join("models"));
    }
    if let Some(ready) = candidates.iter().find(|dir| models_ready(dir)) {
        return ready.clone();
    }
    candidates.into_iter().next().unwrap_or_else(|| paths.app_root.join("models"))
}

pub fn resolve_tts_worker(paths: &RuntimePaths) -> PathBuf {
    let candidates = [
        paths.resources.join("tts/engine.py"),
        paths.app_root.join("tts/engine.py"),
    ];
    candidates
        .iter()
        .find(|path| path.is_file())
        .cloned()
        .unwrap_or_else(|| paths.app_root.join("tts/engine.py"))
}
