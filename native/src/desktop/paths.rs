use crate::paths::RuntimePaths;
use std::env;
use std::path::{Path, PathBuf};

pub fn find_app_root() -> PathBuf {
    if let Ok(root) = env::var("PAPER_READER_APP_ROOT") {
        let path = PathBuf::from(root);
        if looks_like_root(&path) {
            return path;
        }
    }
    if let Ok(cwd) = env::current_dir() {
        if looks_like_root(&cwd) {
            return cwd;
        }
        if looks_like_root(&cwd.join("..")) {
            return cwd.join("..").canonicalize().unwrap_or(cwd);
        }
    }
    if let Ok(exe) = env::current_exe() {
        let mut dir = exe.parent().map(Path::to_path_buf);
        for _ in 0..6 {
            let Some(current) = dir else { break };
            if looks_like_root(&current) {
                return current;
            }
            dir = current.parent().map(Path::to_path_buf);
        }
    }
    env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn looks_like_root(path: &Path) -> bool {
    path.join("renderer/samples/sample-paper.pdf").is_file()
        || path.join("native/Cargo.toml").is_file()
}

pub fn runtime_paths() -> RuntimePaths {
    let app_root = find_app_root();
    let user_data = env::var("PAPER_READER_USER_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| app_root.join(".paper-reader-rust-data"));
    let resources = env::var("PAPER_READER_RESOURCES")
        .map(PathBuf::from)
        .unwrap_or_else(|_| app_root.clone());
    let _ = std::fs::create_dir_all(&user_data);
    RuntimePaths {
        app_root,
        user_data,
        resources,
    }
}

pub fn sample_pdf(paths: &RuntimePaths) -> PathBuf {
    let candidates = [
        paths.app_root.join("renderer/samples/sample-paper.pdf"),
        paths.resources.join("renderer/samples/sample-paper.pdf"),
        paths.resources.join("samples/sample-paper.pdf"),
    ];
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .unwrap_or_else(|| paths.app_root.join("renderer/samples/sample-paper.pdf"))
}
