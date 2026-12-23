(function (global) {
  'use strict';

  var HOST_ID = 'reader-chat';
  var history = [];
  var status = {
    provider: 'openai',
    providers: {},
    active: { configured: false },
  };
  var catalog = [];

  function api() {
    return global.paperReader || {};
  }

  function host() {
    return global.document.getElementById(HOST_ID);
  }

  function providerName(id) {
    for (var i = 0; i < catalog.length; i++) {
      if (catalog[i].id === id) return catalog[i].name;
    }
    return id === 'ollama' ? 'Local' : id;
  }

  function setNote(text, isError) {
    var node = host() && host().querySelector('[data-chat-note]');
    if (!node) return;
    node.textContent = text || '';
    node.classList.toggle('is-error', Boolean(isError));
  }

  function renderHistory() {
    var list = host() && host().querySelector('[data-chat-log]');
    if (!list) return;
    list.textContent = '';
    if (!history.length) {
      var empty = list.ownerDocument.createElement('p');
      empty.className = 'reader-chat-empty';
      empty.textContent = 'Ask a question about this paper.';
      list.appendChild(empty);
    }
    history.forEach(function (item) {
      var row = list.ownerDocument.createElement('div');
      row.className = 'reader-chat-bubble is-' + item.role;
      row.textContent = item.content;
      list.appendChild(row);
    });
    list.scrollTop = list.scrollHeight;
  }

  function render() {
    var root = host();
    if (!root) return;
    var meta = root.querySelector('[data-chat-provider-label]');
    if (meta) {
      meta.textContent = providerName(status.provider);
    }
  }

  function paperText() {
    var pdf = global.PdfViewer && global.PdfViewer.getDocument && global.PdfViewer.getDocument();
    var paper = global.PdfViewer && global.PdfViewer.currentPaper && global.PdfViewer.currentPaper();
    var source = global.ReaderChrome && global.ReaderChrome.ttsSource ? global.ReaderChrome.ttsSource() : 'pdf';
    if (source === 'arxiv' && paper && paper.id && api().library && api().library.readTtsText) {
      return api().library.readTtsText(paper.id).then(function (text) {
        if (text) return text;
        return extractPdfText(pdf);
      });
    }
    return extractPdfText(pdf);
  }

  function extractPdfText(pdf) {
    if (!pdf) return Promise.resolve('');
    var pages = [];
    var chain = Promise.resolve();
    for (var i = 1; i <= pdf.numPages; i += 1) {
      (function (pageNumber) {
        chain = chain.then(function () {
          return pdf.getPage(pageNumber).then(function (page) {
            return page.getTextContent();
          }).then(function (content) {
            pages.push(
              (content.items || [])
                .map(function (item) {
                  return item.str || '';
                })
                .join(' ')
            );
          });
        });
      })(i);
    }
    return chain.then(function () {
      return pages.join('\n');
    });
  }

  function paperId() {
    return global.PdfViewer && global.PdfViewer.currentPaperId
      ? global.PdfViewer.currentPaperId()
      : 'default';
  }

  function ask(preset, options) {
    var root = host();
    var chat = api().chat;
    var field = root && root.querySelector('[data-chat-question]');
    var question = preset != null ? String(preset || '').trim() : field ? String(field.value || '').trim() : '';
    var explanation = options && options.explanation ? options : null;
    if (!question) return;
    if (!chat || typeof chat.ask !== 'function') {
      setNote('Paper chat is only available in the desktop app.', true);
      return;
    }
    var pendingHistory = history.slice();
    history.push({ role: 'user', content: question });
    if (field && preset == null) field.value = '';
    renderHistory();
    setNote('Reading the paper…', false);
    var explanationId = '';
    var store = global.AnnotationStorage;
    var recorded = Promise.resolve();
    if (explanation && store && typeof store.addExplanation === 'function') {
      recorded = store
        .addExplanation({
          paperId: paperId(),
          source: explanation.source || question,
          question: question,
          answer: '',
        })
        .then(function (saved) {
          explanationId = saved && saved.id ? saved.id : '';
        })
        .catch(function () {
          explanationId = '';
        });
    }
    recorded
      .then(function () {
        return paperText();
      })
      .then(function (text) {
        return chat.ask({ question: question, paperText: text, history: pendingHistory });
      })
      .then(function (result) {
        if (!result || result.ok === false) {
          throw new Error((result && result.error) || 'Chat failed');
        }
        history.push({ role: 'assistant', content: result.answer });
        renderHistory();
        setNote('', false);
        if (explanationId && store && typeof store.updateExplanation === 'function') {
          store.updateExplanation(explanationId, { answer: result.answer });
        }
      })
      .catch(function (error) {
        history.pop();
        renderHistory();
        if (field && preset == null) field.value = question;
        setNote(error && error.message ? error.message : 'Chat failed', true);
      });
  }

  function applyStatus(next) {
    status = (next && next.chat) || status;
    render();
  }

  function mount() {
    var root = host();
    if (!root || root.dataset.mounted === '1') return;
    root.dataset.mounted = '1';
    var doc = root.ownerDocument;
    var header = doc.createElement('div');
    header.className = 'reader-chat-header';
    var label = doc.createElement('p');
    label.className = 'reader-slot-label';
    label.textContent = 'Ask the paper';
    var meta = doc.createElement('button');
    meta.type = 'button';
    meta.className = 'reader-chat-provider';
    meta.setAttribute('data-chat-provider-label', '');
    meta.title = 'Chat provider settings';
    meta.addEventListener('click', function () {
      if (global.ReaderChrome && global.ReaderChrome.setSettingsOpen) {
        global.ReaderChrome.setSettingsOpen(true);
      }
    });
    header.appendChild(label);
    header.appendChild(meta);

    var log = doc.createElement('div');
    log.className = 'reader-chat-thread';
    log.setAttribute('data-chat-log', '');
    log.setAttribute('aria-live', 'polite');

    var starters = doc.createElement('div');
    starters.className = 'reader-chat-starters';
    starters.setAttribute('role', 'group');
    starters.setAttribute('aria-label', 'Starter questions');
    [
      { label: 'Core idea', question: 'What is the core idea of this paper?' },
      { label: 'Prior work', question: 'How does this paper differ from prior work?' },
      { label: 'Limitations', question: 'What are the limitations of this paper?' },
    ].forEach(function (item) {
      var button = doc.createElement('button');
      button.type = 'button';
      button.className = 'reader-chat-starter';
      button.textContent = item.label;
      button.title = item.question;
      button.addEventListener('click', function () {
        ask(item.question);
      });
      starters.appendChild(button);
    });

    var composer = doc.createElement('div');
    composer.className = 'reader-chat-composer';
    var question = doc.createElement('input');
    question.type = 'text';
    question.className = 'reader-chat-input';
    question.setAttribute('data-chat-question', '');
    question.placeholder = 'Ask about this paper';
    question.setAttribute('aria-label', 'Ask about this paper');
    question.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') ask();
    });
    composer.appendChild(question);

    var note = doc.createElement('p');
    note.className = 'reader-slot-note';
    note.setAttribute('data-chat-note', '');

    root.appendChild(header);
    root.appendChild(log);
    root.appendChild(starters);
    root.appendChild(composer);
    root.appendChild(note);
    renderHistory();

    var providers = api().providers;
    var ready = Promise.resolve();
    if (providers && typeof providers.catalog === 'function') {
      ready = providers.catalog().then(function (next) {
        catalog = (next && next.chat) || [];
      });
    }
    ready
      .then(function () {
        if (providers && typeof providers.status === 'function') {
          return providers.status().then(applyStatus);
        }
        render();
      })
      .catch(render);

    doc.addEventListener('paper-reader:providers', function (event) {
      applyStatus(event.detail);
    });
  }

  global.PaperChat = { mount: mount, ask: ask };

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', mount);
    } else {
      mount();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
