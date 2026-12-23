'use strict';

const path = require('path');
const { setupSpeech } = require('../lib/tts-setup');

const ROOT = path.join(__dirname, '..');

setupSpeech({
  root: ROOT,
  modelsDir: path.join(ROOT, 'models'),
  onProgress: (progress) => {
    if (progress && progress.message) console.log(progress.message);
  },
})
  .then(() => {
    console.log('Kokoro TTS ready in ' + ROOT);
  })
  .catch((error) => {
    console.error(error && error.message ? error.message : error);
    process.exit(1);
  });
