/**
 * Notes panel.
 * Lists saved notes and highlights, and writes new notes to local storage.
 */
(function (global) {
  'use strict';

  var PANEL_ID = 'notes-panel';
  var ROOT_CLASS = 'notes-panel-root';
  var STYLESHEET_HREF = 'notes-panel.css';
  var unsubscribe = null;
  var exportStatus = '';

  function resolvePanel(target) {
    var doc = global.document;
    if (!doc) return null;
    if (!target) return doc.getElementById(PANEL_ID);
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

  function storage() {
    return global.AnnotationStorage;
  }

  function formatTime(iso) {
    var date = iso ? new Date(iso) : null;
    if (!date || Number.isNaN(date.getTime())) {
      return '';
    }
    return date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }

  function clearPanel(panel) {
    while (panel.firstChild) {
      panel.removeChild(panel.firstChild);
    }
  }

  function renderEmpty(doc, titleText, copyText) {
    var empty = doc.createElement('div');
    empty.className = 'notes-panel-empty';
    empty.setAttribute('role', 'status');

    var title = doc.createElement('p');
    title.className = 'notes-panel-empty-title';
    title.textContent = titleText;

    var copy = doc.createElement('p');
    copy.className = 'notes-panel-empty-copy';
    copy.textContent = copyText;

    empty.appendChild(title);
    empty.appendChild(copy);
    return empty;
  }

  function renderNotes(panel, snapshot) {
    var doc = panel.ownerDocument;
    var notes = (snapshot && snapshot.notes) || [];
    var highlights = (snapshot && snapshot.highlights) || [];

    panel.classList.add(ROOT_CLASS);
    panel.setAttribute('aria-label', 'Notes');

    var header = doc.createElement('div');
    header.className = 'notes-panel-header';

    var heading = doc.createElement('h2');
    heading.className = 'notes-panel-heading';
    heading.textContent = 'Notes';
    header.appendChild(heading);

    var exportButton = doc.createElement('button');
    exportButton.type = 'button';
    exportButton.className = 'notes-panel-export';
    exportButton.textContent = 'Export';
    exportButton.setAttribute('aria-label', 'Export notes and highlights');
    header.appendChild(exportButton);

    var status = doc.createElement('p');
    status.className = 'notes-panel-export-status';
    status.setAttribute('role', 'status');
    status.textContent = exportStatus;

    exportButton.addEventListener('click', function () {
      var api = global.paperReader && global.paperReader.annotations;
      if (!api || typeof api.exportFile !== 'function') {
        exportStatus = 'Export is unavailable.';
        status.textContent = exportStatus;
        return;
      }
      exportStatus = 'Exporting…';
      status.textContent = exportStatus;
      Promise.resolve(api.exportFile())
        .then(function (result) {
          if (!result || result.ok === false) {
            exportStatus = 'Export failed.';
          } else {
            exportStatus =
              'Exported ' + result.notes + ' notes and ' + result.highlights + ' highlights.';
          }
          status.textContent = exportStatus;
        })
        .catch(function () {
          exportStatus = 'Export failed.';
          status.textContent = exportStatus;
        });
    });

    var composer = doc.createElement('form');
    composer.className = 'notes-panel-composer';

    var field = doc.createElement('textarea');
    field.className = 'notes-panel-input';
    field.rows = 3;
    field.placeholder = 'Add a note';
    field.setAttribute('aria-label', 'Note text');

    var submit = doc.createElement('button');
    submit.type = 'submit';
    submit.className = 'notes-panel-add';
    submit.textContent = 'Add note';

    composer.appendChild(field);
    composer.appendChild(submit);

    composer.addEventListener('submit', function (event) {
      event.preventDefault();
      var body = field.value.trim();
      if (!body || !storage()) {
        return;
      }
      storage()
        .addNote({ body: body })
        .then(function () {
          field.value = '';
          field.focus();
        });
    });

    var body = doc.createElement('div');
    body.className = 'notes-panel-body';

    if (!notes.length && !highlights.length) {
      body.appendChild(
        renderEmpty(doc, 'No notes yet', 'Notes and highlights you add while reading will appear here.')
      );
    } else {
      if (notes.length) {
        var notesList = doc.createElement('ul');
        notesList.className = 'notes-panel-list';
        notesList.setAttribute('aria-label', 'Saved notes');

        notes
          .slice()
          .reverse()
          .forEach(function (note) {
            var item = doc.createElement('li');
            item.className = 'notes-panel-item';
            item.dataset.noteId = note.id;

            var text = doc.createElement('p');
            text.className = 'notes-panel-item-body';
            text.textContent = note.body;

            var meta = doc.createElement('div');
            meta.className = 'notes-panel-item-meta';

            var time = doc.createElement('span');
            time.className = 'notes-panel-item-time';
            time.textContent = formatTime(note.updatedAt || note.createdAt);

            var remove = doc.createElement('button');
            remove.type = 'button';
            remove.className = 'notes-panel-remove';
            remove.textContent = 'Delete';
            remove.setAttribute('aria-label', 'Delete note');
            remove.addEventListener('click', function () {
              if (storage()) {
                storage().removeNote(note.id);
              }
            });

            meta.appendChild(time);
            meta.appendChild(remove);
            item.appendChild(text);
            item.appendChild(meta);
            notesList.appendChild(item);
          });

        body.appendChild(notesList);
      }

      if (highlights.length) {
        var highlightHeading = doc.createElement('h3');
        highlightHeading.className = 'notes-panel-subheading';
        highlightHeading.textContent = 'Highlights';
        body.appendChild(highlightHeading);

        var highlightList = doc.createElement('ul');
        highlightList.className = 'notes-panel-list notes-panel-highlights';
        highlightList.setAttribute('aria-label', 'Saved highlights');

        highlights
          .slice()
          .reverse()
          .forEach(function (highlight) {
            var item = doc.createElement('li');
            item.className = 'notes-panel-item notes-panel-highlight';
            item.dataset.highlightId = highlight.id;

            var text = doc.createElement('p');
            text.className = 'notes-panel-item-body';
            text.textContent = highlight.text;

            var meta = doc.createElement('div');
            meta.className = 'notes-panel-item-meta';

            var time = doc.createElement('span');
            time.className = 'notes-panel-item-time';
            time.textContent = formatTime(highlight.createdAt);

            var remove = doc.createElement('button');
            remove.type = 'button';
            remove.className = 'notes-panel-remove';
            remove.textContent = 'Delete';
            remove.setAttribute('aria-label', 'Delete highlight');
            remove.addEventListener('click', function () {
              if (storage()) {
                storage().removeHighlight(highlight.id);
              }
            });

            meta.appendChild(time);
            meta.appendChild(remove);
            item.appendChild(text);
            item.appendChild(meta);
            highlightList.appendChild(item);
          });

        body.appendChild(highlightList);
      }
    }

    var draft = '';
    var active = doc.activeElement;
    if (active && panel.contains(active) && active.classList.contains('notes-panel-input')) {
      draft = active.value;
    }

    clearPanel(panel);
    panel.appendChild(header);
    panel.appendChild(status);
    panel.appendChild(composer);
    panel.appendChild(body);

    if (draft) {
      field.value = draft;
      field.focus();
    }
  }

  function mountNotesPanel(target) {
    var panel = resolvePanel(target);
    if (!panel) return null;
    ensureStylesheet(panel.ownerDocument);

    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }

    var store = storage();
    if (!store) {
      renderNotes(panel, { notes: [], highlights: [] });
      return panel;
    }

    unsubscribe = store.subscribe(function (snapshot) {
      renderNotes(panel, snapshot);
    });

    store.ready().then(function (snapshot) {
      renderNotes(panel, snapshot);
    });

    return panel;
  }

  function autoMount() {
    mountNotesPanel();
  }

  var api = {
    mount: mountNotesPanel,
    panelId: PANEL_ID,
  };

  global.NotesPanel = api;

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
