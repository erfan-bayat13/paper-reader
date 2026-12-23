/**
 * Click an in-text reference such as [12] to show a small citation card.
 * Uses the open paper's reference list. No citation rail.
 */
(function (global) {
  'use strict';

  var CITE_RE = /\[\s*(\d+(?:\s*,\s*\d+)*)\s*\]/g;
  var popup = null;

  function doc() {
    return global.document;
  }

  function viewerEl() {
    return doc() && doc().getElementById('pdf-viewer');
  }

  function currentPaperId() {
    if (global.PdfViewer && typeof global.PdfViewer.currentPaperId === 'function') {
      return global.PdfViewer.currentPaperId() || '';
    }
    return '';
  }

  function details() {
    var info = null;
    if (global.CitationDetailsView && global.CitationDetailsView.getDetails) {
      info = global.CitationDetailsView.getDetails();
    } else {
      info = global.CitationDetails || null;
    }
    var paperId = currentPaperId();
    if (info && info.paperId && paperId && info.paperId !== paperId) return null;
    return info;
  }

  function findReference(number) {
    var info = details();
    var refs = (info && info.references) || [];
    for (var i = 0; i < refs.length; i += 1) {
      if (String(refs[i].number) === String(number)) return refs[i];
    }
    return null;
  }

  function ensurePopup() {
    if (popup && popup.isConnected) return popup;
    popup = doc().createElement('aside');
    popup.className = 'citation-popup';
    popup.hidden = true;
    popup.setAttribute('role', 'dialog');
    popup.setAttribute('aria-label', 'Citation');
    doc().body.appendChild(popup);
    return popup;
  }

  function hidePopup() {
    if (popup) popup.hidden = true;
  }

  function fillPopup(number, ref) {
    var card = ensurePopup();
    while (card.firstChild) card.removeChild(card.firstChild);
    var kicker = doc().createElement('p');
    kicker.className = 'citation-popup-kicker';
    kicker.textContent = '[' + number + ']';
    card.appendChild(kicker);
    if (!ref) {
      var empty = doc().createElement('p');
      empty.className = 'citation-popup-empty';
      empty.textContent = 'This reference is not in the paper list.';
      card.appendChild(empty);
      return;
    }
    var parsed =
      global.CitationExtract && global.CitationExtract.parseReferenceFields
        ? global.CitationExtract.parseReferenceFields(ref.text)
        : {};
    var title = ref.title || parsed.title || ref.text;
    var authors = ref.authors || parsed.authors || '';
    var abstract = ref.abstract || parsed.abstract || '';
    if (title) {
      var heading = doc().createElement('h3');
      heading.className = 'citation-popup-title';
      heading.textContent = title;
      card.appendChild(heading);
    }
    if (authors) {
      var byline = doc().createElement('p');
      byline.className = 'citation-popup-authors';
      byline.textContent = authors;
      card.appendChild(byline);
    }
    if (abstract) {
      var abs = doc().createElement('p');
      abs.className = 'citation-popup-abstract';
      abs.textContent = abstract;
      card.appendChild(abs);
    } else if (!title && ref.text) {
      var raw = doc().createElement('p');
      raw.className = 'citation-popup-empty';
      raw.textContent = ref.text;
      card.appendChild(raw);
    }
  }

  function rectsOverlap(a, b) {
    return a.left < b.right + 4 && a.right > b.left - 4 && a.top < b.bottom + 4 && a.bottom > b.top - 4;
  }

  function clampPlace(left, top, width, height) {
    if (left + width > global.innerWidth - 12) left = Math.max(12, global.innerWidth - width - 12);
    if (left < 12) left = 12;
    if (top + height > global.innerHeight - 12) top = Math.max(12, global.innerHeight - height - 12);
    if (top < 12) top = 12;
    return { left: left, top: top };
  }

  function avoidPopup(left, top, width, height, selector) {
    var other = doc().querySelector(selector);
    if (!other || other.hidden) return clampPlace(left, top, width, height);
    var obstacle = other.getBoundingClientRect();
    var box = { left: left, top: top, right: left + width, bottom: top + height };
    if (!rectsOverlap(box, obstacle)) return clampPlace(left, top, width, height);
    var candidates = [
      { left: obstacle.right + 8, top: top },
      { left: obstacle.left - width - 8, top: top },
      { left: left, top: obstacle.bottom + 8 },
      { left: left, top: obstacle.top - height - 8 },
      { left: obstacle.right + 8, top: obstacle.top },
      { left: obstacle.left, top: obstacle.bottom + 8 },
    ];
    for (var i = 0; i < candidates.length; i += 1) {
      var placed = clampPlace(candidates[i].left, candidates[i].top, width, height);
      var next = {
        left: placed.left,
        top: placed.top,
        right: placed.left + width,
        bottom: placed.top + height,
      };
      if (!rectsOverlap(next, obstacle)) return placed;
    }
    return clampPlace(obstacle.left, obstacle.bottom + 8, width, height);
  }

  function placePopup(rect) {
    var card = ensurePopup();
    card.hidden = false;
    var width = card.offsetWidth || 280;
    var height = card.offsetHeight || 120;
    var left = rect.left;
    var top = rect.bottom + 8;
    if (top + height > global.innerHeight - 12) top = Math.max(12, rect.top - height - 8);
    var placed = avoidPopup(left, top, width, height, '.link-preview');
    card.style.left = Math.round(placed.left) + 'px';
    card.style.top = Math.round(placed.top) + 'px';
  }

  function pageWords(pageEl) {
    return Array.prototype.slice.call(pageEl.querySelectorAll('.pdf-word'));
  }

  function citationGroups(pageEl) {
    var spans = pageWords(pageEl);
    var groups = [];
    var current = null;
    spans.forEach(function (span) {
      if (span.classList.contains('is-citation')) {
        if (!current) current = [];
        current.push(span);
      } else if (current) {
        groups.push(current);
        current = null;
      }
    });
    if (current) groups.push(current);
    return groups;
  }

  function numberHits(group) {
    var hits = [];
    group.forEach(function (span) {
      var text = span.textContent || '';
      var rect = span.getBoundingClientRect();
      var re = /\d+/g;
      var match;
      while ((match = re.exec(text))) {
        var start = match.index / Math.max(text.length, 1);
        var end = (match.index + match[0].length) / Math.max(text.length, 1);
        hits.push({
          number: match[0],
          left: rect.left + rect.width * start,
          right: rect.left + rect.width * end,
          top: rect.top,
          bottom: rect.bottom,
        });
      }
    });
    return hits;
  }

  function numberAt(pageEl, clientX, clientY) {
    if (!pageEl) return '';
    if (!pageEl.querySelector('.pdf-word.is-citation')) markCitations();
    var groups = citationGroups(pageEl);
    var best = null;
    var bestDistance = Infinity;
    for (var g = 0; g < groups.length; g += 1) {
      var hits = numberHits(groups[g]);
      for (var i = 0; i < hits.length; i += 1) {
        var hit = hits[i];
        if (clientY < hit.top - 4 || clientY > hit.bottom + 4) continue;
        var distance = 0;
        if (clientX < hit.left) distance = hit.left - clientX;
        else if (clientX > hit.right) distance = clientX - hit.right;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = hit.number;
        }
      }
    }
    if (best && bestDistance <= 18) return best;
    return '';
  }

  function markCitations() {
    var viewer = viewerEl();
    if (!viewer) return;
    var pages = viewer.querySelectorAll('.pdf-page');
    for (var p = 0; p < pages.length; p += 1) {
      var spans = pageWords(pages[p]);
      spans.forEach(function (span) {
        span.classList.remove('is-citation');
        span.removeAttribute('data-citation');
      });
      var joined = '';
      var ranges = [];
      spans.forEach(function (span, index) {
        var start = joined.length;
        joined += span.textContent || '';
        ranges.push({ start: start, end: joined.length, index: index });
        joined += ' ';
      });
      var match;
      CITE_RE.lastIndex = 0;
      while ((match = CITE_RE.exec(joined))) {
        var from = match.index;
        var to = match.index + match[0].length;
        var numbers = match[1].split(/\s*,\s*/);
        ranges.forEach(function (range) {
          if (range.start < to && from < range.end) {
            var span = spans[range.index];
            var local = (span.textContent || '').match(/\d+/);
            span.classList.add('is-citation');
            span.setAttribute('data-citation', local ? local[0] : numbers[0]);
          }
        });
      }
    }
  }

  function showForNumber(number, rect) {
    var ready = Promise.resolve(details());
    if (!details() && global.CitationDetailsView && global.CitationDetailsView.refresh) {
      ready = global.CitationDetailsView.refresh();
    }
    ready.then(function () {
      fillPopup(number, findReference(number));
      placePopup(rect);
    });
  }

  function pageForPoint(clientX, clientY) {
    var viewer = viewerEl();
    if (!viewer) return null;
    var pages = viewer.querySelectorAll('.pdf-page');
    for (var i = 0; i < pages.length; i += 1) {
      var rect = pages[i].getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return pages[i];
      }
    }
    return null;
  }

  function onClick(event) {
    var viewer = viewerEl();
    if (!viewer || !viewer.contains(event.target)) return;
    var mark = event.target.closest && event.target.closest('.pdf-word.is-citation');
    var citeLink = event.target.closest && event.target.closest('.pdf-link-cite');
    if (!mark && !citeLink) return;
    var page = (mark || citeLink).closest('.pdf-page') || pageForPoint(event.clientX, event.clientY);
    var number = numberAt(page, event.clientX, event.clientY);
    if (!number && mark) number = mark.getAttribute('data-citation');
    if (!number) return;
    event.preventDefault();
    event.stopPropagation();
    var anchor = mark || citeLink;
    showForNumber(number, anchor.getBoundingClientRect());
  }

  function bind() {
    var viewer = viewerEl();
    if (!viewer || viewer.getAttribute('data-citation-card-bound') === 'true') return;
    viewer.setAttribute('data-citation-card-bound', 'true');
    viewer.addEventListener('click', onClick);
    viewer.addEventListener('pdf-viewer:documentloaded', function () {
      hidePopup();
      markCitations();
    });
    doc().addEventListener('mousedown', function (event) {
      if (!popup || popup.hidden) return;
      if (event.target.closest && event.target.closest('.citation-popup, .pdf-word.is-citation, .pdf-link-cite')) return;
      hidePopup();
    });
    doc().addEventListener('keydown', function (event) {
      if (event.key === 'Escape') hidePopup();
    });
  }

  function mount() {
    if (!doc()) return;
    ensurePopup();
    bind();
    markCitations();
  }

  global.CitationCard = {
    mount: mount,
    hide: hidePopup,
    numberAt: numberAt,
    show: function (number, rect) {
      if (!number || !rect) return;
      showForNumber(String(number), rect);
    },
    showAt: function (clientX, clientY, rect) {
      var page = pageForPoint(clientX, clientY);
      var number = numberAt(page, clientX, clientY);
      if (!number || !rect) return false;
      showForNumber(number, rect);
      return true;
    },
  };

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', mount);
    } else {
      mount();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
