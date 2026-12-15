"""Audio Studio: voice clean-up (noise reduction, EQ, de-esser, compressor) and loudness normalisation.

Everything is plain FFmpeg filters, so the result is the same in preview and export. Loudness is two-pass:
the processed sound is measured first, then `loudnorm` is applied linearly with the measured values
(no pumping, exact target)."""
from __future__ import annotations

import hashlib
import json
import logging
import re
import time
from dataclasses import asdict, dataclass, fields
from pathlib import Path
from typing import Callable

from sx_engine.media import ff

log = logging.getLogger(__name__)


@dataclass
class AudioSettings:
    noise: float = 12.0          # noise reduction in dB (0 = off)
    highpass: float = 80.0       # Hz, removes rumble (0 = off)
    warmth: float = 0.0          # dB low shelf at 150 Hz
    mud: float = -2.0            # dB at 300 Hz (negative = cleaner)
    presence: float = 2.0        # dB at 3.5 kHz (clarity)
    de_ess: bool = False
    compress: float = 0.5        # 0..1 amount (0 = off)
    target_lufs: float | None = -14.0   # None = keep loudness
    true_peak: float = -1.5

    @classmethod
    def from_dict(cls, d: dict | None) -> "AudioSettings":
        d = d or {}
        known = {f.name for f in fields(cls)}
        s = cls(**{k: v for k, v in d.items() if k in known})
        clamp = lambda v, lo, hi: max(lo, min(hi, float(v)))  # noqa: E731
        s.noise, s.highpass = clamp(s.noise, 0, 40), clamp(s.highpass, 0, 300)
        s.warmth, s.mud, s.presence = clamp(s.warmth, -8, 8), clamp(s.mud, -8, 8), clamp(s.presence, -8, 8)
        s.compress, s.true_peak = clamp(s.compress, 0, 1), clamp(s.true_peak, -6, 0)
        s.de_ess = bool(s.de_ess)
        if s.target_lufs is not None:
            s.target_lufs = clamp(s.target_lufs, -30, -9)
        return s

    def key(self) -> str:
        return hashlib.sha1(json.dumps(asdict(self), sort_keys=True).encode()).hexdigest()[:12]


PRESETS: dict[str, dict] = {
    "YouTube voice": {"noise": 12, "highpass": 80, "mud": -2, "presence": 2, "compress": 0.5, "target_lufs": -14},
    "Podcast": {"noise": 15, "highpass": 90, "warmth": 1.5, "mud": -3, "presence": 2.5, "de_ess": True, "compress": 0.7, "target_lufs": -16},
    "Interview (noisy room)": {"noise": 24, "highpass": 110, "mud": -3, "presence": 3, "compress": 0.6, "target_lufs": -16},
    "Studio (gentle)": {"noise": 6, "highpass": 60, "warmth": 1, "mud": -1, "presence": 1, "de_ess": True, "compress": 0.3, "target_lufs": -14},
    "Loudness only": {"noise": 0, "highpass": 0, "mud": 0, "presence": 0, "compress": 0, "target_lufs": -14},
}


def chain(s: AudioSettings) -> list[str]:
    """Clean-up filters, without loudness normalisation."""
    f: list[str] = []
    if s.highpass > 0:
        f.append(f"highpass=f={s.highpass:g}:poles=2")
    if s.noise > 0:
        f.append(f"afftdn=nr={s.noise:g}:nf=-40:tn=1")
    if s.warmth:
        f.append(f"lowshelf=f=150:g={s.warmth:g}")
    if s.mud:
        f.append(f"equalizer=f=300:t=q:w=1.2:g={s.mud:g}")
    if s.presence:
        f.append(f"equalizer=f=3500:t=q:w=1.0:g={s.presence:g}")
    if s.de_ess:
        f.append("deesser=i=0.4:m=0.5:f=0.5")
    if s.compress > 0:
        thr = -12 - 14 * s.compress          # -12 .. -26 dB
        ratio = 1.5 + 3 * s.compress         # 1.5 .. 4.5
        f.append(f"acompressor=threshold={thr:.1f}dB:ratio={ratio:.2f}:attack=8:release=160:makeup=1")
    return f


_JSON = re.compile(r"\{[^{}]*\"input_i\"[^{}]*\}", re.S)


