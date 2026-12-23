'use strict';

const fs = require('fs');
const path = require('path');

const STORE_VERSION = 1;
const FILE_NAME = 'annotations.json';
const MAX_NOTE_LENGTH = 20000;
const MAX_HIGHLIGHT_TEXT = 8000;
const MAX_ID_LENGTH = 80;
const MAX_PAPER_ID_LENGTH = 200;
const MAX_ITEMS = 5000;
const MAX_EXPLANATION_TEXT = 20000;

function emptyState() {
  return {
    version: STORE_VERSION,
    notes: [],
    highlights: [],
    comments: [],
    explanations: [],
  };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asString(value, maxLength) {
  if (typeof value !== 'string') {
    return '';
  }
  return value.slice(0, maxLength);
}

function asId(value) {
  const id = asString(value, MAX_ID_LENGTH).trim();
  return id || '';
}

function asPaperId(value) {
  const paperId = asString(value, MAX_PAPER_ID_LENGTH).trim();
  return paperId || 'default';
}

function asIsoDate(value) {
  if (typeof value !== 'string' || !value) {
    return new Date().toISOString();
  }
  const time = Date.parse(value);
  if (Number.isNaN(time)) {
    return new Date().toISOString();
  }
  return new Date(time).toISOString();
}

function asOffset(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  const offset = Math.trunc(value);
  if (offset < 0) {
    return null;
  }
  return offset;
}

function normalizeNote(raw) {
  if (!isPlainObject(raw)) {
    return null;
  }
  const id = asId(raw.id);
  const body = asString(raw.body, MAX_NOTE_LENGTH).trim();
  if (!id || !body) {
    return null;
  }
  const createdAt = asIsoDate(raw.createdAt);
  return {
    id,
    paperId: asPaperId(raw.paperId),
    body,
    createdAt,
    updatedAt: asIsoDate(raw.updatedAt || createdAt),
  };
}

function normalizeHighlight(raw) {
  if (!isPlainObject(raw)) {
    return null;
  }
  const id = asId(raw.id);
  const text = asString(raw.text, MAX_HIGHLIGHT_TEXT).trim();
  if (!id || !text) {
    return null;
  }
  const start = asOffset(raw.start);
  const end = asOffset(raw.end);
  const highlight = {
    id,
    paperId: asPaperId(raw.paperId),
    text,
    color: asString(raw.color, 32).trim() || 'yellow',
    createdAt: asIsoDate(raw.createdAt),
  };
  if (start !== null && end !== null && end > start) {
    highlight.start = start;
    highlight.end = end;
  }
  return highlight;
}

function normalizeComment(raw) {
  if (!isPlainObject(raw)) {
    return null;
  }
  const id = asId(raw.id);
  const highlightId = asId(raw.highlightId);
  const body = asString(raw.body, MAX_NOTE_LENGTH).trim();
  if (!id || !highlightId || !body) {
    return null;
  }
  return {
    id,
    highlightId,
    paperId: asPaperId(raw.paperId),
    body,
    createdAt: asIsoDate(raw.createdAt),
  };
}

function normalizeExplanation(raw) {
  if (!isPlainObject(raw)) {
    return null;
  }
  const id = asId(raw.id);
  const source = asString(raw.source, MAX_HIGHLIGHT_TEXT).trim();
  const question = asString(raw.question, MAX_NOTE_LENGTH).trim();
  if (!id || (!source && !question)) {
    return null;
  }
  return {
    id,
    paperId: asPaperId(raw.paperId),
    source: source || question,
    question: question || source,
    answer: asString(raw.answer, MAX_EXPLANATION_TEXT).trim(),
    createdAt: asIsoDate(raw.createdAt),
  };
}

function uniqueById(items) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    if (seen.has(item.id)) {
      continue;
    }
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

function normalizeState(raw) {
  const state = emptyState();
  if (!isPlainObject(raw)) {
    return state;
  }

  const notes = Array.isArray(raw.notes) ? raw.notes : [];
  const highlights = Array.isArray(raw.highlights) ? raw.highlights : [];
  const comments = Array.isArray(raw.comments) ? raw.comments : [];
  const explanations = Array.isArray(raw.explanations) ? raw.explanations : [];

  state.notes = uniqueById(notes.map(normalizeNote).filter(Boolean)).slice(0, MAX_ITEMS);
  state.highlights = uniqueById(highlights.map(normalizeHighlight).filter(Boolean)).slice(
    0,
    MAX_ITEMS
  );
  state.comments = uniqueById(comments.map(normalizeComment).filter(Boolean)).slice(0, MAX_ITEMS);
  state.explanations = uniqueById(explanations.map(normalizeExplanation).filter(Boolean)).slice(
    0,
    MAX_ITEMS
  );
  return state;
}

function createAnnotationStore(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    throw new Error('Annotation store requires a file path');
  }

  const resolvedPath = path.resolve(filePath);

  function load() {
    try {
      const raw = fs.readFileSync(resolvedPath, 'utf8');
      return normalizeState(JSON.parse(raw));
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        return emptyState();
      }
      return emptyState();
    }
  }

  function save(raw) {
    const state = normalizeState(raw);
    const directory = path.dirname(resolvedPath);
    fs.mkdirSync(directory, { recursive: true });
    const tempPath = resolvedPath + '.tmp';
    fs.writeFileSync(tempPath, JSON.stringify(state, null, 2) + '\n', 'utf8');
    fs.renameSync(tempPath, resolvedPath);
    return state;
  }

  return {
    filePath: resolvedPath,
    fileName: FILE_NAME,
    load,
    save,
    emptyState,
    normalizeState,
  };
}

module.exports = {
  FILE_NAME,
  STORE_VERSION,
  createAnnotationStore,
  emptyState,
  normalizeState,
};
