'use strict';

const { app, BrowserWindow, ipcMain, dialog, safeStorage, clipboard, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const WINDOW_BACKGROUND = '#f3f4f7';
const APP_ID = 'app.paperreader.desktop';

function appIconPath() {
  const fileName = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  return path.join(__dirname, 'build', fileName);
}

function applyAppIcon() {
  if (process.platform === 'win32') {
    app.setAppUserModelId(APP_ID);
  }
  if (process.platform === 'darwin' && app.dock) {
    const icon = nativeImage.createFromPath(appIconPath());
    if (!icon.isEmpty()) {
      app.dock.setIcon(icon);
    }
  }
}

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {import('child_process').ChildProcessWithoutNullStreams | null} */
let core = null;
let coreBuffer = '';
let nextId = 1;
let coreStopping = false;
let coreRestarts = 0;
/** @type {Map<number, {resolve: Function, reject: Function}>} */
const pending = new Map();

if (process.env.PAPER_READER_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.PAPER_READER_USER_DATA));
}

function runtimeRoot() {
  return app.isPackaged ? process.resourcesPath : __dirname;
}

function coreBinary() {
  const candidates = [
    process.env.PAPER_READER_CORE,
    path.join(__dirname, 'native', 'target', 'release', 'paper-reader-core'),
    path.join(__dirname, 'native', 'target', 'debug', 'paper-reader-core'),
    path.join(process.resourcesPath || '', 'paper-reader-core'),
  ].filter(Boolean);
  return candidates.find((file) => fs.existsSync(file));
}

function ignorePipeError(error) {
  if (!error || error.code === 'EPIPE' || error.code === 'ECONNRESET' || error.code === 'ERR_STREAM_DESTROYED') {
    return;
  }
  console.error(error);
}

function watchPipe(stream) {
  if (stream && typeof stream.on === 'function') {
    stream.on('error', ignorePipeError);
  }
}

function rejectPending(error) {
  for (const waiter of pending.values()) {
    waiter.reject(error);
  }
  pending.clear();
}

function sendCore(message) {
  if (!core || !core.stdin || core.stdin.destroyed || !core.stdin.writable) {
    throw new Error('Paper Reader core is not running.');
  }
  try {
    core.stdin.write(JSON.stringify(message) + '\n');
  } catch (error) {
    ignorePipeError(error);
    throw new Error('Paper Reader core is not running.');
  }
}

async function keyCrypto(op, value) {
  const available = await safeStorage.isAsyncEncryptionAvailable();
  const backend = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : '';
  if (!available || backend === 'basic_text') {
    const error = new Error('Secure key storage is unavailable on this computer.');
    error.code = 'SECURE_STORAGE_UNAVAILABLE';
    throw error;
  }
  if (op === 'encrypt') {
    const encrypted = await safeStorage.encryptStringAsync(String(value));
    return Buffer.from(encrypted).toString('base64');
  }
  const unlocked = await safeStorage.decryptStringAsync(Buffer.from(String(value), 'base64'));
  return unlocked && unlocked.result != null ? unlocked.result : unlocked;
}

function startCore() {
  const binary = coreBinary();
  if (!binary) {
    throw new Error('Build the Rust core with cargo build --manifest-path native/Cargo.toml');
  }
  core = spawn(binary, [], {
    cwd: runtimeRoot(),
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PAPER_READER_APP_ROOT: runtimeRoot(),
      PAPER_READER_USER_DATA: app.getPath('userData'),
      PAPER_READER_RESOURCES: runtimeRoot(),
    },
  });
  watchPipe(core.stdin);
  watchPipe(core.stdout);
  watchPipe(core.stderr);
  core.stdout.setEncoding('utf8');
  core.stdout.on('data', (chunk) => {
    coreBuffer += chunk;
    let newline = coreBuffer.indexOf('\n');
    while (newline !== -1) {
      const line = coreBuffer.slice(0, newline).trim();
      coreBuffer = coreBuffer.slice(newline + 1);
      if (line) {
        coreRestarts = 0;
        handleCoreLine(line);
      }
      newline = coreBuffer.indexOf('\n');
    }
  });
  core.stderr.setEncoding('utf8');
  core.stderr.on('data', (chunk) => {
    try {
      console.error('[core]', String(chunk).trimEnd());
    } catch (error) {
      ignorePipeError(error);
    }
  });
  core.on('error', (error) => {
    ignorePipeError(error);
  });
  core.on('exit', (code) => {
    core = null;
    coreBuffer = '';
    rejectPending(new Error('Paper Reader core exited (' + code + ')'));
    if (!coreStopping && BrowserWindow.getAllWindows().length > 0 && coreRestarts < 3) {
      coreRestarts += 1;
      try {
        startCore();
      } catch (error) {
        console.error(error);
      }
    }
  });
}

function handleCoreLine(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    console.error('[core]', error);
    return;
  }
  if (message && message.crypto) {
    keyCrypto(message.crypto, message.value)
      .then((value) => {
        sendCore({ id: message.id, cryptoResult: true, ok: true, value: value });
      })
      .catch((error) => {
        sendCore({
          id: message.id,
          cryptoResult: true,
          ok: false,
          error: error && error.message ? error.message : 'Secure key storage is unavailable on this computer.',
        });
      });
    return;
  }
  if (message && message.event) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(message.event, message.payload || {});
    }
    return;
  }
  const waiter = pending.get(message.id);
  if (!waiter) {
    return;
  }
  pending.delete(message.id);
  if (message.ok === false) {
    waiter.reject(new Error(message.error || 'Paper Reader core failed'));
    return;
  }
  waiter.resolve(message.result);
}

