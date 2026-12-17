"""Caption tracks: create from Whisper or SRT, edit, export SRT/VTT, preview, burn into a new video."""
from __future__ import annotations

import json
import re
import time
from pathlib import Path

from sqlalchemy import select

from sx_engine.ai import asr
from sx_engine.captions import burn as cburn
from sx_engine.captions import cues as C
from sx_engine.captions import polish, spelling
from sx_engine.core.config import settings
from sx_engine.core.jobs import Job, jobs
from sx_engine.media.library import cache_of
from sx_engine.projects.db import Activity, Asset, CaptionTrack, SessionLocal, utcnow


def _asset(asset_id: str) -> tuple[Asset, dict]:
    with SessionLocal() as s:
        a = s.get(Asset, asset_id)
        if a is None:
            raise KeyError("asset")
        return a, json.loads(a.probe_json or "{}")


def _source(asset_id: str) -> tuple[Path, dict, Asset]:
    a, info = _asset(asset_id)
    p = Path(a.path)
    if not p.is_file():
        raise FileNotFoundError("The original file is missing. Relink it in Assets first.")
    return p, info, a


def to_dict(t: CaptionTrack, with_cues: bool = True) -> dict:
    cues = json.loads(t.cues_json or "[]")
    d = {"id": t.id, "asset_id": t.asset_id, "name": t.name, "language": t.language, "source": t.source,
         "model_id": t.model_id, "count": len(cues), "style": cburn.CaptionStyle.from_dict(json.loads(t.style_json or "{}")).to_dict(),
         "created_at": t.created_at.isoformat(), "updated_at": t.updated_at.isoformat() if t.updated_at else None}
    d["layers"] = json.loads(t.layers_json or "[]")
    if with_cues:
        d["cues"] = cues
    return d


def list_tracks(asset_id: str | None = None) -> list[dict]:
    with SessionLocal() as s:
        q = select(CaptionTrack).order_by(CaptionTrack.updated_at.desc())
        if asset_id:
            q = q.where(CaptionTrack.asset_id == asset_id)
        return [to_dict(t, with_cues=False) for t in s.scalars(q)]


def get(track_id: str) -> dict:
    with SessionLocal() as s:
        t = s.get(CaptionTrack, track_id)
        if t is None:
            raise KeyError("track")
        return to_dict(t)


def _save_new(asset_id: str, cues: list[dict], name: str, source: str, language: str | None = None,
              model_id: str | None = None, style: dict | None = None) -> dict:
    with SessionLocal() as s:
        a = s.get(Asset, asset_id)
        if a is None:
            raise KeyError("asset")
        t = CaptionTrack(asset_id=asset_id, name=name[:200], source=source, language=language, model_id=model_id,
                         cues_json=json.dumps(cues, ensure_ascii=False),
                         style_json=json.dumps(cburn.CaptionStyle.from_dict(style).to_dict()))
        s.add(t)
        s.add(Activity(project_id=a.project_id, kind="captions_created"))
        s.commit()
        return to_dict(t)


def update(track_id: str, *, cues: list[dict] | None = None, style: dict | None = None, name: str | None = None,
           layers: list[dict] | None = None) -> dict:
    with SessionLocal() as s:
        t = s.get(CaptionTrack, track_id)
        if t is None:
            raise KeyError("track")
        if cues is not None:
            C.validate(cues)
            a = s.get(Asset, t.asset_id)
            t.cues_json = json.dumps(C.normalize(cues, a.duration if a else None), ensure_ascii=False)
        if style is not None:
            t.style_json = json.dumps(cburn.CaptionStyle.from_dict(style).to_dict())
        if name:
            t.name = name[:200]
        if layers is not None:
            from sx_engine.captions import layers as L
            a = s.get(Asset, t.asset_id)
            t.layers_json = json.dumps(L.clean(layers, a.duration if a else None), ensure_ascii=False)
        t.updated_at = utcnow()
        s.commit()
        return to_dict(t)


def remove(track_id: str) -> None:
    with SessionLocal() as s:
        t = s.get(CaptionTrack, track_id)
        if t is None:
            raise KeyError("track")
        s.delete(t)
        s.commit()


