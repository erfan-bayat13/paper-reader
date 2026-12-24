mod citation;
mod latex;
mod paper_search;
mod playback;
mod speech_keys;
mod speech_headings;
mod speech_plan;
mod speech_skip;

use playback::Playback;
use std::cell::RefCell;
use speech_headings::{
    assign_word_lines, body_font_size, detect_pdf_heading_ranges, filter_heading_ranges,
    find_heading_ranges_in_words, heading_pace, heading_range_at, heading_starts_inside,
    map_speech_ranges_to_display, HeadingRange, MeasuredWord, HEADING_PACE_SCALE,
    HEADING_PAUSE_SECONDS,
};
use speech_plan::{
    align_speech_to_display, align_timings_to_range, audio_key, chunk_index_for_word,
    clamp_number, engine_duration, even_word_timings, extend_last_timing, highlight_role,
    heading_pad, highlight_tick, index_for_time, jump_is_readable, jump_word_index, kokoro_voice_allowed,
    next_missing_chunk,
    next_word_change, normalize_highlight_color, offset_for_word, output_latency, pace_range,
    persist_delay_ms, play_start_index, playback_offset, playback_rate, playback_source,
    playback_time, readable_word_count, restored_word_index, resume_reaches_end,
    saved_playback_target, saved_ranges_match, seek_target, sentence_ranges, shift_timings,
    skip_seconds, speech_index_for_display, speech_request, speech_source_for, split_speech_words,
    timings_need_estimate, toggle_play_action, RangeTiming, SentenceRange, TimedWord,
};
use speech_skip::{
    body_word_count, ends_spoken_sentence, front_matter_range, skip_front_matter_words,
    skip_trailing_words, strip_front_matter_html, strip_speech_text, strip_trailing_html,
    strip_trailing_speech_text, words_from_json, FrontMatterRange,
};
use wasm_bindgen::prelude::*;

fn words(value: JsValue) -> Vec<speech_skip::SpeechWord> {
    let json: serde_json::Value = serde_wasm_bindgen::from_value(value).unwrap_or(serde_json::Value::Null);
    words_from_json(&json)
}

fn to_js<T: serde::Serialize>(value: &T) -> JsValue {
    serde_wasm_bindgen::to_value(value).unwrap_or(JsValue::NULL)
}

thread_local! {
    static PLAYBACK: RefCell<Playback> = RefCell::new(Playback::new());
}

#[wasm_bindgen(js_name = playbackBegin)]
pub fn playback_begin(
    play_id: u32,
    token: u32,
    chunk_count: usize,
    chunk_index: usize,
    offset: f64,
    ready_js: JsValue,
) -> JsValue {
    let ready: Vec<bool> = serde_wasm_bindgen::from_value(ready_js).unwrap_or_default();
    PLAYBACK.with(|playback| {
        to_js(&playback.borrow_mut().begin(play_id as u64, token as u64, chunk_count, chunk_index, offset, ready))
    })
}

#[wasm_bindgen(js_name = playbackEvent)]
pub fn playback_event(play_id: u32, token: u32, kind: &str) -> JsValue {
    PLAYBACK.with(|playback| to_js(&playback.borrow_mut().event(play_id as u64, token as u64, kind)))
}

#[wasm_bindgen(js_name = playbackPause)]
pub fn playback_pause() {
    PLAYBACK.with(|playback| playback.borrow_mut().pause());
}

#[wasm_bindgen(js_name = playbackResume)]
pub fn playback_resume() {
    PLAYBACK.with(|playback| playback.borrow_mut().resume());
}

#[wasm_bindgen(js_name = playbackMarkReady)]
pub fn playback_mark_ready(index: usize) {
    PLAYBACK.with(|playback| playback.borrow_mut().mark_ready(index));
}

#[wasm_bindgen(js_name = playbackPrefetchIndex)]
pub fn playback_prefetch_index() -> i32 {
    PLAYBACK.with(|playback| playback.borrow().prefetch_index().map(|index| index as i32).unwrap_or(-1))
}

#[wasm_bindgen(js_name = bodyWordCount)]
pub fn body_word_count_js(words_js: JsValue) -> usize {
    body_word_count(&words(words_js))
}

#[wasm_bindgen(js_name = frontMatterRange)]
pub fn front_matter_range_js(words_js: JsValue) -> JsValue {
    match front_matter_range(&words(words_js)) {
        Some(range) => to_js(&range),
        None => JsValue::NULL,
    }
}

