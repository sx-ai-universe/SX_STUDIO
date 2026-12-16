"""Motion Graphics Studio: layered compositions with keyframed transforms.

A composition is plain JSON (it is also the project file and the preset format):

    {"version": 1, "name": str, "width": int, "height": int, "fps": float, "duration": float,
     "background": "#rrggbb" | null, "layers": [layer, ...]}            # layers drawn first to last (bottom to top)

    layer = {"id", "name", "type": "text" | "shape" | "image", "start", "end", "hidden",
             "text": {...} | "shape": {...} | "image": {"asset_id"},
             "transform": {"x", "y", "scale_x", "scale_y", "rotation", "opacity", "anchor_x", "anchor_y",
                           "skew_x", "blur", "reveal"},
             "reveal_dir": "left" | "right" | "up" | "down" | "center",
             "keys": {prop: [{"t": seconds, "v": value, "ease": EASE, "bez": [x1, y1, x2, y2]?}, ...]}}

Animatable props: the transform values, shape "w"/"h", and "color" (shape fill or text colour). A key's ease shapes
the move from that key to the next one. The desktop preview (desktop/src/pages/motion/model.ts) uses the same maths,
so what you see while editing is what gets exported. Text is drawn by the HarfBuzz/FreeType renderer, so Bangla
conjuncts stay correct whatever the animation does."""
from __future__ import annotations

import copy
import logging
import math
import shutil
import subprocess
import uuid
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from sx_engine.gpu import workload
from sx_engine.media import ff
from sx_engine.typography import render as tr
from sx_engine.typography.fonts import fonts

log = logging.getLogger(__name__)

EASES = ("linear", "in", "out", "in_out", "hold", "bezier")
TRANSFORM = {"x": 960.0, "y": 540.0, "scale_x": 1.0, "scale_y": 1.0, "rotation": 0.0, "opacity": 1.0,
             "anchor_x": 0.5, "anchor_y": 0.5, "skew_x": 0.0, "blur": 0.0, "reveal": 1.0}
ANIMATABLE = set(TRANSFORM) - {"anchor_x", "anchor_y"} | {"w", "h", "color", "sweep", "count"}
TEXT = {"text": "Text", "font_id": None, "size": 96.0, "color": "#FFFFFF", "stroke_width": 0.0, "stroke_color": "#000000",
        "shadow_opacity": 0.0, "shadow_blur": 8.0, "shadow_dx": 0.0, "shadow_dy": 4.0, "letter_spacing": 0.0,
        "line_spacing": 1.2, "align": "center", "max_width": 0.0}
SHAPE = {"kind": "rect", "w": 400.0, "h": 120.0, "radius": 0.0, "color": "#7C3AED", "stroke_width": 0.0,
         "stroke_color": "#FFFFFF", "start_angle": -90.0, "sweep": 360.0}
SHAPES = ("rect", "ellipse", "triangle", "arc")
COUNTER = {"value": 100.0, "decimals": 0, "prefix": "", "suffix": "", "bengali": False, "group": True}
BN_DIGITS = str.maketrans("0123456789", "০১২৩৪৫৬৭৮৯")
BUILTIN_IMAGES = {"builtin:sx-logo": "sx-logo.png"}
REVEALS = ("left", "right", "up", "down", "center")
LIMITS = {"layers": 60, "keys": 2000, "duration": 120.0, "side": 4096}
FORMATS = {"prores": ".mov", "webm": ".webm", "mp4": ".mp4", "gif": ".gif", "png": "", "json": ".json"}


# ---------------- easing ----------------
def _clamp(x: float, a: float = 0.0, b: float = 1.0) -> float:
    return a if x < a else b if x > b else x


def bezier(x1: float, y1: float, x2: float, y2: float, x: float) -> float:
    """CSS cubic-bezier(x1, y1, x2, y2) at progress x (0..1)."""
    x = _clamp(x)
    x1, x2 = _clamp(x1), _clamp(x2)

    def bx(s: float) -> float:
        return 3 * x1 * s * (1 - s) ** 2 + 3 * x2 * s * s * (1 - s) + s ** 3

    lo, hi = 0.0, 1.0
    for _ in range(40):  # bisection: monotonic in s because x1, x2 are within 0..1
        mid = (lo + hi) / 2
        if bx(mid) < x:
            lo = mid
        else:
            hi = mid
    s = (lo + hi) / 2
    return 3 * y1 * s * (1 - s) ** 2 + 3 * y2 * s * s * (1 - s) + s ** 3


def ease(kind: str, x: float, bez: list[float] | None = None) -> float:
    x = _clamp(x)
    if kind == "linear":
        return x
    if kind == "in":
        return x ** 3
    if kind == "out":
        return 1 - (1 - x) ** 3
    if kind == "in_out":
        return 4 * x ** 3 if x < 0.5 else 1 - (-2 * x + 2) ** 3 / 2
    if kind == "hold":
        return 0.0 if x < 1 else 1.0
    if kind == "bezier" and bez and len(bez) == 4:
        return bezier(*bez, x)
    return x


def _rgb(c: str) -> tuple[int, int, int]:
    return tr._rgba(c)[:3]


def _hex(r: float, g: float, b: float) -> str:
    return "#%02X%02X%02X" % tuple(round(_clamp(v, 0, 255)) for v in (r, g, b))


