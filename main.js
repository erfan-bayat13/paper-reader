'use strict';

const { app, BrowserWindow, ipcMain, dialog, safeStorage, clipboard, nativeImage } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');
const crypto = require('crypto');
const { FILE_NAME, createAnnotationStore } = require('./annotation-store');
const { collectAnnotations, writeExport } = require('./lib/export-annotations');
const { extractArxivText, extractArxivHeadings, parseArxivId } = require('./lib/arxiv-text');
const { stripTrailingSpeechText, stripTrailingHtml, stripFrontMatterHtml } = require('./lib/speech-skip');
const { headingPace } = require('./lib/speech-headings');
const speechCache = require('./lib/speech-cache');
const voices = require('./tts/voices');
const elevenlabs = require('./tts/elevenlabs');
const gradium = require('./tts/gradium');
const externalTts = require('./tts/external');
const { FILE_NAME: SECRETS_FILE, createSecretStore } = require('./lib/local-secrets');
const { estimateWordTimings, timingsFromAlignment, timingsFromWordSegments } = require('./lib/word-timings');
const { askPaper } = require('./lib/paper-chat');
const { catalog } = require('./lib/providers');
const { resolvePython, resolveModelsDir, resolveTtsWorker } = require('./lib/python-path');
const { hfEnv, inspectLocalSpeechAsync, installVoice, setupSpeech, speechPaths } = require('./lib/tts-setup');

const WINDOW_BACKGROUND = '#f3f4f7';
const PDF_EXTENSION = '.pdf';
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
/** @type {ReturnType<typeof createAnnotationStore> | null} */
let annotationStore = null;
/** @type {ReturnType<typeof createSecretStore> | null} */
let secretStore = null;

if (process.env.PAPER_READER_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.PAPER_READER_USER_DATA));
}

function getAnnotationStore() {
  if (!annotationStore) {
    annotationStore = createAnnotationStore(path.join(app.getPath('userData'), FILE_NAME));
  }
  return annotationStore;
}

function keyCrypto() {
  async function assertSecureStorage() {
    const available = await safeStorage.isAsyncEncryptionAvailable();
    const backend = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : '';
    if (!available || backend === 'basic_text') {
      const error = new Error('Secure key storage is unavailable on this computer.');
      error.code = 'SECURE_STORAGE_UNAVAILABLE';
      throw error;
    }
  }

  return {
    encrypt: async function (plain) {
      await assertSecureStorage();
      const encrypted = await safeStorage.encryptStringAsync(String(plain));
      return Buffer.from(encrypted).toString('base64');
    },
    decrypt: async function (encoded) {
      await assertSecureStorage();
      const unlocked = await safeStorage.decryptStringAsync(Buffer.from(String(encoded), 'base64'));
      return unlocked && unlocked.result != null ? unlocked.result : unlocked;
    },
  };
}

function getSecretStore() {
  if (!secretStore) {
    secretStore = createSecretStore(path.join(app.getPath('userData'), SECRETS_FILE), keyCrypto());
  }
  return secretStore;
}

function audioPayload(result, text, engine, timing, words) {
  const audio = result.audio;
  return {
    ok: true,
    engine: engine,
    voice: result.voice || '',
    mimeType: result.mimeType || 'audio/mpeg',
    audioBase64: Buffer.from(audio).toString('base64'),
    timing: timing,
    words: words || estimateWordTimings(text, result.duration || 0),
  };
}

function speechSlot(secrets, provider) {
  const slots = (secrets && secrets.tts && secrets.tts.providers) || {};
  return slots[provider] || {};
}

