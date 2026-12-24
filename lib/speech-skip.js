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

function removeClassBlocks(html, tagName, classToken) {
  var source = String(html || '');
  var open = new RegExp(
    '<' + tagName + '\\b[^>]*class=(["\'])[^"\']*\\b' + classToken + '\\b[^"\']*\\1[^>]*>',
    'i'
  );
  while (true) {
    var match = open.exec(source);
    if (!match) break;
    var end = findMatchingTagEnd(source, tagName, match.index + match[0].length);
    if (end < 0) {
      source = source.slice(0, match.index);
      break;
    }
    source = source.slice(0, match.index) + source.slice(end);
    open.lastIndex = 0;
  }
  return source;
}

function findMatchingTagEnd(html, tagName, openEnd) {
  var depth = 1;
  var tag = new RegExp('</?' + tagName + '\\b[^>]*>', 'gi');
  tag.lastIndex = openEnd;
  var match;
  while ((match = tag.exec(html))) {
    if (match[0].charAt(1) === '/') depth -= 1;
    else depth += 1;
    if (depth === 0) return match.index + match[0].length;
  }
  return -1;
}

function stripFrontMatterHtml(html) {
  var source = String(html || '');
  source = removeClassBlocks(source, 'div', 'ltx_authors');
  source = removeClassBlocks(source, 'div', 'ltx_author_notes');
  source = source.replace(/<span\b[^>]*class=(["'])[^"']*\bltx_role_affiliation\b[^"']*\1[^>]*>[\s\S]*?<\/span>/gi, ' ');
  source = source.replace(/<span\b[^>]*class=(["'])[^"']*\bltx_role_email\b[^"']*\1[^>]*>[\s\S]*?<\/span>/gi, ' ');
  return source;
}

function isAbstractHeading(word) {
  return normalizeToken(word).toLowerCase() === 'abstract';
}

function findAbstractIndex(words, maxScan) {
  var list = words || [];
  var limit = Math.min(list.length, maxScan || 250);
  for (var i = 0; i < limit; i += 1) {
    if (isAbstractHeading(list[i])) return i;
  }
  return -1;
}

function lineKey(word) {
  if (word && typeof word === 'object' && word.line) return String(word.line);
  return '';
}

function lineWords(words, start, end) {
  var key = lineKey(words[start]);
  var line = [];
  var index = start;
  while (index < end && (!key || lineKey(words[index]) === key)) {
    line.push(words[index]);
    index += 1;
    if (!key) break;
  }
  return { words: line, next: key ? index : start + 1 };
}

function looksLikeAuthorLine(words) {
  var texts = (words || []).map(tokenText);
  if (!texts.length) return false;
  var joined = texts.join(' ');
  if (/@/.test(joined)) return true;
  if (/\b(affiliation|email|university|institute|department|college|laboratory|correspondence)\b/i.test(joined)) {
    return true;
  }
  if (texts.some(function (text) { return /^[A-Z]\.$/.test(text); })) return true;
  var names = texts.filter(function (text) {
    return /^[A-Z][A-Za-z\-']+,?$/.test(text);
  });
  var lower = texts.filter(function (text) {
    return text === text.toLowerCase() && /[a-z]/.test(text);
  });
  if (/,/.test(joined) && names.length >= 2) return true;
  if (names.length >= 3 && lower.length === 0) return true;
  return false;
}

function startsAuthorBlock(list, index, abstractIndex) {
  var text = tokenText(list[index]);
  if (/^[A-Z]\.$/.test(text) || /@/.test(text)) return true;
  if (/^(affiliation|email|university|institute|department|college|laboratory)$/i.test(normalizeToken(text))) {
    return true;
  }
  if (/,$/.test(text) && /^[A-Z]/.test(text)) return true;
  if (index > 0) {
    var prev = tokenText(list[index - 1]);
    if (prev === prev.toLowerCase() && /[a-z]/.test(prev)) return false;
  }
  var run = 0;
  for (var i = index; i < abstractIndex; i += 1) {
    var item = tokenText(list[i]);
    if (item === item.toLowerCase() && /[a-z]/.test(item)) break;
    if (/^[A-Z][A-Za-z\-']+,?$/.test(item)) run += 1;
    else break;
  }
  return run >= 4;
}

function distinctLineCount(words, end) {
  var seen = {};
  var count = 0;
  for (var i = 0; i < end; i += 1) {
    var key = lineKey(words[i]);
    if (!key || seen[key]) continue;
    seen[key] = true;
    count += 1;
  }
  return count;
}

function endsOpenTitle(line) {
  var last = tokenText((line || [])[(line || []).length - 1] || '');
  if (/[-–:,]$/.test(last)) return true;
  var norm = normalizeToken(last);
  return Boolean(norm && norm === norm.toLowerCase() && /[a-z]/.test(norm));
}

function hasAuthorCue(words) {
  var texts = (words || []).map(tokenText);
  var joined = texts.join(' ');
  if (/@/.test(joined)) return true;
  if (/\b(affiliation|email|university|institute|department|college|laboratory|correspondence)\b/i.test(joined)) {
    return true;
  }
  return texts.some(function (text) {
    return /^[A-Z]\.$/.test(text);
  });
}

function authorScanIndex(list, abstractIndex) {
  for (var i = 1; i < abstractIndex; i += 1) {
    if (startsAuthorBlock(list, i, abstractIndex)) return i;
  }
  return abstractIndex;
}

function titleEndIndex(words, abstractIndex) {
  var list = words || [];
  if (abstractIndex <= 0) return 0;
  // A collapsed line id (every word sharing one offset) cannot separate the title
  // from the author block. Fall back to the first author signal.
  if (!lineKey(list[0]) || distinctLineCount(list, abstractIndex) <= 1) {
    return authorScanIndex(list, abstractIndex);
  }
  var index = 0;
  var sawTitle = false;
  var previous = null;
  while (index < abstractIndex) {
    var line = lineWords(list, index, abstractIndex);
    if (sawTitle) {
      var continued = previous && endsOpenTitle(previous) && !hasAuthorCue(line.words);
      if (!continued && looksLikeAuthorLine(line.words)) break;
      if (!continued && !looksLikeAuthorLine(line.words)) {
        var lower = line.words.some(function (word) {
          var text = tokenText(word);
          return text === text.toLowerCase() && /[a-z]/.test(text);
        });
        if (!lower) break;
      }
    }
    sawTitle = true;
    previous = line.words;
    index = line.next;
  }
  if (index >= abstractIndex) return authorScanIndex(list, abstractIndex);
  return index;
}

function frontMatterRange(words) {
  var abstractIndex = findAbstractIndex(words);
  if (abstractIndex <= 0) return null;
  var titleEnd = titleEndIndex(words, abstractIndex);
  if (titleEnd >= abstractIndex) return null;
  return { titleEnd: titleEnd, abstractIndex: abstractIndex };
}

function skipFrontMatterWords(words) {
  var list = words || [];
  var range = frontMatterRange(list);
  if (!range) return list.slice();
  return list.slice(0, range.titleEnd).concat(list.slice(range.abstractIndex));
}

function stripFrontMatterSpeechText(text) {
  var source = String(text || '');
  if (!source.trim()) return '';
  var lines = source.split(/\n/);
  var abstractLine = -1;
  for (var i = 0; i < lines.length && i < 80; i += 1) {
    var heading = lines[i].trim().split(/\s+/).filter(Boolean);
    if (heading.length && heading.length <= 3 && isAbstractHeading(heading[0])) {
      abstractLine = i;
      break;
    }
  }
  if (abstractLine <= 0) {
    var flat = source.split(/\s+/).filter(Boolean);
    var skipped = skipFrontMatterWords(flat);
    return skipped.join(' ');
  }
  var titleLines = [];
  var sawTitle = false;
  var previous = null;
  for (var lineIndex = 0; lineIndex < abstractLine; lineIndex += 1) {
    var words = lines[lineIndex].trim().split(/\s+/).filter(Boolean);
    if (!words.length) {
      if (sawTitle) break;
      continue;
    }
    if (sawTitle) {
      var continued = previous && endsOpenTitle(previous) && !hasAuthorCue(words);
      var lower = words.some(function (word) {
        return word === word.toLowerCase() && /[a-z]/.test(word);
      });
      if (!continued && (looksLikeAuthorLine(words) || !lower)) break;
    }
    titleLines.push(lines[lineIndex]);
    previous = words;
    sawTitle = true;
  }
  return titleLines.concat(lines.slice(abstractLine)).join('\n').trim();
}

function endsSpokenSentence(text, nextText) {
  var value = String(text || '');
  if (!/[.!?]["')\]]?$/.test(value)) return false;
  if (/^[A-Z]\.$/.test(value)) return false;
  if (/^(Dr|Mr|Mrs|Ms|Prof|Sr|Jr|vs|etc|al|Fig|Eq|No|St)\.$/i.test(value)) return false;
  if (nextText && /^[a-z]/.test(String(nextText))) return false;
  return true;
}

function stripSpeechText(text) {
  return stripFrontMatterSpeechText(stripTrailingSpeechText(text));
}

var api = {
  bodyWordCount: bodyWordCount,
  skipTrailingWords: skipTrailingWords,
  stripTrailingSpeechText: stripTrailingSpeechText,
  stripTrailingHtml: stripTrailingHtml,
  stripFrontMatterHtml: stripFrontMatterHtml,
  findAbstractIndex: findAbstractIndex,
  titleEndIndex: titleEndIndex,
  frontMatterRange: frontMatterRange,
  skipFrontMatterWords: skipFrontMatterWords,
  stripFrontMatterSpeechText: stripFrontMatterSpeechText,
  stripSpeechText: stripSpeechText,
  endsSpokenSentence: endsSpokenSentence,
};

if (typeof module === 'object' && module.exports) {
  module.exports = api;
}
if (typeof window !== 'undefined') {
  window.SpeechSkip = api;
}
