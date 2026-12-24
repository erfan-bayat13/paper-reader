'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('paperReader', {
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('window:toggle-maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
    onMaximizeChange: (callback) => {
      const listener = (_event, maximized) => {
        callback(Boolean(maximized));
      };
      ipcRenderer.on('window:maximize-change', listener);
      return () => {
        ipcRenderer.removeListener('window:maximize-change', listener);
      };
    },
  },
  tts: {
    status: () => ipcRenderer.invoke('tts:status'),
    catalog: () => ipcRenderer.invoke('tts:catalog'),
    synthesize: (payload) => ipcRenderer.invoke('tts:synthesize', payload),
    setup: () => ipcRenderer.invoke('tts:setup'),
    install: (engine) => ipcRenderer.invoke('tts:install', engine),
    onInstallProgress: (callback) => {
      const listener = (_event, progress) => {
        callback(progress || {});
      };
      ipcRenderer.on('tts:install-progress', listener);
      return () => {
        ipcRenderer.removeListener('tts:install-progress', listener);
      };
    },
    onSpeechStream: (callback) => {
      const listener = (_event, payload) => {
        callback(payload || {});
      };
      ipcRenderer.on('tts:speech-stream', listener);
      return () => {
        ipcRenderer.removeListener('tts:speech-stream', listener);
      };
    },
  },
  providers: {
    status: () => ipcRenderer.invoke('providers:status'),
    catalog: () => ipcRenderer.invoke('providers:catalog'),
    save: (payload) => ipcRenderer.invoke('providers:save', payload),
  },
  chat: {
    ask: (payload) => ipcRenderer.invoke('chat:ask', payload),
  },
  links: {
    preview: (url) => ipcRenderer.invoke('links:preview', url),
  },
  clipboard: {
    writeText: (text) => ipcRenderer.invoke('clipboard:write', text),
  },
  speech: {
    status: (payload) => ipcRenderer.invoke('speech:status', payload),
    loadAudio: (payload) => ipcRenderer.invoke('speech:load-audio', payload),
    saveChunk: (payload) => ipcRenderer.invoke('speech:save-chunk', payload),
    loadPosition: (paperId) => ipcRenderer.invoke('speech:load-position', paperId),
    savePosition: (payload) => ipcRenderer.invoke('speech:save-position', payload),
  },
  library: {
    list: () => ipcRenderer.invoke('library:list'),
    importPdfs: () => ipcRenderer.invoke('library:import-pdfs'),
    importBytes: (payload) => ipcRenderer.invoke('library:import-bytes', payload),
    readPdf: (id) => ipcRenderer.invoke('library:read-pdf', id),
    importArxiv: (id) => ipcRenderer.invoke('library:import-arxiv', id),
    readTtsText: (id) => ipcRenderer.invoke('library:read-tts-text', id),
    readTtsHeadings: (id) => ipcRenderer.invoke('library:read-tts-headings', id),
  },
  annotations: {
    load: () => ipcRenderer.invoke('annotations:load'),
    save: (payload) => ipcRenderer.invoke('annotations:save', payload),
    exportFile: () => ipcRenderer.invoke('annotations:export'),
  },
});
