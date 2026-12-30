use rodio::{Decoder, DeviceSinkBuilder, Player, Source};
use std::io::Cursor;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

pub struct AudioOut {
    sink: Option<rodio::MixerDeviceSink>,
    player: Option<Player>,
    position_ms: Arc<AtomicU64>,
}

// Rodio's player clock and seek offsets are in speed-adjusted time. Seek
// and measure at the decoder so timings stay in original recording seconds,
// even when the user changes speed in the middle of a sentence.
fn tracked_audio(
    bytes: Vec<u8>,
    offset: f64,
    position_ms: Arc<AtomicU64>,
) -> Result<impl Source + Send, String> {
    let mut source = Decoder::builder()
        .with_byte_len(bytes.len() as u64)
        .with_data(Cursor::new(bytes))
        .build()
        .map_err(|error| error.to_string())?
        .track_position();
    let start = Duration::try_from_secs_f64(offset).map_err(|error| error.to_string())?;
    if !start.is_zero() {
        source.try_seek(start).map_err(|error| error.to_string())?;
    }
    position_ms.store(start.as_millis() as u64, Ordering::Relaxed);
    Ok(
        source.periodic_access(Duration::from_millis(5), move |source| {
            position_ms.store(source.get_pos().as_millis() as u64, Ordering::Relaxed);
        }),
    )
}

impl AudioOut {
    pub fn new() -> Self {
        Self {
            sink: None,
            player: None,
            position_ms: Arc::default(),
        }
    }

    pub fn play(
        &mut self,
        bytes: Vec<u8>,
        offset: f64,
        speed: f64,
        _duration: f64,
    ) -> Result<(), String> {
        self.stop();
        if self.sink.is_none() {
            self.sink = Some(
                DeviceSinkBuilder::open_default_sink()
                    .map_err(|error| format!("Could not open the audio output: {error}"))?,
            );
        }
        let source = tracked_audio(bytes, offset, self.position_ms.clone())?;
        let sink = self.sink.as_ref().ok_or("No audio output is available.")?;
        let player = Player::connect_new(sink.mixer());
        player.set_speed(playback_speed(speed));
        player.append(source);
        player.play();
        self.player = Some(player);
        Ok(())
    }

    pub fn pause(&mut self) {
        if let Some(player) = &self.player {
            player.pause();
        }
    }

    pub fn resume(&mut self) {
        if let Some(player) = &self.player {
            player.play();
        }
    }

    pub fn stop(&mut self) {
        if let Some(player) = self.player.take() {
            player.stop();
        }
        // A retiring audio callback cannot update the next sentence's clock.
        self.position_ms = Arc::default();
    }

    pub fn set_speed(&mut self, speed: f64) {
        if let Some(player) = &self.player {
            player.set_speed(playback_speed(speed));
        }
    }

    pub fn position(&self) -> f64 {
        self.position_ms.load(Ordering::Relaxed) as f64 / 1000.0
    }

    pub fn ended(&self) -> bool {
        self.player
            .as_ref()
            .is_some_and(|p| !p.is_paused() && p.empty())
    }
}

fn playback_speed(speed: f64) -> f32 {
    if speed.is_finite() && speed > 0.0 {
        speed.clamp(0.5, 2.0) as f32
    } else {
        1.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::wav::{encode_wav, WavPcm};

    #[test]
    fn decoder_clock_follows_samples_across_seek_and_speed_changes() {
        let bytes = encode_wav(&WavPcm {
            sample_rate: 24000,
            samples: vec![0; 24000],
        });
        let clock = Arc::new(AtomicU64::new(0));
        let mut source = tracked_audio(bytes, 0.25, clock.clone())
            .unwrap()
            .speed(2.0);
        assert_eq!(clock.load(Ordering::Relaxed), 250);
        assert_eq!(source.by_ref().take(6000).count(), 6000);
        assert!((494..=500).contains(&clock.load(Ordering::Relaxed)));
        source.set_factor(0.5);
        assert_eq!(source.by_ref().take(6000).count(), 6000);
        assert!((744..=750).contains(&clock.load(Ordering::Relaxed)));
    }
}
