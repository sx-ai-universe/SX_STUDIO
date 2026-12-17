"""Audio Analyzer: real measurements of a sound.

* EBU R128 (FFmpeg ebur128): integrated loudness, loudness range, momentary / short-term curve, true peak.
* astats: RMS, sample peak, noise floor, dynamic range, crest factor, DC offset.
* Streamed PCM (1 s blocks, never the whole file in memory): spectrum (Welch average), stereo scope points,
  phase correlation over time, clipped runs with their times, background level (quietest 10 % of 50 ms windows).
Results are cached per file (path + size + modified time).
"""
from __future__ import annotations

import hashlib
import json
import re
import subprocess
from pathlib import Path
from typing import Callable

import numpy as np

from sx_engine.audio import engine as A
from sx_engine.media import ff

SR = 48000
NFFT = 8192


def _cache(p: Path) -> Path:
    st = p.stat()
    key = hashlib.sha1(f"v2|{p}|{st.st_size}|{st.st_mtime}".encode()).hexdigest()[:16]
    return A.home() / "analysis" / f"{key}.json"


_LINE = re.compile(r"t:\s*([\d.]+)\s+TARGET:.*?M:\s*(-?[\d.inf]+)\s+S:\s*(-?[\d.inf]+)")


def _num(text: str, label: str) -> float | None:
    m = re.search(rf"{label}\s*:?\s*(-?[\d.]+|-?inf)", text)
    if not m:
        return None
    v = m.group(1)
    return None if "inf" in v else float(v)


