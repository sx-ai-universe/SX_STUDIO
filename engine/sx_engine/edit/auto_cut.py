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
                         "text": " ".join(w["word"] for w in words[i:j]), "k": found[1],
                         "again": " ".join(w["word"] for w in words[j:j + found[1]])})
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


# ---------------- Auto Cut v2: AI-assisted plan with confidence, references and modes ----------------
MODES = {
    # pauses: min silence / kept part; what is on by default; how strict
    "talking_head": {"label": "Talking Head", "min_silence": 0.45, "retain": 0.18, "retakes": True, "duplicates": True,
                     "fillers": True, "mistakes": True, "jump_zoom": 1.08, "black": True, "freeze": True},
    "interview": {"label": "Interview", "min_silence": 0.9, "retain": 0.4, "retakes": True, "duplicates": False,
                  "fillers": False, "mistakes": True, "jump_zoom": 1.0, "black": True, "freeze": True},
    "documentary": {"label": "Documentary", "min_silence": 1.6, "retain": 0.6, "retakes": False, "duplicates": False,
                    "fillers": False, "mistakes": False, "jump_zoom": 1.0, "black": True, "freeze": False},
    "social": {"label": "Social Media", "min_silence": 0.3, "retain": 0.08, "retakes": True, "duplicates": True,
               "fillers": True, "mistakes": True, "jump_zoom": 1.12, "black": True, "freeze": True},
    "vlog": {"label": "Vlog", "min_silence": 0.6, "retain": 0.25, "retakes": True, "duplicates": True,
             "fillers": True, "mistakes": False, "jump_zoom": 1.06, "black": True, "freeze": True},
}
STOP = {"the", "and", "that", "this", "with", "for", "you", "are", "was", "have", "but", "not", "they", "what", "from",
        "আমি", "আমরা", "আপনি", "আপনারা", "এটা", "এই", "সেই", "আর", "কিন্তু", "এবং", "যে", "কি", "কী", "না", "হয়",
        "হবে", "করে", "করবো", "আছে", "ছিল", "একটা", "একটি", "তো", "ও", "তা", "তাই", "দিয়ে", "জন্য", "থেকে", "মানে"}


def _sentences(segments: list[dict]) -> list[dict]:
    out = []
    for s in segments:
        t = C.clean_text(s.get("text", "")).strip()
        n = [norm(w) for w in t.split() if norm(w)]
        if len(n) >= 3:
            out.append({"start": float(s["start"]), "end": float(s["end"]), "text": t, "n": n})
    return out


def duplicates(segments: list[dict], within: float = 90.0, min_ratio: float = 0.78) -> list[dict]:
    """A sentence said again later (a second take of the same line): the earlier one is suggested for removal,
    with the similarity as confidence and both texts as the reference."""
    from difflib import SequenceMatcher
    ss, out = _sentences(segments), []
    for i, a in enumerate(ss):
        for b in ss[i + 1:]:
            if b["start"] - a["end"] > within:
                break
            r = SequenceMatcher(None, a["n"], b["n"]).ratio()
            if r >= min_ratio:
                out.append({"start": a["start"], "end": b["start"], "ratio": r, "text": a["text"], "again": b["text"],
                            "again_at": b["start"]})
                break
    return out


def mistakes(words: list[dict], prob: float = 0.35) -> list[dict]:
    """Words Whisper was unsure of: maybe a slip of the tongue or a mumble. Only for review, never cut by default."""
    return [{"start": w["start"], "end": w["end"], "text": w["word"], "p": w["p"]} for w in words if w["p"] < prob]


def broll(words: list[dict], shots: list[list[float]], cuts: list[dict], min_len: float = 15.0) -> list[dict]:
    """Long stretches of talking with no shot change or cut: a B-roll shot would help. Keywords = the most used
    content words of that stretch."""
    edges = sorted([s[0] for s in shots] + [c["start"] for c in cuts] + [c["end"] for c in cuts])
    out, a = [], words[0]["start"] if words else 0.0
    bounds = [t for t in edges if words and words[0]["start"] < t < words[-1]["end"]] + ([words[-1]["end"]] if words else [])
    for b in bounds:
        if b - a >= min_len:
            span = [w for w in words if a <= w["start"] < b]
            freq: dict[str, int] = {}
            for w in span:
                if len(w["n"]) >= 3 and w["n"] not in STOP and w["n"] not in FILLERS:
                    freq[w["word"].strip(".,!?।")] = freq.get(w["word"].strip(".,!?।"), 0) + 1
            kw = [k for k, _ in sorted(freq.items(), key=lambda kv: -kv[1])[:4]]
            if kw:
                out.append({"start": round(a, 2), "end": round(b, 2), "keywords": kw,
                            "text": " ".join(w["word"] for w in span[:14]) + ("…" if len(span) > 14 else "")})
        a = b
    return out


