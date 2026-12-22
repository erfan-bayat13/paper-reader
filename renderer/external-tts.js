(function (global) {
  'use strict';

  var HOST_ID = 'reader-external-tts';
  var PROVIDERS = [
    { id: 'local', label: 'Local' },
    { id: 'elevenlabs', label: 'ElevenLabs' },
    { id: 'openai', label: 'OpenAI' },
    { id: 'custom', label: 'Other' },
  ];

  var status = {
    provider: 'local',
    elevenlabsConfigured: false,
    openaiConfigured: false,
    customConfigured: false,
    customUrl: '',
    customVoice: '',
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

  function render() {
    var root = host();
    if (!root) return;
    root.querySelectorAll('[data-tts-provider]').forEach(function (button) {
      button.setAttribute('aria-pressed', button.getAttribute('data-tts-provider') === status.provider ? 'true' : 'false');
    });
    var fields = root.querySelector('[data-external-tts-fields]');
    if (fields) fields.hidden = status.provider === 'local';
    var key = root.querySelector('[data-tts-key]');
    var url = root.querySelector('[data-tts-url]');
    var voice = root.querySelector('[data-tts-custom-voice]');
    if (url) url.hidden = status.provider !== 'custom';
    if (voice) voice.hidden = status.provider !== 'custom';
    if (key) {
      key.hidden = status.provider === 'local';
      key.placeholder =
        status.provider === 'elevenlabs' && status.elevenlabsConfigured
          ? 'Key saved locally'
          : status.provider === 'openai' && status.openaiConfigured
            ? 'Key saved locally'
            : 'API key';
    }
    if (url && status.customUrl) url.value = status.customUrl;
    if (voice && status.customVoice) voice.value = status.customVoice;
    if (status.provider === 'local') {
      setNote('Local voices stay available.');
    } else if (status.provider === 'elevenlabs') {
      setNote(status.elevenlabsConfigured ? 'ElevenLabs key saved on this computer.' : 'Enter your ElevenLabs key.');
    } else if (status.provider === 'openai') {
      setNote(status.openaiConfigured ? 'OpenAI key saved on this computer.' : 'Enter your OpenAI key.');
    } else {
      setNote(status.customConfigured ? 'Custom speech URL saved on this computer.' : 'Enter a speech API URL and key.');
    }
  }

  function saveFromForm() {
    var root = host();
    var bridge = api();
    if (!root || !bridge) return Promise.resolve(status);
    var key = (root.querySelector('[data-tts-key]') || {}).value || '';
    var url = (root.querySelector('[data-tts-url]') || {}).value || '';
    var voice = (root.querySelector('[data-tts-custom-voice]') || {}).value || '';
    var payload = { tts: { provider: status.provider } };
    if (status.provider === 'elevenlabs' && key) payload.tts.elevenlabsKey = key;
    if (status.provider === 'openai' && key) payload.tts.openaiKey = key;
    if (status.provider === 'custom') {
      if (key) payload.tts.customKey = key;
      payload.tts.customUrl = url;
      payload.tts.customVoice = voice;
    }
    return bridge.save(payload).then(function (next) {
      status = (next && next.tts) || status;
      if (root.querySelector('[data-tts-key]')) root.querySelector('[data-tts-key]').value = '';
      render();
      global.document.dispatchEvent(new CustomEvent('paper-reader:tts-provider', { detail: status }));
      return status;
    });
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
        saveFromForm();
      });
      choices.appendChild(button);
    });
    var fields = doc.createElement('div');
    fields.className = 'reader-slot-fields';
    fields.setAttribute('data-external-tts-fields', '');
    var url = doc.createElement('input');
    url.type = 'url';
    url.setAttribute('data-tts-url', '');
    url.placeholder = 'Speech API URL';
    url.setAttribute('aria-label', 'Speech API URL');
    var key = doc.createElement('input');
    key.type = 'password';
    key.setAttribute('data-tts-key', '');
    key.placeholder = 'API key';
    key.setAttribute('aria-label', 'Speech API key');
    key.autocomplete = 'off';
    var voice = doc.createElement('input');
    voice.type = 'text';
    voice.setAttribute('data-tts-custom-voice', '');
    voice.placeholder = 'Voice';
    voice.setAttribute('aria-label', 'Speech voice');
    function saveOnCommit(field) {
      field.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') saveFromForm();
      });
      field.addEventListener('change', saveFromForm);
    }
    saveOnCommit(url);
    saveOnCommit(key);
    saveOnCommit(voice);
    fields.appendChild(url);
    fields.appendChild(key);
    fields.appendChild(voice);
    var note = doc.createElement('p');
    note.className = 'reader-slot-note';
    note.setAttribute('data-external-tts-note', '');
    root.appendChild(label);
    root.appendChild(choices);
    root.appendChild(fields);
    root.appendChild(note);

    var bridge = api();
    if (bridge && typeof bridge.status === 'function') {
      bridge.status().then(function (next) {
        status = (next && next.tts) || status;
        render();
      }).catch(function () {
        render();
      });
    } else {
      render();
    }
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
