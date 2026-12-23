'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { extractArxivText } = require('../lib/arxiv-text');
const {
  bodyWordCount,
  skipTrailingWords,
  stripTrailingSpeechText,
  stripTrailingHtml,
} = require('../lib/speech-skip');

function sampleWords() {
  const data = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'samples', 'sample-paper.pdf'));
  const pages = [];
  const stream = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;
  while ((match = stream.exec(data.toString('latin1')))) {
    let chunk = Buffer.from(match[1], 'latin1');
    try {
      chunk = zlib.inflateSync(chunk);
    } catch (_error) {
      /* uncompressed */
    }
    const text = chunk.toString('latin1');
    if (!/\bTj\b/.test(text)) continue;
    const words = [];
    const show = /\((?:\\.|[^\\)])*\)\s*Tj/g;
    let shown;
    while ((shown = show.exec(text))) {
      const raw = shown[0].replace(/\)\s*Tj$/, '').slice(1);
      raw
        .replace(/\\n/g, '\n')
        .replace(/\\\(/g, '(')
        .replace(/\\\)/g, ')')
        .replace(/\\\\/g, '\\')
        .split(/\s+/)
        .filter(Boolean)
        .forEach((word) => words.push(word));
    }
    pages.push(words);
  }
  const words = [];
  pages.forEach((pageWords, pageIndex) => {
    pageWords.forEach((word) => words.push({ text: word, page: String(pageIndex + 1) }));
  });
  return words;
}

const sample = sampleWords();
assert.ok(sample.length > 400, 'sample paper words');
const sampleBody = skipTrailingWords(sample);
assert.ok(sampleBody.length < sample.length, 'sample paper should drop trailing references');
assert.strictEqual(sampleBody[sampleBody.length - 1].text.replace(/[^A-Za-z]+$/g, ''), 'opens');
assert.ok(sample.some((word) => word.text === 'References'));
assert.ok(!sampleBody.some((word) => word.text === 'References' && word.page === '7'));
assert.ok(sampleBody.some((word) => word.text === 'Abstract'));
assert.ok(sampleBody.some((word) => word.text === 'Conclusion'));
assert.ok(sampleBody.some((word, index) => word.text === 'References' && sampleBody[index - 1] && /and$/.test(sampleBody[index - 1].text)));

const bodyText = [
  'Sparse Retrieval for Scientific Papers',
  'Abstract',
  'We study section-level navigation.',
  '5 Conclusion',
  'The bookmarks work for any paper a reader opens.',
  'References',
  '[1] Document management.',
].join('\n');
const stripped = stripTrailingSpeechText(bodyText);
assert.ok(stripped.includes('Abstract'));
assert.ok(stripped.includes('Conclusion'));
assert.ok(!stripped.includes('[1]'));
assert.ok(!/^References$/m.test(stripped));

const mention = stripTrailingSpeechText(
  'Academic tools mention bookmarks for Abstract, Methods, and References.\nWhen a PDF has no outline, the reader should say so.'
);
assert.ok(mention.includes('References'));

const html = [
  '<article>',
  '<h1>BERT</h1>',
  '<div class="ltx_abstract"><p>We introduce BERT.</p></div>',
  '<section><h2>1 Introduction</h2><p>Language models help.</p></section>',
  '<section><h2>6 Conclusion</h2><p>BERT advances results.</p></section>',
  '<section class="ltx_bibliography"><h2>References</h2><p>[1] Paper.</p></section>',
  '<section class="ltx_appendix"><h2>Appendix A Additional Details</h2><p>Hidden appendix text.</p></section>',
  '</article>',
].join('');
const cleanedHtml = stripTrailingHtml(html);
assert.ok(cleanedHtml.includes('Introduction'));
assert.ok(cleanedHtml.includes('Conclusion'));
assert.ok(!cleanedHtml.includes('Hidden appendix text'));
assert.ok(!cleanedHtml.includes('[1] Paper'));

const extracted = extractArxivText(html);
assert.ok(extracted.includes('Hidden appendix text'), 'stored arXiv text stays complete for chat');
assert.ok(!stripTrailingSpeechText(extracted).includes('Hidden appendix text'));
assert.ok(stripTrailingSpeechText(extracted).includes('Language models help'));

const liveBert = path.join('/tmp/arxiv-bert.html');
if (fs.existsSync(liveBert)) {
  const bertHtml = fs.readFileSync(liveBert, 'utf8');
  const bertSpeech = stripTrailingSpeechText(extractArxivText(stripTrailingHtml(bertHtml)));
  assert.ok(/Introduction/i.test(bertSpeech));
  assert.ok(/Conclusion/i.test(bertSpeech));
  assert.ok(!/Additional Details for BERT/i.test(bertSpeech));
  assert.ok(!/Appendix A/i.test(bertSpeech));
  assert.ok(!/Appendix for/i.test(bertSpeech));
  assert.ok(!/We organize the appendix/i.test(bertSpeech));
}

assert.strictEqual(bodyWordCount(['Title', 'Abstract', 'Hello.']), 3);

console.log('speech skip tests passed');
console.log('sample body words', sampleBody.length, 'of', sample.length);
