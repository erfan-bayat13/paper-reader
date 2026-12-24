#!/usr/bin/env python3
"""Local TTS worker. Kokoro is the default engine and reports word timings."""

from __future__ import annotations

import base64
import io
import json
import os
import sys
import traceback
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tts.align import align_words, group_phoneme_words, split_words  # noqa: E402

DEFAULT_ENGINE = "kokoro"
DEFAULT_VOICE = "af_heart"
HEADING_PACE_SCALE = 0.85
HEADING_PHONON_DURATION_DELTA = 0.8
MODEL_DIR = Path(os.environ.get("PAPER_READER_TTS_MODELS", ROOT / "models"))
KOKORO_MODEL_NAMES = (
    "kokoro-v1.0.onnx",
    "kokoro-v1.0.fp16.onnx",
    "kokoro-v1.0.int8.onnx",
)
KOKORO_VOICES = MODEL_DIR / "voices-v1.0.bin"


def _kokoro_model_path() -> Path:
    for name in KOKORO_MODEL_NAMES:
        candidate = MODEL_DIR / name
        if candidate.is_file():
            return candidate
    return MODEL_DIR / KOKORO_MODEL_NAMES[0]

_kokoro = None
_phonon = None
_phonon_heading = None
_pocket = None
_pocket_states: dict[str, object] = {}


def _reply(payload: dict) -> None:
    try:
        sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    except BrokenPipeError:
        raise SystemExit(0)


def _mono_float(samples) -> np.ndarray:
    array = np.asarray(samples, dtype=np.float32)
    array = np.squeeze(array)
    if array.ndim != 1:
        array = np.reshape(array, (-1,))
    if array.size and np.issubdtype(np.asarray(samples).dtype, np.integer):
        peak = float(np.iinfo(np.asarray(samples).dtype).max) or 1.0
        array = array / peak
    return array


def _wav_base64(samples: np.ndarray, sample_rate: int) -> str:
    audio = _mono_float(samples)
    peak = float(np.max(np.abs(audio))) if audio.size else 0.0
    # Keep the engine's own level. Only scale down if a buffer would clip.
    if peak > 1.0:
        audio = audio / peak
    pcm = np.clip(audio * 32767.0, -32767.0, 32767.0).astype(np.int16)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(int(sample_rate))
        handle.writeframes(pcm.tobytes())
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def _load_kokoro():
    global _kokoro
    if _kokoro is not None:
        return _kokoro
    model_path = _kokoro_model_path()
    if not model_path.is_file() or not KOKORO_VOICES.is_file():
        raise FileNotFoundError(
            "Kokoro model files are missing. Expected "
            f"{model_path.name} and {KOKORO_VOICES.name} in {MODEL_DIR}"
        )
    import onnxruntime as rt
    from kokoro_onnx import Kokoro
    from kokoro_onnx.session import resolve_providers

    # Idle pool threads would otherwise busy-wait between operators. Synthesis
    # takes as long without spinning, so spinning only burns CPU and battery.
    options = rt.SessionOptions()
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    options.add_session_config_entry("session.inter_op.allow_spinning", "0")
    session = rt.InferenceSession(
        str(model_path), sess_options=options, providers=resolve_providers()
    )
    _kokoro = Kokoro.from_session(session, str(KOKORO_VOICES))
    if not _kokoro.has_timings:
        raise RuntimeError("This Kokoro export does not report phoneme durations")
    return _kokoro


def _optional_import(name: str):
    try:
        return __import__(name)
    except Exception:
        return None


def _marker_ready(name: str) -> bool:
    marker = MODEL_DIR / name / ".ready"
    return marker.is_file() and marker.stat().st_size > 0


def _phonon_ready() -> bool:
    return _optional_import("ptts") is not None and _marker_ready("phonon")


def _pocket_ready() -> bool:
    installed = (
        _optional_import("pocket_tts_timestamped") is not None
        or _optional_import("pocket_tts") is not None
    )
    return installed and _marker_ready("pocket")