def _r128_and_stats(p: Path, dur: float, cancelled, say) -> dict:
    err = ff.run_capture_stderr(["-i", str(p), "-vn", "-sn", "-filter_complex",
                                 "[0:a]ebur128=peak=true+sample:framelog=info,astats=measure_overall=all:measure_perchannel=none",
                                 "-f", "null", "-"], timeout=6 * 3600)
    curve = []
    for m in _LINE.finditer(err):
        t, mo, st = m.groups()
        curve.append((float(t), None if "inf" in mo else float(mo), None if "inf" in st else float(st)))
    summary = err[err.rfind("Summary:"):] if "Summary:" in err else ""
    overall = err[err.rfind("Overall"):] if "Overall" in err else err
    step = max(1, len(curve) // 1200)
    return {
        "integrated": _num(summary, r"I"), "lra": _num(summary, r"LRA"),
        "true_peak": _num(summary[summary.find("True peak"):], r"Peak") if "True peak" in summary else None,
        "sample_peak": _num(summary[summary.find("Sample peak"):], r"Peak") if "Sample peak" in summary else None,
        "rms": _num(overall, "RMS level dB"), "peak": _num(overall, "Peak level dB"), "noise_floor": _num(overall, "Noise floor dB"),
        "dynamic_range": _num(overall, "Dynamic range"), "crest": _num(overall, "Crest factor"), "dc_offset": _num(overall, "DC offset"),
        "curve": [[round(t, 1), mo, st] for t, mo, st in curve[::step]],
    }


def _stream(p: Path, dur: float, cancelled: Callable[[], bool] | None, say, SR: int = 48000, chans: int = 2) -> dict:
    """Spectrum, stereo, phase, clipping and background level from the decoded sound, 1 s at a time."""
    # the file's own rate and channels: resampling or up-mixing would hide clipped samples
    chans = 1 if chans == 1 else 2
    proc = subprocess.Popen([ff._bin("ffmpeg"), "-hide_banner", "-loglevel", "error", "-i", str(p), "-vn", "-sn", "-ac", str(chans),
                             "-f", "f32le", "pipe:1"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            creationflags=ff.NO_WINDOW)
    win = np.hanning(NFFT).astype(np.float32)
    spec_sum = np.zeros(NFFT // 2 + 1)
    spec_n = 0
    clips: list[list[float]] = []
    run_start, run_len = None, 0
    rms50: list[float] = []
    corr_t: list[list[float]] = []
    lr = ll = rr = 0.0
    rng = np.random.default_rng(3)
    scope: list[tuple[float, float]] = []
    total_blocks = max(1, int(dur) + 1)
    stride = max(1, total_blocks // 900)          # spectrum from at most ~900 blocks spread over the file
    k = 0
    try:
        while True:
            if cancelled and cancelled():
                raise ff.FFmpegError("cancelled")
            raw = proc.stdout.read(SR * 4 * chans)
            if not raw:
                break
            x = np.frombuffer(raw[: len(raw) // (4 * chans) * 4 * chans], "<f4").reshape(-1, chans)
            if chans == 1:
                x = np.repeat(x, 2, axis=1)
            t0 = k
            # clipping: runs of 3+ samples at full scale
            hot = (np.abs(x) >= 0.999).any(axis=1)
            if hot.any():
                idx = np.flatnonzero(hot)
                for i in idx:
                    if run_start is not None and i == run_len + run_start[1]:
                        run_len += 1
                        continue
                    if run_start is not None and run_len >= 3 and len(clips) < 500:
                        clips.append([round(run_start[0], 3), run_len])
                    run_start, run_len = (t0 + i / SR, i), 1
            # background level: RMS of 50 ms windows
            n50 = SR // 20
            m = x[: len(x) // n50 * n50].mean(axis=1).reshape(-1, n50)
            if m.size:
                rms50 += list(20 * np.log10(np.sqrt((m ** 2).mean(axis=1)) + 1e-9))
            # phase correlation
            L, R = x[:, 0].astype(np.float64), x[:, 1].astype(np.float64)
            a, b, c = float((L * R).sum()), float((L * L).sum()), float((R * R).sum())
            lr, ll, rr = lr + a, ll + b, rr + c
            corr_t.append([t0, round(a / np.sqrt(b * c), 3) if b > 1e-9 and c > 1e-9 else None])
            # spectrum
            if k % stride == 0 and len(x) >= NFFT:
                for off in range(0, len(x) - NFFT + 1, NFFT):
                    seg = x[off:off + NFFT].mean(axis=1) * win
                    spec_sum += np.abs(np.fft.rfft(seg)) ** 2
                    spec_n += 1
            # stereo scope: a few random points per block
            if len(scope) < 4000:
                pick = rng.integers(0, len(x), 6)
                scope += [(float((x[i, 0] - x[i, 1]) / 1.4142), float((x[i, 0] + x[i, 1]) / 1.4142)) for i in pick]
            k += 1
            if say and k % 30 == 0:
                say(0.5 + 0.45 * min(1.0, k / total_blocks), "Measuring spectrum, stereo and clipping…")
        if run_start is not None and run_len >= 3 and len(clips) < 500:
            clips.append([round(run_start[0], 3), run_len])
    finally:
        proc.kill()
        proc.wait()
    hz = np.fft.rfftfreq(NFFT, 1 / SR)
    bands = np.geomspace(20, 20000, 121)
    spec = []
    if spec_n:
        psd = spec_sum / spec_n
        ref = (win.sum() ** 2) / 4
        for lo, hi in zip(bands[:-1], bands[1:]):
            sel = (hz >= lo) & (hz < hi)
            v = psd[sel].mean() if sel.any() else psd[np.argmin(np.abs(hz - lo))]
            spec.append([round(float(np.sqrt(lo * hi)), 1), round(float(10 * np.log10(v / ref + 1e-12)), 1)])
    step = max(1, len(corr_t) // 600)
    bg = float(np.percentile(rms50, 10)) if rms50 else None
    return {"spectrum": spec, "phase": round(lr / np.sqrt(ll * rr), 3) if ll > 1e-9 and rr > 1e-9 else None,
            "phase_curve": corr_t[::step], "clips": clips, "clipped_runs": len(clips), "background": round(bg, 1) if bg is not None else None,
            "scope": [[round(a, 4), round(b, 4)] for a, b in scope[:4000]]}


def notes(r: dict) -> list[dict]:
    """Plain-language findings from the numbers."""
    out = []
    add = lambda level, text: out.append({"level": level, "text": text})  # noqa: E731
    if r.get("clipped_runs"):
        add("bad", f"{r['clipped_runs']} clipped spot(s): the recording was too loud there. Try Clipping repair.")
    tp = r.get("true_peak")
    if tp is not None and tp > -1:
        add("warn", f"True peak {tp:.1f} dBTP is above -1 dBTP: may distort after YouTube / Facebook encoding. Use a limiter.")
    i = r.get("integrated")
    if i is not None:
        if i < -24:
            add("warn", f"Quiet: {i:.1f} LUFS. YouTube plays around -14 LUFS, podcasts -16.")
        elif i > -9:
            add("warn", f"Very loud: {i:.1f} LUFS — likely squashed.")
    bg = r.get("background")
    if bg is not None and bg > -50:
        add("warn", f"Background level {bg:.0f} dB between words is high: Noise removal will help.")
    ph = r.get("phase")
    if ph is not None and ph < 0:
        add("bad", f"Phase correlation {ph:.2f}: left and right cancel each other in mono (wiring or stereo problem).")
    dc = r.get("dc_offset")
    if dc is not None and abs(dc) > 0.01:
        add("warn", "DC offset found: a High-pass filter at 20-30 Hz removes it.")
    if not out:
        add("ok", "No problems found.")
    return out


def analyze(src: dict, cancelled: Callable[[], bool] | None = None, say: Callable[[float, str], None] | None = None) -> dict:
    p, info, aid = A.source(src)
    c = _cache(p)
    if c.exists():
        return json.loads(c.read_text())
    dur = float(info.get("duration") or 0)
    say and say(0.05, "Measuring loudness (EBU R128) and levels…")
    r = {"duration": dur, "sample_rate": info.get("sample_rate"), "channels": info.get("channels"), "codec": info.get("acodec"),
         **_r128_and_stats(p, dur, cancelled, say)}
    say and say(0.5, "Measuring spectrum, stereo and clipping…")
    r |= _stream(p, dur, cancelled, say, int(info.get("sample_rate") or 48000), int(info.get("channels") or 2))
    if r.get("dynamic_range") is None and r.get("peak") is not None and r.get("noise_floor") is not None:
        r["dynamic_range"] = round(r["peak"] - r["noise_floor"], 1)       # peak to noise floor
    if r.get("crest") is None and r.get("peak") is not None and r.get("rms") is not None:
        r["crest"] = round(r["peak"] - r["rms"], 1)                       # in dB
    r["plr"] = round(r["true_peak"] - r["integrated"], 1) if r.get("true_peak") is not None and r.get("integrated") is not None else None
    r["notes"] = notes(r)
    c.parent.mkdir(parents=True, exist_ok=True)
    c.write_text(json.dumps(r))
    return r


def start(src: dict):
    from sx_engine.core.jobs import jobs
    p, _, _ = A.source(src)
    return jobs.submit("audio-analyze", f"Analyse {p.name}", lambda job: analyze(src, lambda: job.cancelled, job.update),
                       target=f"analyze:{p}")