def _loudnorm_json(text: str) -> dict:
    m = _JSON.findall(text)
    if not m:
        raise ff.FFmpegError("Could not measure loudness")
    j = json.loads(m[-1])
    return {k: float(v) for k, v in j.items() if k in ("input_i", "input_tp", "input_lra", "input_thresh", "target_offset")}


def measure(src: Path, filters: list[str] | None = None, start: float | None = None, dur: float | None = None) -> dict:
    """Integrated loudness (LUFS), true peak and range of the sound after `filters`."""
    pre = (["-ss", f"{start:.3f}", "-t", f"{dur:.3f}"] if start is not None and dur else [])
    af = ",".join([*(filters or []), "loudnorm=print_format=json"])
    err = ff.run_capture_stderr([*pre, "-i", str(src), "-vn", "-sn", "-af", af, "-f", "null", "-"])
    return _loudnorm_json(err)


def _norm(s: AudioSettings, m: dict) -> str:
    return (f"loudnorm=I={s.target_lufs:g}:TP={s.true_peak - 0.5:g}:LRA=11:measured_I={m['input_i']}:"
            f"measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}:measured_thresh={m['input_thresh']}:"
            f"offset={m['target_offset']}:linear=true")


class Analyzer:
    """Caches the (slow) full-file measurement per file + settings, so preview and export agree."""

    def __init__(self, cache_dir: Path):
        self.dir = cache_dir

    def processed(self, src: Path, s: AudioSettings) -> dict:
        p = self.dir / f"loud-{s.key()}.json"
        if p.exists():
            return json.loads(p.read_text())
        m = measure(src, chain(s))
        self.dir.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(m))
        return m

    def original(self, src: Path) -> dict:
        p = self.dir / "loud-original.json"
        if p.exists():
            return json.loads(p.read_text())
        m = measure(src)
        self.dir.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(m))
        return m


def full_chain(src: Path, s: AudioSettings, an: Analyzer) -> list[str]:
    f = chain(s)
    if s.target_lufs is not None:
        f.append(_norm(s, an.processed(src, s)))
    else:
        f.append(f"alimiter=limit={10 ** (s.true_peak / 20):.4f}:level=false")
    return f


def preview(src: Path, s: AudioSettings, an: Analyzer, start: float, dur: float = 10.0, bypass: bool = False) -> bytes:
    """A short WAV of the same part, processed (or original with `bypass`) — for A/B listening."""
    af = [] if bypass else full_chain(src, s, an)
    args = ["-ss", f"{max(0.0, start):.3f}", "-t", f"{dur:.3f}", "-i", str(src), "-vn", "-sn"]
    if af:
        args += ["-af", ",".join(af)]
    return ff.run([*args, "-ac", "2", "-ar", "48000", "-c:a", "pcm_s16le", "-f", "wav", "pipe:1"], capture=True, timeout=300)


def render(src: Path, info: dict, s: AudioSettings, an: Analyzer, out: Path, *,
           on_progress: Callable[[float, str], None] | None = None, cancelled: Callable[[], bool] | None = None) -> dict:
    """New file with the cleaned sound. Video is copied untouched (no re-encode, no quality loss)."""
    if out.resolve() == src.resolve():
        raise ValueError("The output must be a new file; the original is never overwritten.")
    say = on_progress or (lambda *_: None)
    t0 = time.time()
    say(0.02, "Measuring loudness…")
    before = an.original(src)
    af = full_chain(src, s, an)
    say(0.1, "Cleaning the sound…")
    tmp = out.with_name(out.stem + ".part" + out.suffix)
    video = ["-map", "0:v:0", "-c:v", "copy"] if info.get("kind") == "video" else ["-vn"]
    dur = float(info.get("duration") or 0)
    try:
        ff.run(["-i", str(src), *video, "-map", "0:a:0", "-af", ",".join(af), "-c:a", "aac", "-b:a", "256k",
                "-ar", "48000", "-movflags", "+faststart", str(tmp)], duration=dur,
               on_progress=lambda x: say(0.1 + 0.8 * x, f"Cleaning the sound… {round(x * 100)}%"),
               cancelled=cancelled, timeout=6 * 3600)
        tmp.replace(out)
    finally:
        tmp.unlink(missing_ok=True)
    say(0.92, "Checking the result…")
    after = measure(out)
    return {"output": str(out), "before": before, "after": after, "seconds": round(time.time() - t0, 1),
            "settings": asdict(s)}