def analyze(segments: list[dict], audio: dict, vis: dict, mode: str, overrides: dict) -> tuple[list[dict], list[dict], dict]:
    """(edits, markers, report). Transcript cuts snap to word edges, audio cuts never enter speech (VAD), every
    suggestion has a confidence and its words / timestamps; uncertain ones are 'review', not removed."""
    from sx_engine.edit import analysis as A
    from sx_engine.edit import edl
    m = {**MODES.get(mode, MODES["talking_head"]), **overrides}
    dur, lv, sp = float(audio["duration"]), audio["levels"], audio["speech"]
    raw = []
    for seg in segments:
        for w in seg.get("words") or []:
            if norm(w.get("word", "")):
                raw.append({"word": C.clean_text(w["word"]).strip(), "start": float(w["start"]), "end": float(w["end"]),
                            "n": norm(w["word"]), "p": float(w.get("probability", 1.0))})
    words = raw
    edits: list[dict] = []
    # pauses: the Silence & Cut analysis with the mode's pacing
    pauses, _ = silence_cut.analyze(audio, {"min_silence": m["min_silence"], "retain": m["retain"],
                                            "low_volume": False, "breaths": False,
                                            **{k: overrides[k] for k in ("threshold_db",) if k in overrides}})
    edits += pauses
    if m.get("retakes"):
        for c in retakes(words):
            # the more words repeat, the surer it is a restart (2 words can be normal Bangla speech)
            conf = min(0.95, 0.55 + 0.1 * c["k"])
            edits.append(edl.edit("retake", f"started again with “{c['again']}” ({c['k']} words repeat)", "transcript",
                                  c["start"], c["end"], confidence=conf, status="remove" if conf >= 0.8 else "review",
                                  text=c["text"], ref=c["again"]))
    if m.get("duplicates"):
        for d in duplicates(segments):
            st = "remove" if d["ratio"] >= 0.9 else "review"
            edits.append(edl.edit("repeated take", f"said again at {d['again_at']:.1f}s ({d['ratio']:.0%} the same)",
                                  "transcript", d["start"], d["end"], confidence=d["ratio"], status=st,
                                  text=d["text"], ref=d["again"]))
    if m.get("fillers"):
        for c in fillers(words):
            edits.append(edl.edit("filler", f"filler word “{c['text']}”", "transcript", c["start"], c["end"],
                                  confidence=0.9, status="remove", text=c["text"]))
    if m.get("stutters"):
        for c in stutters(words):
            edits.append(edl.edit("repeated word", "same word twice", "transcript", c["start"], c["end"],
                                  confidence=0.55, status="review", text=c["text"]))
    if m.get("mistakes"):
        for c in mistakes(words):
            edits.append(edl.edit("possible mistake", f"unclear word ({c['p']:.0%} sure) — listen and decide",
                                  "transcript", c["start"], c["end"], confidence=round(1 - c["p"], 2), status="review",
                                  text=c["text"]))
    for a, b in vis.get("black", []) if m.get("black") else []:
        talk = A.overlaps(a, b, sp)
        edits.append(edl.edit("black frames", f"black picture for {b - a:.1f}s" + (" (someone is talking)" if talk else ""),
                              "video", a, b, confidence=0.95 if not talk else 0.5, status="remove" if not talk else "review"))
    for a, b in vis.get("freeze", []) if m.get("freeze") else []:
        if A.overlaps(a, b, sp) > 0.1:      # someone talks: a still camera, not a fault
            continue
        edits.append(edl.edit("frozen frames", f"picture frozen and silent for {b - a:.1f}s", "video", a, b,
                              confidence=0.8, status="remove"))
    edits = _protect(edits, words, lv)
    # smart jump cuts: a removal inside one continuous shot
    shot_t = [t for t, sc in vis.get("shots", []) if sc >= 0.4]
    for e in edits:
        e["jump"] = bool(vis.get("shots") is not None and not any(e["start"] - 0.3 <= t <= e["end"] + 0.3 for t in shot_t))
    markers = [{"kind": "shot change", "time": t, "confidence": round(min(1.0, sc), 2)} for t, sc in vis.get("shots", [])]
    for b in broll(words, vis.get("shots", []), [e for e in edits if e["status"] == "remove"]):
        markers.append({"kind": "b-roll", "time": b["start"], "end": b["end"], "confidence": 0.5,
                        "keywords": b["keywords"], "text": b["text"]})
    wpm = len(words) / max((sum(b - a for a, b in sp) or dur) / 60, 0.01)
    by: dict[str, int] = {}
    for e in edits:
        by[e["kind"]] = by.get(e["kind"], 0) + 1
    report = {"mode": mode, "settings": m, "words": len(words), "words_per_minute": round(wpm),
              "speech_seconds": round(sum(b - a for a, b in sp), 1), "counts": by,
              "shots": len(vis.get("shots", [])), "suggestions": _suggest(edits, markers, wpm, dur)}
    return edits, markers, report


