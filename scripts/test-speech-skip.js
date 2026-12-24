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
  stripFrontMatterHtml,
  skipFrontMatterWords,
  stripFrontMatterSpeechText,
  stripSpeechText,
  endsSpokenSentence,
  frontMatterRange,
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
  'Academic tools mention search for Abstract, Methods, and References.\nWhen a PDF has no saved notes, the reader should say so.'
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

const sampleFront = skipFrontMatterWords(sample);
assert.strictEqual(sampleFront[0].text, 'Sparse');
assert.ok(sampleFront.some((word) => word.text === 'Abstract'));
assert.ok(!sampleFront.some((word) => word.text === 'Researcher,'));
assert.ok(!sampleFront.some((word) => word.text === 'Scholar'));
assert.ok(sampleFront.some((word) => word.text === 'study'));
const sampleRange = frontMatterRange(sample);
assert.ok(sampleRange);
assert.strictEqual(sample[sampleRange.titleEnd].text, 'A.');
assert.strictEqual(sample[sampleRange.abstractIndex].text, 'Abstract');

const collapsed = sample.map((word) => ({ text: word.text, page: word.page, line: word.page + ':-1' }));
const collapsedRange = frontMatterRange(collapsed);
assert.ok(collapsedRange, 'collapsed line ids still find the author block');
assert.strictEqual(collapsed[collapsedRange.titleEnd].text, 'A.');
assert.ok(!skipFrontMatterWords(collapsed).some((word) => word.text === 'Researcher,'));

const bertLayout = [
  'BERT:', 'Pre-training', 'of', 'Deep', 'Bidirectional', 'Transformers', 'for',
  'Language', 'Understanding',
  'Jacob', 'Devlin', 'Ming-Wei', 'Chang', 'Kenton', 'Lee', 'Kristina', 'Toutanova',
  'Google', 'AI', 'Language',
  'Abstract',
  'We', 'introduce', 'BERT.',
].map((text, index) => {
  const line = index < 7 ? '1:10' : index < 9 ? '1:26' : index < 17 ? '1:68' : index < 20 ? '1:82' : index < 21 ? '1:120' : '1:140';
  return { text, page: '1', line };
});
const bertRange = frontMatterRange(bertLayout);
assert.ok(bertRange);
assert.strictEqual(bertLayout[bertRange.titleEnd].text, 'Jacob');
assert.strictEqual(bertLayout[bertRange.abstractIndex].text, 'Abstract');
assert.ok(skipFrontMatterWords(bertLayout).some((word) => word.text === 'Understanding'));
assert.ok(!skipFrontMatterWords(bertLayout).some((word) => word.text === 'Jacob'));

const bertFront = stripFrontMatterSpeechText(
  [
    'BERT : Pre-training of Deep Bidirectional Transformers for',
    'Language Understanding',
    '',
    'Jacob Devlin',
    'Ming-Wei Chang',
    'Affiliation: Google AI Language',
    'Email: {jacobdevlin}@google.com',
    '',
    'Abstract',
    'We introduce a new language representation model called BERT.',
  ].join('\n')
);
assert.ok(bertFront.includes('Language Understanding'));
assert.ok(bertFront.includes('Abstract'));
assert.ok(bertFront.includes('We introduce'));
assert.ok(!bertFront.includes('Jacob Devlin'));
assert.ok(!bertFront.includes('google.com'));
assert.ok(!bertFront.includes('Google AI Language'));

const bertHtmlFront = stripFrontMatterHtml(
  [
    '<article>',
    '<h1 class="ltx_title ltx_title_document">BERT: Pre-training</h1>',
    '<div class="ltx_authors"><span class="ltx_personname">Jacob Devlin</span>',
    '<span class="ltx_contact ltx_role_email">devlin@google.com</span></div>',
    '<div class="ltx_abstract"><h6>Abstract</h6><p>We introduce BERT.</p></div>',
    '</article>',
  ].join('')
);
assert.ok(bertHtmlFront.includes('BERT: Pre-training'));
assert.ok(bertHtmlFront.includes('We introduce BERT'));
assert.ok(!bertHtmlFront.includes('Jacob Devlin'));

