"""Draws captions with SX Studio's own Bangla renderer and burns them into a NEW video file.

How: every caption line is rendered once to a transparent PNG (HarfBuzz + FreeType), the PNGs are
played back as a second video stream (FFmpeg concat list with exact durations) and laid over the
original with one overlay filter. Encoded with NVENC, falling back to the CPU encoder.
The source video is only read; the output always goes to a new file.
"""
from __future__ import annotations

import io
import logging
import shutil
from dataclasses import asdict, dataclass, fields
from pathlib import Path
from typing import Callable

from PIL import Image

from sx_engine.media import ff
from sx_engine.typography import render as tr
from sx_engine.typography.fonts import fonts

log = logging.getLogger(__name__)


@dataclass
class CaptionStyle:
    """Sizes are in pixels for a 1080-pixel-high video; scaled automatically for 720p / 4K / vertical."""
    font_id: str | None = None
    size: float = 64
    color: str = "#FFFFFF"
    stroke_width: float = 4
    stroke_color: str = "#000000"
    shadow_opacity: float = 0.6
    shadow_color: str = "#000000"
    shadow_blur: float = 8
    shadow_dx: float = 0
    shadow_dy: float = 4
    background_color: str | None = None
    background_opacity: float = 0.6
    background_radius: float = 14
    background_padding: float = 18
    letter_spacing: float = 0
    line_spacing: float = 1.25
    position_y: float = 0.85  # centre of the caption, 0 = top, 1 = bottom
    max_width: float = 0.8  # fraction of the video width before wrapping
    weight: float | None = None

    @classmethod
    def from_dict(cls, d: dict | None) -> "CaptionStyle":
        names = {f.name for f in fields(cls)}
        st = cls(**{k: v for k, v in (d or {}).items() if k in names})
        st.size = min(max(float(st.size), 8), 400)
        st.position_y = min(max(float(st.position_y), 0.02), 0.98)
        st.max_width = min(max(float(st.max_width), 0.2), 1.0)
        for k in ("color", "stroke_color", "shadow_color", "background_color"):
            v = getattr(st, k)
            if v is not None:
                tr._rgba(v)  # raises ValueError on a bad colour
        if not st.font_id or fonts.get(st.font_id) is None:
            d = fonts.default_bengali()
            st.font_id = d.id if d else None
        return st

    def to_dict(self) -> dict:
        return asdict(self)


def _scale(w: int, h: int) -> float:
    return min(w, h) / 1080  # vertical 1080x1920 gets the same text size as 1920x1080


