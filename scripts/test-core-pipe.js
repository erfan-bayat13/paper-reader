'use strict';

const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function coreBinary() {
  const candidates = [
    process.env.PAPER_READER_CORE,
    path.join(__dirname, '..', 'native', 'target', 'release', 'paper-reader-core'),
    path.join(__dirname, '..', 'native', 'target', 'debug', 'paper-reader-core'),
  ].filter(Boolean);
  return candidates.find((file) => fs.existsSync(file));
}

function attachGuard(child) {
  const ignore = (error) => {
    if (!error || error.code === 'EPIPE' || error.code === 'ECONNRESET' || error.code === 'ERR_STREAM_DESTROYED') {
      return;
    }
    throw error;
  };
  child.stdin.on('error', ignore);
  child.stdout.on('error', ignore);
  child.stderr.on('error', ignore);
}

async function testClosedCoreDoesNotCrash() {
  const binary = coreBinary();
  assert.ok(binary, 'paper-reader-core is missing; build it first');
  const child = spawn(binary, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PAPER_READER_APP_ROOT: path.join(__dirname, '..'),
      PAPER_READER_USER_DATA: fs.mkdtempSync(path.join(require('os').tmpdir(), 'paper-reader-pipe-')),
      PAPER_READER_PLAINTEXT_KEYS: '1',
    },
  });
  attachGuard(child);
  child.kill();
  await new Promise((resolve) => child.once('exit', resolve));
  child.stdin.write(JSON.stringify({ id: 1, method: 'library:list', params: null }) + '\n');
  await new Promise((resolve) => setTimeout(resolve, 200));
}

async function testClosedStdinDoesNotCrash() {
  const child = spawn('python3', ['-c', 'import os,time; os.close(0); time.sleep(1)'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  attachGuard(child);
  await new Promise((resolve) => setTimeout(resolve, 150));
  child.stdin.write(JSON.stringify({ text: 'a'.repeat(50000) }) + '\n');
  await new Promise((resolve) => setTimeout(resolve, 200));
  child.kill();
}

async function testPythonWorkerClosedStdout() {
  const worker = spawn('python3', [path.join(__dirname, '..', 'tts', 'engine.py')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
  });
  worker.stdout.destroy();
  worker.stdin.write(JSON.stringify({ id: 1, cmd: 'status' }) + '\n');
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      worker.kill();
      resolve('timeout');
    }, 2000);
    worker.on('exit', (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });
  assert.notStrictEqual(code, 'timeout');
}

async function main() {
  await testClosedCoreDoesNotCrash();
  await testClosedStdinDoesNotCrash();
  await testPythonWorkerClosedStdout();
  console.log('core pipe checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
