'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');

const WINDOW_BACKGROUND = '#f5f5f7';

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {import('child_process').ChildProcessWithoutNullStreams | null} */
let ttsWorker = null;
let ttsBuffer = '';
let ttsNextId = 1;
/** @type {Map<number, {resolve: Function, reject: Function}>} */
const ttsPending = new Map();

function pythonPath() {
  const venv = path.join(__dirname, '.venv', 'bin', 'python');
  if (fs.existsSync(venv)) {
    return venv;
  }
  return 'python3';
}

function rejectAllTts(error) {
  for (const pending of ttsPending.values()) {
    pending.reject(error);
  }
  ttsPending.clear();
}

function ensureTtsWorker() {
  if (ttsWorker && !ttsWorker.killed) {
    return ttsWorker;
  }
  const worker = spawn(pythonPath(), [path.join(__dirname, 'tts', 'engine.py')], {
    cwd: __dirname,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PAPER_READER_TTS_MODELS: path.join(__dirname, 'models'),
      PYTHONUNBUFFERED: '1',
    },
  });
  ttsBuffer = '';
  worker.stdout.setEncoding('utf8');
  worker.stdout.on('data', (chunk) => {
    ttsBuffer += chunk;
    let newline = ttsBuffer.indexOf('\n');
    while (newline !== -1) {
      const line = ttsBuffer.slice(0, newline).trim();
      ttsBuffer = ttsBuffer.slice(newline + 1);
      if (line) {
        try {
          const message = JSON.parse(line);
          const pending = ttsPending.get(message.id);
          if (pending) {
            ttsPending.delete(message.id);
            pending.resolve(message);
          }
        } catch (error) {
          rejectAllTts(error);
        }
      }
      newline = ttsBuffer.indexOf('\n');
    }
  });
  worker.stderr.setEncoding('utf8');
  worker.stderr.on('data', (chunk) => {
    console.error('[tts]', chunk.trimEnd());
  });
  worker.on('exit', (code) => {
    if (ttsWorker === worker) {
      ttsWorker = null;
    }
    rejectAllTts(new Error(`TTS worker exited (${code})`));
  });
  ttsWorker = worker;
  return worker;
}

function ttsRequest(payload) {
  const worker = ensureTtsWorker();
  const id = ttsNextId++;
  return new Promise((resolve, reject) => {
    ttsPending.set(id, { resolve, reject });
    worker.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    frame: false,
    backgroundColor: WINDOW_BACKGROUND,
    title: 'Paper Reader',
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

ipcMain.handle('tts:status', async () => {
  try {
    return await ttsRequest({ cmd: 'status' });
  } catch (error) {
    return {
      ok: false,
      error: error && error.message ? error.message : 'TTS status failed',
      engines: [
        {
          id: 'kokoro',
          label: 'Kokoro',
          available: false,
          reason: 'TTS worker is unavailable',
          voices: ['af_heart'],
        },
      ],
      defaultEngine: 'kokoro',
      defaultVoice: 'af_heart',
    };
  }
});

ipcMain.handle('tts:synthesize', async (_event, payload) => {
  const body = payload && typeof payload === 'object' ? payload : {};
  try {
    return await ttsRequest({
      cmd: 'synthesize',
      text: String(body.text || ''),
      engine: String(body.engine || 'kokoro'),
      voice: String(body.voice || 'af_heart'),
      speed: Number(body.speed) || 1,
    });
  } catch (error) {
    return {
      ok: false,
      error: error && error.message ? error.message : 'Synthesis failed',
    };
  }
});

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (ttsWorker) {
    ttsWorker.kill();
    ttsWorker = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
