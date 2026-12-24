pub mod annotations;
pub mod arxiv;
pub mod chat;
pub mod export;
pub mod kokoro;
pub mod phonon;
pub mod library;
pub mod paths;
pub mod playback;
pub mod providers;
pub mod secrets;
pub mod server;
pub mod speech_cache;
pub mod speech_headings;
pub mod speech_plan;
pub mod speech_skip;
pub mod tts;
pub mod tts_setup;
pub mod voices;
pub mod word_timings;

#[cfg(feature = "desktop")]
pub mod desktop;

pub use server::run_server;
