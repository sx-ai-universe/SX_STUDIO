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
           on_progress: Callable[[float, str], None] | None = None, cancelled: Callable[[], bool] | None = None,
           fade: float = 0.01, crossfade: bool = False, zooms: list[float] | None = None) -> dict:
    """New video made of the kept parts (frame-accurate trim + concat).
    Audio at each cut: a short fade out / in (`fade` seconds), or with `crossfade` the two sides overlap for `fade`
    seconds (each piece borrows fade/2 from the cut on both sides, so the length and the picture stay in sync).
    `zooms`: a scale per kept piece (smart jump cuts: 1.0 or e.g. 1.1, centred)."""
    if out.resolve() == src.resolve():
        raise ValueError("The output must be a new file; the original is never overwritten.")
    dur = float(info["duration"])
    keeps = keeps_from_cuts(validate_cuts(cuts, dur), dur)
    has_v, has_a = info.get("kind") == "video", bool(info.get("has_audio"))
    fade = max(0.005, min(float(fade), 0.5))
    n = len(keeps)
    # a true crossfade needs every piece and every removed gap to be long enough to lend fade/2 on each side
    gaps = [keeps[i + 1][0] - keeps[i][1] for i in range(n - 1)]
    xf = crossfade and has_a and n > 1 and min(b - a for a, b in keeps) >= 3 * fade and min(gaps) >= fade
    w, h = int(info.get("width") or 0), int(info.get("height") or 0)
    parts, vlab, alab = [], [], []
    for i, (a, b) in enumerate(keeps):
        if has_v:
            z = (zooms[i] if zooms and i < len(zooms) else 1.0)
            # zoomed pieces: exact even size, centre crop back to the frame; every piece gets the same pixel
            # shape (setsar), or concat refuses them
            zf = (f",scale={round(w * z / 2) * 2}:{round(h * z / 2) * 2},crop={w}:{h}" if z > 1.001 and w and h else "")
            parts.append(f"[0:v]trim=start={a}:end={b},setpts=PTS-STARTPTS{zf},setsar=1[v{i}]")
            vlab.append(f"[v{i}]")
        if has_a:
            if xf:
                aa = a - (fade / 2 if i > 0 else 0)
                bb = b + (fade / 2 if i < n - 1 else 0)
                parts.append(f"[0:a]atrim=start={aa:.4f}:end={bb:.4f},asetpts=PTS-STARTPTS[a{i}]")
            else:
                fo = max(b - a - fade, 0)
                parts.append(f"[0:a]atrim=start={a}:end={b},asetpts=PTS-STARTPTS,"
                             f"afade=t=in:d={fade:.3f},afade=t=out:st={fo:.3f}:d={fade:.3f}[a{i}]")
            alab.append(f"[a{i}]")
    if has_a and xf:
        cur = "[a0]"
        for i in range(1, n):
            nxt = f"[x{i}]" if i < n - 1 else "[ac]"
            parts.append(f"{cur}[a{i}]acrossfade=d={fade:.3f}:c1=tri:c2=tri{nxt}")
            cur = nxt
    if has_v and has_a and not xf:
        parts.append("".join(v + a_ for v, a_ in zip(vlab, alab)) + f"concat=n={n}:v=1:a=1[vc][ac]")
    else:
        if has_v:
            parts.append("".join(vlab) + f"concat=n={n}:v=1:a=0[vc]")
        if has_a and not xf:
            parts.append("".join(alab) + f"concat=n={n}:v=0:a=1[ac]")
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
                return {"output": str(out), "encoder": name, "fallback": bool(errors), "crossfade": bool(xf),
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


# ---------------- Silence & Cut v2: waveform + VAD, every region reviewable ----------------
DEFAULTS = {
    "threshold_db": -40.0,   # quieter than this (dBFS) counts as silence
    "min_silence": 0.5,      # shorter quiet parts are natural pauses between words: left alone
    "long_pause": 1.5,       # a silence at least this long is a "long pause" (else "short pause")
    "retain": 0.25,          # this much of every pause is kept (half each side): natural pacing
    "pad_start": 0.05,       # extra kept after the speech before the cut
    "pad_end": 0.08,         # extra kept before the speech after the cut
    "low_volume": True,      # also find quiet-but-not-silent stretches with no speech (hum, room noise)
    "low_volume_db": 12.0,   # ...up to this many dB above the silence threshold
    "breaths": True,         # find breaths between sentences (listed for review, not removed unless approved)
    "remove_breaths": False,
    "use_vad": True,         # voice detection: a cut never goes into detected speech
    "fillers": False,        # transcript-based filler words (needs a transcript; separate control)
}


def analyze(audio: dict, settings: dict, words: list[dict] | None = None) -> tuple[list[dict], dict]:
    """Regions to review from the shared audio analysis (levels per 10 ms + VAD speech) and, if given, words."""
    from sx_engine.edit import analysis as A
    from sx_engine.edit import edl
    s = {**DEFAULTS, **{k: v for k, v in settings.items() if k in DEFAULTS}}
    lv, sp, dur = audio["levels"], audio["speech"] if s["use_vad"] else [], float(audio["duration"])
    thr = float(s["threshold_db"])
    minf = max(1, int(round(float(s["min_silence"]) / A.HOP)))
    edits: list[dict] = []
    stats = {"speech_seconds": round(sum(b - a for a, b in sp), 1), "speech_parts": len(sp)}

    def trimmed(a: float, b: float) -> list[list[float]]:
        """The removable part of a quiet stretch: minus speech (VAD), minus padding and the kept pause."""
        out = []
        for x, y in (A.subtract([[a, b]], sp, 0.03) if sp else [[a, b]]):
            keep = float(s["retain"]) / 2
            x2 = x if x <= 0.01 else x + float(s["pad_start"]) + keep           # start of file: cut it all
            y2 = y if y >= dur - 0.01 else y - float(s["pad_end"]) - keep         # end of file: cut it all
            if y2 - x2 >= 0.08:
                out.append([A.snap_quiet(x2, lv, 0.03), A.snap_quiet(y2, lv, 0.03)])
        return out

    quiet = lv < thr
    for fa, fb in A.runs(quiet, minf):
        a, b = fa * A.HOP, min(fb * A.HOP, dur)
        mean = float(lv[fa:fb].mean())
        long = b - a >= float(s["long_pause"])
        kind = "long pause" if long else "short pause"
        # clearer silence (far below the threshold) and no speech inside = more certain
        conf = 0.6 + 0.35 * min(1.0, (thr - mean) / 20.0) + (0.05 if long else 0)
        vad_hit = A.overlaps(a, b, sp) if sp else 0.0
        if vad_hit > 0.3 * (b - a):
            conf -= 0.25
        for x, y in trimmed(a, b):
            edits.append(edl.edit(kind, f"{kind}: {b - a:.2f}s quiet (avg {mean:.0f} dB)", "audio", x, y,
                                  confidence=conf, status="remove" if conf >= 0.7 else "review", src=[a, b]))
    if s["low_volume"] and sp:
        band = (lv >= thr) & (lv < thr + float(s["low_volume_db"]))
        speech_mask = _mask(sp, len(lv), A.HOP, 0.05)
        for fa, fb in A.runs(band & ~speech_mask, max(minf, int(0.8 / A.HOP))):
            a, b = fa * A.HOP, min(fb * A.HOP, dur)
            mean = float(lv[fa:fb].mean())
            for x, y in trimmed(a, b):
                edits.append(edl.edit("low volume", f"quiet sound, no speech ({mean:.0f} dB) for {b - a:.2f}s", "audio",
                                      x, y, confidence=0.55, status="review"))
    if s["breaths"] and sp:
        for (_, e1), (s2, _) in zip(sp, sp[1:]):
            gap = s2 - e1
            if not 0.15 <= gap <= 1.2:
                continue
            fa, fb = int(e1 / A.HOP), int(s2 / A.HOP)
            seg = lv[fa:fb]
            if not len(seg):
                continue
            loud = seg >= thr
            if loud.sum() * A.HOP >= 0.12 and float(seg.max()) < thr + 30:   # some sound, but not a word
                edits.append(edl.edit("breath", f"breath between sentences ({gap:.2f}s)", "audio", e1 + 0.02, s2 - 0.02,
                                      confidence=0.6, status="remove" if s["remove_breaths"] else "review"))
    if s["fillers"] and words:
        from sx_engine.edit import auto_cut
        for c in auto_cut.fillers(words):
            edits.append(edl.edit("filler", f"filler word “{c['text']}”", "transcript", c["start"], c["end"],
                                  confidence=0.9, status="remove", text=c["text"]))
    edits = _dedupe(edits)
    by: dict[str, int] = {}
    for e in edits:
        by[e["kind"]] = by.get(e["kind"], 0) + 1
    return edits, {**stats, "counts": by, "settings": s}


def _mask(spans: list[list[float]], n: int, hop: float, pad: float):
    import numpy as np
    m = np.zeros(n, dtype=bool)
    for a, b in spans:
        m[max(0, int((a - pad) / hop)):min(n, int((b + pad) / hop) + 1)] = True
    return m


def _dedupe(edits: list[dict]) -> list[dict]:
    """A region found twice (e.g. a breath inside a pause) is listed once: the more certain one wins."""
    out: list[dict] = []
    for e in sorted(edits, key=lambda e: (e["start"], -(e["confidence"] or 0))):
        if out and e["start"] < out[-1]["end"] - 0.02:
            p = out[-1]
            if (e["confidence"] or 0) > (p["confidence"] or 0) and e["end"] - e["start"] >= p["end"] - p["start"]:
                out[-1] = e
            continue
        out.append(e)
    return out
