/**
 * Colored highlights for the PDF.js word layer.
 * Color choice is applied when the reader marks selected text.
 */
(function (global) {
  'use strict';

  var VIEWER_ID = 'pdf-viewer';
  var PRESET_COLORS = [
    { id: 'yellow', label: 'Yellow', value: '#ffe566' },
    { id: 'green', label: 'Green', value: '#b6e89a' },
    { id: 'blue', label: 'Blue', value: '#9fd4f5' },
    { id: 'pink', label: 'Pink', value: '#f7b6d2' },
    { id: 'orange', label: 'Orange', value: '#ffc48a' },
  ];

  var state = {
    color: PRESET_COLORS[0].value,
    customColor: '#c9b6f5',
    editingId: null,
  };

  var ui = {
    toolbar: null,
    palette: null,
    customInput: null,
    status: null,
  };

  function doc() {
    return global.document;
  }

  function viewerEl() {
    return doc() ? doc().getElementById(VIEWER_ID) : null;
  }

  function store() {
    return global.AnnotationStorage;
  }

  function normalizeColor(value) {
    if (typeof value !== 'string') return null;
    var color = value.trim().toLowerCase();
    if (color === 'yellow') return PRESET_COLORS[0].value;
    if (/^#[0-9a-f]{6}$/.test(color)) return color;
    if (/^#[0-9a-f]{3}$/.test(color)) {
      return '#' + color[1] + color[1] + color[2] + color[2] + color[3] + color[3];
    }
    return null;
  }

  function colorLabel(value) {
    var match = PRESET_COLORS.filter(function (item) {
      return item.value === value;
    })[0];
    return match ? match.label : 'Custom';
  }

  function setStatus(message) {
    if (ui.status) ui.status.textContent = message || '';
  }

  function currentSelection() {
    var viewer = viewerEl();
    var selection = global.getSelection && global.getSelection();
    if (!viewer || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
      return null;
    }
    var range = selection.getRangeAt(0);
    if (!viewer.contains(range.commonAncestorContainer)) return null;
    var text = range.toString().replace(/\s+/g, ' ').trim();
    if (!text) return null;
    return range;
  }

  function hidePalette() {
    if (!ui.palette) return;
    ui.palette.hidden = true;
    state.editingId = null;
  }

  function dismissSelection() {
    var selection = global.getSelection && global.getSelection();
    if (selection && selection.rangeCount) selection.removeAllRanges();
    hidePalette();
  }

  function placePalette(rect) {
    var palette = ui.palette;
    if (!palette) return;
    palette.hidden = false;
    var width = palette.offsetWidth || 168;
    var height = palette.offsetHeight || 44;
    var left = rect.left + rect.width / 2 - width / 2;
    var top = rect.top - height - 8;
    var maxLeft = global.innerWidth - width - 8;
    if (left < 8) left = 8;
    if (left > maxLeft) left = Math.max(8, maxLeft);
    if (top < 8) top = rect.bottom + 8;
    palette.style.left = Math.round(left) + 'px';
    palette.style.top = Math.round(top) + 'px';
  }

  function syncSwatchState(container) {
    if (!container) return;
    Array.prototype.forEach.call(container.querySelectorAll('[data-color]'), function (button) {
      var selected = button.getAttribute('data-color') === state.color;
      button.setAttribute('aria-checked', selected ? 'true' : 'false');
      button.classList.toggle('is-selected', selected);
    });
    var custom = container.querySelector('.highlight-custom');
    if (custom) {
      var customSelected =
        state.color === state.customColor &&
        !PRESET_COLORS.some(function (item) {
          return item.value === state.color;
        });
      custom.classList.toggle('is-selected', customSelected);
      custom.style.setProperty('--highlight-color', state.customColor);
    }
  }

  function syncToolbar() {
    syncSwatchState(ui.toolbar);
    if (ui.customInput) ui.customInput.value = state.customColor;
  }

  function syncPalette() {
    syncSwatchState(ui.palette);
    var clear = ui.palette && ui.palette.querySelector('.highlight-clear');
    if (clear) clear.hidden = !state.editingId;
  }

  function selectedText() {
    var selection = global.getSelection && global.getSelection();
    var text = selection ? String(selection.toString() || '').replace(/\s+/g, ' ').trim() : '';
    if (text) return text;
    var selected =
      global.PdfViewer && global.PdfViewer.getSelection ? global.PdfViewer.getSelection() : null;
    return selected && selected.text ? selected.text : '';
  }

  function formulaSlice(text) {
    var source = String(text || '').replace(/\s+/g, ' ').trim();
    if (!source) return '';
    var looksMath = /[=+\-−∑∫√^_]|\\[a-zA-Z]+/.test(source);
    if (looksMath) {
      var proseAt = source.search(/\s(?:where|with|that is|because|since)\b/i);
      if (proseAt > 6 && /=/.test(source.slice(0, proseAt))) {
        source = source.slice(0, proseAt).trim();
      }
    }
    if (source.length <= 220 && looksMath) return source;
    var match = source.match(/[A-Za-z][A-Za-z0-9]*\s*\([^)]{0,40}\)\s*=\s*[^.]{3,140}/);
    if (match) return match[0].trim();
    match = source.match(/[^=]{0,40}=\s*[^.]{3,120}/);
    return match ? match[0].trim() : source;
  }

  function toLatex(text) {
    var source = formulaSlice(text);
    if (!source) return '';
    var map = {
      '−': '-',
      '–': '-',
      '×': '\\times ',
      '·': '\\cdot ',
      '≤': '\\leq ',
      '≥': '\\geq ',
      '≠': '\\neq ',
      '≈': '\\approx ',
      '∞': '\\infty ',
      '∑': '\\sum ',
      '∏': '\\prod ',
      '∫': '\\int ',
      '∂': '\\partial ',
      '∇': '\\nabla ',
      '√': '\\sqrt ',
      α: '\\alpha ',
      β: '\\beta ',
      γ: '\\gamma ',
      δ: '\\delta ',
      ε: '\\epsilon ',
      θ: '\\theta ',
      λ: '\\lambda ',
      μ: '\\mu ',
      π: '\\pi ',
      σ: '\\sigma ',
      φ: '\\phi ',
      ω: '\\omega ',
      Γ: '\\Gamma ',
      Δ: '\\Delta ',
      Θ: '\\Theta ',
      Λ: '\\Lambda ',
      Σ: '\\Sigma ',
      Φ: '\\Phi ',
      Ω: '\\Omega ',
    };
    var out = '';
    for (var i = 0; i < source.length; i += 1) {
      var ch = source[i];
      out += map[ch] || ch;
    }
    out = out.replace(/\s+/g, ' ').trim();
    if (/^\$\$[\s\S]+\$\$$/.test(out) || /^\$[^$]+\$/.test(out) || /\\begin\{/.test(out)) {
      return out;
    }
    return '$' + out + '$';
  }

  function copyLatexFromSelection() {
    var converted = toLatex(selectedText());
    if (!converted) {
      setStatus('Select a formula to copy LaTeX.');
      return Promise.resolve('');
    }
    var nativeClipboard = global.paperReader && global.paperReader.clipboard;
    if (nativeClipboard && typeof nativeClipboard.writeText === 'function') {
      return nativeClipboard.writeText(converted).then(
        function (ok) {
          setStatus(ok === false ? 'Could not copy LaTeX.' : 'Copied formula as LaTeX.');
          return ok === false ? '' : converted;
        },
        function () {
          setStatus('Could not copy LaTeX.');
          return '';
        }
      );
    }
    var clipboard = global.navigator && global.navigator.clipboard;
    if (!clipboard || !clipboard.writeText) {
      setStatus('Could not copy LaTeX.');
      return Promise.resolve('');
    }
    return clipboard.writeText(converted).then(
      function () {
        setStatus('Copied formula as LaTeX.');
        return converted;
      },
      function () {
        setStatus('Could not copy LaTeX.');
        return '';
      }
    );
  }

  function explainSelection() {
    var text = selectedText();
    hidePalette();
    if (text && global.PaperChat && typeof global.PaperChat.ask === 'function') {
      global.PaperChat.ask('Explain this passage:\n\n' + text, {
        explanation: true,
        source: text,
      });
    }
  }

  function markSelection(color) {
    var viewer = global.PdfViewer;
    if (!viewer || typeof viewer.highlightSelection !== 'function') {
      return Promise.resolve(null);
    }
    return viewer.highlightSelection(color);
  }

  function applyColor(color) {
    var next = normalizeColor(color);
    if (!next) return;
    state.color = next;
    if (
      !PRESET_COLORS.some(function (item) {
        return item.value === next;
      })
    ) {
      state.customColor = next;
    }
    syncToolbar();

    var annotations = store();
    if (state.editingId && annotations && typeof annotations.updateHighlight === 'function') {
      var editingId = state.editingId;
      annotations.updateHighlight(editingId, { color: next }).then(function () {
        setStatus(colorLabel(next) + ' highlight updated.');
        hidePalette();
      });
      return;
    }

    if (!currentSelection()) {
      setStatus(colorLabel(next) + ' selected. Mark text to use it.');
      hidePalette();
      return;
    }

    markSelection(next).then(function (highlight) {
      if (highlight) {
        setStatus('Marked with ' + colorLabel(next).toLowerCase() + '.');
      }
      hidePalette();
    });
  }

  function showPaletteForSelection() {
    var range = currentSelection();
    if (!range) {
      if (!state.editingId) hidePalette();
      return;
    }
    state.editingId = null;
    placePalette(range.getBoundingClientRect());
    syncPalette();
  }

  function showPaletteForMark(span) {
    var id = span.getAttribute('data-highlight-id');
    if (!id) return;
    state.editingId = id;
    var existing = normalizeColor(span.getAttribute('data-color'));
    if (existing) state.color = existing;
    placePalette(span.getBoundingClientRect());
    syncPalette();
  }

  function makeSwatch(color) {
    var button = doc().createElement('button');
    button.type = 'button';
    button.className = 'highlight-swatch';
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-label', color.label);
    button.setAttribute('data-color', color.value);
    button.style.setProperty('--highlight-color', color.value);
    button.title = color.label;
    button.addEventListener('mousedown', function (event) {
      event.preventDefault();
    });
    button.addEventListener('click', function () {
      applyColor(color.value);
    });
    return button;
  }

  function buildColorGroup() {
    var group = doc().createElement('div');
    group.className = 'highlight-colors';
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'Highlight color');

    PRESET_COLORS.forEach(function (color) {
      group.appendChild(makeSwatch(color));
    });

    var custom = doc().createElement('label');
    custom.className = 'highlight-custom';
    custom.title = 'Custom color';
    custom.style.setProperty('--highlight-color', state.customColor);

    var customText = doc().createElement('span');
    customText.className = 'highlight-custom-label';
    customText.textContent = 'Custom';

    var input = doc().createElement('input');
    input.type = 'color';
    input.className = 'highlight-custom-input';
    input.value = state.customColor;
    input.setAttribute('aria-label', 'Custom highlight color');
    input.addEventListener('mousedown', function (event) {
      event.stopPropagation();
    });
    input.addEventListener('input', function () {
      applyColor(input.value);
    });

    custom.appendChild(input);
    custom.appendChild(customText);
    group.appendChild(custom);
    return group;
  }

  function mountToolbar() {
    var viewer = viewerEl();
    if (!viewer) return;
    var toolbar = viewer.querySelector('.pdf-viewer-toolbar');
    if (!toolbar) return;
    var existing = toolbar.querySelector('.highlight-toolbar');
    if (existing) {
      ui.toolbar = existing;
      ui.status = existing.querySelector('.highlight-status');
      ui.customInput = existing.querySelector('.highlight-custom-input');
      syncToolbar();
      return;
    }

    var wrap = doc().createElement('div');
    wrap.className = 'highlight-toolbar';

    var label = doc().createElement('span');
    label.className = 'highlight-toolbar-label';
    label.textContent = 'Color';
    wrap.appendChild(label);
    wrap.appendChild(buildColorGroup());

    var status = doc().createElement('span');
    status.className = 'highlight-status';
    status.setAttribute('role', 'status');
    wrap.appendChild(status);

    toolbar.appendChild(wrap);
    ui.toolbar = wrap;
    ui.status = status;
    ui.customInput = wrap.querySelector('.highlight-custom-input');
    syncToolbar();
  }

  function mountPalette() {
    if (ui.palette && ui.palette.isConnected) return;
    var palette = doc().createElement('div');
    palette.className = 'highlight-palette';
    palette.hidden = true;
    palette.setAttribute('role', 'dialog');
    palette.setAttribute('aria-label', 'Choose highlight color');
    palette.appendChild(buildColorGroup());

    var clear = doc().createElement('button');
    clear.type = 'button';
    clear.className = 'highlight-clear';
    clear.textContent = 'Clear';
    clear.hidden = true;
    clear.addEventListener('mousedown', function (event) {
      event.preventDefault();
    });
    clear.addEventListener('click', function () {
      var annotations = store();
      if (!state.editingId || !annotations) return;
      annotations.removeHighlight(state.editingId).then(function () {
        setStatus('Highlight cleared.');
        hidePalette();
      });
    });
    palette.appendChild(clear);

    doc().body.appendChild(palette);
    ui.palette = palette;
  }

  function onPointerUp(event) {
    if (event.target.closest && event.target.closest('.highlight-palette, .highlight-toolbar')) {
      return;
    }
    var mark = event.target.closest && event.target.closest('.pdf-word.is-highlighted');
    var viewer = viewerEl();
    if (mark && viewer && viewer.contains(mark) && !currentSelection()) {
      showPaletteForMark(mark);
      return;
    }
    global.setTimeout(showPaletteForSelection, 0);
  }

  function bind() {
    var viewer = viewerEl();
    if (!viewer || viewer.getAttribute('data-highlights-bound') === 'true') return;
    viewer.setAttribute('data-highlights-bound', 'true');
    viewer.addEventListener('mouseup', onPointerUp);
    viewer.addEventListener('keyup', function (event) {
      if (event.key === 'Shift' || event.key.indexOf('Arrow') === 0) {
        showPaletteForSelection();
      }
    });
    viewer.addEventListener('pdf-viewer:documentloaded', function () {
      mountToolbar();
    });
    doc().addEventListener('keydown', function (event) {
      if (event.key === 'Escape') hidePalette();
    });
    doc().addEventListener('mousedown', function (event) {
      if (!ui.palette || ui.palette.hidden) return;
      if (
        event.target.closest &&
        event.target.closest('.highlight-palette, .pdf-word.is-highlighted')
      ) {
        return;
      }
      hidePalette();
    });
  }

  function mountHighlights() {
    if (!doc()) return null;
    mountToolbar();
    mountPalette();
    bind();
    return {
      colors: PRESET_COLORS.slice(),
      getColor: function () {
        return state.color;
      },
      setColor: applyColor,
      resolveColor: normalizeColor,
    };
  }

  var api = {
    mount: mountHighlights,
    colors: PRESET_COLORS,
    getColor: function () {
      return state.color;
    },
    resolveColor: normalizeColor,
    dismissSelection: dismissSelection,
    selectedText: selectedText,
    toLatex: toLatex,
    copyLatexFromSelection: copyLatexFromSelection,
    explainSelection: explainSelection,
  };

  global.PaperHighlights = api;

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', mountHighlights);
    } else {
      mountHighlights();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