assert.ok(!endsSpokenSentence('A.', 'Researcher,'));
assert.ok(endsSpokenSentence('PDFs.', 'Readers'));
assert.ok(stripSpeechText('Title\nA. Author\nAbstract\nHello.\nReferences\n[1] X').includes('Abstract'));
assert.ok(!stripSpeechText('Title\nA. Author\nAbstract\nHello.\nReferences\n[1] X').includes('A. Author'));

const bertSameLine = [
  'BERT:', 'Pre-training', 'of', 'Deep', 'Bidirectional', 'Transformers', 'for',
  'Language', 'Understanding',
  'Jacob', 'Devlin', 'Ming-Wei', 'Chang', 'Kenton', 'Lee', 'Kristina', 'Toutanova',
  'Abstract', 'We', 'introduce',
].map((text, index) => ({
  text,
  page: '1',
  line: index < 17 ? '1:10' : index < 18 ? '1:40' : '1:50',
}));
const bertSameRange = frontMatterRange(bertSameLine);
assert.ok(bertSameRange);
assert.strictEqual(bertSameLine[bertSameRange.titleEnd].text, 'Jacob');
assert.ok(skipFrontMatterWords(bertSameLine).some((word) => word.text === 'Understanding'));
assert.ok(!skipFrontMatterWords(bertSameLine).some((word) => word.text === 'Jacob'));

const venueLine = ['Sparse', 'Retrieval', 'Proceedings', 'of', 'ACL', '2024', 'Abstract', 'We', 'study'].map((text, index) => ({
  text,
  page: '1',
  line: index < 2 ? '1:1' : index < 6 ? '1:2' : index < 7 ? '1:3' : '1:4',
}));
assert.ok(!skipFrontMatterWords(venueLine).some((word) => word.text === 'Proceedings'));
assert.ok(skipFrontMatterWords(venueLine).some((word) => word.text === 'Abstract'));

const noAbstract = [
  'Paper', 'Title', 'for', 'Science',
  'Jacob', 'Devlin', 'Ming-Wei', 'Chang',
  'Google', 'AI', 'Language',
  'We', 'introduce', 'a', 'model', 'that', 'works.',
].map((text, index) => ({
  text,
  page: '1',
  line: index < 4 ? '1:1' : index < 8 ? '1:2' : index < 11 ? '1:3' : '1:4',
}));
const noAbstractSpoken = skipFrontMatterWords(noAbstract).map((word) => word.text).join(' ');
assert.ok(noAbstractSpoken.startsWith('Paper Title for Science'));
assert.ok(noAbstractSpoken.includes('We introduce'));
assert.ok(!noAbstractSpoken.includes('Jacob'));
assert.ok(!noAbstractSpoken.includes('Google'));

const flatBert = stripSpeechText(
  'BERT : Pre-training of Deep Bidirectional Transformers for Language Understanding Jacob Devlin Ming-Wei Chang Kenton Lee Kristina Toutanova Affiliation: Google AI Language Email: {jacobdevlin}@google.com Abstract We introduce a new language representation model.'
);
assert.ok(flatBert.includes('Language Understanding'));
assert.ok(flatBert.includes('Abstract We introduce'));
assert.ok(!flatBert.includes('Jacob Devlin'));
assert.ok(!flatBert.includes('google.com'));

if (fs.existsSync(liveBert)) {
  const bertHtml = fs.readFileSync(liveBert, 'utf8');
  const spoken = stripSpeechText(extractArxivText(stripFrontMatterHtml(stripTrailingHtml(bertHtml))));
  assert.ok(/BERT/i.test(spoken));
  assert.ok(/Abstract/i.test(spoken));
  assert.ok(/We introduce/i.test(spoken));
  assert.ok(!/Jacob Devlin/i.test(spoken));
  assert.ok(!/google\.com/i.test(spoken));
}

console.log('speech skip tests passed');
console.log('sample body words', sampleBody.length, 'of', sample.length);
