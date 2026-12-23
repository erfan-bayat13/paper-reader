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
const FILE_MODE = 0o600;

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

function storageError(message) {
  const error = new Error(message);
  error.code = 'SECURE_STORAGE_UNAVAILABLE';
  return error;
}

function readPublicSlot(raw, fallback) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    key: '',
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
    providers[id] = readPublicSlot(stored[id], providers[id]);
  });

  if (!stored.custom && incoming.customUrl) providers.custom.endpoint = trim(incoming.customUrl);
  if (!stored.openai && incoming.model) providers.openai.model = trim(incoming.model) || providers.openai.model;
  if (!stored.custom && incoming.model) providers.custom.model = trim(incoming.model) || providers.custom.model;
  if (!stored.ollama) {
    if (incoming.ollamaUrl) providers.ollama.endpoint = trim(incoming.ollamaUrl) || providers.ollama.endpoint;
    if (incoming.ollamaModel) providers.ollama.model = trim(incoming.ollamaModel) || providers.ollama.model;
  }

  const provider = findChatProvider(trim(incoming.provider) || base.provider).id;
  return { provider: provider, providers: providers, stored: stored, incoming: incoming };
}

function migrateSpeech(parsed) {
  const base = emptyRecord().tts;
  const incoming = parsed && typeof parsed === 'object' ? parsed : {};
  const providers = emptySpeechProviders();
  const stored = incoming.providers && typeof incoming.providers === 'object' ? incoming.providers : {};

  Object.keys(providers).forEach((id) => {
    providers[id] = readPublicSlot(stored[id], providers[id]);
  });

  if (!stored.custom) {
    if (incoming.customUrl) providers.custom.endpoint = trim(incoming.customUrl);
    if (incoming.customVoice) providers.custom.voice = trim(incoming.customVoice);
  }

  const provider = findSpeechProvider(trim(incoming.provider) || base.provider).id;
  return {
    provider: provider,
    customVoice: incoming.customVoice !== undefined ? trim(incoming.customVoice) : '',
    providers: providers,
    stored: stored,
    incoming: incoming,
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

function createSecretStore(filePath, crypto) {
  function requireCrypto() {
    if (!crypto || typeof crypto.encrypt !== 'function' || typeof crypto.decrypt !== 'function') {
      throw storageError('Secure key storage is unavailable on this computer.');
    }
  }

  async function decryptKey(encoded) {
    requireCrypto();
    try {
      return trim(await crypto.decrypt(encoded));
    } catch (error) {
      throw storageError('A saved API key could not be unlocked from secure storage.');
    }
  }

  async function encryptKey(plain) {
    if (!plain) return '';
    requireCrypto();
    try {
      return await crypto.encrypt(plain);
    } catch (error) {
      throw storageError(
        error && error.code === 'SECURE_STORAGE_UNAVAILABLE'
          ? error.message
          : 'Secure key storage is unavailable on this computer.'
      );
    }
  }

  async function readStoredKey(source) {
    if (!source || typeof source !== 'object') return { key: '', plaintext: false };
    if (trim(source.keyEnc)) return { key: await decryptKey(trim(source.keyEnc)), plaintext: false };
    if (trim(source.key)) return { key: trim(source.key), plaintext: true };
    return { key: '', plaintext: false };
  }

  async function applyStoredKeys(providers, stored, legacy) {
    let plaintext = false;
    const ids = Object.keys(providers);
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const decoded = await readStoredKey(stored && stored[id]);
      if (decoded.key) providers[id].key = decoded.key;
      if (decoded.plaintext) plaintext = true;
    }
    Object.keys(legacy || {}).forEach((id) => {
      if (!providers[id] || providers[id].key) return;
      const value = trim(legacy[id]);
      if (!value) return;
      providers[id].key = value;
      plaintext = true;
    });
    return plaintext;
  }

  async function serializeSlot(slot) {
    return {
      keyEnc: await encryptKey(slot && slot.key),
      endpoint: (slot && slot.endpoint) || '',
      model: (slot && slot.model) || '',
      voice: (slot && slot.voice) || '',
    };
  }

  async function serializeRecord(record) {
    const chatProviders = {};
    const chatIds = Object.keys(record.chat.providers);
    for (let i = 0; i < chatIds.length; i++) {
      const id = chatIds[i];
      chatProviders[id] = await serializeSlot(record.chat.providers[id]);
    }
    const speechProviders = {};
    const speechIds = Object.keys(record.tts.providers);
    for (let i = 0; i < speechIds.length; i++) {
      const id = speechIds[i];
      speechProviders[id] = await serializeSlot(record.tts.providers[id]);
    }
    return {
      tts: {
        provider: record.tts.provider,
        customVoice: record.tts.customVoice || '',
        providers: speechProviders,
      },
      chat: {
        provider: record.chat.provider,
        providers: chatProviders,
      },
    };
  }

  async function writeRecord(record) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = filePath + '.tmp';
    fs.writeFileSync(tempPath, JSON.stringify(await serializeRecord(record), null, 2), { encoding: 'utf8', mode: FILE_MODE });
    fs.renameSync(tempPath, filePath);
    try {
      fs.chmodSync(filePath, FILE_MODE);
    } catch (error) {
      // Windows ignores POSIX modes; the encrypted file is still the source of truth.
    }
  }

  function fileContainsPlaintext(parsed) {
    const text = JSON.stringify(parsed || {});
    return /"key"\s*:/.test(text) || /openaiKey|customKey|elevenlabsKey/.test(text);
  }

  async function load() {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      const speech = migrateSpeech(parsed && parsed.tts);
      const chat = migrateChat(parsed && parsed.chat);
      let plaintext = fileContainsPlaintext(parsed);
      plaintext =
        (await applyStoredKeys(speech.providers, speech.stored, {
          elevenlabs: speech.incoming.elevenlabsKey,
          gradium: speech.incoming.gradiumKey,
          openai: speech.incoming.openaiKey,
          custom: speech.incoming.customKey,
        })) || plaintext;
      plaintext =
        (await applyStoredKeys(chat.providers, chat.stored, {
          openai: chat.incoming.openaiKey,
          custom: chat.incoming.customKey,
        })) || plaintext;
      const record = {
        tts: {
          provider: speech.provider,
          customVoice: speech.customVoice,
          providers: speech.providers,
        },
        chat: {
          provider: chat.provider,
          providers: chat.providers,
        },
      };
      if (plaintext) {
        try {
          await writeRecord(record);
        } catch (error) {
          // Keep the in-memory keys so chat and speech still work. The next
          // successful save rewrites the file without plaintext.
        }
      }
      return record;
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        return emptyRecord();
      }
      throw error;
    }
  }

  async function save(next) {
    const current = await load();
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
    if (ttsIn.gradiumKey !== undefined) speechProviders.gradium.key = trim(ttsIn.gradiumKey);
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
    await writeRecord(record);
    return publicStatus(record);
  }

  async function publicStatus(record) {
    const data = record || (await load());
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
        gradiumConfigured: Boolean(data.tts.providers.gradium && data.tts.providers.gradium.key),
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
