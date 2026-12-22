'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { venvPython } = require('../lib/python-path');

const ROOT = path.join(__dirname, '..');
const MODEL_DIR = path.join(ROOT, 'models');
const MODEL = path.join(MODEL_DIR, 'kokoro-v1.0.int8.onnx');
const VOICES = path.join(MODEL_DIR, 'voices-v1.0.bin');
const BASE = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1';

function run(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(command + ' ' + args.join(' ') + ' failed');
  }
}

function findSystemPython() {
  const tries = process.platform === 'win32'
    ? [['py', ['-3']], ['python', []], ['python3', []]]
    : [['python3', []], ['python', []]];
  for (const [command, prefix] of tries) {
    const result = spawnSync(command, prefix.concat(['-c', 'import sys; print(sys.executable)']), {
      encoding: 'utf8',
    });
    if (result.status === 0 && result.stdout.trim()) {
      return { command, prefix, executable: result.stdout.trim() };
    }
  }
  throw new Error('Python 3 is required to set up local speech.');
}

async function download(url, dest) {
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error('Download failed: ' + url + ' (' + response.status + ')');
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  const partial = dest + '.part';
  fs.writeFileSync(partial, buffer);
  fs.renameSync(partial, dest);
}

async function main() {
  const system = findSystemPython();
  let python = venvPython(ROOT);
  if (!python) {
    run(system.command, system.prefix.concat(['-m', 'venv', path.join(ROOT, '.venv')]));
    python = venvPython(ROOT);
  }
  if (!python) {
    throw new Error('Could not create a virtual environment at ' + path.join(ROOT, '.venv'));
  }
  run(python, ['-m', 'pip', 'install', '-r', path.join(ROOT, 'tts', 'requirements.txt')]);
  fs.mkdirSync(MODEL_DIR, { recursive: true });
  await download(BASE + '/kokoro-v1.0.int8.onnx', MODEL);
  await download(BASE + '/voices-v1.0.bin', VOICES);
  console.log('Kokoro TTS ready in ' + ROOT);
}

main().catch((error) => {
  console.error(error && error.message ? error.message : error);
  process.exit(1);
});
