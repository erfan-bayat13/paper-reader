/**
 * Explain a selected figure, table, or formula from a Ctrl-drag region.
 * Sends the request into the existing Ask the paper thread.
 */
(function (global) {
  'use strict';

  var MIN_SIZE = 12;
  var state = {
    dragging: false,
    pageEl: null,
    startX: 0,
    startY: 0,
    box: null,
    action: null,
    regionText: '',
  };

  function doc() {
    return global.document;
  }

  function viewerEl() {
    return doc() && doc().getElementById('pdf-viewer');
  }

  function ensureBox() {
    if (state.box && state.box.isConnected) return state.box;
    var box = doc().createElement('div');
    box.className = 'pdf-region-box';
    box.hidden = true;
    doc().body.appendChild(box);
    state.box = box;
    return box;
  }

  function ensureAction() {
    if (state.action && state.action.isConnected) return state.action;
    var action = doc().createElement('div');
    action.className = 'pdf-region-action';
    action.hidden = true;
    action.setAttribute('role', 'dialog');
    action.setAttribute('aria-label', 'Explain region');
    var button = doc().createElement('button');
    button.type = 'button';
    button.className = 'pdf-region-explain';
    button.textContent = 'Explain';
    button.addEventListener('mousedown', function (event) {
      event.preventDefault();
    });
    button.addEventListener('click', function () {
      var text = state.regionText;
      hideAction();
      if (global.PaperChat && typeof global.PaperChat.ask === 'function') {
        var prompt = text
          ? 'Explain this figure, table, or formula:\n\n' + text
          : 'Explain the selected figure, table, or formula from this paper.';
        global.PaperChat.ask(prompt, {
          explanation: true,
          source: text || 'Selected region',
        });
      }
    });
    action.appendChild(button);
    doc().body.appendChild(action);
    state.action = action;
    return action;
  }

  function hideBox() {
    if (state.box) state.box.hidden = true;
  }

  function hideAction() {
    if (state.action) state.action.hidden = true;
    state.regionText = '';
  }

  function placeBox(left, top, width, height) {
    var box = ensureBox();
    box.hidden = false;
    box.style.left = Math.round(left) + 'px';
    box.style.top = Math.round(top) + 'px';
    box.style.width = Math.round(width) + 'px';
    box.style.height = Math.round(height) + 'px';
  }

  function pageFromPoint(x, y) {
    var viewer = viewerEl();
    if (!viewer) return null;
    var pages = viewer.querySelectorAll('.pdf-page');
    for (var i = 0; i < pages.length; i += 1) {
      var rect = pages[i].getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
        return pages[i];
      }
    }
    return null;
  }

  function regionText(pageEl, rect) {
    if (!pageEl) return '';
    var words = pageEl.querySelectorAll('.pdf-word');
    var parts = [];
    for (var i = 0; i < words.length; i += 1) {
      var wordRect = words[i].getBoundingClientRect();
      var overlap =
        wordRect.left < rect.right &&
        wordRect.right > rect.left &&
        wordRect.top < rect.bottom &&
        wordRect.bottom > rect.top;
      if (overlap) parts.push(words[i].textContent || '');
    }
    var text = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (text) return text;
    var pageRect = pageEl.getBoundingClientRect();
    var nearby = [];
    for (var j = 0; j < words.length; j += 1) {
      var near = words[j].getBoundingClientRect();
      var close =
        near.bottom >= rect.top - 36 &&
        near.top <= rect.bottom + 48 &&
        near.right >= pageRect.left &&
        near.left <= pageRect.right;
      if (close) nearby.push(words[j].textContent || '');
    }
    return nearby.join(' ').replace(/\s+/g, ' ').trim();
  }

  function showAction(rect) {
    var action = ensureAction();
    action.hidden = false;
    var width = action.offsetWidth || 84;
    var height = action.offsetHeight || 32;
    var left = rect.left + rect.width / 2 - width / 2;
    var top = rect.bottom + 8;
    if (left < 8) left = 8;
    if (left + width > global.innerWidth - 8) left = Math.max(8, global.innerWidth - width - 8);
    if (top + height > global.innerHeight - 8) top = Math.max(8, rect.top - height - 8);
    action.style.left = Math.round(left) + 'px';
    action.style.top = Math.round(top) + 'px';
  }

  function onMouseDown(event) {
    if (!(event.ctrlKey || event.metaKey) || event.button !== 0) return;
    var pageEl = pageFromPoint(event.clientX, event.clientY);
    if (!pageEl) return;
    event.preventDefault();
    hideAction();
    state.dragging = true;
    state.pageEl = pageEl;
    state.startX = event.clientX;
    state.startY = event.clientY;
    placeBox(event.clientX, event.clientY, 0, 0);
  }

  function onMouseMove(event) {
    if (!state.dragging) return;
    var left = Math.min(state.startX, event.clientX);
    var top = Math.min(state.startY, event.clientY);
    placeBox(left, top, Math.abs(event.clientX - state.startX), Math.abs(event.clientY - state.startY));
  }

  function onMouseUp(event) {
    if (!state.dragging) return;
    state.dragging = false;
    var left = Math.min(state.startX, event.clientX);
    var top = Math.min(state.startY, event.clientY);
    var width = Math.abs(event.clientX - state.startX);
    var height = Math.abs(event.clientY - state.startY);
    hideBox();
    if (width < MIN_SIZE || height < MIN_SIZE) return;
    var rect = { left: left, top: top, right: left + width, bottom: top + height, width: width, height: height };
    state.regionText = regionText(state.pageEl, rect);
    showAction(rect);
  }

  function bind() {
    var viewer = viewerEl();
    if (!viewer || viewer.getAttribute('data-explain-bound') === 'true') return;
    viewer.setAttribute('data-explain-bound', 'true');
    viewer.addEventListener('mousedown', onMouseDown);
    doc().addEventListener('mousemove', onMouseMove);
    doc().addEventListener('mouseup', onMouseUp);
    doc().addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        state.dragging = false;
        hideBox();
        hideAction();
      }
    });
    doc().addEventListener('mousedown', function (event) {
      if (!state.action || state.action.hidden) return;
      if (event.target.closest && event.target.closest('.pdf-region-action')) return;
      hideAction();
    });
  }

  function mount() {
    if (!doc()) return;
    ensureBox();
    ensureAction();
    bind();
  }

  global.PaperExplain = { mount: mount };

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', mount);
    } else {
      mount();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
