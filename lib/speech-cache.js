'use strict';

/**
 * On-disk read-aloud audio and resume position.
 * Audio is keyed by the speech settings that change the generated sound.
 * Playback speed is stored with the audio and does not require a new recording.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DIR_NAME = 'speech';
const MANIFEST_NAME = 'manifest.json';
const POSITION_NAME = 'position.json';
const MAX_PAPER_ID = 200;
const MAX_CHUNKS = 4000;
const MAX_WAV_BYTES = 12 * 1024 * 1024;

function speechRoot(userData) {
  return path.join(userData, DIR_NAME);
}

function safePaperId(value) {
  const id = String(value || '').trim();
  if (!id || id.length > MAX_PAPER_ID) return '';
  if (!/^[A-Za-z0-9._-]+$/.test(id)) return '';
  return id;
}

function asFiniteNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function normalizeSettings(raw) {
  const settings = raw && typeof raw === 'object' ? raw : {};
  const source = settings.source === 'arxiv' ? 'arxiv' : 'pdf';
  return {
    provider: String(settings.provider || 'local').slice(0, 40),
    engine: String(settings.engine || 'kokoro').slice(0, 40),
    voice: String(settings.voice || '').slice(0, 120),
    pace: Math.round(asFiniteNumber(settings.pace, 1) * 1000) / 1000,
    speed: Math.round(asFiniteNumber(settings.speed, 1) * 1000) / 1000,
    source: source,
    textKey: String(settings.textKey || '').slice(0, 80),
  };
}

function synthesisIdentity(settings) {
  const next = normalizeSettings(settings);
  return [next.provider, next.engine, next.voice, next.pace.toFixed(3), next.source, next.textKey].join('|');
}

function settingsKey(settings) {
  return crypto.createHash('sha256').update(synthesisIdentity(settings)).digest('hex').slice(0, 24);
}

function paperDir(userData, paperId) {
  const id = safePaperId(paperId);
  if (!id) return '';
  const root = path.resolve(speechRoot(userData));
  const dir = path.resolve(root, id);
  if (dir !== root && !dir.startsWith(root + path.sep)) return '';
  return dir;
}

function audioDir(userData, paperId, key) {
  const dir = paperDir(userData, paperId);
  const safeKey = String(key || '');
  if (!dir || !/^[a-f0-9]{24}$/.test(safeKey)) return '';
  return path.join(dir, 'audio', safeKey);
}

function writeAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = filePath + '.tmp';
  fs.writeFileSync(tempPath, data);
  fs.renameSync(tempPath, filePath);
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    return null;
  }
}

function chunkStem(index) {
  return String(index).padStart(4, '0');
}

function wavPath(dir, index) {
  return path.join(dir, chunkStem(index) + '.wav');
}

function chunkMetaPath(dir, index) {
  return path.join(dir, chunkStem(index) + '.json');
}

function normalizeRange(range) {
  if (!range || typeof range !== 'object') return null;
  const start = Math.max(0, Math.trunc(Number(range.start) || 0));
  const end = Math.max(start, Math.trunc(Number(range.end) || 0));
  return { start: start, end: end };
}

function normalizeTimings(timings) {
  if (!Array.isArray(timings)) return [];
  return timings
    .map(function (item) {
      if (!item || typeof item !== 'object') return null;
      return {
        text: String(item.text || '').slice(0, 200),
        start: asFiniteNumber(item.start, 0),
        end: asFiniteNumber(item.end, 0),
        index: Math.max(0, Math.trunc(Number(item.index) || 0)),
      };
    })
    .filter(Boolean);
}

function decodeWav(base64) {
  const encoded = String(base64 || '');
  if (!encoded) return null;
  const buffer = Buffer.from(encoded, 'base64');
  if (!buffer.length || buffer.length > MAX_WAV_BYTES) return null;
  return buffer;
}

function readManifest(dir) {
  if (!dir) return null;
  const parsed = readJson(path.join(dir, MANIFEST_NAME));
  if (!parsed || typeof parsed !== 'object') return null;
  return parsed;
}

function writeManifest(dir, manifest) {
  writeAtomic(path.join(dir, MANIFEST_NAME), JSON.stringify(manifest, null, 2) + '\n');
}

function chunkReady(dir, index) {
  return fs.existsSync(wavPath(dir, index)) && fs.existsSync(chunkMetaPath(dir, index));
}

function savedAudioStatus(userData, paperId, settings) {
  const key = settingsKey(settings);
  const dir = audioDir(userData, paperId, key);
  const manifest = readManifest(dir);
  if (!manifest) {
    return { ok: true, found: false, key: key, complete: false, chunkCount: 0, readyCount: 0 };
  }
  const chunkCount = Array.isArray(manifest.ranges) ? manifest.ranges.length : 0;
  let readyCount = 0;
  for (let i = 0; i < chunkCount; i++) {
    if (chunkReady(dir, i)) readyCount += 1;
  }
  return {
    ok: true,
    found: readyCount > 0,
    key: key,
    complete: Boolean(manifest.complete) && readyCount === chunkCount && chunkCount > 0,
    chunkCount: chunkCount,
    readyCount: readyCount,
    settings: manifest.settings || normalizeSettings(settings),
  };
}

function saveChunk(userData, payload) {
  const body = payload && typeof payload === 'object' ? payload : {};
  const paperId = safePaperId(body.paperId);
  const settings = normalizeSettings(body.settings);
  const key = settingsKey(settings);
  const dir = audioDir(userData, paperId, key);
  const index = Math.trunc(Number(body.index));
  const wav = decodeWav(body.wavBase64 || body.audioBase64);
  if (!paperId || !dir || !Number.isInteger(index) || index < 0 || index >= MAX_CHUNKS || !wav) {
    return { ok: false, error: 'Could not save read-aloud audio.' };
  }

  const ranges = Array.isArray(body.ranges) ? body.ranges.map(normalizeRange).filter(Boolean) : [];
  const existing = readManifest(dir) || {};
  const manifest = {
    version: 1,
    paperId: paperId,
    key: key,
    settings: {
      provider: settings.provider,
      engine: settings.engine,
      voice: settings.voice,
      pace: settings.pace,
      speed: settings.speed,
      source: settings.source,
      textKey: settings.textKey,
    },
    ranges: ranges.length ? ranges : existing.ranges || [],
    complete: false,
    updatedAt: new Date().toISOString(),
  };
  writeAtomic(wavPath(dir, index), wav);
  writeAtomic(
    chunkMetaPath(dir, index),
    JSON.stringify(
      {
        index: index,
        range: normalizeRange(body.range) || (manifest.ranges[index] || null),
        timings: normalizeTimings(body.timings),
        result: {
          engine: String((body.result && body.result.engine) || settings.engine),
          voice: String((body.result && body.result.voice) || settings.voice),
          timing: String((body.result && body.result.timing) || ''),
          sampleRate: asFiniteNumber(body.result && body.result.sampleRate, 24000),
          duration: asFiniteNumber(body.result && body.result.duration, 0),
          mimeType: String((body.result && body.result.mimeType) || 'audio/wav'),
          words: Array.isArray(body.result && body.result.words) ? body.result.words : [],
        },
      },
      null,
      2
    ) + '\n'
  );

  const chunkCount = manifest.ranges.length;
  let readyCount = 0;
  for (let i = 0; i < chunkCount; i++) {
    if (chunkReady(dir, i)) readyCount += 1;
  }
  manifest.complete = chunkCount > 0 && readyCount === chunkCount;
  writeManifest(dir, manifest);
  return {
    ok: true,
    key: key,
    complete: manifest.complete,
    readyCount: readyCount,
    chunkCount: chunkCount,
  };
}

function loadAudio(userData, paperId, settings) {
  const status = savedAudioStatus(userData, paperId, settings);
  if (!status.found) {
    return { ok: true, found: false, key: status.key, complete: false, chunks: [] };
  }
  const dir = audioDir(userData, paperId, status.key);
  const manifest = readManifest(dir);
  const chunks = [];
  const count = Array.isArray(manifest.ranges) ? manifest.ranges.length : 0;
  for (let i = 0; i < count; i++) {
    if (!chunkReady(dir, i)) {
      chunks.push(null);
      continue;
    }
    const meta = readJson(chunkMetaPath(dir, i)) || {};
    const wav = fs.readFileSync(wavPath(dir, i));
    chunks.push({
      index: i,
      range: normalizeRange(meta.range) || normalizeRange(manifest.ranges[i]),
      timings: normalizeTimings(meta.timings),
      wavBase64: wav.toString('base64'),
      result: meta.result || {},
    });
  }
  if (manifest.settings && typeof manifest.settings === 'object') {
    manifest.settings.speed = normalizeSettings(settings).speed;
    writeManifest(dir, manifest);
  }
  return {
    ok: true,
    found: true,
    key: status.key,
    complete: status.complete,
    settings: manifest.settings || normalizeSettings(settings),
    ranges: Array.isArray(manifest.ranges) ? manifest.ranges.map(normalizeRange).filter(Boolean) : [],
    chunks: chunks,
  };
}

function savePosition(userData, payload) {
  const body = payload && typeof payload === 'object' ? payload : {};
  const paperId = safePaperId(body.paperId);
  const dir = paperDir(userData, paperId);
  if (!paperId || !dir) {
    return { ok: false, error: 'Could not save the reading position.' };
  }
  const wordIndex = Math.max(0, Math.trunc(asFiniteNumber(body.wordIndex, 0)));
  const chunkIndex = Math.max(0, Math.trunc(asFiniteNumber(body.chunkIndex, 0)));
  const offset = Math.max(0, asFiniteNumber(body.offset, 0));
  const record = {
    paperId: paperId,
    wordIndex: wordIndex,
    chunkIndex: chunkIndex,
    offset: offset,
    finished: Boolean(body.finished),
    settings: normalizeSettings(body.settings),
    updatedAt: new Date().toISOString(),
  };
  writeAtomic(path.join(dir, POSITION_NAME), JSON.stringify(record, null, 2) + '\n');
  return { ok: true, position: record };
}

function loadPosition(userData, paperId) {
  const dir = paperDir(userData, paperId);
  if (!dir) return { ok: true, found: false, position: null };
  const parsed = readJson(path.join(dir, POSITION_NAME));
  if (!parsed || typeof parsed !== 'object') {
    return { ok: true, found: false, position: null };
  }
  return {
    ok: true,
    found: true,
    position: {
      paperId: safePaperId(parsed.paperId) || safePaperId(paperId),
      wordIndex: Math.max(0, Math.trunc(asFiniteNumber(parsed.wordIndex, 0))),
      chunkIndex: Math.max(0, Math.trunc(asFiniteNumber(parsed.chunkIndex, 0))),
      offset: Math.max(0, asFiniteNumber(parsed.offset, 0)),
      finished: Boolean(parsed.finished),
      settings: normalizeSettings(parsed.settings),
      updatedAt: String(parsed.updatedAt || ''),
    },
  };
}

module.exports = {
  DIR_NAME,
  normalizeSettings,
  synthesisIdentity,
  settingsKey,
  savedAudioStatus,
  saveChunk,
  loadAudio,
  savePosition,
  loadPosition,
  safePaperId,
};
