'use strict';

/**
 * Drop trailing non-body material from read-aloud text.
 * Title, abstract, and main sections stay. Appendix, references,
 * bibliography, and similar trailing headings are omitted when the
 * structure makes that clear.
 */

function tokenText(word) {
  if (word && typeof word === 'object') return String(word.text || '');
  return String(word || '');
}

function normalizeToken(word) {
  return tokenText(word).replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
}

function headingAt(words, index) {
  var first = normalizeToken(words[index]).toLowerCase();
  var second = normalizeToken(words[index + 1] || '').toLowerCase();
  if (!first) return null;
  if (first === 'works' && second === 'cited') return { length: 2, kind: 'references' };
  if (first === 'literature' && second === 'cited') return { length: 2, kind: 'references' };
  if (
    (first === 'supplementary' || first === 'supplemental') &&
    (second === 'material' || second === 'materials' || second === 'information' || second === 'appendix')
  ) {
    return { length: 2, kind: 'supplement' };
  }
  if (first === 'references' || first === 'bibliography') return { length: 1, kind: 'references' };
  if (first === 'appendix' || first === 'appendices') return { length: 1, kind: 'appendix' };
  if (first === 'acknowledgements' || first === 'acknowledgments' || first === 'acknowledgment' || first === 'acknowledgement') {
    return { length: 1, kind: 'acknowledgements' };
  }
  if (/^[a-z]$/i.test(first) && second === 'appendix') return { length: 2, kind: 'appendix' };
  if (first === 'appendix' && /^[a-z]$/i.test(second)) return { length: 2, kind: 'appendix' };
  if ((first === 'appendix' || first === 'appendices') && second) return { length: 1, kind: 'appendix' };
  return null;
}

function pageOf(words, index) {
  var word = words[index];
  if (word && typeof word === 'object' && word.page != null && word.page !== '') {
    return String(word.page);
  }
  return '';
}

function isLowerContinuation(word) {
  var text = tokenText(word);
  if (!text) return false;
  if (/^\[/.test(text)) return false;
  return /^[a-z]/.test(text);
}

function previousEndsUnit(words, index) {
  if (index <= 0) return false;
  var prev = tokenText(words[index - 1]);
  var prevNorm = normalizeToken(prev);
  if (/[.!?]["')\]]?$/.test(prev)) return true;
  if (/^\d+(\.\d+)*$/.test(prevNorm)) return true;
  if (/^[A-Z]$/.test(prevNorm)) return true;
  return false;
}

function startsNewPage(words, index) {
  if (index <= 0) return false;
  var page = pageOf(words, index);
  var prevPage = pageOf(words, index - 1);
  return Boolean(page && prevPage && page !== prevPage);
}

function isTrailingHeading(words, index, heading) {
  if (!heading || index <= 0) return false;
  var next = words[index + heading.length];
  if (isLowerContinuation(next)) return false;
  if (previousEndsUnit(words, index) || startsNewPage(words, index)) return true;
  var prev = normalizeToken(words[index - 1]).toLowerCase();
  if (prev === 'conclusion' || prev === 'conclusions' || prev === 'discussion') return true;
  return false;
}

function bodyWordCount(words) {
  var list = words || [];
  if (!list.length) return 0;
  var minIndex = Math.min(8, Math.max(1, list.length - 1));
  for (var i = minIndex; i < list.length; i += 1) {
    var heading = headingAt(list, i);
    if (heading && isTrailingHeading(list, i, heading)) return i;
  }
  return list.length;
}

function skipTrailingWords(words) {
  var list = words || [];
  return list.slice(0, bodyWordCount(list));
}

function stripTrailingSpeechText(text) {
  var source = String(text || '');
  if (!source.trim()) return '';
  var lines = source.split(/\n/);
  var kept = [];
  var seenBody = false;
  for (var i = 0; i < lines.length; i += 1) {
    var line = lines[i];
    var words = line.trim().split(/\s+/).filter(Boolean);
    if (words.length) seenBody = true;
    if (seenBody && words.length) {
      var heading = headingAt(words, 0);
      if (heading) {
        var next = words[heading.length];
        var headingLine =
          heading.kind === 'appendix' ||
          heading.kind === 'acknowledgements' ||
          words.length <= 12 ||
          !isLowerContinuation(next);
        if (headingLine) return kept.join('\n').trim();
      }
    }
    kept.push(line);
  }
  var joined = kept.join('\n');
  var flat = joined.split(/\s+/).filter(Boolean);
  var count = bodyWordCount(flat);
  if (count < flat.length) {
    return flat.slice(0, count).join(' ');
  }
  return joined.trim();
}

function findMatchingSectionEnd(html, openEnd) {
  var depth = 1;
  var tag = /<\/?section\b[^>]*>/gi;
  tag.lastIndex = openEnd;
  var match;
  while ((match = tag.exec(html))) {
    if (match[0].charAt(1) === '/') depth -= 1;
    else depth += 1;
    if (depth === 0) return match.index + match[0].length;
  }
  return -1;
}

function removeClassSections(html, classToken) {
  var source = String(html || '');
  var open = new RegExp(
    '<section\\b[^>]*class=(["\'])[^"\']*\\b' + classToken + '\\b[^"\']*\\1[^>]*>',
    'i'
  );
  while (true) {
    var match = open.exec(source);
    if (!match) break;
    var end = findMatchingSectionEnd(source, match.index + match[0].length);
    if (end < 0) {
      source = source.slice(0, match.index);
      break;
    }
    source = source.slice(0, match.index) + source.slice(end);
    open.lastIndex = 0;
  }
  return source;
}

function headingPlain(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function removeAcknowledgementSections(html) {
  var source = String(html || '');
  var heading = /<h[1-6]\b[^>]*>[\s\S]*?<\/h[1-6]>/gi;
  var match;
  while ((match = heading.exec(source))) {
    var title = headingPlain(match[0]).toLowerCase();
    if (!/^acknowledg(e)?ments?$/.test(title)) continue;
    var before = source.slice(0, match.index);
    var sectionOpen = before.toLowerCase().lastIndexOf('<section');
    if (sectionOpen < 0) {
      source = source.slice(0, match.index);
      break;
    }
    var openEnd = source.indexOf('>', sectionOpen);
    var end = findMatchingSectionEnd(source, openEnd + 1);
    if (end < 0) {
      source = source.slice(0, match.index);
      break;
    }
    source = source.slice(0, sectionOpen) + source.slice(end);
    heading.lastIndex = 0;
  }
  return source;
}

function stripTrailingHtml(html) {
  var source = String(html || '');
  source = removeClassSections(source, 'ltx_appendix');
  source = removeClassSections(source, 'ltx_bibliography');
  source = removeAcknowledgementSections(source);
  return source;
}

var api = {
  bodyWordCount: bodyWordCount,
  skipTrailingWords: skipTrailingWords,
  stripTrailingSpeechText: stripTrailingSpeechText,
  stripTrailingHtml: stripTrailingHtml,
};

if (typeof module === 'object' && module.exports) {
  module.exports = api;
}
if (typeof window !== 'undefined') {
  window.SpeechSkip = api;
}
