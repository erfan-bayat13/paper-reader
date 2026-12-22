/**
 * Read-aloud controls.
 * Switches between Kokoro, Phonon, and Pocket TTS, with ElevenLabs as the fallback.
 * The ElevenLabs API key never enters this renderer; synthesis goes through
 * window.paperReader.tts.
 */
(function (global) {
  'use strict';

  var BAR_ID = 'tts-bar';
  var STORAGE_BACKEND = 'paperReader.tts.backend';
  var STORAGE_VOICE = 'paperReader.tts.voice';
  var SAMPLE_TEXT =
    'This paper reader can speak a passage aloud with Kokoro, Phonon, Pocket TTS, or ElevenLabs.';

  var FALLBACK_CATALOG = {
    backends: [
      { id: 'local', name: 'Local', optional: false },
      { id: 'elevenlabs', name: 'ElevenLabs', optional: true },
    ],
    voices: [
      { id: 'local-kokoro', name: 'Kokoro', backend: 'local', engine: 'kokoro', voice: 'af_heart' },
      { id: 'local-phonon', name: 'Phonon', backend: 'local', engine: 'phonon', voice: 'default' },
      { id: 'local-pocket', name: 'Pocket TTS', backend: 'local', engine: 'pocket', voice: 'alba' },
      { id: 'eleven-george', name: 'George', backend: 'elevenlabs', voiceId: 'JBFqnCBsd6RMkjVDRZzb' },
      { id: 'eleven-sarah', name: 'Sarah', backend: 'elevenlabs', voiceId: 'EXAVITQu4vr4xnSDxMaL' },
      { id: 'eleven-daniel', name: 'Daniel', backend: 'elevenlabs', voiceId: 'onwK4e9ZLuTAKqWW03F9' },
    ],
    elevenLabsConfigured: false,
  };

  var state = {
    catalog: FALLBACK_CATALOG,
    backend: 'local',
    voiceId: 'local-kokoro',
    speaking: false,
    audio: null,
    objectUrl: null,
    status: '',
    statusError: false,
  };

  function ttsApi() {
    return global.paperReader && global.paperReader.tts ? global.paperReader.tts : null;
  }

  function voicesFor(backendId) {
    return (state.catalog.voices || []).filter(function (voice) {
      return voice.backend === backendId;
    });
  }

  function findVoice(id) {
    var voices = state.catalog.voices || [];
    for (var i = 0; i < voices.length; i += 1) {
      if (voices[i].id === id) return voices[i];
    }
    return null;
  }

  function readStored(key, fallback) {
    try {
      return global.localStorage.getItem(key) || fallback;
    } catch (_error) {
      return fallback;
    }
  }

  function writeStored(key, value) {
    try {
      global.localStorage.setItem(key, value);
    } catch (_error) {
      /* ignore quota / private mode */
    }
  }

  function setStatus(bar, message, isError) {
    state.status = message || '';
    state.statusError = Boolean(isError);
    var status = bar.querySelector('[data-tts-status]');
    if (!status) return;
    status.textContent = state.status;
    status.classList.toggle('is-error', state.statusError);
  }

  function stopPlayback() {
    if (state.audio) {
      state.audio.pause();
      state.audio.removeAttribute('src');
      state.audio.load();
      state.audio = null;
    }
    if (state.objectUrl) {
      URL.revokeObjectURL(state.objectUrl);
      state.objectUrl = null;
    }
    state.speaking = false;
  }

  function fillSelect(select, items, selectedId, labelFn) {
    while (select.firstChild) {
      select.removeChild(select.firstChild);
    }
    items.forEach(function (item) {
      var option = select.ownerDocument.createElement('option');
      option.value = item.id;
      option.textContent = labelFn(item);
      if (item.id === selectedId) option.selected = true;
      select.appendChild(option);
    });
  }

  function render(bar) {
    var backendSelect = bar.querySelector('[data-tts-backend]');
    var voiceSelect = bar.querySelector('[data-tts-voice]');
    var speakButton = bar.querySelector('[data-tts-speak]');
    var stopButton = bar.querySelector('[data-tts-stop]');
    var voices = voicesFor(state.backend);

    if (!voices.some(function (voice) { return voice.id === state.voiceId; })) {
      state.voiceId = voices[0] ? voices[0].id : '';
    }

    fillSelect(backendSelect, state.catalog.backends, state.backend, function (backend) {
      if (backend.id === 'elevenlabs' && !state.catalog.elevenLabsConfigured) {
        return backend.name + ' (key needed)';
      }
      return backend.name;
    });
    fillSelect(voiceSelect, voices, state.voiceId, function (voice) {
      return voice.name;
    });

    speakButton.disabled = state.speaking;
    stopButton.disabled = !state.speaking;

    if (state.statusError) {
      setStatus(bar, state.status, true);
    } else if (state.backend === 'elevenlabs' && !state.catalog.elevenLabsConfigured) {
      setStatus(bar, 'Set ELEVENLABS_API_KEY to use ElevenLabs.', false);
    } else if (!state.speaking) {
      setStatus(bar, state.backend === 'elevenlabs' ? 'ElevenLabs ready' : 'Local voices ready', false);
    } else if (state.status) {
      setStatus(bar, state.status, false);
    }
  }

  function playAudioBytes(bar, bytes, mimeType, label) {
    var blob = new Blob([bytes], { type: mimeType || 'audio/mpeg' });
    state.objectUrl = URL.createObjectURL(blob);
    var audio = new Audio(state.objectUrl);
    state.audio = audio;
    audio.onended = function () {
      stopPlayback();
      render(bar);
    };
    audio.onerror = function () {
      stopPlayback();
      render(bar);
      setStatus(bar, 'Could not play speech audio.', true);
    };
    return audio.play().then(function () {
      setStatus(bar, label, false);
    });
  }

  function speakLocal(bar, voice, text) {
    var api = ttsApi();
    if (!api || typeof api.synthesize !== 'function') {
      setStatus(bar, 'Local speech is only available in the desktop app.', true);
      return;
    }
    state.speaking = true;
    render(bar);
    setStatus(bar, 'Synthesizing with ' + voice.name + '…', false);
    api
      .synthesize({
        text: text,
        engine: voice.engine || 'kokoro',
        voice: voice.voice || 'af_heart',
        speed: 1,
      })
      .then(function (result) {
        if (!result || result.ok === false || !result.wavBase64) {
          throw new Error((result && result.error) || voice.name + ' speech failed.');
        }
        var binary = global.atob(result.wavBase64);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        return playAudioBytes(bar, bytes, 'audio/wav', 'Speaking with ' + voice.name);
      })
      .catch(function (error) {
        stopPlayback();
        render(bar);
        setStatus(bar, (error && error.message) || voice.name + ' speech failed.', true);
      });
  }

  function speakElevenLabs(bar, voice, text) {
    var api = ttsApi();
    if (!api || typeof api.synthesize !== 'function') {
      setStatus(bar, 'ElevenLabs is only available in the desktop app.', true);
      return;
    }
    if (!state.catalog.elevenLabsConfigured) {
      setStatus(bar, 'Set ELEVENLABS_API_KEY to use ElevenLabs.', true);
      return;
    }

    state.speaking = true;
    render(bar);
    setStatus(bar, 'Requesting ElevenLabs…', false);

    api
      .synthesize({ text: text, voiceId: voice.id })
      .then(function (result) {
        var bytes = result && result.audio ? result.audio : null;
        if (!bytes) {
          throw new Error((result && result.error) || 'No audio returned');
        }
        return playAudioBytes(
          bar,
          bytes,
          (result && result.mimeType) || 'audio/mpeg',
          'Speaking with ElevenLabs · ' + voice.name
        );
      })
      .catch(function (error) {
        stopPlayback();
        render(bar);
        setStatus(bar, (error && error.message) || 'ElevenLabs speech failed.', true);
      });
  }

  function speakSample(bar) {
    var voice = findVoice(state.voiceId);
    if (!voice) {
      setStatus(bar, 'Choose a voice first.', true);
      return;
    }
    stopPlayback();
    if (voice.backend === 'elevenlabs') {
      speakElevenLabs(bar, voice, SAMPLE_TEXT);
      return;
    }
    speakLocal(bar, voice, SAMPLE_TEXT);
  }

  function bind(bar) {
    bar.querySelector('[data-tts-backend]').addEventListener('change', function (event) {
      stopPlayback();
      state.statusError = false;
      state.backend = event.target.value;
      var voices = voicesFor(state.backend);
      state.voiceId = voices[0] ? voices[0].id : '';
      writeStored(STORAGE_BACKEND, state.backend);
      writeStored(STORAGE_VOICE, state.voiceId);
      render(bar);
    });

    bar.querySelector('[data-tts-voice]').addEventListener('change', function (event) {
      stopPlayback();
      state.statusError = false;
      state.voiceId = event.target.value;
      writeStored(STORAGE_VOICE, state.voiceId);
      render(bar);
    });

    bar.querySelector('[data-tts-speak]').addEventListener('click', function () {
      state.statusError = false;
      speakSample(bar);
    });

    bar.querySelector('[data-tts-stop]').addEventListener('click', function () {
      stopPlayback();
      state.statusError = false;
      render(bar);
    });
  }

  function build(bar) {
    var doc = bar.ownerDocument;
    bar.classList.add('tts-bar-root');
    bar.setAttribute('aria-label', 'Read aloud');

    var label = doc.createElement('span');
    label.className = 'tts-bar-label';
    label.textContent = 'Read aloud';

    var backendSelect = doc.createElement('select');
    backendSelect.className = 'tts-bar-select';
    backendSelect.setAttribute('data-tts-backend', '');
    backendSelect.setAttribute('aria-label', 'TTS backend');

    var voiceSelect = doc.createElement('select');
    voiceSelect.className = 'tts-bar-select';
    voiceSelect.setAttribute('data-tts-voice', '');
    voiceSelect.setAttribute('aria-label', 'TTS voice');

    var speakButton = doc.createElement('button');
    speakButton.type = 'button';
    speakButton.className = 'tts-bar-button';
    speakButton.setAttribute('data-tts-speak', '');
    speakButton.textContent = 'Speak sample';

    var stopButton = doc.createElement('button');
    stopButton.type = 'button';
    stopButton.className = 'tts-bar-button';
    stopButton.setAttribute('data-tts-stop', '');
    stopButton.textContent = 'Stop';

    var status = doc.createElement('span');
    status.className = 'tts-bar-status';
    status.setAttribute('data-tts-status', '');
    status.setAttribute('role', 'status');

    bar.appendChild(label);
    bar.appendChild(backendSelect);
    bar.appendChild(voiceSelect);
    bar.appendChild(speakButton);
    bar.appendChild(stopButton);
    bar.appendChild(status);
  }

  function restoreSelection() {
    var backend = readStored(STORAGE_BACKEND, 'local');
    var voiceId = readStored(STORAGE_VOICE, 'local-kokoro');
    if (backend !== 'local' && backend !== 'elevenlabs') backend = 'local';
    state.backend = backend;
    var voice = findVoice(voiceId);
    state.voiceId = voice && voice.backend === backend ? voice.id : (voicesFor(backend)[0] || {}).id;
  }

  function mountTtsBar(target) {
    var doc = global.document;
    if (!doc) return null;
    var bar = target
      ? typeof target === 'string'
        ? doc.querySelector(target)
        : target
      : doc.getElementById(BAR_ID);
    if (!bar) return null;

    if (!bar.classList.contains('tts-bar-root')) {
      build(bar);
      bind(bar);
    }

    restoreSelection();
    render(bar);

    var api = ttsApi();
    if (api && typeof api.catalog === 'function') {
      api.catalog().then(function (catalog) {
        if (catalog) state.catalog = catalog;
        restoreSelection();
        render(bar);
      }).catch(function () {
        render(bar);
      });
    }

    return bar;
  }

  var api = {
    mount: mountTtsBar,
    barId: BAR_ID,
  };

  global.TtsBar = api;

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', function () {
        mountTtsBar();
      });
    } else {
      mountTtsBar();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
