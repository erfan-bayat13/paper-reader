'use strict';

/**
 * Collect notes and highlights from Paper Reader sources and format an export.
 * Used by the CLI and by the isolated Electron copy.
 */

const fs = require('fs');
const path = require('path');

const EMPTY_NOTE_TITLES = new Set(['no notes yet']);
const EMPTY_NOTE_COPY = new Set(['notes you add while reading will appear here.']);

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function textOf(value) {
  return String(value == null ? '' : value).trim();
}

function normalizeNote(note, index) {
  if (note == null) return null;
  if (typeof note === 'string') {
    const text = textOf(note);
    return text ? { id: 'note-' + (index + 1), text } : null;
  }
  const text = textOf(note.text || note.body || note.content || note.note);
  if (!text) return null;
  const item = {
    id: textOf(note.id) || 'note-' + (index + 1),
    text,
  };
  if (note.paperId) item.paperId = textOf(note.paperId);
  if (note.paperTitle) item.paperTitle = textOf(note.paperTitle);
  if (note.page != null && note.page !== '') item.page = note.page;
  if (note.createdAt) item.createdAt = textOf(note.createdAt);
  if (note.updatedAt) item.updatedAt = textOf(note.updatedAt);
  if (note.source) item.source = textOf(note.source);
  return item;
}

function normalizeHighlight(highlight, index) {
  if (highlight == null) return null;
  if (typeof highlight === 'string') {
    const text = textOf(highlight);
    return text ? { id: 'highlight-' + (index + 1), text } : null;
  }
  const text = textOf(
    highlight.text || highlight.quote || highlight.content || highlight.excerpt
  );
  if (!text) return null;
  const item = {
    id: textOf(highlight.id) || 'highlight-' + (index + 1),
    text,
  };
  if (highlight.paperId) item.paperId = textOf(highlight.paperId);
  if (highlight.paperTitle) item.paperTitle = textOf(highlight.paperTitle);
  if (highlight.page != null && highlight.page !== '') item.page = highlight.page;
  if (highlight.color) item.color = textOf(highlight.color);
  if (highlight.note) item.note = textOf(highlight.note);
  if (highlight.createdAt) item.createdAt = textOf(highlight.createdAt);
  if (highlight.start != null && highlight.start !== '') item.start = highlight.start;
  if (highlight.end != null && highlight.end !== '') item.end = highlight.end;
  if (highlight.source) item.source = textOf(highlight.source);
  return item;
}

function uniqueById(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const key = item.id + '\n' + item.text;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function attachHighlightComments(record, highlights) {
  if (!record || !Array.isArray(record.comments)) return highlights;
  const byId = new Map(highlights.map((item) => [item.id, item]));
  for (const comment of record.comments) {
    if (!comment || !comment.highlightId) continue;
    const highlight = byId.get(String(comment.highlightId));
    const body = textOf(comment.body || comment.text || comment.note);
    if (highlight && body && !highlight.note) highlight.note = body;
  }
  return highlights;
}

function readJsonIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  if (!raw.trim()) return null;
  return JSON.parse(raw);
}

function collectFromRecord(record, source) {
  const notes = [];
  const highlights = [];
  if (!record || typeof record !== 'object') {
    return { notes, highlights, paper: null, source };
  }

  asArray(record.notes).forEach((note, index) => {
    const item = normalizeNote(note, index);
    if (item) notes.push(item);
  });
  asArray(record.highlights).forEach((highlight, index) => {
    const item = normalizeHighlight(highlight, index);
    if (item) highlights.push(item);
  });
  attachHighlightComments(record, highlights);

  return {
    notes,
    highlights,
    paper: record.paper || record.openPaper || null,
    source,
  };
}

function extractNotesFromDomHtml(html) {
  const notes = [];
  if (!html) return notes;

  const itemPattern =
    /<(?:li|article|div)[^>]*(?:class|data-note)[^>]*(?:note-item|notes-panel-item|data-note)[^>]*>([\s\S]*?)<\/(?:li|article|div)>/gi;
  let match;
  let index = 0;
  while ((match = itemPattern.exec(html))) {
    const text = match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const item = normalizeNote(text, index);
    if (item) {
      notes.push(item);
      index += 1;
    }
  }

  const emptyTitle = /notes-panel-empty-title[^>]*>([^<]+)/i.exec(html);
  if (emptyTitle && EMPTY_NOTE_TITLES.has(emptyTitle[1].trim().toLowerCase())) {
    return [];
  }

  return notes;
}

function extractHighlightsFromDomHtml(html) {
  const highlights = [];
  if (!html) return highlights;
  const markPattern =
    /<(?:mark|span)[^>]*(?:highlight|data-highlight)[^>]*>([\s\S]*?)<\/(?:mark|span)>/gi;
  let match;
  let index = 0;
  while ((match = markPattern.exec(html))) {
    const text = match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const item = normalizeHighlight(text, index);
    if (item) {
      highlights.push(item);
      index += 1;
    }
  }
  return highlights;
}

