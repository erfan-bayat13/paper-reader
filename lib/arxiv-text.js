'use strict';

function decodeEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, function (_match, code) {
      return String.fromCharCode(Number(code));
    });
}

function headingPlain(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

function extractArxivText(html) {
  var source = String(html || '');
  var article = source.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  var chunk = article ? article[1] : source;
  chunk = chunk
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<math\b[\s\S]*?<\/math>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|section|tr|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(chunk)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function extractArxivHeadings(html) {
  var source = String(html || '');
  var article = source.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  var chunk = article ? article[1] : source;
  chunk = chunk
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<math\b[\s\S]*?<\/math>/gi, ' ');
  var headings = [];
  var pattern = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  var match;
  while ((match = pattern.exec(chunk))) {
    var text = headingPlain(match[2]);
    if (!text) continue;
    headings.push({
      level: Number(match[1]),
      text: text,
    });
  }
  return headings;
}

function parseArxivId(input) {
  var text = String(input || '').trim();
  var match = text.match(/(?:arxiv\.org\/(?:abs|pdf|html)\/)?(\d{4}\.\d{4,5})(?:v\d+)?(?:\.pdf)?/i);
  if (match) return match[1];
  match = text.match(/(?:arxiv\.org\/(?:abs|pdf|html)\/)?([a-z\-]+\/\d{7})(?:v\d+)?(?:\.pdf)?/i);
  return match ? match[1] : '';
}

module.exports = {
  extractArxivText,
  extractArxivHeadings,
  parseArxivId,
};
