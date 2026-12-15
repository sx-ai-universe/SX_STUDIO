"""Silence & Cut: find pauses, let the user review every cut, then render a new video without them."""
from __future__ import annotations

import logging
import time
from pathlib import Path
from typing import Callable

from sx_engine.media import derive, ff

log = logging.getLogger(__name__)
MAX_SEGMENTS = 600


def plan(silences: list[list[float]], duration: float, padding: float = 0.15, min_cut: float = 0.3) -> dict:
    """Cuts = silent parts shrunk by `padding` on both sides (so words are not clipped).
    Cuts shorter than `min_cut` after padding are not worth it and are dropped."""
    cuts = []
    for a, b in silences:
        s = 0.0 if a <= 0.01 else a + padding  # silence at the very start/end: cut all of it
        e = duration if b >= duration - 0.01 else b - padding
        if e - s >= min_cut:
            cuts.append([round(s, 3), round(e, 3)])
    return {"duration": duration, "padding": padding, "min_cut": min_cut, "cuts": cuts, **summary(cuts, duration)}


def keeps_from_cuts(cuts: list[list[float]], duration: float) -> list[list[float]]:
    keeps, t = [], 0.0
    for a, b in sorted(cuts):
        a, b = max(0.0, a), min(duration, b)
        if a - t > 0.04:
            keeps.append([round(t, 3), round(a, 3)])
        t = max(t, b)
    if duration - t > 0.04:
        keeps.append([round(t, 3), round(duration, 3)])
    return keeps


def summary(cuts: list[list[float]], duration: float) -> dict:
    removed = sum(max(0.0, min(b, duration) - max(a, 0.0)) for a, b in cuts)
    return {"removed_seconds": round(removed, 2), "new_duration": round(max(duration - removed, 0), 2),
            "cut_count": len(cuts)}


def validate_cuts(cuts: list[list[float]], duration: float) -> list[list[float]]:
    out = []
    for c in cuts:
        if len(c) != 2:
            raise ValueError("Each cut needs a start and an end")
        a, b = float(c[0]), float(c[1])
        if a < 0 or b <= a or a > duration:
            raise ValueError(f"Bad cut {a:.2f}–{b:.2f}s")
        out.append([a, min(b, duration)])
    out.sort()
    if len(keeps_from_cuts(out, duration)) > MAX_SEGMENTS:
        raise ValueError(f"Too many pieces (max {MAX_SEGMENTS}). Use a longer minimum silence.")
    if not keeps_from_cuts(out, duration):
        raise ValueError("Nothing would be left of the video.")
    return out


def detect(src: Path, info: dict, noise_db: float, min_silence: float, padding: float, min_cut: float) -> dict:
    r = derive.silence(src, info, noise_db, min_silence)
    p = plan(r["silences"], float(info["duration"]), padding, min_cut)
    return {**p, "noise_db": noise_db, "min_silence": min_silence, "silences": r["silences"]}


def render(src: Path, info: dict, cuts: list[list[float]], out: Path, encoding: dict, *, hw_decode: bool = False,
           on_progress: Callable[[float, str], None] | None = None, cancelled: Callable[[], bool] | None = None) -> dict:
    """New video made of the kept parts (frame-accurate trim + concat, 10 ms audio fades so cuts don't click)."""
    if out.resolve() == src.resolve():
        raise ValueError("The output must be a new file; the original is never overwritten.")
    dur = float(info["duration"])
    keeps = keeps_from_cuts(validate_cuts(cuts, dur), dur)
    has_v, has_a = info.get("kind") == "video", bool(info.get("has_audio"))
    parts, labels = [], []
    for i, (a, b) in enumerate(keeps):
        seg = ""
        if has_v:
            parts.append(f"[0:v]trim=start={a}:end={b},setpts=PTS-STARTPTS[v{i}]")
            seg += f"[v{i}]"
        if has_a:
            fo = max(b - a - 0.01, 0)
            parts.append(f"[0:a]atrim=start={a}:end={b},asetpts=PTS-STARTPTS,"
                         f"afade=t=in:d=0.01,afade=t=out:st={fo:.3f}:d=0.01[a{i}]")
            seg += f"[a{i}]"
        labels.append(seg)
    n = len(keeps)
    parts.append("".join(labels) + f"concat=n={n}:v={int(has_v)}:a={int(has_a)}" + ("[vc]" if has_v else "") + ("[ac]" if has_a else ""))
    if has_v:
        parts.append("[vc]format=yuv420p[vo]")
    fc = ";".join(parts)
    out.parent.mkdir(parents=True, exist_ok=True)
    script = out.with_name(out.stem + ".filter.txt")
    script.write_text(fc, encoding="utf-8")  # long graphs go through a file (Windows command-line limit)
    tmp = out.with_name(out.stem + ".part" + out.suffix)
    maps = (["-map", "[vo]"] if has_v else []) + (["-map", "[ac]"] if has_a else [])
    audio = ["-c:a", "aac", "-b:a", "192k"] if has_a else []
    new_dur = sum(b - a for a, b in keeps)
    attempts = []
    if has_v and encoding.get("hardware") and encoding.get("video_codec") == "h264_nvenc":
        attempts.append(("h264_nvenc", ["-hwaccel", "cuda"] if hw_decode else [],
                         ["-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "19", "-b:v", "0"]))
    attempts.append(("libx264" if has_v else "aac", [], ["-c:v", "libx264", "-preset", "medium", "-crf", "18"] if has_v else []))
    say = on_progress or (lambda *_: None)
    errors = []
    t0 = time.time()
    try:
        for name, pre, vargs in attempts:
            try:
                ff.run([*pre, "-i", str(src), "-/filter_complex", str(script), *maps, *vargs, *audio,
                        "-movflags", "+faststart", str(tmp)], duration=new_dur,
                       on_progress=lambda x: say(x, f"Rendering with {name}… {round(x * 100)}%"),
                       cancelled=cancelled, timeout=12 * 3600)
                tmp.replace(out)
                took = time.time() - t0
                return {"output": str(out), "encoder": name, "fallback": bool(errors),
                        "fallback_reason": errors[0] if errors else None, "pieces": n,
                        "old_duration": round(dur, 2), "new_duration": round(new_dur, 2),
                        "seconds": round(took, 1), "realtime_x": round(new_dur / max(took, 0.01), 2)}
            except ff.FFmpegError as e:
                tmp.unlink(missing_ok=True)
                if str(e) == "cancelled":
                    raise
                log.warning("%s failed: %s", name, e)
                errors.append(f"{name}: {str(e)[-300:]}")
        raise ff.FFmpegError("All encoders failed. " + " | ".join(errors))
    finally:
        script.unlink(missing_ok=True)
        tmp.unlink(missing_ok=True)