#[wasm_bindgen(js_name = endsSpokenSentence)]
pub fn ends_spoken_sentence_js(text: &str, next: &str) -> bool {
    ends_spoken_sentence(text, next)
}

#[wasm_bindgen(js_name = stripSpeechText)]
pub fn strip_speech_text_js(text: &str) -> String {
    strip_speech_text(text)
}

#[wasm_bindgen(js_name = stripTrailingSpeechText)]
pub fn strip_trailing_speech_text_js(text: &str) -> String {
    strip_trailing_speech_text(text)
}

#[wasm_bindgen(js_name = stripTrailingHtml)]
pub fn strip_trailing_html_js(html: &str) -> String {
    strip_trailing_html(html)
}

#[wasm_bindgen(js_name = stripFrontMatterHtml)]
pub fn strip_front_matter_html_js(html: &str) -> String {
    strip_front_matter_html(html)
}

#[wasm_bindgen(js_name = skipTrailingWords)]
pub fn skip_trailing_words_js(words_js: JsValue) -> JsValue {
    to_js(&skip_trailing_words(&words(words_js)))
}

#[wasm_bindgen(js_name = skipFrontMatterWords)]
pub fn skip_front_matter_words_js(words_js: JsValue) -> JsValue {
    to_js(&skip_front_matter_words(&words(words_js)))
}

#[wasm_bindgen(js_name = detectPdfHeadingRanges)]
pub fn detect_pdf_heading_ranges_js(words_js: JsValue) -> JsValue {
    to_js(&detect_pdf_heading_ranges(&words(words_js)))
}

#[wasm_bindgen(js_name = findHeadingRangesInWords)]
pub fn find_heading_ranges_in_words_js(words_js: JsValue, headings_js: JsValue) -> JsValue {
    let headings: Vec<serde_json::Value> = serde_wasm_bindgen::from_value(headings_js).unwrap_or_default();
    to_js(&find_heading_ranges_in_words(&words(words_js), &headings))
}

#[wasm_bindgen(js_name = mapSpeechRangesToDisplay)]
pub fn map_speech_ranges_to_display_js(ranges_js: JsValue, map_js: JsValue, display_count: usize) -> JsValue {
    let ranges: Vec<HeadingRange> = serde_wasm_bindgen::from_value(ranges_js).unwrap_or_default();
    let map: Vec<usize> = serde_wasm_bindgen::from_value(map_js).unwrap_or_default();
    to_js(&map_speech_ranges_to_display(&ranges, &map, display_count))
}

#[wasm_bindgen(js_name = headingRangeAt)]
pub fn heading_range_at_js(ranges_js: JsValue, index: usize) -> JsValue {
    let ranges: Vec<HeadingRange> = serde_wasm_bindgen::from_value(ranges_js).unwrap_or_default();
    match heading_range_at(&ranges, index) {
        Some(range) => to_js(&range),
        None => JsValue::NULL,
    }
}

#[wasm_bindgen(js_name = headingStartsInside)]
pub fn heading_starts_inside_js(ranges_js: JsValue, index: usize) -> bool {
    let ranges: Vec<HeadingRange> = serde_wasm_bindgen::from_value(ranges_js).unwrap_or_default();
    heading_starts_inside(&ranges, index)
}

#[wasm_bindgen(js_name = headingPace)]
pub fn heading_pace_js(pace: f64, min: f64, max: f64) -> f64 {
    heading_pace(pace, min, max)
}

#[wasm_bindgen(js_name = bodyFontSize)]
pub fn body_font_size_js(words_js: JsValue) -> f64 {
    body_font_size(&words(words_js))
}

#[wasm_bindgen(js_name = headingPauseSeconds)]
pub fn heading_pause_seconds() -> f64 {
    HEADING_PAUSE_SECONDS
}

#[wasm_bindgen(js_name = headingPaceScale)]
pub fn heading_pace_scale() -> f64 {
    HEADING_PACE_SCALE
}

#[wasm_bindgen(js_name = assignWordLines)]
pub fn assign_word_lines_js(words_js: JsValue) -> JsValue {
    let measured: Vec<MeasuredWord> = serde_wasm_bindgen::from_value(words_js).unwrap_or_default();
    to_js(&assign_word_lines(&measured))
}

