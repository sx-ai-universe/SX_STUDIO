"""Caption lines ("cues"): build from Whisper word timings, clean up timing, SRT / VTT in and out."""
from __future__ import annotations

import re
import uuid

SENTENCE_END = ("।", "?", "!", ".", "॥", "؟")
SOFT_BREAK = (",", ";", ":", "—", "–")


def _id() -> str:
    return uuid.uuid4().hex[:10]


# Whisper sometimes writes U+09B5 (an unassigned Bengali code point, no font has it) where ভ was spoken.
_FIXES = str.maketrans({"\u09b5": "ভ"})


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
    A new cue starts at a sentence end, a long pause, or when the line gets too long."""
    cues: list[dict] = []
    for seg in segments:
        words = fix_word_times([{**w, "word": clean_text(w["word"])} for w in seg.get("words") or [] if w.get("word", "").strip()])
        if not words:
            if seg.get("text", "").strip():
                cues.append({"id": _id(), "start": seg["start"], "end": seg["end"], "text": clean_text(seg["text"]).strip(), "words": []})
            continue
        cur: list[dict] = []
        for i, w in enumerate(words):
            if cur:
                text_if = _join(cur + [w])
                gap = w["start"] - cur[-1]["end"]
                too_long = len(text_if) > max_chars or (w["end"] - cur[0]["start"]) > max_duration
                last = cur[-1]["word"].strip()
                ends = last.endswith(SENTENCE_END) and len(_join(cur)) >= 12
                soft = last.endswith(SOFT_BREAK) and len(_join(cur)) >= max_chars * 0.6
                if too_long or gap > pause or ends or soft:
                    cues.append(_cue(cur))
                    cur = []
            cur.append(w)
        if cur:
            cues.append(_cue(cur))
    return normalize(_merge_tiny(cues, min_duration, max_chars))


def _cue(words: list[dict]) -> dict:
    return {"id": _id(), "start": words[0]["start"], "end": words[-1]["end"], "text": _join(words),
            "words": [{"start": w["start"], "end": w["end"], "word": w["word"].strip()} for w in words]}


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


def shift(cues: list[dict], seconds: float) -> list[dict]:
    out = []
    for c in cues:
        d = {**c, "start": c["start"] + seconds, "end": c["end"] + seconds,
             "words": [{**w, "start": w["start"] + seconds, "end": w["end"] + seconds} for w in c.get("words") or []]}
        if d["end"] > 0:
            out.append(d)
    return normalize(out)
