/**
 * Self-contained notes panel placeholder.
 * Mounts into #notes-panel and shows a quiet empty state.
 * Styles live in notes-panel.css (linked by the layout).
 * No PDF rendering, TTS, or highlights.
 */
(function (global) {
  'use strict';

  var PANEL_ID = 'notes-panel';
  var ROOT_CLASS = 'notes-panel-root';
  var STYLESHEET_HREF = 'notes-panel.css';

  function resolvePanel(target) {
    var doc = global.document;
    if (!doc) return null;
    if (!target) return doc.getElementById(PANEL_ID);
    if (typeof target === 'string') return doc.querySelector(target);
    return target;
  }

  function ensureStylesheet(doc) {
    if (!doc || !doc.querySelector) return;
    if (doc.querySelector('link[href="' + STYLESHEET_HREF + '"]')) return;
    var link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = STYLESHEET_HREF;
    (doc.head || doc.documentElement).appendChild(link);
  }

  function renderPlaceholder(panel) {
    var doc = panel.ownerDocument;
    panel.classList.add(ROOT_CLASS);
    panel.setAttribute('aria-label', 'Notes');

    var header = doc.createElement('div');
    header.className = 'notes-panel-header';

    var heading = doc.createElement('h2');
    heading.className = 'notes-panel-heading';
    heading.textContent = 'Notes';
    header.appendChild(heading);

    var empty = doc.createElement('div');
    empty.className = 'notes-panel-empty';
    empty.setAttribute('role', 'status');

    var title = doc.createElement('p');
    title.className = 'notes-panel-empty-title';
    title.textContent = 'No notes yet';

    var copy = doc.createElement('p');
    copy.className = 'notes-panel-empty-copy';
    copy.textContent = 'Notes you add while reading will appear here.';

    empty.appendChild(title);
    empty.appendChild(copy);

    while (panel.firstChild) {
      panel.removeChild(panel.firstChild);
    }
    panel.appendChild(header);
    panel.appendChild(empty);
  }

  function mountNotesPanel(target) {
    var panel = resolvePanel(target);
    if (!panel) return null;
    ensureStylesheet(panel.ownerDocument);
    renderPlaceholder(panel);
    return panel;
  }

  function autoMount() {
    mountNotesPanel();
  }

  var api = {
    mount: mountNotesPanel,
    panelId: PANEL_ID,
  };

  global.NotesPanel = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', autoMount);
    } else {
      autoMount();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
