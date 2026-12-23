/**
 * Hover previews for PDF links.
 * Internal section links preview that section. Outside links show a short
 * summary when one can be formed from the page. No PDF outline is added.
 */
(function (global) {
  'use strict';

  var hoverTimer = 0;
  var hideTimer = 0;
  var token = 0;
  var popup = null;
  var cache = {};

  function doc() {
    return global.document;
  }

  function viewerEl() {
    return doc() && doc().getElementById('pdf-viewer');
  }

  function ensurePopup() {
    if (popup && popup.isConnected) return popup;
    popup = doc().createElement('aside');
    popup.className = 'link-preview';
    popup.hidden = true;
    popup.setAttribute('role', 'tooltip');
    doc().body.appendChild(popup);
    return popup;
  }

  function hidePopup() {
    token += 1;
    if (popup) popup.hidden = true;
  }

  function fillPopup(kicker, title, text) {
    var card = ensurePopup();
    while (card.firstChild) card.removeChild(card.firstChild);
    if (kicker) {
      var label = doc().createElement('p');
      label.className = 'link-preview-kicker';
      label.textContent = kicker;
      card.appendChild(label);
    }
    if (title) {
      var heading = doc().createElement('h3');
      heading.className = 'link-preview-title';
      heading.textContent = title;
      card.appendChild(heading);
    }
    var body = doc().createElement('p');
    body.className = 'link-preview-text';
    body.textContent = text || 'No preview available.';
    card.appendChild(body);
  }

  function placePopup(rect) {
    var card = ensurePopup();
    card.hidden = false;
    var width = card.offsetWidth || 260;
    var height = card.offsetHeight || 90;
    var left = rect.left;
    var top = rect.bottom + 8;
    if (left + width > global.innerWidth - 12) left = Math.max(12, global.innerWidth - width - 12);
    if (left < 12) left = 12;
    if (top + height > global.innerHeight - 12) top = Math.max(12, rect.top - height - 8);
    card.style.left = Math.round(left) + 'px';
    card.style.top = Math.round(top) + 'px';
  }

  function citationNumberUnder(link) {
    var rect = link.getBoundingClientRect();
    var page = link.closest('.pdf-page');
    if (!page) return '';
    var words = page.querySelectorAll('.pdf-word');
    var parts = [];
    for (var i = 0; i < words.length; i += 1) {
      var wordRect = words[i].getBoundingClientRect();
      var overlap =
        wordRect.left < rect.right + 2 &&
        wordRect.right > rect.left - 2 &&
        wordRect.top < rect.bottom + 2 &&
        wordRect.bottom > rect.top - 2;
      if (overlap) parts.push(words[i].textContent || '');
    }
    var match = parts.join('').match(/(\d+)/);
    return match ? match[1] : '';
  }

  function showSection(link) {
    var dest = link.dataset.dest;
    var current = ++token;
    fillPopup('Section', '', 'Looking up this section…');
    placePopup(link.getBoundingClientRect());
    if (!global.PdfViewer || !global.PdfViewer.previewDestination) return;
    global.PdfViewer.previewDestination(dest).then(function (preview) {
      if (current !== token) return;
      var text = preview && preview.text ? preview.text : 'This section could not be previewed.';
      var title = preview && preview.pageNumber ? 'Page ' + preview.pageNumber : '';
      fillPopup('Section preview', title, text);
      placePopup(link.getBoundingClientRect());
    });
  }

  function showUrl(link) {
    var url = link.dataset.url || '';
    var current = ++token;
    fillPopup('Link', url, 'Looking up this page…');
    placePopup(link.getBoundingClientRect());
    if (cache[url]) {
      var cached = cache[url];
      fillPopup('Link summary', cached.title || url, cached.summary || cached.error || 'No summary could be formed from the page.');
      placePopup(link.getBoundingClientRect());
      return;
    }
    var api = global.paperReader && global.paperReader.links;
    if (!api || typeof api.preview !== 'function') {
      fillPopup('Link', url, 'A summary can be formed in the desktop app.');
      placePopup(link.getBoundingClientRect());
      return;
    }
    api.preview(url).then(function (result) {
      cache[url] = result || {};
      if (current !== token) return;
      if (!result || result.ok === false) {
        fillPopup('Link', url, (result && result.error) || 'No summary could be formed from the page.');
      } else {
        fillPopup('Link summary', result.title || url, result.summary || 'No summary could be formed from the page.');
      }
      placePopup(link.getBoundingClientRect());
    });
  }

  function onOver(event) {
    var link = event.target.closest && event.target.closest('.pdf-link');
    var viewer = viewerEl();
    if (!link || !viewer || !viewer.contains(link)) return;
    var kind = link.dataset.kind;
    if (kind === 'cite') return;
    global.clearTimeout(hoverTimer);
    global.clearTimeout(hideTimer);
    hoverTimer = global.setTimeout(function () {
      if (global.CitationCard && global.CitationCard.hide) global.CitationCard.hide();
      if (kind === 'url') showUrl(link);
      else if (kind === 'dest') showSection(link);
    }, 220);
  }

  function onOut(event) {
    var link = event.target.closest && event.target.closest('.pdf-link');
    if (!link) return;
    global.clearTimeout(hoverTimer);
    hideTimer = global.setTimeout(hidePopup, 80);
  }

  function onCiteClick(event) {
    var link = event.target.closest && event.target.closest('.pdf-link-cite');
    var viewer = viewerEl();
    if (!link || !viewer || !viewer.contains(link)) return;
    event.preventDefault();
    event.stopPropagation();
    var number = citationNumberUnder(link);
    if (!number || !global.CitationCard || typeof global.CitationCard.show !== 'function') return;
    global.CitationCard.show(number, link.getBoundingClientRect());
  }

  function bind() {
    var viewer = viewerEl();
    if (!viewer || viewer.getAttribute('data-link-preview-bound') === 'true') return;
    viewer.setAttribute('data-link-preview-bound', 'true');
    viewer.addEventListener('mouseover', onOver);
    viewer.addEventListener('mouseout', onOut);
    viewer.addEventListener('click', onCiteClick, true);
    viewer.addEventListener('pdf-viewer:documentloaded', hidePopup);
    doc().addEventListener('keydown', function (event) {
      if (event.key === 'Escape') hidePopup();
    });
  }

  function mount() {
    if (!doc()) return;
    ensurePopup();
    bind();
  }

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', mount);
    } else {
      mount();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
