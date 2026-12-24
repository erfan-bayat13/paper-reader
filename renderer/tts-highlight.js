/**
 * Word-level highlight synced to local TTS.
 * Kokoro is the default engine. Mounts controls into #pdf-viewer and
 * follows the `.pdf-word` spans produced by the PDF.js viewer.
 */
(function (global) {
  'use strict';

  var VIEWER_ID = 'pdf-viewer';
  var DEFAULT_ENGINE = 'kokoro';
  var DEFAULT_VOICE = 'af_heart';
  var PREFS_KEY = 'paper-reader.speech-prefs';
  var VOICE_CHOICES = [
    { id: 'kokoro', label: 'Kokoro', engine: 'kokoro', voice: 'af_heart' },
    { id: 'phonon', label: 'Phonon', engine: 'phonon', voice: 'default' },
    { id: 'pocket', label: 'Pocket TTS', engine: 'pocket', voice: 'alba' },
  ];
  var CLOUD_VOICES = {
    elevenlabs: [
      { id: 'JBFqnCBsd6RMkjVDRZzb', label: 'George' },
      { id: 'EXAVITQu4vr4xnSDxMaL', label: 'Sarah' },
      { id: 'onwK4e9ZLuTAKqWW03F9', label: 'Daniel' },
    ],
    gradium: [
      { id: 'Bla6SbVMczYnOhfK', label: 'Marlowe' },
      { id: '2rvLkgYrTjtRKncj', label: 'Warren' },
      { id: 'jtEKaLYNn6iif5PR', label: 'Sydney' },
      { id: 'KWJiFWu2O9nMPYcR', label: 'John' },
      { id: 'So1JQqkLvBzUhTIP', label: 'Lydia' },
      { id: 'A255XGZGUmCRQF3X', label: 'Jasper' },
    ],
    openai: ['alloy', 'ash', 'coral', 'echo', 'fable', 'onyx', 'nova', 'sage', 'shimmer'].map(function (name) {
      return { id: name, label: name };
    }),
  };
  var KOKORO_FALLBACK = ['af_heart', 'af_bella', 'af_nicole', 'am_adam', 'am_michael', 'bf_emma', 'bm_george'];
  var POCKET_FALLBACK = ['alba', 'anna', 'george', 'jane', 'jean', 'mary', 'michael', 'paul', 'vera'];

  var state = {
    words: [],
    nodes: [],
    boundCount: -1,
    engine: DEFAULT_ENGINE,
    voice: DEFAULT_VOICE,
    pace: 1,
    speed: 1,
    engines: [],
    setupReady: false,
    installing: false,
    installError: '',
    generating: false,
    preparedKey: '',
    preparedSource: 'pdf',
    playing: false,
    paused: false,
    activeIndex: -1,
    audioContext: null,
    source: null,
    startedAt: 0,
    offset: 0,
    duration: 0,
    timings: [],
    tickTimer: 0,
    synthesisToken: 0,
    objectUrl: null,
    attaching: false,
    chunks: [],
    chunkIndex: 0,
    ranges: [],
    playId: 0,
    chunkJobs: [],
    bodyWordLimit: 0,
    generateStartedAt: 0,
    frontMatter: null,
    headingRanges: [],
    htmlHeadings: [],
    resumeWaiters: [],
    waitingForAudio: false,
    chunkEnded: false,
    paperId: '',
    savedPosition: null,
    restoreToken: 0,
    persistTimer: 0,
    lastPersistAt: 0,
    settingsAdoptTimer: 0,
    appliedSettings: '',
    restoredPaperId: '',
    finishing: false,
    gradiumStreams: {},
    streamSources: [],
    streamNextTime: 0,
    streamEnded: false,
    streamIndex: -1,
  };

  function speechSkip() {
    return global.SpeechSkip || null;
  }

  function speechHeadings() {
    return global.SpeechHeadings || null;
  }

  function speechPlan() {
    return global.SpeechPlan || null;
  }

  function bodyLimit() {
    var skip = speechSkip();
    if (skip && typeof skip.bodyWordCount === 'function') {
      return skip.bodyWordCount(state.words);
    }
    return state.words.length;
  }

  function readableWordCount() {
    var plan = speechPlan();
    if (!plan || typeof plan.readableWordCount !== 'function') {
      return state.bodyWordLimit || bodyLimit() || state.words.length;
    }
    return plan.readableWordCount(state.bodyWordLimit || 0, bodyLimit() || 0, state.words.length);
  }

  function viewerEl() {
    return global.document.getElementById(VIEWER_ID);
  }

  function api() {
    return global.paperReader && global.paperReader.tts;
  }

  function speechStore() {
    return global.paperReader && global.paperReader.speech;
  }

  function currentPaperId() {
    if (state.paperId) return state.paperId;
    if (global.PdfViewer && typeof global.PdfViewer.currentPaperId === 'function') {
      return global.PdfViewer.currentPaperId() || 'default';
    }
    return 'default';
  }

  function speechTextKey() {
    var plan = speechPlan();
    if (!plan || typeof plan.speechTextKey !== 'function') return '';
    return plan.speechTextKey(
      state.words || [],
      state.speechWords || [],
      readableWordCount(),
      state.frontMatter
    );
  }

  function currentSpeechSettings() {
    return {
      provider: currentProvider(),
      engine: state.engine || DEFAULT_ENGINE,
      voice: state.voice || '',
      pace: state.pace,
      speed: state.speed,
      source: playbackSource(),
      textKey: speechTextKey(),
    };
  }

  function currentSettingsFingerprint() {
    var settings = currentSpeechSettings();
    var plan = speechPlan();
    if (!plan || typeof plan.settingsFingerprint !== 'function') return '';
    return plan.settingsFingerprint(
      settings.provider,
      settings.engine,
      settings.voice,
      String(settings.pace),
      settings.source
    );
  }

  function rememberPaperId() {
    if (global.PdfViewer && typeof global.PdfViewer.currentPaperId === 'function') {
      state.paperId = global.PdfViewer.currentPaperId() || 'default';
    } else if (!state.paperId) {
      state.paperId = 'default';
    }
    return state.paperId;
  }

  function setStatus(text) {
    var node = global.document.querySelector('#reader-tts .tts-status, #pdf-viewer .tts-status');
    if (node) node.textContent = text || '';
  }

  function setGeneratingUi(active) {
    var spinner = global.document.getElementById('tts-generate-spinner');
    var button = global.document.getElementById('tts-generate-audio');
    if (spinner) spinner.hidden = !active;
    if (button) button.disabled = Boolean(active) || state.installing;
    if (active) setStatus('Generating audio');
  }

  function playbackSource() {
    var plan = speechPlan();
    var count = state.speechWords && state.speechWords.length ? state.speechWords.length : 0;
    if (!plan || typeof plan.playbackSource !== 'function') return count ? 'arxiv' : 'pdf';
    return plan.playbackSource(count);
  }

  function currentAudioKey() {
    var plan = speechPlan();
    var parts = [
      currentProvider(),
      state.engine || DEFAULT_ENGINE,
      state.voice || '',
      String(state.pace),
      String(state.words.length),
      playbackSource(),
      speechTextKey(),
    ];
    if (!plan || typeof plan.audioKey !== 'function') return parts.join('|');
    return plan.audioKey(parts[0], parts[1], parts[2], parts[3], state.words.length, parts[5], parts[6]);
  }

  function preparedAudioReady() {
    return Boolean(
      state.preparedKey &&
        state.preparedKey === currentAudioKey() &&
        state.chunks.length &&
        state.chunks[0] &&
        state.ranges.length === state.chunks.length
    );
  }

  function preparedAudioComplete() {
    return Boolean(
      preparedAudioReady() &&
        state.chunks.every(Boolean)
    );
  }

  function clearPreparedAudio() {
    state.preparedKey = '';
    state.preparedSource = 'pdf';
    if (!state.playing && !state.paused) {
      state.chunks = [];
      state.ranges = [];
      state.chunkIndex = 0;
      state.chunkJobs = [];
    }
  }

  function currentWordIndex() {
    var plan = speechPlan();
    var saved = state.savedPosition;
    if (!plan || typeof plan.restoredWordIndex !== 'function') {
      if (state.activeIndex >= 0) return state.activeIndex;
      if (saved && !saved.finished) return saved.wordIndex || 0;
      return 0;
    }
    return plan.restoredWordIndex(
      state.activeIndex,
      Boolean(saved),
      Boolean(saved && saved.finished),
      saved ? Number(saved.wordIndex) : 0
    );
  }

  function persistPosition(finished) {
    var store = speechStore();
    var paperId = currentPaperId();
    if (!store || typeof store.savePosition !== 'function' || !paperId) return Promise.resolve();
    var wordIndex = finished ? 0 : currentWordIndex();
    var record = {
      paperId: paperId,
      wordIndex: wordIndex,
      chunkIndex: finished ? 0 : state.chunkIndex || 0,
      offset: finished ? 0 : currentTime(),
      finished: Boolean(finished),
      settings: currentSpeechSettings(),
    };
    state.savedPosition = {
      wordIndex: record.wordIndex,
      chunkIndex: record.chunkIndex,
      offset: record.offset,
      finished: record.finished,
      settings: record.settings,
    };
    state.lastPersistAt = Date.now();
    return store.savePosition(record).catch(function () {
      return null;
    });
  }

  function schedulePersistPosition() {
    if (state.persistTimer) return;
    var plan = speechPlan();
    var wait = plan && typeof plan.persistDelayMs === 'function'
      ? plan.persistDelayMs(Date.now(), state.lastPersistAt || 0)
      : Math.max(0, 1500 - (Date.now() - (state.lastPersistAt || 0)));
    state.persistTimer = global.setTimeout(function () {
      state.persistTimer = 0;
      if (state.playing || state.paused || state.activeIndex >= 0) persistPosition(false);
    }, wait);
  }

  function persistGeneratedChunk(index, chunk) {
    var store = speechStore();
    if (!store || typeof store.saveChunk !== 'function' || !chunk || !chunk.result) {
      return Promise.resolve();
    }
    var wavBase64 = chunk.result.wavBase64 || chunk.result.audioBase64 || '';
    if (!wavBase64) return Promise.resolve();
    return store
      .saveChunk({
        paperId: currentPaperId(),
        settings: currentSpeechSettings(),
        index: index,
        ranges: state.ranges,
        range: chunk.range,
        timings: chunk.timings,
        wavBase64: wavBase64,
        result: {
          engine: chunk.result.engine,
          voice: chunk.result.voice,
          timing: chunk.result.timing,
          sampleRate: chunk.result.sampleRate,
          duration: chunk.result.duration,
          mimeType: chunk.result.mimeType,
          words: chunk.result.words,
        },
      })
      .catch(function () {
        return null;
      });
  }

  function playbackTargetFromPosition() {
    var position = state.savedPosition;
    var plan = speechPlan();
    if (!plan || typeof plan.savedPlaybackTarget !== 'function') {
      return { chunkIndex: 0, offset: 0, wordIndex: 0 };
    }
    var settings = position && position.settings;
    return plan.savedPlaybackTarget(
      Boolean(position),
      Boolean(position && position.finished),
      state.ranges,
      position ? Number(position.wordIndex) : 0,
      readableWordCount(),
      position ? Number(position.chunkIndex) : 0,
      position ? Number(position.offset) : 0,
      Boolean(settings),
      settings && typeof settings.provider === 'string' ? settings.provider : null,
      settings && typeof settings.engine === 'string' ? settings.engine : null,
      settings && typeof settings.voice === 'string' ? settings.voice : null,
      settings && settings.pace != null ? Number(settings.pace) : null,
      settings && settings.source ? String(settings.source) : '',
      currentProvider(),
      state.engine || DEFAULT_ENGINE,
      state.voice || '',
      Number(state.pace),
      playbackSource()
    ) || { chunkIndex: 0, offset: 0, wordIndex: 0 };
  }

  function missingLocalVoice() {
    if (currentProvider() !== 'local') return null;
    var engine = selectedEngine();
    if (engine && engine.available === false) return engine;
    return null;
  }

  function pointToInstall(engine) {
    var name = (engine && engine.label) || 'this voice';
    setStatus('Install ' + name + ' to generate audio.');
    refreshInstallControls();
    var installButton = global.document.getElementById('tts-install-voice');
    if (installButton && !installButton.hidden) {
      installButton.classList.add('is-needed');
      if (installButton.focus) installButton.focus();
    }
  }

  function ensureStylesheet(doc) {
    if (doc.querySelector('link[href="tts-highlight.css"]')) return;
    var link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'tts-highlight.css';
    (doc.head || doc.documentElement).appendChild(link);
  }

  function wordElements() {
    if (global.PdfViewer && typeof global.PdfViewer.getWordSpans === 'function') {
      return global.PdfViewer.getWordSpans();
    }
    return Array.prototype.slice.call(
      global.document.querySelectorAll('#pdf-viewer .pdf-word')
    );
  }

  function clearHighlight() {
    state.nodes.forEach(function (node) {
      node.classList.remove('is-active', 'is-read');
    });
    state.activeIndex = -1;
  }

  function highlightIndex(index) {
    var nodes = state.nodes;
    if (index === state.activeIndex) return;
    var plan = speechPlan();
    nodes.forEach(function (node, i) {
      var role = plan && typeof plan.highlightRole === 'function' ? plan.highlightRole(i, index) : (i === index ? 'active' : i < index ? 'read' : '');
      node.classList.toggle('is-active', role === 'active');
      node.classList.toggle('is-read', role === 'read');
    });
    state.activeIndex = index;
    var active = nodes[index];
    if (active && active.scrollIntoView) {
      active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function currentTime() {
    var plan = speechPlan();
    var context = state.audioContext;
    if (!plan || typeof plan.playbackTime !== 'function') return state.offset;
    return plan.playbackTime(
      Boolean(context),
      Boolean(state.playing),
      Boolean(state.paused),
      state.offset,
      context ? context.currentTime : 0,
      state.startedAt,
      Number(state.speed),
      context ? Number(context.outputLatency || 0) : 0,
      context ? Number(context.baseLatency || 0) : 0
    );
  }

  function playbackRate() {
    var plan = speechPlan();
    if (!plan || typeof plan.playbackRate !== 'function') return 1;
    return plan.playbackRate(Number(state.speed));
  }

  function indexForTime(time) {
    var plan = speechPlan();
    if (!plan) return -1;
    return plan.indexForTime(state.timings, time);
  }

  // Seconds of audio until indexForTime can return a different word.
  function nextWordChange(time) {
    var plan = speechPlan();
    if (!plan) return 0;
    return plan.nextWordChange(state.timings, time, state.duration);
  }

  function cancelTick() {
    if (state.tickTimer) {
      global.clearTimeout(state.tickTimer);
      state.tickTimer = 0;
    }
  }

  // Wakes only when the highlighted word can change, not on every display frame,
  // so playback does not keep the renderer and compositor busy between words.
  function tick() {
    state.tickTimer = 0;
    if (!state.playing || state.paused) return;
    var time = currentTime();
    var plan = speechPlan();
    var decision = plan && typeof plan.highlightTick === 'function'
      ? plan.highlightTick(time, state.duration, state.timings, Number(state.speed))
      : null;
    if (!decision || decision.done) {
      // The chunk queue advances on audio end. A short sentence can finish
      // before the next sentence is synthesized, so do not treat that gap as the end.
      return;
    }
    highlightIndex(decision.index);
    schedulePersistPosition();
    state.tickTimer = global.setTimeout(tick, decision.delayMs);
  }

  function stopSource() {
    var sources = state.streamSources || [];
    state.streamSources = [];
    sources.forEach(function (source) {
      try {
        source.onended = null;
        source.stop();
      } catch (_error) {
        /* already stopped */
      }
      try {
        source.disconnect();
      } catch (_disconnectError) {
        /* already disconnected */
      }
    });
    if (state.source) {
      try {
        state.source.onended = null;
        state.source.stop();
      } catch (error) {
        /* already stopped */
      }
      state.source.disconnect();
      state.source = null;
    }
  }

  function stopPlayback(resetHighlight) {
    if (!state.finishing && (state.playing || state.paused || state.activeIndex >= 0)) {
      persistPosition(false);
    }
    state.finishing = false;
    state.synthesisToken += 1;
    state.playing = false;
    state.paused = false;
    state.waitingForAudio = false;
    state.chunkEnded = false;
    state.streamIndex = -1;
    state.streamEnded = false;
    state.offset = 0;
    notifyResumeWaiters();
    if (typeof state.onChunkEnded === 'function') {
      var finishChunk = state.onChunkEnded;
      state.onChunkEnded = null;
      finishChunk();
    }
    cancelTick();
    stopSource();
    suspendAudio();
    if (resetHighlight) clearHighlight();
    updateButtons();
  }

  function updateButtons() {
    var play = global.document.getElementById('tts-play');
    var pause = global.document.getElementById('tts-pause');
    var stop = global.document.getElementById('tts-stop');
    var overlayToggle = global.document.getElementById('tts-overlay-toggle');
    var overlaySkip = global.document.getElementById('tts-overlay-skip');
    var overlaySkipForward = global.document.getElementById('tts-overlay-skip-forward');
    var playing = state.playing && !state.paused;
    if (play) play.disabled = playing;
    if (pause) pause.disabled = !playing;
    if (stop) stop.disabled = !state.playing && state.activeIndex < 0;
    if (overlayToggle) {
      var nextIcon = playing ? 'pause' : 'play';
      overlayToggle.setAttribute('aria-label', playing ? 'Pause' : 'Play');
      overlayToggle.setAttribute('title', playing ? 'Pause' : 'Play');
      overlayToggle.classList.toggle('is-playing', playing);
      if (overlayToggle.dataset.icon !== nextIcon) {
        overlayToggle.dataset.icon = nextIcon;
        overlayToggle.innerHTML = playing ? pauseIcon() : playIcon();
      }
    }
    if (overlaySkip) overlaySkip.disabled = !state.playing && !state.paused && state.activeIndex < 0;
    if (overlaySkipForward) overlaySkipForward.disabled = !state.playing && !state.paused && state.activeIndex < 0;
  }

  function playIcon() {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7.2v9.6L17.2 12 9 7.2Z"></path></svg>';
  }

  function pauseIcon() {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6.5h2.6v11H8zm5.4 0H16v11h-2.6z"></path></svg>';
  }

  function skipBackIcon() {
    return (
      '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M7.2 8.2A6.6 6.6 0 1 1 5.6 13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"></path>' +
      '<path d="M7.4 4.8 4.6 8.3l4.1.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path>' +
      '<text x="12" y="14.2" text-anchor="middle">15</text>' +
      '</svg>'
    );
  }

  function skipForwardIcon() {
    return (
      '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M16.8 8.2A6.6 6.6 0 1 0 18.4 13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"></path>' +
      '<path d="M16.6 4.8 19.4 8.3l-4.1.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"></path>' +
      '<text x="12" y="14.2" text-anchor="middle">15</text>' +
      '</svg>'
    );
  }

  function ensureAudioContext(sampleRate) {
    var AudioCtx = global.AudioContext || global.webkitAudioContext;
    var desired = Number(sampleRate) || 24000;
    if (!state.audioContext) {
      try {
        state.audioContext = new AudioCtx({ sampleRate: desired });
      } catch (_error) {
        state.audioContext = new AudioCtx();
      }
    }
    return state.audioContext;
  }

  // A running context keeps the audio device and its threads awake even when
  // silent, so it only runs while a sentence is playing. Calls are queued in
  // order, so a suspend followed right away by a resume ends up running.
  function resumeAudio() {
    var context = state.audioContext;
    if (context && context.state !== 'closed') context.resume();
  }

  function suspendAudio() {
    var context = state.audioContext;
    if (context && context.state !== 'closed') context.suspend();
  }

  function decodeAudio(result) {
    var base64 = (result && (result.wavBase64 || result.audioBase64)) || '';
    var binary = global.atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    var context = ensureAudioContext(result && result.sampleRate);
    return context.decodeAudioData(bytes.buffer.slice(0));
  }

  function decodeBase64Bytes(base64) {
    var binary = global.atob(String(base64 || ''));
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function pcmBytesToBuffer(bytes, sampleRate) {
    var rate = Number(sampleRate) || 48000;
    var samples = Math.floor((bytes && bytes.length ? bytes.length : 0) / 2);
    var context = ensureAudioContext(rate);
    var buffer = context.createBuffer(1, Math.max(samples, 1), rate);
    var channel = buffer.getChannelData(0);
    if (!samples) return buffer;
    var view = new DataView(bytes.buffer, bytes.byteOffset, samples * 2);
    for (var i = 0; i < samples; i++) channel[i] = view.getInt16(i * 2, true) / 32768;
    return buffer;
  }

  function concatByteArrays(parts) {
    var total = 0;
    (parts || []).forEach(function (part) {
      total += part.length;
    });
    var out = new Uint8Array(total);
    var offset = 0;
    (parts || []).forEach(function (part) {
      out.set(part, offset);
      offset += part.length;
    });
    return out;
  }

  function gradiumStreamFor(index) {
    return state.gradiumStreams[index] || null;
  }

  function notifyGradiumStream(index) {
    var stream = gradiumStreamFor(index);
    if (!stream) return;
    var waiters = stream.waiters || [];
    stream.waiters = [];
    waiters.forEach(function (resolve) {
      resolve();
    });
  }

  function bindGradiumStream(index, streamId) {
    state.gradiumStreams[index] = {
      streamId: streamId,
      parts: [],
      words: [],
      bytes: 0,
      ended: false,
      error: '',
      waiters: [],
    };
  }

  function onGradiumStreamEvent(payload) {
    var streamId = payload && payload.streamId;
    if (!streamId) return;
    var index = -1;
    Object.keys(state.gradiumStreams).forEach(function (key) {
      if (state.gradiumStreams[key] && state.gradiumStreams[key].streamId === streamId) index = Number(key);
    });
    if (index < 0) return;
    var stream = state.gradiumStreams[index];
    if (payload.kind === 'audio' && payload.pcmBase64) {
      var bytes = decodeBase64Bytes(payload.pcmBase64);
      stream.parts.push(bytes);
      stream.bytes += bytes.length;
      if (state.streamIndex === index && state.playing && !state.paused) {
        scheduleGradiumPcm(bytes, payload.sampleRate || 48000);
      }
    } else if (payload.kind === 'text' && payload.text) {
      stream.words.push({
        text: String(payload.text),
        start: Number(payload.start) || 0,
        end: Number(payload.end) || 0,
      });
      if (state.streamIndex === index) refreshGradiumStreamTimings(index);
    } else if (payload.kind === 'end') {
      stream.ended = true;
      if (state.streamIndex === index) {
        materializeGradiumBuffer(index);
        finishGradiumStreamIfDrained();
      }
    } else if (payload.kind === 'error') {
      stream.error = payload.error || 'Gradium TTS failed.';
      stream.ended = true;
    }
    notifyGradiumStream(index);
  }

  function refreshGradiumStreamTimings(index) {
    var stream = gradiumStreamFor(index);
    var range = state.ranges[index];
    if (!stream || !range) return;
    var plan = speechPlan();
    var duration = stream.bytes / (48000 * 2);
    var sourceWords = stream.words;
    if (!sourceWords.length && plan && typeof plan.evenWordTimings === 'function') {
      var parts = typeof plan.splitSpeechWords === 'function'
        ? plan.splitSpeechWords(rangeText(range))
        : rangeText(range).split(/\s+/).filter(Boolean);
      sourceWords = plan.evenWordTimings(parts, duration || 0.05);
    }
    state.timings = alignTimingsToRange(range, sourceWords, duration || 0.05, duration || 0.05);
    state.duration = Math.max(state.duration || 0, duration);
  }

  function scheduleGradiumPcm(bytes, sampleRate) {
    if (!bytes || !bytes.length || state.paused) return;
    var buffer = pcmBytesToBuffer(bytes, sampleRate);
    resumeAudio();
    var source = state.audioContext.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = playbackRate();
    source.connect(state.audioContext.destination);
    var startAt = Math.max(state.audioContext.currentTime, state.streamNextTime || 0);
    source.start(startAt);
    state.streamNextTime = startAt + buffer.duration / playbackRate();
    state.streamSources.push(source);
    state.source = source;
    var stream = gradiumStreamFor(state.streamIndex);
    state.duration = Math.max(state.duration || 0, stream ? stream.bytes / (48000 * 2) : buffer.duration);
    source.onended = function () {
      if (state.source === source) state.source = null;
      finishGradiumStreamIfDrained();
    };
    if (!state.tickTimer) state.tickTimer = global.setTimeout(tick, 0);
  }

  function finishGradiumStreamIfDrained() {
    var stream = gradiumStreamFor(state.streamIndex);
    if (!stream || !stream.ended || state.paused) return;
    if (state.audioContext && state.streamNextTime > state.audioContext.currentTime + 0.03) return;
    if (!state.playing) return;
    state.chunkEnded = true;
    state.streamEnded = true;
    if (typeof state.onChunkEnded === 'function') state.onChunkEnded();
  }

  function materializeGradiumBuffer(index) {
    var stream = gradiumStreamFor(index);
    if (!stream || !stream.bytes) return;
    state.buffer = pcmBytesToBuffer(concatByteArrays(stream.parts), 48000);
    state.duration = state.buffer.duration;
  }

  function playGradiumStream(index, offsetSeconds) {
    var stream = gradiumStreamFor(index);
    if (!stream) return false;
    stopSource();
    ensureAudioContext(48000);
    if (state.paused) return true;
    resumeAudio();
    state.streamIndex = index;
    state.streamSources = [];
    state.streamEnded = false;
    state.chunkEnded = false;
    state.playing = true;
    state.paused = false;
    state.offset = Math.max(0, Number(offsetSeconds) || 0);
    state.startedAt = state.audioContext.currentTime;
    state.streamNextTime = state.audioContext.currentTime;
    var collected = concatByteArrays(stream.parts);
    var skip = Math.floor(state.offset * 48000) * 2;
    if (skip > 0 && skip < collected.length) collected = collected.slice(skip);
    else if (skip >= collected.length) collected = new Uint8Array(0);
    if (collected.length) scheduleGradiumPcm(collected, 48000);
    refreshGradiumStreamTimings(index);
    if (stream.ended) finishGradiumStreamIfDrained();
    updateButtons();
    cancelTick();
    state.tickTimer = global.setTimeout(tick, 0);
    return true;
  }

  function waitForGradiumReady(index) {
    if (state.chunks[index] && state.chunks[index].buffer) return Promise.resolve(state.chunks[index]);
    var stream = gradiumStreamFor(index);
    if (stream && (stream.bytes > 0 || stream.ended)) return Promise.resolve(state.chunks[index] || stream);
    return new Promise(function (resolve, reject) {
      var settled = false;
      function check() {
        if (settled) return;
        if (state.chunks[index] && state.chunks[index].buffer) {
          settled = true;
          resolve(state.chunks[index]);
          return;
        }
        var current = gradiumStreamFor(index);
        if (current && current.bytes > 0) {
          settled = true;
          resolve(current);
          return;
        }
        if (current && current.ended && current.error) {
          settled = true;
          reject(new Error(current.error));
        }
      }
      if (stream) stream.waiters.push(check);
      ensureChunk(index).then(check).catch(function (error) {
        if (!settled) {
          settled = true;
          reject(error);
        }
      });
      check();
    });
  }

  function prefetchChunks(fromIndex) {
    var start = Math.max(0, Number(fromIndex) || 0);
    for (var i = start; i < state.ranges.length && i < start + 3; i++) {
      if (!state.chunks[i] && state.ranges[i]) {
        ensureChunk(i).catch(function () {});
      }
    }
  }

  function padHeadingBuffer(buffer, leadSeconds, trailSeconds) {
    var plan = speechPlan();
    var preview = plan && typeof plan.headingPad === 'function'
      ? plan.headingPad(Number(leadSeconds), Number(trailSeconds), 24000)
      : { lead: Math.max(0, Number(leadSeconds) || 0), trail: Math.max(0, Number(trailSeconds) || 0) };
    if (!buffer || (!preview.lead && !preview.trail)) return { buffer: buffer, lead: 0 };
    var context = ensureAudioContext(buffer.sampleRate);
    var rate = buffer.sampleRate || context.sampleRate || 24000;
    var pad = plan && typeof plan.headingPad === 'function' ? plan.headingPad(preview.lead, preview.trail, rate) : preview;
    var leadFrames = pad.leadFrames != null ? pad.leadFrames : Math.round(pad.lead * rate);
    var trailFrames = pad.trailFrames != null ? pad.trailFrames : Math.round(pad.trail * rate);
    var padded = context.createBuffer(buffer.numberOfChannels, buffer.length + leadFrames + trailFrames, rate);
    for (var channel = 0; channel < buffer.numberOfChannels; channel += 1) {
      padded.getChannelData(channel).set(buffer.getChannelData(channel), leadFrames);
    }
    return { buffer: padded, lead: pad.paddedLead != null ? pad.paddedLead : leadFrames / rate };
  }

  function shiftTimings(timings, leadSeconds) {
    var plan = speechPlan();
    if (plan && typeof plan.shiftTimings === 'function') {
      return plan.shiftTimings(timings || [], leadSeconds) || [];
    }
    return timings || [];
  }

  function playBuffer(buffer, offsetSeconds) {
    stopSource();
    ensureAudioContext(buffer && buffer.sampleRate);
    if (state.paused) return;
    resumeAudio();
    var source = state.audioContext.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = playbackRate();
    source.connect(state.audioContext.destination);
    var plan = speechPlan();
    var offset = plan && typeof plan.playbackOffset === 'function'
      ? plan.playbackOffset(Number(offsetSeconds))
      : Math.max(0, offsetSeconds || 0);
    source.start(0, offset);
    state.source = source;
    state.buffer = buffer;
    state.offset = offset;
    state.startedAt = state.audioContext.currentTime;
    state.duration = buffer.duration;
    state.playing = true;
    state.paused = false;
    source.onended = function () {
      if (state.source === source && state.playing && !state.paused) {
        state.chunkEnded = true;
        if (typeof state.onChunkEnded === 'function') {
          state.onChunkEnded();
        } else {
          stopPlayback(true);
          setStatus('Finished');
        }
      }
    };
    updateButtons();
    cancelTick();
    state.tickTimer = global.setTimeout(tick, 0);
  }

  function refreshFrontMatter() {
    var skip = speechSkip();
    state.frontMatter = skip && typeof skip.frontMatterRange === 'function'
      ? skip.frontMatterRange(state.words)
      : null;
  }

  function refreshHeadingRanges() {
    var headings = speechHeadings();
    state.headingRanges = [];
    if (!headings) return;
    var source = state.preparedSource || 'pdf';
    if (source === 'arxiv' && state.htmlHeadings && state.htmlHeadings.length) {
      if (state.speechWords && state.speechWords.length && state.speechToDisplay && state.speechToDisplay.length) {
        var speechRanges = headings.findHeadingRangesInWords(state.speechWords, state.htmlHeadings);
        state.headingRanges = headings.mapSpeechRangesToDisplay(
          speechRanges,
          state.speechToDisplay,
          readableWordCount()
        );
      } else {
        state.headingRanges = headings.findHeadingRangesInWords(state.words, state.htmlHeadings);
      }
    }
    if (!state.headingRanges.length) {
      state.headingRanges = headings.detectPdfHeadingRanges(state.words);
    }
    var limit = readableWordCount();
    if (typeof headings.filterHeadingRanges === 'function') {
      state.headingRanges = headings.filterHeadingRanges(state.headingRanges || [], limit, state.frontMatter) || [];
    } else {
      state.headingRanges = [];
    }
  }

  function sentenceRanges(fromIndex, options) {
    var plan = speechPlan();
    if (!plan) return [];
    var skipAuthors = !options || options.skipAuthors !== false;
    return plan.sentenceRanges(
      state.words,
      readableWordCount(),
      fromIndex || 0,
      skipAuthors,
      state.frontMatter,
      state.headingRanges
    ) || [];
  }

  function rangeText(range) {
    var plan = speechPlan();
    if (!plan || typeof plan.rangeSpeechText !== 'function') return '';
    return plan.rangeSpeechText(
      state.words || [],
      range.start,
      range.end,
      state.speechWords || [],
      state.speechToDisplay || []
    );
  }

  function alignSpeechToDisplay() {
    state.speechToDisplay = null;
    if (!state.speechWords || !state.speechWords.length || !state.words.length) return;
    var plan = speechPlan();
    if (!plan) return;
    state.speechToDisplay = plan.alignSpeechToDisplay(
      state.words,
      state.speechWords,
      readableWordCount(),
      state.frontMatter
    );
  }

  function alignTimingsToRange(range, sourceWords, bufferDuration, engineDuration) {
    var plan = speechPlan();
    if (!plan) return [];
    return plan.alignTimingsToRange(state.words, range, sourceWords || [], bufferDuration, engineDuration) || [];
  }

  function loadSpeechSource() {
    state.speechWords = null;
    state.speechToDisplay = null;
    state.htmlHeadings = [];
    var paper = global.PdfViewer && global.PdfViewer.currentPaper && global.PdfViewer.currentPaper();
    var source = global.ReaderChrome && global.ReaderChrome.ttsSource ? global.ReaderChrome.ttsSource() : 'pdf';
    var apiLib = global.paperReader && global.paperReader.library;
    if (source !== 'arxiv' || !paper || !(paper.hasArxivText || paper.arxivId) || !apiLib || typeof apiLib.readTtsText !== 'function') {
      return Promise.resolve('pdf');
    }
    var headingsPromise = typeof apiLib.readTtsHeadings === 'function'
      ? apiLib.readTtsHeadings(paper.id).catch(function () { return []; })
      : Promise.resolve([]);
    return Promise.all([apiLib.readTtsText(paper.id), headingsPromise]).then(function (parts) {
      var text = parts[0];
      state.htmlHeadings = Array.isArray(parts[1]) ? parts[1] : [];
      var skip = speechSkip();
      var cleaned = skip && typeof skip.stripSpeechText === 'function'
        ? skip.stripSpeechText(text)
        : skip && typeof skip.stripTrailingSpeechText === 'function'
          ? skip.stripTrailingSpeechText(text)
          : text;
      var plan = speechPlan();
      var words = plan && typeof plan.splitSpeechWords === 'function'
        ? plan.splitSpeechWords(String(cleaned || ''))
        : String(cleaned || '').split(/\s+/).filter(Boolean);
      state.speechWords = words.length ? words : null;
      alignSpeechToDisplay();
      return state.speechWords ? 'arxiv' : 'pdf';
    });
  }

  function selectedEngine() {
    var engines = state.engines || [];
    for (var i = 0; i < engines.length; i++) {
      if (engines[i].id === state.engine) return engines[i];
    }
    return null;
  }

  async function synthesizeRange(range) {
    var tts = api();
    if (!tts) throw new Error('TTS bridge unavailable');
    var provider = currentProvider();
    var payload = speechPayload(rangeText(range), provider, range);
    if (provider === 'gradium') {
      payload.streamId = 'g-' + Date.now() + '-' + Math.random().toString(16).slice(2);
      var streamIndex = state.ranges.indexOf(range);
      if (streamIndex < 0) {
        for (var rangeIndex = 0; rangeIndex < state.ranges.length; rangeIndex++) {
          if (state.ranges[rangeIndex] && range && state.ranges[rangeIndex].start === range.start && state.ranges[rangeIndex].end === range.end) {
            streamIndex = rangeIndex;
            break;
          }
        }
      }
      if (streamIndex >= 0) bindGradiumStream(streamIndex, payload.streamId);
    }
    var result = await tts.synthesize(payload);
    if (!result || result.ok === false) {
      throw new Error((result && result.error) || 'Could not generate audio');
    }
    var buffer = await decodeAudio(result);
    var sourceWords = result.words || [];
    var plan = speechPlan();
    if (!sourceWords.length) {
      var parts = plan && typeof plan.splitSpeechWords === 'function'
        ? plan.splitSpeechWords(rangeText(range))
        : rangeText(range).split(/\s+/).filter(Boolean);
      sourceWords = plan && typeof plan.evenWordTimings === 'function'
        ? plan.evenWordTimings(parts, buffer.duration)
        : parts.map(function (word, i) {
          var span = parts.length ? buffer.duration / parts.length : buffer.duration;
          return { text: word, start: i * span, end: (i + 1) * span };
        });
      result.timing = result.timing || 'estimated';
    } else if (plan && typeof plan.timingsNeedEstimate === 'function' && plan.timingsNeedEstimate(sourceWords.map(function (word) {
      var end = Number(word.end);
      return Number.isFinite(end) ? end : null;
    }))) {
      sourceWords = plan.evenWordTimings(sourceWords.map(function (word) { return word.text; }), buffer.duration);
      result.timing = 'estimated';
    }
    var engineDuration = plan && typeof plan.engineDuration === 'function'
      ? plan.engineDuration(Number(result.duration), buffer.duration)
      : (Number(result.duration) || buffer.duration);
    var timings = alignTimingsToRange(range, sourceWords, buffer.duration, engineDuration);
    if (range && range.heading) {
      var headings = speechHeadings();
      var pause = headings && headings.HEADING_PAUSE_SECONDS ? headings.HEADING_PAUSE_SECONDS : 0.4;
      var padded = padHeadingBuffer(buffer, pause, pause);
      buffer = padded.buffer;
      timings = shiftTimings(timings, padded.lead);
      if (plan && typeof plan.extendLastTiming === 'function') {
        timings = plan.extendLastTiming(timings, buffer.duration) || timings;
      } else if (timings.length) {
        timings[timings.length - 1].end = Math.max(timings[timings.length - 1].end, buffer.duration);
      }
    }
    return { buffer: buffer, timings: timings, result: result, range: range };
  }

  function playChunk(chunk, speechSource, offsetSeconds) {
    if (state.paused) return;
    state.timings = chunk.timings;
    state.timingMode = chunk.result.timing || 'phoneme';
    state.chunkEnded = false;
    state.streamIndex = -1;
    playBuffer(chunk.buffer, offsetSeconds || 0);
    var plan = speechPlan();
    var startIndex = plan && typeof plan.playStartIndex === 'function'
      ? plan.playStartIndex(chunk.range.start, Number(offsetSeconds) || 0, chunk.timings || [])
      : chunk.range.start;
    highlightIndex(startIndex);
    var engineLabel =
      chunk.result.engine === 'kokoro'
        ? 'Kokoro'
        : chunk.result.engine === 'phonon'
          ? 'Phonon'
          : chunk.result.engine === 'pocket'
            ? 'Pocket TTS'
            : chunk.result.engine;
    if (state.generating) {
      setStatus('Generating audio');
      return;
    }
    setStatus(
      engineLabel +
        (speechSource === 'arxiv' ? ' · arXiv text' : '') +
        (chunk.result.timing === 'estimated' ? ' · estimated timing' : '')
    );
  }

  function playChunkStatus(speechSource) {
    if (state.generating) {
      setStatus('Generating audio');
      return;
    }
    setStatus('gradium' + (speechSource === 'arxiv' ? ' · arXiv text' : ''));
  }

  function ensureChunk(index) {
    if (state.chunks[index]) return Promise.resolve(state.chunks[index]);
    if (state.chunkJobs[index]) return state.chunkJobs[index];
    var job = synthesizeRange(state.ranges[index]).then(function (chunk) {
      state.chunks[index] = chunk;
      return persistGeneratedChunk(index, chunk).then(function () {
        return chunk;
      });
    });
    state.chunkJobs[index] = job;
    return job;
  }

  function waitForChunkEnd() {
    return new Promise(function (resolve) {
      state.onChunkEnded = function () {
        state.onChunkEnded = null;
        resolve();
      };
    });
  }

  function notifyResumeWaiters() {
    var waiters = state.resumeWaiters || [];
    state.resumeWaiters = [];
    waiters.forEach(function (resolve) {
      resolve();
    });
  }

  function waitWhilePaused(playId, token) {
    if (!state.paused) return Promise.resolve();
    return new Promise(function (resolve) {
      state.resumeWaiters.push(resolve);
    }).then(function () {
      if (token !== state.synthesisToken || playId !== state.playId) return;
      return waitWhilePaused(playId, token);
    });
  }

  async function playFrom(chunkIndex, offsetSeconds) {
    var playId = state.playId;
    var token = state.synthesisToken;
    var speechSource = state.preparedSource || 'pdf';
    var playback = global.SpeechPlayback;
    if (!playback) return;
    var ready = state.chunks.map(function (chunk) {
      return Boolean(chunk);
    });
    var action = playback.begin(playId, token, state.ranges.length, chunkIndex || 0, offsetSeconds || 0, ready);
    var nextChunk = null;
    while (action && action.do !== 'finish' && action.do !== 'stop') {
      if (token !== state.synthesisToken || playId !== state.playId) return;
      if (action.do === 'waitPause') {
        await waitWhilePaused(playId, token);
        if (token !== state.synthesisToken || playId !== state.playId) return;
        playback.resume();
        action = playback.event(playId, token, 'resumed');
        continue;
      }
      if (action.do === 'synthesize') {
        state.waitingForAudio = true;
        if (!state.generating) setGeneratingUi(true);
        prefetchChunks(action.index);
        var chunk = null;
        if (currentProvider() === 'gradium' && !(state.chunks[action.index] && state.chunks[action.index].buffer)) {
          chunk = await waitForGradiumReady(action.index);
        } else {
          chunk = nextChunk ? await nextChunk : await ensureChunk(action.index);
        }
        nextChunk = null;
        state.waitingForAudio = false;
        if (!state.generating) setGeneratingUi(false);
        if (token !== state.synthesisToken || playId !== state.playId) return;
        if (!chunk) return;
        playback.markReady(action.index);
        action = playback.event(playId, token, 'ready');
        continue;
      }
      if (action.do === 'play') {
        await waitWhilePaused(playId, token);
        if (token !== state.synthesisToken || playId !== state.playId) return;
        prefetchChunks(action.index + 1);
        nextChunk = null;
        state.chunkIndex = action.index;
        if (state.chunks[action.index] && state.chunks[action.index].buffer) {
          playChunk(state.chunks[action.index], speechSource, action.offset || 0);
        } else if (!playGradiumStream(action.index, action.offset || 0)) {
          var readyChunk = await ensureChunk(action.index);
          if (token !== state.synthesisToken || playId !== state.playId) return;
          playChunk(readyChunk, speechSource, action.offset || 0);
        } else {
          playChunkStatus(speechSource);
        }
        await waitForChunkEnd();
        if (token !== state.synthesisToken || playId !== state.playId) return;
        action = playback.event(playId, token, 'ended');
        continue;
      }
      return;
    }
    if (!action || action.do !== 'finish') return;
    if (token !== state.synthesisToken || playId !== state.playId) return;
    state.finishing = true;
    persistPosition(true);
    stopPlayback(true);
    setStatus('Finished');
  }

  async function restoreSavedPosition() {
    var store = speechStore();
    if (!store || typeof store.loadPosition !== 'function') {
      state.savedPosition = null;
      return null;
    }
    try {
      var result = await store.loadPosition(currentPaperId());
      state.savedPosition = result && result.found ? result.position : null;
      return state.savedPosition;
    } catch (_error) {
      state.savedPosition = null;
      return null;
    }
  }

  async function restoreSavedAudio() {
    var store = speechStore();
    if (!store || typeof store.loadAudio !== 'function') return false;
    bindWords();
    if (!state.words.length) return false;
    var speechSource = await loadSpeechSource();
    state.preparedSource = speechSource;
    state.bodyWordLimit = bodyLimit();
    refreshFrontMatter();
    alignSpeechToDisplay();
    refreshHeadingRanges();
    var ranges = sentenceRanges(0);
    if (!ranges.length) return false;
    var loaded = await store.loadAudio({
      paperId: currentPaperId(),
      settings: currentSpeechSettings(),
    });
    if (!loaded || !loaded.found || !loaded.chunks || !loaded.chunks.length) return false;
    var plan = speechPlan();
    if (!plan || typeof plan.savedRangesMatch !== 'function' || !plan.savedRangesMatch(ranges, loaded.ranges || [])) {
      return false;
    }
    var chunks = [];
    for (var i = 0; i < loaded.chunks.length; i++) {
      var saved = loaded.chunks[i];
      if (!saved) {
        chunks.push(null);
        continue;
      }
      var buffer = await decodeAudio({
        wavBase64: saved.wavBase64,
        sampleRate: saved.result && saved.result.sampleRate,
      });
      chunks.push({
        buffer: buffer,
        timings: saved.timings && saved.timings.length ? saved.timings : [],
        result: {
          engine: (saved.result && saved.result.engine) || state.engine,
          voice: (saved.result && saved.result.voice) || state.voice,
          timing: (saved.result && saved.result.timing) || 'phoneme',
          sampleRate: saved.result && saved.result.sampleRate,
          duration: (saved.result && saved.result.duration) || buffer.duration,
          wavBase64: saved.wavBase64,
          words: (saved.result && saved.result.words) || [],
        },
        range: saved.range || ranges[i],
      });
    }
    if (!chunks.some(Boolean)) return false;
    state.ranges = ranges;
    state.chunks = chunks;
    state.chunkJobs = [];
    state.preparedSource = speechSource;
    state.preparedKey = currentAudioKey();
    return true;
  }

  async function restoreSavedSession(autoplay) {
    if (state.generating || state.installing || state.playing || state.paused) return false;
    var viewer = viewerEl();
    if (!viewer || viewer.dataset.pdfReady !== 'true') return false;
    var paperId =
      global.PdfViewer && typeof global.PdfViewer.currentPaperId === 'function'
        ? global.PdfViewer.currentPaperId() || 'default'
        : 'default';
    state.paperId = paperId;
    bindWords();
    if (!state.words.length) return false;
    var token = ++state.restoreToken;
    await restoreSavedPosition();
    if (token !== state.restoreToken) return false;
    var restored = false;
    try {
      restored = await restoreSavedAudio();
    } catch (_error) {
      restored = false;
    }
    if (token !== state.restoreToken) return false;
    var target = playbackTargetFromPosition();
    if (target.wordIndex) highlightIndex(target.wordIndex);
    if (restored && preparedAudioReady()) {
      state.appliedSettings = currentSettingsFingerprint();
      state.restoredPaperId = paperId;
      if (autoplay) {
        startPreparedPlayback();
      } else {
        suspendAudio();
        setStatus('Audio ready');
      }
      return true;
    }
    return false;
  }

  async function adoptSettingsChange() {
    persistPosition(false);
    stopPlayback(true);
    clearPreparedAudio();
    state.appliedSettings = currentSettingsFingerprint();
    var restored = await restoreSavedSession(false);
    if (!restored) {
      var engine = selectedEngine();
      if (engine && engine.available === false) {
        setStatus(engine.reason || engine.label + ' is not installed');
      } else {
        setStatus('Ready');
      }
    }
  }

  async function fillMissingChunks() {
    while (state.generating) {
      var plan = speechPlan();
      var ready = state.ranges.map(function (_range, index) {
        return Boolean(state.chunks[index]);
      });
      var next = plan && typeof plan.nextMissingChunk === 'function' ? plan.nextMissingChunk(ready) : ready.indexOf(false);
      if (next < 0) break;
      await ensureChunk(next);
    }
  }

  async function preparePaperAudio() {
    bindWords();
    if (!state.words.length) {
      throw new Error('Open a paper first.');
    }
    var speechSource = await loadSpeechSource();
    state.preparedSource = speechSource;
    state.bodyWordLimit = bodyLimit();
    refreshFrontMatter();
    alignSpeechToDisplay();
    refreshHeadingRanges();
    var ranges = sentenceRanges(0);
    if (!ranges.length) {
      throw new Error('No words to read');
    }
    state.ranges = ranges;
    state.chunks = ranges.map(function () {
      return null;
    });
    state.chunkJobs = [];
    state.gradiumStreams = {};
    prefetchChunks(0);
    if (currentProvider() !== 'gradium') await ensureChunk(0);
    state.preparedKey = currentAudioKey();
    startPreparedPlayback();
    await fillMissingChunks();
    return speechSource;
  }

  function startPreparedPlayback() {
    if (state.playing || state.paused) return;
    if (!state.ranges.length) return;
    var target = playbackTargetFromPosition();
    stopPlayback(false);
    state.playId += 1;
    state.playFrom = playFrom;
    if (target.wordIndex) highlightIndex(target.wordIndex);
    playFrom(target.chunkIndex, target.offset).catch(function (error) {
      setStatus(error && error.message ? error.message : 'Could not generate audio');
    });
  }

  async function generateAudio() {
    if (state.generating || state.installing) return;
    var missing = missingLocalVoice();
    if (missing) {
      pointToInstall(missing);
      return;
    }
    if (!api()) {
      setStatus('TTS bridge unavailable');
      return;
    }
    rememberPaperId();
    await restoreSavedPosition();
    stopPlayback(true);
    state.generateStartedAt = Date.now();
    refreshVoiceControls();
    try {
      var restored = await restoreSavedAudio();
      if (restored && preparedAudioComplete()) {
        startPreparedPlayback();
        if (!state.playing && !state.paused) setStatus('Audio ready');
        return;
      }
      state.generating = true;
      setGeneratingUi(true);
      refreshVoiceControls();
      if (restored) {
        state.preparedKey = currentAudioKey();
        startPreparedPlayback();
        await fillMissingChunks();
        if (!state.playing && !state.paused) startPreparedPlayback();
      } else {
        await preparePaperAudio();
      }
      state.appliedSettings = currentSettingsFingerprint();
      if (!state.playing && !state.paused) setStatus('Audio ready');
    } catch (error) {
      state.preparedKey = '';
      setStatus(error && error.message ? error.message : 'Could not generate audio');
    } finally {
      state.generating = false;
      setGeneratingUi(false);
      refreshVoiceControls();
      if (state.preparedKey && !state.playing && !state.paused) setStatus('Audio ready');
      else if (state.preparedKey && state.paused) setStatus('Paused');
      else if (state.preparedKey && state.playing && state.chunks[state.chunkIndex]) {
        var chunk = state.chunks[state.chunkIndex];
        var engineLabel =
          chunk.result.engine === 'kokoro'
            ? 'Kokoro'
            : chunk.result.engine === 'phonon'
              ? 'Phonon'
              : chunk.result.engine === 'pocket'
                ? 'Pocket TTS'
                : chunk.result.engine;
        setStatus(
          engineLabel +
            (state.preparedSource === 'arxiv' ? ' · arXiv text' : '') +
            (chunk.result.timing === 'estimated' ? ' · estimated timing' : '')
        );
      }
    }
  }

  async function startReading(fromIndex) {
    var tts = api();
    if (!tts) {
      setStatus('TTS bridge unavailable');
      return;
    }
    rememberPaperId();
    bindWords();
    if (!state.words.length) {
      setStatus('No words to read');
      return;
    }
    var missing = missingLocalVoice();
    if (missing) {
      pointToInstall(missing);
      return;
    }

    var startIndex = fromIndex || 0;
    await restoreSavedPosition();
    var reuse = preparedAudioReady();
    if (!reuse) {
      try {
        reuse = await restoreSavedAudio();
      } catch (_restoreError) {
        reuse = false;
      }
    }
    if (state.generating && !reuse) return;
    stopPlayback(false);
    var token = ++state.synthesisToken;
    state.playId += 1;
    updateButtons();

    try {
      if (!reuse) {
        setGeneratingUi(true);
        var speechSource = await loadSpeechSource();
        state.preparedSource = speechSource;
        state.bodyWordLimit = bodyLimit();
        refreshFrontMatter();
        alignSpeechToDisplay();
        refreshHeadingRanges();
        state.ranges = sentenceRanges(startIndex, { skipAuthors: !fromIndex });
        state.chunks = state.ranges.map(function () {
          return null;
        });
        state.chunkJobs = [];
        state.gradiumStreams = {};
        prefetchChunks(0);
        state.chunkIndex = 0;
        state.preparedKey = '';
      }
      state.playFrom = playFrom;
      var target = { chunkIndex: 0, offset: 0 };
      if (reuse && fromIndex) {
        var chunkIndex = chunkIndexForWord(fromIndex);
        if (chunkIndex >= 0) {
          var chunk = state.chunks[chunkIndex] || (await ensureChunk(chunkIndex));
          target = { chunkIndex: chunkIndex, offset: offsetForWord(chunk, fromIndex) };
        }
      } else if (reuse) {
        target = playbackTargetFromPosition();
      }
      await playFrom(target.chunkIndex, target.offset);
    } catch (error) {
      if (token !== state.synthesisToken) return;
      stopPlayback(true);
      setGeneratingUi(false);
      setStatus(error && error.message ? error.message : 'Could not generate audio');
    }
  }

  function pauseReading() {
    if (state.paused) return;
    if (!state.playing && !state.waitingForAudio && !state.source) return;
    state.offset = currentTime();
    state.paused = true;
    state.playing = true;
    if (global.SpeechPlayback) global.SpeechPlayback.pause();
    stopSource();
    suspendAudio();
    cancelTick();
    updateButtons();
    setStatus('Paused');
    persistPosition(false);
  }

  function resumeReading() {
    if (!state.paused) return;
    state.paused = false;
    if (global.SpeechPlayback) global.SpeechPlayback.resume();
    notifyResumeWaiters();
    if (state.waitingForAudio || state.chunkEnded || (!state.buffer && state.streamIndex < 0)) {
      updateButtons();
      setStatus(state.generating ? 'Generating audio' : 'Reading');
      return;
    }
    if (state.streamIndex >= 0 && !(state.chunks[state.streamIndex] && state.chunks[state.streamIndex].buffer)) {
      playGradiumStream(state.streamIndex, state.offset);
      setStatus('Reading');
      return;
    }
    var plan = speechPlan();
    var resumeDuration = state.buffer ? state.buffer.duration : state.duration;
    var atEnd = plan && typeof plan.resumeReachesEnd === 'function'
      ? plan.resumeReachesEnd(state.offset, resumeDuration)
      : state.offset >= Math.max(0, resumeDuration - 0.02);
    if (atEnd) {
      state.chunkEnded = true;
      if (typeof state.onChunkEnded === 'function') state.onChunkEnded();
      updateButtons();
      setStatus('Reading');
      return;
    }
    playBuffer(state.buffer, state.offset);
    setStatus('Reading');
  }

  function seekBy(deltaSeconds) {
    var delta = Number(deltaSeconds) || 0;
    if (!state.chunks.length) {
      startReading(0);
      return;
    }
    var plan = speechPlan();
    var durations = state.chunks.map(function (chunk) {
      return chunk && chunk.buffer ? chunk.buffer.duration : 0;
    });
    var target = plan && typeof plan.seekTarget === 'function'
      ? plan.seekTarget(state.chunkIndex || 0, currentTime(), delta, durations)
      : { chunkIndex: state.chunkIndex || 0, offset: currentTime() };
    var index = target.chunkIndex;
    var offset = target.offset;
    var playId = ++state.playId;
    state.paused = false;
    notifyResumeWaiters();
    if (typeof state.onChunkEnded === 'function') {
      var finishChunk = state.onChunkEnded;
      state.onChunkEnded = null;
      finishChunk();
    }
    stopSource();
    if (typeof state.playFrom === 'function') {
      state.playFrom(index, offset).catch(function (error) {
        if (playId !== state.playId) return;
        setStatus(error && error.message ? error.message : 'Could not skip');
      });
    }
    persistPosition(false);
  }

  function skipBack(seconds) {
    var plan = speechPlan();
    var amount = plan && typeof plan.skipSeconds === 'function' ? plan.skipSeconds(Number(seconds)) : (Number(seconds) || 15);
    seekBy(-amount);
  }

  function skipForward(seconds) {
    var plan = speechPlan();
    var amount = plan && typeof plan.skipSeconds === 'function' ? plan.skipSeconds(Number(seconds)) : (Number(seconds) || 15);
    seekBy(amount);
  }

  function chunkIndexForWord(wordIndex) {
    var plan = speechPlan();
    if (!plan) return -1;
    return plan.chunkIndexForWord(state.ranges, wordIndex);
  }

  function offsetForWord(chunk, wordIndex) {
    if (!chunk || !chunk.timings) return 0;
    var plan = speechPlan();
    if (!plan) return 0;
    return plan.offsetForWord(chunk.timings, wordIndex);
  }

  function clearJumpSelection() {
    if (global.PaperHighlights && typeof global.PaperHighlights.dismissSelection === 'function') {
      global.PaperHighlights.dismissSelection();
    } else {
      var selection = global.getSelection && global.getSelection();
      if (selection && selection.rangeCount) selection.removeAllRanges();
    }
    var toolbar = global.document.getElementById('passage-comment-toolbar');
    if (toolbar) toolbar.hidden = true;
  }

  async function jumpToWord(index) {
    var plan = speechPlan();
    var wordIndex = plan && typeof plan.jumpWordIndex === 'function'
      ? plan.jumpWordIndex(Number(index))
      : Math.max(0, Number(index) || 0);
    bindWords();
    var readable = plan && typeof plan.jumpIsReadable === 'function'
      ? plan.jumpIsReadable(wordIndex, readableWordCount())
      : wordIndex < readableWordCount();
    if (!readable) {
      setStatus('That part of the paper is not read aloud.');
      return;
    }
    var missing = missingLocalVoice();
    if (missing) {
      pointToInstall(missing);
      return;
    }
    if (!state.ranges.length || !preparedAudioReady()) {
      if (state.generating) return;
      startReading(wordIndex);
      return;
    }
    var chunkIndex = chunkIndexForWord(wordIndex);
    if (chunkIndex < 0) {
      if (state.generating) return;
      startReading(wordIndex);
      return;
    }
    stopPlayback(false);
    state.paused = false;
    state.playId += 1;
    var playId = state.playId;
    state.playFrom = playFrom;
    highlightIndex(wordIndex);
    try {
      var chunk = state.chunks[chunkIndex] || (await ensureChunk(chunkIndex));
      if (playId !== state.playId) return;
      await playFrom(chunkIndex, offsetForWord(chunk, wordIndex));
    } catch (error) {
      if (playId !== state.playId) return;
      setStatus(error && error.message ? error.message : 'Could not start from that word');
    }
  }

  function togglePlay() {
    var plan = speechPlan();
    var action = plan && typeof plan.togglePlayAction === 'function'
      ? plan.togglePlayAction(
        Boolean(state.playing),
        Boolean(state.paused),
        Boolean(state.generating),
        preparedAudioReady(),
        Boolean(state.savedPosition && state.savedPosition.finished),
        state.activeIndex
      )
      : '';
    if (action === 'pause') {
      pauseReading();
      return;
    }
    if (action === 'resume') {
      resumeReading();
      return;
    }
    if (action === 'ignore') return;
    if (action === 'restart') {
      startReading(0);
      return;
    }
    if (action === 'start-active') {
      startReading(state.activeIndex);
      return;
    }
    if (action === 'start') startReading(0);
  }

  function fillSelect(select, options, value) {
    select.innerHTML = '';
    options.forEach(function (option) {
      var node = global.document.createElement('option');
      node.value = option.value;
      node.textContent = option.label;
      if (option.disabled) node.disabled = true;
      select.appendChild(node);
    });
    if (value) select.value = value;
  }

  function currentProvider() {
    return global.ExternalTts && global.ExternalTts.current ? global.ExternalTts.current().provider : 'local';
  }

  function paceRange(provider) {
    var plan = speechPlan();
    if (!plan || typeof plan.paceRange !== 'function') return null;
    return plan.paceRange(provider || '', state.engine || '') || null;
  }

  function clamp(value, min, max, fallback) {
    var plan = speechPlan();
    if (!plan || typeof plan.clampNumber !== 'function') return fallback;
    return plan.clampNumber(Number(value), min, max, fallback);
  }

  function readPrefs() {
    try {
      return JSON.parse(global.localStorage.getItem(PREFS_KEY) || '{}') || {};
    } catch (_error) {
      return {};
    }
  }

  function writePrefs() {
    var prefs = readPrefs();
    prefs.engine = state.engine;
    prefs.pace = state.pace;
    prefs.speed = state.speed;
    prefs.voices = prefs.voices || {};
    prefs.voices[voicePrefKey()] = state.voice;
    try {
      global.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (_error) {
      /* ignore quota / private mode */
    }
  }

  function voicePrefKey() {
    var provider = currentProvider();
    if (provider === 'local') return 'local:' + (state.engine || DEFAULT_ENGINE);
    return provider;
  }

  function restorePrefs() {
    var prefs = readPrefs();
    if (prefs.engine) applyVoiceChoice(prefs.engine);
    state.pace = clamp(prefs.pace, 0.5, 2, 1);
    state.speed = clamp(prefs.speed, 0.75, 2, 1);
    var storedVoice = prefs.voices && prefs.voices[voicePrefKey()];
    if (storedVoice) state.voice = storedVoice;
  }

  function speakerOptions() {
    var provider = currentProvider();
    if (provider === 'local') {
      var engine = selectedEngine();
      var voices = (engine && engine.voices && engine.voices.length ? engine.voices : null) ||
        (state.engine === 'pocket' ? POCKET_FALLBACK : state.engine === 'phonon' ? ['default'] : KOKORO_FALLBACK);
      var plan = speechPlan();
      var english = voices.filter(function (voice) {
        return !plan || typeof plan.kokoroVoiceAllowed !== 'function' || plan.kokoroVoiceAllowed(state.engine || '', voice);
      });
      return (english.length ? english : voices).map(function (voice) {
        return { value: voice, label: voice };
      });
    }
    if (provider === 'custom') {
      var custom = global.ExternalTts && global.ExternalTts.current ? global.ExternalTts.current() : {};
      var name = (custom.providers && custom.providers.custom && custom.providers.custom.voice) || custom.customVoice || state.voice || '';
      return name ? [{ value: name, label: name }] : [{ value: '', label: 'Settings voice' }];
    }
    return (CLOUD_VOICES[provider] || []).map(function (voice) {
      return { value: voice.id, label: voice.label };
    });
  }

  function speechPayload(text, provider, range) {
    var selected = provider || currentProvider() || 'local';
    var plan = speechPlan();
    if (plan && typeof plan.speechRequest === 'function') {
      return plan.speechRequest(
        text,
        selected,
        state.engine || DEFAULT_ENGINE,
        state.voice || DEFAULT_VOICE,
        state.voice || '',
        Number(state.pace),
        Boolean(range && range.heading)
      );
    }
    var payload = {
      text: text,
      engine: state.engine || DEFAULT_ENGINE,
      voice: state.voice || DEFAULT_VOICE,
      pace: state.pace,
      speed: state.pace,
      provider: selected,
      heading: Boolean(range && range.heading),
    };
    if (selected === 'elevenlabs' || selected === 'gradium') {
      payload.voiceId = state.voice;
    }
    return payload;
  }

  function choiceForEngine(engineId) {
    for (var i = 0; i < VOICE_CHOICES.length; i++) {
      if (VOICE_CHOICES[i].engine === engineId) return VOICE_CHOICES[i];
    }
    return VOICE_CHOICES[0];
  }

  function applyVoiceChoice(choiceId) {
    var choice = choiceForEngine(choiceId || DEFAULT_ENGINE);
    state.engine = choice.engine;
    state.voice = choice.voice;
  }

  function refreshVoiceControls() {
    var host = global.document.getElementById('tts-voice');
    var speaker = global.document.getElementById('tts-speaker');
    var paceRow = global.document.getElementById('tts-pace-row');
    var pace = global.document.getElementById('tts-pace');
    var paceValue = global.document.getElementById('tts-pace-value');
    var speed = global.document.getElementById('tts-speed');
    var speedValue = global.document.getElementById('tts-speed-value');
    var voiceBlock = global.document.getElementById('tts-local-voices');
    var provider = currentProvider();
    if (voiceBlock) voiceBlock.hidden = provider !== 'local';
    if (host) {
      host.querySelectorAll('[data-voice-choice]').forEach(function (button) {
        var selected = button.getAttribute('data-voice-choice') === state.engine;
        button.setAttribute('aria-pressed', selected ? 'true' : 'false');
      });
    }
    if (speaker) {
      var options = speakerOptions();
      if (!options.some(function (option) { return option.value === state.voice; })) {
        state.voice = options[0] ? options[0].value : state.voice;
      }
      fillSelect(speaker, options, state.voice);
    }
    var range = paceRange(provider);
    if (paceRow) paceRow.hidden = !range;
    if (pace && range) {
      pace.min = String(range.min);
      pace.max = String(range.max);
      pace.step = String(range.step);
      state.pace = clamp(state.pace, range.min, range.max, 1);
      pace.value = String(state.pace);
    }
    if (paceValue) paceValue.textContent = Number(state.pace).toFixed(2) + 'x';
    if (speed) speed.value = String(state.speed);
    if (speedValue) speedValue.textContent = Number(state.speed).toFixed(2) + 'x';
    refreshInstallControls();
  }

  function refreshInstallControls() {
    var setupButton = global.document.getElementById('tts-setup-speech');
    var installButton = global.document.getElementById('tts-install-voice');
    var installRow = global.document.getElementById('tts-install-row');
    var provider = currentProvider();
    var engine = selectedEngine();
    var local = provider === 'local';
    var missing = Boolean(engine && engine.available === false);
    if (installRow) installRow.hidden = !local || (state.setupReady && !missing && !state.installing && !state.installError);
    if (setupButton) {
      setupButton.hidden = !local || state.setupReady;
      setupButton.disabled = state.installing;
      setupButton.textContent = state.installing && setupButton.dataset.busy === '1' ? 'Setting up…' : 'Set up speech';
    }
    if (installButton) {
      installButton.hidden = !local || !missing;
      installButton.disabled = state.installing;
      var label = engine && engine.label ? engine.label : 'voice';
      installButton.textContent = state.installing && installButton.dataset.busy === '1' ? 'Installing…' : 'Install';
      installButton.setAttribute('aria-label', 'Install ' + label);
      if (!missing) installButton.classList.remove('is-needed');
    }
    var generateButton = global.document.getElementById('tts-generate-audio');
    if (generateButton) generateButton.disabled = state.generating || state.installing;
  }

  function applySpeechStatus(status) {
    state.engines = (status && status.engines) || [];
    state.setupReady = Boolean(status && status.setupReady);
    if (!readPrefs().engine) applyVoiceChoice((status && status.defaultEngine) || DEFAULT_ENGINE);
    restorePrefs();
    refreshVoiceControls();
    var engine = selectedEngine();
    if (state.installError) {
      setStatus(state.installError);
    } else if (engine && engine.available === false) {
      setStatus(engine.reason || 'Kokoro unavailable');
    }
  }

  async function runSpeechInstall(kind) {
    var tts = api();
    if (!tts) {
      state.installError = 'TTS bridge unavailable';
      setStatus(state.installError);
      refreshInstallControls();
      return;
    }
    var engine = selectedEngine();
    var engineId = kind === 'setup' ? 'kokoro' : (engine && engine.id) || state.engine;
    state.installing = true;
    state.installError = '';
    if (kind === 'setup') {
      var setupButton = global.document.getElementById('tts-setup-speech');
      if (setupButton) setupButton.dataset.busy = '1';
    } else {
      var installButton = global.document.getElementById('tts-install-voice');
      if (installButton) installButton.dataset.busy = '1';
    }
    refreshInstallControls();
    setStatus(kind === 'setup' ? 'Setting up local speech…' : 'Installing ' + ((engine && engine.label) || 'voice') + '…');
    try {
      var result = kind === 'setup' ? await tts.setup() : await tts.install(engineId);
      if (!result || result.ok === false) {
        throw new Error((result && result.error) || (kind === 'setup' ? 'Speech setup failed' : 'Voice install failed'));
      }
      state.installError = '';
      applySpeechStatus(result);
      var ready = selectedEngine();
      if (ready && ready.available) {
        setStatus((ready.label || 'Voice') + ' is ready');
      } else if (kind === 'setup' && result.setupReady) {
        setStatus('Local speech is ready');
      }
    } catch (error) {
      state.installError = (error && error.message) || (kind === 'setup' ? 'Speech setup failed' : 'Voice install failed');
      setStatus(state.installError);
      try {
        var status = await tts.status();
        state.engines = (status && status.engines) || state.engines;
        state.setupReady = Boolean(status && status.setupReady);
      } catch (_statusError) {
        /* keep the failure message */
      }
    } finally {
      state.installing = false;
      var setupDone = global.document.getElementById('tts-setup-speech');
      var installDone = global.document.getElementById('tts-install-voice');
      if (setupDone) setupDone.dataset.busy = '';
      if (installDone) installDone.dataset.busy = '';
      refreshVoiceControls();
      if (state.installError) setStatus(state.installError);
    }
  }

  function buildToolbar(doc) {
    var bar = doc.createElement('div');
    bar.className = 'tts-toolbar';

    var voiceBlock = doc.createElement('div');
    voiceBlock.className = 'tts-voice-block';
    var voiceCaption = doc.createElement('div');
    voiceCaption.className = 'tts-voice-caption';
    voiceCaption.textContent = 'Voice';
    var voiceChoices = doc.createElement('div');
    voiceChoices.id = 'tts-voice';
    voiceChoices.className = 'tts-voice-choices';
    voiceChoices.setAttribute('role', 'group');
    voiceChoices.setAttribute('aria-label', 'Voice');
    VOICE_CHOICES.forEach(function (choice) {
      var button = doc.createElement('button');
      button.type = 'button';
      button.className = 'tts-voice-choice';
      button.setAttribute('data-voice-choice', choice.id);
      button.textContent = choice.label;
      button.addEventListener('click', function () {
        persistPosition(false);
        stopPlayback(true);
        clearPreparedAudio();
        applyVoiceChoice(choice.id);
        var stored = readPrefs();
        var nextVoice = stored.voices && stored.voices['local:' + choice.engine];
        state.voice = nextVoice || choice.voice;
        state.installError = '';
        writePrefs();
        refreshVoiceControls();
        adoptSettingsChange();
      });
      voiceChoices.appendChild(button);
    });
    voiceBlock.appendChild(voiceCaption);
    voiceBlock.appendChild(voiceChoices);
    voiceBlock.id = 'tts-local-voices';

    var installRow = doc.createElement('div');
    installRow.id = 'tts-install-row';
    installRow.className = 'tts-install-row';

    var setupButton = doc.createElement('button');
    setupButton.type = 'button';
    setupButton.id = 'tts-setup-speech';
    setupButton.className = 'tts-install-button';
    setupButton.textContent = 'Set up speech';
    setupButton.addEventListener('click', function () {
      runSpeechInstall('setup');
    });

    var installButton = doc.createElement('button');
    installButton.type = 'button';
    installButton.id = 'tts-install-voice';
    installButton.className = 'tts-install-button tts-primary';
    installButton.textContent = 'Install';
    installButton.addEventListener('click', function () {
      runSpeechInstall('install');
    });

    installRow.appendChild(setupButton);
    installRow.appendChild(installButton);
    voiceBlock.appendChild(installRow);

    var speakerRow = doc.createElement('label');
    speakerRow.className = 'tts-setting-row';
    var speakerCaption = doc.createElement('span');
    speakerCaption.textContent = 'Speaker';
    var speaker = doc.createElement('select');
    speaker.id = 'tts-speaker';
    speaker.setAttribute('aria-label', 'Speaker or voice');
    speaker.addEventListener('change', function () {
      persistPosition(false);
      state.voice = speaker.value;
      clearPreparedAudio();
      writePrefs();
      adoptSettingsChange();
    });
    speakerRow.appendChild(speakerCaption);
    speakerRow.appendChild(speaker);

    function settingSlider(id, label, min, max, step, value, onInput) {
      var row = doc.createElement('label');
      row.className = 'tts-setting-row';
      row.id = id + '-row';
      var caption = doc.createElement('span');
      caption.textContent = label;
      var input = doc.createElement('input');
      input.type = 'range';
      input.id = id;
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(value);
      input.setAttribute('aria-label', label);
      var readout = doc.createElement('em');
      readout.id = id + '-value';
      readout.textContent = Number(value).toFixed(2) + 'x';
      input.addEventListener('input', function () {
        onInput(Number(input.value));
        readout.textContent = Number(input.value).toFixed(2) + 'x';
        writePrefs();
        if (id === 'tts-pace') {
          persistPosition(false);
          clearPreparedAudio();
          if (state.settingsAdoptTimer) global.clearTimeout(state.settingsAdoptTimer);
          state.settingsAdoptTimer = global.setTimeout(function () {
            state.settingsAdoptTimer = 0;
            adoptSettingsChange();
          }, 220);
        } else {
          persistPosition(false);
        }
      });
      row.appendChild(caption);
      row.appendChild(input);
      row.appendChild(readout);
      return row;
    }

    var paceRow = settingSlider('tts-pace', 'Pace', 0.5, 2, 0.05, state.pace, function (value) {
      state.pace = value;
    });
    var speedRow = settingSlider('tts-speed', 'Speed', 0.75, 2, 0.05, state.speed, function (value) {
      state.speed = value;
    });

    var generateRow = doc.createElement('div');
    generateRow.className = 'tts-generate-row';
    var generateButton = doc.createElement('button');
    generateButton.type = 'button';
    generateButton.id = 'tts-generate-audio';
    generateButton.className = 'tts-generate-button tts-primary';
    generateButton.textContent = 'Generate audio';
    generateButton.addEventListener('click', function () {
      generateAudio();
    });
    generateRow.appendChild(generateButton);

    var statusRow = doc.createElement('div');
    statusRow.className = 'tts-status-row';
    var spinner = doc.createElement('span');
    spinner.id = 'tts-generate-spinner';
    spinner.className = 'tts-spinner';
    spinner.hidden = true;
    spinner.setAttribute('aria-hidden', 'true');
    var status = doc.createElement('div');
    status.className = 'tts-status';
    status.textContent = 'Ready';
    statusRow.appendChild(spinner);
    statusRow.appendChild(status);

    bar.appendChild(voiceBlock);
    bar.appendChild(speakerRow);
    bar.appendChild(paceRow);
    bar.appendChild(speedRow);
    bar.appendChild(generateRow);
    bar.appendChild(statusRow);
    return bar;
  }

  function openChosenPdf(file) {
    if (!global.PdfViewer || typeof global.PdfViewer.open !== 'function') {
      setStatus('PDF viewer unavailable');
      return;
    }
    stopPlayback(true);
    if (state.objectUrl) {
      global.URL.revokeObjectURL(state.objectUrl);
      state.objectUrl = null;
    }
    state.objectUrl = global.URL.createObjectURL(file);
    setStatus('Opening PDF…');
    global.PdfViewer.open(state.objectUrl);
  }

  function bindWords() {
    var nodes = wordElements();
    state.nodes = nodes;
    var measured = nodes.map(function (node) {
      var rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
      if ((!rect || !rect.height) && node.parentElement && node.parentElement.getBoundingClientRect) {
        rect = node.parentElement.getBoundingClientRect();
      }
      var host = node.closest ? node.closest('[data-page-number]') : null;
      var base = host && host.getBoundingClientRect ? host.getBoundingClientRect().top : 0;
      var height = rect && rect.height ? rect.height : 0;
      var top = height ? rect.top - base : null;
      var hostSpan = node.parentElement;
      var hostStyle = hostSpan && hostSpan.getAttribute ? hostSpan.getAttribute('style') || '' : '';
      var pdfSize = hostStyle.match(/\*\s*([0-9.]+)px/);
      var fontSize = pdfSize ? Number(pdfSize[1]) : 0;
      if (!fontSize) {
        var style = node.ownerDocument && node.ownerDocument.defaultView
          ? node.ownerDocument.defaultView.getComputedStyle(hostSpan || node)
          : null;
        fontSize = style ? parseFloat(style.fontSize) : 0;
      }
      if (!fontSize && height) fontSize = height;
      return {
        text: (node.textContent || '').trim(),
        page: node.dataset.page || '',
        top: top,
        height: height,
        fontSize: fontSize || 0,
      };
    });
    var headingsApi = speechHeadings();
    if (headingsApi && typeof headingsApi.assignWordLines === 'function') {
      state.words = headingsApi.assignWordLines(measured) || [];
    } else {
      state.words = [];
    }
    state.bodyWordLimit = bodyLimit();
    refreshFrontMatter();
    refreshHeadingRanges();
    nodes.forEach(function (node, index) {
      if (node.dataset.ttsBound === '1') return;
      node.dataset.ttsBound = '1';
      node.addEventListener('mousedown', function (event) {
        if (event.detail > 1) event.preventDefault();
      });
      node.addEventListener('dblclick', function (event) {
        event.preventDefault();
        clearJumpSelection();
        jumpToWord(index);
        global.setTimeout(clearJumpSelection, 0);
        global.setTimeout(clearJumpSelection, 50);
      });
    });
    state.boundCount = nodes.length;
    if (nodes.length && !state.playing && state.activeIndex < 0) {
      var engine = selectedEngine();
      if (state.installing || state.generating) return;
      if (state.installError) {
        setStatus(state.installError);
        return;
      }
      if (state.preparedKey) {
        setStatus('Audio ready');
        return;
      }
      if (currentProvider() === 'local' && engine && engine.available === false) {
        setStatus(engine.reason || 'Selected voice is not installed');
        return;
      }
      setStatus('Ready');
    }
  }

  function attachToolbar(viewer) {
    var host = global.document.getElementById('reader-tts');
    if (host && !host.querySelector('.tts-toolbar')) {
      var bar = buildToolbar((viewer && viewer.ownerDocument) || global.document);
      host.appendChild(bar);
      refreshVoiceControls();
    }
    updateButtons();
  }

  function attachOverlay(viewer) {
    var root = viewer || viewerEl();
    if (!root || root.querySelector('.tts-transport')) return;
    var doc = root.ownerDocument;
    var bar = doc.createElement('div');
    bar.className = 'tts-transport';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Read aloud transport');

    var skip = doc.createElement('button');
    skip.type = 'button';
    skip.id = 'tts-overlay-skip';
    skip.className = 'tts-transport-skip';
    skip.title = 'Skip back 15 seconds';
    skip.setAttribute('aria-label', 'Skip back 15 seconds');
    skip.innerHTML = skipBackIcon();
    skip.addEventListener('click', function () {
      skipBack(15);
    });

    var toggle = doc.createElement('button');
    toggle.type = 'button';
    toggle.id = 'tts-overlay-toggle';
    toggle.className = 'tts-transport-toggle';
    toggle.title = 'Play';
    toggle.setAttribute('aria-label', 'Play');
    toggle.innerHTML = playIcon();
    toggle.addEventListener('click', togglePlay);

    var skipForwardButton = doc.createElement('button');
    skipForwardButton.type = 'button';
    skipForwardButton.id = 'tts-overlay-skip-forward';
    skipForwardButton.className = 'tts-transport-skip';
    skipForwardButton.title = 'Skip forward 15 seconds';
    skipForwardButton.setAttribute('aria-label', 'Skip forward 15 seconds');
    skipForwardButton.innerHTML = skipForwardIcon();
    skipForwardButton.addEventListener('click', function () {
      skipForward(15);
    });

    bar.appendChild(skip);
    bar.appendChild(toggle);
    bar.appendChild(skipForwardButton);
    root.appendChild(bar);
  }

  function syncViewer() {
    var viewer = viewerEl();
    if (!viewer) return;
    attachToolbar(viewer);
    attachOverlay(viewer);
    if (viewer.dataset.pdfReady === 'true') {
      var nodes = wordElements();
      if (nodes.length !== state.boundCount || (nodes[0] && nodes[0].dataset.ttsBound !== '1')) {
        var keepIndex = state.activeIndex;
        bindWords();
        if (keepIndex >= 0) highlightIndex(keepIndex);
      }
    }
  }

  async function refreshStatus() {
    var tts = api();
    if (!tts) {
      setStatus('TTS bridge unavailable');
      return;
    }
    try {
      var status = await tts.status();
      applySpeechStatus(status);
    } catch (error) {
      setStatus(error && error.message ? error.message : 'TTS status failed');
    }
  }

  function mount() {
    var viewer = viewerEl();
    if (!viewer) return viewer;
    ensureStylesheet(viewer.ownerDocument);
    viewer.classList.add('pdf-viewer-root');

    if (viewer.dataset.ttsMounted !== '1') {
      viewer.dataset.ttsMounted = '1';
      restorePrefs();
      state.appliedSettings = currentSettingsFingerprint();
      global.document.addEventListener('paper-reader:tts-provider', function () {
        restorePrefs();
        refreshVoiceControls();
        if (currentSettingsFingerprint() === state.appliedSettings) return;
        adoptSettingsChange();
      });
      global.document.addEventListener('paper-reader:tts-source', function () {
        if (currentSettingsFingerprint() === state.appliedSettings) return;
        adoptSettingsChange();
      });
      viewer.addEventListener('pdf-viewer:documentclosed', function () {
        persistPosition(false);
        state.restoreToken += 1;
        state.paperId = '';
        state.savedPosition = null;
        state.restoredPaperId = '';
        clearPreparedAudio();
      });
      viewer.addEventListener('pdf-viewer:documentloaded', function () {
        rememberPaperId();
        restoreSavedSession(true);
      });
      if (viewer.dataset.pdfReady === 'true') {
        rememberPaperId();
        restoreSavedSession(true);
      }
      global.addEventListener('beforeunload', function () {
        persistPosition(false);
      });
      if (api() && typeof api().onInstallProgress === 'function') {
        api().onInstallProgress(function (progress) {
          if (!state.installing) return;
          if (progress && progress.message) setStatus(progress.message);
        });
      }
      if (api() && typeof api().onSpeechStream === 'function') {
        api().onSpeechStream(onGradiumStreamEvent);
      }
      var observer = new MutationObserver(function () {
        syncViewer();
      });
      observer.observe(viewer, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-pdf-ready'],
      });
      refreshStatus();
    }

    syncViewer();
    return viewer;
  }

  function autoMount() {
    mount();
  }

  global.TtsHighlight = {
    mount: mount,
    start: startReading,
    jump: jumpToWord,
    pause: pauseReading,
    skipBack: skipBack,
    skipForward: skipForward,
    toggle: togglePlay,
    stop: function () {
      stopPlayback(true);
    },
    prefs: function () {
      return { engine: state.engine, voice: state.voice, pace: state.pace, speed: state.speed };
    },
    headings: function () {
      return (state.headingRanges || []).slice();
    },
    ranges: function () {
      return (state.ranges || []).slice();
    },
    defaultEngine: DEFAULT_ENGINE,
    defaultVoice: DEFAULT_VOICE,
  };

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', autoMount);
    } else {
      autoMount();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
