"""Motion Graphics: animated lower thirds, titles and callouts with Bangla-safe text.

Text is drawn once by the HarfBuzz/FreeType renderer; every frame is then composed from those images with eased
keyframes (position, width, scale, opacity). Output: transparent ProRes 4444 (.mov, for Premiere / After Effects),
transparent WebM (VP9 alpha), or laid straight onto a video as a new file."""
from __future__ import annotations

import io
import logging
import math
import shutil
import time
from dataclasses import asdict, dataclass, fields
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image, ImageDraw

from sx_engine.gpu import workload
from sx_engine.media import ff
from sx_engine.typography import render as tr
from sx_engine.typography.fonts import fonts

log = logging.getLogger(__name__)

KINDS = {"lower_third": "Lower third", "title": "Title", "callout": "Callout"}


@dataclass
class Graphic:
    kind: str = "lower_third"
    title: str = "সাকিব"
    subtitle: str = "SX Studio"
    font_id: str | None = None
    accent: str = "#7C3AED"
    text_color: str = "#FFFFFF"
    box_color: str = "#111827"
    box_opacity: float = 0.85
    position: str = "left"      # lower third: left / center / right
    size: float = 1.0           # overall scale
    duration: float = 4.0       # seconds on screen (in + hold + out)

    @classmethod
    def from_dict(cls, d: dict | None) -> "Graphic":
        names = {f.name for f in fields(cls)}
        g = cls(**{k: v for k, v in (d or {}).items() if k in names})
        if g.kind not in KINDS:
            raise ValueError(f"Unknown graphic: {g.kind}")
        if g.position not in ("left", "center", "right"):
            g.position = "left"
        g.title, g.subtitle = str(g.title)[:120], str(g.subtitle)[:160]
        if not g.title.strip():
            raise ValueError("Write a title")
        g.size = min(max(float(g.size), 0.4), 2.5)
        g.duration = min(max(float(g.duration), 1.5), 30.0)
        g.box_opacity = min(max(float(g.box_opacity), 0.0), 1.0)
        for c in (g.accent, g.text_color, g.box_color):
            tr._rgba(c)
        if not g.font_id or fonts.get(g.font_id) is None:
            f = fonts.default_bengali()
            g.font_id = f.id if f else None
        return g


# ---------------- easing ----------------
def _clamp(x: float) -> float:
    return 0.0 if x < 0 else 1.0 if x > 1 else x


def ease_out(x: float) -> float:
    x = _clamp(x)
    return 1 - (1 - x) ** 3


def ease_in(x: float) -> float:
    x = _clamp(x)
    return x ** 3


def back_out(x: float, s: float = 1.7) -> float:
    x = _clamp(x) - 1
    return 1 + (s + 1) * x ** 3 + s * x ** 2


def _seg(t: float, a: float, b: float) -> float:
    return _clamp((t - a) / max(b - a, 1e-6))


def _fade(img: Image.Image, a: float) -> Image.Image:
    if a >= 0.999:
        return img
    out = img.copy()
    out.putalpha(img.getchannel("A").point(lambda v: round(v * max(a, 0))))
    return out


def _scaled(img: Image.Image, s: float) -> Image.Image:
    if abs(s - 1) < 1e-3:
        return img
    return img.resize((max(1, round(img.width * s)), max(1, round(img.height * s))), Image.LANCZOS)


