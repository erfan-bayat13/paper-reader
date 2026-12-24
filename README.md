# Paper Reader

Desktop reader for academic PDFs. The PDF stays on screen. Read-aloud lives in the right sidebar.

## Install and run

You need Git, Node.js 22.12 or newer, Python 3.12, and a current Rust toolchain from [rustup](https://rustup.rs). Speech setup needs Python 3.12 because Python 3.14 cannot install `kokoro-onnx`.

```bash
git clone https://github.com/erfan-bayat13/paper-reader.git
cd paper-reader
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130
npm install
npm run tts:setup
npm start
```

The first `npm start` compiles the Rust core and the speech planner. That compile can take a few minutes. Later starts reuse the build unless those sources change.

The Electron window is still the current desktop app. A separate Rust window is also available:

```bash
npm run start:rust
```

That command builds `paper-reader` and opens a native window. It draws the PDF with a Rust rasterizer and keeps the same sample paper, author skip, heading pauses, pause, saved audio, double-click jump, search, notes, highlights, citation details, zoom and page controls, Ask the paper, cloud speech providers, highlight comments, and explain. `npm start` still opens the Electron app. The Rust window stores Settings keys with the operating system keychain, and with a local key file when that keychain is unavailable.

`npm run tts:setup` creates a local Python 3.12 environment and downloads the Kokoro voice model. The speech sidebar can do the same setup, and it can install Kokoro, Phonon, or Pocket TTS when that local voice is missing.

Put API keys in Settings. Speech keys and chat keys stay on this computer. Settings hides them while you type, never shows a saved key in full, and stores them encrypted with the operating system keychain through Electron `safeStorage`. Gradium keys use the same Settings field and encryption as the other speech keys.

## Desktop build

```bash
npm run dist
```

That command builds the Rust core and the speech planner, then packages the current computer: an AppImage on Linux, a disk image on Mac, or an installer on Windows. The project also defines the other targets:

```bash
npm run dist:linux
npm run dist:mac
npm run dist:win
```

A Mac build has to run on a Mac, and a Windows build is meant to run on Windows. The Mac disk image produced here is unsigned, so macOS may warn before it opens. The packaged Mac app includes the Kokoro models, the ONNX Runtime library, and the espeak-ng library and data, so Kokoro read-aloud from that download does not need Python. A source checkout still uses `npm run tts:setup` for those libraries. Pocket TTS still runs in the local Python environment.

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

## License

MIT. See [LICENSE](LICENSE).
