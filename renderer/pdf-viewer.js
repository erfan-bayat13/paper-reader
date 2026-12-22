/**
 * PDF viewer for the main reading area.
 * Renders pages with PDF.js and keeps a text layer whose words can be
 * highlighted later via `.pdf-word` spans.
 * Styles live in pdf-viewer.css (linked by the layout).
 */
(function (global) {
  'use strict';

  var VIEWER_ID = 'pdf-viewer';
  var ROOT_CLASS = 'pdf-viewer-root';
  var STYLESHEET_HREF = 'pdf-viewer.css';
  var DEFAULT_PDF_URL = 'samples/sample-paper.pdf';
  var PDFJS_SRC = '../node_modules/pdfjs-dist/build/pdf.min.mjs';
  var WORKER_SRC = '../node_modules/pdfjs-dist/build/pdf.worker.min.mjs';
  var CMAP_URL = '../node_modules/pdfjs-dist/cmaps/';
  var STANDARD_FONT_URL = '../node_modules/pdfjs-dist/standard_fonts/';
  var PAGE_GAP_PADDING = 48;
  var MIN_SCALE = 0.6;
  var MAX_SCALE = 2.4;

  var pdfjsLib = null;
  var pdfjsLoading = null;
  var state = {
    viewer: null,
    pdf: null,
    loadingTask: null,
    renderToken: 0,
    resizeObserver: null,
    resizeTimer: 0,
    lastWidth: 0,
    blobUrl: null,
    openPaper: null,
    openingLibrary: false,
    annotationWatch: false,
    outline: [],
    currentPage: 1,
  };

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

  function clearNode(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function loadPdfJs() {
    if (pdfjsLib) return Promise.resolve(pdfjsLib);
    if (pdfjsLoading) return pdfjsLoading;
    pdfjsLoading = import(PDFJS_SRC).then(function (mod) {
      pdfjsLib = mod;
      pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
        WORKER_SRC,
        global.document.baseURI
      ).href;
      return pdfjsLib;
    });
    return pdfjsLoading;
  }

  function createToolbar(doc, titleText, pageLabel) {
    var toolbar = doc.createElement('div');
    toolbar.className = 'pdf-viewer-toolbar';

    var heading = doc.createElement('h2');
    heading.className = 'pdf-viewer-heading';
    heading.textContent = titleText || 'Paper';
    toolbar.appendChild(heading);

    var status = doc.createElement('div');
    status.className = 'pdf-viewer-page-status';
    status.setAttribute('data-role', 'page-status');
    status.textContent = pageLabel || '';
    toolbar.appendChild(status);

    var highlightButton = doc.createElement('button');
    highlightButton.type = 'button';
    highlightButton.className = 'pdf-viewer-highlight-button';
    highlightButton.textContent = 'Highlight';
    highlightButton.disabled = true;
    highlightButton.addEventListener('click', saveSelectionHighlight);
    toolbar.appendChild(highlightButton);

    var outlineToggle = doc.createElement('button');
    outlineToggle.type = 'button';
    outlineToggle.className = 'pdf-viewer-outline-toggle';
    outlineToggle.setAttribute('aria-pressed', 'true');
    outlineToggle.setAttribute('aria-controls', 'pdf-outline');
    outlineToggle.textContent = 'Outline';
    outlineToggle.addEventListener('click', function () {
      var viewer = state.viewer || resolveViewer();
      if (!viewer) return;
      var open = viewer.classList.toggle('pdf-viewer-outline-collapsed') === false;
      outlineToggle.setAttribute('aria-pressed', open ? 'true' : 'false');
      emitViewer('pdf-viewer:outlinetoggle', { open: open });
    });
    toolbar.appendChild(outlineToggle);

    return toolbar;
  }

  function emitViewer(name, detail) {
    var viewer = state.viewer || resolveViewer();
    if (!viewer) return;
    viewer.dispatchEvent(new CustomEvent(name, { detail: detail || {} }));
  }

  function attachOutlineHost(viewer, pages) {
    var doc = viewer.ownerDocument;
    var body = doc.createElement('div');
    body.className = 'pdf-viewer-body';
    var outlineHost = doc.createElement('aside');
    outlineHost.id = 'pdf-outline';
    outlineHost.className = 'pdf-outline-host';
    outlineHost.setAttribute('aria-label', 'Outline');
    body.appendChild(outlineHost);
    body.appendChild(pages);
    viewer.appendChild(body);
  }

  function finishDocumentRender(viewer) {
    state.lastWidth = availablePageWidth(viewer);
    updatePageStatus(viewer);
    viewer.dataset.pdfReady = 'true';
    viewer.dataset.pageCount = String(state.pdf ? state.pdf.numPages : 0);
    bindHighlightSelection(viewer);
    applyStoredHighlights();
    var pdf = state.pdf;
    if (!pdf) return Promise.resolve();
    return pdf.getOutline().then(function (outline) {
      state.outline = outline || [];
      emitViewer('pdf-viewer:documentloaded', {
        numPages: pdf.numPages,
        outline: state.outline,
      });
    });
  }

  function renderMessage(viewer, kind, titleText, copyText) {
    var doc = viewer.ownerDocument;
    viewer.classList.add(ROOT_CLASS);
    viewer.setAttribute('aria-label', 'PDF viewer');
    clearNode(viewer);
    viewer.appendChild(createToolbar(doc, 'Paper', ''));

    var box = doc.createElement('div');
    box.className = kind === 'empty' ? 'pdf-viewer-empty' : 'pdf-viewer-status';
    box.setAttribute('role', 'status');

    var title = doc.createElement('p');
    title.className =
      kind === 'empty' ? 'pdf-viewer-empty-title' : 'pdf-viewer-status-title';
    title.textContent = titleText;

    var copy = doc.createElement('p');
    copy.className =
      kind === 'empty' ? 'pdf-viewer-empty-copy' : 'pdf-viewer-status-copy';
    copy.textContent = copyText;

    box.appendChild(title);
    box.appendChild(copy);
    viewer.appendChild(box);
  }

  function renderPlaceholder(viewer) {
    renderMessage(
      viewer,
      'empty',
      'No paper open',
      'Choose a paper from the library to read it here.'
    );
  }

  function availablePageWidth(viewer) {
    var pages = viewer.querySelector('.pdf-viewer-pages');
    var width = pages ? pages.clientWidth : viewer.clientWidth;
    return Math.max(240, width - PAGE_GAP_PADDING);
  }

  function pageScale(page, viewer) {
    var base = page.getViewport({ scale: 1 });
    var scale = availablePageWidth(viewer) / base.width;
    if (scale < MIN_SCALE) scale = MIN_SCALE;
    if (scale > MAX_SCALE) scale = MAX_SCALE;
    return scale;
  }

  function splitTextLayerIntoWords(textLayer, pageNumber) {
    var wordIndex = 0;
    var items = textLayer.querySelectorAll('span');
    for (var i = 0; i < items.length; i += 1) {
      var item = items[i];
      if (item.classList.contains('markedContent')) continue;
      if (item.getAttribute('role') === 'img') continue;
      if (item.querySelector('.pdf-word')) continue;
      var text = item.textContent;
      if (!text) continue;

      var parts = text.split(/(\s+)/);
      if (parts.length === 1 && !/\s/.test(text)) {
        var single = item.ownerDocument.createElement('span');
        single.className = 'pdf-word';
        single.dataset.page = String(pageNumber);
        single.dataset.wordIndex = String(wordIndex);
        single.textContent = text;
        item.textContent = '';
        item.appendChild(single);
        wordIndex += 1;
        continue;
      }

      item.textContent = '';
      for (var p = 0; p < parts.length; p += 1) {
        var part = parts[p];
        if (!part) continue;
        if (/^\s+$/.test(part)) {
          var space = item.ownerDocument.createElement('span');
          space.className = 'pdf-word-space';
          space.textContent = part;
          item.appendChild(space);
        } else {
          var word = item.ownerDocument.createElement('span');
          word.className = 'pdf-word';
          word.dataset.page = String(pageNumber);
          word.dataset.wordIndex = String(wordIndex);
          word.textContent = part;
          item.appendChild(word);
          wordIndex += 1;
        }
      }
    }
    textLayer.dataset.wordCount = String(wordIndex);
    return wordIndex;
  }

  function renderPage(pdf, pageNumber, viewer, token) {
    return pdf.getPage(pageNumber).then(function (page) {
      if (token !== state.renderToken) return null;
      var doc = viewer.ownerDocument;
      var scale = pageScale(page, viewer);
      var viewport = page.getViewport({ scale: scale });
      var outputScale = Math.max(1, global.devicePixelRatio || 1);

      var pageEl = doc.createElement('div');
      pageEl.className = 'pdf-page';
      pageEl.dataset.pageNumber = String(pageNumber);
      pageEl.style.width = viewport.width + 'px';
      pageEl.style.height = viewport.height + 'px';

      var canvas = doc.createElement('canvas');
      canvas.width = Math.floor(viewport.width * outputScale);
      canvas.height = Math.floor(viewport.height * outputScale);
      canvas.style.width = viewport.width + 'px';
      canvas.style.height = viewport.height + 'px';
      canvas.setAttribute('aria-hidden', 'true');
      pageEl.appendChild(canvas);

      var textLayer = doc.createElement('div');
      textLayer.className = 'textLayer';
      textLayer.setAttribute('aria-label', 'Page ' + pageNumber + ' text');
      pageEl.appendChild(textLayer);

      var context = canvas.getContext('2d', { alpha: false });
      var transform =
        outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : null;

      return page
        .render({
          canvasContext: context,
          viewport: viewport,
          transform: transform,
        })
        .promise.then(function () {
          if (token !== state.renderToken) return null;
          return page.getTextContent();
        })
        .then(function (textContent) {
          if (!textContent || token !== state.renderToken) return null;
          var layer = new pdfjsLib.TextLayer({
            textContentSource: textContent,
            container: textLayer,
            viewport: viewport,
          });
          return layer.render().then(function () {
            splitTextLayerIntoWords(textLayer, pageNumber);
            return pageEl;
          });
        });
    });
  }

  function updatePageStatus(viewer) {
    var status = viewer.querySelector('[data-role="page-status"]');
    var pages = viewer.querySelector('.pdf-viewer-pages');
    if (!status || !pages || !state.pdf) return;
    var pageEls = pages.querySelectorAll('.pdf-page');
    var current = 1;
    var midpoint = pages.scrollTop + pages.clientHeight / 3;
    for (var i = 0; i < pageEls.length; i += 1) {
      if (pageEls[i].offsetTop <= midpoint) {
        current = i + 1;
      }
    }
    status.textContent = current + ' / ' + state.pdf.numPages;
  }

  function bindPageScroll(viewer) {
    var pages = viewer.querySelector('.pdf-viewer-pages');
    if (!pages) return;
    pages.addEventListener('scroll', function () {
      updatePageStatus(viewer);
      var status = viewer.querySelector('[data-role="page-status"]');
      var label = status ? status.textContent : '';
      var pageNumber = parseInt(label, 10) || 1;
      state.currentPage = pageNumber;
      emitViewer('pdf-viewer:pagechange', { pageNumber: pageNumber, fromJump: false });
    });
  }

  function renderDocument(viewer, token) {
    var pdf = state.pdf;
    if (!pdf) return Promise.resolve();
    var doc = viewer.ownerDocument;
    var title = 'Paper';

    return pdf.getMetadata().then(
      function (meta) {
        if (token !== state.renderToken) return;
        var info = meta && meta.info ? meta.info : {};
        var heading = info.Title || title;
        clearNode(viewer);
        viewer.appendChild(
          createToolbar(doc, heading, '1 / ' + pdf.numPages)
        );
        var pages = doc.createElement('div');
        pages.className = 'pdf-viewer-pages';
        pages.setAttribute('data-role', 'pages');
        attachOutlineHost(viewer, pages);
        bindPageScroll(viewer);

        var chain = Promise.resolve();
        var pageNumber;
        for (pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
          (function (n) {
            chain = chain.then(function () {
              if (token !== state.renderToken) return null;
              return renderPage(pdf, n, viewer, token).then(function (pageEl) {
                if (pageEl && token === state.renderToken) {
                  pages.appendChild(pageEl);
                }
              });
            });
          })(pageNumber);
        }
        return chain.then(function () {
          if (token !== state.renderToken) return;
          return finishDocumentRender(viewer);
        });
      },
      function () {
        if (token !== state.renderToken) return;
        return renderDocumentWithoutMetadata(viewer, token);
      }
    );
  }

  function renderDocumentWithoutMetadata(viewer, token) {
    var pdf = state.pdf;
    var doc = viewer.ownerDocument;
    clearNode(viewer);
    viewer.appendChild(createToolbar(doc, 'Paper', '1 / ' + pdf.numPages));
    var pages = doc.createElement('div');
    pages.className = 'pdf-viewer-pages';
    pages.setAttribute('data-role', 'pages');
    attachOutlineHost(viewer, pages);
    bindPageScroll(viewer);
    var chain = Promise.resolve();
    var pageNumber;
    for (pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      (function (n) {
        chain = chain.then(function () {
          if (token !== state.renderToken) return null;
          return renderPage(pdf, n, viewer, token).then(function (pageEl) {
            if (pageEl && token === state.renderToken) {
              pages.appendChild(pageEl);
            }
          });
        });
      })(pageNumber);
    }
    return chain.then(function () {
      if (token !== state.renderToken) return;
      return finishDocumentRender(viewer);
    });
  }

  function destroyPdf() {
    if (state.loadingTask) {
      try {
        state.loadingTask.destroy();
      } catch (err) {
        /* ignore */
      }
      state.loadingTask = null;
    }
    if (state.pdf) {
      try {
        state.pdf.destroy();
      } catch (err) {
        /* ignore */
      }
      state.pdf = null;
    }
    state.outline = [];
    emitViewer('pdf-viewer:documentclosed', {});
  }

  function revokeBlobUrl() {
    if (state.blobUrl) {
      global.URL.revokeObjectURL(state.blobUrl);
      state.blobUrl = null;
    }
  }

  function openLibraryPaper(paper) {
    var api = global.paperReader && global.paperReader.library;
    if (!api || typeof api.readPdf !== 'function') {
      var viewer = state.viewer || resolveViewer();
      if (viewer) {
        renderMessage(viewer, 'status', 'Could not open paper', 'This paper could not be opened.');
      }
      return Promise.resolve(viewer);
    }
    state.openPaper = paper;
    state.openingLibrary = true;
    return api.readPdf(paper.id).then(function (data) {
      var bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data || []);
      var blob = new Blob([bytes], { type: 'application/pdf' });
      revokeBlobUrl();
      state.blobUrl = global.URL.createObjectURL(blob);
      return openPdf(state.blobUrl);
    }).then(function (viewer) {
      state.openingLibrary = false;
      return viewer;
    }).catch(function (err) {
      state.openingLibrary = false;
      var viewer = state.viewer || resolveViewer();
      if (viewer) {
        renderMessage(
          viewer,
          'status',
          'Could not open paper',
          err && err.message ? err.message : 'This paper could not be opened.'
        );
      }
      return viewer;
    });
  }

  function openPdf(source) {
    if (source && typeof source === 'object' && source.id) {
      return openLibraryPaper(source);
    }
    var viewer = state.viewer || resolveViewer();
    if (!viewer) return Promise.resolve(null);
    state.viewer = viewer;
    ensureStylesheet(viewer.ownerDocument);
    viewer.classList.add(ROOT_CLASS);
    viewer.dataset.pdfReady = 'false';
    state.renderToken += 1;
    var token = state.renderToken;
    destroyPdf();

    if (!source) {
      state.openPaper = null;
      renderPlaceholder(viewer);
      return Promise.resolve(viewer);
    }
    if (!state.openingLibrary) {
      state.openPaper = null;
    }

    renderMessage(viewer, 'status', 'Opening paper', 'Rendering the PDF…');

    return loadPdfJs()
      .then(function (lib) {
        if (token !== state.renderToken) return null;
        var loadingTask = lib.getDocument({
          url: source,
          cMapUrl: CMAP_URL,
          cMapPacked: true,
          standardFontDataUrl: STANDARD_FONT_URL,
        });
        state.loadingTask = loadingTask;
        return loadingTask.promise;
      })
      .then(function (pdf) {
        if (!pdf || token !== state.renderToken) return null;
        state.pdf = pdf;
        return renderDocument(viewer, token);
      })
      .then(function () {
        return viewer;
      })
      .catch(function (err) {
        if (token !== state.renderToken) return viewer;
        renderMessage(
          viewer,
          'status',
          'Could not open paper',
          err && err.message ? err.message : 'The PDF could not be rendered.'
        );
        return viewer;
      });
  }

  function scheduleRerender() {
    if (!state.pdf || !state.viewer) return;
    if (state.resizeTimer) {
      global.clearTimeout(state.resizeTimer);
    }
    state.resizeTimer = global.setTimeout(function () {
      var width = availablePageWidth(state.viewer);
      if (Math.abs(width - state.lastWidth) < 8) return;
      state.renderToken += 1;
      renderDocument(state.viewer, state.renderToken);
    }, 120);
  }

  function watchResize(viewer) {
    if (state.resizeObserver) {
      state.resizeObserver.disconnect();
    }
    if (typeof global.ResizeObserver === 'function') {
      state.resizeObserver = new global.ResizeObserver(function () {
        scheduleRerender();
      });
      state.resizeObserver.observe(viewer);
    } else {
      global.addEventListener('resize', scheduleRerender);
    }
  }

  function goToPage(pageNumber) {
    var viewer = state.viewer || resolveViewer();
    if (!viewer || !state.pdf) return Promise.resolve(null);
    var next = Math.min(state.pdf.numPages, Math.max(1, pageNumber | 0));
    var pageEl = viewer.querySelector('.pdf-page[data-page-number="' + next + '"]');
    var pages = viewer.querySelector('.pdf-viewer-pages');
    if (pageEl && pages) {
      pages.scrollTop = Math.max(0, pageEl.offsetTop - 12);
    }
    state.currentPage = next;
    updatePageStatus(viewer);
    emitViewer('pdf-viewer:pagechange', { pageNumber: next, fromJump: true });
    return Promise.resolve({ pageNumber: next });
  }

  function resolveDestination(dest) {
    var pdf = state.pdf;
    if (!pdf || dest == null) return Promise.resolve(null);
    if (typeof dest === 'string') {
      return pdf.getDestination(dest);
    }
    return Promise.resolve(dest);
  }

  function goToDestination(dest) {
    return resolveDestination(dest).then(function (explicit) {
      if (!explicit || !explicit[0] || !state.pdf) return null;
      var pagePromise =
        typeof explicit[0] === 'number'
          ? Promise.resolve(explicit[0] + 1)
          : state.pdf.getPageIndex(explicit[0]).then(function (index) {
              return index + 1;
            });
      return pagePromise.then(function (pageNumber) {
        return goToPage(pageNumber);
      });
    });
  }

  function getWordSpans() {
    var viewer = state.viewer || resolveViewer();
    if (!viewer) return [];
    return Array.prototype.slice.call(viewer.querySelectorAll('.pdf-word'));
  }

  function currentPaperId() {
    return state.openPaper && state.openPaper.id ? state.openPaper.id : 'default';
  }

  function joinedWordText(spans) {
    return spans
      .map(function (span) {
        return span.textContent || '';
      })
      .join(' ');
  }

  function selectionOffsets() {
    var selection = global.getSelection && global.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      return null;
    }
    var range = selection.getRangeAt(0);
    var spans = getWordSpans();
    var selected = spans.filter(function (span) {
      return range.intersectsNode(span);
    });
    if (!selected.length) {
      return null;
    }
    var text = selected
      .map(function (span) {
        return span.textContent || '';
      })
      .join(' ');
    if (!text.trim()) {
      return null;
    }
    var start = 0;
    for (var i = 0; i < spans.length; i += 1) {
      if (spans[i] === selected[0]) {
        break;
      }
      start += (spans[i].textContent || '').length + 1;
    }
    return {
      text: text,
      start: start,
      end: start + text.length,
    };
  }

  function syncHighlightButton() {
    var viewer = state.viewer || resolveViewer();
    if (!viewer) return;
    var button = viewer.querySelector('.pdf-viewer-highlight-button');
    if (button) {
      button.disabled = !selectionOffsets();
    }
  }

  function bindHighlightSelection(viewer) {
    if (!viewer || viewer.getAttribute('data-highlight-bound') === 'true') {
      syncHighlightButton();
      return;
    }
    viewer.setAttribute('data-highlight-bound', 'true');
    viewer.addEventListener('mouseup', syncHighlightButton);
    viewer.addEventListener('keyup', syncHighlightButton);
    viewer.ownerDocument.addEventListener('selectionchange', syncHighlightButton);
  }

  function saveSelectionHighlight() {
    var selected = selectionOffsets();
    var store = global.AnnotationStorage;
    if (!selected || !store) {
      return;
    }
    store
      .addHighlight({
        paperId: currentPaperId(),
        text: selected.text,
        start: selected.start,
        end: selected.end,
        color: 'yellow',
      })
      .then(function () {
        var selection = global.getSelection && global.getSelection();
        if (selection) {
          selection.removeAllRanges();
        }
        syncHighlightButton();
      });
  }

  function applyStoredHighlights() {
    var spans = getWordSpans();
    spans.forEach(function (span) {
      span.classList.remove('is-highlighted');
      span.removeAttribute('data-highlight-id');
    });
    var store = global.AnnotationStorage;
    if (!store || !spans.length) {
      return;
    }
    var paperId = currentPaperId();
    var joined = joinedWordText(spans);
    var offsets = [];
    var cursor = 0;
    spans.forEach(function (span) {
      var length = (span.textContent || '').length;
      offsets.push({ start: cursor, end: cursor + length });
      cursor += length + 1;
    });

    (store.getState().highlights || []).forEach(function (highlight) {
      if ((highlight.paperId || 'default') !== paperId) {
        return;
      }
      var start = highlight.start;
      var end = highlight.end;
      if (
        typeof start !== 'number' ||
        typeof end !== 'number' ||
        joined.slice(start, end) !== highlight.text
      ) {
        start = joined.indexOf(highlight.text);
        end = start === -1 ? -1 : start + highlight.text.length;
      }
      if (start < 0 || end <= start) {
        return;
      }
      spans.forEach(function (span, index) {
        if (offsets[index].start < end && start < offsets[index].end) {
          span.classList.add('is-highlighted');
          span.dataset.highlightId = highlight.id;
        }
      });
    });
  }

  function watchAnnotationStore() {
    var store = global.AnnotationStorage;
    if (!store || state.annotationWatch) {
      return;
    }
    state.annotationWatch = true;
    store.subscribe(function () {
      applyStoredHighlights();
    });
    store.ready().then(function () {
      applyStoredHighlights();
    });
  }

  function mountPdfViewer(target, options) {
    var viewer = resolveViewer(target);
    if (!viewer) return null;
    ensureStylesheet(viewer.ownerDocument);
    state.viewer = viewer;
    viewer.classList.add(ROOT_CLASS);
    watchResize(viewer);
    watchAnnotationStore();
    bindHighlightSelection(viewer);

    var opts = options || {};
    var source =
      opts.src === undefined ? DEFAULT_PDF_URL : opts.src;
    if (source) {
      openPdf(source);
    } else {
      renderPlaceholder(viewer);
    }
    return viewer;
  }

  function autoMount() {
    mountPdfViewer();
  }

  var api = {
    mount: mountPdfViewer,
    open: openPdf,
    getWordSpans: getWordSpans,
    currentPaperId: currentPaperId,
    getDocument: function () {
      return state.pdf;
    },
    getOutline: function () {
      return (state.outline || []).slice();
    },
    getCurrentPage: function () {
      return state.currentPage || 1;
    },
    goToPage: goToPage,
    goToDestination: goToDestination,
    viewerId: VIEWER_ID,
    defaultSrc: DEFAULT_PDF_URL,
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
