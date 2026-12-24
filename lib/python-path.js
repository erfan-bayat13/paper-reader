'use strict';

const fs = require('fs');
const path = require('path');

function existing(file) {
  try {
    return Boolean(file) && fs.existsSync(file);
  } catch (_error) {
    return false;
  }
}

function venvPython(root) {
  if (!root) return '';
  const candidates = [
    path.join(root, '.venv', 'bin', 'python'),
    path.join(root, '.venv', 'bin', 'python3'),
    path.join(root, '.venv', 'Scripts', 'python.exe'),
    path.join(root, '.venv', 'Scripts', 'python'),
  ];
  return candidates.find(existing) || '';
}

function pythonRoots(options) {
  const opts = options || {};
  const roots = [];
  if (opts.appRoot) roots.push(opts.appRoot);
  if (opts.resourcesPath) roots.push(opts.resourcesPath);
  if (opts.userData) roots.push(opts.userData);
  if (opts.execDir) roots.push(opts.execDir);
  return roots;
}

function resolvePython(options) {
  const opts = options || {};
  if (opts.envPython && existing(opts.envPython)) return opts.envPython;
  for (const root of pythonRoots(opts)) {
    const found = venvPython(root);
    if (found) return found;
  }
  if (opts.platform === 'win32') return 'python';
  return 'python3';
}

function resolveModelsDir(options) {
  const opts = options || {};
  const candidates = [];
  if (opts.envModels) candidates.push(opts.envModels);
  for (const root of pythonRoots(opts)) {
    candidates.push(path.join(root, 'models'));
  }
  const ready = candidates.find((dir) => {
    const voices = existing(path.join(dir, 'voices-v1.0.bin'));
    const model =
      existing(path.join(dir, 'kokoro-v1.0.onnx')) ||
      existing(path.join(dir, 'kokoro-v1.0.fp16.onnx')) ||
      existing(path.join(dir, 'kokoro-v1.0.int8.onnx'));
    return voices && model;
  });
  if (ready) return ready;
  return candidates.find(Boolean) || path.join(opts.appRoot || '.', 'models');
}

function resolveTtsWorker(options) {
  const opts = options || {};
  const candidates = [];
  if (opts.resourcesPath) candidates.push(path.join(opts.resourcesPath, 'tts', 'engine.py'));
  if (opts.appRoot) candidates.push(path.join(opts.appRoot, 'tts', 'engine.py'));
  return candidates.find(existing) || candidates[candidates.length - 1] || '';
}

module.exports = {
  resolvePython,
  resolveModelsDir,
  resolveTtsWorker,
  venvPython,
};
