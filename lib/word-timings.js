'use strict';

function splitWords(text) {
  return String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function estimateWordTimings(text, duration) {
  const words = splitWords(text);
  const totalChars = words.reduce((sum, word) => sum + Math.max(1, word.length), 0) || 1;
  const safeDuration = Math.max(0.05, Number(duration) || 0.05);
  let cursor = 0;
  return words.map((word) => {
    const span = (Math.max(1, word.length) / totalChars) * safeDuration;
    const start = cursor;
    cursor += span;
    return { text: word, start, end: cursor };
  });
}

function timingsFromAlignment(text, alignment) {
  const words = splitWords(text);
  const characters = (alignment && alignment.characters) || [];
  const starts = (alignment && alignment.character_start_times_seconds) || [];
  const ends = (alignment && alignment.character_end_times_seconds) || [];
  if (!characters.length || characters.length !== starts.length) {
    return [];
  }

  const joined = characters.join('');
  const result = [];
  let searchFrom = 0;
  words.forEach((word) => {
    const index = joined.indexOf(word, searchFrom);
    if (index === -1) {
      result.push(null);
      return;
    }
    const last = Math.min(characters.length - 1, index + word.length - 1);
    result.push({
      text: word,
      start: Number(starts[index]) || 0,
      end: Number(ends[last] != null ? ends[last] : starts[last]) || 0,
    });
    searchFrom = index + word.length;
  });

  if (result.some((item) => !item)) {
    return [];
  }
  return result;
}

function normalizeToken(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function timingsFromWordSegments(text, segments) {
  const words = splitWords(text);
  const items = Array.isArray(segments) ? segments : [];
  if (!words.length || !items.length) return [];

  const result = [];
  let searchFrom = 0;
  words.forEach((word) => {
    const needle = normalizeToken(word);
    let found = -1;
    for (let i = searchFrom; i < items.length; i++) {
      const hay = normalizeToken(items[i] && (items[i].text || items[i].word));
      if (!needle || hay === needle || hay.indexOf(needle) !== -1 || needle.indexOf(hay) !== -1) {
        found = i;
        break;
      }
    }
    if (found === -1) {
      result.push(null);
      return;
    }
    const item = items[found];
    result.push({
      text: word,
      start: Number(item.start != null ? item.start : item.start_s) || 0,
      end: Number(item.end != null ? item.end : item.stop_s != null ? item.stop_s : item.start) || 0,
    });
    searchFrom = found + 1;
  });

  if (result.some((item) => !item)) {
    if (items.length === words.length) {
      return words.map((word, index) => ({
        text: word,
        start: Number(items[index].start != null ? items[index].start : items[index].start_s) || 0,
        end:
          Number(
            items[index].end != null
              ? items[index].end
              : items[index].stop_s != null
                ? items[index].stop_s
                : items[index].start
          ) || 0,
      }));
    }
    return [];
  }
  return result;
}

module.exports = {
  splitWords,
  estimateWordTimings,
  timingsFromAlignment,
  timingsFromWordSegments,
};
