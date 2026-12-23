'use strict';

const DEFAULT_BASE_URL = 'https://api.elevenlabs.io';
const DEFAULT_MODEL_ID = 'eleven_flash_v2_5';
const DEFAULT_OUTPUT_FORMAT = 'mp3_44100_128';
const DEFAULT_VOICE_ID = 'JBFqnCBsd6RMkjVDRZzb';
const MAX_TEXT_LENGTH = 4000;

function clampSpeed(value) {
  const speed = Number(value);
  if (!Number.isFinite(speed)) return 1;
  return Math.max(0.7, Math.min(1.2, speed));
}

function voiceSettings(options) {
  const opts = options || {};
  if (opts.speed == null && opts.pace == null) return undefined;
  return { speed: clampSpeed(opts.pace != null ? opts.pace : opts.speed) };
}

function readApiKey(env) {
  const source = env || process.env;
  const raw = source.ELEVENLABS_API_KEY || source.XI_API_KEY || '';
  return typeof raw === 'string' ? raw.trim() : '';
}

function isConfigured(env) {
  return readApiKey(env).length > 0;
}

function makeError(message, code, extra) {
  const error = new Error(message);
  error.code = code;
  if (extra) {
    Object.assign(error, extra);
  }
  return error;
}

async function synthesizeSpeech(options) {
  const opts = options || {};
  const apiKey = typeof opts.apiKey === 'string' ? opts.apiKey.trim() : readApiKey(opts.env);
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const voiceId = opts.voiceId || DEFAULT_VOICE_ID;
  const modelId = opts.modelId || DEFAULT_MODEL_ID;
  const outputFormat = opts.outputFormat || DEFAULT_OUTPUT_FORMAT;
  const baseUrl = opts.baseUrl || DEFAULT_BASE_URL;
  const text = String(opts.text || '').trim();

  if (!apiKey) {
    throw makeError(
      'ElevenLabs API key is not configured. Set ELEVENLABS_API_KEY in the environment.',
      'ELEVENLABS_KEY_MISSING'
    );
  }
  if (!text) {
    throw makeError('Text is required.', 'TTS_TEXT_REQUIRED');
  }
  if (text.length > MAX_TEXT_LENGTH) {
    throw makeError(
      'Text is too long for a single ElevenLabs request.',
      'TTS_TEXT_TOO_LONG'
    );
  }
  if (typeof fetchImpl !== 'function') {
    throw makeError('fetch is not available in this runtime.', 'TTS_FETCH_UNAVAILABLE');
  }

  const url =
    baseUrl.replace(/\/$/, '') +
    '/v1/text-to-speech/' +
    encodeURIComponent(voiceId) +
    '?output_format=' +
    encodeURIComponent(outputFormat);

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
    },
    body: JSON.stringify(
      Object.assign(
        {
          text: text,
          model_id: modelId,
        },
        voiceSettings(opts) ? { voice_settings: voiceSettings(opts) } : {}
      )
    ),
  });

  if (!response || !response.ok) {
    const status = response && response.status ? response.status : 0;
    let detail = '';
    if (response && typeof response.text === 'function') {
      try {
        detail = String(await response.text()).slice(0, 240);
      } catch (_error) {
        detail = '';
      }
    }
    throw makeError(
      'ElevenLabs TTS failed (' + status + ')' + (detail ? ': ' + detail : ''),
      'ELEVENLABS_REQUEST_FAILED',
      { status: status }
    );
  }

  const audio = Buffer.from(await response.arrayBuffer());
  if (!audio.length) {
    throw makeError('ElevenLabs returned empty audio.', 'ELEVENLABS_EMPTY_AUDIO');
  }

  return {
    mimeType: 'audio/mpeg',
    audio: audio,
  };
}

async function synthesizeSpeechWithTimestamps(options) {
  const opts = options || {};
  const apiKey = typeof opts.apiKey === 'string' ? opts.apiKey.trim() : readApiKey(opts.env);
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const voiceId = opts.voiceId || DEFAULT_VOICE_ID;
  const modelId = opts.modelId || DEFAULT_MODEL_ID;
  const outputFormat = opts.outputFormat || DEFAULT_OUTPUT_FORMAT;
  const baseUrl = opts.baseUrl || DEFAULT_BASE_URL;
  const text = String(opts.text || '').trim();

  if (!apiKey) {
    throw makeError(
      'ElevenLabs API key is not configured. Add a key in Settings.',
      'ELEVENLABS_KEY_MISSING'
    );
  }
  if (!text) {
    throw makeError('Text is required.', 'TTS_TEXT_REQUIRED');
  }
  if (text.length > MAX_TEXT_LENGTH) {
    throw makeError('Text is too long for a single ElevenLabs request.', 'TTS_TEXT_TOO_LONG');
  }

  const url =
    baseUrl.replace(/\/$/, '') +
    '/v1/text-to-speech/' +
    encodeURIComponent(voiceId) +
    '/with-timestamps?output_format=' +
    encodeURIComponent(outputFormat);

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(
      Object.assign(
        {
          text: text,
          model_id: modelId,
        },
        voiceSettings(opts) ? { voice_settings: voiceSettings(opts) } : {}
      )
    ),
  });

  if (!response || !response.ok) {
    return synthesizeSpeech(opts);
  }

  const payload = await response.json();
  const audio = Buffer.from(String(payload.audio_base64 || ''), 'base64');
  if (!audio.length) {
    throw makeError('ElevenLabs returned empty audio.', 'ELEVENLABS_EMPTY_AUDIO');
  }
  return {
    mimeType: 'audio/mpeg',
    audio: audio,
    alignment: payload.alignment || payload.normalized_alignment || null,
  };
}

module.exports = {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL_ID,
  DEFAULT_OUTPUT_FORMAT,
  DEFAULT_VOICE_ID,
  MAX_TEXT_LENGTH,
  readApiKey,
  isConfigured,
  clampSpeed,
  voiceSettings,
  synthesizeSpeech,
  synthesizeSpeechWithTimestamps,
};
