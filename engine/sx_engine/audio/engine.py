"""Shared SX Audio Engine: one place that reads, processes, measures and writes sound for Audio Studio and Voice Studio.

* A source is a library asset (stable id) or a file path; originals are only read.
* `preview()` renders a few seconds, processed or bypassed, for A/B listening.
* `start_process()` runs an effect chain over the whole file as a background job and writes a NEW file in the
  chosen format; the result is added to the media library (so every tool can use it) and to the history.
* Loudness targets are exact: the processed sound is measured first, then `loudnorm` is applied linearly.
"""
from __future__ import annotations

import json
import re
import shutil
import time
import uuid
from pathlib import Path
from typing import Callable

from sx_engine.audio import effects as E
from sx_engine.core.config import settings
from sx_engine.core.jobs import Job, jobs
from sx_engine.media import ff

FORMATS = {   # extension, codec, lossless
    "wav": (".wav", "pcm", True), "flac": (".flac", "flac", True), "mp3": (".mp3", "libmp3lame", False),
    "aac": (".aac", "aac", False), "m4a": (".m4a", "aac", False),
}
RATES = (22050, 32000, 44100, 48000, 88200, 96000)


def home() -> Path:
    d = settings.data_dir / "audio"
    d.mkdir(parents=True, exist_ok=True)
    return d


def out_dir(folder: str | None = None) -> Path:
    d = Path(folder) if folder else settings.exports_dir / "Audio"
    d.mkdir(parents=True, exist_ok=True)
    return d


# ---------------------------------------------------------------- sources
def source(src: dict) -> tuple[Path, dict, str | None]:
    """(path, media info, asset id) for {"asset_id"} or {"path"}."""
    from sx_engine.captions import store as cap
    if src.get("asset_id"):
        p, info, a = cap._source(src["asset_id"])
        return p, info, a.id
    p = Path(str(src.get("path") or ""))
    if not p.is_file():
        raise ValueError(f"File not found: {p}")
    return p, info_of(p), None


def info_of(p: Path) -> dict:
    j = ff.probe(p)
    a = next((s for s in j.get("streams", []) if s.get("codec_type") == "audio"), None)
    v = next((s for s in j.get("streams", []) if s.get("codec_type") == "video" and not (s.get("disposition") or {}).get("attached_pic")), None)
    if a is None:
        raise ValueError("This file has no sound.")
    return {"duration": float(j.get("format", {}).get("duration") or a.get("duration") or 0),
            "sample_rate": int(a.get("sample_rate") or 48000), "channels": int(a.get("channels") or 2),
            "has_audio": True, "kind": "video" if v else "audio", "acodec": a.get("codec_name")}


def ctx_for(info: dict) -> E.Ctx:
    return E.Ctx(sr=int(info.get("sample_rate") or 48000), channels=int(info.get("channels") or 2),
                 duration=float(info.get("duration") or 0), work=home() / "ir")


# ---------------------------------------------------------------- loudness
_JSON = re.compile(r"\{[^{}]*\"input_i\"[^{}]*\}", re.S)


def _graph(chain: list[dict], info: dict, tail: list[str] | None = None) -> tuple[list[list[str]], str]:
    c = ctx_for(info)
    parts, out = E.compose(chain, c, "0:a", "fx")
    t = ",".join(tail or []) or "anull"
    parts.append(f"[{out}]{t}[out]")
    return c.inputs, ";".join(parts)


def measure(p: Path, info: dict, chain: list[dict] | None = None, start: float | None = None, dur: float | None = None,
            pre: list[str] | None = None) -> dict:
    """Integrated loudness (LUFS), true peak (dBTP), loudness range of the sound after `chain` (+ `pre` filters)."""
    extra, g = _graph(chain or [], info, [*(pre or []), "loudnorm=print_format=json"])
    pre = ["-ss", f"{start:.3f}", "-t", f"{dur:.3f}"] if start is not None and dur else []
    args = [*pre, "-i", str(p)]
    for x in extra:
        args += x
    err = ff.run_capture_stderr([*args, "-filter_complex", g, "-map", "[out]", "-f", "null", "-"])
    m = _JSON.findall(err)
    if not m:
        raise ff.FFmpegError("Could not measure loudness")
    j = json.loads(m[-1])
    return {k: float(v) for k, v in j.items() if k in ("input_i", "input_tp", "input_lra", "input_thresh", "target_offset")}