#[wasm_bindgen(js_name = filterHeadingRanges)]
pub fn filter_heading_ranges_js(ranges_js: JsValue, limit: usize, front_js: JsValue) -> JsValue {
    let ranges: Vec<HeadingRange> = serde_wasm_bindgen::from_value(ranges_js).unwrap_or_default();
    let front: Option<FrontMatterRange> = serde_wasm_bindgen::from_value(front_js).ok().flatten();
    to_js(&filter_heading_ranges(&ranges, limit, front.as_ref()))
}

#[wasm_bindgen(js_name = shiftTimings)]
pub fn shift_timings_js(timings_js: JsValue, lead_seconds: f64) -> JsValue {
    let timings: Vec<RangeTiming> = serde_wasm_bindgen::from_value(timings_js).unwrap_or_default();
    to_js(&shift_timings(&timings, lead_seconds))
}

#[derive(serde::Serialize)]
struct PaceRange {
    min: f64,
    max: f64,
    step: f64,
}

#[wasm_bindgen(js_name = paceRange)]
pub fn pace_range_js(provider: &str, engine: &str) -> JsValue {
    match pace_range(provider, engine) {
        Some((min, max, step)) => to_js(&PaceRange { min, max, step }),
        None => JsValue::NULL,
    }
}

#[wasm_bindgen(js_name = sentenceRanges)]
pub fn sentence_ranges_js(
    words_js: JsValue,
    limit: usize,
    from_index: usize,
    skip_authors: bool,
    front_js: JsValue,
    headings_js: JsValue,
) -> JsValue {
    let front: Option<FrontMatterRange> = serde_wasm_bindgen::from_value(front_js).ok().flatten();
    let headings: Vec<HeadingRange> = serde_wasm_bindgen::from_value(headings_js).unwrap_or_default();
    to_js(&sentence_ranges(
        &words(words_js),
        limit,
        from_index,
        skip_authors,
        front.as_ref(),
        &headings,
    ))
}

#[wasm_bindgen(js_name = alignSpeechToDisplay)]
pub fn align_speech_to_display_js(
    words_js: JsValue,
    speech_js: JsValue,
    spoken_limit: usize,
    front_js: JsValue,
) -> JsValue {
    let speech: Vec<String> = serde_wasm_bindgen::from_value(speech_js).unwrap_or_default();
    let front: Option<FrontMatterRange> = serde_wasm_bindgen::from_value(front_js).ok().flatten();
    to_js(&align_speech_to_display(&words(words_js), &speech, spoken_limit, front.as_ref()))
}

#[wasm_bindgen(js_name = alignTimingsToRange)]
pub fn align_timings_to_range_js(
    words_js: JsValue,
    range_js: JsValue,
    source_js: JsValue,
    buffer_duration: f64,
    engine_duration: f64,
) -> JsValue {
    let range: SentenceRange = serde_wasm_bindgen::from_value(range_js).unwrap_or(SentenceRange {
        start: 0,
        end: 0,
        heading: false,
    });
    let source: Vec<TimedWord> = serde_wasm_bindgen::from_value(source_js).unwrap_or_default();
    to_js(&align_timings_to_range(
        &words(words_js),
        &range,
        &source,
        buffer_duration,
        engine_duration,
    ))
}

#[wasm_bindgen(js_name = indexForTime)]
pub fn index_for_time_js(timings_js: JsValue, time: f64) -> i32 {
    let timings: Vec<RangeTiming> = serde_wasm_bindgen::from_value(timings_js).unwrap_or_default();
    index_for_time(&timings, time)
}

#[wasm_bindgen(js_name = nextWordChange)]
pub fn next_word_change_js(timings_js: JsValue, time: f64, duration: f64) -> f64 {
    let timings: Vec<RangeTiming> = serde_wasm_bindgen::from_value(timings_js).unwrap_or_default();
    next_word_change(&timings, time, duration)
}

#[wasm_bindgen(js_name = speechIndexForDisplay)]
pub fn speech_index_for_display_js(map_js: JsValue, speech_len: usize, display_index: usize) -> usize {
    let map: Vec<usize> = serde_wasm_bindgen::from_value(map_js).unwrap_or_default();
    speech_index_for_display(&map, speech_len, display_index)
}

