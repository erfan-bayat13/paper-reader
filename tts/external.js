'use strict';

const DEFAULT_OPENAI_URL = 'https://api.openai.com/v1/audio/speech';

function makeError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function readError(response) {
  const status = response && response.status ? response.status : 0;
  let detail = '';
  if (response && typeof response.text === 'function') {
    try {
      detail = String(await response.text()).slice(0, 240);
    } catch (_error) {
      detail = '';
    }
  }
  return { status, detail };
}

async function synthesizeOpenAiSpeech(options) {
  const opts = options || {};
  const apiKey = String(opts.apiKey || '').trim();
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const text = String(opts.text || '').trim();
  const voice = String(opts.voice || 'alloy').trim() || 'alloy';
  const url = String(opts.url || DEFAULT_OPENAI_URL).trim() || DEFAULT_OPENAI_URL;

  if (!apiKey) {
    throw makeError('Add a speech API key in Settings.', 'TTS_KEY_MISSING');
  }
  if (!text) {
    throw makeError('Text is required.', 'TTS_TEXT_REQUIRED');
  }

  const payload = {
    model: opts.model || 'tts-1',
    voice: voice,
    input: text,
  };
  if (opts.speed != null || opts.pace != null) {
    const speed = Number(opts.pace != null ? opts.pace : opts.speed);
    if (Number.isFinite(speed)) {
      payload.speed = Math.max(0.25, Math.min(4, speed));
    }
  }

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!response || !response.ok) {
    const info = await readError(response);
    throw makeError(
      'Speech request failed (' + info.status + ')' + (info.detail ? ': ' + info.detail : ''),
      'TTS_REQUEST_FAILED'
    );
  }

  const audio = Buffer.from(await response.arrayBuffer());
  if (!audio.length) {
    throw makeError('The speech provider returned empty audio.', 'TTS_EMPTY_AUDIO');
  }
  return {
    mimeType: response.headers && response.headers.get ? response.headers.get('content-type') || 'audio/mpeg' : 'audio/mpeg',
    audio: audio,
  };
}

async function synthesizeCustomSpeech(options) {
  const opts = options || {};
  const url = String(opts.url || '').trim();
  if (!url) {
    throw makeError('Add a speech endpoint in Settings.', 'TTS_URL_MISSING');
  }
  if (/\/audio\/speech\/?$/i.test(url) || /openai\.com/i.test(url)) {
    return synthesizeOpenAiSpeech(opts);
  }

  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const text = String(opts.text || '').trim();
  const headers = { 'Content-Type': 'application/json', Accept: 'audio/mpeg, audio/wav, application/json' };
  if (opts.apiKey) {
    headers.Authorization = 'Bearer ' + String(opts.apiKey).trim();
  }
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: headers,
    body: JSON.stringify(
      Object.assign(
        {
          text: text,
          input: text,
          voice: opts.voice || '',
        },
        opts.pace != null || opts.speed != null ? { speed: opts.pace != null ? opts.pace : opts.speed } : {}
      )
    ),
  });
  if (!response || !response.ok) {
    const info = await readError(response);
    throw makeError(
      'Speech request failed (' + info.status + ')' + (info.detail ? ': ' + info.detail : ''),
      'TTS_REQUEST_FAILED'
    );
  }
  const contentType = (response.headers && response.headers.get && response.headers.get('content-type')) || '';
  if (/json/i.test(contentType)) {
    const payload = await response.json();
    const encoded = payload.audio_base64 || payload.audioBase64 || payload.wavBase64 || '';
    const audio = Buffer.from(String(encoded), 'base64');
    if (!audio.length) {
      throw makeError('The speech provider returned no audio.', 'TTS_EMPTY_AUDIO');
    }
    return {
      mimeType: payload.mimeType || 'audio/mpeg',
      audio: audio,
      words: Array.isArray(payload.words) ? payload.words : [],
    };
  }
  const audio = Buffer.from(await response.arrayBuffer());
  if (!audio.length) {
    throw makeError('The speech provider returned empty audio.', 'TTS_EMPTY_AUDIO');
  }
  return {
    mimeType: contentType || 'audio/mpeg',
    audio: audio,
  };
}

module.exports = {
  DEFAULT_OPENAI_URL,
  synthesizeOpenAiSpeech,
  synthesizeCustomSpeech,
};