def render_cue(text: str, st: CaptionStyle, w: int, h: int) -> tuple[Image.Image, dict]:
    """The caption as it will appear on a w x h frame (transparent image + where it goes)."""
    k = _scale(w, h)
    ts = tr.TextStyle(size=st.size * k, weight=st.weight, color=st.color, stroke_width=st.stroke_width * k,
                      stroke_color=st.stroke_color, shadow_color=st.shadow_color, shadow_opacity=st.shadow_opacity,
                      shadow_blur=st.shadow_blur * k, shadow_dx=st.shadow_dx * k, shadow_dy=st.shadow_dy * k,
                      letter_spacing=st.letter_spacing * k, line_spacing=st.line_spacing, align="center",
                      max_width=w * st.max_width, background_color=st.background_color,
                      background_opacity=st.background_opacity, background_padding=st.background_padding * k,
                      background_radius=st.background_radius * k,
                      padding=8 * k + (st.background_padding * k if st.background_color else 0))
    img, stats = tr.render(text, st.font_id, ts)
    x = round((w - img.width) / 2)
    y = round(st.position_y * h - img.height / 2)
    margin = round(0.02 * h)
    y = min(max(y, margin), h - img.height - margin) if img.height < h - 2 * margin else max(0, (h - img.height) // 2)
    return img, {"x": x, "y": y, "w": img.width, "h": img.height, "notdef": stats.get("notdef", 0)}


def frame_at(src: Path, t: float, width: int) -> Image.Image:
    data = ff.run(["-ss", f"{max(t, 0):.3f}", "-i", str(src), "-frames:v", "1", "-vf", f"scale={width}:-2",
                   "-f", "image2pipe", "-vcodec", "png", "pipe:1"], capture=True, timeout=60)
    return Image.open(io.BytesIO(data)).convert("RGBA")


def preview(src: Path, info: dict, text: str | None, st: CaptionStyle, t: float, width: int = 960) -> bytes:
    """One video frame with the caption drawn exactly like the final export (same renderer, scaled)."""
    W, H = info["width"], info["height"]
    frame = frame_at(src, t, width)
    if text:
        cap, pos = render_cue(text, st, W, H)  # at full resolution, then scaled: identical to the export
        k = frame.width / W
        cap = cap.resize((max(1, round(cap.width * k)), max(1, round(cap.height * k))), Image.LANCZOS)
        frame.alpha_composite(cap, (round(pos["x"] * k), round(pos["y"] * k)))
    buf = io.BytesIO()
    frame.convert("RGB").save(buf, "JPEG", quality=88)
    return buf.getvalue()


def _overlay_list(cues: list[dict], st: CaptionStyle, W: int, H: int, duration: float, work: Path,
                  on_progress: Callable[[float], None] | None) -> tuple[Path, int]:
    work.mkdir(parents=True, exist_ok=True)
    blank = work / "blank.png"
    Image.new("RGBA", (W, H), (0, 0, 0, 0)).save(blank, compress_level=1)
    lines = ["ffconcat version 1.0"]
    t, missing = 0.0, 0
    for i, c in enumerate(cues):
        if c["start"] >= duration:
            break
        if c["start"] > t + 0.001:
            lines += ["file blank.png", f"duration {c['start'] - t:.3f}"]
        img, pos = render_cue(c["text"], st, W, H)
        missing += pos["notdef"]
        full = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        full.alpha_composite(img, (max(0, pos["x"]), max(0, pos["y"])))
        name = f"c{i:05d}.png"
        full.save(work / name, compress_level=1)
        end = min(c["end"], duration)
        lines += [f"file {name}", f"duration {end - max(c['start'], t):.3f}"]
        t = end
        if on_progress:
            on_progress((i + 1) / len(cues))
    if duration > t:
        lines += ["file blank.png", f"duration {duration - t:.3f}"]
    lines.append("file blank.png")  # concat quirk: the last file's duration needs a following entry
    lst = work / "captions.ffconcat"
    lst.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return lst, missing


def burn(src: Path, info: dict, cues: list[dict], st: CaptionStyle, out: Path, encoding: dict, *,
         hw_decode: bool = False, on_progress: Callable[[float, str], None] | None = None,
         cancelled: Callable[[], bool] | None = None) -> dict:
    if out.resolve() == src.resolve():
        raise ValueError("The output must be a new file; the original is never overwritten.")
    W, H, dur = info["width"], info["height"], float(info["duration"] or 0)
    if not (W and H and dur):
        raise ValueError("This file has no video picture to put captions on.")
    work = out.parent / f".sx-captions-{out.stem}"
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.stem + ".part.mp4")
    try:
        say = on_progress or (lambda *_: None)
        lst, missing = _overlay_list(cues, st, W, H, dur, work, lambda x: say(0.05 * x, "Drawing captions…"))
        fc = "[0:v][1:v]overlay=0:0:format=auto:eof_action=pass:repeatlast=0,format=yuv420p[v]"
        base = ["-i", str(src), "-f", "concat", "-safe", "0", "-i", str(lst), "-filter_complex", fc,
                "-map", "[v]", "-map", "0:a?", "-c:a", "copy", "-movflags", "+faststart", "-shortest", str(tmp)]
        attempts = []
        if encoding.get("hardware") and encoding.get("video_codec") == "h264_nvenc":
            attempts.append(("h264_nvenc", ["-hwaccel", "cuda"] if hw_decode else [],
                             ["-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "19", "-b:v", "0",
                              "-profile:v", "high"]))
        attempts.append(("libx264", [], ["-c:v", "libx264", "-preset", "medium", "-crf", "18"]))
        errors = []
        for name, pre, vargs in attempts:
            try:
                ff.run([*pre, *base[:-1], *vargs, base[-1]], duration=dur,
                       on_progress=lambda x: say(0.05 + 0.95 * x, f"Encoding with {name}… {round(x * 100)}%"),
                       cancelled=cancelled, timeout=12 * 3600)
                tmp.replace(out)
                return {"output": str(out), "encoder": name, "fallback": bool(errors),
                        "fallback_reason": errors[0] if errors else None, "cues": len(cues), "missing_glyphs": missing}
            except ff.FFmpegError as e:
                tmp.unlink(missing_ok=True)
                if str(e) == "cancelled":
                    raise
                log.warning("%s failed: %s", name, e)
                errors.append(f"{name}: {str(e)[-300:]}")
        raise ff.FFmpegError("All encoders failed. " + " | ".join(errors))
    finally:
        shutil.rmtree(work, ignore_errors=True)
        tmp.unlink(missing_ok=True)