def _loud_cache(p: Path, chain: list[dict], pre: list[str]) -> Path:
    import hashlib
    st = p.stat()
    key = hashlib.sha1(json.dumps([str(p), st.st_size, st.st_mtime, E.clean_chain(chain), pre], sort_keys=True).encode()).hexdigest()[:16]
    return home() / "loud" / f"{key}.json"


def measured(p: Path, info: dict, chain: list[dict], pre: list[str] | None = None) -> dict:
    """Cached full-file measurement after the chain: preview and export use the same numbers."""
    c = _loud_cache(p, chain, pre or [])
    if c.exists():
        return json.loads(c.read_text())
    m = measure(p, info, chain, pre=pre)
    c.parent.mkdir(parents=True, exist_ok=True)
    c.write_text(json.dumps(m))
    return m


def output_stage(p: Path, info: dict, chain: list[dict], out: dict) -> list[str]:
    """Loudness target (exact, two-pass) or peak normalise, then a true-peak ceiling."""
    lufs, tp = out.get("lufs"), float(out.get("true_peak", -1.0))
    layout = {1: ["aformat=channel_layouts=mono"], 2: ["aformat=channel_layouts=stereo"]}.get(out.get("channels"), [])
    if lufs is not None:
        # exact: one gain to the target, then a 4x oversampled peak limiter for the true-peak ceiling
        m = measured(p, info, chain, layout)
        gain = float(lufs) - m["input_i"]
        sr = int(out.get("sample_rate") or info.get("sample_rate") or 48000)
        return [*layout, f"volume={gain:.2f}dB", f"aresample={sr}", "aresample=192000",
                f"alimiter=limit={10 ** ((tp - 0.5) / 20):.4f}:attack=1:release=60:level=false", f"aresample={sr}"]
    if out.get("normalize"):
        m = measured(p, info, chain, layout)
        gain = tp - m["input_tp"]
        return [*layout, f"volume={gain:.2f}dB", f"alimiter=limit={10 ** (tp / 20):.4f}:level=false"]
    return layout


# ---------------------------------------------------------------- preview
def preview(src: dict, chain: list[dict], start: float, dur: float = 12.0, bypass: bool = False, out: dict | None = None) -> bytes:
    """A short WAV of the same part, processed or original, for A/B listening."""
    p, info, _ = source(src)
    dur = max(0.5, min(dur, 60.0))
    start = max(0.0, min(start, max(0.0, float(info["duration"]) - 0.5)))
    tail = [] if bypass else output_stage(p, info, chain, out or {})
    extra, g = _graph([] if bypass else chain, {**info, "duration": dur}, tail)
    args = ["-ss", f"{start:.3f}", "-t", f"{dur:.3f}", "-i", str(p)]
    for x in extra:
        args += x
    return ff.run([*args, "-filter_complex", g, "-map", "[out]", "-ac", "2", "-ar", "48000", "-c:a", "pcm_s16le",
                   "-f", "wav", "pipe:1"], capture=True, timeout=300)