# ---------------- create ----------------
def transcriber(asset_id: str, rec: dict, language: str = "auto", model_id: str | None = None, fast: bool = False):
    """Validate and return (source path, info, asset, model id, get) where get(job) gives Whisper's result with word
    timings, cached per file / model / language so a second use (captions, Auto Cut) does not run Whisper again."""
    p, info, a = _source(asset_id)
    if not info.get("has_audio"):
        raise ValueError("This file has no audio to transcribe.")
    if language not in asr.LANGS:
        raise ValueError("language must be auto, bn or en")
    if model_id:
        from sx_engine.models import manager
        if not manager.is_installed(model_id):
            raise RuntimeError(f"{model_id} is not installed.")
        t = rec["transcription"]
        mid, device, ct = model_id, t["device"], t["compute_type"]
        only = (manager.spec(model_id) or {}).get("language")
        if only and language in ("bn", "en") and only != language:
            # a Bangla-only model on English speech (or the other way) writes the wrong script: use the right one
            mid, device, ct = asr.pick_model(rec, asr.LANGS[language])
    else:
        mid, device, ct = asr.pick_model(rec, asr.LANGS[language])
    cache = cache_of(asset_id) / f"transcript-v{asr.PIPELINE}-{mid}-{language}{'-fast' if fast else ''}-{a.fingerprint or 'x'}.json"

    def get(job: Job) -> dict:
        if cache.exists():
            r = json.loads(cache.read_text(encoding="utf-8"))
            r["reused"] = True
            return r
        r = asr._transcribe(job, p, mid, device, ct, asr.LANGS[language], fast)
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_text(json.dumps(r, ensure_ascii=False), encoding="utf-8")
        return r
    return p, info, a, mid, get


class _Part:
    """A job seen through a window of its progress bar (0..1 inside maps to lo..hi)."""

    def __init__(self, job: Job, lo: float, hi: float):
        self._job, self._lo, self._hi = job, lo, hi
        self._cancel = job._cancel

    def update(self, progress, message=None):
        p = None if progress is None else self._lo + (self._hi - self._lo) * progress
        return self._job.update(p, message)

    def __getattr__(self, name):
        return getattr(self._job, name)


def start_auto(asset_id: str, rec: dict, language: str = "auto", model_id: str | None = None,
               max_chars: int = 42, fast: bool = False) -> Job:
    """Background job: Whisper transcription (word timings) → readable caption lines → saved track."""
    p, info, a, mid, get = transcriber(asset_id, rec, language, model_id, fast)

    def run(job: Job) -> dict:
        ai = polish.available() and language in ("bn", "auto")
        # one bar from 0 to 100% for the whole job: listening, then the AI, then the lines
        r = get(_Part(job, 0.0, 0.6 if ai else 0.97))
        segments, polished = r["segments"], 0
        if r["language"] == "bn" and polish.available():
            # English words back to English, misspellings fixed — read by a local AI before any line is made
            from sx_engine.ai import asr
            asr.unload()  # free the GPU for the language model
            job.update(0.6, "Starting the AI that writes English words in English… (about a minute)")
            segments, report = polish.polish(
                segments, progress=lambda f: job.update(0.65 + 0.32 * f, f"AI: English words to English… {f:.0%}"),
                cancelled=job._cancel.is_set)
            polished = sum(len(x["changes"]) for x in report)
        job.update(0.99, "Splitting into caption lines…")
        cues = C.build(segments, max_chars=max_chars)
        fixed = 0
        if r["language"] == "bn":
            job.update(0.995, "Fixing Bangla spelling…")
            cues, report = spelling.fix_cues(cues)
            fixed = sum(len(x["changes"]) for x in report)
        track = _save_new(asset_id, cues, f"{r['language'].upper()} captions ({mid.replace('whisper-', '')})", "whisper",
                          r["language"], mid)
        return {"track_id": track["id"], "count": len(cues), "language": r["language"],
                "language_probability": r["language_probability"], "model_id": mid, "device": r["device"],
                "speed_x": r["speed_x"], "processing_seconds": r["processing_seconds"], "reused": r.get("reused", False), "spelling_fixed": fixed, "ai_fixed": polished}
    return jobs.submit("captions", f"Captions for {p.name}", run, target=f"captions:{asset_id}")


