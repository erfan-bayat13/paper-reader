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

  function details() {
    if (global.CitationDetailsView && global.CitationDetailsView.getDetails) {
      return global.CitationDetailsView.getDetails();
    }
    return global.CitationDetails || null;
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

  function placePopup(rect) {
    var card = ensurePopup();
    card.hidden = false;
    var width = card.offsetWidth || 280;
    var height = card.offsetHeight || 120;
    var left = rect.left;
    var top = rect.bottom + 8;
    if (left + width > global.innerWidth - 12) left = Math.max(12, global.innerWidth - width - 12);
    if (left < 12) left = 12;
    if (top + height > global.innerHeight - 12) top = Math.max(12, rect.top - height - 8);
    card.style.left = Math.round(left) + 'px';
    card.style.top = Math.round(top) + 'px';
  }

  function pageWords(pageEl) {
    return Array.prototype.slice.call(pageEl.querySelectorAll('.pdf-word'));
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
            spans[range.index].classList.add('is-citation');
            spans[range.index].setAttribute('data-citation', numbers[0]);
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

  function onClick(event) {
    var mark = event.target.closest && event.target.closest('.pdf-word.is-citation');
    var viewer = viewerEl();
    if (!mark || !viewer || !viewer.contains(mark)) return;
    event.preventDefault();
    event.stopPropagation();
    var number = mark.getAttribute('data-citation');
    if (!number) return;
    showForNumber(number, mark.getBoundingClientRect());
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
      if (event.target.closest && event.target.closest('.citation-popup, .pdf-word.is-citation')) return;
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
    show: function (number, rect) {
      if (!number || !rect) return;
      showForNumber(String(number), rect);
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
