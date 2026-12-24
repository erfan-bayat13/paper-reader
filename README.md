# Paper Reader

Desktop reader for academic PDFs. The PDF stays on screen. Read-aloud lives in the right sidebar.

![Paper Reader with the sample paper open](docs/screenshots/reader.png)

Open a paper, keep the page large, and listen from the sidebar. Local Kokoro speech works after setup. Cloud speech and paper chat are optional. API keys stay in Settings.

## Install and run

You need:

- Git
- Node.js 22.12 or newer
- Python 3.12, because speech setup cannot install `kokoro-onnx` on Python 3.14
- A current Rust toolchain from [rustup](https://rustup.rs)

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

### Keys

Put API keys in Settings. The reader never asks for a key.

![Settings with chat and speech API key fields](docs/screenshots/settings.png)

Speech keys and chat keys stay on this computer. Settings hides them while you type, never shows a saved key in full, and stores them encrypted with the operating system keychain through Electron `safeStorage`. Gradium keys use the same Settings field and encryption as the other speech keys.

## Reading

- Drop a PDF on the left rail, or open one from the library.
- Paste an arXiv link or id to open the PDF. arXiv HTML is used only as cleaner read-aloud text and is never shown.
- Choose PDF text or arXiv text for speech.
- **Generate audio** prepares speech for the open paper. Playback starts after the first sentence.
- Read-aloud speaks the title, then the abstract. Author names, affiliations, emails, and other front matter are not read. Appendix sections, references, bibliography, and acknowledgements are not read aloud.
- Section headings are spoken separately from the following sentence, with a short pause before and after. Kokoro, Phonon, ElevenLabs, Gradium, OpenAI, and a custom endpoint that accepts speed also read the heading at a slower pace. Pocket TTS keeps the heading pause and the normal pace.
- Play or pause with the round control at the bottom of the page. Pause holds until resume, and resume continues from the same place. Skip back or forward 15 seconds from the same bar. Double-click a word to jump read-aloud to that word.
- Generated audio is saved on this computer with the speech settings used to make it. Opening the same paper again with those same settings plays the saved audio. Playback speed can change without generating the paper again.
- The place where read-aloud stopped is saved for each paper. Closing the app and coming back later continues from that place.
- The right sidebar holds compact read-aloud settings: speaker or voice, pace when the engine can change speaking rate, and playback speed.
- Kokoro highlights each word from phoneme timings. ElevenLabs and Gradium can do the same when their timestamp responses are available. OpenAI speech and a custom speech URL usually cannot return word timings, so those highlights are estimated.
- If Kokoro, Phonon, or Pocket TTS is not installed, the sidebar shows **Install** for that voice.
- Ask the paper in the conversation thread. Chat can use OpenAI, Anthropic, a local model, or a custom endpoint. Keys and endpoints live in Settings.

## Desktop build

```bash
npm run dist
```

That command builds the Rust core and the speech planner, then packages the current computer: an AppImage on Linux, a disk image on Mac, or an installer on Windows.

```bash
npm run dist:linux
npm run dist:mac
npm run dist:win
```

A Mac build has to run on a Mac, and a Windows build is meant to run on Windows. The Mac disk image is unsigned, so macOS may warn before it opens. An earlier Mac disk image of this app was about 455 MB. The packaged Mac app includes the Kokoro models, the ONNX Runtime library, and the espeak-ng library and data, so Kokoro read-aloud from that download does not need Python. A source checkout still uses `npm run tts:setup` for those libraries. Pocket TTS still runs in the local Python environment.

The disk image is not stored in this repository. After a Mac build, it can be attached to a GitHub Release. See [CHANGELOG.md](CHANGELOG.md) for version 0.1.0.

## License

MIT. See [LICENSE](LICENSE).
