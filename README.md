# Paper Reader

**Listen to a paper while you study its figures.**

Open a PDF or paste an arXiv link. Paper Reader narrates the text locally and highlights each word on the page. Zoom in on a plot without losing your place, then double-click a sentence to hear it again.

[Run the Rust app](#get-started) · [Source release](https://github.com/erfan-bayat13/paper-reader/releases/tag/v0.2.0-rust) · [Voice benchmarks](#how-fast-is-it) · [Privacy](#local-data-and-network-access)

![Paper Reader with the original PDF on the left, a floating player and voice controls above private notes](docs/screenshots/native-reader.png)

## Try it on your next paper

- **Take a detour.** Scroll to a plot while narration continues. Turn on **Follow audio** to return to the spoken passage.
- **Check a citation in place.** Hover over an underlined reference to see what the authors cited. Search the bibliography in **Details**.
- **Keep a question beside the page.** Highlight a claim, jot down a note under **Listen**, or use **Ask** with a local or hosted model.

## How fast is it?

On an **M2 MacBook Air with 8 GB of memory**, Phonon generated about 3.8 seconds of narration for every second it spent working. That gives the reader time to prepare upcoming sentences while you listen.

| Local voice | First clip | Later sentence | Audio generated per second |
| --- | ---: | ---: | ---: |
| Phonon · default | 1.81 s | 1.03 s | **3.81 s** |
| Kokoro · Heart | 2.99 s | 2.72 s | **1.79 s** |

These are medians from three runs with downloaded models and fresh audio. The first clip includes model loading and a five-word title. Later sentences are longer. Pocket TTS is available to benchmark, but we couldn’t verify a timing for this release.

Processing the seven-page sample PDF through the first rendered page took **4.54 ms** at the median, excluding app launch. [See the measurements and run them on your computer](docs/benchmarks.md).

## Get started

**v0.2.0 is a source release.** You need Git and a current stable [Rust toolchain](https://rustup.rs/). With Phonon you can read and listen without Node.js, Python, an account or an API key. The first build downloads dependencies and may take a few minutes.

```sh
git clone https://github.com/erfan-bayat13/paper-reader.git
cd paper-reader
cargo run --locked --release --manifest-path native/Cargo.toml --features desktop --bin paper-reader
```

Already have Node installed? `npm run start:rust` launches the same window.

1. Try the included sample, or open **Library** to import a PDF or an arXiv paper.
2. In **Listen**, select **Local → Phonon** and click **Download Phonon** if prompted. Phonon runs in Rust and needs no Python setup.
3. Click **Generate audio**. Use the floating player to pause, resume or skip 15 seconds in either direction.

For **Kokoro** or **Pocket TTS**, use Python 3.12. If your default Python is newer, run `python3.12 -m venv .venv` in the repository root before starting the reader. Choose the voice engine in **Listen** to install its dependencies.

## Reading controls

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

[Report an issue](https://github.com/erfan-bayat13/paper-reader/issues) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