async function synthesizeExternal(body) {
  const secrets = await getSecretStore().load();
  const provider = String(body.provider || secrets.tts.provider || 'local');
  const slot = speechSlot(secrets, provider);
  const text = String(body.text || '');
  if (provider === 'elevenlabs') {
    const apiKey = slot.key || elevenlabs.readApiKey();
    const result = await elevenlabs.synthesizeSpeechWithTimestamps({
      text: text,
      apiKey: apiKey,
      baseUrl: slot.endpoint || elevenlabs.DEFAULT_BASE_URL,
      voiceId: body.voiceId || slot.voice || elevenlabs.DEFAULT_VOICE_ID,
      speed: headingAdjustedPace(body, 0.7, 1.2),
    });
    const aligned = timingsFromAlignment(text, result.alignment);
    return audioPayload(
      result,
      text,
      'elevenlabs',
      aligned.length ? 'native' : 'estimated',
      aligned.length ? aligned : estimateWordTimings(text, 0)
    );
  }
  if (provider === 'gradium') {
    const apiKey = slot.key || gradium.readApiKey();
    const result = await gradium.synthesizeSpeech({
      text: text,
      apiKey: apiKey,
      baseUrl: slot.endpoint || gradium.DEFAULT_BASE_URL,
      voiceId: body.voiceId || slot.voice || gradium.DEFAULT_VOICE_ID,
      pace: headingAdjustedPace(body, 0.5, 2),
    });
    const aligned = timingsFromWordSegments(text, result.words);
    return audioPayload(
      result,
      text,
      'gradium',
      aligned.length ? 'native' : 'estimated',
      aligned.length ? aligned : estimateWordTimings(text, result.duration || 0)
    );
  }
  if (provider === 'openai') {
    const result = await externalTts.synthesizeOpenAiSpeech({
      text: text,
      apiKey: slot.key,
      url: slot.endpoint,
      voice: body.voice || slot.voice || secrets.tts.customVoice || 'alloy',
      speed: headingAdjustedPace(body, 0.25, 4),
    });
    return audioPayload(result, text, 'openai', 'estimated', estimateWordTimings(text, 0));
  }
  if (provider === 'custom') {
    const result = await externalTts.synthesizeCustomSpeech({
      text: text,
      url: slot.endpoint,
      apiKey: slot.key,
      voice: body.voice || slot.voice || secrets.tts.customVoice,
      speed: headingAdjustedPace(body, 0.25, 4),
    });
    const words = Array.isArray(result.words) && result.words.length ? result.words : estimateWordTimings(text, 0);
    return audioPayload(result, text, 'custom', result.words && result.words.length ? 'native' : 'estimated', words);
  }
  return null;
}
/** @type {import('child_process').ChildProcessWithoutNullStreams | null} */
let ttsWorker = null;
let ttsBuffer = '';
let ttsNextId = 1;
/** @type {Map<number, {resolve: Function, reject: Function}>} */
const ttsPending = new Map();

function runtimeRoots() {
  return {
    appRoot: app.isPackaged ? path.dirname(app.getPath('exe')) : __dirname,
    resourcesPath: process.resourcesPath,
    userData: app.getPath('userData'),
    execDir: path.dirname(process.execPath),
    platform: process.platform,
    envPython: process.env.PAPER_READER_PYTHON,
    envModels: process.env.PAPER_READER_TTS_MODELS,
  };
}

function pythonPath() {
  return resolvePython(runtimeRoots());
}

function ttsWorkerPath() {
  return resolveTtsWorker({
    appRoot: __dirname,
    resourcesPath: app.isPackaged ? process.resourcesPath : '',
  });
}

function ttsModelsDir() {
  return resolveModelsDir(runtimeRoots());
}

function ttsSpeechRoot() {
  if (!app.isPackaged) return __dirname;
  const modelsDir = ttsModelsDir();
  if (path.basename(modelsDir) === 'models') return path.dirname(modelsDir);
  return app.getPath('userData');
}

function ttsSetupOptions(onProgress) {
  return {
    root: ttsSpeechRoot(),
    modelsDir: ttsModelsDir(),
    onProgress: onProgress,
  };
}

function sendTtsInstallProgress(progress) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('tts:install-progress', progress || {});
  }
}

function fallbackEngines(inspected) {
  const engines = (inspected && inspected.engines) || {};
  return [
    {
      id: 'kokoro',
      label: 'Kokoro',
      available: Boolean(engines.kokoro && engines.kokoro.available),
      default: true,
      timing: 'phoneme',
      pace: true,
      voices: voices.KOKORO_FALLBACK_VOICES,
      reason: (engines.kokoro && engines.kokoro.reason) || 'Kokoro model files are not installed',
    },
    {
      id: 'phonon',
      label: 'Phonon',
      available: Boolean(engines.phonon && engines.phonon.available),
      default: false,
      timing: 'estimated',
      voices: ['default'],
      pace: false,
      reason: (engines.phonon && engines.phonon.reason) || 'Phonon (ptts) is not installed',
    },
    {
      id: 'pocket',
      label: 'Pocket TTS',
      available: Boolean(engines.pocket && engines.pocket.available),
      default: false,
      timing: 'native-or-estimated',
      voices: voices.POCKET_VOICES,
      pace: false,
      reason: (engines.pocket && engines.pocket.reason) || 'Pocket TTS is not installed',
    },
  ];
}

