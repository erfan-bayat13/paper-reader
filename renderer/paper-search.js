/**
 * Full-text match helpers for the open paper.
 * Query matching is case-insensitive; whitespace in the query is flexible.
 */
(function (global) {
  'use strict';

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalizeQuery(query) {
    return String(query == null ? '' : query).replace(/\s+/g, ' ').trim();
  }

  function buildQueryPattern(query) {
    var normalized = normalizeQuery(query);
    if (!normalized) return null;
    var pattern = escapeRegExp(normalized).replace(/ /g, '\\s+');
    return new RegExp(pattern, 'gi');
  }

  function findMatches(text, query) {
    var source = String(text == null ? '' : text);
    var regex = buildQueryPattern(query);
    var matches = [];
    if (!regex) return matches;

    var found;
    while ((found = regex.exec(source))) {
      matches.push({
        start: found.index,
        end: found.index + found[0].length,
        text: found[0],
      });
      if (found[0].length === 0) {
        regex.lastIndex += 1;
      }
    }
    return matches;
  }

  function snippetAround(text, start, end, radius) {
    var source = String(text == null ? '' : text);
    var pad = typeof radius === 'number' ? radius : 42;
    var from = Math.max(0, start - pad);
    var to = Math.min(source.length, end + pad);
    var snippet = source.slice(from, to).replace(/\s+/g, ' ').trim();
    if (from > 0) snippet = '…' + snippet;
    if (to < source.length) snippet = snippet + '…';
    return snippet;
  }

  var api = {
    normalizeQuery: normalizeQuery,
    findMatches: findMatches,
    snippetAround: snippetAround,
  };

  global.PaperSearch = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
