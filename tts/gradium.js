'use strict';

const DEFAULT_BASE_URL = 'https://api.gradium.ai';
const DEFAULT_VOICE_ID = 'Bla6SbVMczYnOhfK';
const DEFAULT_OUTPUT_FORMAT = 'pcm';
const PCM_SAMPLE_RATE = 48000;
const MAX_TEXT_LENGTH = 4000;

function readApiKey(env) {
  const source = env || process.env;
  const raw = source.GRADIUM_API_KEY || '';
  return typeof raw === 'string' ? raw.trim() : '';
}

function isConfigured(env) {
  return readApiKey(env).length > 0;
}

function makeError(message, code, extra) {
  const error = new Error(message);
  error.code = code;
  if (extra) Object.assign(error, extra);
  return error;
}

function clampPace(value) {
  const pace = Number(value);
  if (!Number.isFinite(pace)) return 1;
  return Math.max(0.5, Math.min(2, pace));
}

function paddingBonusFromPace(pace) {
  const speed = clampPace(pace);
  if (Math.abs(speed - 1) < 0.001) return 0;
  if (speed > 1) {
    return Math.max(-2, Math.min(-0.1, -((speed - 1) * 2)));
  }
  return Math.max(0.1, Math.min(4, (1 - speed) * 2));
}

function speechUrl(baseUrl) {
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/$/, '');
  if (/\/api\/speech\/tts$/i.test(root)) return root;
  if (/\/api$/i.test(root)) return root + '/speech/tts';
  return root + '/api/speech/tts';
}

function pcmToWav(pcm, sampleRate) {
  const data = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm || []);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function buildSpeechRequest(options) {
  const opts = options || {};
  const text = String(opts.text || '').trim();
  const voiceId = String(opts.voiceId || DEFAULT_VOICE_ID).trim() || DEFAULT_VOICE_ID;
  const pace = clampPace(opts.pace != null ? opts.pace : opts.speed);
  const paddingBonus = paddingBonusFromPace(pace);
  const body = {
    text: text,
    voice_id: voiceId,
    output_format: opts.outputFormat || DEFAULT_OUTPUT_FORMAT,
    only_audio: false,
    model_name: opts.modelName || 'default',
  };
  if (paddingBonus !== 0) {
    body.json_config = { padding_bonus: paddingBonus };
  }
  return {
    url: speechUrl(opts.baseUrl),
    method: 'POST',
    headers: {
      'x-api-key': String(opts.apiKey || '').trim(),
      'Content-Type': 'application/json',
      Accept: 'application/json, audio/wav, audio/pcm',
    },
    body: body,
  };
}

function parseJsonStream(raw) {
  const text = String(raw || '').trim();
  if (!text) return [];
  if (text[0] === '[') {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [parsed];
  }
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function synthesizeSpeech(options) {
  const opts = options || {};
  const apiKey = typeof opts.apiKey === 'string' ? opts.apiKey.trim() : readApiKey(opts.env);
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const text = String(opts.text || '').trim();

  if (!apiKey) {
    throw makeError('Add a Gradium API key in Settings.', 'GRADIUM_KEY_MISSING');
  }
  if (!text) {
    throw makeError('Text is required.', 'TTS_TEXT_REQUIRED');
  }
  if (text.length > MAX_TEXT_LENGTH) {
    throw makeError('Text is too long for a single Gradium request.', 'TTS_TEXT_TOO_LONG');
  }
  if (typeof fetchImpl !== 'function') {
    throw makeError('fetch is not available in this runtime.', 'TTS_FETCH_UNAVAILABLE');
  }

  const request = buildSpeechRequest({ ...opts, apiKey: apiKey, text: text });
  const response = await fetchImpl(request.url, {
    method: request.method,
    headers: request.headers,
    body: JSON.stringify(request.body),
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
      'Gradium TTS failed (' + status + ')' + (detail ? ': ' + detail : ''),
      'GRADIUM_REQUEST_FAILED',
      { status: status }
    );
  }

  const contentType = (response.headers && response.headers.get && response.headers.get('content-type')) || '';
  if (/audio\//i.test(contentType)) {
    const audio = Buffer.from(await response.arrayBuffer());
    if (!audio.length) throw makeError('Gradium returned empty audio.', 'GRADIUM_EMPTY_AUDIO');
    return {
      mimeType: contentType.split(';')[0] || 'audio/wav',
      audio: audio,
      words: [],
      voice: request.body.voice_id,
      request: request,
    };
  }

  const messages = parseJsonStream(await response.text());
  const pcmParts = [];
  const words = [];
  messages.forEach((message) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'error') {
      throw makeError(message.message || 'Gradium TTS failed.', 'GRADIUM_REQUEST_FAILED');
    }
    if (message.type === 'audio' && message.audio) {
      pcmParts.push(Buffer.from(String(message.audio), 'base64'));
    }
    if (message.type === 'text' && message.text) {
      words.push({
        text: String(message.text),
        start: Number(message.start_s) || 0,
        end: Number(message.stop_s) || 0,
      });
    }
  });

  const pcm = Buffer.concat(pcmParts);
  if (!pcm.length) {
    throw makeError('Gradium returned empty audio.', 'GRADIUM_EMPTY_AUDIO');
  }

  return {
    mimeType: 'audio/wav',
    audio: pcmToWav(pcm, PCM_SAMPLE_RATE),
    words: words,
    voice: request.body.voice_id,
    duration: pcm.length / (PCM_SAMPLE_RATE * 2),
    request: request,
  };
}

module.exports = {
  DEFAULT_BASE_URL,
  DEFAULT_VOICE_ID,
  DEFAULT_OUTPUT_FORMAT,
  PCM_SAMPLE_RATE,
  MAX_TEXT_LENGTH,
  readApiKey,
  isConfigured,
  clampPace,
  paddingBonusFromPace,
  speechUrl,
  pcmToWav,
  buildSpeechRequest,
  parseJsonStream,
  synthesizeSpeech,
};
