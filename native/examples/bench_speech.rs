//! Run from the repository root with installed local models. No playback or paper cache.
use paper_reader_core::{
    paths::RuntimePaths,
    tts::{synthesize, TtsWorker},
};
use serde_json::json;
use std::time::Instant;

const TEXTS: [&str; 6] = [
    "Sparse Retrieval for Scientific Papers.",
    "We study how a reader follows a short scientific paper on screen.",
    "The model assigns a score to each passage before selecting the most relevant results.",
    "Our evaluation compares three retrieval methods on a collection of scientific articles.",
    "The results show that a smaller index can still recover useful evidence for readers.",
    "We conclude with limitations and directions for future research.",
];

#[tokio::main]
async fn main() {
    let engine = std::env::args().nth(1).expect("Pass phonon, pocket or kokoro");
    let voice = match engine.as_str() {
        "phonon" => "default",
        "pocket" => "alba",
        "kokoro" => "af_heart",
        _ => panic!("Pass phonon, pocket or kokoro"),
    };
    let paths = RuntimePaths::from_env();
    let mut worker = TtsWorker::new();
    let mut warm = Vec::new();
    let mut audio = 0.0;
    for (i, text) in TEXTS.iter().enumerate() {
        let body =
            json!({"provider":"local","engine":engine,"voice":voice,"text":text,"speed":1.0});
        let start = Instant::now();
        let result = synthesize(&body, &json!({}), &mut worker, &paths, |_| async {}).await;
        let elapsed = start.elapsed().as_secs_f64();
        assert_eq!(result["ok"], true, "{}", result["error"]);
        let duration = result["duration"].as_f64().unwrap();
        assert!(duration > 0.0 && result["wavBase64"].as_str().is_some_and(|s| s.len() > 60));
        println!("{engine} {i} wall={elapsed:.4}s audio={duration:.4}s");
        if i > 0 {
            warm.push(elapsed);
            audio += duration;
        }
    }
    worker.stop().await;
    warm.sort_by(f64::total_cmp);
    println!(
        "{engine} warm median={:.4}s throughput={:.3}x",
        warm[warm.len() / 2],
        audio / warm.iter().sum::<f64>()
    );
}
