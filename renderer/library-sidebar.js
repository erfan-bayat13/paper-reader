/**
 * Self-contained library sidebar.
 * Mounts into #library-sidebar, imports PDFs, and organizes papers into folders.
 * Folder membership persists in localStorage. Paper files stay in the Electron library.
 */
(function (global) {
  'use strict';

  var SIDEBAR_ID = 'library-sidebar';
  var ROOT_CLASS = 'library-sidebar-root';
  var OPEN_EVENT = 'paper-reader:open-paper';
  var STORAGE_KEY = 'paper-reader.library-folders';
  var ALL_ID = 'all';
  var UNFILED_ID = 'unfiled';

  var papers = [];
  var folders = [];
  var folderByPaper = {};
  var selectedId = null;
  var selectedFolderId = ALL_ID;
  var renamingFolderId = null;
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

  function createId(prefix) {
    return prefix + '-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }

  function readFolderState() {
    try {
      if (!global.localStorage) return;
      var raw = global.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      folders = Array.isArray(parsed.folders)
        ? parsed.folders
            .filter(function (folder) {
              return folder && folder.id && folder.name;
            })
            .map(function (folder) {
              return { id: String(folder.id), name: String(folder.name) };
            })
        : [];
      folderByPaper = parsed.folderByPaper && typeof parsed.folderByPaper === 'object' ? parsed.folderByPaper : {};
    } catch (_error) {
      folders = [];
      folderByPaper = {};
    }
  }

  function writeFolderState() {
    try {
      if (!global.localStorage) return;
      global.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ folders: folders, folderByPaper: folderByPaper })
      );
    } catch (_error) {
      /* Folder persistence is best-effort. */
    }
  }

  function folderExists(folderId) {
    if (!folderId) return false;
    return folders.some(function (folder) {
      return folder.id === folderId;
    });
  }

  function paperFolderId(paper) {
    var folderId = folderByPaper[paper.id] || null;
    return folderExists(folderId) ? folderId : null;
  }

  function papersInFolder(folderId) {
    return papers.filter(function (paper) {
      if (folderId === ALL_ID) return true;
      if (folderId === UNFILED_ID) return !paperFolderId(paper);
      return paperFolderId(paper) === folderId;
    });
  }

  function uniqueFolderName(name, ignoreId) {
    var base = String(name || '').trim() || 'Untitled folder';
    var candidate = base;
    var n = 2;
    while (
      folders.some(function (folder) {
        return folder.id !== ignoreId && folder.name.toLowerCase() === candidate.toLowerCase();
      })
    ) {
      candidate = base + ' ' + n;
      n += 1;
    }
    return candidate;
  }

  function formatDate(value) {
    if (!value) return 'No date';
    var date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function createIcon(doc, pathD) {
    var svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.7');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    var path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', pathD);
    svg.appendChild(path);
    return svg;
  }

  function isPdfFile(file) {
    if (!file) return false;
    var name = String(file.name || '');
    var type = String(file.type || '');
    return /\.pdf$/i.test(name) || type === 'application/pdf';
  }

  function setStatus(message) {
    statusMessage = message || '';
  }

  function selectedPaper() {
    return papers.find(function (paper) {
      return paper.id === selectedId;
    }) || null;
  }

  function addFolder(name) {
    var folder = { id: createId('folder'), name: uniqueFolderName(name || 'New folder') };
    folders.push(folder);
    selectedFolderId = folder.id;
    renamingFolderId = folder.id;
    writeFolderState();
    refresh();
    var input = sidebarEl && sidebarEl.querySelector('.library-sidebar-rename');
    if (input) {
      input.focus();
      input.select();
    }
    return folder;
  }

  function commitRename(folderId, value) {
    if (renamingFolderId !== folderId) return;
    var folder = folders.filter(function (item) {
      return item.id === folderId;
    })[0];
    if (folder) folder.name = uniqueFolderName(value, folderId);
    renamingFolderId = null;
    writeFolderState();
    refresh();
  }

  function deleteFolder(folderId) {
    folders = folders.filter(function (folder) {
      return folder.id !== folderId;
    });
    Object.keys(folderByPaper).forEach(function (paperId) {
      if (folderByPaper[paperId] === folderId) delete folderByPaper[paperId];
    });
    if (selectedFolderId === folderId) selectedFolderId = UNFILED_ID;
    renamingFolderId = null;
    writeFolderState();
    refresh();
  }

  function movePaper(paperId, folderId) {
    if (folderId && folderId !== ALL_ID && folderId !== UNFILED_ID && folderExists(folderId)) {
      folderByPaper[paperId] = folderId;
    } else {
      delete folderByPaper[paperId];
    }
    writeFolderState();
    refresh();
  }

  function renderFolderRow(doc, list, spec) {
    var item = doc.createElement('li');
    item.className = 'library-sidebar-folder';
    if (selectedFolderId === spec.id) item.classList.add('is-selected');
    item.setAttribute('data-folder-id', spec.id);

    if (renamingFolderId === spec.id) {
      var input = doc.createElement('input');
      input.className = 'library-sidebar-rename';
      input.type = 'text';
      input.value = spec.name;
      input.setAttribute('aria-label', 'Rename folder');
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          commitRename(spec.id, input.value);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          renamingFolderId = null;
          refresh();
        }
      });
      input.addEventListener('blur', function () {
        commitRename(spec.id, input.value);
      });
      item.appendChild(input);
      list.appendChild(item);
      return;
    }

    var button = doc.createElement('button');
    button.type = 'button';
    button.className = 'library-sidebar-folder-button';
    button.setAttribute('aria-pressed', selectedFolderId === spec.id ? 'true' : 'false');

    var icon = doc.createElement('span');
    icon.className = 'library-sidebar-folder-icon';
    icon.appendChild(createIcon(doc, spec.icon));
    button.appendChild(icon);

    var name = doc.createElement('span');
    name.className = 'library-sidebar-folder-name';
    name.textContent = spec.name;
    button.appendChild(name);

    var count = doc.createElement('span');
    count.className = 'library-sidebar-folder-count';
    count.textContent = String(spec.count);
    button.appendChild(count);

    button.addEventListener('click', function () {
      selectedFolderId = spec.id;
      renamingFolderId = null;
      refresh();
    });
    if (spec.editable) {
      button.addEventListener('dblclick', function (event) {
        event.preventDefault();
        renamingFolderId = spec.id;
        selectedFolderId = spec.id;
        refresh();
        var rename = sidebarEl && sidebarEl.querySelector('.library-sidebar-rename');
        if (rename) {
          rename.focus();
          rename.select();
        }
      });
    }
    item.appendChild(button);

    if (spec.editable) {
      var remove = doc.createElement('button');
      remove.type = 'button';
      remove.className = 'library-sidebar-folder-delete';
      remove.setAttribute('aria-label', 'Delete folder ' + spec.name);
      remove.title = 'Delete folder';
      remove.appendChild(createIcon(doc, 'M6 6l12 12M18 6L6 18'));
      remove.addEventListener('click', function (event) {
        event.stopPropagation();
        deleteFolder(spec.id);
      });
      item.appendChild(remove);
    }

    list.appendChild(item);
  }

  function renderPaperItem(doc, list, paper) {
    var item = doc.createElement('li');
    item.className = 'library-sidebar-paper';
    if (paper.id === selectedId) item.classList.add('is-selected');
    item.setAttribute('data-paper-id', paper.id);

    var button = doc.createElement('button');
    button.type = 'button';
    button.className = 'library-sidebar-paper-button';
    button.setAttribute('aria-current', paper.id === selectedId ? 'true' : 'false');

    var title = doc.createElement('span');
    title.className = 'library-sidebar-paper-title';
    title.textContent = paper.title || 'Untitled';
    button.appendChild(title);

    var date = doc.createElement('time');
    date.className = 'library-sidebar-paper-date';
    if (paper.importedAt) date.setAttribute('datetime', paper.importedAt);
    date.textContent = formatDate(paper.importedAt);
    button.appendChild(date);

    button.addEventListener('click', function () {
      openPaper(paper.id);
    });
    item.appendChild(button);
    list.appendChild(item);
  }

  function renderDetails(doc) {
    var paper = selectedPaper();
    var details = doc.createElement('section');
    details.className = 'library-sidebar-details';
    details.setAttribute('aria-label', 'Paper details');
    if (!paper) {
      details.hidden = true;
      return details;
    }

    var heading = doc.createElement('h3');
    heading.className = 'library-sidebar-details-heading';
    heading.textContent = 'Details';
    details.appendChild(heading);

    var title = doc.createElement('p');
    title.className = 'library-sidebar-details-title';
    title.textContent = paper.title || 'Untitled';
    details.appendChild(title);

    var meta = doc.createElement('dl');
    meta.className = 'library-sidebar-details-meta';
    function addRow(label, value) {
      var wrap = doc.createElement('div');
      wrap.className = 'library-sidebar-details-row';
      var dt = doc.createElement('dt');
      dt.textContent = label;
      var dd = doc.createElement('dd');
      dd.textContent = value;
      wrap.appendChild(dt);
      wrap.appendChild(dd);
      meta.appendChild(wrap);
    }
    addRow('Title', paper.title || 'Untitled');
    addRow('Date', formatDate(paper.importedAt));
    details.appendChild(meta);

    var moveLabel = doc.createElement('label');
    moveLabel.className = 'library-sidebar-move-label';
    moveLabel.textContent = 'Folder';
    var select = doc.createElement('select');
    select.className = 'library-sidebar-move';
    select.setAttribute('aria-label', 'Move paper to folder');
    var unfiled = doc.createElement('option');
    unfiled.value = '';
    unfiled.textContent = 'Unfiled';
    select.appendChild(unfiled);
    folders.forEach(function (folder) {
      var option = doc.createElement('option');
      option.value = folder.id;
      option.textContent = folder.name;
      select.appendChild(option);
    });
    select.value = paperFolderId(paper) || '';
    select.addEventListener('change', function () {
      movePaper(paper.id, select.value);
    });
    moveLabel.appendChild(select);
    details.appendChild(moveLabel);
    return details;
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

    var actions = doc.createElement('div');
    actions.className = 'library-sidebar-actions';

    var addButton = doc.createElement('button');
    addButton.type = 'button';
    addButton.className = 'library-sidebar-action';
    addButton.setAttribute('aria-label', 'New folder');
    addButton.title = 'New folder';
    addButton.appendChild(createIcon(doc, 'M12 5v14M5 12h14'));
    addButton.addEventListener('click', function () {
      addFolder('New folder');
    });
    actions.appendChild(addButton);

    var importButton = doc.createElement('button');
    importButton.type = 'button';
    importButton.className = 'library-sidebar-import';
    importButton.textContent = importing ? 'Importing…' : 'Import';
    importButton.disabled = importing;
    importButton.setAttribute('aria-label', 'Import PDF');
    importButton.addEventListener('click', function () {
      importFromDialog();
    });
    actions.appendChild(importButton);
    header.appendChild(actions);

    var arxivForm = doc.createElement('form');
    arxivForm.className = 'library-arxiv-form';
    var arxivInput = doc.createElement('input');
    arxivInput.type = 'text';
    arxivInput.className = 'library-arxiv-input';
    arxivInput.placeholder = 'arXiv link or id';
    arxivInput.setAttribute('aria-label', 'arXiv link or id');
    var arxivButton = doc.createElement('button');
    arxivButton.type = 'submit';
    arxivButton.className = 'library-sidebar-import';
    arxivButton.textContent = 'Open';
    arxivForm.appendChild(arxivInput);
    arxivForm.appendChild(arxivButton);
    arxivForm.addEventListener('submit', function (event) {
      event.preventDefault();
      importArxiv(arxivInput.value);
    });

    var foldersSection = doc.createElement('div');
    foldersSection.className = 'library-sidebar-section';
    var foldersLabel = doc.createElement('p');
    foldersLabel.className = 'library-sidebar-section-label';
    foldersLabel.textContent = 'Folders';
    foldersSection.appendChild(foldersLabel);

    var folderList = doc.createElement('ul');
    folderList.className = 'library-sidebar-folders';
    folderList.setAttribute('aria-label', 'Folders');
    renderFolderRow(doc, folderList, {
      id: ALL_ID,
      name: 'All papers',
      count: papersInFolder(ALL_ID).length,
      icon: 'M5 4.5h9.5A2.5 2.5 0 0 1 17 7v12.5H7.5A2.5 2.5 0 0 1 5 17V4.5zM8.5 8h5M8.5 11h3.5',
      editable: false,
    });
    renderFolderRow(doc, folderList, {
      id: UNFILED_ID,
      name: 'Unfiled',
      count: papersInFolder(UNFILED_ID).length,
      icon: 'M4 7h16v11.5A1.5 1.5 0 0 1 18.5 20h-13A1.5 1.5 0 0 1 4 18.5V7zm0 0 2-3h7l2 3',
      editable: false,
    });
    folders.forEach(function (folder) {
      renderFolderRow(doc, folderList, {
        id: folder.id,
        name: folder.name,
        count: papersInFolder(folder.id).length,
        icon: 'M4 7h16v11.5A1.5 1.5 0 0 1 18.5 20h-13A1.5 1.5 0 0 1 4 18.5V7zm0 0 2-3h7l2 3',
        editable: true,
      });
    });
    foldersSection.appendChild(folderList);

    var papersSection = doc.createElement('div');
    papersSection.className = 'library-sidebar-section library-sidebar-papers-section';
    var papersLabel = doc.createElement('p');
    papersLabel.className = 'library-sidebar-section-label';
    papersLabel.textContent = 'Papers';
    papersSection.appendChild(papersLabel);

    var list = doc.createElement('ul');
    list.className = 'library-sidebar-list';
    list.setAttribute('aria-label', 'Papers');
    var visible = papersInFolder(selectedFolderId);
    if (!papers.length) {
      var emptyItem = doc.createElement('li');
      emptyItem.className = 'library-sidebar-empty';
      emptyItem.setAttribute('role', 'status');
      var emptyTitle = doc.createElement('p');
      emptyTitle.className = 'library-sidebar-empty-title';
      emptyTitle.textContent = 'No papers yet';
      var emptyCopy = doc.createElement('p');
      emptyCopy.className = 'library-sidebar-empty-copy';
      emptyCopy.textContent = 'Import a PDF to add it to this library.';
      var emptyMark = doc.createElement('div');
      emptyMark.className = 'library-sidebar-empty-mark';
      emptyMark.setAttribute('aria-hidden', 'true');
      emptyMark.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M5 4.5h9.5A2.5 2.5 0 0 1 17 7v12.5H7.5A2.5 2.5 0 0 1 5 17V4.5z"/>' +
        '<path d="M5 17a2.5 2.5 0 0 1 2.5-2.5H17"/>' +
        '<path d="M8.5 8h5"/>' +
        '<path d="M8.5 11h3.5"/>' +
        '</svg>';
      emptyItem.appendChild(emptyMark);
      emptyItem.appendChild(emptyTitle);
      emptyItem.appendChild(emptyCopy);
      list.appendChild(emptyItem);
    } else if (!visible.length) {
      var folderEmpty = doc.createElement('li');
      folderEmpty.className = 'library-sidebar-empty is-compact';
      folderEmpty.setAttribute('role', 'status');
      var folderTitle = doc.createElement('p');
      folderTitle.className = 'library-sidebar-empty-title';
      folderTitle.textContent = 'No papers in this folder';
      var folderCopy = doc.createElement('p');
      folderCopy.className = 'library-sidebar-empty-copy';
      folderCopy.textContent = 'Move a paper here from Details.';
      folderEmpty.appendChild(folderTitle);
      folderEmpty.appendChild(folderCopy);
      list.appendChild(folderEmpty);
    } else {
      visible.forEach(function (paper) {
        renderPaperItem(doc, list, paper);
      });
    }
    papersSection.appendChild(list);

    while (sidebar.firstChild) sidebar.removeChild(sidebar.firstChild);
    sidebar.appendChild(header);
    sidebar.appendChild(arxivForm);
    sidebar.appendChild(foldersSection);
    sidebar.appendChild(papersSection);
    sidebar.appendChild(renderDetails(doc));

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
    if (sidebar.getAttribute('data-library-drop') === 'true') return;
    sidebar.setAttribute('data-library-drop', 'true');
    sidebar.addEventListener('dragenter', function (event) {
      event.preventDefault();
      sidebar.classList.add('is-drop-target');
    });
    sidebar.addEventListener('dragover', function (event) {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      sidebar.classList.add('is-drop-target');
    });
    sidebar.addEventListener('dragleave', function (event) {
      if (event.target === sidebar) sidebar.classList.remove('is-drop-target');
    });
    sidebar.addEventListener('drop', function (event) {
      event.preventDefault();
      sidebar.classList.remove('is-drop-target');
      var files =
        event.dataTransfer && event.dataTransfer.files
          ? Array.prototype.slice.call(event.dataTransfer.files)
          : [];
      importFiles(files);
    });
  }

  function refresh() {
    if (!sidebarEl) return Promise.resolve(papers);
    renderLibrary(sidebarEl);
    return Promise.resolve(papers);
  }

  function applyPapers(nextPapers, imported) {
    papers = Array.isArray(nextPapers) ? nextPapers.slice() : [];
    if (imported && imported.length) {
      selectedId = imported[imported.length - 1].id;
      if (selectedFolderId !== ALL_ID && selectedFolderId !== UNFILED_ID) {
        folderByPaper[selectedId] = selectedFolderId;
        writeFolderState();
      }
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
      if (!result || result.canceled) return refresh();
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

  function importArxiv(rawId) {
    var api = libraryApi();
    if (!api || typeof api.importArxiv !== 'function' || importing) {
      setStatus('arXiv import is unavailable.');
      return Promise.resolve(null);
    }
    importing = true;
    setStatus('Opening arXiv PDF…');
    refresh();
    return api.importArxiv(rawId).then(function (paper) {
      importing = false;
      setStatus('');
      return api.list().then(function (listed) {
        return applyPapers(listed, paper ? [paper] : []);
      });
    }).catch(function (error) {
      importing = false;
      setStatus(error && error.message ? error.message : 'arXiv import failed.');
      return refresh();
    });
  }

  function openPaper(id) {
    var paper = papers.find(function (entry) {
      return entry.id === id;
    });
    if (!paper) return Promise.resolve(null);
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
    if (!sidebar) return null;
    sidebarEl = sidebar;
    sidebar.removeAttribute('data-library-drop');
    readFolderState();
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
    addFolder: addFolder,
    movePaper: movePaper,
    getPapers: function () {
      return papers.slice();
    },
    getFolders: function () {
      return folders.slice();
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
