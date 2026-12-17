"""Audio Studio helpers: mastering / user presets, clip tools (normalize, silence removal, sync) and beat detection."""
from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

import numpy as np

from sx_engine.audio import effects as E
from sx_engine.audio import engine as A
from sx_engine.media import ff

# ---------------------------------------------------------------- presets
_e = lambda eid, **p: {"id": eid, "on": True, "params": {**E.defaults(eid), **p}}  # noqa: E731
MASTERING: dict[str, dict] = {
    "YouTube": {"chain": [_e("highpass", freq=40), _e("eq5", b1=-1, b3=1, b4=1), _e("compressor", threshold=-18, ratio=2.5, makeup=1),
                          _e("limiter", ceiling=-1)], "out": {"lufs": -14, "true_peak": -1}},
    "Podcast": {"chain": [_e("highpass", freq=70), _e("noise", strength=8), _e("deesser", intensity=0.4),
                          _e("compressor", threshold=-20, ratio=3, makeup=2), _e("limiter", ceiling=-1)], "out": {"lufs": -16, "true_peak": -1, "channels": 1}},
    "Documentary": {"chain": [_e("highpass", freq=60), _e("clarity", amount=0.3), _e("compressor", threshold=-22, ratio=2, makeup=1),
                              _e("limiter", ceiling=-2)], "out": {"lufs": -23, "true_peak": -2}},
    "Cinematic": {"chain": [_e("lowshelf", freq=90, gain=2), _e("multiband", low=0.3, mid=0.2, high=0.2), _e("stereo", width=1.2),
                            _e("limiter", ceiling=-1)], "out": {"lufs": -24, "true_peak": -1}},
    "Social Media": {"chain": [_e("highpass", freq=80), _e("clarity", amount=0.5), _e("compressor", threshold=-16, ratio=4, makeup=3),
                               _e("limiter", ceiling=-1)], "out": {"lufs": -14, "true_peak": -1}},
    "Dialogue": {"chain": [_e("highpass", freq=80), _e("noise", strength=10), _e("plosive"), _e("deesser"), _e("presence", amount=0.4),
                           _e("compressor", threshold=-20, ratio=3), _e("limiter", ceiling=-1.5)], "out": {"lufs": -16, "true_peak": -1.5}},
    "Music": {"chain": [_e("eq7"), _e("multiband", low=0.25, mid=0.15, high=0.2), _e("saturation", drive=3, mix=0.2),
                        _e("stereo", width=1.1), _e("limiter", ceiling=-1)], "out": {"lufs": -14, "true_peak": -1}},
}


def _user_file() -> Path:
    return A.home() / "presets.json"


