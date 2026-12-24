(function (root) {
'use strict';

/**
 * Find section headings for read-aloud.
 * arXiv HTML uses heading tags. PDF text uses line structure and font size.
 * No OCR.
 * Kept inside a function so these helpers do not replace the read-aloud
 * skip helpers that other scripts load into the same page.
 */

var HEADING_PAUSE_SECONDS = 0.4;
var HEADING_PACE_SCALE = 0.85;
var NAMED_HEADING =
  /^(abstract|introduction|related work|background|preliminaries|method|methods|approach|model|experiments?|results?|evaluation|discussion|conclusion|conclusions|references|bibliography|acknowledgements?|acknowledgments?)$/i;

function tokenText(word) {
  if (word && typeof word === 'object') return String(word.text || '');
  return String(word || '');
}

function normalizeToken(word) {
  return tokenText(word)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function fontSizeOf(word) {
  var size = word && typeof word === 'object' ? Number(word.fontSize) : NaN;
  return Number.isFinite(size) && size > 0 ? size : 0;
}

function lineKey(word) {
  if (word && typeof word === 'object' && word.line) return String(word.line);
  return '';
}

function median(values) {
  var list = (values || []).filter(function (value) {
    return Number.isFinite(value) && value > 0;
  }).slice().sort(function (a, b) {
    return a - b;
  });
  if (!list.length) return 0;
  var mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

function lineSlices(words) {
  var list = words || [];
  var lines = [];
  var index = 0;
  while (index < list.length) {
    var key = lineKey(list[index]);
    var start = index;
    index += 1;
    if (key) {
      while (index < list.length && lineKey(list[index]) === key) index += 1;
    }
    lines.push({ start: start, end: index, words: list.slice(start, index) });
  }
  return lines;
}

function bodyFontSize(words) {
  var sizes = [];
  lineSlices(words).forEach(function (line) {
    if (line.words.length < 6) return;
    line.words.forEach(function (word) {
      var size = fontSizeOf(word);
      if (size) sizes.push(size);
    });
  });
  if (sizes.length) return median(sizes);
  (words || []).forEach(function (word) {
    var size = fontSizeOf(word);
    if (size) sizes.push(size);
  });
  return median(sizes);
}

function joinedText(words) {
  return (words || []).map(tokenText).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

function looksLikeAuthorLine(words) {
  var joined = joinedText(words);
  if (!joined) return false;
  if (/@/.test(joined)) return true;
  if (/\b(affiliation|email|university|institute|department|college|laboratory|correspondence|preprint)\b/i.test(joined)) {
    return true;
  }
  return false;
}

function numberedHeading(text) {
  var value = String(text || '').trim();
  return /^(?:\d+(?:\.\d+)*|[A-Z](?:\.\d+)+)\s+[A-Za-z]/.test(value);
}

function namedHeading(text) {
  return NAMED_HEADING.test(String(text || '').replace(/:$/, '').trim());
}

function letterCount(text) {
  return (String(text || '').match(/[A-Za-z]/g) || []).length;
}

function titleLikeLine(words) {
  var texts = (words || []).map(tokenText).filter(function (text) {
    return /[A-Za-z]/.test(text);
  });
  if (!texts.length) return false;
  var lower = texts.filter(function (text) {
    return /^[a-z]/.test(text) && !/^(?:a|an|the|of|for|and|or|to|in|on|with|from|by)$/i.test(text);
  });
  return lower.length <= Math.max(1, Math.floor(texts.length * 0.34));
}

function lineLooksLikeHeading(lineWords, bodySize) {
  var words = lineWords || [];
  if (!words.length || words.length > 14) return false;
  if (looksLikeAuthorLine(words)) return false;
  var text = joinedText(words);
  if (!text || letterCount(text) < 3) return false;
  if (/[%]|^\d{4}\b/.test(text)) return false;
  if (/[.!?]["')\]]?$/.test(text) && !numberedHeading(text) && !namedHeading(text)) return false;
  var sizes = words.map(fontSizeOf).filter(Boolean);
  var size = sizes.length ? median(sizes) : 0;
  var larger = Boolean(bodySize && size && size >= bodySize * 1.12);
  if (numberedHeading(text) && words.length <= 10 && titleLikeLine(words)) return true;
  if (namedHeading(text) && words.length <= 4) return true;
  if (larger && words.length >= 2 && words.length <= 12 && titleLikeLine(words) && !/[.!?].+\S/.test(text)) return true;
  return false;
}

function detectPdfHeadingRanges(words) {
  var list = words || [];
  var body = bodyFontSize(list);
  var ranges = [];
  lineSlices(list).forEach(function (line) {
    if (!lineLooksLikeHeading(line.words, body)) return;
    ranges.push({
      start: line.start,
      end: line.end,
      text: joinedText(line.words),
      source: 'pdf',
    });
  });
  return ranges;
}

function tokensMatch(left, right) {
  var a = normalizeToken(left);
  var b = normalizeToken(right);
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a === b;
}

function matchHeadingAt(words, index, tokens) {
  if (!tokens.length || index < 0 || index + tokens.length > words.length) return false;
  for (var i = 0; i < tokens.length; i += 1) {
    if (!tokensMatch(words[index + i], tokens[i])) return false;
  }
  return true;
}

function headingTokens(text) {
  return String(text || '')
    .split(/\s+/)
    .filter(Boolean);
}

function findHeadingRangesInWords(words, headings) {
  var list = words || [];
  var ranges = [];
  var from = 0;
  (headings || []).forEach(function (heading) {
    var text = heading && heading.text ? heading.text : heading;
    var tokens = headingTokens(text);
    if (!tokens.length) return;
    for (var i = from; i <= list.length - tokens.length; i += 1) {
      if (!matchHeadingAt(list, i, tokens)) continue;
      ranges.push({
        start: i,
        end: i + tokens.length,
        text: String(text),
        level: heading && heading.level ? heading.level : 0,
        source: 'html',
      });
      from = i + tokens.length;
      break;
    }
  });
  return ranges;
}

function mapSpeechRangesToDisplay(speechRanges, speechToDisplay, displayCount) {
  var map = speechToDisplay || [];
  var limit = displayCount || 0;
  return (speechRanges || []).map(function (range) {
    var start = map.length ? map[Math.min(range.start, map.length - 1)] : range.start;
    var lastSpeech = Math.max(range.start, range.end - 1);
    var lastDisplay = map.length ? map[Math.min(lastSpeech, map.length - 1)] : lastSpeech;
    start = Math.max(0, Number(start) || 0);
    var end = Math.max(start + 1, (Number(lastDisplay) || 0) + 1);
    if (limit) end = Math.min(limit, end);
    return {
      start: start,
      end: end,
      text: range.text,
      level: range.level || 0,
      source: range.source || 'html',
    };
  }).filter(function (range) {
    return range.end > range.start;
  });
}

function headingRangeAt(ranges, index) {
  var list = ranges || [];
  for (var i = 0; i < list.length; i += 1) {
    if (list[i] && list[i].start === index) return list[i];
  }
  return null;
}

function headingStartsInside(ranges, index) {
  var list = ranges || [];
  for (var i = 0; i < list.length; i += 1) {
    if (list[i] && list[i].start === index) return true;
  }
  return false;
}

function headingPace(pace, min, max) {
  var body = Number(pace);
  if (!Number.isFinite(body) || body <= 0) body = 1;
  var next = body * HEADING_PACE_SCALE;
  var low = Number.isFinite(min) ? min : 0.5;
  var high = Number.isFinite(max) ? max : 2;
  return Math.max(low, Math.min(high, next));
}

var api = {
  HEADING_PAUSE_SECONDS: HEADING_PAUSE_SECONDS,
  HEADING_PACE_SCALE: HEADING_PACE_SCALE,
  detectPdfHeadingRanges: detectPdfHeadingRanges,
  findHeadingRangesInWords: findHeadingRangesInWords,
  mapSpeechRangesToDisplay: mapSpeechRangesToDisplay,
  headingRangeAt: headingRangeAt,
  headingStartsInside: headingStartsInside,
  headingPace: headingPace,
  bodyFontSize: bodyFontSize,
};

if (typeof module === 'object' && module.exports) {
  module.exports = api;
}
if (root) {
  root.SpeechHeadings = api;
}
})(typeof window !== 'undefined' ? window : null);
