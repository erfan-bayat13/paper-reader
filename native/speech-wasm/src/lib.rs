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
    align_speech_to_display, align_timings_to_range, chunk_index_for_word, index_for_time,
    next_word_change, offset_for_word, pace_range, sentence_ranges, shift_timings,
    speech_index_for_display, RangeTiming, SentenceRange, TimedWord,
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