def start_ai_fix(track_id: str, rec: dict, lines: dict[int, list[str]]) -> Job:
    """AI suggestions for the given lines ({line index: its doubtful words}); see aifix.py. Nothing is changed here:
    the editor shows the suggestions and the user accepts them."""
    from sx_engine.captions import aifix

    if not aifix.available():
        raise RuntimeError("The caption AI (Gemma 3 12B) is not installed. Install it in the AI Model Manager.")
    tr = get(track_id)
    p, info, _ = _source(tr["asset_id"])
    if not info.get("has_audio"):
        raise ValueError("This file has no audio to listen to.")
    existing = jobs.active_for(f"aifix:{track_id}")
    if existing:
        return existing
    cues = tr["cues"]
    return jobs.submit("captions-aifix", f"AI fix for {len(lines)} caption line(s)",
                       lambda job: aifix.run(job, p, cues, sorted(lines), rec, lines), target=f"aifix:{track_id}")


def fix_spelling(track_id: str, apply: bool) -> dict:
    """What the spelling fixes would change in a track (and, with apply, change it)."""
    t = get(track_id)
    new, report = spelling.fix_cues(t["cues"])
    if apply and report:
        update(track_id, cues=new)
    return {"changes": report, "count": sum(len(x["changes"]) for x in report), "applied": bool(apply and report)}


_BANGLA = re.compile(r"[\u0980-\u09FF]")


def import_srt(asset_id: str, text: str, name: str = "Imported captions") -> dict:
    """SRT, VTT or JSON. Lines without word timing get estimated ones (instant), Bangla gets the spelling fixes."""
    _asset(asset_id)
    is_json = text.lstrip("\ufeff \r\n\t")[:1] in "[{"
    cues = C.parse_json(text) if is_json else C.parse_srt(text)
    cues = C.estimate_words(cues)
    fixed = 0
    if any(_BANGLA.search(c["text"]) for c in cues[:50]):
        cues, report = spelling.fix_cues(cues)
        fixed = sum(len(x["changes"]) for x in report)
    t = _save_new(asset_id, cues, name, "json" if is_json else "srt", "bn" if fixed or any(_BANGLA.search(c["text"]) for c in cues[:50]) else None)
    return {**t, "spelling_fixed": fixed}


def blank(asset_id: str) -> dict:
    a, _ = _asset(asset_id)
    return _save_new(asset_id, [], "Captions", "manual")


# ---------------- export ----------------
def _safe_name(s: str) -> str:
    s = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", s).strip(" .")
    return s[:120] or "captions"


def unique_path(folder: Path, stem: str, ext: str) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    p = folder / f"{_safe_name(stem)}{ext}"
    n = 2
    while p.exists():
        p = folder / f"{_safe_name(stem)} ({n}){ext}"
        n += 1
    return p


def export_text(track_id: str, fmt: str) -> tuple[str, str]:
    t = get(track_id)
    a, _ = _asset(t["asset_id"])
    stem = Path(a.name or a.path).stem
    if fmt == "json":
        body = C.to_json(t["cues"], t["name"])
    elif fmt == "txt":
        body = "\n".join(c["text"] for c in t["cues"]) + "\n"
    elif fmt == "ass":
        def ts(x: float) -> str:
            cs = int(round(x * 100)); return f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"
        body = ("[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\n\n[V4+ Styles]\n"
                "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, "
                "ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
                "Style: Default,Noto Sans Bengali,64,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,3,1,2,60,60,60,1\n\n"
                "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
                + "".join(f"Dialogue: 0,{ts(c['start'])},{ts(c['end'])},Default,,0,0,0,,{c['text'].replace(chr(10), chr(92) + 'N')}\n" for c in t["cues"]))
    elif fmt == "csv":
        import csv, io
        buf = io.StringIO(); w = csv.writer(buf)
        w.writerow(["#", "start", "end", "text"])
        for i, c in enumerate(t["cues"], 1):
            w.writerow([i, f"{c['start']:.3f}", f"{c['end']:.3f}", c["text"]])
        body = buf.getvalue()
    else:
        body = C.to_srt(t["cues"]) if fmt == "srt" else C.to_vtt(t["cues"])
    return body, f"{stem}.{fmt}"


def out_folder(folder: str | None) -> Path:
    """Where an export goes: the folder picked for this export, else the folder chosen in Settings."""
    if folder:
        from sx_engine.core import user_settings
        return Path(user_settings.check_folder(folder))
    return settings.exports_dir


