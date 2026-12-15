"""Reads what a media file really is (FFprobe), and decides whether the app window can play it directly."""
from __future__ import annotations

import hashlib
from fractions import Fraction
from pathlib import Path

from sx_engine.media import ff

VIDEO_EXT = {".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v", ".mts", ".m2ts", ".mxf", ".wmv", ".flv", ".3gp", ".ts"}
AUDIO_EXT = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".wma", ".aif", ".aiff"}
IMAGE_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".gif", ".tif", ".tiff"}
ALL_EXT = VIDEO_EXT | AUDIO_EXT | IMAGE_EXT

# What Chromium (Electron) decodes reliably. Others get a preview copy.
PLAYABLE_V = {"h264", "vp8", "vp9", "av1"}
PLAYABLE_A = {"aac", "mp3", "opus", "vorbis", "flac", "pcm_s16le", "pcm_f32le"}
PLAYABLE_PIX = {"yuv420p", "yuvj420p"}
PLAYABLE_CONTAINERS = {".mp4", ".m4v", ".mov", ".webm", ".mkv", ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".flac"}


def fingerprint(path: Path) -> str:
    """Size + first/last MiB. Fast even for 50 GB files; finds the same file after a move/rename."""
    size = path.stat().st_size
    h = hashlib.sha256(str(size).encode())
    with path.open("rb") as f:
        h.update(f.read(1 << 20))
        if size > 2 << 20:
            f.seek(-(1 << 20), 2)
            h.update(f.read(1 << 20))
    return h.hexdigest()[:32]


def _fps(s: dict) -> float | None:
    for k in ("avg_frame_rate", "r_frame_rate"):
        v = s.get(k)
        if v and v != "0/0":
            try:
                f = float(Fraction(v))
                if 0 < f < 1000:
                    return round(f, 3)
            except (ValueError, ZeroDivisionError):
                pass
    return None


def describe(path: Path) -> dict:
    """Normalized facts about a file. Raises ff.FFmpegError if it is not readable media."""
    data = ff.probe(path)
    fmt = data.get("format", {})
    streams = data.get("streams", [])
    v = next((s for s in streams if s.get("codec_type") == "video"
              and not (s.get("disposition") or {}).get("attached_pic")), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    ext = path.suffix.lower()
    is_image = ext in IMAGE_EXT or (v is not None and fmt.get("format_name", "").endswith("_pipe"))
    kind = "image" if is_image else "video" if v else "audio" if a else None
    if kind is None:
        raise ff.FFmpegError("No video or audio found in this file.")
    duration = float(fmt.get("duration") or (v or a or {}).get("duration") or 0) or None
    rotation = 0
    if v:
        for sd in v.get("side_data_list") or []:
            if "rotation" in sd:
                rotation = int(sd["rotation"])
        rotation = rotation or int((v.get("tags") or {}).get("rotate", 0) or 0)
    w, h = (v.get("width"), v.get("height")) if v else (None, None)
    if rotation % 180:
        w, h = h, w
    vfr = False
    if v and v.get("r_frame_rate") and v.get("avg_frame_rate") and v["avg_frame_rate"] != "0/0":
        try:
            vfr = abs(float(Fraction(v["r_frame_rate"])) - float(Fraction(v["avg_frame_rate"]))) > 0.5
        except (ValueError, ZeroDivisionError):
            pass
    pix = v.get("pix_fmt") if v else None
    vcodec = v.get("codec_name") if v else None
    acodec = a.get("codec_name") if a else None
    if kind == "image":
        playable = True
    elif kind == "audio":
        playable = acodec in PLAYABLE_A and ext in PLAYABLE_CONTAINERS
    else:
        playable = (vcodec in PLAYABLE_V and (pix in PLAYABLE_PIX or vcodec != "h264")
                    and (acodec is None or acodec in PLAYABLE_A) and ext in PLAYABLE_CONTAINERS)
    hdr = bool(v and v.get("color_transfer") in ("smpte2084", "arib-std-b67"))
    notes = []
    if vfr:
        notes.append("Variable frame rate (common for phone recordings): timing is handled during export.")
    if hdr:
        notes.append("HDR video: colours may look washed out in preview.")
    if kind == "video" and not playable:
        notes.append(f"{vcodec} {pix or ''} cannot be played directly here; create a preview copy.")
    return {
        "kind": kind, "duration": round(duration, 3) if duration else None,
        "width": w, "height": h, "fps": _fps(v) if v and kind == "video" else None,
        "vcodec": vcodec if kind != "audio" else None, "acodec": acodec, "has_audio": a is not None,
        "pix_fmt": pix, "rotation": rotation, "vfr": vfr, "hdr": hdr,
        "sample_rate": int(a["sample_rate"]) if a and a.get("sample_rate") else None,
        "channels": a.get("channels") if a else None,
        "bit_rate": int(fmt["bit_rate"]) if fmt.get("bit_rate") else None,
        "container": fmt.get("format_long_name") or fmt.get("format_name"),
        "playable": playable, "notes": notes,
    }
