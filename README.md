# Paper Reader

**Listen to a research paper while you read the original PDF.** Keep the figures, equations and footnotes in view. Double-click a word to start reading there, or hover over a citation to see the reference without losing your place.

Paper Reader is free and open source. Local voices run on your computer after a one-time download. You can read and listen without an account or API key.

![Paper Reader showing the included sample PDF, floating player, voice controls and notes](docs/screenshots/native-reader.png)

## Try the native Rust preview

Build from source with Git and a current stable [Rust toolchain](https://rustup.rs/). The first build downloads dependencies and may take a few minutes.

```sh
git clone https://github.com/erfan-bayat13/paper-reader.git
cd paper-reader
cargo run --release --manifest-path native/Cargo.toml --features desktop --bin paper-reader
```

Already have Node installed? `npm run start:rust` launches the same window.

1. Try the included sample, or open **Library** to import a PDF or an arXiv paper.
2. In **Listen**, select **Local → Phonon** and click **Download Phonon** if prompted. Phonon runs in Rust and needs no Python setup.
3. Click **Generate audio**. Use the floating player to pause, resume or skip 15 seconds in either direction.

For **Kokoro** or **Pocket TTS**, use Python 3.12. If your default Python is newer, run `python3.12 -m venv .venv` in the repository root before starting the reader. Choose the voice engine in **Listen** to install its dependencies.

## Read without losing your place

| To… | In the Rust window |
| --- | --- |
| Zoom into a figure | Pinch over the PDF or use **−** and **+**. Use **Fit width** to reset. Keyboard shortcuts are **Cmd/Ctrl** with **−**, **+** or **0**. |
| Follow the narration | Turn on **Follow audio** to keep the current word visible. Double-click a word to jump there. |
| Check a citation | Hover over an underlined citation. Open **Details** to search the bibliography, copy a reference or follow a link. |
| Keep a note | Write under **Listen → Notes** or drag over text to highlight it. |
| Ask a question | Configure a local or hosted chat provider in **Settings**, then open **Ask** next to the page. |

### How reading works

The page stays in its original layout. For arXiv imports, the reader can use matching HTML text for narration. You can also choose **PDF text**. The speech planner joins words split across lines, pauses after headings and reads common inline expressions such as `x ∈ ℝ`.

Word tracking is approximate. Scans need a text layer, and complex equations or unusual column layouts can still confuse extraction. Citation previews match numbered and author–year citations to the paper’s bibliography. Some references may be missed or grouped incorrectly.

### Local data and network access

- The native library and audio cache live under `.paper-reader-rust-data/` by default. Set `PAPER_READER_USER_DATA` to choose another folder. Keep this directory private.
- Model downloads and arXiv imports require a connection. Citation previews use the PDF itself. Following a link opens the source or a Google Scholar search in your browser.
- Hosted speech and chat are optional. When used, they send narration text or questions and paper excerpts to the selected provider. Saved provider credentials use the system keychain with a local key file fallback.

## Development

Run the native tests from the repository root.

```sh
cargo test --manifest-path native/Cargo.toml --features desktop
```

When reporting a reading issue, include your OS, voice engine, page number and a public paper link if available. A short example of what you heard and what you expected helps reproduce extraction errors.

<details>
<summary>Run or package the original Electron app</summary>

The Electron app has its own library and settings. It requires Node.js 22.12+, Python 3.12 and Rust.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130
npm install
npm run tts:setup
npm start
```

Run `npm run dist` on the target platform to package Electron as a Linux AppImage, macOS disk image or Windows installer. macOS builds are unsigned. The native Rust preview uses the Cargo command above.

</details>

[Changelog](CHANGELOG.md) · [MIT license](LICENSE)