class Renderer:
    """Pre-renders the text for one graphic at one output size; frame(t) composes a full transparent frame."""

    def __init__(self, g: Graphic, W: int, H: int):
        self.g, self.W, self.H = g, W, H
        k = min(W, H) / 1080 * g.size
        self.k = k
        big = 120 if g.kind == "title" else 62 if g.kind == "lower_third" else 56
        small = 48 if g.kind == "title" else 34
        shadow = dict(shadow_opacity=0.55, shadow_blur=10 * k, shadow_dx=0, shadow_dy=4 * k) if g.kind == "title" else dict(shadow_opacity=0.0)
        base = dict(color=g.text_color, stroke_width=0, padding=2 * k, align="center", **shadow)
        self.t_img, st1 = tr.render(g.title, g.font_id, tr.TextStyle(size=big * k, max_width=W * 0.8, **base))
        self.missing = st1.get("notdef", 0)
        self.s_img = None
        if g.subtitle.strip() and g.kind != "callout":
            sub_color = "#E5E7EB" if g.kind == "lower_third" else g.text_color
            self.s_img, st2 = tr.render(g.subtitle, g.font_id, tr.TextStyle(**{**base, "color": sub_color}, size=small * k,
                                                                           max_width=W * 0.8))
            self.missing += st2.get("notdef", 0)

    def frame(self, t: float) -> Image.Image:
        return getattr(self, "_" + self.g.kind)(t)

    # in/out timing shared by all kinds
    def _io(self, t: float, tin: float, tout: float) -> tuple[float, float]:
        d = self.g.duration
        return ease_out(_seg(t, 0, tin)), 1 - ease_in(_seg(t, d - tout, d))

    def _lower_third(self, t: float) -> Image.Image:
        g, W, H, k = self.g, self.W, self.H, self.k
        im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        pad, gap, acc_w = 28 * k, 6 * k, 12 * k
        tw = max(self.t_img.width, self.s_img.width if self.s_img else 0)
        bw = tw + 2 * pad
        th = self.t_img.height + (self.s_img.height + gap if self.s_img else 0)
        bh = th + 2 * pad * 0.6
        x0 = {"left": W * 0.06, "center": (W - bw) / 2, "right": W * 0.94 - bw}[g.position]
        y0 = H * 0.86 - bh
        grow, out = self._io(t, 0.55, 0.45)
        vis = grow * out
        if vis <= 0.001:
            return im
        d = ImageDraw.Draw(im)
        # accent bar drops in first, then the box grows to the right
        acc_h = bh * ease_out(_seg(t, 0, 0.25)) * out
        d.rectangle([x0 - acc_w, y0 + (bh - acc_h) / 2, x0, y0 + (bh + acc_h) / 2], fill=tr._rgba(g.accent))
        cur_w = bw * ease_out(_seg(t, 0.12, 0.6)) * out
        if cur_w > 1:
            box = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            ImageDraw.Draw(box).rectangle([x0, y0, x0 + cur_w, y0 + bh], fill=tr._rgba(g.box_color, g.box_opacity))
            im.alpha_composite(box)
            # text revealed by the growing box (clipped), then fades out
            tx, ty = x0 + pad, y0 + pad * 0.6
            layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            layer.alpha_composite(self.t_img, (round(tx), round(ty)))
            if self.s_img:
                a = ease_out(_seg(t, 0.35, 0.8))
                layer.alpha_composite(_fade(self.s_img, a), (round(tx), round(ty + self.t_img.height + gap)))
            clip = Image.new("L", (W, H), 0)
            ImageDraw.Draw(clip).rectangle([x0, y0, x0 + cur_w, y0 + bh], fill=255)
            layer.putalpha(Image.fromarray(np.minimum(
                np.array(layer.getchannel("A")), np.array(clip))))
            im.alpha_composite(_fade(layer, out))
        return im

    def _title(self, t: float) -> Image.Image:
        W, H, k, g = self.W, self.H, self.k, self.g
        im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        a_in, a_out = self._io(t, 0.7, 0.5)
        a = a_in * a_out
        if a <= 0.001:
            return im
        s = 0.86 + 0.14 * ease_out(_seg(t, 0, 0.7))
        ti = _fade(_scaled(self.t_img, s), a)
        total_h = self.t_img.height + (self.s_img.height + 24 * k if self.s_img else 0) + 22 * k
        y = (H - total_h) / 2
        im.alpha_composite(ti, (round((W - ti.width) / 2), round(y + (self.t_img.height - ti.height) / 2)))
        # accent line grows from the centre
        lw = min(self.t_img.width, W * 0.5) * 0.6 * ease_out(_seg(t, 0.25, 0.9)) * a_out
        ly = y + self.t_img.height + 6 * k
        if lw > 1:
            ImageDraw.Draw(im).rounded_rectangle([W / 2 - lw / 2, ly, W / 2 + lw / 2, ly + 8 * k], radius=4 * k,
                                                 fill=tr._rgba(g.accent))
        if self.s_img:
            sa = ease_out(_seg(t, 0.45, 1.0)) * a_out
            rise = (1 - ease_out(_seg(t, 0.45, 1.0))) * 20 * k
            im.alpha_composite(_fade(self.s_img, sa), (round((W - self.s_img.width) / 2), round(ly + 22 * k + rise)))
        return im

    def _callout(self, t: float) -> Image.Image:
        W, H, k, g = self.W, self.H, self.k, self.g
        im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        d = g.duration
        s_in = back_out(_seg(t, 0, 0.45))
        s_out = 1 - ease_in(_seg(t, d - 0.35, d))
        s = max(0.0, s_in * s_out)
        if s <= 0.01:
            return im
        padx, pady = 34 * k, 18 * k
        pw, ph = self.t_img.width + 2 * padx, self.t_img.height + 2 * pady
        pill = Image.new("RGBA", (round(pw), round(ph)), (0, 0, 0, 0))
        ImageDraw.Draw(pill).rounded_rectangle([0, 0, pw - 1, ph - 1], radius=ph / 2, fill=tr._rgba(g.accent))
        pill.alpha_composite(self.t_img, (round(padx), round(pady)))
        # gentle pulse while on screen
        pulse = 1 + 0.025 * math.sin(max(0.0, t - 0.45) * 2 * math.pi / 1.2) if 0.45 < t < d - 0.35 else 1
        p = _scaled(pill, s * pulse)
        cx, cy = W * 0.5, H * 0.2
        im.alpha_composite(p, (round(cx - p.width / 2), round(cy - p.height / 2)))
        return im