def _protect(edits: list[dict], words: list[dict], lv) -> list[dict]:
    """Audio continuity: an audio/video cut that would clip a word is shrunk to the word edges; transcript cuts
    end on quiet points next to their words. Overlapping suggestions are merged (the more certain one leads)."""
    from sx_engine.edit import analysis as A
    for e in edits:
        if e["source"] != "transcript":
            for w in words:
                if w["start"] < e["end"] and w["end"] > e["start"]:
                    if w["start"] <= e["start"] < w["end"]:
                        e["start"] = round(w["end"] + 0.02, 3)
                    if w["start"] < e["end"] <= w["end"]:
                        e["end"] = round(w["start"] - 0.02, 3)
        else:
            e["start"], e["end"] = A.snap_quiet(e["start"], lv, 0.04), A.snap_quiet(e["end"], lv, 0.04)
    edits = [e for e in edits if e["end"] - e["start"] >= 0.08]
    out: list[dict] = []
    for e in sorted(edits, key=lambda e: e["start"]):
        if out and e["start"] < out[-1]["end"]:
            p = out[-1]
            if (e["confidence"] or 0) > (p["confidence"] or 0):
                p.update({k: e[k] for k in ("kind", "reason", "source", "confidence", "status", "text")})
            p["end"] = max(p["end"], e["end"])
            p["src_end"] = max(p["src_end"], e["src_end"])
            continue
        out.append(e)
    return out


def _suggest(edits: list[dict], markers: list[dict], wpm: float, dur: float) -> list[dict]:
    """Plain editing suggestions with what they are based on."""
    out = []
    rm = [e for e in edits if e["status"] == "remove"]
    rv = [e for e in edits if e["status"] == "review"]
    if rm:
        out.append({"text": f"Remove {len(rm)} parts — saves {sum(e['end'] - e['start'] for e in rm):.0f}s "
                            f"({sum(e['end'] - e['start'] for e in rm) / max(dur, 1):.0%} of the video)", "confidence": 0.8})
    if rv:
        out.append({"text": f"{len(rv)} uncertain parts need your decision (they are kept until you approve)", "confidence": 1.0})
    if wpm > 175:
        out.append({"text": f"Fast speech ({wpm:.0f} words/min): keep a little more pause (raise 'Keep of each pause')", "confidence": 0.6})
    elif 0 < wpm < 110:
        out.append({"text": f"Slow speech ({wpm:.0f} words/min): shorter pauses would tighten the pace", "confidence": 0.6})
    br = [m for m in markers if m["kind"] == "b-roll"]
    if br:
        out.append({"text": f"{len(br)} long talking stretches would look better with B-roll (see the markers)", "confidence": 0.5})
    jumps = sum(1 for e in rm if e.get("jump"))
    if jumps:
        out.append({"text": f"{jumps} cuts stay inside one shot: turn on smart jump cuts (zoom) to hide them", "confidence": 0.7})
    return out