#[wasm_bindgen(js_name = chunkIndexForWord)]
pub fn chunk_index_for_word_js(ranges_js: JsValue, word_index: usize) -> i32 {
    let ranges: Vec<SentenceRange> = serde_wasm_bindgen::from_value(ranges_js).unwrap_or_default();
    chunk_index_for_word(&ranges, word_index)
}

#[wasm_bindgen(js_name = offsetForWord)]
pub fn offset_for_word_js(timings_js: JsValue, word_index: usize) -> f64 {
    let timings: Vec<RangeTiming> = serde_wasm_bindgen::from_value(timings_js).unwrap_or_default();
    offset_for_word(&timings, word_index)
}

#[wasm_bindgen(js_name = normalizeSearchQuery)]
pub fn normalize_search_query_js(query: &str) -> String {
    paper_search::normalize_query(query)
}

#[wasm_bindgen(js_name = findSearchMatches)]
pub fn find_search_matches_js(text: &str, query: &str) -> JsValue {
    to_js(&paper_search::find_matches(text, query))
}

#[wasm_bindgen(js_name = searchSnippetAround)]
pub fn search_snippet_around_js(text: &str, start: usize, end: usize, radius: usize) -> String {
    paper_search::snippet_around(text, start, end, radius)
}

#[wasm_bindgen(js_name = extractCitationDetails)]
pub fn extract_citation_details_js(pages_js: JsValue) -> JsValue {
    let pages: Vec<String> = serde_wasm_bindgen::from_value(pages_js).unwrap_or_default();
    to_js(&citation::extract_citation_details(&pages))
}

#[wasm_bindgen(js_name = parseReferenceFields)]
pub fn parse_reference_fields_js(text: &str) -> JsValue {
    to_js(&citation::parse_reference_fields(text))
}

#[wasm_bindgen(js_name = hashSpeechText)]
pub fn hash_speech_text_js(text: &str) -> String {
    speech_keys::hash_text(text)
}

#[wasm_bindgen(js_name = speechTextKey)]
pub fn speech_text_key_js(words_js: JsValue, speech_js: JsValue, limit: usize, front_js: JsValue) -> String {
    let words_json: serde_json::Value = serde_wasm_bindgen::from_value(words_js).unwrap_or(serde_json::Value::Null);
    let speech: Vec<String> = serde_wasm_bindgen::from_value(speech_js).unwrap_or_default();
    let front: Option<FrontMatterRange> = serde_wasm_bindgen::from_value(front_js).ok().flatten();
    speech_keys::speech_text_key(&speech_keys::words(&words_json), &speech, limit, front.as_ref())
}

#[wasm_bindgen(js_name = settingsFingerprint)]
pub fn settings_fingerprint_js(provider: &str, engine: &str, voice: &str, pace: &str, source: &str) -> String {
    speech_keys::settings_fingerprint(provider, engine, voice, pace, source)
}

#[wasm_bindgen(js_name = rangeSpeechText)]
pub fn range_speech_text_js(
    words_js: JsValue,
    start: usize,
    end: usize,
    speech_js: JsValue,
    map_js: JsValue,
) -> String {
    let words_json: serde_json::Value = serde_wasm_bindgen::from_value(words_js).unwrap_or(serde_json::Value::Null);
    let speech: Vec<String> = serde_wasm_bindgen::from_value(speech_js).unwrap_or_default();
    let map: Vec<usize> = serde_wasm_bindgen::from_value(map_js).unwrap_or_default();
    speech_keys::range_speech_text(&speech_keys::words(&words_json), start, end, &speech, &map)
}

#[wasm_bindgen(js_name = toLatex)]
pub fn to_latex_js(text: &str) -> String {
    latex::to_latex(text)
}

#[wasm_bindgen(js_name = playbackRate)]
pub fn playback_rate_js(speed: f64) -> f64 {
    playback_rate(speed)
}

#[wasm_bindgen(js_name = outputLatency)]
pub fn output_latency_js(output_latency_value: f64, base_latency: f64) -> f64 {
    output_latency(output_latency_value, base_latency)
}

#[wasm_bindgen(js_name = playbackTime)]
pub fn playback_time_js(
    has_context: bool,
    playing: bool,
    paused: bool,
    offset: f64,
    context_time: f64,
    started_at: f64,
    speed: f64,
    raw_output_latency: f64,
    raw_base_latency: f64,
) -> f64 {
    playback_time(
        has_context,
        playing,
        paused,
        offset,
        context_time,
        started_at,
        speed,
        raw_output_latency,
        raw_base_latency,
    )
}

