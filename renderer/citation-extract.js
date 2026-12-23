/**
 * Extract bibliographic citation details from paper text.
 * Returns fields present in the document. No summaries or commentary.
 */
(function (global) {
  'use strict';

  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var ARXIV_RE = /arXiv:(\d{4}\.\d{4,5}(?:v\d+)?)\s*(?:\[([^\]]+)\])?\s*(\d{1,2}\s+\w+\s+\d{4})?/i;
  var YEAR_RE = /\b((?:19|20)\d{2})\b/;
  var MARKER_RE = /^[∗*†‡§¶\s]+$/;
  var PAGE_NUM_RE = /^\d{1,3}$/;
  var PERMISSION_RE = /permission|reproduce|scholarly works|provided proper attribution/i;

  function splitLines(text) {
    return String(text || '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map(function (line) {
        return line.replace(/\s+/g, ' ').trim();
      });
  }

  function isNoiseLine(line) {
    if (!line) return true;
    if (MARKER_RE.test(line)) return true;
    if (PAGE_NUM_RE.test(line)) return true;
    return false;
  }

  function looksLikeName(line) {
    if (!line || EMAIL_RE.test(line) || isNoiseLine(line)) return false;
    if (line.length > 60) return false;
    if (/abstract|conference|journal|university|research|brain|google|permission|reproduce|scholarly/i.test(line)) {
      return false;
    }
    if (/\.$/.test(line) && !/\b[\p{L}]\.$/u.test(line)) return false;
    var words = line.replace(/[∗*†‡§¶]/g, '').trim().split(/\s+/);
    if (words.length < 2 || words.length > 5) return false;
    return words.every(function (word) {
      return /^[\p{L}][\p{L}.'’-]*$/u.test(word) || /^[\p{L}]\.$/u.test(word);
    });
  }

  function cleanName(line) {
    return line.replace(/[∗*†‡§¶]/g, '').replace(/\s+/g, ' ').trim();
  }

  function joinHyphenated(lines) {
    var out = [];
    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i];
      if (!line) continue;
      if (out.length && /[A-Za-z]-$/.test(out[out.length - 1])) {
        out[out.length - 1] = out[out.length - 1].slice(0, -1) + line;
      } else {
        out.push(line);
      }
    }
    return out;
  }

  function nextContentIndex(lines, start) {
    var i;
    for (i = start; i < lines.length; i += 1) {
      if (lines[i] && !isNoiseLine(lines[i])) return i;
    }
    return -1;
  }

  function findFirstAuthorIndex(lines) {
    var i;
    for (i = 0; i < lines.length; i += 1) {
      if (/^abstract$/i.test(lines[i])) break;
      if (!looksLikeName(lines[i])) continue;
      var next = nextContentIndex(lines, i + 1);
      if (next < 0) continue;
      if (/[,;]/.test(lines[next]) || YEAR_RE.test(lines[next]) || /preprint|arxiv/i.test(lines[next])) {
        continue;
      }
      if (EMAIL_RE.test(lines[next]) || !looksLikeName(lines[next])) {
        return i;
      }
    }
    return -1;
  }

  function extractTitle(lines) {
    var firstAuthor = findFirstAuthorIndex(lines);
    var end = firstAuthor < 0 ? lines.length : firstAuthor;
    var i;
    for (i = 0; i < end; i += 1) {
      if (/^abstract$/i.test(lines[i])) break;
      if (!lines[i] || isNoiseLine(lines[i]) || PERMISSION_RE.test(lines[i])) continue;
      if (lines[i].length >= 8 && lines[i].length <= 180) {
        return lines[i];
      }
    }
    return '';
  }

  function extractAuthors(lines) {
    var authors = [];
    var pending = null;
    var i;
    var start = findFirstAuthorIndex(lines);
    if (start < 0) return authors;
    for (i = start; i < lines.length; i += 1) {
      var line = lines[i];
      if (/^abstract$/i.test(line)) break;
      if (EMAIL_RE.test(line)) {
        if (pending) {
          pending.email = line;
          authors.push(pending);
          pending = null;
        }
        continue;
      }
      if (looksLikeName(line)) {
        if (pending && pending.name) {
          authors.push(pending);
        }
        pending = { name: cleanName(line), affiliation: '', email: '' };
        continue;
      }
      if (pending && line && !isNoiseLine(line) && !pending.affiliation) {
        pending.affiliation = line;
      }
    }
    if (pending && pending.name) {
      authors.push(pending);
    }
    return authors;
  }

  function extractVenue(lines) {
    var i;
    for (i = 0; i < lines.length; i += 1) {
      if (
        /conference|journal|proceedings|transactions|workshop|symposium/i.test(lines[i]) &&
        YEAR_RE.test(lines[i])
      ) {
        return lines[i];
      }
    }
    return '';
  }

  function extractArxiv(text) {
    var match = String(text || '').match(ARXIV_RE);
    if (!match) return null;
    return {
      id: match[1],
      category: match[2] || '',
      date: match[3] || '',
    };
  }

  function extractYear(venue, arxiv) {
    var fromVenue = venue && venue.match(YEAR_RE);
    if (fromVenue) return fromVenue[1];
    if (arxiv && arxiv.date) {
      var fromDate = arxiv.date.match(YEAR_RE);
      if (fromDate) return fromDate[1];
    }
    return '';
  }

  function formatAuthors(authors) {
    return authors
      .map(function (author) {
        return author.name;
      })
      .filter(Boolean)
      .join(', ');
  }

  function formatCitation(details) {
    var parts = [];
    var authors = formatAuthors(details.authors);
    if (authors) parts.push(authors + '.');
    if (details.year) parts.push('(' + details.year + ').');
    if (details.title) parts.push(details.title + '.');
    if (details.venue) parts.push(details.venue);
    if (details.arxiv && details.arxiv.id) {
      parts.push('arXiv:' + details.arxiv.id + '.');
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function extractReferences(fullText) {
    var lines = joinHyphenated(splitLines(fullText));
    var start = -1;
    var i;
    for (i = 0; i < lines.length; i += 1) {
      if (/^references$/i.test(lines[i])) {
        start = i + 1;
        break;
      }
    }
    if (start < 0) return [];

    var refs = [];
    var current = null;
    for (i = start; i < lines.length; i += 1) {
      var line = lines[i];
      if (!line || PAGE_NUM_RE.test(line)) continue;
      if (/^attention visualizations$/i.test(line)) break;
      var numbered = line.match(/^\[(\d+)\]\s*(.*)$/);
      if (numbered) {
        if (current) refs.push(current);
        current = { number: numbered[1], text: numbered[2] || '' };
        continue;
      }
      if (current) {
        current.text = (current.text ? current.text + ' ' : '') + line;
      }
    }
    if (current) refs.push(current);

    return refs
      .map(function (ref) {
        var text = ref.text
          .replace(/\s+/g, ' ')
          .replace(/\s+([,.;:])/g, '$1')
          .trim();
        var parsed = parseReferenceFields(text);
        return {
          number: ref.number,
          text: text,
          title: parsed.title,
          authors: parsed.authors,
          abstract: parsed.abstract,
        };
      })
      .filter(function (ref) {
        return ref.text;
      });
  }

  function parseReferenceFields(text) {
    var source = String(text || '').replace(/\s+/g, ' ').trim();
    var abstract = '';
    var absMatch = source.match(/\bAbstract[:.\s]+(.+)$/i);
    if (absMatch) {
      abstract = absMatch[1].trim();
      source = source.slice(0, absMatch.index).trim();
    }
    var authors = '';
    var title = '';
    var splitAt = firstAuthorBreak(source);
    if (splitAt > 0) {
      authors = source.slice(0, splitAt).replace(/\.$/, '').trim();
      title = source
        .slice(splitAt + 1)
        .replace(/^\s+/, '')
        .split(/\.\s+/)[0]
        .replace(/\.$/, '')
        .trim();
    } else {
      title = source.split(/\.\s+/)[0].replace(/\.$/, '').trim();
    }
    if (!title) title = source;
    return { title: title, authors: authors, abstract: abstract };
  }

  function looksLikeAuthorList(before) {
    if (/,| and /.test(before)) return true;
    var words = String(before || '')
      .replace(/[∗*†‡§¶]/g, '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length < 2 || words.length > 6) return false;
    return words.every(function (word) {
      return /^[\p{Lu}]/u.test(word);
    });
  }

  function firstAuthorBreak(text) {
    var re = /\.\s+/g;
    var match;
    while ((match = re.exec(text))) {
      var before = text.slice(0, match.index);
      var lastWord = (before.split(/\s+/).pop() || '').replace(/[^A-Za-z]/g, '');
      if (/^[A-Z]$/.test(lastWord)) continue;
      if (looksLikeAuthorList(before)) {
        return match.index;
      }
    }
    return -1;
  }

  function extractCitationDetails(pageTexts) {
    var pages = Array.isArray(pageTexts) ? pageTexts : [String(pageTexts || '')];
    var firstPage = pages[0] || '';
    var fullText = pages.join('\n');
    var lines = splitLines(firstPage);
    var authors = extractAuthors(lines);
    if (!authors.length) {
      var byline = '';
      for (var b = 0; b < lines.length; b += 1) {
        if (/^abstract$/i.test(lines[b])) break;
        if (lines[b] && lines[b] !== extractTitle(lines) && (/[,;]/.test(lines[b]) || / - /.test(lines[b]))) {
          byline = lines[b];
          break;
        }
      }
      if (byline) {
        var namePart = byline.split(/\s+-\s+/)[0];
        authors = namePart.split(/,|;| and /).map(function (name) {
          return { name: name.trim(), affiliation: '', email: '' };
        }).filter(function (author) {
          return author.name;
        });
      }
    }
    var venue = extractVenue(splitLines(fullText));
    var arxiv = extractArxiv(fullText);
    var year = extractYear(venue, arxiv);
    if (!year) {
      for (var y = 0; y < lines.length; y += 1) {
        if (/^abstract$/i.test(lines[y])) break;
        var yearMatch = lines[y] && lines[y].match(YEAR_RE);
        if (yearMatch && (/,|;| - |preprint/i.test(lines[y]))) {
          year = yearMatch[1];
          break;
        }
      }
    }
    var details = {
      title: extractTitle(lines),
      authors: authors,
      venue: venue,
      year: year,
      arxiv: arxiv,
      formatted: '',
      references: extractReferences(fullText),
    };
    details.formatted = formatCitation(details);
    return details;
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
