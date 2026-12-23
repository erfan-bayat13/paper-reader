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

  function currentPaperId() {
    return global.PdfViewer && typeof global.PdfViewer.currentPaperId === 'function'
      ? global.PdfViewer.currentPaperId()
      : 'default';
  }

  function renderNotes(panel, snapshot) {
    var doc = panel.ownerDocument;
    var paperId = currentPaperId();
    var notes = ((snapshot && snapshot.notes) || []).filter(function (note) {
      return (note.paperId || 'default') === paperId;
    });

    panel.classList.add(ROOT_CLASS);
    panel.setAttribute('aria-label', 'Notes');

    var header = doc.createElement('div');
    header.className = 'notes-panel-header';

    var heading = doc.createElement('h2');
    heading.className = 'notes-panel-heading';
    heading.textContent = 'Notes';

    var activityHeading = doc.createElement('h3');
    activityHeading.className = 'notes-panel-activity-heading';
    activityHeading.textContent = 'Activity';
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
    status.hidden = !exportStatus;

    exportButton.addEventListener('click', function () {
      var api = global.paperReader && global.paperReader.annotations;
      if (!api || typeof api.exportFile !== 'function') {
        exportStatus = 'Export is unavailable.';
        status.textContent = exportStatus;
        status.hidden = false;
        return;
      }
      exportStatus = 'Exporting…';
      status.textContent = exportStatus;
      status.hidden = false;
      Promise.resolve(api.exportFile())
        .then(function (result) {
          if (!result || result.ok === false) {
            exportStatus = 'Export failed.';
          } else {
            exportStatus =
              'Exported ' + result.notes + ' notes and ' + result.highlights + ' highlights.';
          }
          status.textContent = exportStatus;
          status.hidden = !exportStatus;
        })
        .catch(function () {
          exportStatus = 'Export failed.';
          status.textContent = exportStatus;
          status.hidden = false;
        });
    });

    var composer = doc.createElement('form');
    composer.className = 'notes-panel-composer';

    var field = doc.createElement('textarea');
    field.className = 'notes-panel-input';
    field.rows = 3;
    field.placeholder = 'Write a note';
    field.setAttribute('aria-label', 'Note text');
    field.rows = 2;

    var submit = doc.createElement('button');
    submit.type = 'submit';
    submit.className = 'notes-panel-add';
    submit.textContent = 'Send';

    composer.appendChild(field);
    composer.appendChild(submit);

    function sendNote() {
      var body = field.value.trim();
      if (!body || !storage()) {
        return;
      }
      field.value = '';
      storage()
        .addNote({ body: body, paperId: currentPaperId() })
        .then(function () {
          var next = panel.querySelector('.notes-panel-input');
          if (next) {
            next.value = '';
            next.focus();
          }
        });
    }

    composer.addEventListener('submit', function (event) {
      event.preventDefault();
      sendNote();
    });

    field.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendNote();
      }
    });

    var body = doc.createElement('div');
    body.className = 'notes-panel-body';
    body.setAttribute('role', 'log');
    body.setAttribute('aria-label', 'Notes thread');

    var highlights = ((snapshot && snapshot.highlights) || []).filter(function (item) {
      return (item.paperId || 'default') === paperId;
    });
    var comments = ((snapshot && snapshot.comments) || []).filter(function (item) {
      return (item.paperId || 'default') === paperId;
    });
    var explanations = ((snapshot && snapshot.explanations) || []).filter(function (item) {
      return (item.paperId || 'default') === paperId;
    });
    var activity = [];
    highlights.forEach(function (item) {
      activity.push({
        kind: 'Highlight',
        text: item.text,
        time: item.createdAt,
      });
    });
    comments.forEach(function (item) {
      activity.push({
        kind: 'Comment',
        text: item.body,
        time: item.createdAt,
      });
    });
    explanations.forEach(function (item) {
      activity.push({
        kind: 'Explanation',
        text: item.answer ? item.source + '\n' + item.answer : item.source,
        time: item.createdAt,
      });
    });
    activity.sort(function (a, b) {
      return String(a.time || '').localeCompare(String(b.time || ''));
    });

    var activityList = doc.createElement('ul');
    activityList.className = 'notes-panel-activity';
    activityList.setAttribute('aria-label', 'Activity');
    if (!activity.length) {
      var emptyActivity = doc.createElement('li');
      emptyActivity.className = 'notes-panel-activity-empty';
      emptyActivity.textContent = 'Highlights, comments, and explanations appear here.';
      activityList.appendChild(emptyActivity);
    } else {
      activity.forEach(function (item) {
        var row = doc.createElement('li');
        row.className = 'notes-panel-activity-item';
        var kind = doc.createElement('span');
        kind.className = 'notes-panel-activity-kind';
        kind.textContent = item.kind;
        var text = doc.createElement('p');
        text.className = 'notes-panel-activity-text';
        text.textContent = item.text;
        row.appendChild(kind);
        row.appendChild(text);
        activityList.appendChild(row);
      });
    }

    if (!notes.length) {
      body.appendChild(renderEmpty(doc, 'No notes yet', 'Notes you write while reading stay in this thread.'));
    } else {
      var notesList = doc.createElement('ul');
      notesList.className = 'notes-panel-list';
      notesList.setAttribute('aria-label', 'Saved notes');

      notes.forEach(function (note) {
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

    var draft = '';
    var active = doc.activeElement;
    if (active && panel.contains(active) && active.classList.contains('notes-panel-input')) {
      draft = active.value;
    }

    clearPanel(panel);
    panel.appendChild(header);
    panel.appendChild(status);
    panel.appendChild(activityHeading);
    panel.appendChild(activityList);
    panel.appendChild(body);
    panel.appendChild(composer);
    body.scrollTop = body.scrollHeight;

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

    var viewer = global.document.getElementById('pdf-viewer');
    if (viewer && panel.dataset.paperBound !== '1') {
      panel.dataset.paperBound = '1';
      viewer.addEventListener('pdf-viewer:documentloaded', function () {
        renderNotes(panel, store.getState());
      });
    }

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
