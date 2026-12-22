/**
 * Self-contained library sidebar.
 * Mounts into #library-sidebar and shows an empty library state.
 * No PDF rendering, TTS, or highlights.
 */
(function (global) {
  'use strict';

  var SIDEBAR_ID = 'library-sidebar';
  var ROOT_CLASS = 'library-sidebar-root';

  function resolveSidebar(target) {
    if (!target) {
      return global.document ? global.document.getElementById(SIDEBAR_ID) : null;
    }
    if (typeof target === 'string') {
      return global.document.querySelector(target);
    }
    return target;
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

  function renderEmptyLibrary(sidebar) {
    var doc = sidebar.ownerDocument;

    sidebar.classList.add(ROOT_CLASS);
    sidebar.setAttribute('aria-label', 'Library');

    var header = doc.createElement('div');
    header.className = 'library-sidebar-header';

    var heading = doc.createElement('h2');
    heading.className = 'library-sidebar-heading';
    heading.textContent = 'Library';
    header.appendChild(heading);

    var list = doc.createElement('ul');
    list.className = 'library-sidebar-list';
    list.setAttribute('aria-label', 'Papers');

    var emptyItem = doc.createElement('li');
    emptyItem.className = 'library-sidebar-empty';
    emptyItem.setAttribute('role', 'status');

    var title = doc.createElement('p');
    title.className = 'library-sidebar-empty-title';
    title.textContent = 'No papers yet';

    var copy = doc.createElement('p');
    copy.className = 'library-sidebar-empty-copy';
    copy.textContent = 'Papers you add will appear in this library.';

    emptyItem.appendChild(createEmptyMark(doc));
    emptyItem.appendChild(title);
    emptyItem.appendChild(copy);
    list.appendChild(emptyItem);

    while (sidebar.firstChild) {
      sidebar.removeChild(sidebar.firstChild);
    }
    sidebar.appendChild(header);
    sidebar.appendChild(list);
  }

  function mountLibrarySidebar(target) {
    var sidebar = resolveSidebar(target);
    if (!sidebar) {
      return null;
    }
    renderEmptyLibrary(sidebar);
    return sidebar;
  }

  function autoMount() {
    mountLibrarySidebar();
  }

  var api = {
    mount: mountLibrarySidebar,
    sidebarId: SIDEBAR_ID,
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
