# Changelog

## 0.2.0 — 2026-12-30

The first native Rust release. Build from source and choose Phonon for a local voice with no Python setup. The original Electron app remains available with its own library and settings.

- Read the original PDF with pinch zoom, word tracking and a floating player. Double-click a word to start there.
- Preview citations on hover, search the bibliography and keep notes next to the voice controls.
- Download missing voices from Listen. Kokoro continues past section headings, and the reader handles wrapped words and common inline math more reliably.
- Compare local speech engines and sample PDF processing with the [reproducible benchmarks](docs/benchmarks.md).

## 0.1.0 — 2026-12-24

First public release of Paper Reader.

### Reader

- Desktop reader for academic PDFs. The PDF stays on screen.
- Sample paper: Sparse Retrieval for Scientific Papers.
- Library, search, zoom, highlights, notes, comments, and citation details.
- Paper chat in the right sidebar. Chat and speech keys live in Settings.

### Read-aloud

- Local Kokoro, Phonon, and Pocket TTS, plus ElevenLabs, Gradium, OpenAI, or a custom speech endpoint.
- The title is spoken, then the abstract. Author front matter, appendix sections, references, bibliography, and acknowledgements are skipped.
- Section headings are spoken separately from the following sentence.
- Generated audio and the resume position are saved on this computer.

### Install

- Source install on Linux, Mac, and Windows with Node.js 22.12 or newer, Python 3.12, and a current Rust toolchain.
- MIT license.

### Mac download

- A Mac disk image has to be built on a Mac with `npm run dist:mac`.
- The earlier Mac disk image was about 455 MB and unsigned. macOS may warn before it opens.
- The disk image is not stored in this repository. Attach the Mac-built `.dmg` to the GitHub Release.
