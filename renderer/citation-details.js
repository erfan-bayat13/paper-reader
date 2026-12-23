/**
 * Extract citation details from the open PDF.js document and show them
 * without replacing the rendered paper.
 */
(function (global) {
  'use strict';

  var PANEL_ID = 'citation-details-panel';
  var state = {
    open: false,
    details: null,
    token: 0,
  };

  function el(doc, tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function fieldRow(doc, label, value) {
    if (!value) return null;
    var row = el(doc, 'div', 'citation-field');
    row.appendChild(el(doc, 'dt', 'citation-label', label));
    row.appendChild(el(doc, 'dd', 'citation-value', value));
    return row;
  }

  function viewerEl() {
    return global.document ? global.document.getElementById('pdf-viewer') : null;
  }

  async function extractPageTexts(pdf) {
    var pages = [];
    for (var n = 1; n <= pdf.numPages; n += 1) {
      var page = await pdf.getPage(n);
      var content = await page.getTextContent();
      pages.push(
        content.items
          .map(function (item) {
            return item.str;
          })
          .join('\n')
      );
    }
    return pages;
  }

  function ensurePanel(viewer) {
    var panel = viewer.querySelector('#' + PANEL_ID);
    if (panel) return panel;
    panel = viewer.ownerDocument.createElement('aside');
    panel.id = PANEL_ID;
    panel.className = 'citation-details-panel';
    panel.hidden = !state.open;
    panel.setAttribute('aria-label', 'Citation details');
    var host = viewer.ownerDocument.getElementById('citation-host');
    if (host) host.appendChild(panel);
    else viewer.appendChild(panel);
    return panel;
  }

  function renderDetails(panel, details) {
    var doc = panel.ownerDocument;
    while (panel.firstChild) panel.removeChild(panel.firstChild);
    panel.appendChild(el(doc, 'h2', 'citation-panel-heading', 'Citation'));

    if (!details) {
      panel.appendChild(el(doc, 'p', 'citation-empty', 'Citation details unavailable'));
      return;
    }

    var card = el(doc, 'article', 'citation-card');
    card.setAttribute('aria-label', 'Paper citation');
    if (details.title) card.appendChild(el(doc, 'h3', 'citation-title', details.title));

    var fields = el(doc, 'dl', 'citation-fields');
    var authorText = (details.authors || [])
      .map(function (author) {
        return author.affiliation ? author.name + ' (' + author.affiliation + ')' : author.name;
      })
      .join('; ');
    [
      fieldRow(doc, 'Authors', authorText),
      fieldRow(doc, 'Year', details.year),
      fieldRow(doc, 'Venue', details.venue),
      fieldRow(
        doc,
        'arXiv',
        details.arxiv
          ? [details.arxiv.id, details.arxiv.category ? '[' + details.arxiv.category + ']' : '', details.arxiv.date]
              .filter(Boolean)
              .join(' ')
          : ''
      ),
    ].forEach(function (row) {
      if (row) fields.appendChild(row);
    });
    card.appendChild(fields);

    if (details.formatted) {
      var formatted = el(doc, 'div', 'citation-formatted');
      formatted.appendChild(el(doc, 'p', 'citation-label', 'Formatted citation'));
      formatted.appendChild(el(doc, 'p', 'citation-formatted-text', details.formatted));
      card.appendChild(formatted);
    }
    panel.appendChild(card);

    if (details.references && details.references.length) {
      var refs = el(doc, 'section', 'citation-references');
      refs.setAttribute('aria-label', 'References');
      refs.appendChild(el(doc, 'h3', 'citation-references-heading', 'References'));
      var list = el(doc, 'ol', 'citation-reference-list');
      details.references.forEach(function (ref) {
        var item = el(doc, 'li', 'citation-reference');
        item.value = Number(ref.number) || undefined;
        item.appendChild(el(doc, 'span', 'citation-reference-text', ref.text));
        list.appendChild(item);
      });
      refs.appendChild(list);
      panel.appendChild(refs);
    }
  }

  function ensureToggle(viewer) {
    var toolbar = viewer.ownerDocument.getElementById('citation-host') || viewer.querySelector('.pdf-viewer-toolbar');
    if (!toolbar || toolbar.querySelector('.citation-toggle')) return;
    var button = viewer.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'citation-toggle';
    button.textContent = 'Citation';
    button.classList.add('citation-toggle');
    button.setAttribute('aria-pressed', state.open ? 'true' : 'false');
    button.addEventListener('click', function () {
      state.open = !state.open;
      button.setAttribute('aria-pressed', state.open ? 'true' : 'false');
      var panel = ensurePanel(viewer);
      panel.hidden = !state.open;
      if (state.open) refresh();
    });
    toolbar.appendChild(button);
  }

  function refresh() {
    var viewer = viewerEl();
    var pdf = global.PdfViewer && global.PdfViewer.getDocument && global.PdfViewer.getDocument();
    if (!viewer) return Promise.resolve(null);
    ensureToggle(viewer);
    var panel = ensurePanel(viewer);
    panel.hidden = !state.open;
    if (!pdf || !global.CitationExtract) {
      renderDetails(panel, null);
      return Promise.resolve(null);
    }
    var token = ++state.token;
    renderDetails(panel, state.details);
    return extractPageTexts(pdf)
      .then(function (pages) {
        if (token !== state.token) return null;
        var details = global.CitationExtract.extractCitationDetails(pages);
        return pdf.getMetadata().then(function (meta) {
          var info = meta && meta.info ? meta.info : {};
          if (!details.title && info.Title) details.title = info.Title;
          if ((!details.authors || !details.authors.length) && info.Author) {
            details.authors = String(info.Author)
              .split(/;|,| and /)
              .map(function (name) {
                return { name: name.trim(), affiliation: '', email: '' };
              })
              .filter(function (author) {
                return author.name;
              });
            details.formatted = global.CitationExtract.extractCitationDetails(pages).formatted;
          }
          details.paperId =
            global.PdfViewer && typeof global.PdfViewer.currentPaperId === 'function'
              ? global.PdfViewer.currentPaperId() || ''
              : '';
          state.details = details;
          global.CitationDetails = details;
          renderDetails(panel, details);
          return details;
        });
      })
      .catch(function () {
        if (token !== state.token) return null;
        renderDetails(panel, null);
        return null;
      });
  }

  function mountCitationDetails() {
    var viewer = viewerEl();
    if (!viewer) return null;
    if (viewer.getAttribute('data-citation-bound') !== 'true') {
      viewer.setAttribute('data-citation-bound', 'true');
      viewer.addEventListener('pdf-viewer:documentloaded', function () {
        state.details = null;
        if (state.open) refresh();
      });
    }
    ensureToggle(viewer);
    if (state.open) refresh();
    return state.details;
  }

  global.CitationDetailsView = {
    mount: mountCitationDetails,
    refresh: refresh,
    getDetails: function () {
      return state.details;
    },
    open: function () {
      state.open = true;
      var panel = ensurePanel(viewerEl());
      if (panel) panel.hidden = false;
      return refresh();
    },
  };

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', mountCitationDetails);
    } else {
      mountCitationDetails();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
