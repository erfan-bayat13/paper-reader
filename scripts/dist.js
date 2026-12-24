'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const builder = require('electron-builder');

const ROOT = path.join(__dirname, '..');
const RUNTIME_DIR = path.join(ROOT, 'kokoro-runtime');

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

function findSitePackages() {
  const lib = path.join(ROOT, '.venv', 'lib');
  if (!fs.existsSync(lib)) return null;
  for (const name of fs.readdirSync(lib)) {
    const site = path.join(lib, name, 'site-packages');
    if (
      fs.existsSync(path.join(site, 'espeakng_loader')) &&
      fs.existsSync(path.join(site, 'onnxruntime', 'capi'))
    ) {
      return site;
    }
  }
  return null;
}

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

function isSpeechLibrary(name) {
  return (
    name.startsWith('libespeak-ng') ||
    name.startsWith('libonnxruntime') ||
    name === 'espeak-ng.dll' ||
    name.toLowerCase() === 'onnxruntime.dll'
  );
}

function rewriteMacLibrary(file) {
  if (process.platform !== 'darwin' || !file.endsWith('.dylib')) return;
  const listed = spawnSync('otool', ['-l', file], { encoding: 'utf8' });
  if (listed.status !== 0) return;
  const rpaths = [];
  const lines = listed.stdout.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].includes('LC_RPATH')) {
      const pathLine = lines.slice(i, i + 4).find((line) => line.includes('path '));
      if (pathLine) {
        const match = pathLine.match(/path (.+) \(offset/);
        if (match) rpaths.push(match[1]);
      }
    }
  }
  for (const rpath of rpaths) {
    if (rpath !== '@loader_path') {
      spawnSync('install_name_tool', ['-delete_rpath', rpath, file], { encoding: 'utf8' });
    }
  }
  if (!rpaths.includes('@loader_path')) {
    spawnSync('install_name_tool', ['-add_rpath', '@loader_path', file], { encoding: 'utf8' });
  }
}

function copyEnglishEspeakData(from, to) {
  fs.mkdirSync(to, { recursive: true });
  const keep = new Set([
    'en_dict',
    'intonations',
    'lang',
    'phondata',
    'phondata-manifest',
    'phonindex',
    'phontab',
    'voices',
  ]);
  for (const name of fs.readdirSync(from)) {
    if (!keep.has(name) && !name.startsWith('en_')) continue;
    fs.cpSync(path.join(from, name), path.join(to, name), { recursive: true });
  }
  if (!fs.existsSync(path.join(to, 'en_dict')) || !fs.existsSync(path.join(to, 'phontab'))) {
    throw new Error('English espeak-ng data is missing from the speech environment.');
  }
}

function stageKokoroRuntime() {
  const site = findSitePackages();
  if (!site) {
    throw new Error('Kokoro speech libraries are missing. Run npm run tts:setup with Python 3.12 before packaging.');
  }
  fs.rmSync(RUNTIME_DIR, { recursive: true, force: true });
  const espeakSrc = path.join(site, 'espeakng_loader');
  const espeakDest = path.join(RUNTIME_DIR, 'espeakng_loader');
  fs.mkdirSync(espeakDest, { recursive: true });
  const espeakKeep = new Set([
    'libespeak-ng.dylib',
    'libespeak-ng.1.dylib',
    'libespeak-ng.so',
    'libespeak-ng.so.1',
    'espeak-ng.dll',
    'libespeak-ng.dll',
  ]);
  for (const name of fs.readdirSync(espeakSrc)) {
    const from = path.join(espeakSrc, name);
    if (name === 'espeak-ng-data' && fs.statSync(from).isDirectory()) {
      copyEnglishEspeakData(from, path.join(espeakDest, name));
      continue;
    }
    if (espeakKeep.has(name) && fs.statSync(from).isFile()) {
      const to = path.join(espeakDest, name);
      copyFile(from, to);
      rewriteMacLibrary(to);
    }
  }
  const capiSrc = path.join(site, 'onnxruntime', 'capi');
  const capiDest = path.join(RUNTIME_DIR, 'onnxruntime', 'capi');
  fs.mkdirSync(capiDest, { recursive: true });
  let onnxCopied = 0;
  for (const name of fs.readdirSync(capiSrc)) {
    const from = path.join(capiSrc, name);
    if (isSpeechLibrary(name) && fs.statSync(from).isFile()) {
      const to = path.join(capiDest, name);
      copyFile(from, to);
      rewriteMacLibrary(to);
      onnxCopied += 1;
    }
  }
  const espeakLib =
    fs.existsSync(path.join(espeakDest, 'libespeak-ng.dylib')) ||
    fs.existsSync(path.join(espeakDest, 'libespeak-ng.so')) ||
    fs.existsSync(path.join(espeakDest, 'espeak-ng.dll'));
  if (!espeakLib || !fs.existsSync(path.join(espeakDest, 'espeak-ng-data')) || !onnxCopied) {
    throw new Error('Could not stage the Kokoro ONNX Runtime and espeak-ng libraries.');
  }
}

async function main() {
  buildNative();
  stageKokoroRuntime();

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
    {
      from: 'kokoro-runtime',
      to: 'kokoro-runtime',
    },
  ];
  const modelsDir = path.join(ROOT, 'models');
  const voices = path.join(modelsDir, 'voices-v1.0.bin');
  const model = ['kokoro-v1.0.onnx', 'kokoro-v1.0.fp16.onnx', 'kokoro-v1.0.int8.onnx']
    .map((name) => path.join(modelsDir, name))
    .find((file) => fs.existsSync(file));
  if (!model || !fs.existsSync(voices)) {
    throw new Error('Kokoro models are missing. Run npm run tts:setup before packaging.');
  }
  extraResources.push({
    from: 'models',
    to: 'models',
    filter: ['*.onnx', '*.bin'],
  });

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
