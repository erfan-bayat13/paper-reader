/**
 * Self-contained library sidebar.
 * Mounts into #library-sidebar, imports PDFs, and lists papers.
 * No PDF rendering, TTS, or highlights.
 */
(function (global) {
  'use strict';

  var SIDEBAR_ID = 'library-sidebar';
  var ROOT_CLASS = 'library-sidebar-root';
  var OPEN_EVENT = 'paper-reader:open-paper';

  var papers = [];
  var selectedId = null;
  var sidebarEl = null;
  var importing = false;
  var statusMessage = '';

  function resolveSidebar(target) {
    if (!target) {
      return global.document ? global.document.getElementById(SIDEBAR_ID) : null;
    }
    if (typeof target === 'string') {
      return global.document.querySelector(target);
    }
    return target;
  }

  function libraryApi() {
    return global.paperReader && global.paperReader.library;
  }

  function createEmptyMark(doc) {
    var mark = doc.createElement('div');
    mark.className = 'library-sidebar-empty-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M5 4.5h9.5A2.5 2.5 0 0 1 17 7v12.5H7.5A2.5 2.5 0 0 1 5 17V4.5z"/>' +
      '<path d="M5 17a2.5 2.5 0 0 1 2.5-2.5H17"/>' +
      '<path d="M8.5 8h5"/>' +
      '<path d="M8.5 11h3.5"/>' +
      '</svg>';
    return mark;
  }

  function isPdfFile(file) {
    if (!file) {
      return false;
    }
    var name = String(file.name || '');
    var type = String(file.type || '');
    return /\.pdf$/i.test(name) || type === 'application/pdf';
  }

  function setStatus(message) {
    statusMessage = message || '';
  }

  function renderEmptyState(doc, list) {
    var emptyItem = doc.createElement('li');
    emptyItem.className = 'library-sidebar-empty';
    emptyItem.setAttribute('role', 'status');

    var title = doc.createElement('p');
    title.className = 'library-sidebar-empty-title';
    title.textContent = 'No papers yet';

    var copy = doc.createElement('p');
    copy.className = 'library-sidebar-empty-copy';
    copy.textContent = 'Import a PDF to add it to this library.';

    emptyItem.appendChild(createEmptyMark(doc));
    emptyItem.appendChild(title);
    emptyItem.appendChild(copy);
    list.appendChild(emptyItem);
  }

  function renderPaperItem(doc, list, paper) {
    var item = doc.createElement('li');
    item.className = 'library-sidebar-item';

    var button = doc.createElement('button');
    button.type = 'button';
    button.className = 'library-sidebar-paper';
    button.setAttribute('data-paper-id', paper.id);
    button.setAttribute('aria-current', paper.id === selectedId ? 'true' : 'false');
    if (paper.id === selectedId) {
      button.classList.add('is-selected');
    }

    var title = doc.createElement('span');
    title.className = 'library-sidebar-paper-title';
    title.textContent = paper.title || 'Untitled';

    button.appendChild(title);
    button.addEventListener('click', function () {
      openPaper(paper.id);
    });

    item.appendChild(button);
    list.appendChild(item);
  }

  function renderLibrary(sidebar) {
    var doc = sidebar.ownerDocument;

    sidebar.classList.add(ROOT_CLASS);
    sidebar.setAttribute('aria-label', 'Library');

    var header = doc.createElement('div');
    header.className = 'library-sidebar-header';

    var heading = doc.createElement('h2');
    heading.className = 'library-sidebar-heading';
    heading.textContent = 'Library';
    header.appendChild(heading);

    var importButton = doc.createElement('button');
    importButton.type = 'button';
    importButton.className = 'library-sidebar-import';
    importButton.textContent = importing ? 'Importing…' : 'Import';
    importButton.disabled = importing;
    importButton.setAttribute('aria-label', 'Import PDF');
    importButton.addEventListener('click', function () {
      importFromDialog();
    });
    header.appendChild(importButton);

    var list = doc.createElement('ul');
    list.className = 'library-sidebar-list';
    list.setAttribute('aria-label', 'Papers');

    if (!papers.length) {
      renderEmptyState(doc, list);
    } else {
      papers.forEach(function (paper) {
        renderPaperItem(doc, list, paper);
      });
    }

    while (sidebar.firstChild) {
      sidebar.removeChild(sidebar.firstChild);
    }
    sidebar.appendChild(header);
    sidebar.appendChild(list);

    if (statusMessage) {
      var status = doc.createElement('p');
      status.className = 'library-sidebar-status';
      status.setAttribute('role', 'status');
      status.textContent = statusMessage;
      sidebar.appendChild(status);
    }

    bindDropTarget(sidebar);
  }

  function bindDropTarget(sidebar) {
    if (sidebar.getAttribute('data-library-drop') === 'true') {
      return;
    }
    sidebar.setAttribute('data-library-drop', 'true');

    sidebar.addEventListener('dragenter', function (event) {
      event.preventDefault();
      sidebar.classList.add('is-drop-target');
    });
    sidebar.addEventListener('dragover', function (event) {
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'copy';
      }
      sidebar.classList.add('is-drop-target');
    });
    sidebar.addEventListener('dragleave', function (event) {
      if (event.target === sidebar) {
        sidebar.classList.remove('is-drop-target');
      }
    });
    sidebar.addEventListener('drop', function (event) {
      event.preventDefault();
      sidebar.classList.remove('is-drop-target');
      var files = event.dataTransfer && event.dataTransfer.files ? Array.prototype.slice.call(event.dataTransfer.files) : [];
      importFiles(files);
    });
  }

  function refresh() {
    if (!sidebarEl) {
      return Promise.resolve(papers);
    }
    renderLibrary(sidebarEl);
    return Promise.resolve(papers);
  }

  function applyPapers(nextPapers, imported) {
    papers = Array.isArray(nextPapers) ? nextPapers.slice() : [];
    if (imported && imported.length) {
      selectedId = imported[imported.length - 1].id;
    } else if (selectedId && !papers.some(function (paper) { return paper.id === selectedId; })) {
      selectedId = null;
    }
    return refresh().then(function () {
      if (imported && imported.length) {
        return openPaper(imported[imported.length - 1].id);
      }
      return papers;
    });
  }

  function loadPapers() {
    var api = libraryApi();
    if (!api || typeof api.list !== 'function') {
      papers = [];
      return refresh();
    }
    return api.list().then(function (listed) {
      papers = Array.isArray(listed) ? listed : [];
      return refresh();
    }).catch(function () {
      setStatus('Could not load the library.');
      return refresh();
    });
  }

  function importFromDialog() {
    var api = libraryApi();
    if (!api || typeof api.importPdfs !== 'function' || importing) {
      return Promise.resolve(null);
    }
    importing = true;
    setStatus('');
    refresh();
    return api.importPdfs().then(function (result) {
      importing = false;
      if (!result || result.canceled) {
        return refresh();
      }
      if (result.errors && result.errors.length) {
        setStatus(result.errors[0].message || 'Some files could not be imported.');
      }
      return applyPapers(result.papers, result.imported);
    }).catch(function (error) {
      importing = false;
      setStatus(error && error.message ? error.message : 'Import failed.');
      return refresh();
    });
  }

  function importFiles(fileList) {
    var api = libraryApi();
    var files = Array.prototype.slice.call(fileList || []).filter(isPdfFile);
    if (!api || typeof api.importBytes !== 'function') {
      setStatus('PDF import is unavailable.');
      return refresh();
    }
    if (!files.length) {
      setStatus('Drop a PDF file to import it.');
      return refresh();
    }

    importing = true;
    setStatus('');
    refresh();

    var imported = [];
    var chain = Promise.resolve();
    files.forEach(function (file) {
      chain = chain.then(function () {
        return file.arrayBuffer().then(function (data) {
          return api.importBytes({ name: file.name, data: data });
        }).then(function (paper) {
          imported.push(paper);
        });
      });
    });

    return chain.then(function () {
      return api.list();
    }).then(function (listed) {
      importing = false;
      return applyPapers(listed, imported);
    }).catch(function (error) {
      importing = false;
      setStatus(error && error.message ? error.message : 'Import failed.');
      return api.list().then(function (listed) {
        return applyPapers(listed, imported);
      });
    });
  }

  function openPaper(id) {
    var paper = papers.find(function (entry) {
      return entry.id === id;
    });
    if (!paper) {
      return Promise.resolve(null);
    }
    selectedId = paper.id;
    refresh();

    if (global.PdfViewer && typeof global.PdfViewer.open === 'function') {
      return Promise.resolve(global.PdfViewer.open(paper));
    }

    if (global.document) {
      global.document.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: paper }));
    }
    return Promise.resolve(paper);
  }

  function mountLibrarySidebar(target) {
    var sidebar = resolveSidebar(target);
    if (!sidebar) {
      return null;
    }
    sidebarEl = sidebar;
    sidebar.removeAttribute('data-library-drop');
    renderLibrary(sidebar);
    loadPapers();
    return sidebar;
  }

  function autoMount() {
    mountLibrarySidebar();
  }

  var api = {
    mount: mountLibrarySidebar,
    sidebarId: SIDEBAR_ID,
    importPdfs: importFromDialog,
    importFiles: importFiles,
    openPaper: openPaper,
    getPapers: function () {
      return papers.slice();
    },
  };

  global.LibrarySidebar = api;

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