def mix_color(a: str, b: str, u: float) -> str:
    ra, rb = _rgb(a), _rgb(b)
    return _hex(*(ra[i] + (rb[i] - ra[i]) * u for i in range(3)))


def _segment(keys: list[dict], t: float) -> tuple[dict, dict, float]:
    """The two keys around t and the eased progress between them (0 before the first key, 1 after the last)."""
    if t <= keys[0]["t"]:
        return keys[0], keys[0], 0.0
    if t >= keys[-1]["t"]:
        return keys[-1], keys[-1], 1.0
    for a, b in zip(keys, keys[1:]):
        if a["t"] <= t < b["t"]:
            x = (t - a["t"]) / max(b["t"] - a["t"], 1e-9)
            return a, b, ease(a.get("ease", "linear"), x, a.get("bez"))
    return keys[-1], keys[-1], 1.0


def value_at(layer: dict, prop: str, t: float):
    keys = layer.get("keys", {}).get(prop)
    if not keys:
        return base_value(layer, prop)
    a, b, u = _segment(keys, t)
    if prop == "color":
        return a["v"] if a is b else mix_color(a["v"], b["v"], u)
    return a["v"] + (b["v"] - a["v"]) * u


def base_value(layer: dict, prop: str):
    if prop in TRANSFORM:
        return layer["transform"][prop]
    if prop in ("w", "h"):
        return layer["shape"][prop]
    if prop == "color":
        return (layer.get("shape") or layer.get("text"))["color"]
    if prop == "sweep":
        return layer["shape"]["sweep"]
    if prop == "count":
        return layer["text"]["counter"]["value"]
    raise KeyError(prop)


