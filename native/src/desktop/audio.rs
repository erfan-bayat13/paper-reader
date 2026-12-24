use rodio::{Decoder, DeviceSinkBuilder, Player};
use std::io::Cursor;
use std::time::{Duration, Instant};

pub struct AudioOut {
    sink: Option<rodio::MixerDeviceSink>,
    player: Option<Player>,
    started: Option<Instant>,
    paused_at: f64,
    speed: f32,
    duration: f64,
    silent: bool,
}

impl AudioOut {
    pub fn new() -> Self {
        match DeviceSinkBuilder::open_default_sink() {
            Ok(sink) => {
                let player = Player::connect_new(sink.mixer());
                Self {
                    sink: Some(sink),
                    player: Some(player),
                    started: None,
                    paused_at: 0.0,
                    speed: 1.0,
                    duration: 0.0,
                    silent: false,
                }
            }
            Err(_) => Self {
                sink: None,
                player: None,
                started: None,
                paused_at: 0.0,
                speed: 1.0,
                duration: 0.0,
                silent: true,
            },
        }
    }

    pub fn play(&mut self, bytes: Vec<u8>, offset: f64, speed: f64, duration: f64) -> Result<(), String> {
        self.stop();
        self.speed = if speed.is_finite() && speed > 0.0 { speed as f32 } else { 1.0 };
        self.duration = duration.max(0.0);
        self.paused_at = offset.max(0.0);
        if let Some(player) = self.player.as_ref() {
            player.clear();
            let decoder = Decoder::try_from(Cursor::new(bytes)).map_err(|error| error.to_string())?;
            player.append(decoder);
            player.set_speed(self.speed);
            if offset > 0.0 {
                let _ = player.try_seek(Duration::from_secs_f64(offset));
            }
            player.play();
        }
        self.started = Some(Instant::now());
        let _ = &self.sink;
        Ok(())
    }

    pub fn pause(&mut self) {
        self.paused_at = self.position();
        if let Some(player) = self.player.as_ref() {
            player.pause();
        }
        self.started = None;
    }

    pub fn resume(&mut self) {
        if let Some(player) = self.player.as_ref() {
            player.play();
        }
        self.started = Some(Instant::now());
    }

    pub fn stop(&mut self) {
        if let Some(player) = self.player.as_ref() {
            player.stop();
            player.clear();
        }
        self.started = None;
        self.paused_at = 0.0;
        self.duration = 0.0;
    }

    pub fn set_speed(&mut self, speed: f64) {
        self.speed = if speed.is_finite() && speed > 0.0 { speed as f32 } else { 1.0 };
        if let Some(player) = self.player.as_ref() {
            player.set_speed(self.speed);
        }
    }

    pub fn position(&self) -> f64 {
        if let Some(player) = self.player.as_ref() {
            if !self.silent {
                return player.get_pos().as_secs_f64();
            }
        }
        let extra = self
            .started
            .map(|started| started.elapsed().as_secs_f64() * self.speed as f64)
            .unwrap_or(0.0);
        (self.paused_at + extra).min(self.duration.max(self.paused_at))
    }

    pub fn ended(&self) -> bool {
        if self.duration <= 0.0 {
            return false;
        }
        if let Some(player) = self.player.as_ref() {
            if !self.silent && self.started.is_some() {
                return player.empty() && player.get_pos().as_secs_f64() + 0.02 >= self.duration.min(player.get_pos().as_secs_f64() + 0.05)
                    || player.get_pos().as_secs_f64() + 0.03 >= self.duration;
            }
        }
        self.position() + 0.02 >= self.duration
    }

    pub fn playing(&self) -> bool {
        self.started.is_some()
    }
}
