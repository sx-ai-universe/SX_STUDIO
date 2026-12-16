"""SX Edit Decision List: the one non-destructive edit format of Silence & Cut and Auto Cut.

An EDL never touches the source file. Each edit is
    {id, kind, reason, source: "audio" | "transcript" | "video",
     src_start, src_end,   # what was detected in the original file (never changed)
     start, end,           # the part to remove (the user may adjust it)
     confidence (0..1 or None), status: "remove" | "keep" | "review", text, jump}
Only status "remove" is applied. "review" = uncertain: shown to the user, NOT removed until approved.
Markers (shot changes, B-roll ideas) live in `markers` and are never cut.

Exports: a new video (FFmpeg), Premiere Pro XML (xmeml v4, File > Import), CMX3600 .edl, and this JSON.
"""
from __future__ import annotations

import json
import time
import xml.etree.ElementTree as ET
from pathlib import Path

from sx_engine.edit import auto_cut, silence_cut

STATUSES = ("remove", "keep", "review")
MODULES = ("silence", "autocut")


def edit(kind: str, reason: str, source: str, a: float, b: float, *, confidence: float | None = None,
         status: str = "remove", text: str = "", **extra) -> dict:
    return {"kind": kind, "reason": reason, "source": source, "src_start": round(a, 3), "src_end": round(b, 3),
            "start": round(a, 3), "end": round(b, 3),
            "confidence": None if confidence is None else round(max(0.0, min(1.0, confidence)), 2),
            "status": status, "text": text, **extra}


def number(edits: list[dict]) -> list[dict]:
    edits.sort(key=lambda e: (e["start"], e["end"]))
    for i, e in enumerate(edits, 1):
        e["id"] = f"e{i}"
    return edits


def doc(module: str, asset, info: dict, edits: list[dict], settings: dict, **extra) -> dict:
    return {"format": "sx-edl", "version": 1, "module": module, "asset_id": asset.id, "source": str(asset.path),
            "fingerprint": asset.fingerprint, "duration": float(info["duration"]), "fps": info.get("fps"),
            "created": time.strftime("%Y-%m-%dT%H:%M:%S"), "settings": settings, "edits": number(edits), **extra}


def clean(edits: list[dict], duration: float) -> list[dict]:
    """Validate edits coming back from the UI (adjusted ranges / statuses)."""
    out = []
    for e in edits:
        a, b = float(e["start"]), float(e["end"])
        if not (0 <= a < b) or a > duration:
            raise ValueError(f"Bad edit {a:.2f}–{b:.2f}s")
        st = e.get("status", "review")
        if st not in STATUSES:
            raise ValueError(f"Bad status {st}")
        out.append({**e, "start": round(a, 3), "end": round(min(b, duration), 3), "status": st})
    return out


def removed(edits: list[dict]) -> list[list[float]]:
    return [[e["start"], e["end"]] for e in edits if e.get("status") == "remove"]


def keeps(edits: list[dict], duration: float) -> list[list[float]]:
    cuts = silence_cut.validate_cuts(removed(edits), duration) if removed(edits) else []
    return silence_cut.keeps_from_cuts(cuts, duration)


def zooms(edits: list[dict], kept: list[list[float]], zoom: float) -> list[float]:
    """Smart jump cuts: after a cut that stays inside one shot (edit["jump"]), the next piece alternates between
    100% and `zoom` so the jump looks like a camera change instead of a glitch."""
    jumps = {round(e["end"], 3) for e in edits if e.get("status") == "remove" and e.get("jump")}
    out, z = [], 1.0
    for a, _ in kept:
        if any(abs(a - j) < 0.06 for j in jumps):
            z = zoom if z == 1.0 else 1.0
        out.append(z)
    return out


# ---------------- storage (per asset and module) ----------------
def path(cache: Path, module: str) -> Path:
    if module not in MODULES:
        raise ValueError("module must be silence or autocut")
    return cache / f"edl-{module}.json"


def save(cache: Path, d: dict) -> dict:
    cache.mkdir(parents=True, exist_ok=True)
    f = path(cache, d["module"])
    tmp = f.with_suffix(".part")
    tmp.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
    tmp.replace(f)
    return d


def load(cache: Path, module: str) -> dict | None:
    f = path(cache, module)
    return json.loads(f.read_text(encoding="utf-8")) if f.exists() else None


# ---------------- exports ----------------
def _tc(t: float, fps: float) -> str:
    tb, _, real = auto_cut._rate(fps)
    n = int(round(t * real))
    return f"{n // (tb * 3600):02d}:{n // (tb * 60) % 60:02d}:{n // tb % 60:02d}:{n % tb:02d}"


def cmx3600(name: str, src: Path, kept: list[list[float]], fps: float, has_video: bool, has_audio: bool) -> str:
    """CMX3600 EDL of the kept parts (Premiere Pro: File > Import, pick the source clip when asked)."""
    track = ("V" if has_video else "") + ("A" if has_audio and not has_video else "")
    if has_video and has_audio:
        track = "B"   # both video and audio
    lines = [f"TITLE: {name}", "FCM: NON-DROP FRAME", ""]
    rec = 0.0
    for i, (a, b) in enumerate(kept, 1):
        lines.append(f"{i:03d}  AX       {track:<5} C        {_tc(a, fps)} {_tc(b, fps)} {_tc(rec, fps)} {_tc(rec + b - a, fps)}")
        lines.append(f"* FROM CLIP NAME: {src.name}")
        lines.append("")
        rec += b - a
    return "\n".join(lines)


def check_xml(text: str, kept: list[list[float]], info: dict) -> dict:
    """Structural check of the Premiere XML: it parses, every clip points inside the source, clips follow each
    other without gaps, and the sequence length equals the kept time."""
    root = ET.fromstring(text.split("\n", 2)[2] if text.startswith("<?xml") else text)
    if root.tag != "xmeml":
        raise ValueError("not an xmeml document")
    _, _, real = auto_cut._rate(float(info.get("fps") or 30.0))
    total = int(round(float(info["duration"]) * real))
    seq = root.find("sequence")
    vt = seq.find("media/video/track") if seq.find("media/video") is not None else seq.find("media/audio/track")
    clips = vt.findall("clipitem")
    pos = 0
    for c in clips:
        s, e, i, o = (int(c.findtext(k)) for k in ("start", "end", "in", "out"))
        if s != pos or e - s != o - i or i < 0 or o > total:
            raise ValueError(f"clip {c.get('id')} is out of place")
        pos = e
    if int(seq.findtext("duration")) != pos:
        raise ValueError("sequence length does not match its clips")
    return {"clips": len(clips), "frames": pos, "ok": True}


def export_files(fmt: str, d: dict, src: Path, info: dict, out: Path) -> dict:
    kept = keeps(d["edits"], float(info["duration"]))
    if not kept:
        raise ValueError("Nothing would be left of the video.")
    fps = float(info.get("fps") or 30.0)
    out.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "xml":
        text = auto_cut.premiere_xml(src, info, kept, out.stem)
        report = check_xml(text, kept, info)
        out.write_text(text, encoding="utf-8")
        return {"output": str(out), "pieces": len(kept), "check": report}
    if fmt == "edl":
        out.write_text(cmx3600(out.stem, src, kept, fps, info.get("kind") == "video", bool(info.get("has_audio"))),
                       encoding="utf-8")
        return {"output": str(out), "pieces": len(kept)}
    if fmt == "json":
        out.write_text(json.dumps({**d, "keeps": kept}, ensure_ascii=False, indent=1), encoding="utf-8")
        return {"output": str(out), "pieces": len(kept)}
    raise ValueError("format must be video, xml, edl or json")
