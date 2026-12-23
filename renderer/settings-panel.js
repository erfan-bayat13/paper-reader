(function (global) {
  'use strict';

  var HOST_ID = 'settings-panel';
  var catalog = { chat: [], speech: [] };
  var status = { chat: { provider: 'openai', providers: {} }, tts: { provider: 'local', providers: {} } };

  function api() {
    return global.paperReader && global.paperReader.providers;
  }

  function host() {
    return global.document.getElementById(HOST_ID);
  }

  function groupStatus(group) {
    return group === 'speech' ? status.tts || {} : status.chat || {};
  }

  function providerList(group) {
    return group === 'speech' ? catalog.speech || [] : catalog.chat || [];
  }

  function findProvider(group, id) {
    var list = providerList(group);
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) return list[i];
    }
    return list[0] || null;
  }

  function slotFor(group, id) {
    var current = groupStatus(group);
    return (current.providers && current.providers[id]) || {};
  }

  function setNote(group, text, isError) {
    var node = host() && host().querySelector('[data-settings-note="' + group + '"]');
    if (!node) return;
    node.textContent = text || '';
    node.classList.toggle('is-error', Boolean(isError));
  }

  function fillForm(group) {
    var root = host();
    if (!root) return;
    var current = groupStatus(group);
    var spec = findProvider(group, current.provider);
    var slot = slotFor(group, current.provider);
    root.querySelectorAll('[data-settings-provider="' + group + '"]').forEach(function (button) {
      button.setAttribute('aria-pressed', button.getAttribute('data-provider-id') === current.provider ? 'true' : 'false');
    });
    var fields = root.querySelector('[data-settings-fields="' + group + '"]');
    var key = root.querySelector('[data-settings-key="' + group + '"]');
    var endpoint = root.querySelector('[data-settings-endpoint="' + group + '"]');
    var model = root.querySelector('[data-settings-model="' + group + '"]');
    var voice = root.querySelector('[data-settings-voice="' + group + '"]');
    var needsFields = Boolean(
      spec && (spec.keyRequired || spec.endpointRequired || spec.modelRequired || (group === 'speech' && spec.id !== 'local'))
    );
    if (fields) fields.hidden = !needsFields;
    if (key) {
      key.hidden = !(spec && (spec.keyRequired || spec.id === 'custom'));
      key.type = 'password';
      key.value = '';
      key.placeholder = slot.hasKey
        ? 'Key saved on this computer'
        : spec && spec.id === 'gradium'
          ? 'Gradium API key'
          : 'API key';
    }
    if (endpoint) {
      endpoint.hidden = !(spec && spec.endpointRequired);
      endpoint.value = slot.endpoint || (spec && spec.defaultEndpoint) || '';
    }
    if (model) {
      model.hidden = !(spec && spec.modelRequired);
      model.value = slot.model || (spec && spec.defaultModel) || '';
    }
    if (voice) {
      voice.hidden = !(group === 'speech' && spec && spec.id !== 'local');
      voice.value = slot.voice || current.customVoice || '';
    }
  }

  function render() {
    fillForm('chat');
    fillForm('speech');
  }

  function saveGroup(group) {
    var root = host();
    var bridge = api();
    if (!root || !bridge) return Promise.resolve(status);
    var current = groupStatus(group);
    var spec = findProvider(group, current.provider);
    var key = ((root.querySelector('[data-settings-key="' + group + '"]') || {}).value || '').trim();
    var endpoint = ((root.querySelector('[data-settings-endpoint="' + group + '"]') || {}).value || '').trim();
    var model = ((root.querySelector('[data-settings-model="' + group + '"]') || {}).value || '').trim();
    var voice = ((root.querySelector('[data-settings-voice="' + group + '"]') || {}).value || '').trim();
    var slot = { endpoint: endpoint };
    if (key) slot.key = key;
    if (spec && spec.modelRequired) slot.model = model;
    if (group === 'speech' && spec && spec.id !== 'local') slot.voice = voice;
    var payload = {};
    if (group === 'chat') {
      payload.chat = { provider: current.provider, providers: {} };
      payload.chat.providers[current.provider] = slot;
    } else {
      payload.tts = { provider: current.provider, providers: {} };
      if (current.provider !== 'local') payload.tts.providers[current.provider] = slot;
      if (voice) payload.tts.customVoice = voice;
    }
    return bridge.save(payload).then(function (next) {
      status = next || status;
      var keyField = root.querySelector('[data-settings-key="' + group + '"]');
      if (keyField) keyField.value = '';
      render();
      var savedSlot = slotFor(group, groupStatus(group).provider);
      setNote(group, savedSlot.hasKey ? 'Key saved on this computer.' : 'Saved on this computer.', false);
      global.document.dispatchEvent(new CustomEvent('paper-reader:providers', { detail: status }));
      if (group === 'speech') {
        global.document.dispatchEvent(new CustomEvent('paper-reader:tts-provider', { detail: status.tts }));
      }
      return status;
    }).catch(function (error) {
      setNote(group, error && error.message ? error.message : 'Could not save settings.', true);
    });
  }

  function buildGroup(doc, group, title) {
    var section = doc.createElement('section');
    section.className = 'settings-group';
    section.setAttribute('aria-label', title);
    var heading = doc.createElement('h2');
    heading.textContent = title;
    var choices = doc.createElement('div');
    choices.className = 'settings-choices';
    providerList(group).forEach(function (provider) {
      var button = doc.createElement('button');
      button.type = 'button';
      button.className = 'settings-choice';
      button.setAttribute('data-settings-provider', group);
      button.setAttribute('data-provider-id', provider.id);
      button.textContent = provider.name;
      button.addEventListener('click', function () {
        if (group === 'chat') status.chat.provider = provider.id;
        else status.tts.provider = provider.id;
        fillForm(group);
        saveGroup(group);
      });
      choices.appendChild(button);
    });
    var fields = doc.createElement('div');
    fields.className = 'settings-fields';
    fields.setAttribute('data-settings-fields', group);
    function addField(kind, type, placeholder, label) {
      var wrap = doc.createElement('label');
      wrap.className = 'settings-field';
      wrap.setAttribute('data-settings-field', kind);
      var caption = doc.createElement('span');
      caption.textContent = label;
      var input = doc.createElement('input');
      input.type = type;
      input.placeholder = placeholder;
      input.setAttribute('data-settings-' + kind, group);
      input.setAttribute('aria-label', title + ' ' + label);
      input.spellcheck = false;
      if (type === 'password') {
        input.autocomplete = 'new-password';
        input.setAttribute('autocapitalize', 'off');
      }
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') saveGroup(group);
      });
      input.addEventListener('change', function () {
        saveGroup(group);
      });
      wrap.appendChild(caption);
      wrap.appendChild(input);
      fields.appendChild(wrap);
    }
    addField('key', 'password', 'API key', 'API key');
    addField('endpoint', 'text', 'https://', 'Endpoint');
    addField('model', 'text', 'Model', 'Model');
    addField('voice', 'text', 'Voice', 'Voice');
    var save = doc.createElement('button');
    save.type = 'button';
    save.className = 'settings-save';
    save.textContent = 'Save';
    save.addEventListener('click', function () {
      saveGroup(group);
    });
    var note = doc.createElement('p');
    note.className = 'settings-note';
    note.setAttribute('data-settings-note', group);
    section.appendChild(heading);
    section.appendChild(choices);
    section.appendChild(fields);
    section.appendChild(save);
    section.appendChild(note);
    return section;
  }

  function mount() {
    var root = host();
    if (!root || root.dataset.mounted === '1') return;
    root.dataset.mounted = '1';
    var doc = root.ownerDocument;
    var intro = doc.createElement('div');
    intro.className = 'settings-intro';
    var title = doc.createElement('h1');
    title.textContent = 'Settings';
    var copy = doc.createElement('p');
    copy.textContent = 'API keys and endpoints stay on this computer. The reader never asks for a key.';
    intro.appendChild(title);
    intro.appendChild(copy);
    root.appendChild(intro);

    var bridge = api();
    var ready = Promise.resolve();
    if (bridge && typeof bridge.catalog === 'function') {
      ready = bridge.catalog().then(function (next) {
        catalog = next || catalog;
      });
    }
    ready
      .then(function () {
        root.appendChild(buildGroup(doc, 'chat', 'Chat'));
        root.appendChild(buildGroup(doc, 'speech', 'Speech'));
        if (bridge && typeof bridge.status === 'function') {
          return bridge.status().then(function (next) {
            status = next || status;
            render();
          });
        }
        render();
      })
      .catch(function () {
        render();
      });

    doc.addEventListener('paper-reader:providers', function (event) {
      if (event.detail) status = event.detail;
      render();
    });
  }

  global.SettingsPanel = { mount: mount, refresh: render };

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', mount);
    } else {
      mount();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
