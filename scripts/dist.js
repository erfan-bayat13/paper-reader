'use strict';

const fs = require('fs');
const path = require('path');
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

async function main() {
  const extraResources = [
    {
      from: 'tts',
      to: 'tts',
      filter: ['*.py', 'requirements.txt'],
    },
  ];
  const model = path.join(ROOT, 'models', 'kokoro-v1.0.int8.onnx');
  const voices = path.join(ROOT, 'models', 'voices-v1.0.bin');
  if (fs.existsSync(model) && fs.existsSync(voices)) {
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