function invokeCore(method, params) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      if (!core && !coreStopping) {
        startCore();
      }
      sendCore({ id: id, method: method, params: params === undefined ? null : params });
    } catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    frame: false,
    backgroundColor: WINDOW_BACKGROUND,
    title: 'Paper Reader',
    icon: appIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    if (mainWindow) {
      mainWindow.show();
    }
  });

  const sendMaximized = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:maximize-change', mainWindow.isMaximized());
    }
  };

  mainWindow.on('maximize', sendMaximized);
  mainWindow.on('unmaximize', sendMaximized);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function windowFromEvent(event) {
  return BrowserWindow.fromWebContents(event.sender);
}

ipcMain.handle('window:minimize', (event) => {
  windowFromEvent(event)?.minimize();
});

ipcMain.handle('window:toggle-maximize', (event) => {
  const win = windowFromEvent(event);
  if (!win) {
    return false;
  }
  if (win.isMaximized()) {
    win.unmaximize();
  } else {
    win.maximize();
  }
  return win.isMaximized();
});

ipcMain.handle('window:close', (event) => {
  windowFromEvent(event)?.close();
});

ipcMain.handle('window:is-maximized', (event) => {
  return Boolean(windowFromEvent(event)?.isMaximized());
});

ipcMain.handle('clipboard:write', (_event, text) => {
  clipboard.writeText(String(text || ''));
  return clipboard.readText() === String(text || '');
});

ipcMain.handle('tts:catalog', () => invokeCore('tts:catalog'));
ipcMain.handle('tts:status', () => invokeCore('tts:status'));
ipcMain.handle('tts:setup', () => invokeCore('tts:setup'));
ipcMain.handle('tts:install', (_event, engine) => invokeCore('tts:install', engine));
ipcMain.handle('tts:synthesize', (_event, payload) => invokeCore('tts:synthesize', payload || {}));
ipcMain.handle('annotations:load', () => invokeCore('annotations:load'));
ipcMain.handle('annotations:save', (_event, payload) => invokeCore('annotations:save', payload));
ipcMain.handle('annotations:export', () => invokeCore('annotations:export'));
ipcMain.handle('library:list', () => invokeCore('library:list'));
ipcMain.handle('library:import-arxiv', (_event, rawId) => invokeCore('library:import-arxiv', rawId));
ipcMain.handle('library:read-tts-text', (_event, id) => invokeCore('library:read-tts-text', id));
ipcMain.handle('library:read-tts-headings', (_event, id) => invokeCore('library:read-tts-headings', id));
ipcMain.handle('speech:status', (_event, payload) => invokeCore('speech:status', payload || {}));
ipcMain.handle('speech:load-audio', (_event, payload) => invokeCore('speech:load-audio', payload || {}));
ipcMain.handle('speech:save-chunk', (_event, payload) => invokeCore('speech:save-chunk', payload || {}));
ipcMain.handle('speech:load-position', (_event, paperId) => invokeCore('speech:load-position', paperId));
ipcMain.handle('speech:save-position', (_event, payload) => invokeCore('speech:save-position', payload || {}));
ipcMain.handle('providers:status', () => invokeCore('providers:status'));
ipcMain.handle('providers:catalog', () => invokeCore('providers:catalog'));
ipcMain.handle('providers:save', (_event, payload) => invokeCore('providers:save', payload || {}));
ipcMain.handle('chat:ask', (_event, payload) => invokeCore('chat:ask', payload || {}));
ipcMain.handle('links:preview', (_event, url) => invokeCore('links:preview', url));

ipcMain.handle('library:read-pdf', async (_event, id) => {
  const result = await invokeCore('library:read-pdf', id);
  const bytes = Buffer.from(String((result && result.bytesBase64) || ''), 'base64');
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
});

function toBase64(data) {
  if (!data) {
    return '';
  }
  if (Buffer.isBuffer(data)) {
    return data.toString('base64');
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString('base64');
  }
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64');
  }
  if (Array.isArray(data)) {
    return Buffer.from(data).toString('base64');
  }
  return '';
}

ipcMain.handle('library:import-bytes', (_event, payload) => {
  return invokeCore('library:import-bytes', {
    name: payload && payload.name,
    dataBase64: toBase64(payload && payload.data),
  });
});

ipcMain.handle('library:import-pdfs', async (event) => {
  const win = windowFromEvent(event);
  const result = await dialog.showOpenDialog(win || undefined, {
    title: 'Import PDF',
    buttonLabel: 'Import',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });

  if (result.canceled || !result.filePaths.length) {
    return { canceled: true, papers: await invokeCore('library:list'), imported: [], errors: [] };
  }

  const imported = [];
  const errors = [];
  for (const filePath of result.filePaths) {
    try {
      imported.push(await invokeCore('library:import-path', filePath));
    } catch (error) {
      errors.push({
        name: path.basename(filePath),
        message: error && error.message ? error.message : 'Import failed.',
      });
    }
  }

  return {
    canceled: false,
    papers: await invokeCore('library:list'),
    imported,
    errors,
  };
});

app.whenReady().then(() => {
  applyAppIcon();
  watchPipe(process.stdout);
  watchPipe(process.stderr);
  startCore();
  createWindow();

  app.on('activate', () => {
    if (!core) {
      coreStopping = false;
      coreRestarts = 0;
      try {
        startCore();
      } catch (error) {
        console.error(error);
      }
    }
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  coreStopping = true;
});

app.on('window-all-closed', () => {
  coreStopping = true;
  if (core) {
    try {
      core.kill();
    } catch (error) {
      ignorePipeError(error);
    }
    core = null;
  }
  rejectPending(new Error('Paper Reader core is not running.'));
  if (process.platform !== 'darwin') {
    app.quit();
  } else {
    coreStopping = false;
  }
});
