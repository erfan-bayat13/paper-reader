'use strict';

const assert = require('assert');
const { extractArxivHeadings } = require('../lib/arxiv-text');
const { stripFrontMatterHtml, stripTrailingHtml } = require('../lib/speech-skip');
const {
  detectPdfHeadingRanges,
  findHeadingRangesInWords,
  headingPace,
  HEADING_PAUSE_SECONDS,
  HEADING_PACE_SCALE,
} = require('../lib/speech-headings');
const { headingAdjustedPace } = (() => {
  function headingAdjustedPace(body, min, max) {
    const pace = body && (body.pace != null ? body.pace : body.speed);
    if (!body || !body.heading) return pace;
    return headingPace(pace, min, max);
  }
  return { headingAdjustedPace };
})();

function wordsFromLines(lines) {
  const words = [];
  lines.forEach((line, lineIndex) => {
    line.texts.forEach((text) => {
      words.push({
        text: text,
        page: String(line.page || 1),
        line: String(line.page || 1) + ':' + String(lineIndex * 20),
        fontSize: line.fontSize,
      });
    });
  });
  return words;
}

const sample = wordsFromLines([
  { texts: ['Sparse', 'Retrieval', 'for', 'Scientific', 'Papers'], fontSize: 18, page: 1 },
  { texts: ['A.', 'Researcher,', 'B.', 'Scholar', '-', 'Preprint,', '2026'], fontSize: 11, page: 1 },
  { texts: ['Abstract'], fontSize: 13, page: 1 },
  {
    texts: ['We', 'study', 'section-level', 'navigation', 'in', 'long', 'scientific', 'PDFs.'],
    fontSize: 11,
    page: 1,
  },
  { texts: ['1', 'Introduction'], fontSize: 18, page: 2 },
  {
    texts: ['Scientific', 'reading', 'is', 'rarely', 'linear.', 'A', 'researcher', 'opens', 'a', 'paper.'],
    fontSize: 11,
    page: 2,
  },
  { texts: ['1.1', 'Problem'], fontSize: 13, page: 2 },
  {
    texts: ['Without', 'an', 'outline', 'panel,', 'finding', 'Methods', 'in', 'a', 'PDF', 'means', 'paging.'],
    fontSize: 11,
    page: 2,
  },
]);

const pdfHeadings = detectPdfHeadingRanges(sample);
const pdfTexts = pdfHeadings.map((range) => range.text);
assert.ok(pdfTexts.includes('Sparse Retrieval for Scientific Papers'));
assert.ok(pdfTexts.includes('Abstract'));
assert.ok(pdfTexts.includes('1 Introduction'));
assert.ok(pdfTexts.includes('1.1 Problem'));
assert.ok(!pdfTexts.some((text) => /Researcher/.test(text)));
assert.ok(!pdfTexts.some((text) => /Scientific reading/.test(text)));
assert.ok(!detectPdfHeadingRanges(wordsFromLines([
  { texts: ['Body', 'text', 'line', 'with', 'enough', 'words', 'here'], fontSize: 11 },
  { texts: ['80.5%', '(7.7%', 'point', 'absolute', 'improvement),'], fontSize: 11 },
  { texts: ['1'], fontSize: 11 },
  { texts: ['E'], fontSize: 14 },
  { texts: ['May'], fontSize: 20 },
  { texts: ['Experiments.'], fontSize: 11 },
  { texts: ['approach.'], fontSize: 11 },
])).length);

const html = [
  '<article>',
  '<h1 class="ltx_title ltx_title_document">BERT: Pre-training</h1>',
  '<div class="ltx_authors"><span class="ltx_personname">Jacob Devlin</span></div>',
  '<div class="ltx_abstract"><h6>Abstract</h6><p>We introduce BERT.</p></div>',
  '<section><h2>1 Introduction</h2><p>In this field we have seen language models.</p></section>',
  '<section class="ltx_bibliography"><h2>References</h2><p>[1] Paper.</p></section>',
  '</article>',
].join('');
const htmlHeadings = extractArxivHeadings(stripFrontMatterHtml(stripTrailingHtml(html)));
assert.deepStrictEqual(
  htmlHeadings.map((heading) => heading.text),
  ['BERT: Pre-training', 'Abstract', '1 Introduction']
);

const spoken = 'BERT: Pre-training Abstract We introduce BERT. 1 Introduction In this field we have seen language models.'.split(
  /\s+/
);
const htmlRanges = findHeadingRangesInWords(spoken, htmlHeadings);
assert.strictEqual(htmlRanges[1].text, 'Abstract');
assert.strictEqual(spoken[htmlRanges[2].start], '1');
assert.strictEqual(spoken[htmlRanges[2].end], 'In');

const vm = require('vm');
const fs = require('fs');
const path = require('path');
const browser = { window: {} };
browser.window = browser;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'lib', 'speech-skip.js'), 'utf8'), browser);
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'lib', 'speech-headings.js'), 'utf8'), browser);
const browserSpoken = browser.SpeechSkip.stripSpeechText(
  'BERT : Pre-training of Deep Bidirectional Transformers for Language Understanding\nJacob Devlin\nMing-Wei Chang\nKenton Lee\nKristina Toutanova\nAbstract\nWe introduce a new language representation model.'
);
assert.ok(browserSpoken.includes('Abstract'));
assert.ok(!browserSpoken.includes('Jacob Devlin'));
assert.ok(browser.SpeechHeadings.detectPdfHeadingRanges);

assert.strictEqual(HEADING_PAUSE_SECONDS, 0.4);
assert.strictEqual(HEADING_PACE_SCALE, 0.85);
assert.strictEqual(headingPace(1, 0.5, 2), 0.85);
assert.strictEqual(headingAdjustedPace({ heading: true, pace: 1 }, 0.7, 1.2), 0.85);
assert.strictEqual(headingAdjustedPace({ heading: false, pace: 1 }, 0.7, 1.2), 1);
assert.strictEqual(headingAdjustedPace({ heading: true, pace: 0.7 }, 0.7, 1.2), 0.7);

console.log('speech heading tests passed');
console.log('pdf headings', pdfTexts.join(' | '));
