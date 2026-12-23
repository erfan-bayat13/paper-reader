'use strict';

const assert = require('assert');
const elevenlabs = require('../tts/elevenlabs');
const gradium = require('../tts/gradium');
const external = require('../tts/external');
const { timingsFromWordSegments } = require('../lib/word-timings');
const { listSpeechProviders } = require('../lib/providers');

function mockFetch(handler) {
  return async function (url, init) {
    return handler(url, init);
  };
}

async function testGradiumRequest() {
  const request = gradium.buildSpeechRequest({
    text: 'Hello from the reader.',
    voiceId: '2rvLkgYrTjtRKncj',
    pace: 1.5,
    apiKey: 'gd_test_key',
  });
  assert.strictEqual(request.url, 'https://api.gradium.ai/api/speech/tts');
  assert.strictEqual(request.headers['x-api-key'], 'gd_test_key');
  assert.strictEqual(request.body.voice_id, '2rvLkgYrTjtRKncj');
  assert.strictEqual(request.body.only_audio, false);
  assert.strictEqual(request.body.output_format, 'pcm');
  assert.ok(request.body.json_config.padding_bonus < 0);

  let captured = null;
  const pcm = Buffer.alloc(4800);
  const stream = [
    JSON.stringify({ type: 'ready' }),
    JSON.stringify({ type: 'audio', audio: pcm.toString('base64'), start_s: 0, stop_s: 0.05 }),
    JSON.stringify({ type: 'text', text: 'Hello', start_s: 0, stop_s: 0.2 }),
    JSON.stringify({ type: 'text', text: 'from', start_s: 0.2, stop_s: 0.35 }),
    JSON.stringify({ type: 'end_of_stream' }),
  ].join('\n');

  const result = await gradium.synthesizeSpeech({
    text: 'Hello from',
    apiKey: 'gd_test_key',
    voiceId: 'Bla6SbVMczYnOhfK',
    pace: 1,
    fetchImpl: mockFetch(async (url, init) => {
      captured = { url: url, init: init, body: JSON.parse(init.body) };
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => stream,
      };
    }),
  });

  assert.strictEqual(captured.url, 'https://api.gradium.ai/api/speech/tts');
  assert.strictEqual(captured.init.headers['x-api-key'], 'gd_test_key');
  assert.strictEqual(captured.body.voice_id, 'Bla6SbVMczYnOhfK');
  assert.strictEqual(captured.body.json_config, undefined);
  assert.ok(result.audio.slice(0, 4).toString() === 'RIFF');
  assert.deepStrictEqual(
    timingsFromWordSegments('Hello from', result.words).map((word) => word.text),
    ['Hello', 'from']
  );
}

async function testElevenLabsSpeed() {
  let captured = null;
  await elevenlabs.synthesizeSpeech({
    text: 'Pace check.',
    apiKey: 'test-eleven',
    voiceId: 'EXAVITQu4vr4xnSDxMaL',
    speed: 1.1,
    fetchImpl: mockFetch(async (url, init) => {
      captured = { url: url, body: JSON.parse(init.body), headers: init.headers };
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => Uint8Array.from([1, 2, 3, 4]).buffer,
      };
    }),
  });
  assert.match(captured.url, /EXAVITQu4vr4xnSDxMaL/);
  assert.strictEqual(captured.headers['xi-api-key'], 'test-eleven');
  assert.strictEqual(captured.body.voice_settings.speed, 1.1);
}

async function testOpenAiSpeedAndVoice() {
  let captured = null;
  await external.synthesizeOpenAiSpeech({
    text: 'OpenAI pace.',
    apiKey: 'test-openai',
    voice: 'nova',
    speed: 1.25,
    fetchImpl: mockFetch(async (url, init) => {
      captured = { url: url, body: JSON.parse(init.body), headers: init.headers };
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'audio/mpeg' },
        arrayBuffer: async () => Uint8Array.from([9, 9, 9]).buffer,
      };
    }),
  });
  assert.strictEqual(captured.body.voice, 'nova');
  assert.strictEqual(captured.body.speed, 1.25);
}

function testCatalog() {
  const ids = listSpeechProviders().map((provider) => provider.id);
  assert.deepStrictEqual(ids, ['local', 'elevenlabs', 'gradium', 'openai', 'custom']);
}

async function main() {
  testCatalog();
  await testGradiumRequest();
  await testElevenLabsSpeed();
  await testOpenAiSpeedAndVoice();
  console.log('speech request checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
