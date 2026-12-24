# Paper Reader

Desktop reader for academic PDFs. The page stays large, the library stays out of the way, and read-aloud lives in the right sidebar.

The application core is Rust. Author skip, heading detection, sentence planning, highlight timing, read-aloud playback decisions, paper search matching, citation field extraction, saved-audio keys, and formula copy also run in Rust. Kokoro and Phonon synthesis run in that core with the same models and the same audio. The core loads Kokoro when it starts, so the first sentence does not wait for that load. Pocket TTS still runs in the Python worker. Electron remains the desktop shell. The reader window still uses the existing HTML and CSS. PDF.js still draws the page.

## Run

```bash
npm install
npm run tts:setup
npm start
```

`npm start` builds the release Rust core and the speech planner, then opens the window. Rust, Cargo, the `wasm32-unknown-unknown` target, and `wasm-bindgen` 0.2.130 are required for that build.

`npm run tts:setup` creates a local Python environment and downloads the full-precision Kokoro voice model. It works on Linux, Mac, and Windows. The speech sidebar can do the same setup, and it can install Kokoro, Phonon, or Pocket TTS when that local voice is missing. Speech keys and chat keys stay on this computer. Settings hides them while you type, never shows a saved key in full, and stores them encrypted with the operating system keychain through Electron `safeStorage`. Enter them in Settings, not in the reader. Gradium keys use the same Settings field and encryption as the other speech keys.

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

A Mac build has to run on a Mac, and a Windows build is meant to run on Windows. Signed Mac and Windows installers are not produced by a Linux build. Kokoro still uses the ONNX Runtime and espeak-ng libraries from the Python environment created by `npm run tts:setup`, or `PAPER_READER_PYTHON` if that interpreter lives somewhere else. Pocket TTS still runs in that environment. Kokoro models are copied into the build when they are already downloaded.

## Reading

- Drop a PDF on the left rail, or open one from the library.
- Paste an arXiv link or id to open the PDF. arXiv HTML is used only as cleaner read-aloud text and is never shown.
- Choose PDF text or arXiv text for speech.
- Generate audio in the speech sidebar runs the selected speech model and prepares audio for the open paper. Playback starts after the first sentence while the rest of the paper body is prepared. The paper title is spoken, then read-aloud jumps to the abstract. Author names, affiliations, emails, and other front matter between the title and the abstract are not read. Appendix sections, references, bibliography, and acknowledgements are not read aloud. Section headings are spoken separately from the following sentence, with a short pause before and after. Kokoro, Phonon, ElevenLabs, Gradium, OpenAI, and a custom endpoint that accepts speed also read the heading at a slower pace. Pocket TTS has no speaking-rate control, so it keeps the heading pause and the normal pace. While it runs, the sidebar shows Generating audio. Then play or pause with the round control at the bottom of the page. Pause holds until resume, and resume continues from the same place. Skip back or forward 15 seconds from the same bar. Double-click a word to jump read-aloud to that word.
- Generated audio is saved on this computer with the speech settings used to make it: engine, voice, pace, provider, and speech source, plus playback speed. Opening the same paper again with those same settings plays the saved audio and does not generate it again. If the voice, engine, pace, provider, or speech source changes, the earlier recording is not reused. Saved audio for the new settings is used when it exists; otherwise Generate audio makes and saves a new recording. Playback speed can change without generating the paper again.
- The place where read-aloud stopped is saved for each paper. Closing the app and coming back later, including the next day, continues from that place. Changing speech settings keeps that place, and playback continues from it in the new audio when that is possible.
- The right sidebar holds compact read-aloud settings: speaker or voice, pace when the engine can change speaking rate, and playback speed. Those choices stay after reload and apply to the next playback.
- Kokoro highlights each word from phoneme timings. ElevenLabs and Gradium can do the same when their timestamp responses are available. OpenAI speech and a custom speech URL usually cannot return word timings, so those highlights are estimated.
- The speech panel can stay on local voices or use ElevenLabs, Gradium, OpenAI, or a custom speech endpoint. Keys and endpoints live in Settings.
- If Kokoro, Phonon, or Pocket TTS is not installed, the sidebar shows Install for that voice. Generate audio points to Install when the selected local voice is missing. Set up speech prepares the local Python environment and Kokoro models in the same folders as `npm run tts:setup`.
- Ask the paper in the conversation thread. Chat can use OpenAI, Anthropic, a local model, or a custom endpoint. Keys and endpoints live in Settings.

## Later, out of scope

A future iPad reader, styled like Notability and limited to academic papers, with simple upload and text to speech, is a later direction. It is out of scope for this desktop app.
