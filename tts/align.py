"""Map Kokoro phoneme timings onto the source words shown in the reader."""

from __future__ import annotations

import re
from typing import Callable, Iterable, Sequence

_WORD_RE = re.compile(r"\S+")
_STRESS = {"ˈ", "ˌ"}


def split_words(text: str) -> list[str]:
    return _WORD_RE.findall(text or "")


def group_phoneme_words(timings: Iterable) -> list[dict]:
    """Collapse phoneme spans into spoken words, splitting on spaces."""
    words: list[dict] = []
    current = None
    for timing in timings:
        phoneme = getattr(timing, "phoneme", None)
        if phoneme is None and isinstance(timing, dict):
            phoneme = timing.get("phoneme")
            start = float(timing["start"])
            end = float(timing["end"])
        else:
            start = float(timing.start)
            end = float(timing.end)
        if phoneme == " " or (isinstance(phoneme, str) and phoneme.strip() == ""):
            if current is not None:
                words.append(current)
                current = None
            continue
        if current is None:
            current = {"phonemes": phoneme, "start": start, "end": end}
        else:
            current["phonemes"] += phoneme
            current["end"] = end
    if current is not None:
        words.append(current)
    return words


def bare_phonemes(text: str) -> str:
    return "".join(ch for ch in (text or "") if ch not in _STRESS and not ch.isspace())


def align_words(
    source_words: Sequence[str],
    spoken: Sequence[dict],
    duration: float,
    phonemize: Callable[[str], str] | None = None,
) -> list[dict]:
    """
    Pair reader words with spoken spans.

    Kokoro sometimes joins neighboring words, such as "from the". When a
    phonemizer is available, merged spoken groups are split back onto the
    source words. Otherwise leftover words receive proportional timing.
    """
    duration = max(float(duration), 0.0)
    if not source_words:
        return []
    if not spoken:
        return _proportional(source_words, duration)

    if len(source_words) == len(spoken):
        return [
            {
                "text": source_words[i],
                "start": float(spoken[i]["start"]),
                "end": float(spoken[i]["end"]),
                "estimated": False,
            }
            for i in range(len(source_words))
        ]

    if phonemize is not None:
        repaired = _repair_merged_groups(source_words, spoken, phonemize)
        if repaired is not None:
            return _clamp(repaired, duration)

    return _clamp(_greedy_align(source_words, spoken, duration), duration)


def _repair_merged_groups(
    source_words: Sequence[str],
    spoken: Sequence[dict],
    phonemize: Callable[[str], str],
) -> list[dict] | None:
    aligned: list[dict] = []
    word_index = 0
    group_index = 0
    while word_index < len(source_words) and group_index < len(spoken):
        group = spoken[group_index]
        remaining = bare_phonemes(group.get("phonemes", ""))
        matched_words: list[str] = []
        while remaining and word_index + len(matched_words) < len(source_words) and len(matched_words) < 4:
            candidate = source_words[word_index + len(matched_words)]
            piece = bare_phonemes(phonemize(candidate))
            if not piece:
                matched_words.append(candidate)
                continue
            if remaining.startswith(piece):
                matched_words.append(candidate)
                remaining = remaining[len(piece) :]
                continue
            # A linking consonant may remain after the last word in a group,
            # as in "reader" spoken as "ɹiːdɚɹ".
            if piece.startswith(remaining) and len(remaining) <= 2:
                matched_words.append(candidate)
                remaining = ""
                break
            break
        if remaining and matched_words and len(remaining) <= 2:
            remaining = ""
        if not matched_words or remaining:
            return None
        chunk = matched_words
        aligned.extend(_split_group(chunk, group, phonemize, estimated=len(chunk) > 1))
        word_index += len(chunk)
        group_index += 1

    if word_index != len(source_words) or group_index != len(spoken):
        return None
    return aligned


def _split_group(
    words: Sequence[str],
    group: dict,
    phonemize: Callable[[str], str],
    estimated: bool,
) -> list[dict]:
    start = float(group["start"])
    end = float(group["end"])
    if len(words) == 1:
        return [{"text": words[0], "start": start, "end": end, "estimated": estimated}]
    weights = [max(len(bare_phonemes(phonemize(word))), 1) for word in words]
    total = sum(weights) or 1
    span = max(end - start, 0.0)
    cursor = start
    out = []
    for index, (word, weight) in enumerate(zip(words, weights)):
        piece_end = end if index == len(words) - 1 else cursor + span * (weight / total)
        out.append({"text": word, "start": cursor, "end": piece_end, "estimated": True})
        cursor = piece_end
    return out


def _greedy_align(source_words: Sequence[str], spoken: Sequence[dict], duration: float) -> list[dict]:
    aligned: list[dict] = []
    spoken_index = 0
    for source in source_words:
        if spoken_index >= len(spoken):
            break
        group = spoken[spoken_index]
        spoken_index += 1
        aligned.append(
            {
                "text": source,
                "start": float(group["start"]),
                "end": float(group["end"]),
                "estimated": True,
            }
        )
    if len(aligned) < len(source_words):
        tail_start = aligned[-1]["end"] if aligned else 0.0
        aligned.extend(_proportional(source_words[len(aligned) :], duration, start=tail_start))
    elif spoken_index < len(spoken) and aligned:
        aligned[-1]["end"] = float(spoken[-1]["end"])
    return aligned


def _proportional(words: Sequence[str], duration: float, start: float = 0.0) -> list[dict]:
    weights = [max(len(re.sub(r"[^\w]+", "", word, flags=re.UNICODE)), 1) for word in words]
    total = sum(weights) or 1
    span = max(duration - start, 0.0)
    cursor = start
    out = []
    for word, weight in zip(words, weights):
        piece = span * (weight / total)
        out.append({"text": word, "start": cursor, "end": cursor + piece, "estimated": True})
        cursor += piece
    if out:
        out[-1]["end"] = duration
    return out


def _clamp(words: list[dict], duration: float) -> list[dict]:
    previous = 0.0
    for word in words:
        start = min(max(float(word["start"]), previous), duration)
        end = min(max(float(word["end"]), start), duration)
        word["start"] = start
        word["end"] = end
        previous = end
    return words
