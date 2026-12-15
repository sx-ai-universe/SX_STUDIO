"""Auto Cut: a reviewable cut plan from the transcript (retakes, filler sounds) plus pauses, and a Premiere Pro XML export.

Every cut carries a reason and the words it removes, so the user can tick / untick each one. Nothing is applied
automatically: rendering goes through silence_cut.render (new file, original untouched)."""
from __future__ import annotations

import re
import unicodedata
from pathlib import Path
from urllib.parse import quote
from xml.sax.saxutils import escape

from sx_engine.captions import cues as C
from sx_engine.edit import silence_cut

# Clear hesitation sounds only. Bangla reduplication ("ছোট ছোট", "বড় বড়") is grammar, so single repeated
# words are NOT cut by default.
FILLERS = {"um", "umm", "uh", "uhh", "uhm", "hmm", "erm", "er", "ah", "উম", "উমম", "উম্", "হুম", "হুমম", "উহ", "আঃ", "এঃ", "অ্যা"}
_PUNCT = re.compile(r"[\s\.,!?।॥;:\"'“”‘’()\[\]{}…\-–—]+")


def norm(w: str) -> str:
    return _PUNCT.sub("", unicodedata.normalize("NFC", C.clean_text(w)).lower())


def words_of(segments: list[dict]) -> list[dict]:
    out = []
    for seg in segments:
        ws = C.fix_word_times([{**w, "word": C.clean_text(w["word"])} for w in seg.get("words") or [] if w.get("word", "").strip()])
        out += [{"word": w["word"].strip(), "start": float(w["start"]), "end": float(w["end"]), "n": norm(w["word"])}
                for w in ws if norm(w["word"])]
    return out


def retakes(words: list[dict], min_words: int = 2, max_back: int = 12, max_seconds: float = 10.0) -> list[dict]:
    """Phrase said, then started again: '…আজকে আমরা দেখবো, আজকে আমরা দেখবো X'. The first attempt is cut
    (from its first word up to the start of the second attempt)."""
    cuts, i, n = [], 0, len(words)
    while i < n:
        found = None
        for j in range(i + 1, min(n, i + max_back + 1)):
            k = 0
            while j + k < n and i + k < j and words[i + k]["n"] == words[j + k]["n"]:
                k += 1
            if k >= min_words and words[j]["start"] - words[i]["start"] <= max_seconds:
                found = (j, k)
                break
        if found:
            j, _ = found
            cuts.append({"start": words[i]["start"], "end": words[j]["start"], "reason": "retake",
                         "text": " ".join(w["word"] for w in words[i:j])})
            i = j
        else:
            i += 1
    return cuts


def stutters(words: list[dict]) -> list[dict]:
    """Same word twice in a row (optional: off by default because of Bangla reduplication)."""
    return [{"start": a["start"], "end": b["start"], "reason": "repeated word", "text": a["word"]}
            for a, b in zip(words, words[1:]) if a["n"] == b["n"] and len(a["n"]) > 1 and b["start"] - a["end"] < 1.0]


def fillers(words: list[dict], pad: float = 0.03) -> list[dict]:
    return [{"start": max(0.0, w["start"] - pad), "end": w["end"] + pad, "reason": "filler", "text": w["word"]}
            for w in words if w["n"] in FILLERS]


def merge(cuts: list[dict], duration: float, min_len: float = 0.12) -> list[dict]:
    out: list[dict] = []
    for c in sorted(cuts, key=lambda c: c["start"]):
        s, e = max(0.0, c["start"]), min(duration, c["end"])
        if e - s < min_len:
            continue
        if out and s <= out[-1]["end"] + 0.05:
            p = out[-1]
            p["end"] = max(p["end"], e)
            if c["reason"] not in p["reason"]:
                p["reason"] += " + " + c["reason"]
            if c.get("text"):
                p["text"] = (p.get("text", "") + " " + c["text"]).strip()
        else:
            out.append({**c, "start": round(s, 3), "end": round(e, 3)})
    for c in out:
        c["start"], c["end"] = round(c["start"], 3), round(c["end"], 3)
    return out


def build_plan(segments: list[dict], silences: list[list[float]], duration: float, *, padding: float = 0.15,
               min_pause: float = 0.3, use_pauses: bool = True, use_retakes: bool = True, use_fillers: bool = True,
               use_stutters: bool = False) -> dict:
    words = words_of(segments)
    cuts: list[dict] = []
    if use_pauses:
        cuts += [{"start": a, "end": b, "reason": "pause", "text": ""}
                 for a, b in silence_cut.plan(silences, duration, padding, min_pause)["cuts"]]
    if use_retakes:
        cuts += retakes(words)
    if use_fillers:
        cuts += fillers(words)
    if use_stutters:
        cuts += stutters(words)
    merged = merge(cuts, duration)
    counts: dict[str, int] = {}
    for c in merged:
        for r in c["reason"].split(" + "):
            counts[r] = counts.get(r, 0) + 1
    return {"duration": duration, "cuts": merged, "words": len(words), "counts": counts,
            **silence_cut.summary([[c["start"], c["end"]] for c in merged], duration)}


