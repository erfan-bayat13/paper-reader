'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  settingsKey,
  synthesisIdentity,
  saveChunk,
  loadAudio,
  savePosition,
  loadPosition,
  savedAudioStatus,
} = require('../lib/speech-cache');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-reader-speech-'));
const wav = Buffer.from('RIFF-test-wav').toString('base64');
const baseSettings = {
  provider: 'local',
  engine: 'kokoro',
  voice: 'af_heart',
  pace: 1,
  speed: 1,
  source: 'pdf',
  textKey: 'sample-text',
};

function saveSample(settings, index, completeRanges) {
  return saveChunk(root, {
    paperId: 'paper-1',
    settings: settings,
    index: index,
    ranges: completeRanges,
    range: completeRanges[index],
    timings: [{ text: 'Hello', start: 0, end: 0.4, index: completeRanges[index].start }],
    wavBase64: wav,
    result: { engine: settings.engine, voice: settings.voice, timing: 'phoneme', sampleRate: 24000, duration: 0.4 },
  });
}

try {
  const sameSpeed = settingsKey(baseSettings);
  const fasterPlayback = settingsKey({ ...baseSettings, speed: 1.5 });
  const otherVoice = settingsKey({ ...baseSettings, voice: 'af_bella' });
  const otherPace = settingsKey({ ...baseSettings, pace: 1.2 });
  const otherEngine = settingsKey({ ...baseSettings, engine: 'phonon', voice: 'default' });

  assert.strictEqual(sameSpeed, fasterPlayback, 'playback speed should reuse the same generated audio');
  assert.notStrictEqual(sameSpeed, otherVoice, 'a different voice must not match');
  assert.notStrictEqual(sameSpeed, otherPace, 'a different pace must not match');
  assert.notStrictEqual(sameSpeed, otherEngine, 'a different engine must not match');
  assert.ok(synthesisIdentity(baseSettings).includes('af_heart'));

  const ranges = [
    { start: 0, end: 2 },
    { start: 2, end: 4 },
  ];
  const first = saveSample(baseSettings, 0, ranges);
  assert.strictEqual(first.ok, true);
  assert.strictEqual(first.complete, false);

  const missing = loadAudio(root, 'paper-1', { ...baseSettings, voice: 'af_bella' });
  assert.strictEqual(missing.found, false);

  const partial = loadAudio(root, 'paper-1', baseSettings);
  assert.strictEqual(partial.found, true);
  assert.strictEqual(partial.complete, false);
  assert.strictEqual(partial.chunks[0].wavBase64, wav);
  assert.strictEqual(partial.chunks[1], null);

  const second = saveSample({ ...baseSettings, speed: 1.25 }, 1, ranges);
  assert.strictEqual(second.complete, true);

  const loaded = loadAudio(root, 'paper-1', { ...baseSettings, speed: 1.25 });
  assert.strictEqual(loaded.complete, true);
  assert.strictEqual(loaded.chunks.length, 2);
  assert.strictEqual(loaded.settings.voice, 'af_heart');
  assert.strictEqual(loaded.settings.pace, 1);
  assert.strictEqual(loaded.settings.speed, 1.25);

  const status = savedAudioStatus(root, 'paper-1', baseSettings);
  assert.strictEqual(status.complete, true);

  const saved = savePosition(root, {
    paperId: 'paper-1',
    wordIndex: 17,
    chunkIndex: 3,
    offset: 1.5,
    settings: baseSettings,
  });
  assert.strictEqual(saved.ok, true);
  const position = loadPosition(root, 'paper-1');
  assert.strictEqual(position.found, true);
  assert.strictEqual(position.position.wordIndex, 17);
  assert.strictEqual(position.position.offset, 1.5);

  const traversal = loadPosition(root, '../escape');
  assert.strictEqual(traversal.found, false);

  console.log('speech cache tests passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
