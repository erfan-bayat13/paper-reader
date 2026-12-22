'use strict';

const LOCAL_VOICES = [
  {
    id: 'local-kokoro',
    name: 'Kokoro',
    backend: 'local',
    engine: 'kokoro',
    voice: 'af_heart',
    lang: 'en-US',
  },
  {
    id: 'local-phonon',
    name: 'Phonon',
    backend: 'local',
    engine: 'phonon',
    voice: 'default',
    lang: 'en-US',
  },
  {
    id: 'local-pocket',
    name: 'Pocket TTS',
    backend: 'local',
    engine: 'pocket',
    voice: 'alba',
    lang: 'en-US',
  },
];

const ELEVENLABS_VOICES = [
  {
    id: 'eleven-george',
    name: 'George',
    backend: 'elevenlabs',
    voiceId: 'JBFqnCBsd6RMkjVDRZzb',
  },
  {
    id: 'eleven-sarah',
    name: 'Sarah',
    backend: 'elevenlabs',
    voiceId: 'EXAVITQu4vr4xnSDxMaL',
  },
  {
    id: 'eleven-daniel',
    name: 'Daniel',
    backend: 'elevenlabs',
    voiceId: 'onwK4e9ZLuTAKqWW03F9',
  },
];

const BACKENDS = [
  { id: 'local', name: 'Local', optional: false },
  { id: 'elevenlabs', name: 'ElevenLabs', optional: true },
];

function allVoices() {
  return LOCAL_VOICES.concat(ELEVENLABS_VOICES);
}

function listVoices(backendId) {
  const voices = allVoices();
  if (!backendId) {
    return voices.slice();
  }
  return voices.filter((voice) => voice.backend === backendId);
}

function getVoice(id) {
  return allVoices().find((voice) => voice.id === id) || null;
}

function defaultVoiceId(backendId) {
  const voices = listVoices(backendId);
  return voices[0] ? voices[0].id : null;
}

function isBackendId(id) {
  return BACKENDS.some((backend) => backend.id === id);
}

module.exports = {
  BACKENDS,
  LOCAL_VOICES,
  ELEVENLABS_VOICES,
  listVoices,
  getVoice,
  defaultVoiceId,
  isBackendId,
};
