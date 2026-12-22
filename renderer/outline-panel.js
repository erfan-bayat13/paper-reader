/**
 * PDF outline / bookmarks panel.
 * Mounts into #pdf-outline and jumps the viewer to a section destination.
 */
(function (global) {
  'use strict';

  var HOST_ID = 'pdf-outline';
  var ROOT_CLASS = 'outline-panel-root';
  var STYLESHEET_HREF = 'outline-panel.css';

  var state = {
    host: null,
    items: [],
    activeKey: '',
    pageByKey: {},
    destByKey: {},
    jumpKey: '',
  };

  function resolveHost(target) {
    var doc = global.document;
    if (!doc) return null;
    if (!target) return doc.getElementById(HOST_ID);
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

  function itemKey(path) {
    return path.join('.');
  }

  function flatten(items, path, out) {
    (items || []).forEach(function (item, index) {
      var nextPath = path.concat(index);
      out.push({ item: item, path: nextPath, key: itemKey(nextPath) });
      if (item.items && item.items.length) {
        flatten(item.items, nextPath, out);
      }
    });
    return out;
  }

  function destTop(dest) {
    if (!dest || !dest[1]) return null;
    var mode = dest[1].name || String(dest[1]);
    if (mode === 'XYZ') return dest[3];
    if (mode === 'FitH' || mode === 'FitBH') return dest[2];
    if (mode === 'FitR') return dest[5];
    return null;
  }

  function resolveTarget(item) {
    var viewer = global.PdfViewer;
    if (!viewer || !item) return Promise.resolve(null);
    var dest = item.dest;
    if (!dest && item.url) return Promise.resolve(null);
    var doc = viewer.getDocument();
    if (!doc) return Promise.resolve(null);

    var explicitPromise =
      typeof dest === 'string' ? doc.getDestination(dest) : Promise.resolve(dest);

    return explicitPromise.then(function (explicit) {
      if (!explicit || !explicit[0]) return null;
      var pagePromise =
        typeof explicit[0] === 'number'
          ? Promise.resolve(explicit[0] + 1)
          : doc.getPageIndex(explicit[0]).then(function (index) {
              return index + 1;
            });
      return pagePromise.then(function (page) {
        return { page: page, pdfY: destTop(explicit) };
      });
    });
  }

  function setActive(key) {
    state.activeKey = key || '';
    if (!state.host) return;
    var buttons = state.host.querySelectorAll('.outline-panel-link');
    for (var i = 0; i < buttons.length; i += 1) {
      var button = buttons[i];
      var active = button.dataset.key === state.activeKey;
      button.classList.toggle('is-active', active);
      if (active) {
        button.setAttribute('aria-current', 'true');
      } else {
        button.removeAttribute('aria-current');
      }
    }
  }

  function activateForView(pageNumber, pdfY) {
    if (state.jumpKey) {
      setActive(state.jumpKey);
      return;
    }
    var bestKey = '';
    flatten(state.items, [], []).forEach(function (entry) {
      var page = state.pageByKey[entry.key];
      var destY = state.destByKey[entry.key];
      if (!page) return;
      if (page < pageNumber) {
        bestKey = entry.key;
        return;
      }
      if (page === pageNumber) {
        if (typeof pdfY !== 'number' || typeof destY !== 'number' || destY >= pdfY - 2) {
          bestKey = entry.key;
        }
      }
    });
    setActive(bestKey);
  }

  function jumpTo(item, key) {
    var viewer = global.PdfViewer;
    if (!viewer || !item) return;
    if (item.url && !item.dest) return;
    state.jumpKey = key;
    setActive(key);
    Promise.resolve(viewer.goToDestination(item.dest)).then(function () {
      state.jumpKey = '';
      setActive(key);
    });
  }

  function renderEmpty(host, titleText, copyText) {
    var doc = host.ownerDocument;
    var empty = doc.createElement('div');
    empty.className = 'outline-panel-empty';
    empty.setAttribute('role', 'status');

    var title = doc.createElement('p');
    title.className = 'outline-panel-empty-title';
    title.textContent = titleText;

    var copy = doc.createElement('p');
    copy.className = 'outline-panel-empty-copy';
    copy.textContent = copyText;

    empty.appendChild(title);
    empty.appendChild(copy);
    host.appendChild(empty);
  }

  function renderItems(doc, list, items, path) {
    items.forEach(function (item, index) {
      var nextPath = path.concat(index);
      var key = itemKey(nextPath);
      var li = doc.createElement('li');
      li.className = 'outline-panel-item';
      li.setAttribute('role', 'none');

      var row = doc.createElement('div');
      row.className = 'outline-panel-row';

      var hasChildren = Boolean(item.items && item.items.length);
      var twisty = doc.createElement('button');
      twisty.type = 'button';
      twisty.className = 'outline-panel-twisty';
      if (hasChildren) {
        twisty.setAttribute('aria-expanded', 'true');
        twisty.setAttribute('aria-label', 'Collapse ' + item.title);
        twisty.textContent = '▾';
      } else {
        twisty.disabled = true;
        twisty.setAttribute('aria-hidden', 'true');
        twisty.tabIndex = -1;
        twisty.textContent = '';
      }

      var link = doc.createElement('button');
      link.type = 'button';
      link.className = 'outline-panel-link';
      link.dataset.key = key;
      link.setAttribute('role', 'treeitem');
      link.setAttribute('aria-level', String(path.length + 1));
      if (hasChildren) link.setAttribute('aria-expanded', 'true');
      if (item.bold) link.classList.add('is-bold');
      if (item.italic) link.classList.add('is-italic');

      var title = doc.createElement('span');
      title.className = 'outline-panel-title';
      title.textContent = item.title || 'Untitled';

      var page = doc.createElement('span');
      page.className = 'outline-panel-page';
      page.textContent = state.pageByKey[key] ? String(state.pageByKey[key]) : '';

      link.appendChild(title);
      link.appendChild(page);

      if (item.url && !item.dest) {
        link.disabled = true;
        link.title = 'External bookmark';
      } else {
        link.addEventListener('click', function () {
          jumpTo(item, key);
        });
      }

      if (hasChildren) {
        twisty.addEventListener('click', function () {
          var expanded = twisty.getAttribute('aria-expanded') !== 'false';
          twisty.setAttribute('aria-expanded', expanded ? 'false' : 'true');
          twisty.setAttribute('aria-label', (expanded ? 'Expand ' : 'Collapse ') + item.title);
          twisty.textContent = expanded ? '▸' : '▾';
          link.setAttribute('aria-expanded', expanded ? 'false' : 'true');
          var childList = li.querySelector('.outline-panel-children');
          if (childList) childList.hidden = expanded;
        });
      }

      row.appendChild(twisty);
      row.appendChild(link);
      li.appendChild(row);

      if (hasChildren) {
        var childList = doc.createElement('ul');
        childList.className = 'outline-panel-children';
        childList.setAttribute('role', 'group');
        renderItems(doc, childList, item.items, nextPath);
        li.appendChild(childList);
      }

      list.appendChild(li);
    });
  }

  function renderPanel(host) {
    var doc = host.ownerDocument;
    host.classList.add(ROOT_CLASS);
    host.setAttribute('aria-label', 'Outline');

    while (host.firstChild) {
      host.removeChild(host.firstChild);
    }

    var header = doc.createElement('div');
    header.className = 'outline-panel-header';

    var heading = doc.createElement('h2');
    heading.className = 'outline-panel-heading';
    heading.textContent = 'Outline';
    header.appendChild(heading);
    host.appendChild(header);

    if (!global.PdfViewer || !global.PdfViewer.getDocument()) {
      renderEmpty(host, 'No paper open', 'Bookmarks appear here after a paper is opened.');
      return;
    }

    if (!state.items.length) {
      renderEmpty(host, 'No bookmarks', 'This PDF does not include an outline.');
      return;
    }

    var tree = doc.createElement('ul');
    tree.className = 'outline-panel-tree';
    tree.setAttribute('role', 'tree');
    tree.setAttribute('aria-label', 'Bookmarks');
    renderItems(doc, tree, state.items, []);
    host.appendChild(tree);
    setActive(state.activeKey);
  }

  function loadPages(items) {
    var entries = flatten(items, [], []);
    return Promise.all(
      entries.map(function (entry) {
        return resolveTarget(entry.item).then(function (target) {
          if (!target) return;
          state.pageByKey[entry.key] = target.page;
          if (typeof target.pdfY === 'number') {
            state.destByKey[entry.key] = target.pdfY;
          }
        });
      })
    );
  }

  function setOutline(items) {
    state.items = items || [];
    state.pageByKey = {};
    state.destByKey = {};
    state.jumpKey = '';
    state.activeKey = '';
    var host = state.host || resolveHost();
    if (!host) return Promise.resolve();
    renderPanel(host);
    if (!state.items.length) return Promise.resolve();
    return loadPages(state.items).then(function () {
      renderPanel(host);
      if (global.PdfViewer) {
        activateForView(global.PdfViewer.getCurrentPage(), null);
      }
    });
  }

  function mountOutlinePanel(target) {
    var host = resolveHost(target);
    if (!host) return null;
    ensureStylesheet(host.ownerDocument);
    state.host = host;
    renderPanel(host);
    return host;
  }

  function bindViewer() {
    var viewer = global.document.getElementById('pdf-viewer');
    if (!viewer) return;

    viewer.addEventListener('pdf-viewer:documentloaded', function (event) {
      var outline = (event.detail && event.detail.outline) || [];
      mountOutlinePanel();
      setOutline(outline);
    });

    viewer.addEventListener('pdf-viewer:documentclosed', function () {
      setOutline([]);
    });

    viewer.addEventListener('pdf-viewer:pagechange', function (event) {
      var detail = event.detail || {};
      if (detail.pageNumber) activateForView(detail.pageNumber, detail.pdfY);
    });
  }

  function autoMount() {
    mountOutlinePanel();
    bindViewer();
    if (global.PdfViewer && global.PdfViewer.getDocument()) {
      setOutline(global.PdfViewer.getOutline());
    }
  }

  var api = {
    mount: mountOutlinePanel,
    hostId: HOST_ID,
    setOutline: setOutline,
  };

  global.OutlinePanel = api;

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
