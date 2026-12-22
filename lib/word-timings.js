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

module.exports = {
  splitWords,
  estimateWordTimings,
  timingsFromAlignment,
};
