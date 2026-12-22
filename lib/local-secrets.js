'use strict';

const fs = require('fs');
const path = require('path');
const {
  emptyChatProviders,
  emptySpeechProviders,
  findChatProvider,
  findSpeechProvider,
} = require('./providers');

const FILE_NAME = 'provider-secrets.json';

function emptyRecord() {
  return {
    tts: {
      provider: 'local',
      customVoice: '',
      providers: emptySpeechProviders(),
    },
    chat: {
      provider: 'openai',
      providers: emptyChatProviders(),
    },
  };
}

function trim(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function readSlot(raw, fallback) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    key: source.key !== undefined ? trim(source.key) : fallback.key,
    endpoint: source.endpoint !== undefined ? trim(source.endpoint) || fallback.endpoint : fallback.endpoint,
    model: source.model !== undefined ? trim(source.model) || fallback.model : fallback.model,
    voice: source.voice !== undefined ? trim(source.voice) : fallback.voice || '',
  };
}

function migrateChat(parsed) {
  const base = emptyRecord().chat;
  const incoming = parsed && typeof parsed === 'object' ? parsed : {};
  const providers = emptyChatProviders();
  const stored = incoming.providers && typeof incoming.providers === 'object' ? incoming.providers : {};

  Object.keys(providers).forEach((id) => {
    providers[id] = readSlot(stored[id], providers[id]);
  });

  if (!stored.openai && incoming.openaiKey) providers.openai.key = trim(incoming.openaiKey);
  if (!stored.custom) {
    if (incoming.customKey) providers.custom.key = trim(incoming.customKey);
    if (incoming.customUrl) providers.custom.endpoint = trim(incoming.customUrl);
  }
  if (!stored.openai && incoming.model) providers.openai.model = trim(incoming.model) || providers.openai.model;
  if (!stored.custom && incoming.model) providers.custom.model = trim(incoming.model) || providers.custom.model;
  if (!stored.ollama) {
    if (incoming.ollamaUrl) providers.ollama.endpoint = trim(incoming.ollamaUrl) || providers.ollama.endpoint;
    if (incoming.ollamaModel) providers.ollama.model = trim(incoming.ollamaModel) || providers.ollama.model;
  }

  const provider = findChatProvider(trim(incoming.provider) || base.provider).id;
  return { provider: provider, providers: providers };
}

function migrateSpeech(parsed) {
  const base = emptyRecord().tts;
  const incoming = parsed && typeof parsed === 'object' ? parsed : {};
  const providers = emptySpeechProviders();
  const stored = incoming.providers && typeof incoming.providers === 'object' ? incoming.providers : {};

  Object.keys(providers).forEach((id) => {
    providers[id] = readSlot(stored[id], providers[id]);
  });

  if (!stored.elevenlabs && incoming.elevenlabsKey) providers.elevenlabs.key = trim(incoming.elevenlabsKey);
  if (!stored.openai && incoming.openaiKey) providers.openai.key = trim(incoming.openaiKey);
  if (!stored.custom) {
    if (incoming.customKey) providers.custom.key = trim(incoming.customKey);
    if (incoming.customUrl) providers.custom.endpoint = trim(incoming.customUrl);
    if (incoming.customVoice) providers.custom.voice = trim(incoming.customVoice);
  }

  const provider = findSpeechProvider(trim(incoming.provider) || base.provider).id;
  return {
    provider: provider,
    customVoice: incoming.customVoice !== undefined ? trim(incoming.customVoice) : '',
    providers: providers,
  };
}

function mergeSlot(current, incoming) {
  const next = { ...current };
  if (!incoming || typeof incoming !== 'object') return next;
  if (incoming.key !== undefined) next.key = trim(incoming.key);
  if (incoming.endpoint !== undefined) next.endpoint = trim(incoming.endpoint) || current.endpoint;
  if (incoming.model !== undefined) next.model = trim(incoming.model) || current.model;
  if (incoming.voice !== undefined) next.voice = trim(incoming.voice);
  return next;
}

function publicChatSlot(id, slot) {
  const spec = findChatProvider(id);
  const hasKey = Boolean(slot && slot.key);
  const hasEndpoint = Boolean(slot && slot.endpoint);
  return {
    configured: spec.keyRequired ? hasKey : hasEndpoint,
    hasKey: hasKey,
    endpoint: (slot && slot.endpoint) || '',
    model: (slot && slot.model) || '',
  };
}

function publicSpeechSlot(id, slot) {
  const spec = findSpeechProvider(id);
  const hasKey = Boolean(slot && slot.key);
  const hasEndpoint = Boolean(slot && slot.endpoint);
  return {
    configured: spec.keyRequired ? hasKey : spec.endpointRequired ? hasEndpoint : true,
    hasKey: hasKey,
    endpoint: (slot && slot.endpoint) || '',
    voice: (slot && slot.voice) || '',
  };
}

