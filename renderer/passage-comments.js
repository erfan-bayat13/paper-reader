/**
 * Passage comments bound to highlighted PDF text.
 * Mounts into the PDF viewer margin, separate from #notes-panel.
 * A comment can be saved only against a highlight id.
 */
(function (global) {
  'use strict';

  var TOOLBAR_ID = 'passage-comment-toolbar';
  var CARD_ID = 'passage-comment-card';
  var MARGIN_ID = 'pdf-comment-margin';
  var state = {
    activeHighlightId: null,
    draftHighlightId: null,
    bound: false,
  };

  function doc() {
    return global.document;
  }

  function store() {
    return global.AnnotationStorage;
  }

  function notesPanel() {
    return doc() && doc().getElementById('notes-panel');
  }

  function margin() {
    return doc() && doc().getElementById(MARGIN_ID);
  }

  function viewerEl() {
    return doc() && doc().getElementById('pdf-viewer');
  }

  function paperId() {
    return global.PdfViewer && global.PdfViewer.currentPaperId
      ? global.PdfViewer.currentPaperId()
      : 'default';
  }

  function highlights() {
    var annotations = store();
    var all = annotations ? annotations.getState().highlights || [] : [];
    var id = paperId();
    return all.filter(function (item) {
      return (item.paperId || 'default') === id;
    });
  }

  function comments() {
    var annotations = store();
    var all = annotations ? annotations.getState().comments || [] : [];
    var id = paperId();
    return all.filter(function (item) {
      return (item.paperId || 'default') === id;
    });
  }

  function commentsFor(highlightId) {
    return comments().filter(function (comment) {
      return comment.highlightId === highlightId;
    });
  }

  function highlightRecord(highlightId) {
    var list = highlights();
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].id === highlightId) return list[i];
    }
    return global.PdfViewer && global.PdfViewer.getHighlight
      ? global.PdfViewer.getHighlight(highlightId)
      : null;
  }

  function markCommentState() {
    var viewer = viewerEl();
    if (!viewer) return;
    viewer.querySelectorAll('.pdf-word.is-highlighted').forEach(function (span) {
      var id = span.getAttribute('data-highlight-id');
      var hasComment = commentsFor(id).length > 0;
      span.classList.toggle('has-comment', hasComment);
      span.classList.toggle('is-comment-active', id === state.activeHighlightId);
    });
  }

  function hideToolbar() {
    var toolbar = doc().getElementById(TOOLBAR_ID);
    if (toolbar) toolbar.hidden = true;
  }

  function hideCard() {
    var card = doc().getElementById(CARD_ID);
    if (card) card.hidden = true;
    state.draftHighlightId = null;
  }

  function placeFloating(el, rect) {
    var top = Math.max(8, rect.bottom + 8);
    var left = Math.min(global.innerWidth - el.offsetWidth - 8, Math.max(8, rect.left));
    if (top + el.offsetHeight > global.innerHeight - 8) {
      top = Math.max(8, rect.top - el.offsetHeight - 8);
    }
    el.style.top = top + 'px';
    el.style.left = left + 'px';
  }

  function currentSelectionRect() {
    var selection = doc().getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    var rect = selection.getRangeAt(0).getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    return rect;
  }

  function showToolbar() {
    var selected = global.PdfViewer && global.PdfViewer.getSelection && global.PdfViewer.getSelection();
    var native = doc().getSelection && doc().getSelection();
    var nativeText = native && !native.isCollapsed ? String(native.toString() || '').trim() : '';
    var toolbar = doc().getElementById(TOOLBAR_ID);
    if (!toolbar) return;
    if (!selected && !nativeText) {
      toolbar.hidden = true;
      return;
    }
    toolbar.hidden = false;
    var rect = currentSelectionRect();
    if (rect) placeFloating(toolbar, rect);
  }

  function currentColor() {
    return (
      (global.PaperHighlights && global.PaperHighlights.getColor && global.PaperHighlights.getColor()) ||
      '#ffe566'
    );
  }

  function ensureHighlightFromSelection() {
    if (!global.PdfViewer || !global.PdfViewer.highlightSelection) {
      return Promise.resolve(null);
    }
    return global.PdfViewer.highlightSelection(currentColor());
  }

  function formatTime(iso) {
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function renderThreadItem(comment) {
    var item = doc().createElement('div');
    item.className = 'passage-comment-item';
    item.setAttribute('data-comment-id', comment.id);

    var body = doc().createElement('p');
    body.className = 'passage-comment-body';
    body.textContent = comment.body;

    var meta = doc().createElement('div');
    meta.className = 'passage-comment-meta';

    var time = doc().createElement('time');
    time.dateTime = comment.createdAt;
    time.textContent = formatTime(comment.createdAt);

    var remove = doc().createElement('button');
    remove.type = 'button';
    remove.className = 'passage-comment-delete';
    remove.textContent = 'Delete';
    remove.addEventListener('click', function () {
      deleteComment(comment.id);
    });

    meta.appendChild(time);
    meta.appendChild(remove);
    item.appendChild(body);
    item.appendChild(meta);
    return item;
  }

  function openCommentCard(highlightId) {
    var record = highlightRecord(highlightId);
    if (!record) return;
    state.activeHighlightId = highlightId;
    state.draftHighlightId = highlightId;
    markCommentState();
    renderMargin();

    var card = doc().getElementById(CARD_ID);
    if (!card) return;
    var quote = card.querySelector('.passage-comment-quote');
    var thread = card.querySelector('.passage-comment-thread');
    var input = card.querySelector('textarea');
    quote.textContent = record.text;
    while (thread.firstChild) thread.removeChild(thread.firstChild);
    commentsFor(highlightId).forEach(function (comment) {
      thread.appendChild(renderThreadItem(comment));
    });
    input.value = '';
    card.hidden = false;

    var viewer = viewerEl();
    var mark =
      viewer && viewer.querySelector('.pdf-word.is-highlighted[data-highlight-id="' + highlightId + '"]');
    var rect = mark ? mark.getBoundingClientRect() : { top: 80, bottom: 100, left: 80 };
    placeFloating(card, rect);
    input.focus();
  }

  function saveDraft() {
    var card = doc().getElementById(CARD_ID);
    var highlightId = state.draftHighlightId;
    var annotations = store();
    if (!card || !highlightId || !annotations) return;
    if (!highlightRecord(highlightId)) return;
    var input = card.querySelector('textarea');
    var body = String(input.value || '').trim();
    if (!body) return;
    annotations
      .addComment({
        highlightId: highlightId,
        paperId: paperId(),
        body: body,
      })
      .then(function () {
        input.value = '';
        hideCard();
        markCommentState();
        renderMargin();
      });
  }

  function deleteComment(commentId) {
    var annotations = store();
    if (!annotations) return;
    annotations.removeComment(commentId).then(function () {
      markCommentState();
      renderMargin();
      if (state.activeHighlightId) openCommentCard(state.activeHighlightId);
    });
  }

  function renderMargin() {
    var host = margin();
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);

    var commented = highlights().filter(function (item) {
      return commentsFor(item.id).length > 0;
    });

    if (!commented.length) {
      host.hidden = true;
      return;
    }

    host.hidden = false;
    var header = doc().createElement('div');
    header.className = 'passage-comments-header';
    var heading = doc().createElement('h2');
    heading.textContent = 'Comments';
    header.appendChild(heading);
    host.appendChild(header);

    commented.forEach(function (item) {
      var card = doc().createElement('article');
      card.className = 'passage-comment-margin-card';
      if (item.id === state.activeHighlightId) card.classList.add('is-active');
      card.setAttribute('data-highlight-id', item.id);
      card.tabIndex = 0;

      var quote = doc().createElement('blockquote');
      quote.textContent = item.text;

      var list = doc().createElement('ul');
      commentsFor(item.id).forEach(function (comment) {
        var li = doc().createElement('li');
        li.textContent = comment.body;
        list.appendChild(li);
      });

      card.appendChild(quote);
      card.appendChild(list);
      card.addEventListener('click', function () {
        openCommentCard(item.id);
      });
      card.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          openCommentCard(item.id);
        }
      });
      host.appendChild(card);
    });
  }

  function buildChrome() {
    var documentRef = doc();
    if (documentRef.getElementById(TOOLBAR_ID)) return;

    var toolbar = documentRef.createElement('div');
    toolbar.id = TOOLBAR_ID;
    toolbar.className = 'passage-comment-toolbar';
    toolbar.hidden = true;
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', 'Passage markup');

    var highlightBtn = documentRef.createElement('button');
    highlightBtn.type = 'button';
    highlightBtn.dataset.action = 'highlight';
    highlightBtn.textContent = 'Highlight';

    var commentBtn = documentRef.createElement('button');
    commentBtn.type = 'button';
    commentBtn.dataset.action = 'comment';
    commentBtn.textContent = 'Comment';

    var explainBtn = documentRef.createElement('button');
    explainBtn.type = 'button';
    explainBtn.dataset.action = 'explain';
    explainBtn.textContent = 'Explain';

    var latexBtn = documentRef.createElement('button');
    latexBtn.type = 'button';
    latexBtn.dataset.action = 'latex';
    latexBtn.textContent = 'Copy LaTeX';

    toolbar.appendChild(highlightBtn);
    toolbar.appendChild(commentBtn);
    toolbar.appendChild(explainBtn);
    toolbar.appendChild(latexBtn);
    documentRef.body.appendChild(toolbar);

    var card = documentRef.createElement('div');
    card.id = CARD_ID;
    card.className = 'passage-comment-card';
    card.hidden = true;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Comment on highlighted passage');

    var label = documentRef.createElement('p');
    label.className = 'passage-comment-card-label';
    label.textContent = 'Comment on highlight';

    var quote = documentRef.createElement('blockquote');
    quote.className = 'passage-comment-quote';

    var thread = documentRef.createElement('div');
    thread.className = 'passage-comment-thread';

    var input = documentRef.createElement('textarea');
    input.rows = 3;
    input.placeholder = 'Write a comment on this highlighted passage';
    input.setAttribute('aria-label', 'Comment text');

    var actions = documentRef.createElement('div');
    actions.className = 'passage-comment-actions';

    var cancel = documentRef.createElement('button');
    cancel.type = 'button';
    cancel.dataset.action = 'cancel';
    cancel.textContent = 'Cancel';

    var save = documentRef.createElement('button');
    save.type = 'button';
    save.dataset.action = 'save';
    save.textContent = 'Save';

    actions.appendChild(cancel);
    actions.appendChild(save);
    card.appendChild(label);
    card.appendChild(quote);
    card.appendChild(thread);
    card.appendChild(input);
    card.appendChild(actions);
    documentRef.body.appendChild(card);

    highlightBtn.addEventListener('mousedown', function (event) {
      event.preventDefault();
    });
    commentBtn.addEventListener('mousedown', function (event) {
      event.preventDefault();
    });
    explainBtn.addEventListener('mousedown', function (event) {
      event.preventDefault();
    });
    latexBtn.addEventListener('mousedown', function (event) {
      event.preventDefault();
    });

    highlightBtn.addEventListener('click', function () {
      ensureHighlightFromSelection().then(function () {
        hideToolbar();
      });
    });

    commentBtn.addEventListener('click', function () {
      ensureHighlightFromSelection().then(function (info) {
        hideToolbar();
        if (info) openCommentCard(info.id);
      });
    });

    explainBtn.addEventListener('click', function () {
      hideToolbar();
      if (global.PaperHighlights && global.PaperHighlights.explainSelection) {
        global.PaperHighlights.explainSelection();
      }
    });

    latexBtn.addEventListener('click', function () {
      hideToolbar();
      if (global.PaperHighlights && global.PaperHighlights.copyLatexFromSelection) {
        global.PaperHighlights.copyLatexFromSelection();
      }
    });

    cancel.addEventListener('click', function () {
      hideCard();
      state.activeHighlightId = null;
      markCommentState();
      renderMargin();
    });

    save.addEventListener('click', saveDraft);

    input.addEventListener('keydown', function (event) {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        saveDraft();
      }
    });
  }

  function onPaperClick(event) {
    var mark = event.target.closest && event.target.closest('.pdf-word.is-highlighted');
    if (!mark) return;
    var highlightId = mark.getAttribute('data-highlight-id');
    if (!highlightId) return;
    if (commentsFor(highlightId).length) {
      openCommentCard(highlightId);
    }
  }

  function bind() {
    var viewer = viewerEl();
    if (!viewer || state.bound) return;
    state.bound = true;

    viewer.addEventListener('mouseup', function () {
      global.setTimeout(showToolbar, 0);
    });
    viewer.addEventListener('keyup', function () {
      global.setTimeout(showToolbar, 0);
    });
    viewer.addEventListener('click', onPaperClick);
    viewer.addEventListener('pdf-viewer:documentloaded', function () {
      markCommentState();
      renderMargin();
    });

    doc().addEventListener('mousedown', function (event) {
      var toolbar = doc().getElementById(TOOLBAR_ID);
      var card = doc().getElementById(CARD_ID);
      if (
        toolbar &&
        !toolbar.hidden &&
        !toolbar.contains(event.target) &&
        !viewer.contains(event.target)
      ) {
        hideToolbar();
      }
      if (
        card &&
        !card.hidden &&
        !card.contains(event.target) &&
        !(event.target.closest && event.target.closest('.pdf-word.is-highlighted')) &&
        !(event.target.closest && event.target.closest('.passage-comment-margin-card'))
      ) {
        hideCard();
      }
    });

    doc().addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        hideToolbar();
        hideCard();
      }
    });

    var annotations = store();
    if (annotations) {
      annotations.subscribe(function () {
        markCommentState();
        renderMargin();
      });
    }
  }

  function assertSeparatedFromNotes() {
    var panel = notesPanel();
    if (!panel) return true;
    return !panel.querySelector('.passage-comment-card, .passage-comment-margin-card, [data-comment-id]');
  }

  function mountPassageComments() {
    if (!doc()) return null;
    buildChrome();
    bind();
    markCommentState();
    renderMargin();
    return {
      comments: comments(),
      highlights: highlights(),
      separatedFromNotes: assertSeparatedFromNotes(),
    };
  }

  var api = {
    mount: mountPassageComments,
    list: comments,
    commentsForHighlight: commentsFor,
    separatedFromNotes: assertSeparatedFromNotes,
  };

  global.PassageComments = api;

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', mountPassageComments);
    } else {
      mountPassageComments();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
