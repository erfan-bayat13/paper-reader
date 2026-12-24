(function (global) {
  'use strict';

  var SOURCE_KEY = 'paper-reader.tts-source';

  function libraryOpen() {
    return document.body.classList.contains('library-open');
  }

  function settingsOpen() {
    return document.body.classList.contains('settings-open');
  }

  function setSettingsOpen(open) {
    document.body.classList.toggle('settings-open', open);
    var panel = document.getElementById('settings-panel');
    var toggle = document.getElementById('settings-toggle');
    if (panel) panel.hidden = !open;
    if (toggle) toggle.setAttribute('aria-pressed', open ? 'true' : 'false');
    if (open) setLibraryOpen(false);
  }

  function setLibraryOpen(open) {
    if (open) setSettingsOpen(false);
    document.body.classList.toggle('library-open', open);
    document.body.classList.toggle('library-closed', !open);
    var sidebar = document.getElementById('library-sidebar');
    var toggle = document.getElementById('library-toggle');
    if (sidebar) sidebar.hidden = !open;
    if (toggle) toggle.setAttribute('aria-pressed', open ? 'true' : 'false');
    ['rail-library', 'rail-folders'].forEach(function (id) {
      var button = document.getElementById(id);
      if (button) button.setAttribute('aria-pressed', open ? 'true' : 'false');
    });
  }

  function currentPaper() {
    return global.PdfViewer && global.PdfViewer.currentPaper
      ? global.PdfViewer.currentPaper()
      : null;
  }

  function sourceFor(paper) {
    if (!paper || !paper.id) return 'pdf';
    try {
      var raw = global.localStorage.getItem(SOURCE_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      var stored = parsed && parsed[paper.id] === 'arxiv' ? 'arxiv' : 'pdf';
      var hasArxiv = Boolean(paper.hasArxivText || paper.arxivId);
      if (global.SpeechPlan && typeof global.SpeechPlan.speechSourceFor === 'function') {
        return global.SpeechPlan.speechSourceFor(stored, hasArxiv);
      }
      if (stored === 'arxiv' && hasArxiv) return 'arxiv';
    } catch (_error) {
      /* ignore */
    }
    return 'pdf';
  }

  function setSource(paper, source) {
    if (!paper || !paper.id) return;
    var parsed = {};
    try {
      parsed = JSON.parse(global.localStorage.getItem(SOURCE_KEY) || '{}') || {};
    } catch (_error) {
      parsed = {};
    }
    parsed[paper.id] = source === 'arxiv' ? 'arxiv' : 'pdf';
    try {
      global.localStorage.setItem(SOURCE_KEY, JSON.stringify(parsed));
    } catch (_error) {
      /* ignore */
    }
    syncSourceUi();
    document.dispatchEvent(new CustomEvent('paper-reader:tts-source', { detail: { source: parsed[paper.id] } }));
  }

  function syncSourceUi() {
    var host = document.getElementById('reader-source');
    if (!host) return;
    var paper = currentPaper();
    var available = Boolean(paper && (paper.hasArxivText || paper.arxivId));
    host.hidden = !available;
    var source = sourceFor(paper);
    host.querySelectorAll('[data-tts-source]').forEach(function (button) {
      button.setAttribute('aria-pressed', button.getAttribute('data-tts-source') === source ? 'true' : 'false');
    });
  }

  function bind() {
    var toggle = document.getElementById('library-toggle');
    if (toggle) {
      toggle.addEventListener('click', function () {
        setLibraryOpen(!libraryOpen());
      });
    }
    setLibraryOpen(false);
    setSettingsOpen(false);

    var settingsToggle = document.getElementById('settings-toggle');
    if (settingsToggle) {
      settingsToggle.addEventListener('click', function () {
        setSettingsOpen(!settingsOpen());
      });
    }

    ['rail-library', 'rail-folders'].forEach(function (id) {
      var button = document.getElementById(id);
      if (!button) return;
      button.addEventListener('click', function () {
        setLibraryOpen(!libraryOpen());
      });
    });

    var toolsButton = document.getElementById('rail-tools');
    function setToolsOpen(open) {
      document.body.classList.toggle('tools-open', open);
      if (!open) document.body.classList.remove('search-open');
      if (toolsButton) toolsButton.setAttribute('aria-pressed', open ? 'true' : 'false');
      if (open) {
        var field = document.querySelector('.pdf-search-input');
        if (field && !field.disabled) field.focus();
      }
    }
    if (toolsButton) {
      toolsButton.addEventListener('click', function () {
        setToolsOpen(!document.body.classList.contains('tools-open'));
      });
    }
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && document.body.classList.contains('tools-open')) {
        setToolsOpen(false);
      }
      if (event.key === 'Escape' && settingsOpen()) {
        setSettingsOpen(false);
      }
    });

    var rail = document.getElementById('activity-rail');
    if (rail) {
      rail.addEventListener('dragenter', function (event) {
        event.preventDefault();
        rail.classList.add('is-drop-target');
      });
      rail.addEventListener('dragover', function (event) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        rail.classList.add('is-drop-target');
      });
      rail.addEventListener('dragleave', function (event) {
        if (event.target === rail) rail.classList.remove('is-drop-target');
      });
      rail.addEventListener('drop', function (event) {
        event.preventDefault();
        rail.classList.remove('is-drop-target');
        var files =
          event.dataTransfer && event.dataTransfer.files
            ? Array.prototype.slice.call(event.dataTransfer.files)
            : [];
        if (global.LibrarySidebar && typeof global.LibrarySidebar.importFiles === 'function') {
          global.LibrarySidebar.importFiles(files);
        }
      });
    }

    function bindPanelToggle(toggleId, panelId, bodyClass) {
      var toggle = document.getElementById(toggleId);
      var panel = document.getElementById(panelId);
      if (!toggle || !panel) return;
      toggle.addEventListener('click', function () {
        var open = panel.hidden;
        panel.hidden = !open;
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (bodyClass) document.body.classList.toggle(bodyClass, open);
        if (open && panelId === 'reader-more-panel') {
          var field = panel.querySelector('.notes-panel-input');
          if (field) field.focus();
        }
        if (open && panelId === 'reader-details-panel' && global.CitationDetailsView && global.CitationDetailsView.open) {
          global.CitationDetailsView.open();
        }
      });
    }

    bindPanelToggle('reader-more-toggle', 'reader-more-panel', 'notes-open');
    bindPanelToggle('reader-details-toggle', 'reader-details-panel');

    var host = document.getElementById('reader-source');
    if (host) {
      host.addEventListener('click', function (event) {
        var button = event.target.closest('[data-tts-source]');
        if (!button) return;
        setSource(currentPaper(), button.getAttribute('data-tts-source'));
      });
    }

    var viewer = document.getElementById('pdf-viewer');
    if (viewer) {
      viewer.addEventListener('pdf-viewer:documentloaded', syncSourceUi);
      viewer.addEventListener('pdf-viewer:documentclosed', syncSourceUi);
    }
  }

  global.ReaderChrome = {
    setLibraryOpen: setLibraryOpen,
    setSettingsOpen: setSettingsOpen,
    ttsSource: function () {
      return sourceFor(currentPaper());
    },
    syncSourceUi: syncSourceUi,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})(typeof window !== 'undefined' ? window : globalThis);
