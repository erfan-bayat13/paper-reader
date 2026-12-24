'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { venvPython } = require('./python-path');

const KOKORO_MODEL = 'kokoro-v1.0.onnx';
const KOKORO_MODEL_FALLBACKS = ['kokoro-v1.0.onnx', 'kokoro-v1.0.fp16.onnx', 'kokoro-v1.0.int8.onnx'];
const KOKORO_VOICES = 'voices-v1.0.bin';
const KOKORO_BASE = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1';
const GET_PIP_URL = 'https://bootstrap.pypa.io/get-pip.py';
const LOCAL_ENGINES = ['kokoro', 'phonon', 'pocket'];

function emit(onProgress, message, percent) {
  if (typeof onProgress === 'function') {
    onProgress({
      message: message || '',
      percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : null,
    });
  }
}

function fileReady(filePath) {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
  } catch (_error) {
    return false;
  }
}

function speechPaths(options) {
  const opts = options || {};
  const root = path.resolve(opts.root || process.cwd());
  const modelsDir = path.resolve(opts.modelsDir || path.join(root, 'models'));
  return {
    root: root,
    modelsDir: modelsDir,
    requirements: path.join(root, 'tts', 'requirements.txt'),
    kokoroModel: resolveKokoroModel(modelsDir),
    kokoroVoices: path.join(modelsDir, KOKORO_VOICES),
    hfHome: path.join(modelsDir, 'hf'),
    phononMarker: path.join(modelsDir, 'phonon', '.ready'),
    pocketMarker: path.join(modelsDir, 'pocket', '.ready'),
  };
}

function hfEnv(paths) {
  return {
    ...process.env,
    HF_HOME: paths.hfHome,
    HUGGINGFACE_HUB_CACHE: path.join(paths.hfHome, 'hub'),
    PAPER_READER_TTS_MODELS: paths.modelsDir,
    PYTHONUNBUFFERED: '1',
  };
}

function findSystemPython() {
  const tries = process.platform === 'win32'
    ? [['py', ['-3']], ['python', []], ['python3', []]]
    : [['python3', []], ['python', []]];
  for (const [command, prefix] of tries) {
    const result = spawnSync(command, prefix.concat(['-c', 'import sys; print(sys.executable)']), {
      encoding: 'utf8',
    });
    if (result.status === 0 && result.stdout.trim()) {
      return { command, prefix, executable: result.stdout.trim() };
    }
  }
  throw new Error('Python 3 is required to set up local speech.');
}

function runCaptured(command, args, options) {
  const opts = options || {};
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: opts.env || process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const take = (chunk, stream) => {
      const text = String(chunk);
      if (stream === 'err') stderr += text;
      else stdout += text;
      if (typeof opts.onLine === 'function') {
        text.split(/\r?\n/).forEach((line) => {
          const trimmed = line.trim();
          if (trimmed) opts.onLine(trimmed);
        });
      }
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => take(chunk, 'out'));
    child.stderr.on('data', (chunk) => take(chunk, 'err'));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      const detail = (stderr || stdout).trim().split(/\r?\n/).filter(Boolean).slice(-8).join(' ');
      reject(new Error(detail || command + ' ' + args.join(' ') + ' failed'));
    });
  });
}

function pythonCanImport(python, moduleName, env) {
  if (!python) return false;
  const result = spawnSync(python, ['-c', 'import ' + moduleName], {
    encoding: 'utf8',
    env: env || process.env,
  });
  return result.status === 0;
}