#[wasm_bindgen(js_name = highlightTick)]
pub fn highlight_tick_js(time: f64, duration: f64, timings_js: JsValue, speed: f64) -> JsValue {
    let timings: Vec<RangeTiming> = serde_wasm_bindgen::from_value(timings_js).unwrap_or_default();
    to_js(&highlight_tick(time, duration, &timings, speed))
}

#[wasm_bindgen(js_name = highlightRole)]
pub fn highlight_role_js(word_index: usize, active_index: i32) -> String {
    highlight_role(word_index, active_index).to_string()
}

#[wasm_bindgen(js_name = playStartIndex)]
pub fn play_start_index_js(range_start: usize, offset: f64, timings_js: JsValue) -> i32 {
    let timings: Vec<RangeTiming> = serde_wasm_bindgen::from_value(timings_js).unwrap_or_default();
    play_start_index(range_start, offset, &timings)
}

#[wasm_bindgen(js_name = resumeReachesEnd)]
pub fn resume_reaches_end_js(offset: f64, duration: f64) -> bool {
    resume_reaches_end(offset, duration)
}

#[wasm_bindgen(js_name = seekTarget)]
pub fn seek_target_js(chunk_index: usize, offset: f64, delta: f64, durations_js: JsValue) -> JsValue {
    let durations: Vec<f64> = serde_wasm_bindgen::from_value(durations_js).unwrap_or_default();
    to_js(&seek_target(chunk_index, offset, delta, &durations))
}

#[wasm_bindgen(js_name = savedPlaybackTarget)]
pub fn saved_playback_target_js(
    has_position: bool,
    finished: bool,
    ranges_js: JsValue,
    word_index: f64,
    readable: usize,
    saved_chunk_index: f64,
    saved_offset: f64,
    has_settings: bool,
    saved_provider: Option<String>,
    saved_engine: Option<String>,
    saved_voice: Option<String>,
    saved_pace: Option<f64>,
    saved_source: String,
    provider: String,
    engine: String,
    voice: String,
    pace: f64,
    source: String,
) -> JsValue {
    let ranges: Vec<SentenceRange> = serde_wasm_bindgen::from_value(ranges_js).unwrap_or_default();
    let saved_source = if saved_source.is_empty() { "pdf".to_string() } else { saved_source };
    to_js(&saved_playback_target(
        has_position,
        finished,
        &ranges,
        word_index,
        readable,
        saved_chunk_index,
        saved_offset,
        has_settings,
        saved_provider.as_deref(),
        saved_engine.as_deref(),
        saved_voice.as_deref(),
        saved_pace,
        &saved_source,
        &provider,
        &engine,
        &voice,
        pace,
        &source,
    ))
}

#[wasm_bindgen(js_name = evenWordTimings)]
pub fn even_word_timings_js(texts_js: JsValue, duration: f64) -> JsValue {
    let texts: Vec<String> = serde_wasm_bindgen::from_value(texts_js).unwrap_or_default();
    to_js(&even_word_timings(&texts, duration))
}

#[wasm_bindgen(js_name = extendLastTiming)]
pub fn extend_last_timing_js(timings_js: JsValue, duration: f64) -> JsValue {
    let mut timings: Vec<RangeTiming> = serde_wasm_bindgen::from_value(timings_js).unwrap_or_default();
    extend_last_timing(&mut timings, duration);
    to_js(&timings)
}

#[wasm_bindgen(js_name = audioKey)]
pub fn audio_key_js(
    provider: &str,
    engine: &str,
    voice: &str,
    pace: &str,
    word_count: usize,
    source: &str,
    text_key: &str,
) -> String {
    audio_key(provider, engine, voice, pace, word_count, source, text_key)
}

#[wasm_bindgen(js_name = restoredWordIndex)]
pub fn restored_word_index_js(active_index: i32, has_saved: bool, saved_finished: bool, saved_word_index: f64) -> f64 {
    restored_word_index(active_index, has_saved, saved_finished, saved_word_index)
}

#[wasm_bindgen(js_name = persistDelayMs)]
pub fn persist_delay_ms_js(now_ms: f64, last_persist_ms: f64) -> f64 {
    persist_delay_ms(now_ms, last_persist_ms)
}