# ---------------------------------------------------------------- export
def clean_out(o: dict | None) -> dict:
    o = dict(o or {})
    fmt = o.get("format", "wav")
    if fmt not in FORMATS:
        raise ValueError(f"Format must be one of {', '.join(FORMATS)}")
    sr = o.get("sample_rate")
    if sr is not None and int(sr) not in RATES:
        raise ValueError(f"Sample rate must be one of {RATES}")
    bits = int(o.get("bit_depth") or 24)
    if bits not in (16, 24, 32):
        raise ValueError("Bit depth must be 16, 24 or 32")
    br = int(o.get("bitrate") or 256)
    if not 64 <= br <= 320:
        raise ValueError("Bitrate must be 64-320 kbps")
    ch = o.get("channels")
    if ch not in (None, 1, 2):
        raise ValueError("Channels must be 1 (mono) or 2 (stereo)")
    lufs = o.get("lufs")
    if lufs is not None and not -40 <= float(lufs) <= -5:
        raise ValueError("Loudness target must be -40 … -5 LUFS")
    tp = float(o.get("true_peak", -1.0))
    if not -9 <= tp <= 0:
        raise ValueError("True peak ceiling must be -9 … 0 dBTP")
    return {"format": fmt, "sample_rate": int(sr) if sr else None, "bit_depth": bits, "bitrate": br, "channels": ch,
            "lufs": float(lufs) if lufs is not None else None, "true_peak": tp, "normalize": bool(o.get("normalize")),
            "folder": o.get("folder") or None, "name": (o.get("name") or "").strip() or None,
            "keep_video": bool(o.get("keep_video"))}


def codec_args(o: dict) -> list[str]:
    fmt = o["format"]
    a: list[str] = []
    if fmt == "wav":
        a += ["-c:a", {16: "pcm_s16le", 24: "pcm_s24le", 32: "pcm_f32le"}[o["bit_depth"]]]
    elif fmt == "flac":
        a += ["-c:a", "flac", "-sample_fmt", "s16" if o["bit_depth"] == 16 else "s32"]
        if o["bit_depth"] == 24:
            a += ["-bits_per_raw_sample", "24"]
    elif fmt == "mp3":
        a += ["-c:a", "libmp3lame", "-b:a", f"{o['bitrate']}k"]
    else:
        a += ["-c:a", "aac", "-b:a", f"{o['bitrate']}k"]
    if o["sample_rate"]:
        a += ["-ar", str(o["sample_rate"])]
    elif fmt == "mp3":
        a += ["-ar", "48000"]
    if o["channels"]:
        a += ["-ac", str(o["channels"])]
    if fmt == "aac":
        a += ["-f", "adts"]
    return a


def unique(folder: Path, stem: str, ext: str) -> Path:
    from sx_engine.captions.store import unique_path
    return unique_path(folder, stem, ext)


def write(p: Path, info: dict, chain: list[dict], o: dict, out: Path, *, start: float | None = None, dur: float | None = None,
          on_progress: Callable[[float], None] | None = None, cancelled: Callable[[], bool] | None = None) -> None:
    """Run the chain + output stage over the file (or a part) into `out` (a new file; never the source)."""
    if out.resolve() == p.resolve():
        raise ValueError("The output must be a new file; the original is never overwritten.")
    tail = output_stage(p, info, chain, o)
    total = float(dur or info["duration"] or 0)
    extra, g = _graph(chain, {**info, "duration": total}, tail)
    pre = (["-ss", f"{start:.3f}"] if start else []) + (["-t", f"{dur:.3f}"] if dur else [])
    args = [*pre, "-i", str(p)]
    for x in extra:
        args += x
    video = o.get("keep_video") and info.get("kind") == "video"
    maps = ["-map", "0:v:0", "-c:v", "copy", "-map", "[out]"] if video else ["-vn", "-map", "[out]"]
    tmp = out.with_name(out.stem + ".part" + out.suffix)
    try:
        ca = codec_args(o)
        if video:
            ca = [x for x in ca if x not in ("-f", "adts")]
            if o["format"] in ("wav", "flac"):
                ca = ["-c:a", "aac", "-b:a", "320k"]
        ff.run([*args, "-filter_complex", g, *maps, "-map_metadata", "0", *ca, str(tmp)], duration=total or None,
               on_progress=on_progress, cancelled=cancelled, timeout=12 * 3600)
        tmp.replace(out)
    finally:
        tmp.unlink(missing_ok=True)


