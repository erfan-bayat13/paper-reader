(function (global) {
  'use strict';

  var HOST_ID = 'reader-chat';
  var history = [];
  var status = {
    provider: 'openai',
    openaiConfigured: false,
    customConfigured: false,
    customUrl: '',
    model: 'gpt-4o-mini',
    ollamaUrl: 'http://127.0.0.1:11434',
    ollamaModel: 'llama3.2',
  };

  function api() {
    return global.paperReader || {};
  }

  function host() {
    return global.document.getElementById(HOST_ID);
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
      empty.className = 'reader-chat-line is-empty';
      empty.textContent = 'Questions and answers appear here.';
      list.appendChild(empty);
    }
    history.forEach(function (item) {
      var row = list.ownerDocument.createElement('p');
      row.className = 'reader-chat-line is-' + item.role;
      row.textContent = item.content;
      list.appendChild(row);
    });
    list.scrollTop = list.scrollHeight;
  }

  function render() {
    var root = host();
    if (!root) return;
    root.querySelectorAll('[data-chat-provider]').forEach(function (button) {
      button.setAttribute('aria-pressed', button.getAttribute('data-chat-provider') === status.provider ? 'true' : 'false');
    });
    var key = root.querySelector('[data-chat-key]');
    var url = root.querySelector('[data-chat-url]');
    var model = root.querySelector('[data-chat-model]');
    if (key) key.hidden = status.provider === 'ollama';
    if (url) {
      url.hidden = status.provider === 'openai';
      url.placeholder = status.provider === 'ollama' ? 'Local model URL' : 'Chat API URL';
      url.value = status.provider === 'ollama' ? status.ollamaUrl : status.customUrl;
    }
    if (model) {
      model.hidden = true;
      model.value = status.provider === 'ollama' ? status.ollamaModel : status.model;
    }
    if (key) {
      key.placeholder =
        status.provider === 'openai' && status.openaiConfigured
          ? 'Key saved locally'
          : status.provider === 'custom' && status.customConfigured
            ? 'Key saved locally'
            : 'API key';
    }
  }

  function saveSettings() {
    var root = host();
    var providers = api().providers;
    if (!root || !providers) return Promise.resolve(status);
    var key = (root.querySelector('[data-chat-key]') || {}).value || '';
    var url = (root.querySelector('[data-chat-url]') || {}).value || '';
    var model = (root.querySelector('[data-chat-model]') || {}).value || '';
    var payload = { chat: { provider: status.provider } };
    if (status.provider === 'openai') {
      if (key) payload.chat.openaiKey = key;
      if (model) payload.chat.model = model;
    } else if (status.provider === 'ollama') {
      if (url) payload.chat.ollamaUrl = url;
      if (model) payload.chat.ollamaModel = model;
    } else {
      if (key) payload.chat.customKey = key;
      if (url) payload.chat.customUrl = url;
      if (model) payload.chat.model = model;
    }
    return providers.save(payload).then(function (next) {
      status = (next && next.chat) || status;
      if (root.querySelector('[data-chat-key]')) root.querySelector('[data-chat-key]').value = '';
      render();
      return status;
    });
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

  function ask() {
    var root = host();
    var chat = api().chat;
    var field = root && root.querySelector('[data-chat-question]');
    var question = field ? String(field.value || '').trim() : '';
    if (!question) return;
    if (!chat || typeof chat.ask !== 'function') {
      setNote('Paper chat is only available in the desktop app.', true);
      return;
    }
    setNote('Reading the paper…', false);
    paperText()
      .then(function (text) {
        return chat.ask({ question: question, paperText: text, history: history });
      })
      .then(function (result) {
        if (!result || result.ok === false) {
          throw new Error((result && result.error) || 'Chat failed');
        }
        history.push({ role: 'user', content: question });
        history.push({ role: 'assistant', content: result.answer });
        if (field) field.value = '';
        renderHistory();
        setNote('', false);
      })
      .catch(function (error) {
        setNote(error && error.message ? error.message : 'Chat failed', true);
      });
  }

  function mount() {
    var root = host();
    if (!root || root.dataset.mounted === '1') return;
    root.dataset.mounted = '1';
    var doc = root.ownerDocument;
    var label = doc.createElement('p');
    label.className = 'reader-slot-label';
    label.textContent = 'Ask the paper';
    var choices = doc.createElement('div');
    choices.className = 'reader-slot-choices';
    [
      { id: 'openai', label: 'OpenAI' },
      { id: 'ollama', label: 'Local' },
      { id: 'custom', label: 'Other' },
    ].forEach(function (provider) {
      var button = doc.createElement('button');
      button.type = 'button';
      button.className = 'reader-slot-choice';
      button.setAttribute('data-chat-provider', provider.id);
      button.textContent = provider.label;
      button.addEventListener('click', function () {
        status.provider = provider.id;
        render();
        saveSettings();
      });
      choices.appendChild(button);
    });
    var fields = doc.createElement('div');
    fields.className = 'reader-slot-fields';
    var url = doc.createElement('input');
    url.type = 'text';
    url.setAttribute('data-chat-url', '');
    var key = doc.createElement('input');
    key.type = 'password';
    key.setAttribute('data-chat-key', '');
    key.autocomplete = 'off';
    var model = doc.createElement('input');
    model.type = 'text';
    model.setAttribute('data-chat-model', '');
    model.placeholder = 'Model';
    function saveOnCommit(field) {
      field.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') saveSettings();
      });
      field.addEventListener('change', saveSettings);
    }
    saveOnCommit(url);
    saveOnCommit(key);
    saveOnCommit(model);
    fields.appendChild(url);
    fields.appendChild(key);
    fields.appendChild(model);
    var log = doc.createElement('div');
    log.className = 'reader-chat-log';
    log.setAttribute('data-chat-log', '');
    var question = doc.createElement('input');
    question.type = 'text';
    question.className = 'reader-chat-input';
    question.setAttribute('data-chat-question', '');
    question.placeholder = 'Ask about this paper';
    question.setAttribute('aria-label', 'Ask about this paper');
    question.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') ask();
    });
    var note = doc.createElement('p');
    note.className = 'reader-slot-note';
    note.setAttribute('data-chat-note', '');
    root.appendChild(label);
    root.appendChild(choices);
    root.appendChild(fields);
    root.appendChild(log);
    root.appendChild(question);
    root.appendChild(note);
    renderHistory();

    var providers = api().providers;
    if (providers && typeof providers.status === 'function') {
      providers.status().then(function (next) {
        status = (next && next.chat) || status;
        render();
      }).catch(render);
    } else {
      render();
    }
  }

  global.PaperChat = { mount: mount };

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', mount);
    } else {
      mount();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
