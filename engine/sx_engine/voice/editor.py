"""Voice editor: a script is spoken sentence by sentence. Every sentence keeps all its takes (nothing is
overwritten), any sentence can be regenerated or replaced, then the chosen takes are joined with your pauses,
volume, speed, pitch, fades and trims into one file — through an Audio Studio multitrack project, so the result
can also be opened and edited further in Audio Studio."""
from __future__ import annotations

import time
import uuid
from pathlib import Path

import numpy as np

from sx_engine.audio import engine as A
from sx_engine.audio import project as P
from sx_engine.core.config import settings
from sx_engine.core.jobs import Job, jobs
from sx_engine.media import ff
from sx_engine.voice import service as S


def root() -> Path:
    d = settings.data_dir / "voice" / "segments"
    d.mkdir(parents=True, exist_ok=True)
    return d


def peaks(path: Path, n: int = 160) -> list[float]:
    raw = ff.run(["-i", str(path), "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"], capture=True)
    x = np.abs(np.frombuffer(raw, "<i2").astype(np.float32) / 32768)
    if not x.size:
        return []
    e = np.linspace(0, x.size, min(n, x.size) + 1).astype(int)
    return np.round(np.maximum.reduceat(x, e[:-1]), 3).tolist()


def start_segments(session: str | None, items: list[dict], voice: dict, language: str | None = None) -> Job:
    """items: [{index, text}] → a new take of each, kept next to the older takes."""
    v = S._clean_voice(voice)
    if not items:
        raise ValueError("No sentence to speak")
    sid = (session or uuid.uuid4().hex[:10])[:20]
    folder = root() / sid
    folder.mkdir(parents=True, exist_ok=True)

    def run(job: Job) -> dict:
        out = []
        for k, it in enumerate(items):
            text = str(it.get("text") or "").strip()
            if not text:
                continue
            wav, dur = S._speak(job, v, text, 0.02 + 0.95 * k / len(items), 0.02 + 0.95 * (k + 1) / len(items), language)
            take = len(list(folder.glob(f"{int(it['index']):04d}-*.wav"))) + 1
            dest = folder / f"{int(it['index']):04d}-{take:02d}.wav"
            wav.replace(dest)
            out.append({"index": int(it["index"]), "text": text, "take": take, "path": str(dest), "duration": dur, "peaks": peaks(dest),
                        "voice": v.get("label") or v.get("voice") or v.get("model"), "at": time.strftime("%H:%M:%S")})
        return {"session": sid, "segments": out}
    return jobs.submit("voice-segments", f"Speak {len(items)} sentence(s)", run, target=f"seg:{sid}:{uuid.uuid4().hex[:4]}")


def _inside(p: Path) -> bool:
    try:
        p.resolve().relative_to(root().resolve())
        return True
    except ValueError:
        return False


def file_for(path: str) -> Path:
    p = Path(path)
    if not _inside(p) or not p.is_file():
        raise KeyError(path)
    return p


def start_build(segments: list[dict], out: dict, name: str = "Voice edit", text: str = "") -> Job:
    """segments: [{path, pause_after, gain_db, speed, pitch, fade_in, fade_out, trim_start, trim_end}] in order."""
    if not segments:
        raise ValueError("Nothing to join")
    clips, t = [], 0.0
    for i, s in enumerate(segments):
        p = file_for(s["path"])
        dur = float(A.info_of(p)["duration"])
        a = max(0.0, min(float(s.get("trim_start", 0)), dur - 0.05))
        b = max(a + 0.05, dur - max(0.0, float(s.get("trim_end", 0))))
        c = {"path": str(p), "name": f"Sentence {i + 1}", "start": t, "src_in": a, "src_out": b, "gain_db": float(s.get("gain_db", 0)),
             "speed": float(s.get("speed", 1)), "pitch": float(s.get("pitch", 0)), "fade_in": float(s.get("fade_in", 0)), "fade_out": float(s.get("fade_out", 0))}
        clips.append(c)
        t += (b - a) / max(0.25, c["speed"]) + max(0.0, float(s.get("pause_after", 0.3)))
    proj = P.save({"name": name, "tracks": [{"name": "Voice", "voice": True, "clips": clips}]})
    o = A.clean_out(out)

    def run(job: Job) -> dict:
        tmp = root() / f"build-{uuid.uuid4().hex[:6]}.wav"
        try:
            job.update(0.05, "Joining the sentences…")
            P.mixdown(proj, tmp, on_progress=lambda x: job.update(0.05 + 0.6 * x, "Joining the sentences…"), cancelled=lambda: job.cancelled)
            dest = A.unique(Path(o["folder"]) if o.get("folder") else S.out_dir(), o.get("name") or name, A.FORMATS[o["format"]][0])
            job.update(0.7, "Format and loudness…")
            A.write(tmp, A.info_of(tmp), [], o, dest, cancelled=lambda: job.cancelled)
        finally:
            tmp.unlink(missing_ok=True)
        aid = A.add_to_library(dest)
        after = A.measure(dest, A.info_of(dest))
        A.remember({"module": "voice", "kind": "voice edit", "output": str(dest), "asset_id": aid, "provider": "editor",
                    "text": text[:500], "project": proj["id"], "after": after, "duration": A.info_of(dest)["duration"]})
        return {"output": str(dest), "asset_id": aid, "project_id": proj["id"], "after": after}
    return jobs.submit("voice-build", f"Join: {name}", run, target=f"build:{proj['id']}")
