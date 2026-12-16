"""Things SX Studio makes FROM a media file (thumbnails, filmstrip, waveform, silence map, preview copy).
All outputs go to the cache folder; the source is opened read-only."""
from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image, ImageOps

from sx_engine.media import ff

log = logging.getLogger(__name__)
THUMB_W = 480


def thumbnail(src: Path, info: dict, out: Path) -> Path | None:
    out.parent.mkdir(parents=True, exist_ok=True)
    if info["kind"] == "image":
        try:
            with Image.open(src) as im:
                im = ImageOps.exif_transpose(im)
                im.thumbnail((THUMB_W, THUMB_W))
                im.convert("RGB").save(out, "JPEG", quality=85)
            return out
        except Exception:  # formats Pillow cannot read: let FFmpeg try
            pass
    if info["kind"] == "audio":
        return None
    t = min(max((info.get("duration") or 0) * 0.1, 0), 10) if info["kind"] == "video" else 0
    ff.run(["-ss", f"{t:.3f}", "-i", str(src), "-frames:v", "1", "-vf", f"scale={THUMB_W}:-2", "-q:v", "4", str(out)],
           timeout=120)
    return out if out.exists() else None


def filmstrip(src: Path, info: dict, out: Path, frames: int = 10) -> Path | None:
    """One image with N evenly spaced frames, for hover-scrubbing in the library. Each frame is reached by
    jumping straight to its time (decoding the whole video for 10 pictures took half a minute)."""
    import io
    from concurrent.futures import ThreadPoolExecutor

    dur = info.get("duration") or 0
    if info["kind"] != "video" or dur < 1:
        return None
    out.parent.mkdir(parents=True, exist_ok=True)

    def grab(i: int) -> Image.Image | None:
        t = dur * (i + 0.5) / frames
        try:
            jpg = ff.run(["-ss", f"{t:.3f}", "-i", str(src), "-frames:v", "1", "-vf", "scale=192:-2", "-q:v", "5",
                          "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"], capture=True, timeout=60)
            return Image.open(io.BytesIO(jpg)).convert("RGB") if jpg else None
        except Exception as e:
            log.debug("filmstrip frame %d of %s: %s", i, src, e)
            return None

    with ThreadPoolExecutor(4) as ex:
        shots = list(ex.map(grab, range(frames)))
    first = next((x for x in shots if x is not None), None)
    if first is None:
        return None
    strip = Image.new("RGB", (first.width * frames, first.height))
    for i, x in enumerate(shots):
        if x is not None:
            strip.paste(x.resize(first.size), (i * first.width, 0))
    strip.save(out, "JPEG", quality=80)
    return out


def waveform(src: Path, info: dict, out: Path, buckets: int = 2000) -> dict | None:
    """Peak + RMS per bucket (0..1), decoded by FFmpeg to mono PCM."""
    if not info.get("has_audio"):
        return None
    dur = info.get("duration") or 0
    rate = 8000 if dur < 1800 else 2000  # long files: fewer samples, same picture
    pcm = ff.run(["-i", str(src), "-vn", "-ac", "1", "-ar", str(rate), "-f", "s16le", "pipe:1"], capture=True,
                 timeout=1800)
    x = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
    if x.size == 0:
        return None
    n = min(buckets, x.size)
    edges = np.linspace(0, x.size, n + 1).astype(int)
    peaks = np.maximum.reduceat(np.abs(x), edges[:-1])
    rms = np.sqrt(np.add.reduceat(x * x, edges[:-1]) / np.maximum(np.diff(edges), 1))
    data = {"duration": round(x.size / rate, 3), "peaks": np.round(peaks, 4).tolist(), "rms": np.round(rms, 4).tolist()}
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(data), encoding="utf-8")
    return data


_SIL = re.compile(r"silence_(start|end): (-?[\d.]+)")


def silence(src: Path, info: dict, noise_db: float = -35.0, min_silence: float = 0.5) -> dict:
    """Silent parts (FFmpeg silencedetect) and the speech parts between them."""
    if not info.get("has_audio"):
        raise ff.FFmpegError("This file has no audio.")
    log_text = ff.run_capture_stderr(["-i", str(src), "-vn", "-af",
                                      f"silencedetect=noise={noise_db}dB:d={min_silence}", "-f", "null", "-"])
    dur = info.get("duration") or 0
    sil: list[list[float]] = []
    start = None
    for kind, val in _SIL.findall(log_text):
        v = max(0.0, float(val))
        if kind == "start":
            start = v
        elif start is not None:
            sil.append([round(start, 3), round(v, 3)])
            start = None
    if start is not None:  # silent until the end
        sil.append([round(start, 3), round(dur, 3)])
    speech, t = [], 0.0
    for a, b in sil:
        if a - t > 0.01:
            speech.append([round(t, 3), a])
        t = b
    if dur - t > 0.01:
        speech.append([round(t, 3), round(dur, 3)])
    total_sil = sum(b - a for a, b in sil)
    return {"noise_db": noise_db, "min_silence": min_silence, "duration": dur, "silences": sil, "speech": speech,
            "silence_seconds": round(total_sil, 2), "speech_seconds": round(max(dur - total_sil, 0), 2)}


def encode_h264(src: Path, out: Path, info: dict, encoding: dict, *, max_height: int = 720, hw_decode: bool = False,
                on_progress: Callable[[float], None] | None = None,
                cancelled: Callable[[], bool] | None = None) -> dict:
    """H.264 encode with NVENC when the recommendation allows it, falling back to the CPU (libx264)
    automatically if NVENC fails. Returns which encoder was really used."""
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.stem + ".tmp" + out.suffix)
    vf = f"scale=-2:'min({max_height},ih)':flags=bicubic,format=yuv420p"
    common_in = ["-i", str(src), "-map", "0:v:0", "-map", "0:a:0?", "-vf", vf]
    # NVDEC decode measured ~30% faster on 4K HEVC 10-bit here; only used together with the NVENC attempt.
    nvdec = ["-hwaccel", "cuda"] if hw_decode else []
    audio = ["-c:a", "aac", "-b:a", "160k", "-ac", "2"] if info.get("has_audio") else ["-an"]
    tail = [*audio, "-movflags", "+faststart", str(tmp)]
    attempts = []
    if encoding.get("hardware") and encoding.get("video_codec") == "h264_nvenc":
        attempts.append(("h264_nvenc", nvdec, ["-c:v", "h264_nvenc", "-preset", encoding.get("preset", "p4"),
                                        "-rc", "vbr", "-cq", "23", "-b:v", "0"]))
    attempts.append(("libx264", [], ["-c:v", "libx264", "-preset", "veryfast", "-crf", "22"]))
    errors = []
    for name, pre, vargs in attempts:
        try:
            ff.run([*pre, *common_in, *vargs, *tail], duration=info.get("duration"), on_progress=on_progress,
                   cancelled=cancelled, timeout=6 * 3600)
            tmp.replace(out)
            return {"encoder": name, "fallback": bool(errors), "fallback_reason": errors[0] if errors else None}
        except ff.FFmpegError as e:
            tmp.unlink(missing_ok=True)
            if str(e) == "cancelled":
                raise
            log.warning("%s failed, trying next encoder: %s", name, e)
            errors.append(f"{name}: {str(e)[-200:]}")
    raise ff.FFmpegError("All encoders failed. " + " | ".join(errors))
