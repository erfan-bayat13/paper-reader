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
  var ZOOM_MIN = 0.5;
  var ZOOM_MAX = 3;
  var ZOOM_STEP = 0.1;
  var ZOOM_DEFAULT = 1;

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
    refitting: false,
    blobUrl: null,
    openPaper: null,
    openingLibrary: false,
    annotationWatch: false,
    outline: [],
    currentPage: 1,
    searchQuery: '',
    searchMatches: [],
    searchIndex: -1,
    searchKeysBound: false,
    zoom: ZOOM_DEFAULT,
    fitMode: 'width',
    zoomKeysBound: false,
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

    var zoomGroup = doc.createElement('div');
    zoomGroup.className = 'pdf-viewer-zoom';
    zoomGroup.setAttribute('role', 'group');
    zoomGroup.setAttribute('aria-label', 'Zoom');

    var zoomOut = doc.createElement('button');
    zoomOut.type = 'button';
    zoomOut.className = 'pdf-viewer-btn pdf-viewer-zoom-out';
    zoomOut.textContent = '−';
    zoomOut.title = 'Zoom out';
    zoomOut.setAttribute('aria-label', 'Zoom out');

    var zoomInput = doc.createElement('input');
    zoomInput.className = 'pdf-viewer-zoom-input';
    zoomInput.type = 'text';
    zoomInput.inputMode = 'decimal';
    zoomInput.setAttribute('aria-label', 'Zoom percentage');
    zoomInput.autocomplete = 'off';
    zoomInput.spellcheck = false;

    var zoomIn = doc.createElement('button');
    zoomIn.type = 'button';
    zoomIn.className = 'pdf-viewer-btn pdf-viewer-zoom-in';
    zoomIn.textContent = '+';
    zoomIn.title = 'Zoom in';
    zoomIn.setAttribute('aria-label', 'Zoom in');

    var fitWidthBtn = doc.createElement('button');
    fitWidthBtn.type = 'button';
    fitWidthBtn.className = 'pdf-viewer-btn pdf-viewer-btn-text pdf-viewer-fit-width';
    fitWidthBtn.textContent = 'Width';
    fitWidthBtn.title = 'Fit width';
    fitWidthBtn.setAttribute('aria-label', 'Fit width');

    var fitPageBtn = doc.createElement('button');
    fitPageBtn.type = 'button';
    fitPageBtn.className = 'pdf-viewer-btn pdf-viewer-btn-text pdf-viewer-fit-page';
    fitPageBtn.textContent = 'Page';
    fitPageBtn.title = 'Fit page';
    fitPageBtn.setAttribute('aria-label', 'Fit page');

    zoomGroup.appendChild(zoomOut);
    zoomGroup.appendChild(zoomInput);
    zoomGroup.appendChild(zoomIn);
    zoomGroup.appendChild(fitWidthBtn);
    zoomGroup.appendChild(fitPageBtn);
    toolbar.appendChild(zoomGroup);

    var pageNav = doc.createElement('div');
    pageNav.className = 'pdf-viewer-page-nav';
    pageNav.setAttribute('role', 'group');
    pageNav.setAttribute('aria-label', 'Page navigation');

    var prevPage = doc.createElement('button');
    prevPage.type = 'button';
    prevPage.className = 'pdf-viewer-btn pdf-viewer-page-prev';
    prevPage.textContent = '‹';
    prevPage.title = 'Previous page';
    prevPage.setAttribute('aria-label', 'Previous page');

    var pageInput = doc.createElement('input');
    pageInput.className = 'pdf-viewer-page-input';
    pageInput.type = 'text';
    pageInput.inputMode = 'numeric';
    pageInput.setAttribute('aria-label', 'Page number');
    pageInput.setAttribute('aria-valuemin', '1');
    pageInput.autocomplete = 'off';
    pageInput.spellcheck = false;

    var pageTotal = doc.createElement('span');
    pageTotal.className = 'pdf-viewer-page-total';
    pageTotal.textContent = '/ 0';

    var nextPage = doc.createElement('button');
    nextPage.type = 'button';
    nextPage.className = 'pdf-viewer-btn pdf-viewer-page-next';
    nextPage.textContent = '›';
    nextPage.title = 'Next page';
    nextPage.setAttribute('aria-label', 'Next page');

    pageNav.appendChild(prevPage);
    pageNav.appendChild(pageInput);
    pageNav.appendChild(pageTotal);
    pageNav.appendChild(nextPage);
    toolbar.appendChild(pageNav);

    var highlightButton = doc.createElement('button');
    highlightButton.type = 'button';
    highlightButton.className = 'pdf-viewer-highlight-button';
    highlightButton.textContent = 'Highlight';
    highlightButton.disabled = true;
    highlightButton.addEventListener('click', saveSelectionHighlight);
    toolbar.appendChild(highlightButton);

    var search = doc.createElement('div');
    search.className = 'pdf-search';
    search.setAttribute('role', 'search');

    var input = doc.createElement('input');
    input.type = 'search';
    input.className = 'pdf-search-input';
    input.id = 'pdf-search-input';
    input.placeholder = 'Search in paper';
    input.setAttribute('aria-label', 'Search in paper');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('spellcheck', 'false');
    input.disabled = true;

    var count = doc.createElement('span');
    count.className = 'pdf-search-count';
    count.id = 'pdf-search-count';
    count.setAttribute('aria-live', 'polite');

    var prev = doc.createElement('button');
    prev.type = 'button';
    prev.className = 'pdf-search-prev';
    prev.textContent = 'Prev';
    prev.title = 'Previous match';
    prev.setAttribute('aria-label', 'Previous match');
    prev.disabled = true;

    var next = doc.createElement('button');
    next.type = 'button';
    next.className = 'pdf-search-next';
    next.textContent = 'Next';
    next.title = 'Next match';
    next.setAttribute('aria-label', 'Next match');
    next.disabled = true;

    search.appendChild(input);
    search.appendChild(count);
    search.appendChild(prev);
    search.appendChild(next);
    toolbar.appendChild(search);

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
    var results = doc.createElement('div');
    results.className = 'pdf-search-results';
    results.id = 'pdf-search-results';
    results.hidden = true;
    var resultsHeading = doc.createElement('p');
    resultsHeading.className = 'pdf-search-results-heading';
    resultsHeading.textContent = 'Matches';
    results.appendChild(resultsHeading);
    var list = doc.createElement('ol');
    list.className = 'pdf-search-results-list';
    list.id = 'pdf-search-results-list';
    results.appendChild(list);

    var main = doc.createElement('div');
    main.className = 'pdf-viewer-main';
    main.appendChild(results);
    main.appendChild(pages);

    body.appendChild(main);
    viewer.appendChild(body);
  }

  function finishDocumentRender(viewer) {
    var pages = viewer.querySelector('.pdf-viewer-pages');
    var page = viewer.querySelector('.pdf-page');
    var available = availablePageWidth(viewer);
    if (
      !state.refitting &&
      (state.fitMode === 'width' || state.fitMode === 'page') &&
      page &&
      pages &&
      page.getBoundingClientRect().width > available + 1
    ) {
      state.refitting = true;
      return rerenderKeepingPage().then(function () {
        state.refitting = false;
      });
    }
    state.refitting = false;
    state.lastWidth = available;
    updatePageStatus(viewer);
    viewer.dataset.pdfReady = 'true';
    viewer.dataset.pageCount = String(state.pdf ? state.pdf.numPages : 0);
    bindHighlightSelection(viewer);
    applyStoredHighlights();
    bindSearch(viewer);
    bindZoomControls(viewer);
    if (global.PaperHighlights && typeof global.PaperHighlights.mount === 'function') {
      global.PaperHighlights.mount();
    }
    if (global.PassageComments && typeof global.PassageComments.mount === 'function') {
      global.PassageComments.mount();
    }
    syncZoomUi(viewer);
    syncPageUi(viewer);
    if (state.searchQuery) {
      applySearch(state.searchQuery, { jump: false });
    }
    var pdf = state.pdf;
    if (!pdf) return Promise.resolve();
    state.outline = [];
    emitViewer('pdf-viewer:documentloaded', {
      numPages: pdf.numPages,
      outline: state.outline,
    });
    return Promise.resolve();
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
    bindZoomControls(viewer);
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
    if (!pages) return Math.max(240, viewer.clientWidth - PAGE_GAP_PADDING);
    var style = global.getComputedStyle(pages);
    var padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    var scrollbar = Math.max(0, pages.offsetWidth - pages.clientWidth);
    var gutter = scrollbar > 0 ? 0 : 16;
    return Math.max(240, pages.clientWidth - padding - gutter);
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function roundZoom(value) {
    return Math.round(value * 100) / 100;
  }

  function formatZoom(value) {
    return Math.round(value * 100) + '%';
  }

  function parsePage(raw) {
    var text = String(raw == null ? '' : raw).trim();
    if (!text || !/^\d+$/.test(text)) return null;
    var page = parseInt(text, 10);
    return isFinite(page) ? page : null;
  }

  function parseZoom(raw) {
    var text = String(raw == null ? '' : raw).trim();
    if (!text) return null;
    var hadPercent = text.indexOf('%') !== -1;
    var number = Number(text.replace(/%/g, ''));
    if (!isFinite(number) || number <= 0) return null;
    var ratio = hadPercent || number > ZOOM_MAX ? number / 100 : number;
    return clamp(roundZoom(ratio), ZOOM_MIN, ZOOM_MAX);
  }

  function pageScale(page, viewer) {
    var base = page.getViewport({ scale: 1 });
    var scale;
    if (state.fitMode === 'page') {
      var pages = viewer.querySelector('.pdf-viewer-pages');
      var availW = availablePageWidth(viewer);
      var availH = Math.max(240, (pages ? pages.clientHeight : viewer.clientHeight) - PAGE_GAP_PADDING);
      scale = Math.min(availW / base.width, availH / base.height);
    } else if (state.fitMode === 'width') {
      scale = availablePageWidth(viewer) / base.width;
    } else {
      scale = state.zoom;
    }
    if (state.fitMode === 'width' || state.fitMode === 'page') {
      scale = Math.floor(scale * 100) / 100;
    }
    scale = clamp(roundZoom(scale), ZOOM_MIN, ZOOM_MAX);
    state.zoom = scale;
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

      var linkLayer = doc.createElement('div');
      linkLayer.className = 'pdf-link-layer';
      linkLayer.setAttribute('aria-label', 'Page ' + pageNumber + ' links');
      pageEl.appendChild(linkLayer);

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
            return page.getAnnotations();
          });
        })
        .then(function (annotations) {
          if (!annotations || token !== state.renderToken) return pageEl;
          renderLinkLayer(linkLayer, annotations, viewport, pageNumber);
          return pageEl;
        });
    });
  }

  function linkKind(annotation) {
    var dest = annotation && annotation.dest;
    var destName = typeof dest === 'string' ? dest : '';
    if (/^cite\./i.test(destName)) return 'cite';
    if (annotation && (annotation.url || annotation.unsafeUrl)) return 'url';
    if (dest != null) return 'dest';
    return '';
  }

  function renderLinkLayer(linkLayer, annotations, viewport, pageNumber) {
    (annotations || []).forEach(function (annotation) {
      if (!annotation || annotation.subtype !== 'Link' || !annotation.rect) return;
      var kind = linkKind(annotation);
      if (!kind) return;
      var rect = viewport.convertToViewportRectangle(annotation.rect);
      var left = Math.min(rect[0], rect[2]);
      var top = Math.min(rect[1], rect[3]);
      var width = Math.abs(rect[0] - rect[2]);
      var height = Math.abs(rect[1] - rect[3]);
      if (width < 2 || height < 2) return;
      var link = linkLayer.ownerDocument.createElement('a');
      link.className = 'pdf-link pdf-link-' + kind;
      link.href = '#';
      link.style.left = left + 'px';
      link.style.top = top + 'px';
      link.style.width = width + 'px';
      link.style.height = height + 'px';
      link.dataset.kind = kind;
      link.dataset.page = String(pageNumber);
      if (kind === 'url') {
        link.dataset.url = annotation.url || annotation.unsafeUrl || '';
        link.title = link.dataset.url;
      } else {
        link.dataset.dest = typeof annotation.dest === 'string' ? annotation.dest : JSON.stringify(annotation.dest);
      }
      link.addEventListener('click', function (event) {
        event.preventDefault();
        if (kind === 'dest') {
          goToDestination(annotation.dest);
        }
      });
      linkLayer.appendChild(link);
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
    syncPageUi(viewer);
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

  function renderPages(pdf, pages, viewer, token) {
    var total = pdf.numPages;
    var concurrency = Math.min(3, Math.max(1, total - 1));
    return renderPage(pdf, 1, viewer, token).then(function (firstPage) {
      if (token !== state.renderToken) return null;
      if (firstPage) pages.appendChild(firstPage);
      if (total < 2) return null;

      var slots = {};
      var nextToStart = 2;
      var nextToAppend = 2;
      var active = 0;

      return new Promise(function (resolve, reject) {
        function appendReady() {
          while (nextToAppend <= total && slots[nextToAppend]) {
            pages.appendChild(slots[nextToAppend]);
            slots[nextToAppend] = null;
            nextToAppend += 1;
          }
        }

        function pump() {
          if (token !== state.renderToken) {
            resolve();
            return;
          }
          if (nextToAppend > total) {
            resolve();
            return;
          }
          while (active < concurrency && nextToStart <= total) {
            (function (pageNumber) {
              active += 1;
              renderPage(pdf, pageNumber, viewer, token).then(
                function (pageEl) {
                  active -= 1;
                  if (token !== state.renderToken) {
                    resolve();
                    return;
                  }
                  if (pageEl) slots[pageNumber] = pageEl;
                  appendReady();
                  pump();
                },
                reject
              );
            })(nextToStart);
            nextToStart += 1;
          }
        }

        pump();
      });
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
        return renderPages(pdf, pages, viewer, token).then(function () {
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
    return renderPages(pdf, pages, viewer, token).then(function () {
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
      if (state.fitMode !== 'width' && state.fitMode !== 'page') return;
      var width = availablePageWidth(state.viewer);
      if (Math.abs(width - state.lastWidth) < 8) return;
      rerenderKeepingPage();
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
      var pages = viewer.querySelector('.pdf-viewer-pages');
      if (pages) state.resizeObserver.observe(pages);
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
    syncPageUi(viewer);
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

  function previewDestination(dest) {
    var pdf = state.pdf;
    if (!pdf || dest == null) return Promise.resolve(null);
    var parsed = dest;
    if (typeof dest === 'string' && dest.charAt(0) === '[') {
      try {
        parsed = JSON.parse(dest);
      } catch (_error) {
        parsed = dest;
      }
    }
    return resolveDestination(parsed).then(function (explicit) {
      if (!explicit || !explicit[0]) return null;
      var pagePromise =
        typeof explicit[0] === 'number'
          ? Promise.resolve(explicit[0] + 1)
          : pdf.getPageIndex(explicit[0]).then(function (index) {
              return index + 1;
            });
      var destY = null;
      if (explicit[1] && (explicit[1].name === 'XYZ' || explicit[1].name === 'FitH' || explicit[1].name === 'FitBH')) {
        destY = explicit[1].name === 'XYZ' ? explicit[3] : explicit[2];
      }
      return pagePromise.then(function (pageNumber) {
        return pdf.getPage(pageNumber).then(function (page) {
          return page.getTextContent().then(function (content) {
            var items = content.items || [];
            var start = 0;
            if (typeof destY === 'number') {
              var best = Infinity;
              items.forEach(function (item, index) {
                var y = item.transform && item.transform[5];
                if (typeof y !== 'number') return;
                var delta = Math.abs(y - destY);
                if (delta < best) {
                  best = delta;
                  start = index;
                }
              });
            }
            var text = items
              .slice(start, start + 48)
              .map(function (item) {
                return item.str || '';
              })
              .join(' ')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 420);
            return {
              pageNumber: pageNumber,
              text: text,
            };
          });
        });
      });
    });
  }

  function hasPdf() {
    return !!state.pdf;
  }

  function pageCount() {
    return state.pdf ? state.pdf.numPages : 0;
  }

  function syncZoomUi(viewer) {
    viewer = viewer || state.viewer || resolveViewer();
    if (!viewer) return;
    var input = viewer.querySelector('.pdf-viewer-zoom-input');
    var zoomOut = viewer.querySelector('.pdf-viewer-zoom-out');
    var zoomIn = viewer.querySelector('.pdf-viewer-zoom-in');
    var fitWidthBtn = viewer.querySelector('.pdf-viewer-fit-width');
    var fitPageBtn = viewer.querySelector('.pdf-viewer-fit-page');
    var enabled = hasPdf();
    if (input) {
      input.disabled = !enabled;
      if (viewer.ownerDocument.activeElement !== input) {
        input.value = enabled ? formatZoom(state.zoom) : '';
      }
    }
    if (zoomOut) zoomOut.disabled = !enabled || state.zoom <= ZOOM_MIN + 0.001;
    if (zoomIn) zoomIn.disabled = !enabled || state.zoom >= ZOOM_MAX - 0.001;
    if (fitWidthBtn) fitWidthBtn.disabled = !enabled;
    if (fitPageBtn) fitPageBtn.disabled = !enabled;
  }

  function syncPageUi(viewer) {
    viewer = viewer || state.viewer || resolveViewer();
    if (!viewer) return;
    var input = viewer.querySelector('.pdf-viewer-page-input');
    var total = viewer.querySelector('.pdf-viewer-page-total');
    var prev = viewer.querySelector('.pdf-viewer-page-prev');
    var next = viewer.querySelector('.pdf-viewer-page-next');
    var enabled = hasPdf();
    var count = pageCount();
    var page = state.currentPage || 1;
    if (input) {
      input.disabled = !enabled;
      input.setAttribute('aria-disabled', enabled ? 'false' : 'true');
      input.setAttribute('aria-valuenow', enabled ? String(page) : '0');
      input.setAttribute('aria-valuemax', String(count));
      if (viewer.ownerDocument.activeElement !== input) {
        input.value = enabled ? String(page) : '';
      }
    }
    if (total) total.textContent = enabled ? '/ ' + count : '/ 0';
    if (prev) prev.disabled = !enabled || page <= 1;
    if (next) next.disabled = !enabled || page >= count;
  }

  function rerenderKeepingPage() {
    var viewer = state.viewer || resolveViewer();
    if (!viewer || !state.pdf) return Promise.resolve(null);
    var page = state.currentPage || 1;
    state.renderToken += 1;
    var token = state.renderToken;
    return renderDocument(viewer, token).then(function () {
      if (token !== state.renderToken) return null;
      return goToPage(page);
    });
  }

  function applyZoom(nextZoom, options) {
    options = options || {};
    if (!hasPdf()) return Promise.resolve(state.zoom);
    var zoom = clamp(roundZoom(nextZoom), ZOOM_MIN, ZOOM_MAX);
    state.zoom = zoom;
    if (options.fitMode) state.fitMode = options.fitMode;
    else if (!options.preserveFit) state.fitMode = null;
    syncZoomUi();
    return rerenderKeepingPage().then(function () {
      return state.zoom;
    });
  }

  function setZoom(nextZoom) {
    var parsed = typeof nextZoom === 'number' ? clamp(roundZoom(nextZoom), ZOOM_MIN, ZOOM_MAX) : parseZoom(nextZoom);
    if (parsed == null) {
      syncZoomUi();
      return Promise.resolve(state.zoom);
    }
    return applyZoom(parsed);
  }

  function zoomBy(delta) {
    return applyZoom(state.zoom + delta);
  }

  function fitWidth() {
    if (!hasPdf()) return Promise.resolve(state.zoom);
    state.fitMode = 'width';
    return rerenderKeepingPage().then(function () {
      syncZoomUi();
      return state.zoom;
    });
  }

  function fitPage() {
    if (!hasPdf()) return Promise.resolve(state.zoom);
    state.fitMode = 'page';
    return rerenderKeepingPage().then(function () {
      syncZoomUi();
      return state.zoom;
    });
  }

  function commitZoomInput(viewer) {
    var input = viewer.querySelector('.pdf-viewer-zoom-input');
    var parsed = parseZoom(input && input.value);
    if (parsed == null) {
      if (input) input.value = hasPdf() ? formatZoom(state.zoom) : '';
      return;
    }
    applyZoom(parsed);
  }

  function commitPageInput(viewer) {
    var input = viewer.querySelector('.pdf-viewer-page-input');
    var parsed = parsePage(input && input.value);
    if (parsed == null) {
      if (input) input.value = hasPdf() ? String(state.currentPage || 1) : '';
      return;
    }
    goToPage(parsed).then(function () {
      if (input) input.value = String(state.currentPage || 1);
    });
  }

  function isTypingTarget(target) {
    if (!target || !target.tagName) return false;
    var tag = target.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || target.isContentEditable;
  }

  function bindZoomControls(viewer) {
    var zoomOut = viewer.querySelector('.pdf-viewer-zoom-out');
    var zoomIn = viewer.querySelector('.pdf-viewer-zoom-in');
    var zoomInput = viewer.querySelector('.pdf-viewer-zoom-input');
    var fitWidthBtn = viewer.querySelector('.pdf-viewer-fit-width');
    var fitPageBtn = viewer.querySelector('.pdf-viewer-fit-page');
    var prev = viewer.querySelector('.pdf-viewer-page-prev');
    var next = viewer.querySelector('.pdf-viewer-page-next');
    var pageInput = viewer.querySelector('.pdf-viewer-page-input');

    if (zoomOut && zoomOut.dataset.bound !== '1') {
      zoomOut.dataset.bound = '1';
      zoomOut.addEventListener('click', function () {
        zoomBy(-ZOOM_STEP);
      });
    }
    if (zoomIn && zoomIn.dataset.bound !== '1') {
      zoomIn.dataset.bound = '1';
      zoomIn.addEventListener('click', function () {
        zoomBy(ZOOM_STEP);
      });
    }
    if (fitWidthBtn && fitWidthBtn.dataset.bound !== '1') {
      fitWidthBtn.dataset.bound = '1';
      fitWidthBtn.addEventListener('click', fitWidth);
    }
    if (fitPageBtn && fitPageBtn.dataset.bound !== '1') {
      fitPageBtn.dataset.bound = '1';
      fitPageBtn.addEventListener('click', fitPage);
    }
    if (zoomInput && zoomInput.dataset.bound !== '1') {
      zoomInput.dataset.bound = '1';
      zoomInput.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          commitZoomInput(viewer);
          zoomInput.blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          syncZoomUi(viewer);
          zoomInput.blur();
        }
      });
      zoomInput.addEventListener('blur', function () {
        commitZoomInput(viewer);
      });
    }
    if (prev && prev.dataset.bound !== '1') {
      prev.dataset.bound = '1';
      prev.addEventListener('click', function () {
        goToPage((state.currentPage || 1) - 1);
      });
    }
    if (next && next.dataset.bound !== '1') {
      next.dataset.bound = '1';
      next.addEventListener('click', function () {
        goToPage((state.currentPage || 1) + 1);
      });
    }
    if (pageInput && pageInput.dataset.bound !== '1') {
      pageInput.dataset.bound = '1';
      pageInput.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          commitPageInput(viewer);
          pageInput.blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          syncPageUi(viewer);
          pageInput.blur();
        }
      });
      pageInput.addEventListener('blur', function () {
        commitPageInput(viewer);
      });
      pageInput.addEventListener('focus', function () {
        pageInput.select();
      });
    }

    var pages = viewer.querySelector('.pdf-viewer-pages');
    if (pages && pages.dataset.zoomWheel !== '1') {
      pages.dataset.zoomWheel = '1';
      pages.addEventListener(
        'wheel',
        function (event) {
          if (!hasPdf() || !(event.ctrlKey || event.metaKey)) return;
          event.preventDefault();
          var direction = event.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP;
          applyZoom(state.zoom + direction);
        },
        { passive: false }
      );
    }

    if (!state.zoomKeysBound) {
      state.zoomKeysBound = true;
      viewer.ownerDocument.addEventListener('keydown', function (event) {
        var mod = event.metaKey || event.ctrlKey;
        if (mod && (event.key === '=' || event.key === '+' || event.code === 'NumpadAdd')) {
          event.preventDefault();
          if (hasPdf()) zoomBy(ZOOM_STEP);
          return;
        }
        if (mod && (event.key === '-' || event.code === 'NumpadSubtract')) {
          event.preventDefault();
          if (hasPdf()) zoomBy(-ZOOM_STEP);
          return;
        }
        if (mod && event.key === '0') {
          event.preventDefault();
          if (hasPdf()) applyZoom(ZOOM_DEFAULT);
          return;
        }
        if (!hasPdf() || isTypingTarget(event.target)) return;
        if (event.key === 'PageDown') {
          event.preventDefault();
          goToPage((state.currentPage || 1) + 1);
        } else if (event.key === 'PageUp') {
          event.preventDefault();
          goToPage((state.currentPage || 1) - 1);
        } else if (event.key === 'Home') {
          event.preventDefault();
          goToPage(1);
        } else if (event.key === 'End') {
          event.preventDefault();
          goToPage(pageCount());
        }
      });
    }

    syncZoomUi(viewer);
    syncPageUi(viewer);
  }

  function getViewerState() {
    return {
      page: hasPdf() ? state.currentPage || 1 : 0,
      pageCount: pageCount(),
      zoom: state.zoom,
      fitMode: state.fitMode,
    };
  }

  function searchApi() {
    return global.PaperSearch;
  }

  function clearSearchMarks() {
    getWordSpans().forEach(function (span) {
      span.classList.remove('pdf-search-hit', 'is-current');
      span.removeAttribute('data-match-index');
    });
  }

  function updateSearchChrome(viewer) {
    var input = viewer.querySelector('.pdf-search-input');
    var count = viewer.querySelector('.pdf-search-count');
    var prev = viewer.querySelector('.pdf-search-prev');
    var next = viewer.querySelector('.pdf-search-next');
    var ready = viewer.dataset.pdfReady === 'true';
    if (input) {
      input.disabled = !ready;
      input.placeholder = ready ? 'Search in paper' : 'Open a paper to search';
    }
    var hasMatches = state.searchMatches.length > 0;
    if (prev) prev.disabled = !hasMatches;
    if (next) next.disabled = !hasMatches;
    if (count) {
      if (!state.searchQuery) count.textContent = '';
      else if (!hasMatches) count.textContent = '0 / 0';
      else count.textContent = state.searchIndex + 1 + ' / ' + state.searchMatches.length;
    }
  }

  function renderSearchResults(viewer) {
    var panel = viewer.querySelector('.pdf-search-results');
    var list = viewer.querySelector('.pdf-search-results-list');
    if (!panel || !list) return;
    while (list.firstChild) list.removeChild(list.firstChild);
    var api = searchApi();
    var query = api ? api.normalizeQuery(state.searchQuery) : '';
    if (!query) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    if (!state.searchMatches.length) {
      var empty = viewer.ownerDocument.createElement('li');
      empty.className = 'pdf-search-results-empty';
      empty.textContent = 'No matches';
      list.appendChild(empty);
      return;
    }
    var text = joinedWordText(getWordSpans());
    state.searchMatches.forEach(function (match, index) {
      var item = viewer.ownerDocument.createElement('li');
      var button = viewer.ownerDocument.createElement('button');
      button.type = 'button';
      button.className = 'pdf-search-result';
      if (index === state.searchIndex) button.classList.add('is-current');
      var meta = viewer.ownerDocument.createElement('span');
      meta.className = 'pdf-search-result-meta';
      meta.textContent = 'Match ' + (index + 1);
      var snippet = viewer.ownerDocument.createElement('span');
      snippet.className = 'pdf-search-result-snippet';
      snippet.textContent = api.snippetAround(text, match.start, match.end, 46);
      button.appendChild(meta);
      button.appendChild(snippet);
      button.addEventListener('click', function () {
        jumpToMatch(index);
      });
      item.appendChild(button);
      list.appendChild(item);
    });
  }

  function markCurrentMatch() {
    getWordSpans().forEach(function (span) {
      span.classList.toggle(
        'is-current',
        span.classList.contains('pdf-search-hit') &&
          Number(span.dataset.matchIndex) === state.searchIndex
      );
    });
    var viewer = state.viewer || resolveViewer();
    if (!viewer) return;
    var current = viewer.querySelector('.pdf-word.pdf-search-hit.is-current');
    if (current && current.scrollIntoView) {
      current.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
    renderSearchResults(viewer);
    updateSearchChrome(viewer);
  }

  function jumpToMatch(index) {
    if (!state.searchMatches.length) return;
    var count = state.searchMatches.length;
    state.searchIndex = ((index % count) + count) % count;
    markCurrentMatch();
  }

  function applySearch(query, options) {
    var viewer = state.viewer || resolveViewer();
    state.searchQuery = query == null ? '' : String(query);
    state.searchMatches = [];
    state.searchIndex = -1;
    clearSearchMarks();
    if (!viewer) return [];
    var api = searchApi();
    var normalized = api ? api.normalizeQuery(state.searchQuery) : '';
    if (!normalized || viewer.dataset.pdfReady !== 'true') {
      updateSearchChrome(viewer);
      renderSearchResults(viewer);
      return [];
    }
    var spans = getWordSpans();
    var text = joinedWordText(spans);
    state.searchMatches = api.findMatches(text, normalized);
    var offsets = [];
    var cursor = 0;
    spans.forEach(function (span) {
      var length = (span.textContent || '').length;
      offsets.push({ start: cursor, end: cursor + length });
      cursor += length + 1;
    });
    state.searchMatches.forEach(function (match, index) {
      spans.forEach(function (span, spanIndex) {
        if (offsets[spanIndex].start < match.end && match.start < offsets[spanIndex].end) {
          span.classList.add('pdf-search-hit');
          if (!span.dataset.matchIndex) span.dataset.matchIndex = String(index);
        }
      });
    });
    if (state.searchMatches.length) {
      state.searchIndex = options && typeof options.index === 'number' ? options.index : 0;
      if (!options || options.jump !== false) markCurrentMatch();
      else {
        renderSearchResults(viewer);
        updateSearchChrome(viewer);
      }
    } else {
      updateSearchChrome(viewer);
      renderSearchResults(viewer);
    }
    return state.searchMatches.slice();
  }

  function bindSearch(viewer) {
    var input = viewer.querySelector('.pdf-search-input');
    var prev = viewer.querySelector('.pdf-search-prev');
    var next = viewer.querySelector('.pdf-search-next');
    if (input && input.dataset.bound !== '1') {
      input.dataset.bound = '1';
      if (state.searchQuery) input.value = state.searchQuery;
      input.addEventListener('input', function () {
        applySearch(input.value);
      });
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          jumpToMatch(state.searchIndex + (event.shiftKey ? -1 : 1));
        } else if (event.key === 'Escape') {
          event.preventDefault();
          input.value = '';
          applySearch('');
        }
      });
    }
    if (prev && prev.dataset.bound !== '1') {
      prev.dataset.bound = '1';
      prev.addEventListener('click', function () {
        jumpToMatch(state.searchIndex - 1);
      });
    }
    if (next && next.dataset.bound !== '1') {
      next.dataset.bound = '1';
      next.addEventListener('click', function () {
        jumpToMatch(state.searchIndex + 1);
      });
    }
    if (!state.searchKeysBound) {
      state.searchKeysBound = true;
      viewer.ownerDocument.addEventListener('keydown', function (event) {
        if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'f') {
          event.preventDefault();
          var field = (state.viewer || viewer).querySelector('.pdf-search-input');
          if (field && !field.disabled) {
            field.ownerDocument.body.classList.add('search-open');
            field.ownerDocument.body.classList.add('tools-open');
            var tools = field.ownerDocument.getElementById('rail-tools');
            if (tools) tools.setAttribute('aria-pressed', 'true');
            field.focus();
            field.select();
          }
        }
      });
    }
    updateSearchChrome(viewer);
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
        color:
          (global.PaperHighlights && global.PaperHighlights.getColor && global.PaperHighlights.getColor()) ||
          'yellow',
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
      span.removeAttribute('data-color');
      span.style.removeProperty('--highlight-color');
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
          var painted =
            (global.PaperHighlights &&
              global.PaperHighlights.resolveColor &&
              global.PaperHighlights.resolveColor(highlight.color)) ||
            highlight.color ||
            '#ffe566';
          span.dataset.color = painted;
          span.style.setProperty('--highlight-color', painted);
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
    currentPaper: function () {
      return state.openPaper;
    },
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
    previewDestination: function (dest) {
      return previewDestination(dest);
    },
    getSelection: selectionOffsets,
    getHighlight: function (highlightId) {
      var annotations = global.AnnotationStorage;
      if (!annotations || !highlightId) return null;
      var highlights = annotations.getState().highlights || [];
      for (var i = 0; i < highlights.length; i += 1) {
        if (highlights[i].id === highlightId) return highlights[i];
      }
      return null;
    },
    highlightSelection: function (color) {
      var selected = selectionOffsets();
      var annotations = global.AnnotationStorage;
      if (!selected || !annotations) {
        return Promise.resolve(null);
      }
      return annotations
        .addHighlight({
          paperId: currentPaperId(),
          text: selected.text,
          start: selected.start,
          end: selected.end,
          color: color || 'yellow',
        })
        .then(function (highlight) {
          var selection = global.getSelection && global.getSelection();
          if (selection) {
            selection.removeAllRanges();
          }
          syncHighlightButton();
          return highlight;
        });
    },
    setZoom: setZoom,
    zoomIn: function () {
      return zoomBy(ZOOM_STEP);
    },
    zoomOut: function () {
      return zoomBy(-ZOOM_STEP);
    },
    fitWidth: fitWidth,
    fitPage: fitPage,
    getState: getViewerState,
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
