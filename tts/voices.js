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

const GRADIUM_VOICES = [
  { id: 'gradium-marlowe', name: 'Marlowe', backend: 'gradium', voiceId: 'Bla6SbVMczYnOhfK' },
  { id: 'gradium-warren', name: 'Warren', backend: 'gradium', voiceId: '2rvLkgYrTjtRKncj' },
  { id: 'gradium-sydney', name: 'Sydney', backend: 'gradium', voiceId: 'jtEKaLYNn6iif5PR' },
  { id: 'gradium-john', name: 'John', backend: 'gradium', voiceId: 'KWJiFWu2O9nMPYcR' },
  { id: 'gradium-lydia', name: 'Lydia', backend: 'gradium', voiceId: 'So1JQqkLvBzUhTIP' },
  { id: 'gradium-jasper', name: 'Jasper', backend: 'gradium', voiceId: 'A255XGZGUmCRQF3X' },
];

const OPENAI_VOICES = [
  'alloy',
  'ash',
  'coral',
  'echo',
  'fable',
  'onyx',
  'nova',
  'sage',
  'shimmer',
].map((name) => ({
  id: 'openai-' + name,
  name: name,
  backend: 'openai',
  voice: name,
}));

const POCKET_VOICES = [
  'alba',
  'anna',
  'azelma',
  'bill_boerst',
  'caro_davy',
  'charles',
  'cosette',
  'eponine',
  'eve',
  'fantine',
  'george',
  'jane',
  'jean',
  'javert',
  'marius',
  'mary',
  'michael',
  'paul',
  'peter_yearsley',
  'stuart_bell',
  'vera',
];

const KOKORO_FALLBACK_VOICES = ['af_heart', 'af_bella', 'af_nicole', 'am_adam', 'am_michael', 'bf_emma', 'bm_george'];

const BACKENDS = [
  { id: 'local', name: 'Local', optional: false },
  { id: 'elevenlabs', name: 'ElevenLabs', optional: true },
  { id: 'gradium', name: 'Gradium', optional: true },
];

function allVoices() {
  return LOCAL_VOICES.concat(ELEVENLABS_VOICES, GRADIUM_VOICES, OPENAI_VOICES);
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
  GRADIUM_VOICES,
  OPENAI_VOICES,
  POCKET_VOICES,
  KOKORO_FALLBACK_VOICES,
  listVoices,
  getVoice,
  defaultVoiceId,
  isBackendId,
};