# ---------------------------------------------------------------- history
def _hist_file() -> Path:
    return home() / "history.json"


def history() -> list[dict]:
    try:
        return json.loads(_hist_file().read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return []


def remember(entry: dict) -> dict:
    entry = {"id": uuid.uuid4().hex[:12], "at": time.strftime("%Y-%m-%d %H:%M:%S"), **entry}
    _hist_file().write_text(json.dumps([entry, *history()][:300], ensure_ascii=False, indent=1), encoding="utf-8")
    return entry


def forget(entry_id: str) -> None:
    _hist_file().write_text(json.dumps([h for h in history() if h.get("id") != entry_id], ensure_ascii=False, indent=1), encoding="utf-8")


def add_to_library(path: Path) -> str | None:
    """Put a new file in the media library (waveform, preview) and return its asset id."""
    from sx_engine.media import library
    job = Job(kind="import", title="Add to library")
    r = library._import(job, [str(path)], None)
    it = (r["imported"] or r["updated"] or [None])[0]
    return it["id"] if it else None


def start_process(src: dict, chain: list[dict], out: dict, label: str = "Processed", module: str = "audio") -> Job:
    """Apply the chain to the whole file as a background job; a new file in the chosen format."""
    p, info, aid = source(src)
    chain = E.clean_chain(chain)
    o = clean_out(out)
    ext = FORMATS[o["format"]][0]
    if o["keep_video"] and info.get("kind") == "video":
        ext = ".mp4"
    dest = unique(out_dir(o["folder"]), o["name"] or f"{p.stem} - {label}", ext)

    def run(job: Job) -> dict:
        t0 = time.time()
        job.update(0.02, "Measuring the original…")
        before = measure(p, info)
        job.update(0.08, "Processing…")
        write(p, info, chain, o, dest, on_progress=lambda x: job.update(0.08 + 0.8 * x, f"Processing… {round(x * 100)}%"),
              cancelled=lambda: job.cancelled)
        job.update(0.9, "Checking the result…")
        info2 = info_of(dest)
        after = measure(dest, info2)
        new_id = add_to_library(dest)
        h = remember({"module": module, "kind": "process", "source": str(p), "source_asset": aid, "output": str(dest),
                      "asset_id": new_id, "chain": chain, "out": o, "before": before, "after": after,
                      "seconds": round(time.time() - t0, 1)})
        return {"output": str(dest), "asset_id": new_id, "before": before, "after": after, "history_id": h["id"],
                "duration": info2["duration"], "seconds": h["seconds"]}
    return jobs.submit("audio-process", f"Process {p.name}", run, target=f"audio:{dest.name}")


# ---------------------------------------------------------------- recordings
def save_recording(data: bytes, name: str | None = None) -> dict:
    """A WAV recorded in the app: saved under the data folder's Recordings and added to the library."""
    if data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError("The recording must be a WAV file.")
    d = out_dir() / "Recordings"
    d.mkdir(parents=True, exist_ok=True)
    stem = re.sub(r"[^\w\- ]+", "", name or "")[:60].strip() or time.strftime("Recording %Y-%m-%d %H-%M-%S")
    p = unique(d, stem, ".wav")
    p.write_bytes(data)
    info = info_of(p)
    aid = add_to_library(p)
    remember({"module": "audio", "kind": "record", "output": str(p), "asset_id": aid, "duration": info["duration"]})
    return {"path": str(p), "asset_id": aid, "duration": info["duration"]}


def temp_cleanup(max_age_h: float = 24) -> int:
    """Old preview / impulse files are removed."""
    n = 0
    now = time.time()
    for sub in ("tmp",):
        d = home() / sub
        if d.exists():
            for f in d.iterdir():
                if now - f.stat().st_mtime > max_age_h * 3600:
                    shutil.rmtree(f, ignore_errors=True) if f.is_dir() else f.unlink(missing_ok=True)
                    n += 1
    return n
