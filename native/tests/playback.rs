use paper_reader_core::playback::{Playback, PlaybackAction};

#[test]
fn plays_ready_chunks_in_order_and_asks_for_missing_audio() {
    let mut playback = Playback::new();
    let first = playback.begin(1, 1, 2, 0, 0.0, vec![true, false]);
    assert_eq!(first, PlaybackAction::Play { index: 0, offset: 0.0 });
    let missing = playback.event(1, 1, "ended");
    assert_eq!(missing, PlaybackAction::Synthesize { index: 1 });
    playback.mark_ready(1);
    let second = playback.event(1, 1, "ready");
    assert_eq!(second, PlaybackAction::Play { index: 1, offset: 0.0 });
    assert_eq!(playback.event(1, 1, "ended"), PlaybackAction::Finish);
}

#[test]
fn pause_holds_until_resume() {
    let mut playback = Playback::new();
    playback.begin(3, 4, 2, 0, 0.2, vec![true, true]);
    playback.pause();
    assert_eq!(playback.event(3, 4, "ended"), PlaybackAction::WaitPause);
    playback.resume();
    assert_eq!(playback.event(3, 4, "resumed"), PlaybackAction::Play { index: 1, offset: 0.0 });
}
