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
  var VOICE_CHOICES = [
    { id: 'kokoro', label: 'Kokoro', engine: 'kokoro', voice: 'af_heart' },
    { id: 'phonon', label: 'Phonon', engine: 'phonon', voice: 'default' },
    { id: 'pocket', label: 'Pocket TTS', engine: 'pocket', voice: 'alba' },
  ];

  var state = {
    words: [],
    nodes: [],
    boundCount: -1,
    engine: DEFAULT_ENGINE,
    voice: DEFAULT_VOICE,
    engines: [],
    playing: false,
    paused: false,
    activeIndex: -1,
    audioContext: null,
    source: null,
    startedAt: 0,
    offset: 0,
    duration: 0,
    timings: [],
    raf: 0,
    synthesisToken: 0,
    objectUrl: null,
    attaching: false,
  };

  function viewerEl() {
    return global.document.getElementById(VIEWER_ID);
  }

  function api() {
    return global.paperReader && global.paperReader.tts;
  }

  function setStatus(text) {
    var node = global.document.querySelector('#reader-tts .tts-status, #pdf-viewer .tts-status');
    if (node) node.textContent = text || '';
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
    nodes.forEach(function (node, i) {
      node.classList.toggle('is-active', i === index);
      node.classList.toggle('is-read', i < index);
    });
    state.activeIndex = index;
    var active = nodes[index];
    if (active && active.scrollIntoView) {
      active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function currentTime() {
    if (!state.audioContext) return state.offset;
    if (!state.playing || state.paused) return state.offset;
    return state.offset + (state.audioContext.currentTime - state.startedAt);
  }

  function indexForTime(time) {
    var timings = state.timings;
    if (!timings.length) return -1;
    if (time < timings[0].start) return 0;
    for (var i = 0; i < timings.length; i++) {
      if (time < timings[i].end || i === timings.length - 1) return i;
    }
    return timings.length - 1;
  }

  function tick() {
    if (!state.playing || state.paused) return;
    var time = currentTime();
    if (time >= state.duration) {
      stopPlayback(true);
      setStatus('Finished');
      return;
    }
    var slot = indexForTime(time);
    var wordIndex = state.timings[slot] ? state.timings[slot].index : slot;
    highlightIndex(wordIndex);
    state.raf = global.requestAnimationFrame(tick);
  }

  function stopSource() {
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
    state.synthesisToken += 1;
    state.playing = false;
    state.paused = false;
    state.offset = 0;
    if (typeof state.onChunkEnded === 'function') {
      var finishChunk = state.onChunkEnded;
      state.onChunkEnded = null;
      finishChunk();
    }
    if (state.raf) {
      global.cancelAnimationFrame(state.raf);
      state.raf = 0;
    }
    stopSource();
    if (resetHighlight) clearHighlight();
    updateButtons();
  }

  function updateButtons() {
    var play = global.document.getElementById('tts-play');
    var pause = global.document.getElementById('tts-pause');
    var stop = global.document.getElementById('tts-stop');
    if (play) play.disabled = state.playing && !state.paused;
    if (pause) pause.disabled = !state.playing || state.paused;
    if (stop) stop.disabled = !state.playing && state.activeIndex < 0;
  }

  function decodeWav(base64) {
    var binary = global.atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    if (!state.audioContext) {
      state.audioContext = new (global.AudioContext || global.webkitAudioContext)();
    }
    return state.audioContext.decodeAudioData(bytes.buffer.slice(0));
  }

  function playBuffer(buffer, offsetSeconds) {
    stopSource();
    if (!state.audioContext) {
      state.audioContext = new (global.AudioContext || global.webkitAudioContext)();
    }
    var source = state.audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(state.audioContext.destination);
    var offset = Math.max(0, offsetSeconds || 0);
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
        if (typeof state.onChunkEnded === 'function') {
          state.onChunkEnded();
        } else {
          stopPlayback(true);
          setStatus('Finished');
        }
      }
    };
    updateButtons();
    state.raf = global.requestAnimationFrame(tick);
  }

  function sentenceRanges(fromIndex) {
    var ranges = [];
    var start = fromIndex || 0;
    for (var i = start; i < state.words.length; i++) {
      var text = state.words[i].text || '';
      if (/[.!?]["')\]]?$/.test(text) || i === state.words.length - 1) {
        ranges.push({ start: start, end: i + 1 });
        start = i + 1;
      }
    }
    return ranges;
  }

  function rangeText(range) {
    if (state.speechWords && state.speechWords.length) {
      var start = mapIndex(range.start, state.words.length, state.speechWords.length);
      var end = Math.max(start + 1, mapIndex(range.end, state.words.length, state.speechWords.length));
      return state.speechWords.slice(start, end).join(' ');
    }
    return state.words
      .slice(range.start, range.end)
      .map(function (word) {
        return word.text;
      })
      .join(' ');
  }

  function mapIndex(index, fromCount, toCount) {
    if (!fromCount || !toCount) return 0;
    return Math.max(0, Math.min(toCount, Math.round((index / fromCount) * toCount)));
  }

  function loadSpeechSource() {
    state.speechWords = null;
    var paper = global.PdfViewer && global.PdfViewer.currentPaper && global.PdfViewer.currentPaper();
    var source = global.ReaderChrome && global.ReaderChrome.ttsSource ? global.ReaderChrome.ttsSource() : 'pdf';
    var apiLib = global.paperReader && global.paperReader.library;
    if (source !== 'arxiv' || !paper || !(paper.hasArxivText || paper.arxivId) || !apiLib || typeof apiLib.readTtsText !== 'function') {
      return Promise.resolve('pdf');
    }
    return apiLib.readTtsText(paper.id).then(function (text) {
      var words = String(text || '')
        .split(/\s+/)
        .filter(Boolean);
      state.speechWords = words.length ? words : null;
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

  async function startReading(fromIndex) {
    var tts = api();
    if (!tts) {
      setStatus('TTS bridge unavailable');
      return;
    }
    bindWords();
    if (!state.words.length) {
      setStatus('No words to read');
      return;
    }
    var speechSource = await loadSpeechSource();
    var engine = selectedEngine();
    if (engine && engine.available === false) {
      setStatus(engine.reason || 'Selected voice engine is unavailable');
      return;
    }

    var startIndex = fromIndex || 0;
    stopPlayback(false);
    var token = ++state.synthesisToken;
    var ranges = sentenceRanges(startIndex);
    setStatus('Synthesizing with ' + (engine ? engine.label : 'Kokoro') + '…');
    updateButtons();

    async function synthesizeRange(range) {
      var result = await tts.synthesize({
        text: rangeText(range),
        engine: state.engine || DEFAULT_ENGINE,
        voice: state.voice || DEFAULT_VOICE,
        speed: 1,
      });
      if (!result || result.ok === false) {
        throw new Error((result && result.error) || 'Synthesis failed');
      }
      var buffer = await decodeWav(result.wavBase64);
      var timings = (result.words || []).map(function (word, i) {
        return {
          text: word.text,
          start: Number(word.start) || 0,
          end: Number(word.end) || 0,
          index: range.start + i,
        };
      });
      return { buffer: buffer, timings: timings, result: result, range: range };
    }

    function playChunk(chunk) {
      state.timings = chunk.timings;
      state.timingMode = chunk.result.timing || 'phoneme';
      playBuffer(chunk.buffer, 0);
      highlightIndex(chunk.range.start);
      var engineLabel =
        chunk.result.engine === 'kokoro'
          ? 'Kokoro'
          : chunk.result.engine === 'phonon'
            ? 'Phonon'
            : chunk.result.engine === 'pocket'
              ? 'Pocket TTS'
              : chunk.result.engine;
      setStatus(engineLabel + (speechSource === 'arxiv' ? ' · arXiv text' : ''));
    }

    function waitForChunkEnd() {
      return new Promise(function (resolve) {
        state.onChunkEnded = function () {
          state.onChunkEnded = null;
          resolve();
        };
      });
    }

    try {
      var nextChunk = synthesizeRange(ranges[0]);
      for (var i = 0; i < ranges.length; i++) {
        var chunk = await nextChunk;
        if (token !== state.synthesisToken) return;
        if (i + 1 < ranges.length) {
          nextChunk = synthesizeRange(ranges[i + 1]);
        }
        playChunk(chunk);
        await waitForChunkEnd();
        if (token !== state.synthesisToken) return;
      }
      stopPlayback(true);
      setStatus('Finished');
    } catch (error) {
      if (token !== state.synthesisToken) return;
      stopPlayback(true);
      setStatus(error && error.message ? error.message : 'Synthesis failed');
    }
  }

  function pauseReading() {
    if (!state.playing || state.paused) return;
    state.offset = currentTime();
    state.paused = true;
    state.playing = true;
    stopSource();
    if (state.raf) {
      global.cancelAnimationFrame(state.raf);
      state.raf = 0;
    }
    updateButtons();
    setStatus('Paused');
  }

  function resumeReading() {
    if (!state.paused || !state.buffer) return;
    playBuffer(state.buffer, state.offset);
    setStatus('Reading');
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
    if (!host) return;
    applyVoiceChoice(state.engine || DEFAULT_ENGINE);
    host.querySelectorAll('[data-voice-choice]').forEach(function (button) {
      var selected = button.getAttribute('data-voice-choice') === state.engine;
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
  }

  function buildToolbar(doc) {
    var bar = doc.createElement('div');
    bar.className = 'tts-toolbar';

    var play = doc.createElement('button');
    play.type = 'button';
    play.id = 'tts-play';
    play.className = 'tts-primary';
    play.textContent = 'Read aloud';
    play.addEventListener('click', function () {
      if (state.paused) resumeReading();
      else startReading(0);
    });

    var pause = doc.createElement('button');
    pause.type = 'button';
    pause.id = 'tts-pause';
    pause.textContent = 'Pause';
    pause.disabled = true;
    pause.addEventListener('click', pauseReading);

    var stop = doc.createElement('button');
    stop.type = 'button';
    stop.id = 'tts-stop';
    stop.textContent = 'Stop';
    stop.disabled = true;
    stop.addEventListener('click', function () {
      stopPlayback(true);
      setStatus('Stopped');
    });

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
        applyVoiceChoice(choice.id);
        refreshVoiceControls();
      });
      voiceChoices.appendChild(button);
    });
    voiceBlock.appendChild(voiceCaption);
    voiceBlock.appendChild(voiceChoices);

    var status = doc.createElement('div');
    status.className = 'tts-status';
    status.textContent = 'Ready';

    var actions = doc.createElement('div');
    actions.className = 'tts-actions';
    actions.appendChild(play);
    actions.appendChild(pause);
    actions.appendChild(stop);
    bar.appendChild(actions);
    bar.appendChild(voiceBlock);
    bar.appendChild(status);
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
    state.words = nodes.map(function (node) {
      return { text: (node.textContent || '').trim() };
    });
    nodes.forEach(function (node, index) {
      if (node.dataset.ttsBound === '1') return;
      node.dataset.ttsBound = '1';
      node.addEventListener('click', function (event) {
        event.preventDefault();
        startReading(index);
      });
    });
    state.boundCount = nodes.length;
    if (nodes.length && !state.playing && state.activeIndex < 0) {
      setStatus('Ready');
    }
  }

  function attachToolbar(viewer) {
    var host = global.document.getElementById('reader-tts');
    if (!host || host.querySelector('.tts-toolbar')) return;
    var bar = buildToolbar((viewer && viewer.ownerDocument) || global.document);
    host.appendChild(bar);
    refreshVoiceControls();
    updateButtons();
  }

  function syncViewer() {
    var viewer = viewerEl();
    if (!viewer) return;
    attachToolbar(viewer);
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
      state.engines = (status && status.engines) || [];
      applyVoiceChoice((status && status.defaultEngine) || DEFAULT_ENGINE);
      refreshVoiceControls();
      var engine = selectedEngine();
      if (engine && engine.available === false) {
        setStatus(engine.reason || 'Kokoro unavailable');
      }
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
    stop: function () {
      stopPlayback(true);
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