def list_engines() -> list[dict]:
    kokoro_ready = _kokoro_model_path().is_file() and KOKORO_VOICES.is_file()
    phonon_ready = _phonon_ready()
    pocket_ready = _pocket_ready()
    engines = [
        {
            "id": "kokoro",
            "label": "Kokoro",
            "available": kokoro_ready,
            "default": True,
            "timing": "phoneme",
            "pace": True,
            "voices": [],
            "reason": None if kokoro_ready else "Kokoro model files are not installed",
        },
        {
            "id": "phonon",
            "label": "Phonon",
            "available": phonon_ready,
            "default": False,
            "timing": "estimated",
            "voices": ["default"],
            "pace": False,
            "reason": None if phonon_ready else "Phonon (ptts) is not installed",
        },
        {
            "id": "pocket",
            "label": "Pocket TTS",
            "available": pocket_ready,
            "default": False,
            "timing": "native-or-estimated",
            "voices": [
                "alba",
                "anna",
                "azelma",
                "charles",
                "eve",
                "fantine",
                "george",
                "jane",
                "jean",
                "marius",
                "mary",
                "michael",
                "paul",
                "vera",
            ],
            "pace": False,
            "reason": None if pocket_ready else "Pocket TTS is not installed",
        },
    ]
    if kokoro_ready:
        try:
            engines[0]["voices"] = _load_kokoro().get_voices()
        except Exception as error:
            engines[0]["available"] = False
            engines[0]["reason"] = str(error)
    return engines


def _clamp_kokoro_speed(speed: float) -> float:
    value = float(speed or 1.0)
    return max(0.5, min(2.0, value))


def _synthesize_kokoro(text: str, voice: str, speed: float, heading: bool = False) -> dict:
    kokoro = _load_kokoro()
    voice = voice or DEFAULT_VOICE
    if heading:
        speed = float(speed or 1.0) * HEADING_PACE_SCALE
    speed = _clamp_kokoro_speed(speed)
    samples, sample_rate, timings = kokoro.create_timed(
        text,
        voice=voice,
        speed=speed,
        lang="en-us",
        trim=True,
        sentence_pause=0.25,
        clause_pause=0.1,
    )
    samples = _mono_float(samples)
    duration = float(len(samples) / sample_rate) if sample_rate else 0.0
    spoken = group_phoneme_words(timings)
    words = align_words(
        split_words(text),
        spoken,
        duration,
        phonemize=lambda word: kokoro.tokenizer.phonemize(word, "en-us"),
    )
    return {
        "engine": "kokoro",
        "voice": voice,
        "sampleRate": int(sample_rate),
        "duration": duration,
        "timing": "phoneme",
        "wavBase64": _wav_base64(samples, sample_rate),
        "words": words,
    }


def _open_phonon(conditions=None):
    import ptts

    kwargs = {"lang": "en"}
    if conditions:
        kwargs["conditions"] = conditions
    local_model = MODEL_DIR / "phonon"
    if local_model.is_dir() and any(local_model.iterdir()):
        try:
            return ptts.TTS(str(local_model), **kwargs)
        except Exception:
            pass
    return ptts.TTS(**kwargs)


def _load_phonon(heading: bool = False):
    global _phonon, _phonon_heading
    if heading:
        if _phonon_heading is None:
            _phonon_heading = _open_phonon({"duration_delta": HEADING_PHONON_DURATION_DELTA})
        return _phonon_heading
    if _phonon is not None:
        return _phonon
    _phonon = _open_phonon()
    return _phonon


def _synthesize_phonon(text: str, voice: str, speed: float, heading: bool = False) -> dict:
    tts = _load_phonon(heading)
    synth_kwargs = {}
    if voice and voice != "default":
        synth_kwargs["voice"] = voice
    try:
        samples = tts.synth(text, **synth_kwargs)
    except TypeError:
        samples = tts.synth(text)
    samples = _mono_float(samples)
    sample_rate = int(getattr(tts, "sample_rate", 24000) or 24000)
    duration = float(len(samples) / sample_rate) if sample_rate else 0.0
    words = align_words(split_words(text), [], duration)
    return {
        "engine": "phonon",
        "voice": voice or "default",
        "sampleRate": sample_rate,
        "duration": duration,
        "timing": "estimated",
        "wavBase64": _wav_base64(samples, sample_rate),
        "words": words,
        "note": "Phonon does not emit word timestamps; highlight timing is estimated from word length.",
    }


