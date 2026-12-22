#!/usr/bin/env node
'use strict';

const path = require('path');
const { collectAnnotations, writeExport } = require('../lib/export-annotations');

const rootDir = path.resolve(__dirname, '..');
const outDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(rootDir, 'exports');

const extraDataFiles = [process.env.PAPER_READER_ANNOTATIONS].filter(Boolean);

const payload = collectAnnotations({ rootDir, extraDataFiles });
const written = writeExport(payload, outDir);

process.stdout.write(
  [
    'Wrote ' + written.mdPath,
    'Wrote ' + written.jsonPath,
    'Notes: ' + payload.notes.length,
    'Highlights: ' + payload.highlights.length,
    '',
  ].join('\n')
);
