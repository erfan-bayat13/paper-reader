(function (global) {
  'use strict';

  var HOST_ID = 'reader-external-tts';
  var PROVIDERS = [
    { id: 'local', label: 'Local' },
    { id: 'elevenlabs', label: 'ElevenLabs' },
    { id: 'gradium', label: 'Gradium' },
    { id: 'openai', label: 'OpenAI' },
    { id: 'custom', label: 'Custom' },
  ];

  var status = {
    provider: 'local',
    elevenlabsConfigured: false,
    gradiumConfigured: false,
    openaiConfigured: false,
    customConfigured: false,
    customUrl: '',
    customVoice: '',
    providers: {},
    active: { configured: true },
  };

  function api() {
    return global.paperReader && global.paperReader.providers;
  }

  function host() {
    return global.document.getElementById(HOST_ID);
  }

  function setNote(text) {
    var node = host() && host().querySelector('[data-external-tts-note]');
    if (node) node.textContent = text || '';
  }

  function providerReady() {
    if (status.provider === 'local') return true;
    var slot = status.providers && status.providers[status.provider];
    if (status.provider === 'elevenlabs' || status.provider === 'gradium' || status.provider === 'openai') {
      return Boolean(slot && slot.hasKey) || Boolean(status[status.provider + 'Configured']);
    }
    return Boolean(slot && slot.endpoint) || Boolean(status.customConfigured);
  }

  function render() {
    var root = host();
    if (!root) return;
    root.querySelectorAll('[data-tts-provider]').forEach(function (button) {
      button.setAttribute('aria-pressed', button.getAttribute('data-tts-provider') === status.provider ? 'true' : 'false');
    });
    if (status.provider === 'local') {
      setNote('Local voices stay available.');
    } else if (providerReady()) {
      setNote('Keys and endpoints are in Settings.');
    } else {
      setNote('Add this speech key in Settings.');
    }
  }

  function saveProvider() {
    var bridge = api();
    if (!bridge) return Promise.resolve(status);
    return bridge.save({ tts: { provider: status.provider } }).then(function (next) {
      status = (next && next.tts) || status;
      render();
      global.document.dispatchEvent(new CustomEvent('paper-reader:tts-provider', { detail: status }));
      global.document.dispatchEvent(new CustomEvent('paper-reader:providers', { detail: next }));
      return status;
    });
  }

  function applyStatus(next) {
    status = (next && next.tts) || status;
    render();
    global.document.dispatchEvent(new CustomEvent('paper-reader:tts-provider', { detail: status }));
  }

  function mount() {
    var root = host();
    if (!root || root.dataset.mounted === '1') return;
    root.dataset.mounted = '1';
    var doc = root.ownerDocument;
    var label = doc.createElement('p');
    label.className = 'reader-slot-label';
    label.textContent = 'Speech';
    var choices = doc.createElement('div');
    choices.className = 'reader-slot-choices';
    PROVIDERS.forEach(function (provider) {
      var button = doc.createElement('button');
      button.type = 'button';
      button.className = 'reader-slot-choice';
      button.setAttribute('data-tts-provider', provider.id);
      button.textContent = provider.label;
      button.addEventListener('click', function () {
        status.provider = provider.id;
        render();
        saveProvider();
      });
      choices.appendChild(button);
    });
    var note = doc.createElement('p');
    note.className = 'reader-slot-note';
    note.setAttribute('data-external-tts-note', '');
    root.appendChild(label);
    root.appendChild(choices);
    root.appendChild(note);

    var bridge = api();
    if (bridge && typeof bridge.status === 'function') {
      bridge.status().then(function (next) {
        applyStatus(next);
      }).catch(function () {
        render();
      });
    } else {
      render();
    }

    doc.addEventListener('paper-reader:providers', function (event) {
      applyStatus(event.detail);
    });
  }

  global.ExternalTts = {
    mount: mount,
    current: function () {
      return status;
    },
  };

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', mount);
    } else {
      mount();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
