'use strict';

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'provider-secrets.json';

function emptyRecord() {
  return {
    tts: {
      provider: 'local',
      elevenlabsKey: '',
      openaiKey: '',
      customUrl: '',
      customKey: '',
      customVoice: '',
    },
    chat: {
      provider: 'openai',
      openaiKey: '',
      customUrl: '',
      customKey: '',
      model: 'gpt-4o-mini',
      ollamaUrl: 'http://127.0.0.1:11434',
      ollamaModel: 'llama3.2',
    },
  };
}

function trim(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function createSecretStore(filePath) {
  function load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const base = emptyRecord();
      return {
        tts: { ...base.tts, ...(parsed && parsed.tts) },
        chat: { ...base.chat, ...(parsed && parsed.chat) },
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
    const record = {
      tts: {
        provider: trim(ttsIn.provider) || current.tts.provider || 'local',
        elevenlabsKey: ttsIn.elevenlabsKey !== undefined ? trim(ttsIn.elevenlabsKey) : current.tts.elevenlabsKey,
        openaiKey: ttsIn.openaiKey !== undefined ? trim(ttsIn.openaiKey) : current.tts.openaiKey,
        customUrl: ttsIn.customUrl !== undefined ? trim(ttsIn.customUrl) : current.tts.customUrl,
        customKey: ttsIn.customKey !== undefined ? trim(ttsIn.customKey) : current.tts.customKey,
        customVoice: ttsIn.customVoice !== undefined ? trim(ttsIn.customVoice) : current.tts.customVoice,
      },
      chat: {
        provider: trim(chatIn.provider) || current.chat.provider || 'openai',
        openaiKey: chatIn.openaiKey !== undefined ? trim(chatIn.openaiKey) : current.chat.openaiKey,
        customUrl: chatIn.customUrl !== undefined ? trim(chatIn.customUrl) : current.chat.customUrl,
        customKey: chatIn.customKey !== undefined ? trim(chatIn.customKey) : current.chat.customKey,
        model: chatIn.model !== undefined ? trim(chatIn.model) || current.chat.model : current.chat.model,
        ollamaUrl: chatIn.ollamaUrl !== undefined ? trim(chatIn.ollamaUrl) || current.chat.ollamaUrl : current.chat.ollamaUrl,
        ollamaModel:
          chatIn.ollamaModel !== undefined ? trim(chatIn.ollamaModel) || current.chat.ollamaModel : current.chat.ollamaModel,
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
    return {
      tts: {
        provider: data.tts.provider || 'local',
        elevenlabsConfigured: Boolean(data.tts.elevenlabsKey),
        openaiConfigured: Boolean(data.tts.openaiKey),
        customConfigured: Boolean(data.tts.customUrl),
        customUrl: data.tts.customUrl || '',
        customVoice: data.tts.customVoice || '',
      },
      chat: {
        provider: data.chat.provider || 'openai',
        openaiConfigured: Boolean(data.chat.openaiKey),
        customConfigured: Boolean(data.chat.customUrl),
        customUrl: data.chat.customUrl || '',
        model: data.chat.model || 'gpt-4o-mini',
        ollamaUrl: data.chat.ollamaUrl || 'http://127.0.0.1:11434',
        ollamaModel: data.chat.ollamaModel || 'llama3.2',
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
