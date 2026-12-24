/**
 * Starts the Rust speech planner and exposes the decisions the reader uses
 * for author skip, headings, sentence ranges, word highlight timing,
 * paper search, and citation fields.
 * This file only loads the planner. The decisions themselves run in Rust.
 */
(function (global) {
  'use strict';

  function readBytes(url) {
    var request = new XMLHttpRequest();
    request.open('GET', url, false);
    request.overrideMimeType('text/plain; charset=x-user-defined');
    request.send(null);
    if (request.status !== 0 && request.status !== 200) {
      throw new Error('Could not load the speech planner.');
    }
    var text = request.responseText || '';
    var bytes = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
    return bytes;
  }

  if (typeof wasm_bindgen !== 'function') {
    throw new Error('Speech planner glue did not load.');
  }
  try {
    wasm_bindgen.initSync({ module: readBytes('speech-logic.wasm') });
  } catch (error) {
    global.__speechBootError = String(error && error.stack || error);
    throw error;
  }
  if (typeof wasm_bindgen.sentenceRanges !== 'function' || typeof wasm_bindgen.findSearchMatches !== 'function' || typeof wasm_bindgen.extractCitationDetails !== 'function' || typeof wasm_bindgen.speechTextKey !== 'function' || typeof wasm_bindgen.toLatex !== 'function' || typeof wasm_bindgen.assignWordLines !== 'function' || typeof wasm_bindgen.filterHeadingRanges !== 'function' || typeof wasm_bindgen.highlightTick !== 'function' || typeof wasm_bindgen.playbackTime !== 'function' || typeof wasm_bindgen.seekTarget !== 'function' || typeof wasm_bindgen.savedPlaybackTarget !== 'function') {
    throw new Error('Speech planner did not start.');
  }

  global.SpeechSkip = {
    bodyWordCount: wasm_bindgen.bodyWordCount,
    frontMatterRange: wasm_bindgen.frontMatterRange,
    endsSpokenSentence: wasm_bindgen.endsSpokenSentence,
    stripSpeechText: wasm_bindgen.stripSpeechText,
    stripTrailingSpeechText: wasm_bindgen.stripTrailingSpeechText,
    stripTrailingHtml: wasm_bindgen.stripTrailingHtml,
    stripFrontMatterHtml: wasm_bindgen.stripFrontMatterHtml,
    skipTrailingWords: wasm_bindgen.skipTrailingWords,
    skipFrontMatterWords: wasm_bindgen.skipFrontMatterWords,
  };
  global.SpeechHeadings = {
    HEADING_PAUSE_SECONDS: wasm_bindgen.headingPauseSeconds(),
    HEADING_PACE_SCALE: wasm_bindgen.headingPaceScale(),
    detectPdfHeadingRanges: wasm_bindgen.detectPdfHeadingRanges,
    findHeadingRangesInWords: wasm_bindgen.findHeadingRangesInWords,
    mapSpeechRangesToDisplay: wasm_bindgen.mapSpeechRangesToDisplay,
    headingRangeAt: wasm_bindgen.headingRangeAt,
    headingStartsInside: wasm_bindgen.headingStartsInside,
    headingPace: wasm_bindgen.headingPace,
    bodyFontSize: wasm_bindgen.bodyFontSize,
    assignWordLines: wasm_bindgen.assignWordLines,
    filterHeadingRanges: wasm_bindgen.filterHeadingRanges,
  };
  global.SpeechPlan = {
    sentenceRanges: wasm_bindgen.sentenceRanges,
    alignSpeechToDisplay: wasm_bindgen.alignSpeechToDisplay,
    alignTimingsToRange: wasm_bindgen.alignTimingsToRange,
    indexForTime: wasm_bindgen.indexForTime,
    nextWordChange: wasm_bindgen.nextWordChange,
    speechIndexForDisplay: wasm_bindgen.speechIndexForDisplay,
    chunkIndexForWord: wasm_bindgen.chunkIndexForWord,
    offsetForWord: wasm_bindgen.offsetForWord,
    hashSpeechText: wasm_bindgen.hashSpeechText,
    speechTextKey: wasm_bindgen.speechTextKey,
    settingsFingerprint: wasm_bindgen.settingsFingerprint,
    rangeSpeechText: wasm_bindgen.rangeSpeechText,
    shiftTimings: wasm_bindgen.shiftTimings,
    paceRange: wasm_bindgen.paceRange,
    playbackRate: wasm_bindgen.playbackRate,
    outputLatency: wasm_bindgen.outputLatency,
    playbackTime: wasm_bindgen.playbackTime,
    highlightTick: wasm_bindgen.highlightTick,
    highlightRole: wasm_bindgen.highlightRole,
    playStartIndex: wasm_bindgen.playStartIndex,
    resumeReachesEnd: wasm_bindgen.resumeReachesEnd,
    seekTarget: wasm_bindgen.seekTarget,
    savedPlaybackTarget: wasm_bindgen.savedPlaybackTarget,
    evenWordTimings: wasm_bindgen.evenWordTimings,
    extendLastTiming: wasm_bindgen.extendLastTiming,
    audioKey: wasm_bindgen.audioKey,
    restoredWordIndex: wasm_bindgen.restoredWordIndex,
    persistDelayMs: wasm_bindgen.persistDelayMs,
    clampNumber: wasm_bindgen.clampNumber,
    kokoroVoiceAllowed: wasm_bindgen.kokoroVoiceAllowed,
    speechSourceFor: wasm_bindgen.speechSourceFor,
    normalizeHighlightColor: wasm_bindgen.normalizeHighlightColor,
    playbackSource: wasm_bindgen.playbackSource,
    readableWordCount: wasm_bindgen.readableWordCount,
    skipSeconds: wasm_bindgen.skipSeconds,
    timingsNeedEstimate: wasm_bindgen.timingsNeedEstimate,
    engineDuration: wasm_bindgen.engineDuration,
    savedRangesMatch: wasm_bindgen.savedRangesMatch,
    nextMissingChunk: wasm_bindgen.nextMissingChunk,
    togglePlayAction: wasm_bindgen.togglePlayAction,
    jumpWordIndex: wasm_bindgen.jumpWordIndex,
    jumpIsReadable: wasm_bindgen.jumpIsReadable,
    splitSpeechWords: wasm_bindgen.splitSpeechWords,
    playbackOffset: wasm_bindgen.playbackOffset,
    headingPad: wasm_bindgen.headingPad,
    speechRequest: wasm_bindgen.speechRequest,
  };
  global.SpeechPlayback = {
    begin: wasm_bindgen.playbackBegin,
    event: wasm_bindgen.playbackEvent,
    pause: wasm_bindgen.playbackPause,
    resume: wasm_bindgen.playbackResume,
    markReady: wasm_bindgen.playbackMarkReady,
    prefetchIndex: wasm_bindgen.playbackPrefetchIndex,
  };
})(typeof window !== 'undefined' ? window : globalThis);