async function localSpeechStatus(workerStatus) {
  const inspected = await inspectLocalSpeechAsync({
    root: ttsSpeechRoot(),
    modelsDir: ttsModelsDir(),
  });
  const engines = Array.isArray(workerStatus && workerStatus.engines) && workerStatus.engines.length
    ? workerStatus.engines.map((engine) => {
        const local = inspected.engines[engine.id];
        if (!local) return engine;
        return {
          ...engine,
          available: local.available,
          reason: local.available ? null : local.reason || engine.reason,
        };
      })
    : fallbackEngines(inspected);
  return {
    ok: true,
    defaultEngine: (workerStatus && workerStatus.defaultEngine) || 'kokoro',
    defaultVoice: (workerStatus && workerStatus.defaultVoice) || 'af_heart',
    setupReady: Boolean(inspected.setupReady),
    engines: engines,
  };
}

let ttsInstallBusy = false;

function stopTtsWorker() {
  if (!ttsWorker) return;
  const worker = ttsWorker;
  ttsWorker = null;
  try {
    worker.kill();
  } catch (_error) {
    /* already stopped */
  }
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
  const workerFile = ttsWorkerPath();
  const worker = spawn(pythonPath(), [workerFile], {
    cwd: path.dirname(path.dirname(workerFile)),
    stdio: ['pipe', 'pipe', 'pipe'],
    env: hfEnv(speechPaths({ root: ttsSpeechRoot(), modelsDir: ttsModelsDir() })),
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

function libraryDir() {
  return path.join(app.getPath('userData'), 'library');
}

function indexPath() {
  return path.join(libraryDir(), 'index.json');
}

function ensureLibraryDir() {
  fs.mkdirSync(libraryDir(), { recursive: true });
}

function isInsideLibrary(filePath) {
  const resolved = path.resolve(filePath);
  const root = path.resolve(libraryDir()) + path.sep;
  return resolved.startsWith(root);
}

function paperFilePath(id) {
  return path.join(libraryDir(), id + PDF_EXTENSION);
}

function readIndex() {
  ensureLibraryDir();
  try {
    const raw = fs.readFileSync(indexPath(), 'utf8');
    const parsed = JSON.parse(raw);
    const papers = Array.isArray(parsed && parsed.papers) ? parsed.papers : [];
    return papers.filter((paper) => paper && typeof paper.id === 'string' && typeof paper.title === 'string');
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

function writeIndex(papers) {
  ensureLibraryDir();
  const payload = JSON.stringify({ papers }, null, 2);
  const tempPath = indexPath() + '.tmp';
  fs.writeFileSync(tempPath, payload, 'utf8');
  fs.renameSync(tempPath, indexPath());
}

function titleFromName(name) {
  const base = path.basename(String(name || 'Untitled'), PDF_EXTENSION).trim();
  return base || 'Untitled';
}

function isPdfName(name) {
  return path.extname(String(name || '')).toLowerCase() === PDF_EXTENSION;
}

function isPdfBuffer(buffer) {
  if (!buffer || buffer.length < 5) {
    return false;
  }
  return Buffer.from(buffer.subarray(0, 5)).toString('latin1') === '%PDF-';
}

function toBuffer(data) {
  if (!data) {
    return Buffer.alloc(0);
  }
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  if (Array.isArray(data)) {
    return Buffer.from(data);
  }
  return Buffer.alloc(0);
}

function publicPaper(paper) {
  return {
    id: paper.id,
    title: paper.title,
    originalName: paper.originalName,
    importedAt: paper.importedAt,
    arxivId: paper.arxivId || '',
    hasArxivText: Boolean(paper.hasArxivText),
  };
}

function paperTextPath(id) {
  return path.join(libraryDir(), id + '.txt');
}

function paperHtmlPath(id) {
  return path.join(libraryDir(), id + '.html');
}

function headingAdjustedPace(body, min, max) {
  const pace = body && (body.pace != null ? body.pace : body.speed);
  if (!body || !body.heading) return pace;
  return headingPace(pace, min, max);
}

async function fetchBuffer(url) {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'PaperReader/0.1' },
  });
  if (!response.ok) {
    throw new Error('Could not fetch ' + url);
  }
  return Buffer.from(await response.arrayBuffer());
}

async function importArxivPaper(rawId) {
  const arxivId = parseArxivId(rawId);
  if (!arxivId) {
    throw new Error('Enter an arXiv id or URL.');
  }
  const pdfBuffer = await fetchBuffer('https://arxiv.org/pdf/' + arxivId + '.pdf');
  const paper = importPdfBuffer(arxivId.replace('/', '-') + '.pdf', pdfBuffer);
  let hasArxivText = false;
  try {
    const htmlBuffer = await fetchBuffer('https://arxiv.org/html/' + arxivId);
    const html = htmlBuffer.toString('utf8');
    const text = extractArxivText(html);
    if (text.length > 40) {
      fs.writeFileSync(paperTextPath(paper.id), text, 'utf8');
      fs.writeFileSync(paperHtmlPath(paper.id), html, 'utf8');
      hasArxivText = true;
    }
  } catch (_error) {
    hasArxivText = false;
  }
  const papers = readIndex();
  const stored = papers.find((entry) => entry.id === paper.id);
  if (stored) {
    stored.arxivId = arxivId;
    stored.hasArxivText = hasArxivText;
    stored.title = stored.title && stored.title !== arxivId.replace('/', '-') ? stored.title : arxivId;
    writeIndex(papers);
    return publicPaper(stored);
  }
  return paper;
}

function importPdfBuffer(originalName, buffer) {
  if (!isPdfName(originalName)) {
    throw new Error('Only PDF files can be imported.');
  }
  if (!isPdfBuffer(buffer)) {
    throw new Error('The selected file is not a valid PDF.');
  }

  ensureLibraryDir();
  const paper = {
    id: crypto.randomUUID(),
    title: titleFromName(originalName),
    originalName: path.basename(originalName),
    importedAt: new Date().toISOString(),
  };
  const destination = paperFilePath(paper.id);
  if (!isInsideLibrary(destination)) {
    throw new Error('Could not store the imported PDF.');
  }
  fs.writeFileSync(destination, buffer);

  const papers = readIndex();
  papers.push(paper);
  writeIndex(papers);
  return publicPaper(paper);
}

function importPdfFromPath(filePath) {
  const resolved = path.resolve(filePath);
  if (!isPdfName(resolved)) {
    throw new Error('Only PDF files can be imported.');
  }
  const buffer = fs.readFileSync(resolved);
  return importPdfBuffer(path.basename(resolved), buffer);
}

function findPaper(id) {
  if (typeof id !== 'string' || !id) {
    return null;
  }
  return readIndex().find((paper) => paper.id === id) || null;
}

async function readPaperBytes(id) {
  const paper = findPaper(id);
  if (!paper) {
    throw new Error('Paper not found.');
  }
  const filePath = paperFilePath(paper.id);
  if (!isInsideLibrary(filePath)) {
    throw new Error('Paper file is missing.');
  }
  try {
    return await fs.promises.readFile(filePath);
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new Error('Paper file is missing.');
    }
    throw error;
  }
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

ipcMain.handle('tts:catalog', () => {
  return {
    backends: voices.BACKENDS,
    voices: voices.listVoices(),
    elevenLabsConfigured: elevenlabs.isConfigured(),
    gradiumConfigured: gradium.isConfigured(),
    pocketVoices: voices.POCKET_VOICES,
    kokoroVoices: voices.KOKORO_FALLBACK_VOICES,
  };
});

ipcMain.handle('tts:status', async () => {
  return await localSpeechStatus(null);
});

ipcMain.handle('tts:setup', async () => {
  if (ttsInstallBusy) {
    return { ok: false, error: 'Speech setup is already running.' };
  }
  ttsInstallBusy = true;
  try {
    sendTtsInstallProgress({ message: 'Setting up local speech…' });
    await setupSpeech(ttsSetupOptions(sendTtsInstallProgress));
    stopTtsWorker();
    return await localSpeechStatus(null);
  } catch (error) {
    return {
      ok: false,
      error: error && error.message ? error.message : 'Speech setup failed',
    };
  } finally {
    ttsInstallBusy = false;
  }
});

ipcMain.handle('tts:install', async (_event, engine) => {
  if (ttsInstallBusy) {
    return { ok: false, error: 'A voice install is already running.' };
  }
  ttsInstallBusy = true;
  try {
    sendTtsInstallProgress({ message: 'Installing voice…' });
    await installVoice(engine, ttsSetupOptions(sendTtsInstallProgress));
    stopTtsWorker();
    return await localSpeechStatus(null);
  } catch (error) {
    return {
      ok: false,
      error: error && error.message ? error.message : 'Voice install failed',
    };
  } finally {
    ttsInstallBusy = false;
  }
});

ipcMain.handle('annotations:load', () => {
  return getAnnotationStore().load();
});

ipcMain.handle('annotations:save', (_event, payload) => {
  return getAnnotationStore().save(payload);
});

ipcMain.handle('annotations:export', () => {
  const record = getAnnotationStore().load();
  const payload = collectAnnotations({
    rootDir: __dirname,
    record,
  });
  const written = writeExport(payload, path.join(app.getPath('userData'), 'exports'));
  return {
    ok: true,
    mdPath: written.mdPath,
    jsonPath: written.jsonPath,
    notes: payload.notes.length,
    highlights: payload.highlights.length,
  };
});

ipcMain.handle('library:list', () => {
  return readIndex().map(publicPaper);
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
    return { canceled: true, papers: readIndex().map(publicPaper), imported: [], errors: [] };
  }

  const imported = [];
  const errors = [];
  for (const filePath of result.filePaths) {
    try {
      imported.push(importPdfFromPath(filePath));
    } catch (error) {
      errors.push({
        name: path.basename(filePath),
        message: error && error.message ? error.message : 'Import failed.',
      });
    }
  }

  return {
    canceled: false,
    papers: readIndex().map(publicPaper),
    imported,
    errors,
  };
});

ipcMain.handle('library:import-bytes', (_event, payload) => {
  const name = payload && payload.name;
  const buffer = toBuffer(payload && payload.data);
  return importPdfBuffer(name, buffer);
});

ipcMain.handle('library:read-pdf', async (_event, id) => {
  const bytes = await readPaperBytes(id);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
});

ipcMain.handle('library:import-arxiv', async (_event, rawId) => {
  return importArxivPaper(rawId);
});

ipcMain.handle('speech:status', (_event, payload) => {
  const body = payload && typeof payload === 'object' ? payload : {};
  return speechCache.savedAudioStatus(app.getPath('userData'), body.paperId, body.settings);
});

ipcMain.handle('speech:load-audio', (_event, payload) => {
  const body = payload && typeof payload === 'object' ? payload : {};
  return speechCache.loadAudio(app.getPath('userData'), body.paperId, body.settings);
});

ipcMain.handle('speech:save-chunk', (_event, payload) => {
  return speechCache.saveChunk(app.getPath('userData'), payload);
});

ipcMain.handle('speech:load-position', (_event, paperId) => {
  return speechCache.loadPosition(app.getPath('userData'), paperId);
});

ipcMain.handle('speech:save-position', (_event, payload) => {
  return speechCache.savePosition(app.getPath('userData'), payload);
});

ipcMain.handle('library:read-tts-text', (_event, id) => {
  const paper = findPaper(id);
  if (!paper || !paper.hasArxivText) {
    return '';
  }
  const textPath = paperTextPath(paper.id);
  if (!isInsideLibrary(textPath) || !fs.existsSync(textPath)) {
    return '';
  }
  return stripTrailingSpeechText(fs.readFileSync(textPath, 'utf8'));
});

async function arxivHtmlForPaper(paper) {
  if (!paper) return '';
  const htmlPath = paperHtmlPath(paper.id);
  if (isInsideLibrary(htmlPath) && fs.existsSync(htmlPath)) {
    return fs.readFileSync(htmlPath, 'utf8');
  }
  if (!paper.arxivId) return '';
  try {
    const htmlBuffer = await fetchBuffer('https://arxiv.org/html/' + paper.arxivId);
    const html = htmlBuffer.toString('utf8');
    if (html.length > 40 && isInsideLibrary(htmlPath)) {
      fs.writeFileSync(htmlPath, html, 'utf8');
    }
    return html;
  } catch (_error) {
    return '';
  }
}

ipcMain.handle('library:read-tts-headings', async (_event, id) => {
  const paper = findPaper(id);
  if (!paper || !(paper.hasArxivText || paper.arxivId)) {
    return [];
  }
  const html = await arxivHtmlForPaper(paper);
  if (!html) return [];
  return extractArxivHeadings(stripFrontMatterHtml(stripTrailingHtml(html)));
});

ipcMain.handle('providers:status', async () => {
  return getSecretStore().publicStatus();
});

ipcMain.handle('providers:catalog', () => {
  return catalog();
});

ipcMain.handle('providers:save', async (_event, payload) => {
  return getSecretStore().save(payload);
});

function clipSummary(text, max) {
  const source = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (source.length <= max) return source;
  return source.slice(0, max).replace(/\s+\S*$/, '') + '…';
}

function summarizeHtml(html, url) {
  const source = String(html || '');
  const titleMatch = source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const descMatch =
    source.match(/<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']+)["'][^>]*>/i) ||
    source.match(/<meta\b[^>]*content=["']([^"']+)["'][^>]*name=["']description["'][^>]*>/i) ||
    source.match(/<meta\b[^>]*property=["']og:description["'][^>]*content=["']([^"']+)["'][^>]*>/i);
  const abstractMatch =
    source.match(/<blockquote\b[^>]*class=["'][^"']*abstract[^"']*["'][^>]*>([\s\S]*?)<\/blockquote>/i) ||
    source.match(/<div\b[^>]*class=["'][^"']*abstract[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  function strip(value) {
    return String(value || '')
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/\s+/g, ' ')
      .trim();
  }
  const title = strip(titleMatch ? titleMatch[1] : '');
  const summary = clipSummary(strip((abstractMatch && abstractMatch[1]) || (descMatch && descMatch[1]) || ''), 280);
  if (!title && !summary) {
    return { ok: false, error: 'No summary could be formed from the page.', url: url };
  }
  return { ok: true, url: url, title: title, summary: summary };
}

ipcMain.handle('clipboard:write', (_event, text) => {
  clipboard.writeText(String(text || ''));
  return clipboard.readText() === String(text || '');
});

ipcMain.handle('links:preview', async (_event, rawUrl) => {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch (_error) {
    return { ok: false, error: 'That link could not be read.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only web links can be summarized.' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(parsed.href, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'PaperReader/0.1', Accept: 'text/html,application/xhtml+xml' },
    });
    if (!response.ok) {
      return { ok: false, error: 'The linked page could not be opened.' };
    }
    const html = String(await response.text()).slice(0, 200000);
    return summarizeHtml(html, parsed.href);
  } catch (_error) {
    return { ok: false, error: 'The linked page could not be opened.' };
  } finally {
    clearTimeout(timer);
  }
});

ipcMain.handle('chat:ask', async (_event, payload) => {
  const body = payload && typeof payload === 'object' ? payload : {};
  const secrets = await getSecretStore().load();
  const provider = secrets.chat.provider;
  const slot = (secrets.chat.providers && secrets.chat.providers[provider]) || {};
  try {
    const answer = await askPaper({
      question: body.question,
      paperText: body.paperText,
      history: body.history,
      provider: provider,
      apiKey: slot.key,
      endpoint: slot.endpoint,
      model: slot.model,
    });
    return { ok: true, answer: answer };
  } catch (error) {
    return {
      ok: false,
      error: error && error.message ? error.message : 'Chat failed',
    };
  }
});

ipcMain.handle('tts:synthesize', async (_event, payload) => {
  const body = payload && typeof payload === 'object' ? payload : {};
  const secrets = await getSecretStore().load();
  const provider = String(body.provider || secrets.tts.provider || 'local');
  if (provider !== 'local') {
    try {
      return await synthesizeExternal({ ...body, provider: provider });
    } catch (error) {
      return {
        ok: false,
        error: error && error.message ? error.message : 'External speech failed',
      };
    }
  }
  const selected = body.voiceId ? voices.getVoice(body.voiceId) : null;
  if (selected && selected.backend === 'elevenlabs') {
    try {
      const result = await elevenlabs.synthesizeSpeech({
        text: body.text,
        voiceId: selected.voiceId,
        speed: headingAdjustedPace(body, 0.7, 1.2),
      });
      return {
        mimeType: result.mimeType,
        audio: result.audio,
      };
    } catch (error) {
      return {
        ok: false,
        error: error && error.message ? error.message : 'ElevenLabs speech failed',
      };
    }
  }
  try {
    return await ttsRequest({
      cmd: 'synthesize',
      text: String(body.text || ''),
      engine: String(body.engine || 'kokoro'),
      voice: String(body.voice || 'af_heart'),
      speed: Number(body.speed) || 1,
      heading: Boolean(body.heading),
    });
  } catch (error) {
    return {
      ok: false,
      error: error && error.message ? error.message : 'Synthesis failed',
    };
  }
});

app.whenReady().then(() => {
  applyAppIcon();
  getAnnotationStore();
  ensureLibraryDir();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  stopTtsWorker();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
