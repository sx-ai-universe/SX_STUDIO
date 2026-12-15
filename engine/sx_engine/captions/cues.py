"""Caption lines ("cues"): build from Whisper word timings, clean up timing, SRT / VTT in and out."""
from __future__ import annotations

import re
import uuid

SENTENCE_END = ("।", "?", "!", ".", "॥", "؟")
SOFT_BREAK = (",", ";", ":", "—", "–")


def _id() -> str:
    return uuid.uuid4().hex[:10]


# Whisper sometimes writes U+09B5 (an unassigned Bengali code point, no font has it) where ভ was spoken, and
# U+FFFD (a broken character, half of a cut-off letter) which no caption should show.
_FIXES = str.maketrans({"\u09b5": "ভ", "\ufffd": None})


def clean_text(t: str) -> str:
    return t.translate(_FIXES)


def _expected(word: str) -> float:
    """Roughly how long a word takes to say."""
    return min(max(0.18 + 0.075 * len(word.strip()), 0.25), 1.2)


def fix_word_times(words: list[dict]) -> list[dict]:
    """Whisper (with voice-activity chunks) sometimes stretches a word over music or a pause, e.g. 24s→48s.
    First word of a segment: its END is right (it leads into the next word). Last word: its START is right."""
    out = [dict(w) for w in words]
    n = len(out)
    for i, w in enumerate(out):
        dur, exp = w["end"] - w["start"], _expected(w["word"])
        if dur <= max(1.5, 3 * exp):
            continue
        if i == 0 and n > 1:
            w["start"] = round(w["end"] - exp, 3)
        else:
            w["end"] = round(w["start"] + exp, 3)
    return out


def _join(words: list[dict]) -> str:
    # Whisper words carry their own leading space ("  আমি"); joining raw keeps Bangla spacing exactly.
    return re.sub(r"\s+", " ", "".join(w["word"] for w in words)).strip()


def build(segments: list[dict], max_chars: int = 42, max_duration: float = 5.0, pause: float = 0.6,
          min_duration: float = 0.7) -> list[dict]:
    """Splits transcription segments into readable caption cues using word timestamps.

    Words are first grouped into phrases (a sentence end or a pause ends one). A phrase too long for one line
    is cut into the fewest lines that fit, as even in length as possible and preferably after a comma, so no
    word is left alone on screen ("মাইক্রোফোন।" flashing for half a second)."""
    cues: list[dict] = []
    for seg in segments:
        words = fix_word_times([{**w, "word": clean_text(w["word"])} for w in seg.get("words") or [] if w.get("word", "").strip()])
        if not words:
            if seg.get("text", "").strip():
                cues.append({"id": _id(), "start": seg["start"], "end": seg["end"], "text": clean_text(seg["text"]).strip(), "words": []})
            continue
        phrase: list[dict] = []
        for w in words:
            if phrase:
                last = phrase[-1]["word"].strip()
                ends = last.endswith(SENTENCE_END) and len(_join(phrase)) >= 12
                if ends or w["start"] - phrase[-1]["end"] > pause:
                    cues += [_cue(p) for p in _split(phrase, max_chars, max_duration)]
                    phrase = []
            phrase.append(w)
        if phrase:
            cues += [_cue(p) for p in _split(phrase, max_chars, max_duration)]
    return normalize(_merge_tiny(cues, min_duration, max_chars))