def counter_text(c: dict, v: float) -> str:
    """A counter's number as shown: fixed decimals, rounded half up, optional 1,234 grouping and Bangla digits
    (the same steps in the preview, so both show the same text)."""
    d = int(c["decimals"])
    n = math.floor(abs(v) * 10 ** d + 0.5)
    whole, frac = str(n // 10 ** d), str(n % 10 ** d).rjust(d, "0") if d else ""
    if c["group"]:
        whole = ",".join([whole[max(0, i - 3):i] for i in range(len(whole), 0, -3)][::-1])
    s = ("-" if v < 0 and n else "") + whole + ("." + frac if d else "")
    return c["prefix"] + (s.translate(BN_DIGITS) if c["bengali"] else s) + c["suffix"]


def display_text(layer: dict, t: float) -> str:
    c = layer["text"].get("counter")
    return counter_text(c, value_at(layer, "count", t)) if c else layer["text"]["text"]


# ---------------- validation ----------------
def _num(v, default: float, lo: float, hi: float) -> float:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    return default if math.isnan(f) else _clamp(f, lo, hi)


def _color(v, default: str) -> str:
    try:
        return _hex(*_rgb(str(v)))
    except ValueError:
        return default


PROP_RANGE = {"x": (-20000, 20000), "y": (-20000, 20000), "scale_x": (-20, 20), "scale_y": (-20, 20),
              "rotation": (-36000, 36000), "opacity": (0, 1), "anchor_x": (-40, 40), "anchor_y": (-40, 40),
              "skew_x": (-80, 80), "blur": (0, 400), "reveal": (0, 1), "w": (0, 8192), "h": (0, 8192),
              "sweep": (-360, 360), "count": (-1e12, 1e12)}


def _clean_layer(d: dict, comp_dur: float) -> dict:
    kind = d.get("type")
    if kind not in ("text", "shape", "image", "video", "audio"):
        raise ValueError(f"Unknown layer type: {kind}")
    lay = {"id": str(d.get("id") or uuid.uuid4().hex[:10])[:40], "name": str(d.get("name") or kind.title())[:80],
           "type": kind, "hidden": bool(d.get("hidden", False)),
           "start": _num(d.get("start"), 0.0, 0, comp_dur), "end": _num(d.get("end"), comp_dur, 0, comp_dur)}
    if lay["end"] <= lay["start"]:
        lay["end"] = min(comp_dur, lay["start"] + 0.1)
    tf = d.get("transform") or {}
    lay["transform"] = {k: _num(tf.get(k), v, *PROP_RANGE[k]) for k, v in TRANSFORM.items()}
    lay["reveal_dir"] = d.get("reveal_dir") if d.get("reveal_dir") in REVEALS else "left"
    lay["clip"] = bool(d.get("clip", False))  # shown only where the layer below it is (a clipping mask)
    if kind == "text":
        src = {**TEXT, **(d.get("text") or {})}
        t = {"text": str(src["text"])[:600], "font_id": src.get("font_id") or None,
             "size": _num(src["size"], 96, 4, 1000), "color": _color(src["color"], "#FFFFFF"),
             "stroke_width": _num(src["stroke_width"], 0, 0, 80), "stroke_color": _color(src["stroke_color"], "#000000"),
             "shadow_opacity": _num(src["shadow_opacity"], 0, 0, 1), "shadow_blur": _num(src["shadow_blur"], 8, 0, 200),
             "shadow_dx": _num(src["shadow_dx"], 0, -200, 200), "shadow_dy": _num(src["shadow_dy"], 4, -200, 200),
             "letter_spacing": _num(src["letter_spacing"], 0, -50, 400), "line_spacing": _num(src["line_spacing"], 1.2, 0.6, 4),
             "align": src["align"] if src["align"] in ("left", "center", "right") else "center",
             "max_width": _num(src["max_width"], 0, 0, 8192), "counter": None}
        if isinstance(src.get("counter"), dict):
            c = {**COUNTER, **src["counter"]}
            t["counter"] = {"value": _num(c["value"], 100, *PROP_RANGE["count"]), "decimals": int(_num(c["decimals"], 0, 0, 4)),
                            "prefix": str(c["prefix"])[:40], "suffix": str(c["suffix"])[:40],
                            "bengali": bool(c["bengali"]), "group": bool(c["group"])}
        if not t["font_id"] or fonts.get(t["font_id"]) is None:
            f = fonts.default_bengali()
            t["font_id"] = f.id if f else None
        lay["text"] = t
    elif kind == "shape":
        src = {**SHAPE, **(d.get("shape") or {})}
        lay["shape"] = {"kind": src["kind"] if src["kind"] in SHAPES else "rect", "w": _num(src["w"], 400, 0, 8192),
                        "h": _num(src["h"], 120, 0, 8192), "radius": _num(src["radius"], 0, 0, 4096),
                        "color": _color(src["color"], "#7C3AED"), "stroke_width": _num(src["stroke_width"], 0, 0, 400),
                        "stroke_color": _color(src["stroke_color"], "#FFFFFF"), "fill": bool(src.get("fill", True)),
                        "start_angle": _num(src["start_angle"], -90, -3600, 3600), "sweep": _num(src["sweep"], 360, -360, 360)}
    elif kind == "image":
        lay["image"] = {"asset_id": str((d.get("image") or {}).get("asset_id") or "")[:40]}
    elif kind == "video":
        v = d.get("video") or {}
        lay["video"] = {"asset_id": str(v.get("asset_id") or "")[:40], "offset": _num(v.get("offset"), 0, 0, 86400),
                        "volume": _num(v.get("volume"), 1, 0, 2), "muted": bool(v.get("muted", False))}
    else:
        a = d.get("audio") or {}
        lay["audio"] = {"asset_id": str(a.get("asset_id") or "")[:40], "offset": _num(a.get("offset"), 0, 0, 86400),
                        "volume": _num(a.get("volume"), 1, 0, 2), "fade_in": _num(a.get("fade_in"), 0, 0, 30),
                        "fade_out": _num(a.get("fade_out"), 0, 0, 30)}
    keys = {}
    for prop, ks in (d.get("keys") or {}).items():
        if prop not in ANIMATABLE or not isinstance(ks, list) or not ks:
            continue
        if prop in ("w", "h", "sweep") and kind != "shape":
            continue
        if prop == "count" and not (kind == "text" and lay["text"]["counter"]):
            continue
        if prop == "color" and kind in ("image", "video", "audio"):
            continue
        if kind == "audio":
            continue
        out = []
        for k in ks[:LIMITS["keys"]]:
            e = k.get("ease") if k.get("ease") in EASES else "linear"
            v = _color(k.get("v"), base_value(lay, "color")) if prop == "color" else _num(k.get("v"), base_value(lay, prop), *PROP_RANGE[prop])
            item = {"t": _num(k.get("t"), 0, 0, comp_dur), "v": v, "ease": e}
            if e == "bezier":
                b = k.get("bez") or [0.25, 0.1, 0.25, 1]
                item["bez"] = [_num(b[0], 0.25, 0, 1), _num(b[1], 0.1, -2, 3), _num(b[2], 0.25, 0, 1), _num(b[3], 1, -2, 3)]
            out.append(item)
        out.sort(key=lambda k: k["t"])
        dedup = []
        for k in out:  # one key per moment
            if dedup and abs(dedup[-1]["t"] - k["t"]) < 1e-4:
                dedup[-1] = k
            else:
                dedup.append(k)
        keys[prop] = dedup
    lay["keys"] = keys
    return lay


def clean(d: dict) -> dict:
    """A safe, complete composition from user JSON (unknown fields dropped, numbers clamped)."""
    if not isinstance(d, dict):
        raise ValueError("Not a motion graphics composition")
    W = int(_num(d.get("width"), 1920, 16, LIMITS["side"])) // 2 * 2
    H = int(_num(d.get("height"), 1080, 16, LIMITS["side"])) // 2 * 2
    dur = _num(d.get("duration"), 5.0, 0.2, LIMITS["duration"])
    bg = d.get("background")
    comp = {"version": 1, "name": str(d.get("name") or "Untitled graphic")[:120], "width": W, "height": H,
            "fps": _num(d.get("fps"), 30, 1, 120), "duration": dur,
            "background": _color(bg, "#000000") if bg else None, "layers": []}
    layers = d.get("layers") or []
    if len(layers) > LIMITS["layers"]:
        raise ValueError(f"At most {LIMITS['layers']} layers")
    seen = set()
    for raw in layers:
        lay = _clean_layer(raw or {}, dur)
        while lay["id"] in seen:
            lay["id"] = uuid.uuid4().hex[:10]
        seen.add(lay["id"])
        comp["layers"].append(lay)
    return comp


def render_scale(layer: dict) -> float:
    """Text is drawn this many times larger when it is scaled up, so zooms stay sharp (same rule in the preview)."""
    vals = [abs(layer["transform"]["scale_x"]), abs(layer["transform"]["scale_y"])]
    for p in ("scale_x", "scale_y"):
        vals += [abs(k["v"]) for k in layer["keys"].get(p, [])]
    return _clamp(math.ceil(max(vals) * 4) / 4, 1.0, 3.0)


# ---------------- drawing one layer ----------------
def _image_path(asset_id: str) -> Path:
    if asset_id in BUILTIN_IMAGES:
        from sx_engine.core.config import settings
        return settings.assets_dir / "motion" / BUILTIN_IMAGES[asset_id]
    from sx_engine.captions import store
    p, info, a = store._source(asset_id)
    if info.get("kind") != "image":
        raise ValueError("An image layer needs an image (PNG, JPG…) from Assets.")
    return p


def text_image(layer: dict, color: str | None = None, text: str | None = None) -> tuple[Image.Image, float, int]:
    """The text layer's picture at render_scale, its scale and the number of characters the font cannot draw."""
    t, k = layer["text"], render_scale(layer)
    if not t["font_id"]:
        raise ValueError("No font for this text")
    st = tr.TextStyle(size=t["size"] * k, color=color or t["color"], stroke_width=t["stroke_width"] * k,
                      stroke_color=t["stroke_color"], shadow_opacity=t["shadow_opacity"], shadow_blur=t["shadow_blur"] * k,
                      shadow_dx=t["shadow_dx"] * k, shadow_dy=t["shadow_dy"] * k, letter_spacing=t["letter_spacing"] * k,
                      line_spacing=t["line_spacing"], align=t["align"], max_width=(t["max_width"] * k) or None,
                      padding=4 * k)
    img, stats = tr.render((t["text"] if text is None else text) or " ", t["font_id"], st)
    return img, k, int(stats.get("notdef", 0))


def _arc(d: ImageDraw.ImageDraw, s: dict, W: float, H: float, sw: float, fill, line, sweep: float) -> None:
    """Part of an ellipse from start_angle (0 = right, -90 = top, clockwise) over `sweep` degrees. Filled: a pie
    slice. Not filled: a ring of the outline's width with round ends (progress rings)."""
    if abs(sweep) < 0.05:
        return
    cx, cy, a0 = W / 2, H / 2, math.radians(s["start_angle"])
    n = max(8, int(abs(sweep) / 2))
    angs = [a0 + math.radians(sweep) * i / n for i in range(n + 1)]
    pt = lambda rx, ry, a: (cx + rx * math.cos(a), cy + ry * math.sin(a))
    if fill:
        pts = [pt(W / 2, H / 2, a) for a in angs]
        d.polygon(pts if abs(sweep) >= 359.99 else [(cx, cy)] + pts, fill=fill)
    if line:
        rx, ry = max(0.0, W / 2 - sw / 2), max(0.0, H / 2 - sw / 2)  # line centred inside the box, as the preview
        outer = [pt(rx + sw / 2, ry + sw / 2, a) for a in angs]
        inner = [pt(max(0.0, rx - sw / 2), max(0.0, ry - sw / 2), a) for a in reversed(angs)]
        d.polygon(outer + inner, fill=line)
        if abs(sweep) < 359.99:
            for a in (angs[0], angs[-1]):
                x, y = pt(rx, ry, a)
                d.ellipse([x - sw / 2, y - sw / 2, x + sw / 2, y + sw / 2], fill=line)


def shape_image(layer: dict, w: float, h: float, color: str, sweep: float | None = None) -> Image.Image:
    s = layer["shape"]
    sweep = s["sweep"] if sweep is None else sweep
    W, H = max(1, math.ceil(w)), max(1, math.ceil(h))
    ss = 3  # drawn 3x larger then reduced: smooth edges
    im = Image.new("RGBA", (W * ss, H * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    sw = s["stroke_width"] * ss
    fill = tr._rgba(color) if s.get("fill", True) else None
    line = tr._rgba(s["stroke_color"]) if sw > 0 else None
    box = [0, 0, W * ss - 1, H * ss - 1]  # Pillow draws outlines inside the box: the stroke covers 0..sw from the edge
    if s["kind"] == "ellipse":
        d.ellipse(box, fill=fill, outline=line, width=round(sw))
    elif s["kind"] == "triangle":  # pointing right (an arrow head); lines are centred on the path, so inset it
        i = sw / 2
        pts = [(i, i), (W * ss - 1 - i, (H * ss - 1) / 2), (i, H * ss - 1 - i)]
        d.polygon(pts, fill=fill)
        if line:
            d.line(pts + [pts[0]], fill=line, width=round(sw), joint="curve")
    elif s["kind"] == "arc":
        _arc(d, s, W * ss, H * ss, sw, fill, line, sweep)
    else:
        r = min(s["radius"] * ss, box[2] / 2, box[3] / 2)
        d.rounded_rectangle(box, radius=max(0, r), fill=fill, outline=line, width=round(sw))
    return im.resize((W, H), Image.LANCZOS)


def _reveal(img: Image.Image, r: float, direction: str) -> Image.Image:
    if r >= 0.9999:
        return img
    W, H = img.size
    m = Image.new("L", img.size, 0)
    d = ImageDraw.Draw(m)
    if r > 0:
        if direction == "left":
            d.rectangle([0, 0, W * r - 1, H], fill=255)
        elif direction == "right":
            d.rectangle([W * (1 - r), 0, W, H], fill=255)
        elif direction == "up":
            d.rectangle([0, H * (1 - r), W, H], fill=255)
        elif direction == "down":
            d.rectangle([0, 0, W, H * r - 1], fill=255)
        else:
            d.rectangle([W * (1 - r) / 2, 0, W * (1 + r) / 2 - 1, H], fill=255)
    out = img.copy()
    out.putalpha(Image.fromarray((np.asarray(img.getchannel("A"), np.uint16) * np.asarray(m, np.uint16) // 255).astype(np.uint8)))
    return out


def _media(asset_id: str, kind: str) -> tuple[Path, dict]:
    from sx_engine.captions import store
    p, info, a = store._source(asset_id)
    if info.get("kind") != kind and not (kind == "audio" and info.get("has_audio")):
        raise ValueError(f"A {kind} layer needs a {kind} file from Assets.")
    return p, info


class _VideoReader:
    """Frames of one video at the composition's frame rate, decoded by FFmpeg in order (a jump re-opens it there)."""

    def __init__(self, path: Path, info: dict, fps: float, width: int, height: int):
        self.path, self.fps, self.w, self.h = path, fps, width, height
        self.duration = float(info.get("duration") or 0)
        self.proc: subprocess.Popen | None = None
        self.next = -1
        self.last: tuple[int, Image.Image] | None = None

    def _open(self, idx: int) -> None:
        self.close()
        self.proc = subprocess.Popen(
            [ff._bin("ffmpeg"), "-v", "error", "-nostdin", "-ss", f"{idx / self.fps:.6f}", "-i", str(self.path), "-an",
             "-vf", f"fps={self.fps:.6g},scale={self.w}:{self.h}:flags=bicubic", "-f", "rawvideo", "-pix_fmt", "rgba", "-"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, creationflags=ff.NO_WINDOW)
        self.next = idx

    def frame(self, ts: float) -> Image.Image | None:
        if ts < 0 or (self.duration and ts >= self.duration):
            return None
        idx = int(round(ts * self.fps))
        if self.last and self.last[0] == idx:
            return self.last[1]
        if self.proc is None or idx < self.next or idx > self.next + 30:
            self._open(idx)
        size = self.w * self.h * 4
        im = None
        while self.next <= idx:
            buf = self.proc.stdout.read(size)
            if len(buf) < size:
                self.close()
                return self.last[1] if self.last else None  # the stream ended a frame early: hold the last one
            if self.next == idx:
                im = Image.frombuffer("RGBA", (self.w, self.h), buf, "raw", "RGBA", 0, 1).copy()
            self.next += 1
        self.last = (idx, im)
        return im

    def close(self) -> None:
        if self.proc:
            self.proc.kill()
            self.proc.wait()
            self.proc = None


def video_size(info: dict) -> tuple[float, float]:
    return float(info.get("width") or 1920), float(info.get("height") or 1080)


class Compositor:
    """Draws frames of one composition. Layer pictures are kept between frames."""

    def __init__(self, comp: dict, background: str | None = None, fps: float | None = None, scale: float = 1.0):
        self._fps, self._scale = fps, scale
        self.c = comp
        self.bg = background if background is not None else comp.get("background")
        self._text: dict[tuple, tuple[Image.Image, float]] = {}
        self._images: dict[str, Image.Image] = {}
        self._videos: dict[str, tuple[_VideoReader, float]] = {}
        self.missing = 0

    def close(self) -> None:
        for r, _ in self._videos.values():
            r.close()

    def _video(self, layer: dict, t: float) -> tuple[Image.Image | None, float]:
        lid = layer["id"]
        if lid not in self._videos:
            p, info = _media(layer["video"]["asset_id"], "video")
            vw, vh = video_size(info)
            tf, top = layer["transform"], [abs(layer["transform"]["scale_x"]), abs(layer["transform"]["scale_y"])]
            for pr in ("scale_x", "scale_y"):
                top += [abs(k["v"]) for k in layer["keys"].get(pr, [])]
            # decoded no larger than it can appear on the composition (a 4K clip in a 1080p graphic: half size)
            k = min(1.0, max(self.c["width"], self.c["height"]) * max(top) * self._scale / max(vw, vh))
            w, h = max(2, round(vw * k / 2) * 2), max(2, round(vh * k / 2) * 2)
            self._videos[lid] = (_VideoReader(p, info, self.c["fps"] if self._fps is None else self._fps, w, h), w / vw)
        r, k = self._videos[lid]
        return r.frame(layer["video"]["offset"] + t - layer["start"]), k

    def _text_img(self, layer: dict, color: str, text: str | None = None) -> tuple[Image.Image, float]:
        key = (layer["id"], color, text)
        if key not in self._text:
            img, k, miss = text_image(layer, color, text)
            self.missing = max(self.missing, miss)
            if len(self._text) > 64:
                self._text.clear()
            self._text[key] = (img, k)
        return self._text[key]

    def layer_picture(self, layer: dict, t: float) -> tuple[Image.Image, float]:
        """The layer's own picture at time t (before moving/turning it) and the scale it was drawn at."""
        if layer["type"] == "video":
            return self._video(layer, t)
        if layer["type"] == "shape":
            return shape_image(layer, value_at(layer, "w", t), value_at(layer, "h", t), value_at(layer, "color", t),
                               value_at(layer, "sweep", t)), 1.0
        if layer["type"] == "image":
            aid = layer["image"]["asset_id"]
            if aid not in self._images:
                im = Image.open(_image_path(aid))
                im.load()
                im = im.convert("RGBA")
                if max(im.size) > LIMITS["side"]:
                    im.thumbnail((LIMITS["side"], LIMITS["side"]))
                self._images[aid] = im
            return self._images[aid], 1.0
        keys = layer["keys"].get("color")
        txt = display_text(layer, t) if layer["text"].get("counter") else None
        if not keys:
            return self._text_img(layer, layer["text"]["color"], txt)
        a, b, u = _segment(keys, t)  # colour animation: the two key colours blended (same shapes, so exact)
        ia, k = self._text_img(layer, a["v"], txt)
        if a is b or u <= 0:
            return ia, k
        ib, _ = self._text_img(layer, b["v"], txt)
        return (ib if u >= 1 else Image.blend(ia, ib, u)), k

    def frame(self, t: float, scale: float = 1.0) -> Image.Image:
        W, H = round(self.c["width"] * scale), round(self.c["height"] * scale)
        canvas = Image.new("RGBA", (W, H), tr._rgba(self.bg) if self.bg else (0, 0, 0, 0))
        base = None  # the last ordinary layer as drawn (picture, x0, y0): clipped layers above it show only on it
        for lay in self.c["layers"]:
            if lay["type"] == "audio":
                continue
            clip = lay.get("clip", False)
            placed = None
            if not lay["hidden"] and lay["start"] <= t < lay["end"] and (base is not None or not clip):
                op = value_at(lay, "opacity", t)
                sx, sy = value_at(lay, "scale_x", t), value_at(lay, "scale_y", t)
                rv = value_at(lay, "reveal", t)
                if op > 0.001 and abs(sx) >= 1e-4 and abs(sy) >= 1e-4 and rv > 0:
                    pic, k = self.layer_picture(lay, t)
                    if pic is not None:  # (a video before its start or after its end has no picture)
                        pic = _reveal(pic, rv, lay["reveal_dir"])
                        placed = self._place(canvas, pic, k, lay, t, sx, sy, op, scale)
            if not clip:
                base = placed
                if placed:
                    canvas.alpha_composite(*placed)
            elif placed:
                out, (x0, y0) = placed
                b, (bx, by) = base
                m = Image.new("L", out.size, 0)
                m.paste(b.getchannel("A"), (bx - x0, by - y0))
                a = np.asarray(out.getchannel("A"), np.uint16) * np.asarray(m, np.uint16) // 255
                out.putalpha(Image.fromarray(a.astype(np.uint8)))
                canvas.alpha_composite(out, (x0, y0))
        return canvas

    def _place(self, canvas: Image.Image, pic: Image.Image, k: float, lay: dict, t: float, sx: float, sy: float,
               op: float, scale: float):
        """The layer moved/turned/scaled onto the canvas grid: (picture, (x0, y0)), or None when it is off screen."""
        tf = lay["transform"]
        x, y = value_at(lay, "x", t) * scale, value_at(lay, "y", t) * scale
        rot = math.radians(value_at(lay, "rotation", t))
        skew = math.tan(math.radians(value_at(lay, "skew_x", t)))
        blur = value_at(lay, "blur", t) * scale
        w, h = pic.size
        ax, ay = tf["anchor_x"] * w, tf["anchor_y"] * h
        a, b = sx * scale / k, sy * scale / k  # picture pixels -> canvas pixels
        c, s = math.cos(rot), math.sin(rot)
        # canvas = T(x,y) · R · Skew · S · (p - anchor)
        m00, m01 = c * a, (c * skew - s) * b
        m10, m11 = s * a, (s * skew + c) * b
        tx, ty = x - (m00 * ax + m01 * ay), y - (m10 * ax + m11 * ay)
        pts = [(m00 * px + m01 * py + tx, m10 * px + m11 * py + ty) for px, py in ((0, 0), (w, 0), (0, h), (w, h))]
        pad = math.ceil(blur * 3) + 2
        x0 = max(0, math.floor(min(p[0] for p in pts)) - pad)
        y0 = max(0, math.floor(min(p[1] for p in pts)) - pad)
        x1 = min(canvas.width, math.ceil(max(p[0] for p in pts)) + pad)
        y1 = min(canvas.height, math.ceil(max(p[1] for p in pts)) + pad)
        if x1 <= x0 or y1 <= y0:
            return None
        det = m00 * m11 - m01 * m10
        if abs(det) < 1e-9:
            return None
        i00, i01, i10, i11 = m11 / det, -m01 / det, -m10 / det, m00 / det
        # output pixel (u,v) in the box -> canvas (u+x0, v+y0) -> picture (Pillow samples at pixel centres)
        cx, cy = x0 - tx, y0 - ty
        data = (i00, i01, i00 * cx + i01 * cy, i10, i11, i10 * cx + i11 * cy)
        src = pic.convert("RGBa")  # premultiplied: no dark fringes at soft edges
        f = max(abs(a), abs(b))
        if f < 0.5 and min(w, h) > 4:  # shrinking a lot: shrink smoothly first (no sparkle), then place
            src = src.resize((max(1, round(w * f * 2)), max(1, round(h * f * 2))), Image.BOX)
            rx, ry = src.width / w, src.height / h
            data = (data[0] * rx, data[1] * rx, data[2] * rx, data[3] * ry, data[4] * ry, data[5] * ry)
        out = src.transform((x1 - x0, y1 - y0), Image.AFFINE, data, resample=Image.BICUBIC).convert("RGBA")
        if blur > 0.05:
            out = out.filter(ImageFilter.GaussianBlur(blur))
        if op < 0.999:
            out.putalpha(out.getchannel("A").point(lambda v: round(v * op)))
        return out, (x0, y0)


def frame_png(comp: dict, t: float, width: int | None = None) -> tuple[bytes, int]:
    import io
    scale = min(1.0, (width or comp["width"]) / comp["width"])
    c = Compositor(comp, scale=scale)
    try:
        im = c.frame(t, scale)
    finally:
        c.close()
    buf = io.BytesIO()
    im.save(buf, "PNG", compress_level=1)
    return buf.getvalue(), c.missing


def layer_png(comp: dict, layer_id: str, color: str | None = None) -> tuple[bytes, float, int]:
    """A text or image layer's own picture (for the live preview, which places it with the same maths)."""
    import io
    lay = next((x for x in comp["layers"] if x["id"] == layer_id), None)
    if lay is None:
        raise ValueError("No such layer")
    c = Compositor(comp)
    if lay["type"] == "text":
        img, k = c._text_img(lay, color or lay["text"]["color"])
    elif lay["type"] == "image":
        img, k = c.layer_picture(lay, 0)
    else:
        raise ValueError("Shapes are drawn by the preview itself")
    buf = io.BytesIO()
    img.save(buf, "PNG", compress_level=1)
    return buf.getvalue(), k, c.missing


# ---------------- export ----------------
def _draw_range(comp: dict, bg: str | None, fps: float, first: int, last: int, work: str) -> int:
    """Worker process: frames first..last-1 as PNG files. Returns characters the font could not draw."""
    c = Compositor(comp, bg, fps=fps)
    try:
        for i in range(first, last):
            c.frame(i / fps).save(Path(work) / f"f{i:06d}.png", compress_level=1)
    finally:
        c.close()
    return c.missing


def draw_frames(comp: dict, fps: float, work: Path, progress: Callable[[float], None],
                cancelled: Callable[[], bool] | None, bg: str | None = None) -> tuple[int, int]:
    work.mkdir(parents=True, exist_ok=True)
    n = max(1, round(comp["duration"] * fps))
    workers = max(1, min(8, workload.profile()["threads"]))
    size = max(4, n // (workers * 4))
    ranges = [(i, min(n, i + size)) for i in range(0, n, size)]
    missing, done = 0, 0
    try:
        with ProcessPoolExecutor(workers) as ex:
            futs = [ex.submit(_draw_range, comp, bg, fps, a, b, str(work)) for a, b in ranges]
            for f in as_completed(futs):
                if cancelled and cancelled():
                    for g in futs:
                        g.cancel()
                    raise ff.FFmpegError("cancelled")
                missing = max(missing, f.result())
                done += 1
                progress(done / len(ranges))
    except ff.FFmpegError:
        raise
    except Exception as e:  # no worker processes here: draw in this one
        log.warning("drawing frames in processes failed (%s); drawing here", e)
        for k, (a, b) in enumerate(ranges):
            missing = max(missing, _draw_range(comp, bg, fps, a, b, str(work)))
            progress((k + 1) / len(ranges))
    return n, missing


def audio_mix(comp: dict, first_input: int, base_audio: str | None = None) -> tuple[list[str], str | None]:
    """FFmpeg inputs and a filter that mix the composition's sound: audio layers and the sound of video layers (each
    from its offset, placed at its start, with its volume and fades), plus `base_audio` (e.g. "0:a"). Returns
    (input args, filter_complex part ending in [aout]) or ([], None) when there is no sound."""
    ins, parts, labels, n = [], [], [], first_input
    for lay in comp["layers"]:
        if lay["hidden"] or lay["type"] not in ("audio", "video"):
            continue
        m = lay[lay["type"]]
        if lay["type"] == "video" and m["muted"]:
            continue
        try:
            p, info = _media(m["asset_id"], lay["type"])
        except Exception as e:  # a missing file: the export still works, without that sound
            log.warning("sound of layer %s skipped: %s", lay["name"], e)
            continue
        if not info.get("has_audio"):
            continue
        length = lay["end"] - lay["start"]
        ins += ["-ss", f"{m['offset']:.3f}", "-t", f"{length:.3f}", "-i", str(p)]
        f = f"[{n}:a]aresample=48000,aformat=channel_layouts=stereo,volume={m['volume']:.3f}"
        if lay["type"] == "audio":
            if m["fade_in"] > 0:
                f += f",afade=t=in:st=0:d={m['fade_in']:.3f}"
            if m["fade_out"] > 0:
                f += f",afade=t=out:st={max(0.0, length - m['fade_out']):.3f}:d={m['fade_out']:.3f}"
        ms = round(lay["start"] * 1000)
        f += f",adelay={ms}|{ms}[a{n}]"
        parts.append(f)
        labels.append(f"[a{n}]")
        n += 1
    if base_audio:
        parts.append(f"[{base_audio}]aresample=48000,aformat=channel_layouts=stereo[abase]")
        labels.insert(0, "[abase]")
    if not labels or (base_audio and len(labels) == 1):
        return [], None
    end = "" if base_audio else f",apad,atrim=0:{comp['duration']:.3f}"
    parts.append(f"{''.join(labels)}amix=inputs={len(labels)}:normalize=0:duration=longest,alimiter=limit=0.95:level=disabled{end}[aout]")
    return ins, ";".join(parts)


def export(comp: dict, fmt: str, out: Path, *, fps: float | None = None, video: tuple[Path, dict, float] | None = None,
           encoding: dict | None = None, on_progress: Callable[[float, str], None] | None = None,
           cancelled: Callable[[], bool] | None = None) -> dict:
    """fmt: prores (.mov ProRes 4444 + alpha), webm (VP9 + alpha), png (folder of transparent PNGs), gif, mp4
    (on the composition's background, or on `video` = (path, info, start seconds)), json (the composition)."""
    if fmt not in FORMATS:
        raise ValueError(f"Unknown format: {fmt}")
    say = on_progress or (lambda *_: None)
    out.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "json":
        import json
        out.write_text(json.dumps(comp, ensure_ascii=False, indent=1), encoding="utf-8")
        return {"output": str(out), "format": "json"}
    fps = fps or comp["fps"]
    work = out.parent / f".sx-motion-{uuid.uuid4().hex[:8]}"
    opaque_bg = None
    if fmt == "mp4" and not video:
        opaque_bg = comp.get("background") or "#000000"
    try:
        n, missing = draw_frames(comp, fps, work, lambda x: say(0.75 * x if fmt != "png" else x, "Drawing frames…"),
                                 cancelled, opaque_bg)
        seq = ["-framerate", f"{fps:.6g}", "-i", str(work / "f%06d.png")]
        prog = dict(duration=n / fps, on_progress=lambda x: say(0.75 + 0.25 * x, f"Encoding… {round(x * 100)}%"),
                    cancelled=cancelled, timeout=6 * 3600)
        result = {"output": str(out), "format": fmt, "frames": n, "missing_glyphs": missing}
        if fmt == "png":
            if out.exists():
                raise FileExistsError(f"{out} already exists")
            work.rename(out)
            return result
        a_in, a_f = audio_mix(comp, 1) if fmt in ("prores", "webm", "mp4") and not video else ([], None)
        sound = [*a_in, "-filter_complex", a_f, "-map", "0:v", "-map", "[aout]"] if a_f else []
        if a_f:
            result["audio"] = True
        if fmt == "prores":
            ff.run([*seq, *sound, "-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le", "-alpha_bits", "16",
                    "-vendor", "apl0", *(["-c:a", "pcm_s16le"] if a_f else []), str(out)], **prog)
        elif fmt == "webm":
            ff.run([*seq, *sound, "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "24", "-row-mt", "1",
                    "-auto-alt-ref", "0", *(["-c:a", "libopus", "-b:a", "160k"] if a_f else []), str(out)], **prog)
        elif fmt == "gif":
            g = min(fps, 25)
            ff.run([*seq, "-vf", f"fps={g:.6g},split[a][b];[a]palettegen=reserve_transparent=1:stats_mode=diff[p];"
                    "[b][p]paletteuse=alpha_threshold=128:dither=sierra2_4a", "-loop", "0", str(out)], **prog)
        else:
            enc = encoding or {}
            vargs = (["-c:v", "h264_nvenc", "-preset", enc.get("preset") or "p4", "-rc", "vbr", "-cq", "19", "-b:v", "0"]
                     if enc.get("hardware") and enc.get("video_codec") == "h264_nvenc" else
                     ["-c:v", "libx264", "-preset", "medium", "-crf", "18"])
            if video:
                src, info, at = video
                # the graphic's own sounds, moved to where it starts on the video, mixed with the video's sound
                shifted = {**comp, "layers": [{**x, "start": x["start"] + at, "end": x["end"] + at} for x in comp["layers"]]}
                v_in, v_f = audio_mix(shifted, 2, "0:a" if info.get("has_audio") else None)
                args = ["-i", str(src), "-itsoffset", f"{at:.3f}", *seq, *v_in, "-filter_complex",
                        "[0:v][1:v]overlay=0:0:eof_action=pass:format=auto,format=yuv420p[v]" + (f";{v_f}" if v_f else ""),
                        "-map", "[v]", *(["-map", "[aout]", "-c:a", "aac", "-b:a", "192k"] if v_f else ["-map", "0:a?", "-c:a", "copy"]),
                        "-movflags", "+faststart"]
                prog["duration"] = float(info.get("duration") or n / fps)
                result["video"] = str(src)
            else:
                args = [*seq, *sound, "-pix_fmt", "yuv420p", *(["-c:a", "aac", "-b:a", "192k"] if a_f else []), "-movflags", "+faststart"]
            try:
                ff.run([*args, *vargs, str(out)], **prog)
            except ff.FFmpegError as e:
                if str(e) == "cancelled" or vargs[1] == "libx264":
                    raise
                log.warning("NVENC failed (%s); using libx264", e)
                ff.run([*args, "-c:v", "libx264", "-preset", "medium", "-crf", "18", str(out)], **prog)
        return result
    finally:
        shutil.rmtree(work, ignore_errors=True)


def fresh_ids(comp: dict) -> dict:
    """A copy with new layer ids (duplicating a preset or a composition)."""
    c = copy.deepcopy(comp)
    for lay in c["layers"]:
        lay["id"] = uuid.uuid4().hex[:10]
    return c