#[wasm_bindgen(js_name = clampNumber)]
pub fn clamp_number_js(value: f64, min: f64, max: f64, fallback: f64) -> f64 {
    clamp_number(value, min, max, fallback)
}

#[wasm_bindgen(js_name = kokoroVoiceAllowed)]
pub fn kokoro_voice_allowed_js(engine: &str, voice: &str) -> bool {
    kokoro_voice_allowed(engine, voice)
}

#[wasm_bindgen(js_name = speechSourceFor)]
pub fn speech_source_for_js(stored: &str, has_arxiv: bool) -> String {
    speech_source_for(stored, has_arxiv).to_string()
}

#[wasm_bindgen(js_name = normalizeHighlightColor)]
pub fn normalize_highlight_color_js(value: &str) -> Option<String> {
    normalize_highlight_color(value)
}

#[wasm_bindgen(js_name = playbackSource)]
pub fn playback_source_js(speech_word_count: usize) -> String {
    playback_source(speech_word_count).to_string()
}

#[wasm_bindgen(js_name = readableWordCount)]
pub fn readable_word_count_js(body_word_limit: usize, body_limit: usize, word_count: usize) -> usize {
    readable_word_count(body_word_limit, body_limit, word_count)
}

#[wasm_bindgen(js_name = skipSeconds)]
pub fn skip_seconds_js(seconds: f64) -> f64 {
    skip_seconds(seconds)
}

#[wasm_bindgen(js_name = timingsNeedEstimate)]
pub fn timings_need_estimate_js(ends_js: JsValue) -> bool {
    let ends: Vec<Option<f64>> = serde_wasm_bindgen::from_value(ends_js).unwrap_or_default();
    timings_need_estimate(&ends)
}

#[wasm_bindgen(js_name = engineDuration)]
pub fn engine_duration_js(result_duration: f64, buffer_duration: f64) -> f64 {
    engine_duration(result_duration, buffer_duration)
}

#[wasm_bindgen(js_name = savedRangesMatch)]
pub fn saved_ranges_match_js(current_js: JsValue, saved_js: JsValue) -> bool {
    let current: Vec<SentenceRange> = serde_wasm_bindgen::from_value(current_js).unwrap_or_default();
    let saved: Vec<SentenceRange> = serde_wasm_bindgen::from_value(saved_js).unwrap_or_default();
    saved_ranges_match(&current, &saved)
}

#[wasm_bindgen(js_name = nextMissingChunk)]
pub fn next_missing_chunk_js(ready_js: JsValue) -> i32 {
    let ready: Vec<bool> = serde_wasm_bindgen::from_value(ready_js).unwrap_or_default();
    next_missing_chunk(&ready)
}

#[wasm_bindgen(js_name = togglePlayAction)]
pub fn toggle_play_action_js(
    playing: bool,
    paused: bool,
    generating: bool,
    prepared_ready: bool,
    saved_finished: bool,
    active_index: i32,
) -> String {
    toggle_play_action(playing, paused, generating, prepared_ready, saved_finished, active_index).to_string()
}

#[wasm_bindgen(js_name = jumpWordIndex)]
pub fn jump_word_index_js(index: f64) -> usize {
    jump_word_index(index)
}

#[wasm_bindgen(js_name = jumpIsReadable)]
pub fn jump_is_readable_js(word_index: usize, readable: usize) -> bool {
    jump_is_readable(word_index, readable)
}

#[wasm_bindgen(js_name = splitSpeechWords)]
pub fn split_speech_words_js(text: &str) -> JsValue {
    to_js(&split_speech_words(text))
}

#[wasm_bindgen(js_name = playbackOffset)]
pub fn playback_offset_js(offset: f64) -> f64 {
    playback_offset(offset)
}

#[wasm_bindgen(js_name = headingPad)]
pub fn heading_pad_js(lead_seconds: f64, trail_seconds: f64, sample_rate: f64) -> JsValue {
    to_js(&heading_pad(lead_seconds, trail_seconds, sample_rate))
}

#[wasm_bindgen(js_name = speechRequest)]
pub fn speech_request_js(text: &str, provider: &str, engine: &str, voice: &str, voice_id: &str, pace: f64, heading: bool) -> JsValue {
    to_js(&speech_request(text, provider, engine, voice, voice_id, pace, heading))
}
