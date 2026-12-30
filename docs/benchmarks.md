# Paper Reader v0.2.0 performance

MacBook Air · Apple M2 (8 CPU cores) · 8 GB unified memory · macOS 27.0.1 · ARM64 release build

## Speech

Each run starts a new process and uses the same local synthesis function as the reader. Models are already installed. No paper audio is reused. The first request includes loading the voice and generating the entire five-word title “Sparse Retrieval for Scientific Papers.” The next five requests use different sentences of 9–14 words at normal pace. See the [exact inputs and timer](../native/examples/bench_speech.rs).

The README reports the median of three runs for each column. Within a run, warm latency is the median of five sentence times. Throughput divides their combined audio duration by their combined generation time. For example, 4× means four seconds of narration generated per second of work. It does not change how fast the voice speaks.

Timers exclude the app window, downloads, PDF processing, disk writes for the paper audio cache and speaker output. The operating system may cache model files between runs. Sentence length, voice, other apps and thermal conditions all affect results.

| Engine | Run | First clip (s) | Median later sentence (s) | Throughput |
| --- | ---: | ---: | ---: | ---: |
| Phonon · default | 1 | 2.5289 | 0.8954 | 5.214× |
| Phonon · default | 2 | 0.8390 | 1.3043 | 3.809× |
| Phonon · default | 3 | 1.8086 | 1.0261 | 3.811× |
| Kokoro · Heart | 1 | 3.7463 | 2.8463 | 1.792× |
| Kokoro · Heart | 2 | 2.9916 | 2.7235 | 1.749× |
| Kokoro · Heart | 3 | 2.4363 | 2.6328 | 1.845× |

Pocket TTS 4.0.1 could not be timed in this environment. PyTorch 2.16.0 aborted during import with `Xbyak::Error`, before synthesis began.

### Reproduce

Install the voices under **Listen** first. From the repository root, run the following in a POSIX shell. Use only engines you have installed. Pocket TTS uses the Python worker and the Alba voice.

```sh
cargo build --locked --release --manifest-path native/Cargo.toml --features desktop --example bench_speech
for engine in phonon kokoro pocket; do
  for run in 1 2 3; do
    HF_HUB_OFFLINE=1 native/target/release/examples/bench_speech "$engine" || break
  done
done
```

## PDF processing

The [seven-page sample](../renderer/samples/sample-paper.pdf) took **4.54 ms** at the median of 11 consecutive iterations in one process. The first took 13.72 ms. Each iteration reads the file, extracts text, indexes references and renders page one at 1224 × 1584. This small, text-only example excludes window startup, GPU upload and drawing the interface. Expect longer times for image-heavy papers.

```sh
cargo test --locked --release --manifest-path native/Cargo.toml --features desktop --lib bench_sample_pdf -- --ignored --nocapture
```
