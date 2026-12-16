"""SX Analysis Engine: the analysis Silence & Cut and Auto Cut share, done once per file and cached.

* Audio Analyzer  - the sound decoded once to 16 kHz mono (int16 on disk), loudness per 10 ms frame (dBFS).
* VAD Engine      - Silero voice activity detection (ships with faster-whisper; small, runs on the CPU).
* Scene Detector  - one FFmpeg pass over a small copy of the picture: shot changes, black frames, frozen frames.
* Timeline helpers - snapping cut edges to quiet points, never inside detected speech.

Everything is cached in the asset's cache folder under a key of the file's fingerprint and the analysis version,
so the second tool (or the second run with other settings) does not decode or analyse again.
CPU vs GPU: VAD and loudness are cheap on the CPU; only video decoding for the scene pass may use NVDEC (CUDA),
with a CPU fallback.
"""
from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Callable

import numpy as np

from sx_engine.media import ff

log = logging.getLogger(__name__)
VERSION = 3
SR = 16000
HOP = 0.01                      # one loudness frame = 10 ms
FLOOR_DB = -90.0
Progress = Callable[[float, str], None]


def _key(info: dict) -> str:
    return f"v{VERSION}-{info.get('fingerprint') or int(float(info.get('duration') or 0) * 1000)}"


def _say(p: Progress | None, f: float, msg: str):
    if p:
        p(f, msg)


# ---------------- Audio Analyzer ----------------
def pcm(src: Path, info: dict, cache: Path, cancelled: Callable[[], bool] | None = None,
        progress: Progress | None = None) -> np.ndarray:
    """The sound as 16 kHz mono int16 (memory-mapped from the cache: a 2-hour file is ~230 MB on disk, not in RAM)."""
    if not info.get("has_audio"):
        raise ValueError("This file has no audio.")
    f = cache / f"audio16k-{_key(info)}.npy"
    if not f.exists():
        cache.mkdir(parents=True, exist_ok=True)
        dur = float(info.get("duration") or 0)
        _say(progress, 0.0, "Reading the sound…")
        raw = ff.run(["-i", str(src), "-vn", "-ac", "1", "-ar", str(SR), "-f", "s16le", "pipe:1"], capture=True,
                     timeout=4 * 3600, duration=dur or None,
                     on_progress=(lambda x: _say(progress, x, f"Reading the sound… {x:.0%}")) if dur else None,
                     cancelled=cancelled)
        tmp = f.with_suffix(".part.npy")
        np.save(tmp, np.frombuffer(raw, dtype=np.int16))
        tmp.replace(f)
    return np.load(f, mmap_mode="r")


