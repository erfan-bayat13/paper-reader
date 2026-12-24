'use strict';

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

function coreBinary() {
  const candidates = [
    process.env.PAPER_READER_CORE,
    path.join(__dirname, '..', 'native', 'target', 'release', 'paper-reader-core'),
    path.join(__dirname, '..', 'native', 'target', 'debug', 'paper-reader-core'),
  ].filter(Boolean);
  return candidates.find((file) => fs.existsSync(file));
}

function pcmChunk(samples) {
  return Buffer.alloc(samples * 2, 1).toString('base64');
}

function startMockGradium() {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(404);
      res.end();
      return;
    }
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const payload = JSON.parse(body || '{}');
      assert.strictEqual(payload.only_audio, false);
      assert.strictEqual(payload.output_format, 'pcm');
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      const lines = [
        JSON.stringify({ type: 'ready' }),
        JSON.stringify({ type: 'audio', audio: pcmChunk(2400), start_s: 0, stop_s: 0.05 }),
        JSON.stringify({ type: 'text', text: 'Hello', start_s: 0, stop_s: 0.2 }),
        JSON.stringify({ type: 'audio', audio: pcmChunk(2400), start_s: 0.05, stop_s: 0.1 }),
        JSON.stringify({ type: 'text', text: 'stream', start_s: 0.2, stop_s: 0.4 }),
        JSON.stringify({ type: 'end_of_stream' }),
      ];
      let index = 0;
      const writeNext = () => {
        if (index >= lines.length) {
          res.end();
          return;
        }
        res.write(lines[index] + '\n');
        index += 1;
        setTimeout(writeNext, 180);
      };
      writeNext();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

function send(child, message) {
  child.stdin.write(JSON.stringify(message) + '\n');
}

async function main() {
  const binary = coreBinary();
  assert.ok(binary, 'paper-reader-core is missing; build it first');
  const mock = await startMockGradium();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-reader-gradium-'));
  const child = spawn(binary, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PAPER_READER_APP_ROOT: path.join(__dirname, '..'),
      PAPER_READER_USER_DATA: userData,
      PAPER_READER_PLAINTEXT_KEYS: '1',
    },
  });
  child.stdin.on('error', () => {});
  let buffer = '';
  const events = [];
  const replies = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) {
        const message = JSON.parse(line);
        if (message.event === 'tts:speech-stream') {
          events.push({ at: Date.now(), payload: message.payload || {} });
        } else if (message.id != null && replies.has(message.id)) {
          replies.get(message.id)(message);
          replies.delete(message.id);
        }
      }
      newline = buffer.indexOf('\n');
    }
  });

  function invoke(id, method, params) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(method + ' timed out')), 8000);
      replies.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      send(child, { id, method, params });
    });
  }

  try {
    const saved = await invoke(1, 'providers:save', {
      tts: {
        provider: 'gradium',
        gradiumKey: 'gd_test_key',
        providers: {
          gradium: {
            key: 'gd_test_key',
            endpoint: 'http://127.0.0.1:' + mock.port,
          },
        },
      },
    });
    assert.strictEqual(saved.ok, true, saved.error || 'save failed');

    const started = Date.now();
    const pending = invoke(2, 'tts:synthesize', {
      text: 'Hello stream',
      provider: 'gradium',
      voiceId: 'Bla6SbVMczYnOhfK',
      streamId: 'stream-1',
    });
    const firstAudio = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no streamed audio')), 4000);
      const poll = setInterval(() => {
        const audio = events.find((event) => event.payload.kind === 'audio');
        if (audio) {
          clearTimeout(timer);
          clearInterval(poll);
          resolve(audio);
        }
      }, 20);
    });
    const result = await pending;
    const finished = Date.now();
    assert.strictEqual(result.ok, true, result.error || 'synthesize failed');
    assert.ok(result.result && result.result.audioBase64, 'complete audio missing');
    assert.ok(firstAudio.at - started < finished - started, 'audio should stream before the full reply');
    assert.ok(finished - firstAudio.at >= 150, 'full reply should wait for later Gradium chunks');
    const kinds = events.map((event) => event.payload.kind);
    assert.ok(kinds.includes('audio'));
    assert.ok(kinds.includes('end'));
    console.log(
      JSON.stringify({
        firstAudioMs: firstAudio.at - started,
        completeMs: finished - started,
        events: kinds,
      })
    );
    console.log('gradium stream checks passed');
  } finally {
    child.kill();
    mock.server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
