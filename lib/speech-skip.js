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

function isAbstractToken(word) {
  return normalizeToken(word).toLowerCase() === 'abstract';
}

function lineKey(word) {
  if (word && typeof word === 'object' && word.line) return String(word.line);
  return '';
}

function isAbstractHeading(words, index) {
  var list = words || [];
  if (!isAbstractToken(list[index])) return false;
  var raw = tokenText(list[index]);
  if (!raw) return false;
  if (raw.charAt(0) !== 'A' && raw.toUpperCase() !== raw) return false;
  var key = lineKey(list[index]);
  var linesUseful = key && distinctLineCount(list, Math.min(list.length, index + 8)) > 1;
  if (linesUseful) {
    var startOfLine = index === 0 || lineKey(list[index - 1]) !== key;
    if (!startOfLine) return false;
    var line = lineWords(list, index, list.length);
    return line.words.length <= 3;
  }
  if (index > 0 && /^[a-z]+$/.test(tokenText(list[index - 1]))) return false;
  return true;
}

function findAbstractIndex(words, maxScan) {
  var list = words || [];
  var limit = Math.min(list.length, maxScan || 800);
  for (var i = 0; i < limit; i += 1) {
    if (isAbstractHeading(list, i)) return i;
  }
  return -1;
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

function isLowerWord(text) {
  var value = String(text || '');
  return value === value.toLowerCase() && /[a-z]/.test(value);
}

function isNameToken(text) {
  var value = String(text || '');
  if (/^[A-Z]\.$/.test(value)) return true;
  return /^[A-Z][A-Za-z'’\-]+,?$/.test(value);
}

function isFrontMatterWord(text) {
  var norm = normalizeToken(text).toLowerCase();
  return /^(affiliation|email|university|institute|department|college|laboratory|correspondence|faculty|proceedings|preprint|conference|workshop|symposium|journal)$/.test(norm);
}

function nameRunLength(words, start, end) {
  var run = 0;
  for (var i = start; i < end; i += 1) {
    if (!isNameToken(tokenText(words[i]))) break;
    run += 1;
  }
  return run;
}

function sawLowerBefore(words, index) {
  for (var i = 0; i < index; i += 1) {
    if (isLowerWord(tokenText(words[i]))) return true;
  }
  return false;
}

function hardFrontMatterAt(words, index) {
  var text = tokenText(words[index]);
  if (/^[A-Z]\.$/.test(text) || /@/.test(text) || isFrontMatterWord(text)) return true;
  if (/,$/.test(text) && /^[A-Z]/.test(text)) return true;
  return false;
}

function hyphenAuthorStart(words, index, stop) {
  var hyphen = -1;
  for (var i = index; i < stop; i += 1) {
    var text = tokenText(words[i]);
    if (isLowerWord(text) && i > index) break;
    if (/-/.test(text) && isNameToken(text)) {
      hyphen = i;
      break;
    }
  }
  if (hyphen < 0) return -1;
  var start = hyphen;
  var walked = 0;
  while (start > index && walked < 2 && isNameToken(tokenText(words[start - 1]))) {
    start -= 1;
    walked += 1;
  }
  return start;
}

function startsFrontMatterAt(words, index, stop) {
  var list = words || [];
  if (index <= 0 || index >= stop) return false;
  if (hardFrontMatterAt(list, index)) return true;
  if (!sawLowerBefore(list, index)) return false;
  var authorStart = hyphenAuthorStart(list, index, stop);
  return authorStart === index && nameRunLength(list, index, stop) >= 4;
}

function lineLooksLikeFrontMatter(words) {
  var texts = (words || []).map(tokenText);
  if (!texts.length) return false;
  var joined = texts.join(' ');
  if (/@/.test(joined)) return true;
  if (texts.some(function (text) { return /^[A-Z]\.$/.test(text) || isFrontMatterWord(text); })) return true;
  var lower = texts.filter(isLowerWord);
  var names = texts.filter(isNameToken);
  if (/,/.test(joined) && names.length >= 2) return true;
  if (names.length >= 3 && lower.length === 0) return true;
  return false;
}

function frontMatterCut(line, options) {
  var words = line || [];
  var continued = options && options.continued;
  if (!words.length) return 0;
  if (lineLooksLikeFrontMatter(words) && !(continued && words.length <= 3 && !words.some(function (word) {
    var text = tokenText(word);
    return /^[A-Z]\.$/.test(text) || /@/.test(text) || isFrontMatterWord(text) || /,$/.test(text);
  }))) {
    if (!(continued && words.length <= 3)) return 0;
  }
  for (var i = 1; i < words.length; i += 1) {
    if (startsFrontMatterAt(words, i, words.length)) return i;
  }
  if (continued && words.length > 3 && words.every(function (word) { return isNameToken(tokenText(word)); })) {
    for (var split = 1; split <= 3 && split < words.length; split += 1) {
      if (nameRunLength(words, split, words.length) >= 4) return split;
    }
    return 0;
  }
  return words.length;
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

function collapsedTitleEnd(list, stop) {
  for (var i = 1; i < stop; i += 1) {
    if (startsFrontMatterAt(list, i, stop)) return i;
  }
  return stop;
}

function titleEndIndex(words, stopIndex) {
  var list = words || [];
  var stop = stopIndex > 0 ? Math.min(stopIndex, list.length) : 0;
  if (stop <= 0) return 0;
  if (!lineKey(list[0]) || distinctLineCount(list, stop) <= 1) {
    return collapsedTitleEnd(list, stop);
  }
  var index = 0;
  var previous = null;
  var sawTitle = false;
  while (index < stop) {
    var line = lineWords(list, index, stop);
    var continued = Boolean(sawTitle && previous && endsOpenTitle(previous));
    if (sawTitle && !continued && lineLooksLikeFrontMatter(line.words)) break;
    if (sawTitle && !continued) {
      var lower = line.words.some(function (word) { return isLowerWord(tokenText(word)); });
      if (!lower) break;
    }
    var cut = frontMatterCut(line.words, { continued: continued || !sawTitle });
    if (cut < line.words.length) return index + cut;
    if (!sawTitle && cut === 0) return Math.min(stop, index + 1);
    sawTitle = true;
    previous = line.words.slice(0, cut);
    index = line.next;
  }
  if (index >= stop) return collapsedTitleEnd(list, stop);
  return index;
}

function firstFrontMatterIndex(list, stop) {
  for (var i = 1; i < stop; i += 1) {
    if (startsFrontMatterAt(list, i, stop) || lineLooksLikeFrontMatter(lineWords(list, i, stop).words)) {
      var key = lineKey(list[i]);
      if (!key || i === 0 || lineKey(list[i - 1]) !== key) return i;
    }
  }
  return stop;
}

function looksLikeBodyStart(list, index) {
  if (isAbstractHeading(list, index)) return true;
  var text = tokenText(list[index]);
  if (/^\d+(\.\d+)*$/.test(normalizeToken(text))) return true;
  if (!text || isLowerWord(text) || hardFrontMatterAt(list, index) || /@/.test(text)) return false;
  var next = tokenText(list[index + 1] || '');
  return /^[A-Z]/.test(text) && isLowerWord(next);
}

function frontMatterResumeIndex(list, titleEnd) {
  var limit = Math.min(list.length, titleEnd + 80);
  var linesUseful = lineKey(list[0]) && distinctLineCount(list, limit) > 1;
  if (!linesUseful) {
    var skipped = false;
    for (var i = titleEnd; i < limit; i += 1) {
      if (skipped && looksLikeBodyStart(list, i)) return i;
      if (hardFrontMatterAt(list, i) || startsFrontMatterAt(list, i, limit) || isNameToken(tokenText(list[i])) || /@/.test(tokenText(list[i]))) {
        skipped = true;
        continue;
      }
      if (!skipped) return titleEnd;
    }
    return skipped ? limit : titleEnd;
  }
  var index = titleEnd;
  var sawFront = false;
  while (index < limit) {
    var line = lineWords(list, index, limit);
    if (!line.words.length) {
      index = line.next;
      continue;
    }
    if (lineLooksLikeFrontMatter(line.words) || startsFrontMatterAt(list, index, limit)) {
      sawFront = true;
      index = line.next;
      continue;
    }
    var lower = line.words.filter(function (word) { return isLowerWord(tokenText(word)); }).length;
    if (sawFront && (lower >= 2 || looksLikeBodyStart(list, index))) return index;
    if (!sawFront) return titleEnd;
    index = line.next;
  }
  return sawFront ? index : titleEnd;
}

function frontMatterRange(words) {
  var list = words || [];
  var abstractIndex = findAbstractIndex(list);
  if (abstractIndex > 0) {
    var titleEnd = titleEndIndex(list, abstractIndex);
    if (titleEnd <= 0 || titleEnd >= abstractIndex) titleEnd = firstFrontMatterIndex(list, abstractIndex);
    if (titleEnd <= 0 || titleEnd >= abstractIndex) return null;
    return { titleEnd: titleEnd, abstractIndex: abstractIndex };
  }
  var openEnd = titleEndIndex(list, Math.min(list.length, 160));
  var resume = frontMatterResumeIndex(list, openEnd);
  if (openEnd > 0 && resume > openEnd) return { titleEnd: openEnd, abstractIndex: resume };
  return null;
}

function skipFrontMatterWords(words) {
  var list = words || [];
  var range = frontMatterRange(list);
  if (!range) return list.slice();
  return list.slice(0, range.titleEnd).concat(list.slice(range.abstractIndex));
}

function wordsFromSpeechLines(text) {
  var lines = String(text || '').split(/\n/);
  var words = [];
  for (var i = 0; i < lines.length; i += 1) {
    var parts = lines[i].trim().split(/\s+/).filter(Boolean);
    for (var p = 0; p < parts.length; p += 1) {
      words.push({ text: parts[p], page: '1', line: 't:' + i });
    }
  }
  return words;
}

function stripFrontMatterSpeechText(text) {
  var source = String(text || '');
  if (!source.trim()) return '';
  var words = wordsFromSpeechLines(source);
  if (!words.length) words = source.split(/\s+/).filter(Boolean).map(function (part) { return { text: part }; });
  return skipFrontMatterWords(words).map(tokenText).join(' ');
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
