'use strict';

const { spawnSync } = require('child_process');
const path = require('path');
const { resolvePython } = require('../lib/python-path');

const ROOT = path.join(__dirname, '..');
const python = resolvePython({
  appRoot: ROOT,
  platform: process.platform,
  envPython: process.env.PAPER_READER_PYTHON,
});

const result = spawnSync(python, ['-m', 'unittest', 'tts.test_align'], {
  cwd: ROOT,
  stdio: 'inherit',
});

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status == null ? 1 : result.status);
