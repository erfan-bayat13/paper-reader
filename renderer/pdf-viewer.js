/**
 * Self-contained PDF viewer placeholder.
 * Mounts into #pdf-viewer and shows a quiet empty state.
 * Styles live in pdf-viewer.css (linked by the layout).
 * No PDF rendering, TTS, or highlights.
 */
(function (global) {
  'use strict';

  var VIEWER_ID = 'pdf-viewer';
  var ROOT_CLASS = 'pdf-viewer-root';
  var STYLESHEET_HREF = 'pdf-viewer.css';

  function resolveViewer(target) {
    var doc = global.document;
    if (!doc) return null;
    if (!target) return doc.getElementById(VIEWER_ID);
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

  function renderPlaceholder(viewer) {
    var doc = viewer.ownerDocument;
    viewer.classList.add(ROOT_CLASS);
    viewer.setAttribute('aria-label', 'PDF viewer');

    var toolbar = doc.createElement('div');
    toolbar.className = 'pdf-viewer-toolbar';

    var heading = doc.createElement('h2');
    heading.className = 'pdf-viewer-heading';
    heading.textContent = 'Paper';
    toolbar.appendChild(heading);

    var empty = doc.createElement('div');
    empty.className = 'pdf-viewer-empty';
    empty.setAttribute('role', 'status');

    var title = doc.createElement('p');
    title.className = 'pdf-viewer-empty-title';
    title.textContent = 'No paper open';

    var copy = doc.createElement('p');
    copy.className = 'pdf-viewer-empty-copy';
    copy.textContent = 'Choose a paper from the library to read it here.';

    empty.appendChild(title);
    empty.appendChild(copy);

    while (viewer.firstChild) {
      viewer.removeChild(viewer.firstChild);
    }
    viewer.appendChild(toolbar);
    viewer.appendChild(empty);
  }

  function mountPdfViewer(target) {
    var viewer = resolveViewer(target);
    if (!viewer) return null;
    ensureStylesheet(viewer.ownerDocument);
    renderPlaceholder(viewer);
    return viewer;
  }

  function autoMount() {
    mountPdfViewer();
  }

  var api = {
    mount: mountPdfViewer,
    viewerId: VIEWER_ID,
  };

  global.PdfViewer = api;

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', autoMount);
    } else {
      autoMount();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