function readRendererSnapshot(rootDir) {
  const notesJs = path.join(rootDir, 'renderer', 'notes-panel.js');
  const pdfJs = path.join(rootDir, 'renderer', 'pdf-viewer.js');
  const notesSource = fs.existsSync(notesJs) ? fs.readFileSync(notesJs, 'utf8') : '';
  const pdfSource = fs.existsSync(pdfJs) ? fs.readFileSync(pdfJs, 'utf8') : '';

  return {
    notesPanelIsPlaceholder:
      notesSource.includes('No notes yet') &&
      notesSource.includes('Notes you add while reading will appear here.'),
    pdfViewerIsPlaceholder:
      pdfSource.includes('No paper open') &&
      pdfSource.includes('Choose a paper from the library to read it here.'),
    notesSourceMentionsHighlights: /highlight/i.test(notesSource),
    pdfSourceMentionsHighlights: /highlight/i.test(pdfSource),
  };
}

function collectAnnotations(options) {
  const rootDir = options.rootDir;
  const sources = [];
  const notes = [];
  const highlights = [];
  let paper = options.paper || null;

  const dataFiles = [];
  if (options.dataFile) dataFiles.push(options.dataFile);
  dataFiles.push(path.join(rootDir, 'data', 'annotations.json'));
  if (Array.isArray(options.extraDataFiles)) {
    dataFiles.push(...options.extraDataFiles);
  }

  const seenFiles = new Set();
  for (const dataFile of dataFiles) {
    if (!dataFile || seenFiles.has(dataFile)) continue;
    seenFiles.add(dataFile);
    const dataRecord = readJsonIfExists(dataFile);
    if (!dataRecord) continue;
    const collected = collectFromRecord(dataRecord, dataFile);
    notes.push(...collected.notes);
    highlights.push(...collected.highlights);
    paper = paper || collected.paper;
    sources.push(dataFile);
  }

  if (options.record) {
    const collected = collectFromRecord(options.record, 'memory');
    notes.push(...collected.notes);
    highlights.push(...collected.highlights);
    paper = paper || collected.paper;
    sources.push('memory');
  }

  if (options.domHtml) {
    notes.push(...extractNotesFromDomHtml(options.domHtml));
    highlights.push(...extractHighlightsFromDomHtml(options.domHtml));
    sources.push('dom');
  }

  const snapshot = readRendererSnapshot(rootDir);
  sources.push(path.join(rootDir, 'renderer', 'notes-panel.js'));
  sources.push(path.join(rootDir, 'renderer', 'pdf-viewer.js'));

  return {
    version: 1,
    exportedAt: options.exportedAt || new Date().toISOString(),
    app: 'Paper Reader',
    paper,
    notes: uniqueById(notes),
    highlights: uniqueById(highlights),
    sources,
    snapshot,
  };
}

function formatMarkdown(payload) {
  const lines = [];
  lines.push('# Paper Reader notes and highlights');
  lines.push('');
  lines.push('Exported: ' + payload.exportedAt);
  lines.push('');
  if (payload.paper) {
    const title =
      typeof payload.paper === 'string'
        ? payload.paper
        : payload.paper.title || payload.paper.name || payload.paper.id || 'Open paper';
    lines.push('Paper: ' + title);
  } else {
    lines.push('Paper: none open');
  }
  lines.push('');
  lines.push('## Notes');
  lines.push('');
  if (!payload.notes.length) {
    lines.push('No notes.');
  } else {
    payload.notes.forEach((note, index) => {
      const loc = [];
      if (note.paperTitle) loc.push(note.paperTitle);
      if (note.page != null) loc.push('p. ' + note.page);
      lines.push((index + 1) + '. ' + note.text + (loc.length ? ' (' + loc.join(', ') + ')' : ''));
    });
  }
  lines.push('');
  lines.push('## Highlights');
  lines.push('');
  if (!payload.highlights.length) {
    lines.push('No highlights.');
  } else {
    payload.highlights.forEach((highlight, index) => {
      const loc = [];
      if (highlight.paperTitle) loc.push(highlight.paperTitle);
      if (highlight.page != null) loc.push('p. ' + highlight.page);
      if (highlight.color) loc.push(highlight.color);
      const suffix = loc.length ? ' (' + loc.join(', ') + ')' : '';
      lines.push((index + 1) + '. ' + highlight.text + suffix);
      if (highlight.note) lines.push('   Note: ' + highlight.note);
    });
  }
  lines.push('');
  return lines.join('\n');
}

function writeExport(payload, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, 'notes-and-highlights.json');
  const mdPath = path.join(outDir, 'notes-and-highlights.md');
  const jsonPayload = {
    version: payload.version,
    exportedAt: payload.exportedAt,
    app: payload.app,
    paper: payload.paper,
    notes: payload.notes,
    highlights: payload.highlights,
  };
  fs.writeFileSync(jsonPath, JSON.stringify(jsonPayload, null, 2) + '\n', 'utf8');
  fs.writeFileSync(mdPath, formatMarkdown(payload), 'utf8');
  return { jsonPath, mdPath, jsonPayload };
}

module.exports = {
  collectAnnotations,
  formatMarkdown,
  writeExport,
  normalizeNote,
  normalizeHighlight,
  EMPTY_NOTE_COPY,
};
