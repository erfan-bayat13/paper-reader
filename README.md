# Paper Reader

Desktop reader for academic PDFs. The page stays large, the library stays out of the way, and read-aloud lives in the right sidebar.

## Run

```bash
npm install
npm run tts:setup
npm start
```

`npm run tts:setup` creates a local Python environment and downloads the Kokoro voice models. It works on Linux, Mac, and Windows. Speech keys and chat keys stay in the app's local data folder and are never committed.

## Desktop build

```bash
npm run dist
```

That command builds the current computer: an AppImage on Linux, a disk image on Mac, or an installer on Windows. The project also defines the other targets:

```bash
npm run dist:linux
npm run dist:mac
npm run dist:win
```

A Mac build has to run on a Mac, and a Windows build is meant to run on Windows. Signed Mac and Windows installers are not produced by a Linux build. Local speech in a packaged app uses the same Python environment from `npm run tts:setup`, or `PAPER_READER_PYTHON` if that interpreter lives somewhere else. Kokoro models are copied into the build when they are already downloaded.

## Reading

- Drop a PDF on the left rail, or open one from the library.
- Paste an arXiv link or id to open the PDF. arXiv HTML is used only as cleaner read-aloud text and is never shown.
- Choose PDF text or arXiv text for speech.
- Play, pause, and skip back 15 seconds from the controls at the bottom of the page.
- Kokoro highlights each word from phoneme timings. ElevenLabs can do the same when its timestamp response is available. OpenAI speech and a custom speech URL usually cannot return word timings, so those highlights are estimated.
- The speech panel can stay on local voices or use your own ElevenLabs, OpenAI, or other speech key.
- Ask the paper with your own OpenAI key, a local model, or another chat URL.

## Later, out of scope

A future iPad reader, styled like Notability and limited to academic papers, with simple upload and text to speech, is a later direction. It is out of scope for this desktop app.
