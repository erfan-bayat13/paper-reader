'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const builder = require('electron-builder');

const ROOT = path.join(__dirname, '..');

function platformFor(name) {
  if (name === 'mac' || name === 'darwin') return builder.Platform.MAC;
  if (name === 'win' || name === 'win32' || name === 'windows') return builder.Platform.WINDOWS;
  if (name === 'linux') return builder.Platform.LINUX;
  if (process.platform === 'darwin') return builder.Platform.MAC;
  if (process.platform === 'win32') return builder.Platform.WINDOWS;
  return builder.Platform.LINUX;
}

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32',
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(command + ' ' + args.join(' ') + ' failed');
  }
}

function buildNative() {
  run('cargo', ['build', '--release', '--manifest-path', 'native/Cargo.toml']);
  run('npm', ['run', 'speech:build']);
}

async function main() {
  buildNative();

  const extraResources = [
    {
      from: 'tts',
      to: 'tts',
      filter: ['*.py', 'requirements.txt'],
    },
    {
      from: 'native/target/release/paper-reader-core',
      to: 'paper-reader-core',
    },
  ];
  const modelsDir = path.join(ROOT, 'models');
  const voices = path.join(modelsDir, 'voices-v1.0.bin');
  const model = ['kokoro-v1.0.onnx', 'kokoro-v1.0.fp16.onnx', 'kokoro-v1.0.int8.onnx']
    .map((name) => path.join(modelsDir, name))
    .find((file) => fs.existsSync(file));
  if (model && fs.existsSync(voices)) {
    extraResources.push({
      from: 'models',
      to: 'models',
      filter: ['*.onnx', '*.bin'],
    });
  }

  const requested = process.argv[2];
  if (requested && !['linux', 'mac', 'win', 'darwin', 'win32', 'windows'].includes(requested)) {
    throw new Error('Use linux, mac, or win.');
  }

  await builder.build({
    targets: platformFor(requested).createTarget(),
    config: {
      extraResources: extraResources,
    },
  });
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