def _split(words: list[dict], max_chars: int, max_duration: float) -> list[list[dict]]:
    """Fewest lines within max_chars / max_duration; among those, the most even, cut after commas if possible."""
    n = len(words)
    text_len = lambda i, j: len(_join(words[i:j]))  # noqa: E731
    fits = lambda i, j: j - i == 1 or (text_len(i, j) <= max_chars and words[j - 1]["end"] - words[i]["start"] <= max_duration)  # noqa: E731
    if fits(0, n):
        return [words]
    # best[j] = (lines, cost, cut) for words[:j]
    best: list[tuple[int, float, int] | None] = [None] * (n + 1)
    best[0] = (0, 0.0, 0)
    target = len(_join(words)) / max(1, -(-len(_join(words)) // max_chars))
    for j in range(1, n + 1):
        for i in range(j - 1, -1, -1):
            if not fits(i, j):
                break
            if best[i] is None:
                continue
            cost = best[i][1] + (text_len(i, j) - target) ** 2
            end = words[j - 1]["word"].strip()
            if j < n and end.endswith(SOFT_BREAK):
                cost -= target * target * 0.25          # a comma is a natural place to cut
            if j - i == 1 and n > 1:
                cost += target * target                  # a single word alone on screen
            cand = (best[i][0] + 1, cost, i)
            if best[j] is None or cand[:2] < best[j][:2]:
                best[j] = cand
    out, j = [], n
    while j > 0:
        i = best[j][2]
        out.append(words[i:j])
        j = i
    return out[::-1]


def _cue(words: list[dict]) -> dict:
    return {"id": _id(), "start": words[0]["start"], "end": words[-1]["end"], "text": _join(words),
            "words": [{"start": w["start"], "end": w["end"], "word": w["word"].strip(),
                       **({"p": w["probability"]} if "probability" in w else {})} for w in words]}


def _merge_tiny(cues: list[dict], min_duration: float, max_chars: int) -> list[dict]:
    """A one-word flash on screen is hard to read: merge it into its neighbour when that fits."""
    out: list[dict] = []
    for c in cues:
        if out and (c["end"] - c["start"] < min_duration) and c["start"] - out[-1]["end"] < 0.3 \
                and len(out[-1]["text"]) + len(c["text"]) + 1 <= max_chars * 1.2:
            p = out[-1]
            p["end"], p["text"], p["words"] = c["end"], f"{p['text']} {c['text']}", p["words"] + c["words"]
        else:
            out.append(c)
    return out


class CueError(ValueError):
    pass


def normalize(cues: list[dict], duration: float | None = None) -> list[dict]:
    """Sorted, no empty text, no overlaps, every cue at least 0.1 s, nothing past the video end."""
    out = []
    for c in sorted(cues, key=lambda c: (float(c["start"]), float(c["end"]))):
        text = re.sub(r"[ \t]+", " ", str(c.get("text", ""))).strip()
        if not text:
            continue
        s, e = round(max(0.0, float(c["start"])), 3), round(float(c["end"]), 3)
        if duration:
            s, e = min(s, duration), min(e, duration)
        if e - s < 0.1:
            e = round(s + 0.1, 3)
        words = [w for w in c.get("words") or [] if s - 0.05 <= float(w["start"]) <= e + 0.05]
        out.append({"id": str(c.get("id") or _id())[:40], "start": s, "end": e, "text": text, "words": words})
    for a, b in zip(out, out[1:]):
        if a["end"] > b["start"]:
            a["end"] = round(max(b["start"], a["start"] + 0.05), 3)
    return out


def validate(cues: list[dict]) -> None:
    for i, c in enumerate(cues, 1):
        try:
            s, e = float(c["start"]), float(c["end"])
        except (KeyError, TypeError, ValueError):
            raise CueError(f"Line {i}: start and end time are required")
        if s < 0 or e <= s:
            raise CueError(f"Line {i}: end time must be after start time")
        if len(str(c.get("text", ""))) > 500:
            raise CueError(f"Line {i}: text is too long (500 characters max)")


# ---------------- time codes ----------------
def ts(seconds: float, sep: str = ",") -> str:
    ms = max(0, round(seconds * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}{sep}{ms:03d}"


_TC = re.compile(r"(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})")


def parse_ts(s: str) -> float:
    m = _TC.fullmatch(s.strip())
    if not m:
        raise CueError(f"Bad time code: {s.strip()[:30]}")
    h, mi, se, ms = m.groups()
    return int(h or 0) * 3600 + int(mi) * 60 + int(se) + int(ms.ljust(3, "0")) / 1000


def to_srt(cues: list[dict]) -> str:
    return "\n".join(f"{i}\n{ts(c['start'])} --> {ts(c['end'])}\n{c['text']}\n" for i, c in enumerate(cues, 1))


def to_vtt(cues: list[dict]) -> str:
    return "WEBVTT\n\n" + "\n".join(f"{ts(c['start'], '.')} --> {ts(c['end'], '.')}\n{c['text']}\n" for c in cues)


_ARROW = re.compile(r"^\s*(\S+)\s*-->\s*(\S+)")


def parse_srt(text: str) -> list[dict]:
    """Reads SRT or WebVTT. Tolerates BOM, Windows line ends, missing numbers, VTT headers and tags."""
    text = text.lstrip("﻿").replace("\r\n", "\n").replace("\r", "\n")
    cues, errors = [], []
    for block in re.split(r"\n\s*\n", text):
        lines = [l for l in block.split("\n") if l.strip()]
        idx = next((i for i, l in enumerate(lines) if "-->" in l), None)
        if idx is None:
            continue
        m = _ARROW.match(lines[idx])
        try:
            s, e = parse_ts(m.group(1)), parse_ts(m.group(2))
        except (CueError, AttributeError) as ex:
            errors.append(str(ex))
            continue
        body = " ".join(re.sub(r"<[^>]+>|\{\\[^}]*\}", "", l).strip() for l in lines[idx + 1:])
        if body and e > s:
            cues.append({"id": _id(), "start": s, "end": e, "text": body, "words": []})
    if not cues:
        raise CueError(errors[0] if errors else "No caption lines found in this file")
    return normalize(cues)


def estimate_words(cues: list[dict]) -> list[dict]:
    """Word timings for lines that have none (an imported SRT): each word gets a share of the line's time by
    its length, with a little extra for the word before a comma. Instant; good enough for word animations."""
    out = []
    for c in cues:
        if c.get("words"):
            out.append(c)
            continue
        ws = [w for w in str(c["text"]).split() if w]
        if not ws:
            out.append(c)
            continue
        weight = [len(w) + 2 + (2 if w[-1:] in ",;:।?!" else 0) for w in ws]
        total, t, span = sum(weight), float(c["start"]), float(c["end"]) - float(c["start"])
        words = []
        for w, k in zip(ws, weight):
            d = span * k / total
            words.append({"start": round(t, 3), "end": round(t + d, 3), "word": w})
            t += d
        out.append({**c, "words": words})
    return out


def to_json(cues: list[dict], name: str) -> str:
    import json
    return json.dumps({"format": "sx-captions", "version": 1, "name": name,
                       "cues": [{"start": c["start"], "end": c["end"], "text": c["text"],
                                 "words": [{"start": w["start"], "end": w["end"], "word": w["word"]} for w in c.get("words") or []]}
                                for c in cues]}, ensure_ascii=False, indent=1)


def parse_json(text: str) -> list[dict]:
    """SX Studio JSON, a plain list of {start, end, text}, or a Whisper-style {"segments": [...]}."""
    import json
    try:
        data = json.loads(text.lstrip("\ufeff"))
    except ValueError as e:
        raise CueError(f"This JSON file could not be read: {e}") from e
    items = data.get("cues") or data.get("segments") if isinstance(data, dict) else data
    if not isinstance(items, list):
        raise CueError("No caption lines found in this JSON file")
    cues = []
    for it in items[:20000]:
        if not isinstance(it, dict):
            continue
        try:
            s, e = float(it["start"]), float(it["end"])
        except (KeyError, TypeError, ValueError):
            continue
        words = []
        for w in it.get("words") or []:
            try:
                words.append({"start": float(w["start"]), "end": float(w["end"]), "word": str(w.get("word") or w.get("text") or "").strip()})
            except (KeyError, TypeError, ValueError):
                continue
        words = [w for w in words if w["word"]]
        text = clean_text(str(it.get("text") or " ".join(w["word"] for w in words)))
        if text and e > s:
            cues.append({"id": _id(), "start": s, "end": e, "text": text, "words": words})
    if not cues:
        raise CueError("No caption lines found in this JSON file")
    return normalize(cues)


def shift(cues: list[dict], seconds: float) -> list[dict]:
    out = []
    for c in cues:
        d = {**c, "start": c["start"] + seconds, "end": c["end"] + seconds,
             "words": [{**w, "start": w["start"] + seconds, "end": w["end"] + seconds} for w in c.get("words") or []]}
        if d["end"] > 0:
            out.append(d)
    return normalize(out)