def _load_pocket():
    global _pocket
    if _pocket is not None:
        return _pocket
    timestamped = _optional_import("pocket_tts_timestamped")
    if timestamped is not None:
        from pocket_tts_timestamped import TTSModel
    else:
        from pocket_tts import TTSModel

    _pocket = TTSModel.load_model()
    return _pocket


def _pocket_state(model, voice: str):
    cached = _pocket_states.get(voice)
    if cached is not None:
        return cached
    state = model.get_state_for_audio_prompt(voice)
    _pocket_states[voice] = state
    return state


def _synthesize_pocket(text: str, voice: str, speed: float) -> dict:
    voice = voice or "alba"
    timestamped = _optional_import("pocket_tts_timestamped")
    model = _load_pocket()
    state = _pocket_state(model, voice)
    if timestamped is not None:
        result = model.generate_audio_with_timestamps(state, text)
        audio = result.audio
        samples = _mono_float(audio.detach().cpu().numpy() if hasattr(audio, "detach") else audio)
        sample_rate = int(model.sample_rate)
        duration = float(len(samples) / sample_rate) if sample_rate else 0.0
        native = []
        for item in result.words:
            native.append(
                {
                    "phonemes": getattr(item, "word", ""),
                    "start": float(getattr(item, "start_time", 0.0)),
                    "end": float(getattr(item, "end_time", 0.0)),
                }
            )
        words = align_words(split_words(text), native, duration)
        timing = "native"
    else:
        audio = model.generate_audio(state, text)
        samples = _mono_float(audio.detach().cpu().numpy() if hasattr(audio, "detach") else audio)
        sample_rate = int(model.sample_rate)
        duration = float(len(samples) / sample_rate) if sample_rate else 0.0
        words = align_words(split_words(text), [], duration)
        timing = "estimated"
    return {
        "engine": "pocket",
        "voice": voice,
        "sampleRate": sample_rate,
        "duration": duration,
        "timing": timing,
        "wavBase64": _wav_base64(samples, sample_rate),
        "words": words,
    }


def synthesize(text: str, engine: str, voice: str, speed: float, heading: bool = False) -> dict:
    text = (text or "").strip()
    if not text:
        raise ValueError("Nothing to read")
    speed = float(speed or 1.0)
    engine = (engine or DEFAULT_ENGINE).lower()
    heading = bool(heading)
    if engine == "kokoro":
        result = _synthesize_kokoro(text, voice or DEFAULT_VOICE, speed, heading)
    elif engine == "phonon":
        result = _synthesize_phonon(text, voice, speed, heading)
    elif engine == "pocket":
        result = _synthesize_pocket(text, voice, speed)
    else:
        raise ValueError(f"Unknown engine {engine}")
    result["heading"] = heading
    result["headingPace"] = engine in ("kokoro", "phonon")
    return result


def handle(message: dict) -> dict:
    cmd = message.get("cmd")
    request_id = message.get("id")
    if cmd == "status":
        return {
            "id": request_id,
            "ok": True,
            "defaultEngine": DEFAULT_ENGINE,
            "defaultVoice": DEFAULT_VOICE,
            "engines": list_engines(),
        }
    if cmd == "synthesize":
        result = synthesize(
            message.get("text", ""),
            message.get("engine") or DEFAULT_ENGINE,
            message.get("voice") or DEFAULT_VOICE,
            message.get("speed") or 1.0,
            bool(message.get("heading")),
        )
        result["id"] = request_id
        result["ok"] = True
        return result
    raise ValueError(f"Unknown command {cmd}")


def main() -> None:
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            request_id = None
            try:
                message = json.loads(line)
                request_id = message.get("id")
                _reply(handle(message))
            except BrokenPipeError:
                return
            except Exception as error:
                try:
                    _reply(
                        {
                            "id": request_id,
                            "ok": False,
                            "error": str(error),
                            "detail": traceback.format_exc(limit=4),
                        }
                    )
                except BrokenPipeError:
                    return
    except BrokenPipeError:
        return


if __name__ == "__main__":
    main()