def levels(x: np.ndarray, cache: Path, info: dict) -> np.ndarray:
    """Loudness (RMS, dBFS) of every 10 ms frame, computed in chunks (low memory) and cached."""
    f = cache / f"levels-{_key(info)}.npy"
    if f.exists():
        return np.load(f)
    hop = int(SR * HOP)
    n = len(x) // hop
    out = np.empty(n, dtype=np.float32)
    step = hop * 6000                       # one minute at a time
    for i in range(0, n * hop, step):
        seg = np.asarray(x[i:min(i + step, n * hop)], dtype=np.float32) / 32768.0
        fr = seg.reshape(-1, hop)
        rms = np.sqrt((fr * fr).mean(axis=1) + 1e-12)
        out[i // hop:i // hop + len(fr)] = np.maximum(20 * np.log10(rms), FLOOR_DB)
    np.save(f, out)
    return out


# ---------------- VAD Engine ----------------
def speech(x: np.ndarray, cache: Path, info: dict, cancelled: Callable[[], bool] | None = None,
           progress: Progress | None = None) -> list[list[float]]:
    """Speech parts [[start, end], ...] in seconds from Silero VAD's own per-window speech probability (32 ms).
    Silero's ready-made timestamps pad and bridge every short pause, which hides the pauses we want to find, so
    the parts are built here: speech starts at p >= 0.5, ends below 0.35, gaps under 100 ms are joined, 30 ms pad.
    Run 10 minutes at a time (cancellable)."""
    f = cache / f"vad-{_key(info)}.json"
    if f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    from faster_whisper.vad import get_vad_model
    model = get_vad_model()
    win = 512                               # Silero's window at 16 kHz = 32 ms
    chunk = SR * 600
    probs: list[np.ndarray] = []
    total = len(x)
    for i in range(0, total, chunk):
        if cancelled and cancelled():
            raise ff.FFmpegError("cancelled")
        _say(progress, i / max(total, 1), f"Finding speech (voice detection)… {i / max(total, 1):.0%}")
        seg = np.asarray(x[i:i + chunk], dtype=np.float32) / 32768.0
        seg = np.pad(seg, (0, (-len(seg)) % win))
        probs.append(np.asarray(model(seg), dtype=np.float32).reshape(-1))
    pr = np.concatenate(probs) if probs else np.zeros(0, np.float32)
    np.save(cache / f"vadprob-{_key(info)}.npy", pr)
    step = win / SR
    out: list[list[float]] = []
    on, start = False, 0
    for k, v in enumerate(pr):
        if not on and v >= 0.5:
            on, start = True, k
        elif on and v < 0.35:
            on = False
            out.append([start * step, k * step])
    if on:
        out.append([start * step, len(pr) * step])
    joined: list[list[float]] = []
    for a, b in out:
        if joined and a - joined[-1][1] < 0.1:
            joined[-1][1] = b
        elif b - a >= 0.08:
            joined.append([a, b])
    dur = total / SR
    res = [[round(max(0.0, a - 0.03), 3), round(min(dur, b + 0.03), 3)] for a, b in joined]
    f.write_text(json.dumps(res), encoding="utf-8")
    return res


def audio_analysis(src: Path, info: dict, cache: Path, *, use_vad: bool = True,
                   cancelled: Callable[[], bool] | None = None, progress: Progress | None = None) -> dict:
    """PCM + loudness + (optional) VAD: the shared input of both tools."""
    x = pcm(src, info, cache, cancelled, (lambda f, m: _say(progress, 0.4 * f, m)) if progress else None)
    lv = levels(x, cache, info)
    sp = speech(x, cache, info, cancelled, (lambda f, m: _say(progress, 0.4 + 0.55 * f, m)) if progress else None) if use_vad else []
    return {"levels": lv, "speech": sp, "duration": len(x) / SR}


def peaks(lv: np.ndarray, buckets: int = 3000) -> list[float]:
    """A light waveform for the timeline (0..1 per bucket) from the loudness frames — no extra decoding."""
    if not len(lv):
        return []
    amp = np.power(10.0, lv.astype(np.float64) / 20.0) * 1.41   # RMS -> about the peak
    n = min(buckets, len(amp))
    edges = np.linspace(0, len(amp), n + 1).astype(int)
    return np.round(np.minimum(np.maximum.reduceat(amp, edges[:-1]), 1.0), 3).tolist()


# ---------------- Timeline helpers ----------------
def runs(mask: np.ndarray, min_frames: int) -> list[tuple[int, int]]:
    """[start, end) frame runs where mask is True, at least min_frames long."""
    if not len(mask):
        return []
    d = np.diff(np.concatenate([[0], mask.astype(np.int8), [0]]))
    starts, ends = np.flatnonzero(d == 1), np.flatnonzero(d == -1)
    return [(int(a), int(b)) for a, b in zip(starts, ends) if b - a >= min_frames]


def subtract(spans: list[list[float]], holes: list[list[float]], pad: float = 0.0) -> list[list[float]]:
    """spans minus holes (each hole grown by pad): used so a cut never lands inside speech."""
    out = []
    hs = sorted([max(0.0, a - pad), b + pad] for a, b in holes)
    for a, b in spans:
        pieces = [[a, b]]
        for ha, hb in hs:
            if hb <= a or ha >= b:
                continue
            nxt = []
            for pa, pb in pieces:
                if hb <= pa or ha >= pb:
                    nxt.append([pa, pb])
                    continue
                if ha > pa:
                    nxt.append([pa, ha])
                if hb < pb:
                    nxt.append([hb, pb])
            pieces = nxt
        out += pieces
    return out


def overlaps(a: float, b: float, spans: list[list[float]]) -> float:
    return sum(max(0.0, min(b, y) - max(a, x)) for x, y in spans)


def snap_quiet(t: float, lv: np.ndarray, reach: float = 0.06) -> float:
    """Move a cut edge to the quietest 10 ms frame within ±reach seconds (audio continuity: cut where it is quiet)."""
    if not len(lv):
        return t
    i = int(round(t / HOP))
    r = int(round(reach / HOP))
    lo, hi = max(0, i - r), min(len(lv), i + r + 1)
    if hi <= lo:
        return t
    return round((lo + int(np.argmin(lv[lo:hi]))) * HOP, 3)


# ---------------- Scene Detector ----------------
_PTS = re.compile(r"pts_time:([\d.]+)")
_SCORE = re.compile(r"lavfi\.scene_score=([\d.]+)")
_BLACK = re.compile(r"black_start:([\d.]+) black_end:([\d.]+)")
_FREEZE_S = re.compile(r"freeze_start: ([\d.]+)")
_FREEZE_E = re.compile(r"freeze_end: ([\d.]+)")


def visual(src: Path, info: dict, cache: Path, *, hw: bool = False, cancelled: Callable[[], bool] | None = None,
           progress: Progress | None = None) -> dict:
    """Shot changes (with a 0..1 score), black stretches and frozen stretches, from one pass over a 320 px copy."""
    if info.get("kind") != "video":
        return {"shots": [], "black": [], "freeze": []}
    f = cache / f"visual-{_key(info)}.json"
    if f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    dur = float(info.get("duration") or 0)
    vf = ("scale=320:-2,blackdetect=d=0.2:pix_th=0.10,freezedetect=n=0.001:d=1.5,"
          "select='gt(scene\\,0.30)',metadata=print")
    tries = ([["-hwaccel", "cuda"]] if hw else []) + [[]]
    text, last = "", None
    for pre in tries:
        try:
            text = _stderr([*pre, "-i", str(src), "-an", "-vf", vf, "-f", "null", "-"], dur, cancelled, progress)
            break
        except ff.FFmpegError as e:
            if str(e) == "cancelled":
                raise
            last = e
            log.warning("scene pass %s failed: %s", pre or "cpu", e)
    else:
        raise last or ff.FFmpegError("scene detection failed")
    shots, cur = [], None
    for line in text.splitlines():
        m = _PTS.search(line)
        if m and "frame:" in line:
            cur = float(m.group(1))
        s = _SCORE.search(line)
        if s and cur is not None:
            shots.append([round(cur, 3), round(float(s.group(1)), 3)])
    black = [[round(float(a), 3), round(float(b), 3)] for a, b in _BLACK.findall(text)]
    fs = [float(v) for v in _FREEZE_S.findall(text)]
    fe = [float(v) for v in _FREEZE_E.findall(text)]
    freeze = [[round(a, 3), round(fe[i] if i < len(fe) else dur, 3)] for i, a in enumerate(fs)]
    out = {"shots": shots, "black": black, "freeze": freeze}
    f.write_text(json.dumps(out), encoding="utf-8")
    return out


def _stderr(args: list[str], dur: float, cancelled, progress) -> str:
    """FFmpeg with its log captured and progress read from it (the analysis filters print to the log)."""
    import subprocess
    import threading
    proc = subprocess.Popen([ff._bin("ffmpeg"), "-hide_banner", "-nostdin", "-loglevel", "info", *args],
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, creationflags=ff.NO_WINDOW)
    lines: list[str] = []
    tre = re.compile(r"time=(\d+):(\d+):([\d.]+)")

    def read():
        for raw in iter(proc.stderr.readline, b""):
            s = raw.decode("utf-8", "replace")
            lines.append(s)
            m = tre.search(s)
            if m and dur and progress:
                t = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
                progress(min(t / dur, 1.0), f"Looking at the picture (shots, black, freeze)… {min(t / dur, 1):.0%}")
    th = threading.Thread(target=read, daemon=True)
    th.start()
    while proc.poll() is None:
        if cancelled and cancelled():
            proc.kill()
            raise ff.FFmpegError("cancelled")
        th.join(0.25)
    th.join(2)
    if proc.returncode != 0:
        raise ff.FFmpegError("".join(lines[-15:]))
    return "".join(lines)