def preview_png(g: Graphic, t: float, W: int, H: int) -> tuple[bytes, int]:
    """(PNG of the frame at t, number of characters the font cannot draw, e.g. emoji)."""
    r = Renderer(g, W, H)
    buf = io.BytesIO()
    r.frame(t).save(buf, "PNG", compress_level=1)
    return buf.getvalue(), r.missing


def _frames(g: Graphic, W: int, H: int, fps: float, work: Path, say: Callable[[float, str], None],
            cancelled: Callable[[], bool] | None) -> int:
    r = Renderer(g, W, H)
    n = max(1, round(g.duration * fps))
    work.mkdir(parents=True, exist_ok=True)
    last, last_name = None, None
    for i in range(n):
        if cancelled and cancelled():
            raise ff.FFmpegError("cancelled")
        if i % 30 == 0:
            workload.thermal.cool_down(cancelled, lambda m: say(0.6 * (i + 1) / n, m))
        img = r.frame(i / fps)
        data = img.tobytes()
        name = work / f"f{i:05d}.png"
        if data == last and last_name:   # holds: reuse the identical frame
            shutil.copyfile(last_name, name)
        else:
            img.save(name, compress_level=1)
            last, last_name = data, name
        if i % 10 == 0:
            say(0.6 * (i + 1) / n, f"Drawing frames… {i + 1}/{n}")
    return n


