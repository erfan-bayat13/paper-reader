//! Read-aloud playback decisions. The page still plays audio and paints the highlight.

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum PlaybackAction {
    WaitPause,
    Synthesize { index: usize },
    Play { index: usize, offset: f64 },
    WaitEnd,
    Finish,
    Stop,
}

#[derive(Debug, Clone)]
pub struct Playback {
    pub play_id: u64,
    pub token: u64,
    pub chunk_index: usize,
    pub offset: f64,
    pub paused: bool,
    pub chunk_count: usize,
    pub ready: Vec<bool>,
    phase: Phase,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Phase {
    Idle,
    NeedChunk,
    Playing,
    Done,
}

impl Playback {
    pub fn new() -> Self {
        Self {
            play_id: 0,
            token: 0,
            chunk_index: 0,
            offset: 0.0,
            paused: false,
            chunk_count: 0,
            ready: Vec::new(),
            phase: Phase::Idle,
        }
    }

    pub fn begin(&mut self, play_id: u64, token: u64, chunk_count: usize, chunk_index: usize, offset: f64, ready: Vec<bool>) -> PlaybackAction {
        self.play_id = play_id;
        self.token = token;
        self.chunk_count = chunk_count;
        self.chunk_index = chunk_index;
        self.offset = offset;
        self.paused = false;
        self.ready = ready;
        self.ready.resize(chunk_count, false);
        self.phase = Phase::NeedChunk;
        self.next()
    }

    pub fn pause(&mut self) {
        self.paused = true;
    }

    pub fn resume(&mut self) {
        self.paused = false;
    }

    pub fn stop(&mut self) {
        self.phase = Phase::Idle;
        self.paused = false;
    }

    pub fn mark_ready(&mut self, index: usize) {
        if index < self.ready.len() {
            self.ready[index] = true;
        }
    }

    pub fn event(&mut self, play_id: u64, token: u64, kind: &str) -> PlaybackAction {
        if play_id != self.play_id || token != self.token || self.phase == Phase::Idle {
            return PlaybackAction::Stop;
        }
        match kind {
            "ready" => {
                self.mark_ready(self.chunk_index);
                self.next()
            }
            "ended" => {
                if self.chunk_index + 1 >= self.chunk_count {
                    self.phase = Phase::Done;
                    PlaybackAction::Finish
                } else {
                    self.chunk_index += 1;
                    self.offset = 0.0;
                    self.phase = Phase::NeedChunk;
                    self.next()
                }
            }
            "resumed" => self.next(),
            _ => self.next(),
        }
    }

    fn next(&mut self) -> PlaybackAction {
        if self.phase == Phase::Idle {
            return PlaybackAction::Stop;
        }
        if self.phase == Phase::Done {
            return PlaybackAction::Finish;
        }
        if self.paused {
            return PlaybackAction::WaitPause;
        }
        if self.chunk_index >= self.chunk_count {
            self.phase = Phase::Done;
            return PlaybackAction::Finish;
        }
        if !self.ready.get(self.chunk_index).copied().unwrap_or(false) {
            self.phase = Phase::NeedChunk;
            return PlaybackAction::Synthesize { index: self.chunk_index };
        }
        if self.phase != Phase::Playing {
            self.phase = Phase::Playing;
            let offset = self.offset;
            self.offset = 0.0;
            return PlaybackAction::Play {
                index: self.chunk_index,
                offset,
            };
        }
        PlaybackAction::WaitEnd
    }

    pub fn prefetch_index(&self) -> Option<usize> {
        let next = self.chunk_index + 1;
        if next < self.chunk_count && !self.ready.get(next).copied().unwrap_or(false) {
            Some(next)
        } else {
            None
        }
    }
}
