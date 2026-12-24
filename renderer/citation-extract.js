/**
 * Extract bibliographic citation details from paper text.
 * Returns fields present in the document. No summaries or commentary.
 * The extraction itself runs in the Rust speech planner.
 */
(function (global) {
  'use strict';

  function planner() {
    if (typeof wasm_bindgen === 'undefined' || typeof wasm_bindgen.extractCitationDetails !== 'function') {
      throw new Error('Citation planner did not start.');
    }
    return wasm_bindgen;
  }

  function extractCitationDetails(pageTexts) {
    var pages = Array.isArray(pageTexts) ? pageTexts : [String(pageTexts || '')];
    var details = planner().extractCitationDetails(pages.map(function (page) {
      return String(page || '');
    }));
    if (details && details.arxiv == null) details.arxiv = null;
    return details;
  }

  function parseReferenceFields(text) {
    return planner().parseReferenceFields(String(text || ''));
  }

  var api = {
    extractCitationDetails: extractCitationDetails,
    parseReferenceFields: parseReferenceFields,
  };

  global.CitationExtract = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