# ---------------- Premiere Pro / Final Cut 7 XML ----------------
def _rate(fps: float) -> tuple[int, bool, float]:
    """(timebase, ntsc, real fps). 29.97 → (30, True, 30000/1001)."""
    for base in (24, 30, 60):
        if abs(fps - base * 1000 / 1001) < 0.01:
            return base, True, base * 1000 / 1001
    tb = max(1, round(fps))
    return tb, False, float(tb)


def _pathurl(p: Path) -> str:
    s = str(p.resolve()).replace("\\", "/")
    return "file://localhost/" + quote(s, safe="/:")


def _overlay_track(overlay: Path | None, rate: str, length: int, w: int, h: int) -> str:
    """V2: a transparent captions video covering the whole sequence."""
    if overlay is None:
        return ""
    n = escape(overlay.name)
    f = (f'<file id="file-2"><name>{n}</name><pathurl>{escape(_pathurl(overlay))}</pathurl>{rate}<duration>{length}</duration>'
         f"<media><video><samplecharacteristics>{rate}<width>{w}</width><height>{h}</height></samplecharacteristics></video></media></file>")
    return (f'<track><clipitem id="captions-1"><name>{n}</name><duration>{length}</duration>{rate}<start>0</start>'
            f"<end>{length}</end><in>0</in><out>{length}</out>{f}<sourcetrack><mediatype>video</mediatype></sourcetrack>"
            f"<compositemode>normal</compositemode></clipitem></track>")


def premiere_xml(src: Path, info: dict, keeps: list[list[float]], name: str, overlay: Path | None = None) -> str:
    """xmeml v4 sequence of the kept parts — Premiere Pro: File ▸ Import. The source file is referenced, not copied."""
    fps = float(info.get("fps") or 30.0)
    tb, ntsc, real = _rate(fps)
    nt = "TRUE" if ntsc else "FALSE"
    rate = f"<rate><timebase>{tb}</timebase><ntsc>{nt}</ntsc></rate>"
    fr = lambda t: int(round(t * real))  # noqa: E731
    total = fr(float(info["duration"]))
    has_v, has_a = info.get("kind") == "video", bool(info.get("has_audio"))
    w, h = int(info.get("width") or 1920), int(info.get("height") or 1080)
    ch = int(info.get("channels") or 2)
    fname = escape(src.name)
    file_full = (f'<file id="file-1"><name>{fname}</name><pathurl>{escape(_pathurl(src))}</pathurl>{rate}'
                 f"<duration>{total}</duration><media>"
                 + (f"<video><samplecharacteristics>{rate}<width>{w}</width><height>{h}</height></samplecharacteristics></video>" if has_v else "")
                 + (f"<audio><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics><channelcount>{ch}</channelcount></audio>" if has_a else "")
                 + "</media></file>")
    vclips, aclips, pos, first = [], [[] for _ in range(min(ch, 2))], 0, True
    for n, (a, b) in enumerate(keeps, 1):
        i, o = fr(a), fr(b)
        if o <= i:
            continue
        common = f"<name>{fname}</name><duration>{total}</duration>{rate}<start>{pos}</start><end>{pos + o - i}</end><in>{i}</in><out>{o}</out>"
        f = file_full if first else '<file id="file-1"/>'
        first = False
        if has_v:
            vclips.append(f'<clipitem id="v{n}">{common}{f}<sourcetrack><mediatype>video</mediatype></sourcetrack></clipitem>')
            f = '<file id="file-1"/>'
        if has_a:
            for t in range(len(aclips)):
                aclips[t].append(f'<clipitem id="a{n}-{t + 1}">{common}{f}<sourcetrack><mediatype>audio</mediatype>'
                                 f"<trackindex>{t + 1}</trackindex></sourcetrack></clipitem>")
                f = '<file id="file-1"/>'
        pos += o - i
    video = (f"<video><format><samplecharacteristics>{rate}<width>{w}</width><height>{h}</height>"
             f"<pixelaspectratio>square</pixelaspectratio></samplecharacteristics></format>"
             f"<track>{''.join(vclips)}</track>{_overlay_track(overlay, rate, pos, w, h)}</video>") if has_v else ""
    audio = ("<audio>" + "".join(f"<track>{''.join(t)}</track>" for t in aclips) + "</audio>") if has_a else ""
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="4"><sequence id="sequence-1">'
            f"<name>{escape(name)}</name><duration>{pos}</duration>{rate}"
            f"<media>{video}{audio}</media></sequence></xmeml>\n")