function createSecretStore(filePath) {
  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return {
        tts: migrateSpeech(parsed && parsed.tts),
        chat: migrateChat(parsed && parsed.chat),
      };
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        return emptyRecord();
      }
      throw error;
    }
  }

  function save(next) {
    const current = load();
    const incoming = next && typeof next === 'object' ? next : {};
    const ttsIn = incoming.tts && typeof incoming.tts === 'object' ? incoming.tts : {};
    const chatIn = incoming.chat && typeof incoming.chat === 'object' ? incoming.chat : {};
    const chatProviders = { ...current.chat.providers };
    const speechProviders = { ...current.tts.providers };
    const chatIncoming = chatIn.providers && typeof chatIn.providers === 'object' ? chatIn.providers : {};
    const speechIncoming = ttsIn.providers && typeof ttsIn.providers === 'object' ? ttsIn.providers : {};

    Object.keys(chatProviders).forEach((id) => {
      chatProviders[id] = mergeSlot(chatProviders[id], chatIncoming[id]);
    });
    Object.keys(speechProviders).forEach((id) => {
      speechProviders[id] = mergeSlot(speechProviders[id], speechIncoming[id]);
    });

    // Keep older sidebar payloads working if they still send the previous field names.
    if (chatIn.openaiKey !== undefined) chatProviders.openai.key = trim(chatIn.openaiKey);
    if (chatIn.customKey !== undefined) chatProviders.custom.key = trim(chatIn.customKey);
    if (chatIn.customUrl !== undefined) chatProviders.custom.endpoint = trim(chatIn.customUrl);
    if (chatIn.model !== undefined) {
      const target = trim(chatIn.provider) || current.chat.provider;
      if (chatProviders[target]) chatProviders[target].model = trim(chatIn.model) || chatProviders[target].model;
    }
    if (chatIn.ollamaUrl !== undefined) chatProviders.ollama.endpoint = trim(chatIn.ollamaUrl) || chatProviders.ollama.endpoint;
    if (chatIn.ollamaModel !== undefined) chatProviders.ollama.model = trim(chatIn.ollamaModel) || chatProviders.ollama.model;
    if (ttsIn.elevenlabsKey !== undefined) speechProviders.elevenlabs.key = trim(ttsIn.elevenlabsKey);
    if (ttsIn.openaiKey !== undefined) speechProviders.openai.key = trim(ttsIn.openaiKey);
    if (ttsIn.customKey !== undefined) speechProviders.custom.key = trim(ttsIn.customKey);
    if (ttsIn.customUrl !== undefined) speechProviders.custom.endpoint = trim(ttsIn.customUrl);
    if (ttsIn.customVoice !== undefined) speechProviders.custom.voice = trim(ttsIn.customVoice);

    const record = {
      tts: {
        provider: findSpeechProvider(trim(ttsIn.provider) || current.tts.provider).id,
        customVoice:
          ttsIn.customVoice !== undefined
            ? trim(ttsIn.customVoice)
            : speechProviders.custom.voice || current.tts.customVoice,
        providers: speechProviders,
      },
      chat: {
        provider: findChatProvider(trim(chatIn.provider) || current.chat.provider).id,
        providers: chatProviders,
      },
    };
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = filePath + '.tmp';
    fs.writeFileSync(tempPath, JSON.stringify(record, null, 2), 'utf8');
    fs.renameSync(tempPath, filePath);
    return publicStatus(record);
  }

  function publicStatus(record) {
    const data = record || load();
    const chatSlots = {};
    Object.keys(data.chat.providers).forEach((id) => {
      chatSlots[id] = publicChatSlot(id, data.chat.providers[id]);
    });
    const speechSlots = {};
    Object.keys(data.tts.providers).forEach((id) => {
      speechSlots[id] = publicSpeechSlot(id, data.tts.providers[id]);
    });
    const chatActive = data.chat.providers[data.chat.provider] || {};
    const speechActive = data.tts.providers[data.tts.provider] || {};
    return {
      tts: {
        provider: data.tts.provider || 'local',
        elevenlabsConfigured: Boolean(data.tts.providers.elevenlabs && data.tts.providers.elevenlabs.key),
        openaiConfigured: Boolean(data.tts.providers.openai && data.tts.providers.openai.key),
        customConfigured: Boolean(data.tts.providers.custom && data.tts.providers.custom.endpoint),
        customUrl: (data.tts.providers.custom && data.tts.providers.custom.endpoint) || '',
        customVoice: data.tts.customVoice || (data.tts.providers.custom && data.tts.providers.custom.voice) || '',
        providers: speechSlots,
        active: {
          configured: data.tts.provider === 'local' ? true : Boolean(speechActive.key || speechActive.endpoint),
          hasKey: Boolean(speechActive.key),
          endpoint: speechActive.endpoint || '',
        },
      },
      chat: {
        provider: data.chat.provider || 'openai',
        openaiConfigured: Boolean(data.chat.providers.openai && data.chat.providers.openai.key),
        anthropicConfigured: Boolean(data.chat.providers.anthropic && data.chat.providers.anthropic.key),
        customConfigured: Boolean(data.chat.providers.custom && data.chat.providers.custom.endpoint),
        customUrl: (data.chat.providers.custom && data.chat.providers.custom.endpoint) || '',
        model: chatActive.model || 'gpt-4o-mini',
        ollamaUrl: (data.chat.providers.ollama && data.chat.providers.ollama.endpoint) || 'http://127.0.0.1:11434',
        ollamaModel: (data.chat.providers.ollama && data.chat.providers.ollama.model) || 'llama3.2',
        providers: chatSlots,
        active: {
          configured:
            data.chat.provider === 'ollama' || data.chat.provider === 'custom'
              ? Boolean(chatActive.endpoint)
              : Boolean(chatActive.key),
          hasKey: Boolean(chatActive.key),
          endpoint: chatActive.endpoint || '',
          model: chatActive.model || '',
        },
      },
    };
  }

  return { load, save, publicStatus, filePath };
}

module.exports = {
  FILE_NAME,
  emptyRecord,
  createSecretStore,
};