def save_text(track_id: str, fmt: str, folder: str | None = None) -> str:
    body, filename = export_text(track_id, fmt)
    p = unique_path(out_folder(folder), Path(filename).stem, f".{fmt}")
    p.write_text(body, encoding="utf-8-sig" if fmt in ("srt", "csv") else "utf-8")  # BOM: Premiere reads Bangla SRT correctly
    return str(p)


def save_audio(track_id: str, fmt: str, folder: str | None = None) -> str:
    """The sound of the captioned video as MP3 / WAV / M4A (a new file; the video is not changed)."""
    from sx_engine.media import ff
    tr = get(track_id)
    p, info, a = _source(tr["asset_id"])
    if not info.get("has_audio"):
        raise ValueError("This file has no audio.")
    codec = {"mp3": ["-c:a", "libmp3lame", "-b:a", "320k"], "wav": ["-c:a", "pcm_s16le"], "m4a": ["-c:a", "aac", "-b:a", "256k"]}[fmt]
    out = unique_path(out_folder(folder), Path(a.name or p.name).stem, f".{fmt}")
    ff.run(["-i", str(p), "-vn", "-map", "0:a:0", *codec, str(out)])
    return str(out)


def preview(track_id: str, t: float, text: str | None = None, style: dict | None = None, width: int = 960) -> bytes:
    tr = get(track_id)
    p, info, _ = _source(tr["asset_id"])
    st = cburn.CaptionStyle.from_dict(style if style is not None else tr["style"])
    cue = next((c for c in tr["cues"] if c["start"] <= t < c["end"]), None)
    if text is None:
        text = cue["text"] if cue else None
    return cburn.preview(p, info, text, st, t, min(max(width, 160), 1920), cue)


def start_transparent(track_id: str, folder: str | None = None, with_xml: bool = False) -> Job:
    """Captions alone on a transparent background (.mov with alpha); with_xml also writes a Premiere/
    Resolve XML that puts the original video on V1 and the captions on V2."""
    tr = get(track_id)
    p, info, a = _source(tr["asset_id"])
    if info.get("kind") != "video":
        raise ValueError("Transparent captions need a video to match its size and length.")
    if not tr["cues"]:
        raise ValueError("There are no caption lines yet.")
    existing = jobs.active_for(f"alpha:{track_id}")
    if existing:
        return existing
    dest = out_folder(folder)
    stem = Path(a.name or a.path).stem
    out = unique_path(dest, f"{stem} - captions (transparent)", ".mov")
    st = cburn.CaptionStyle.from_dict(tr["style"])

    def run(job: Job) -> dict:
        t0 = time.time()
        r = cburn.transparent(info, tr["cues"], st, out, on_progress=lambda x, msg: job.update(x, msg),
                              cancelled=lambda: job.cancelled)
        if with_xml:
            from sx_engine.edit import auto_cut
            x = unique_path(dest, f"{stem} - captions", ".xml")
            x.write_text(auto_cut.premiere_xml(p, info, [[0.0, float(info["duration"])]], f"{stem} - captions", out),
                         encoding="utf-8")
            r["xml"] = str(x)
        r["seconds"] = round(time.time() - t0, 1)
        return r
    return jobs.submit("captions-alpha", f"Transparent captions for {p.name}", run, target=f"alpha:{track_id}")


def start_burn(track_id: str, encoding: dict, hw_decode: bool, folder: str | None = None) -> Job:
    tr = get(track_id)
    p, info, a = _source(tr["asset_id"])
    if info.get("kind") != "video":
        raise ValueError("Captions can only be burned into a video.")
    if not tr["cues"] and not tr.get("layers"):
        raise ValueError("There are no caption lines or layers yet.")
    existing = jobs.active_for(f"burn:{track_id}")
    if existing:
        return existing
    out = unique_path(out_folder(folder), f"{Path(a.name or a.path).stem} - captions", ".mp4")
    st = cburn.CaptionStyle.from_dict(tr["style"])

    def run(job: Job) -> dict:
        t0 = time.time()
        r = cburn.burn(p, info, tr["cues"], st, out, encoding, layers=tr.get("layers"), hw_decode=hw_decode,
                       on_progress=lambda x, msg: job.update(x, msg), cancelled=lambda: job.cancelled)
        r["seconds"] = round(time.time() - t0, 1)
        r["realtime_x"] = round(float(info["duration"]) / max(r["seconds"], 0.01), 2)
        return r
    return jobs.submit("burn", f"Burn captions into {p.name}", run, target=f"burn:{track_id}")
