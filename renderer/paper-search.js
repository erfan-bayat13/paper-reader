/**
 * Full-text match helpers for the open paper.
 * Query matching is case-insensitive; whitespace in the query is flexible.
 * The matching itself runs in the Rust speech planner.
 */
(function (global) {
  'use strict';

  function planner() {
    if (typeof wasm_bindgen === 'undefined' || typeof wasm_bindgen.findSearchMatches !== 'function') {
      throw new Error('Search planner did not start.');
    }
    return wasm_bindgen;
  }

  function normalizeQuery(query) {
    return planner().normalizeSearchQuery(String(query == null ? '' : query));
  }

  function findMatches(text, query) {
    return planner().findSearchMatches(String(text == null ? '' : text), String(query == null ? '' : query));
  }

  function snippetAround(text, start, end, radius) {
    var pad = typeof radius === 'number' ? radius : 42;
    return planner().searchSnippetAround(String(text == null ? '' : text), start, end, pad);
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
