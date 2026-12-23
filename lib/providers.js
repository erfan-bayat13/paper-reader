'use strict';

const CHAT_PROVIDERS = [
  {
    id: 'openai',
    name: 'OpenAI',
    group: 'chat',
    kind: 'openai-compatible',
    defaultEndpoint: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    keyRequired: true,
    endpointRequired: true,
    modelRequired: true,
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    group: 'chat',
    kind: 'anthropic',
    defaultEndpoint: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-3-5-haiku-latest',
    keyRequired: true,
    endpointRequired: true,
    modelRequired: true,
  },
  {
    id: 'custom',
    name: 'Custom',
    group: 'chat',
    kind: 'openai-compatible',
    defaultEndpoint: '',
    defaultModel: 'gpt-4o-mini',
    keyRequired: false,
    endpointRequired: true,
    modelRequired: true,
  },
  {
    id: 'ollama',
    name: 'Local',
    group: 'chat',
    kind: 'ollama',
    defaultEndpoint: 'http://127.0.0.1:11434',
    defaultModel: 'llama3.2',
    keyRequired: false,
    endpointRequired: true,
    modelRequired: true,
  },
];

const SPEECH_PROVIDERS = [
  {
    id: 'local',
    name: 'Local',
    group: 'speech',
    kind: 'local',
    defaultEndpoint: '',
    defaultModel: '',
    keyRequired: false,
    endpointRequired: false,
    modelRequired: false,
  },
  {
    id: 'elevenlabs',
    name: 'ElevenLabs',
    group: 'speech',
    kind: 'elevenlabs',
    defaultEndpoint: 'https://api.elevenlabs.io',
    defaultModel: '',
    keyRequired: true,
    endpointRequired: true,
    modelRequired: false,
  },
  {
    id: 'gradium',
    name: 'Gradium',
    group: 'speech',
    kind: 'gradium',
    defaultEndpoint: 'https://api.gradium.ai',
    defaultModel: '',
    keyRequired: true,
    endpointRequired: true,
    modelRequired: false,
  },
  {
    id: 'openai',
    name: 'OpenAI',
    group: 'speech',
    kind: 'openai-speech',
    defaultEndpoint: 'https://api.openai.com/v1/audio/speech',
    defaultModel: 'tts-1',
    keyRequired: true,
    endpointRequired: true,
    modelRequired: false,
  },
  {
    id: 'custom',
    name: 'Custom',
    group: 'speech',
    kind: 'custom-speech',
    defaultEndpoint: '',
    defaultModel: '',
    keyRequired: false,
    endpointRequired: true,
    modelRequired: false,
  },
];

function listChatProviders() {
  return CHAT_PROVIDERS.map((provider) => ({ ...provider }));
}

function listSpeechProviders() {
  return SPEECH_PROVIDERS.map((provider) => ({ ...provider }));
}

function catalog() {
  return {
    chat: listChatProviders(),
    speech: listSpeechProviders(),
  };
}

function findChatProvider(id) {
  return CHAT_PROVIDERS.find((provider) => provider.id === id) || CHAT_PROVIDERS[0];
}

function findSpeechProvider(id) {
  return SPEECH_PROVIDERS.find((provider) => provider.id === id) || SPEECH_PROVIDERS[0];
}

function emptyChatProviders() {
  const providers = {};
  CHAT_PROVIDERS.forEach((provider) => {
    providers[provider.id] = {
      key: '',
      endpoint: provider.defaultEndpoint,
      model: provider.defaultModel,
    };
  });
  return providers;
}

function emptySpeechProviders() {
  const providers = {};
  SPEECH_PROVIDERS.forEach((provider) => {
    if (provider.id === 'local') return;
    providers[provider.id] = {
      key: '',
      endpoint: provider.defaultEndpoint,
      voice: provider.id === 'openai' ? 'alloy' : '',
    };
  });
  return providers;
}

module.exports = {
  CHAT_PROVIDERS,
  SPEECH_PROVIDERS,
  catalog,
  listChatProviders,
  listSpeechProviders,
  findChatProvider,
  findSpeechProvider,
  emptyChatProviders,
  emptySpeechProviders,
};