def presets() -> dict:
    try:
        user = json.loads(_user_file().read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        user = {}
    return {"mastering": MASTERING, "user": user}


def save_preset(name: str, chain: list[dict], out: dict | None) -> dict:
    name = name.strip()[:60]
    if not name:
        raise ValueError("Give the preset a name.")
    user = presets()["user"]
    user[name] = {"chain": E.clean_chain(chain), "out": out or {}}
    _user_file().write_text(json.dumps(user, ensure_ascii=False, indent=1), encoding="utf-8")
    return user[name]


def delete_preset(name: str) -> None:
    user = presets()["user"]
    user.pop(name, None)
    _user_file().write_text(json.dumps(user, ensure_ascii=False, indent=1), encoding="utf-8")


# ---------------------------------------------------------------- clip tools
def _pcm(path: str, start: float, dur: float, sr: int = 8000) -> np.ndarray:
    raw = ff.run(["-ss", f"{max(0, start):.3f}", "-t", f"{max(0.05, dur):.3f}", "-i", path, "-vn", "-ac", "1", "-ar", str(sr),
                  "-f", "f32le", "pipe:1"], capture=True, timeout=600)
    return np.frombuffer(raw, "<f4")


def peak_db(path: str, start: float, end: float) -> float:
    err = ff.run_capture_stderr(["-ss", f"{start:.3f}", "-t", f"{max(0.05, end - start):.3f}", "-i", path, "-vn",
                                 "-af", "astats=measure_overall=Peak_level:measure_perchannel=none", "-f", "null", "-"])
    m = re.findall(r"Peak level dB:\s*(-?[\d.]+|-inf)", err)
    if not m or "inf" in m[-1]:
        raise ValueError("This part is silent.")
    return float(m[-1])


def normalize_gain(path: str, start: float, end: float, target_db: float = -1.0) -> dict:
    p = peak_db(path, start, end)
    return {"peak_db": p, "gain_db": round(target_db - p, 2)}


def speech_spans(path: str, start: float, end: float, noise_db: float = -38, min_silence: float = 0.5, pad: float = 0.12) -> list[list[float]]:
    """Parts with sound (seconds in the file) between silences longer than `min_silence` — for silence removal."""
    err = ff.run_capture_stderr(["-ss", f"{start:.3f}", "-t", f"{end - start:.3f}", "-i", path, "-vn",
                                 "-af", f"silencedetect=n={noise_db:g}dB:d={min_silence:g}", "-f", "null", "-"])
    sil, cur = [], None
    for kind, v in re.findall(r"silence_(start|end): (-?[\d.]+)", err):
        if kind == "start":
            cur = float(v)
        elif cur is not None:
            sil.append((cur, float(v)))
            cur = None
    if cur is not None:
        sil.append((cur, end - start))
    keep, t = [], 0.0
    for a, b in sil:
        if a - t > 0.05:
            keep.append([round(start + max(0.0, t - pad if t else 0.0), 3), round(start + min(a + pad, end - start), 3)])
        t = b
    if (end - start) - t > 0.05:
        keep.append([round(start + max(0.0, t - pad if t else 0.0), 3), round(end, 3)])
    return keep


def sync_offset(ref: dict, other: dict, max_shift: float = 10.0) -> dict:
    """How far `other` must move to line up with `ref` (cross-correlation of the sound envelopes)."""
    sr = 1000
    def env(c):
        x = _pcm(c["path"], c.get("src_in", 0), min(c.get("src_out", 60) - c.get("src_in", 0), 90), 8000)
        x = np.abs(x)[: len(x) // 8 * 8].reshape(-1, 8).mean(axis=1)       # 1 kHz envelope
        return (x - x.mean()) / (x.std() + 1e-9)
    a, b = env(ref), env(other)
    n = 1 << int(np.ceil(np.log2(len(a) + len(b))))
    xc = np.fft.irfft(np.fft.rfft(a, n) * np.conj(np.fft.rfft(b, n)), n)
    lim = int(max_shift * sr)
    lags = np.concatenate([np.arange(0, lim), np.arange(-lim, 0)])
    vals = np.concatenate([xc[:lim], xc[-lim:]])
    i = int(np.argmax(vals))
    conf = float(vals[i] / (np.sqrt((a * a).sum() * (b * b).sum()) + 1e-9))
    return {"offset": round(lags[i] / sr, 3), "confidence": round(conf, 3)}


def beats(path: str, start: float = 0.0, dur: float = 120.0) -> dict:
    """Tempo (BPM) and beat times from the onset strength (spectral flux) and its autocorrelation."""
    sr, hop, nfft = 22050, 512, 2048
    x = _pcm(path, start, dur, sr)
    if len(x) < sr * 3:
        raise ValueError("Need at least 3 seconds of sound to find the beat.")
    frames = np.lib.stride_tricks.sliding_window_view(x, nfft)[::hop] * np.hanning(nfft)
    mag = np.log1p(np.abs(np.fft.rfft(frames, axis=1)))
    flux = np.maximum(0, np.diff(mag, axis=0)).sum(axis=1)
    flux = (flux - flux.mean()) / (flux.std() + 1e-9)
    fps = sr / hop
    ac = np.correlate(flux, flux, "full")[len(flux) - 1:]
    lo, hi = int(fps * 60 / 180), int(fps * 60 / 60)
    lag = lo + int(np.argmax(ac[lo:hi]))
    bpm = 60 * fps / lag
    # phase: the offset whose beat grid collects the most onset strength
    phase = int(np.argmax([flux[o::lag].sum() for o in range(lag)]))
    times = [round(start + (phase + i * lag) / fps, 3) for i in range(int((len(flux) - phase) / lag) + 1)]
    strength = float(ac[lag] / (ac[0] + 1e-9))
    return {"bpm": round(bpm, 1), "beats": times, "confidence": round(strength, 2)}


def has_cuda() -> bool:
    try:
        r = subprocess.run(["nvidia-smi", "-L"], capture_output=True, text=True, timeout=5, creationflags=ff.NO_WINDOW)
        return r.returncode == 0 and "GPU" in r.stdout
    except Exception:  # noqa: BLE001
        return False


def gpu_info() -> dict | None:
    """Name and VRAM use of the NVIDIA GPU (nvidia-smi), or None."""
    try:
        r = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.used,memory.total,utilization.gpu", "--format=csv,noheader,nounits"],
                           capture_output=True, text=True, timeout=5, creationflags=ff.NO_WINDOW)
        name, used, total, util = [x.strip() for x in r.stdout.splitlines()[0].split(",")]
        return {"name": name, "vram_used_mb": int(used), "vram_total_mb": int(total), "util": int(util)}
    except Exception:  # noqa: BLE001
        return None