function pythonCanImportAsync(python, moduleName, env) {
  if (!python) return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = spawn(python, ['-c', 'import ' + moduleName], {
      env: env || process.env,
      stdio: 'ignore',
    });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

function pythonHasPip(python, env) {
  if (!python) return false;
  const result = spawnSync(python, ['-m', 'pip', '--version'], {
    encoding: 'utf8',
    env: env || process.env,
  });
  return result.status === 0;
}

async function download(url, dest, onProgress, label) {
  if (fileReady(dest)) return;
  const name = label || path.basename(dest);
  emit(onProgress, 'Downloading ' + name + '…', 0);
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) {
    throw new Error('Download failed: ' + url + ' (' + response.status + ')');
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const partial = dest + '.part';
  const total = Number(response.headers.get('content-length')) || 0;
  const chunks = [];
  let received = 0;
  try {
    if (!response.body) {
      chunks.push(Buffer.from(await response.arrayBuffer()));
    } else {
      for await (const chunk of response.body) {
        const buffer = Buffer.from(chunk);
        chunks.push(buffer);
        received += buffer.length;
        if (total > 0) {
          const percent = Math.round((received / total) * 100);
          emit(onProgress, 'Downloading ' + name + '… ' + percent + '%', percent);
        }
      }
    }
    const buffer = Buffer.concat(chunks);
    if (!buffer.length) {
      throw new Error('Download failed: ' + name + ' was empty');
    }
    fs.writeFileSync(partial, buffer);
    fs.renameSync(partial, dest);
  } catch (error) {
    try {
      fs.unlinkSync(partial);
    } catch (_unlinkError) {
      /* ignore */
    }
    throw error;
  }
}

async function ensurePip(python, paths, onProgress) {
  if (pythonHasPip(python, hfEnv(paths))) return;
  emit(onProgress, 'Installing pip into the speech environment…');
  const getPip = path.join(paths.root, '.venv', 'get-pip.py');
  await download(GET_PIP_URL, getPip, onProgress, 'pip');
  await runCaptured(python, [getPip], { cwd: paths.root, env: hfEnv(paths) });
  try {
    fs.unlinkSync(getPip);
  } catch (_error) {
    /* ignore */
  }
  if (!pythonHasPip(python, hfEnv(paths))) {
    throw new Error('Could not install pip into ' + path.join(paths.root, '.venv'));
  }
}

async function ensureVenv(paths, onProgress) {
  let python = venvPython(paths.root);
  if (python && pythonHasPip(python, hfEnv(paths))) {
    return python;
  }
  const system = findSystemPython();
  const venvDir = path.join(paths.root, '.venv');
  if (!python) {
    emit(onProgress, 'Creating the local speech environment…');
    const created = spawnSync(system.command, system.prefix.concat(['-m', 'venv', venvDir]), {
      cwd: paths.root,
      encoding: 'utf8',
    });
    python = venvPython(paths.root);
    if (!python) {
      const withoutPip = spawnSync(
        system.command,
        system.prefix.concat(['-m', 'venv', '--without-pip', venvDir]),
        { cwd: paths.root, encoding: 'utf8' }
      );
      python = venvPython(paths.root);
      if (!python) {
        const detail = [created.stderr, created.stdout, withoutPip.stderr, withoutPip.stdout]
          .filter(Boolean)
          .join(' ')
          .trim();
        throw new Error(
          'Could not create a virtual environment at ' + venvDir + (detail ? '. ' + detail : '')
        );
      }
    }
  }
  await ensurePip(python, paths, onProgress);
  return python;
}

function pipProgressLine(line) {
  if (/^Collecting |^Downloading |^Installing |^Using cached |Successfully installed/i.test(line)) {
    return line.length > 90 ? line.slice(0, 87) + '…' : line;
  }
  return '';
}

async function pipInstall(python, paths, args, onProgress, label) {
  emit(onProgress, label || 'Installing speech packages…');
  await runCaptured(python, ['-m', 'pip', 'install'].concat(args), {
    cwd: paths.root,
    env: hfEnv(paths),
    onLine: (line) => {
      const message = pipProgressLine(line);
      if (message) emit(onProgress, message);
    },
  });
}

function writeMarker(markerPath) {
  fs.mkdirSync(path.dirname(markerPath), { recursive: true });
  fs.writeFileSync(markerPath, 'ready\n', 'utf8');
}

function resolveKokoroModel(modelsDir) {
  const dir = path.resolve(modelsDir || 'models');
  for (const name of KOKORO_MODEL_FALLBACKS) {
    const candidate = path.join(dir, name);
    if (fileReady(candidate)) return candidate;
  }
  return path.join(dir, KOKORO_MODEL);
}

function kokoroModelsReady(paths) {
  return fileReady(paths.kokoroModel) && fileReady(paths.kokoroVoices);
}

let inspectCache = null;
let inspectCacheKey = '';
let inspectInflight = null;

function fileStamp(filePath) {
  try {
    const stat = fs.statSync(filePath);
    return String(stat.size) + ':' + String(stat.mtimeMs);
  } catch (_error) {
    return '0';
  }
}

function inspectCacheId(paths, python) {
  return [
    paths.root,
    paths.modelsDir,
    python,
    fileStamp(paths.kokoroModel),
    fileStamp(paths.kokoroVoices),
    fileStamp(paths.phononMarker),
    fileStamp(paths.pocketMarker),
  ].join('\0');
}

function speechInspection(paths, python, kokoroPackage, phononPackage, pocketPackage) {
  const kokoroReady = kokoroModelsReady(paths) && kokoroPackage;
  const phononReady = phononPackage && fileReady(paths.phononMarker);
  const pocketReady = pocketPackage && fileReady(paths.pocketMarker);
  return {
    paths: paths,
    python: python,
    setupReady: kokoroReady,
    engines: {
      kokoro: {
        id: 'kokoro',
        available: kokoroReady,
        reason: kokoroReady
          ? null
          : !kokoroModelsReady(paths)
            ? 'Kokoro model files are not installed'
            : 'Kokoro is not installed',
      },
      phonon: {
        id: 'phonon',
        available: phononReady,
        reason: phononReady ? null : 'Phonon (ptts) is not installed',
      },
      pocket: {
        id: 'pocket',
        available: pocketReady,
        reason: pocketReady ? null : 'Pocket TTS is not installed',
      },
    },
  };
}

function rememberInspection(paths, python, inspected) {
  inspectCache = inspected;
  inspectCacheKey = inspectCacheId(paths, python);
  inspectInflight = null;
  return inspected;
}

function clearSpeechInspection() {
  inspectCache = null;
  inspectCacheKey = '';
  inspectInflight = null;
}

function inspectLocalSpeech(options) {
  const paths = speechPaths(options);
  const python = venvPython(paths.root) || (options && options.python) || '';
  const key = inspectCacheId(paths, python);
  if (inspectCache && inspectCacheKey === key) {
    return inspectCache;
  }
  const env = hfEnv(paths);
  const kokoroPackage = pythonCanImport(python, 'kokoro_onnx', env);
  const phononPackage = pythonCanImport(python, 'ptts', env);
  const pocketPackage =
    pythonCanImport(python, 'pocket_tts_timestamped', env) || pythonCanImport(python, 'pocket_tts', env);
  return rememberInspection(
    paths,
    python,
    speechInspection(paths, python, kokoroPackage, phononPackage, pocketPackage)
  );
}

async function inspectLocalSpeechAsync(options) {
  const paths = speechPaths(options);
  const python = venvPython(paths.root) || (options && options.python) || '';
  const key = inspectCacheId(paths, python);
  if (inspectCache && inspectCacheKey === key) {
    return inspectCache;
  }
  if (inspectInflight && inspectInflight.key === key) {
    return inspectInflight.promise;
  }
  const env = hfEnv(paths);
  const promise = Promise.all([
    pythonCanImportAsync(python, 'kokoro_onnx', env),
    pythonCanImportAsync(python, 'ptts', env),
    pythonCanImportAsync(python, 'pocket_tts_timestamped', env),
    pythonCanImportAsync(python, 'pocket_tts', env),
  ]).then(([kokoroPackage, phononPackage, pocketTimestamped, pocketPackage]) => {
    return rememberInspection(
      paths,
      python,
      speechInspection(paths, python, kokoroPackage, phononPackage, pocketTimestamped || pocketPackage)
    );
  });
  inspectInflight = { key: key, promise: promise };
  return promise;
}

async function setupSpeech(options) {
  const onProgress = options && options.onProgress;
  const paths = speechPaths(options);
  clearSpeechInspection();
  const python = await ensureVenv(paths, onProgress);
  await pipInstall(
    python,
    paths,
    ['-r', paths.requirements],
    onProgress,
    'Installing Kokoro speech packages…'
  );
  fs.mkdirSync(paths.modelsDir, { recursive: true });
  const preferredModel = path.join(paths.modelsDir, KOKORO_MODEL);
  await download(KOKORO_BASE + '/' + KOKORO_MODEL, preferredModel, onProgress, KOKORO_MODEL);
  await download(KOKORO_BASE + '/' + KOKORO_VOICES, paths.kokoroVoices, onProgress, KOKORO_VOICES);
  if (!pythonCanImport(python, 'kokoro_onnx', hfEnv(paths))) {
    throw new Error('Kokoro packages installed, but kokoro_onnx still cannot be imported.');
  }
  emit(onProgress, 'Local speech is ready', 100);
  return inspectLocalSpeech({ root: paths.root, modelsDir: paths.modelsDir });
}

async function prefetchPhonon(python, paths, onProgress) {
  emit(onProgress, 'Downloading the Phonon model…');
  fs.mkdirSync(path.join(paths.modelsDir, 'phonon'), { recursive: true });
  const script = [
    'import os',
    'from pathlib import Path',
    'import ptts',
    'model_dir = Path(os.environ["PAPER_READER_TTS_MODELS"]) / "phonon"',
    'model_dir.mkdir(parents=True, exist_ok=True)',
    'tts = None',
    'errors = []',
    'for candidate in (str(model_dir), None):',
    '    try:',
    '        tts = ptts.TTS(candidate, lang="en") if candidate else ptts.TTS(lang="en")',
    '        break',
    '    except Exception as error:',
    '        errors.append(str(error))',
    'if tts is None:',
    '    raise RuntimeError("; ".join(errors) or "Phonon model download failed")',
    'print("phonon-ready", getattr(tts, "sample_rate", 24000))',
  ].join('\n');
  await runCaptured(python, ['-c', script], {
    cwd: paths.root,
    env: hfEnv(paths),
    onLine: (line) => emit(onProgress, line.length > 90 ? line.slice(0, 87) + '…' : line),
  });
  writeMarker(paths.phononMarker);
}

async function prefetchPocket(python, paths, onProgress) {
  emit(onProgress, 'Downloading the Pocket TTS model…');
  fs.mkdirSync(path.join(paths.modelsDir, 'pocket'), { recursive: true });
  const script = [
    'from pocket_tts import TTSModel',
    'model = TTSModel.load_model()',
    'print("pocket-ready", getattr(model, "sample_rate", 24000))',
  ].join('\n');
  await runCaptured(python, ['-c', script], {
    cwd: paths.root,
    env: hfEnv(paths),
    onLine: (line) => emit(onProgress, line.length > 90 ? line.slice(0, 87) + '…' : line),
  });
  writeMarker(paths.pocketMarker);
}

async function installVoice(engine, options) {
  const id = String(engine || '').toLowerCase();
  if (!LOCAL_ENGINES.includes(id)) {
    throw new Error('Unknown local voice: ' + engine);
  }
  clearSpeechInspection();
  const onProgress = options && options.onProgress;
  const paths = speechPaths(options);
  if (id === 'kokoro') {
    return setupSpeech(options);
  }
  const python = await ensureVenv(paths, onProgress);
  if (id === 'phonon') {
    await pipInstall(python, paths, ['ptts'], onProgress, 'Installing Phonon…');
    if (!pythonCanImport(python, 'ptts', hfEnv(paths))) {
      throw new Error('Phonon installed, but ptts still cannot be imported.');
    }
    await prefetchPhonon(python, paths, onProgress);
  } else {
    const args = ['pocket-tts', 'tokenizers>=0.20,<1'];
    if (process.platform === 'linux') {
      args.push('--extra-index-url', 'https://download.pytorch.org/whl/cpu');
    }
    await pipInstall(python, paths, args, onProgress, 'Installing Pocket TTS…');
    if (
      !pythonCanImport(python, 'pocket_tts', hfEnv(paths)) &&
      !pythonCanImport(python, 'pocket_tts_timestamped', hfEnv(paths))
    ) {
      throw new Error('Pocket TTS installed, but pocket_tts still cannot be imported.');
    }
    await prefetchPocket(python, paths, onProgress);
  }
  emit(onProgress, (id === 'phonon' ? 'Phonon' : 'Pocket TTS') + ' is ready', 100);
  return inspectLocalSpeech({ root: paths.root, modelsDir: paths.modelsDir });
}

module.exports = {
  LOCAL_ENGINES,
  speechPaths,
  hfEnv,
  inspectLocalSpeech,
  inspectLocalSpeechAsync,
  clearSpeechInspection,
  setupSpeech,
  installVoice,
  findSystemPython,
};