def export_alpha(g: Graphic, W: int, H: int, fps: float, fmt: str, out: Path, *,
                 on_progress: Callable[[float, str], None] | None = None, cancelled: Callable[[], bool] | None = None) -> dict:
    """Transparent clip: 'prores' (.mov ProRes 4444 with alpha) or 'webm' (VP9 with alpha)."""
    say = on_progress or (lambda *_: None)
    t0 = time.time()
    work = out.parent / f".sx-mg-{out.stem}"
    tmp = out.with_name(out.stem + ".part" + out.suffix)
    try:
        n = _frames(g, W, H, fps, work, say, cancelled)
        enc = (["-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le", "-alpha_bits", "16"] if fmt == "prores"
               else ["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "24", "-row-mt", "1", "-auto-alt-ref", "0"])
        ff.run(["-framerate", f"{fps:g}", "-i", str(work / "f%05d.png"), *enc, str(tmp)], duration=g.duration,
               on_progress=lambda x: say(0.6 + 0.4 * x, f"Encoding… {round(x * 100)}%"), cancelled=cancelled, timeout=3600)
        tmp.replace(out)
        return {"output": str(out), "frames": n, "width": W, "height": H, "fps": fps, "format": fmt,
                "seconds": round(time.time() - t0, 1)}
    finally:
        shutil.rmtree(work, ignore_errors=True)
        tmp.unlink(missing_ok=True)


def burn(g: Graphic, src: Path, info: dict, at: float, out: Path, encoding: dict, *, hw_decode: bool = False,
         on_progress: Callable[[float, str], None] | None = None, cancelled: Callable[[], bool] | None = None) -> dict:
    """New video with the graphic laid over the source from second `at`. The source is only read."""
    if out.resolve() == src.resolve():
        raise ValueError("The output must be a new file; the original is never overwritten.")
    W, H, dur = info.get("width"), info.get("height"), float(info.get("duration") or 0)
    if info.get("kind") != "video" or not (W and H and dur):
        raise ValueError("Motion graphics can only be placed on a video.")
    at = min(max(0.0, at), max(0.0, dur - 0.1))
    fps = float(info.get("fps") or 30)
    say = on_progress or (lambda *_: None)
    work = out.parent / f".sx-mg-{out.stem}"
    tmp = out.with_name(out.stem + ".part.mp4")
    try:
        _frames(g, W, H, fps, work, lambda x, m: say(0.15 * x / 0.6, m), cancelled)
        fc = (f"[1:v]setpts=PTS+{at:.3f}/TB[g];[0:v][g]overlay=0:0:format=auto:eof_action=pass,format=yuv420p[v]")
        base = ["-i", str(src), "-framerate", f"{fps:g}", "-i", str(work / "f%05d.png"), "-filter_complex", fc,
                "-map", "[v]", "-map", "0:a?", "-c:a", "copy", "-movflags", "+faststart"]
        attempts = []
        if encoding.get("hardware") and encoding.get("video_codec") == "h264_nvenc":
            attempts.append(("h264_nvenc", ["-hwaccel", "cuda"] if hw_decode else [],
                             ["-c:v", "h264_nvenc", "-preset", encoding.get("preset") or "p4", "-rc", "vbr", "-cq", "19", "-b:v", "0"]))
        attempts.append(("libx264", [], ["-c:v", "libx264", "-preset", "medium", "-crf", "18"]))
        errors = []
        for name, pre, vargs in attempts:
            try:
                ff.run([*pre, *base, *vargs, str(tmp)], duration=dur,
                       on_progress=lambda x: say(0.15 + 0.85 * x, f"Encoding with {name}… {round(x * 100)}%"),
                       cancelled=cancelled, timeout=12 * 3600)
                tmp.replace(out)
                return {"output": str(out), "encoder": name, "fallback": bool(errors), "at": at}
            except ff.FFmpegError as e:
                tmp.unlink(missing_ok=True)
                if str(e) == "cancelled":
                    raise
                errors.append(f"{name}: {str(e)[-300:]}")
        raise ff.FFmpegError("All encoders failed. " + " | ".join(errors))
    finally:
        shutil.rmtree(work, ignore_errors=True)
        tmp.unlink(missing_ok=True)


def to_dict(g: Graphic) -> dict:
    return asdict(g)
