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
import json
import io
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
             "anchor_x": 0.5, "anchor_y": 0.5, "skew_x": 0.0, "blur": 0.0, "reveal": 1.0,
             "rotate_x": 0.0, "rotate_y": 0.0, "perspective": 1500.0}
ANIMATABLE = set(TRANSFORM) - {"anchor_x", "anchor_y", "perspective"} | {"w", "h", "color", "sweep", "count", "draw_start",
                                                                          "draw_end", "path_pos"}
TEXT = {"text": "Text", "font_id": None, "size": 96.0, "color": "#FFFFFF", "stroke_width": 0.0, "stroke_color": "#000000",
        "shadow_opacity": 0.0, "shadow_blur": 8.0, "shadow_dx": 0.0, "shadow_dy": 4.0, "letter_spacing": 0.0,
        "line_spacing": 1.2, "align": "center", "max_width": 0.0}
SHAPE = {"kind": "rect", "w": 400.0, "h": 120.0, "radius": 0.0, "color": "#7C3AED", "stroke_width": 0.0,
         "stroke_color": "#FFFFFF", "start_angle": -90.0, "sweep": 360.0}
SHAPES = ("rect", "ellipse", "triangle", "arc", "path")
ARROWS = ("none", "end", "both")
# Text animator: the text in letters (HarfBuzz clusters: a Bangla conjunct stays whole) or words, each coming in
# from "from" (offset px, scale, turn, blur, opacity) one after another; with exit, they leave the same way at the end.
ANIMATOR = {"on": False, "by": "letter", "order": "forward", "stagger": 0.05, "duration": 0.5, "delay": 0.0, "ease": "out",
            "exit": False, "opacity": 0.0, "dx": 0.0, "dy": 40.0, "scale": 1.0, "rotation": 0.0, "blur": 0.0}
ANIM_ORDERS = ("forward", "backward", "center", "random")
ANIM_EASES = ("linear", "in", "out", "in_out", "back")
MB_SAMPLES, MB_SHUTTER = 8, 0.5   # motion blur: 8 moments over half a frame before t (180° shutter)
# Particles: every particle's path comes from (seed, particle number), so a frame is always drawn the same
# (the preview in the app uses the very same maths). 0 emit_time = all at once (a burst).
PARTICLES = {"count": 120, "emit_time": 0.0, "prewarm": False, "emitter_w": 0.0, "emitter_h": 0.0, "direction": -90.0,
             "spread": 360.0, "speed": 400.0, "speed_var": 0.5, "gravity": 0.0, "wind": 0.0, "life": 1.5, "life_var": 0.3,
             "size": 16.0, "size_var": 0.5, "size_end": 1.0, "shape": "circle", "colors": ["#FFFFFF"], "spin": 0.0,
             "fade_in": 0.1, "fade_out": 0.4, "seed": 1}
PARTICLE_SHAPES = ("circle", "square", "star", "confetti")
EFFECTS = {"glow": {"on": False, "color": "", "radius": 20.0, "strength": 1.0},
           "shadow": {"on": False, "color": "#000000", "opacity": 0.6, "blur": 12.0, "dx": 0.0, "dy": 10.0}}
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
    mp = layer.get("motion_path")
    if mp and mp["on"] and prop in ("x", "y", "rotation"):  # moving along a path: the path gives the position
        (px, py), ang = path_point(mp["points"], mp["smooth"], _raw_value(layer, "path_pos", t))
        if prop == "x":
            return px
        if prop == "y":
            return py
        return _raw_value(layer, "rotation", t) + (ang if mp["orient"] else 0.0)
    return _raw_value(layer, prop, t)


def _raw_value(layer: dict, prop: str, t: float):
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
    if prop in ("draw_start", "draw_end"):
        return layer["shape"][prop]
    if prop == "path_pos":
        return (layer.get("motion_path") or {}).get("pos", 0.0)
    raise KeyError(prop)


# ---------- curves (the preview has the same maths) ----------
def flatten(points: list, smooth: bool, closed: bool = False, seg: int = 16) -> list[tuple[float, float]]:
    """The curve through the points as many short straight pieces (uniform Catmull-Rom when smooth)."""
    P = [(float(a), float(b)) for a, b in points]
    if len(P) < 2:
        return P
    if closed:
        P = P + [P[0]]
    if not smooth or len(P) < 3:
        return P
    n = len(P)
    out = [P[0]]
    for i in range(n - 1):
        if closed:
            p0 = P[i - 1] if i > 0 else P[n - 2]
            p3 = P[i + 2] if i + 2 < n else P[1]
        else:
            p0 = P[max(0, i - 1)]
            p3 = P[min(n - 1, i + 2)]
        p1, p2 = P[i], P[i + 1]
        for j in range(1, seg + 1):
            u = j / seg
            u2, u3 = u * u, u * u * u
            out.append(tuple(0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * u + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * u2
                                    + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * u3) for c in (0, 1)))
    return out


def _lengths(pts: list) -> list[float]:
    acc = [0.0]
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        acc.append(acc[-1] + math.hypot(x1 - x0, y1 - y0))
    return acc


def _at(pts: list, acc: list, d: float) -> tuple[tuple[float, float], int]:
    d = max(0.0, min(acc[-1], d))
    i = 1
    while i < len(acc) - 1 and acc[i] < d:
        i += 1
    seg = acc[i] - acc[i - 1]
    u = 0.0 if seg <= 1e-12 else (d - acc[i - 1]) / seg
    (x0, y0), (x1, y1) = pts[i - 1], pts[i]
    return (x0 + (x1 - x0) * u, y0 + (y1 - y0) * u), i


def path_point(points: list, smooth: bool, pos: float) -> tuple[tuple[float, float], float]:
    """Point at `pos` (0..1 of the length) along the path, and the direction there in degrees."""
    pts = flatten(points, smooth)
    acc = _lengths(pts)
    if acc[-1] <= 1e-9:
        return pts[0], 0.0
    p, i = _at(pts, acc, pos * acc[-1])
    (x0, y0), (x1, y1) = pts[i - 1], pts[i]
    return p, math.degrees(math.atan2(y1 - y0, x1 - x0))


def trim(pts: list, a: float, b: float) -> list[tuple[float, float]]:
    """The part of the line from a to b (0..1 of its length)."""
    acc = _lengths(pts)
    L = acc[-1]
    if L <= 1e-9 or b <= a:
        return []
    pa, ia = _at(pts, acc, a * L)
    pb, ib = _at(pts, acc, b * L)
    return [pa] + [pts[j] for j in range(ia, ib)] + [pb]


def arrow_head(pts: list, sw: float) -> list[tuple[float, float]] | None:
    """Arrow head triangle at the end of the line (pointing along its last piece)."""
    for j in range(len(pts) - 1, 0, -1):
        (x0, y0), (x1, y1) = pts[j - 1], pts[j]
        L = math.hypot(x1 - x0, y1 - y0)
        if L > 1e-6:
            dx, dy = (x1 - x0) / L, (y1 - y0) / L
            ex, ey = pts[-1]
            bx, by, hw = ex - dx * sw * 3, ey - dy * sw * 3, sw * 1.8
            return [(ex + dx * sw * 0.6, ey + dy * sw * 0.6), (bx - dy * hw, by + dx * hw), (bx + dy * hw, by - dx * hw)]
    return None


def path_strokes(s: dict, W: float, H: float, a: float, b: float) -> tuple[list, list]:
    """A path shape as drawn: (the visible line, [arrow head triangles])."""
    pts = flatten([(u * W, v * H) for u, v in s["points"]], s["smooth"], s["closed"])
    vis = trim(pts, a, b)
    heads = []
    if len(vis) >= 2 and s["stroke_width"] > 0:
        hs = min(s["stroke_width"], _lengths(vis)[-1] / 4)  # a short line gets a smaller head (it grows in with the line)
        if s["arrow"] in ("end", "both"):
            heads.append(arrow_head(vis, hs))
        if s["arrow"] == "both":
            heads.append(arrow_head(vis[::-1], hs))
    return vis, [h for h in heads if h]


def anim_ease(kind: str, x: float) -> float:
    return bezier(0.34, 1.56, 0.64, 1, _clamp(x)) if kind == "back" else ease(kind, _clamp(x))


def anim_orders(n: int, order: str) -> list[float]:
    """When each letter starts, counted in steps (0 = first)."""
    if order == "backward":
        return [float(n - 1 - i) for i in range(n)]
    if order == "center":
        return [float(math.floor(abs(i - (n - 1) / 2))) for i in range(n)]
    if order == "random":
        rank = sorted(range(n), key=lambda i: (prand(977, i, 3), i))
        out = [0.0] * n
        for r_, i in enumerate(rank):
            out[i] = float(r_)
        return out
    return [float(i) for i in range(n)]


def anim_state(an: dict, o: float, omax: float, tl: float, life: float) -> tuple[float, float, float, float, float, float]:
    """(opacity, dx, dy, scale, rotation, blur) of one letter at layer time tl (same as the preview)."""
    f = 1 - anim_ease(an["ease"], (tl - an["delay"] - o * an["stagger"]) / an["duration"])
    if an["exit"]:
        te = life - an["duration"] - omax * an["stagger"] + o * an["stagger"]
        f = max(f, anim_ease(an["ease"], (tl - te) / an["duration"]))
    return (1 + (an["opacity"] - 1) * f, an["dx"] * f, an["dy"] * f, 1 + (an["scale"] - 1) * f, an["rotation"] * f, an["blur"] * f)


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
              "sweep": (-360, 360), "count": (-1e12, 1e12), "rotate_x": (-36000, 36000), "rotate_y": (-36000, 36000),
              "perspective": (0, 20000), "draw_start": (0, 1), "draw_end": (0, 1), "path_pos": (0, 1)}


def _clean_layer(d: dict, comp_dur: float) -> dict:
    kind = d.get("type")
    if kind not in ("text", "shape", "image", "video", "audio", "particles"):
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
    lay["motion_blur"] = bool(d.get("motion_blur", False))
    mp = d.get("motion_path") or {}
    pts = [[_num(p_[0], 0, -20000, 20000), _num(p_[1], 0, -20000, 20000)] for p_ in (mp.get("points") or [])[:200]
           if isinstance(p_, (list, tuple)) and len(p_) >= 2]
    lay["motion_path"] = {"on": bool(mp.get("on")) and len(pts) >= 2, "points": pts, "smooth": bool(mp.get("smooth", True)),
                          "orient": bool(mp.get("orient", False)), "pos": _num(mp.get("pos"), 0, 0, 1)}
    fx = d.get("effects") or {}
    g, sh = {**EFFECTS["glow"], **(fx.get("glow") or {})}, {**EFFECTS["shadow"], **(fx.get("shadow") or {})}
    lay["effects"] = {
        "glow": {"on": bool(g["on"]), "color": _color(g["color"], "#FFFFFF") if g["color"] else "",
                 "radius": _num(g["radius"], 20, 0, 300), "strength": _num(g["strength"], 1, 0, 4)},
        "shadow": {"on": bool(sh["on"]), "color": _color(sh["color"], "#000000"), "opacity": _num(sh["opacity"], 0.6, 0, 1),
                   "blur": _num(sh["blur"], 12, 0, 300), "dx": _num(sh["dx"], 0, -500, 500), "dy": _num(sh["dy"], 10, -500, 500)}}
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
        an = {**ANIMATOR, **(src.get("animator") or {})}
        t["animator"] = {"on": bool(an["on"]), "by": an["by"] if an["by"] in ("letter", "word") else "letter",
                         "order": an["order"] if an["order"] in ANIM_ORDERS else "forward",
                         "stagger": _num(an["stagger"], 0.05, 0, 5), "duration": _num(an["duration"], 0.5, 0.02, 20),
                         "delay": _num(an["delay"], 0, 0, 120), "ease": an["ease"] if an["ease"] in ANIM_EASES else "out",
                         "exit": bool(an["exit"]), "opacity": _num(an["opacity"], 0, 0, 1), "dx": _num(an["dx"], 0, -4000, 4000),
                         "dy": _num(an["dy"], 40, -4000, 4000), "scale": _num(an["scale"], 1, 0, 20),
                         "rotation": _num(an["rotation"], 0, -3600, 3600), "blur": _num(an["blur"], 0, 0, 200)}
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
                        "start_angle": _num(src["start_angle"], -90, -3600, 3600), "sweep": _num(src["sweep"], 360, -360, 360),
                        "points": [[_num(q[0], 0, -1, 2), _num(q[1], 0, -1, 2)] for q in (src.get("points") or [[0.05, 0.5], [0.95, 0.5]])[:200]
                                   if isinstance(q, (list, tuple)) and len(q) >= 2] or [[0.05, 0.5], [0.95, 0.5]],
                        "smooth": bool(src.get("smooth", True)), "closed": bool(src.get("closed", False)),
                        "arrow": src.get("arrow") if src.get("arrow") in ARROWS else "none",
                        "draw_start": _num(src.get("draw_start"), 0, 0, 1), "draw_end": _num(src.get("draw_end"), 1, 0, 1)}
    elif kind == "particles":
        src = {**PARTICLES, **(d.get("particles") or {})}
        cols = [_color(c, "#FFFFFF") for c in (src.get("colors") or [])[:8] if isinstance(c, str)] or ["#FFFFFF"]
        lay["particles"] = {
            "count": int(_num(src["count"], 120, 1, 2000)), "emit_time": _num(src["emit_time"], 0, 0, 120),
            "prewarm": bool(src["prewarm"]), "emitter_w": _num(src["emitter_w"], 0, 0, 8192),
            "emitter_h": _num(src["emitter_h"], 0, 0, 8192), "direction": _num(src["direction"], -90, -3600, 3600),
            "spread": _num(src["spread"], 360, 0, 360), "speed": _num(src["speed"], 400, 0, 10000),
            "speed_var": _num(src["speed_var"], 0.5, 0, 1), "gravity": _num(src["gravity"], 0, -10000, 10000),
            "wind": _num(src["wind"], 0, -10000, 10000), "life": _num(src["life"], 1.5, 0.05, 120),
            "life_var": _num(src["life_var"], 0.3, 0, 0.95), "size": _num(src["size"], 16, 0.5, 1000),
            "size_var": _num(src["size_var"], 0.5, 0, 1), "size_end": _num(src["size_end"], 1, 0, 10),
            "shape": src["shape"] if src["shape"] in PARTICLE_SHAPES else "circle", "colors": cols,
            "spin": _num(src["spin"], 0, -7200, 7200), "fade_in": _num(src["fade_in"], 0.1, 0, 1),
            "fade_out": _num(src["fade_out"], 0.4, 0, 1), "seed": int(_num(src["seed"], 1, 0, 2**31 - 1))}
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
        if prop in ("w", "h", "sweep", "draw_start", "draw_end") and kind != "shape":
            continue
        if prop == "count" and not (kind == "text" and lay["text"]["counter"]):
            continue
        if prop == "color" and kind in ("image", "video", "audio", "particles"):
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


def shape_image(layer: dict, w: float, h: float, color: str, sweep: float | None = None,
                draw: tuple[float, float] | None = None) -> Image.Image:
    s = layer["shape"]
    if s["kind"] == "path":
        W, H = max(1, math.ceil(w)), max(1, math.ceil(h))
        ss = 4
        a, b = draw if draw else (s["draw_start"], s["draw_end"])
        vis, heads = path_strokes(s, W, H, a, b)
        m = Image.new("L", (W * ss, H * ss), 0)
        d = ImageDraw.Draw(m)
        sw = s["stroke_width"] * ss
        if len(vis) >= 2 and sw > 0:
            q = [(x * ss, y * ss) for x, y in vis]
            d.line(q, fill=255, width=max(1, round(sw)), joint="curve")
            for x, y in (q[0], q[-1]):  # round ends
                d.ellipse([x - sw / 2, y - sw / 2, x + sw / 2, y + sw / 2], fill=255)
            for hd in heads:
                d.polygon([(x * ss, y * ss) for x, y in hd], fill=255)
        m = m.resize((W, H), Image.BOX)
        im = Image.new("RGBA", (W, H), tr._rgba(s["stroke_color"])[:3] + (0,))
        im.putalpha(m)
        return im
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


_M32 = 0xFFFFFFFF


def prand(seed: int, i: int, k: int) -> float:
    """A repeatable random number in [0, 1) for (seed, particle, slot). The app's preview uses the same integer maths."""
    x = (seed * 374761393 + i * 668265263 + k * 2246822519) & _M32
    x = ((x ^ (x >> 13)) * 1274126177) & _M32
    x ^= x >> 16
    return x / 4294967296


def particle(p: dict, i: int, age_t: float):
    """Particle i at layer time age_t: (x, y, size, alpha, rotation°, colour, flip) or None when it is not alive."""
    r = lambda k: prand(p["seed"], i, k)  # noqa: E731
    life = p["life"]
    span = p["emit_time"] + (life if p["prewarm"] else 0.0)
    born = (-life if p["prewarm"] else 0.0) + r(0) * span
    L = life * (1 - p["life_var"] * r(1))
    age = age_t - born
    if age < 0 or age >= L:
        return None
    ang = math.radians(p["direction"] + (r(4) - 0.5) * p["spread"])
    v = p["speed"] * (1 - p["speed_var"] * r(5))
    x = (r(2) - 0.5) * p["emitter_w"] + math.cos(ang) * v * age + 0.5 * p["wind"] * age * age
    y = (r(3) - 0.5) * p["emitter_h"] + math.sin(ang) * v * age + 0.5 * p["gravity"] * age * age
    u = age / L
    size = p["size"] * (1 - p["size_var"] * r(6)) * (1 + (p["size_end"] - 1) * u)
    a = 1.0
    if p["fade_in"] > 0:
        a *= min(1.0, u / p["fade_in"])
    if p["fade_out"] > 0:
        a *= min(1.0, (1 - u) / p["fade_out"])
    rot = r(7) * 360 + p["spin"] * (2 * r(8) - 1) * age
    cols = p["colors"]
    col = cols[min(len(cols) - 1, int(r(9) * len(cols)))]
    flip = math.cos(r(10) * 2 * math.pi + age * abs(p["spin"]) * math.pi / 180 * 1.7) if p["shape"] == "confetti" else 1.0
    return x, y, size, a, rot, col, flip


def particle_outline(shape: str, size: float) -> list[tuple[float, float]]:
    """The particle's outline around (0, 0) before turning (same points as the preview)."""
    h = size / 2
    if shape == "square":
        return [(-h, -h), (h, -h), (h, h), (-h, h)]
    if shape == "confetti":
        return [(-h, -h * 0.5), (h, -h * 0.5), (h, h * 0.5), (-h, h * 0.5)]
    if shape == "star":
        return [((h if j % 2 == 0 else h * 0.4) * math.sin(j * math.pi / 5), -(h if j % 2 == 0 else h * 0.4) * math.cos(j * math.pi / 5))
                for j in range(10)]
    return [(h * math.cos(j * math.pi / 16), h * math.sin(j * math.pi / 16)) for j in range(32)]


def homography(lay: dict, t: float, w: float, h: float, k: float, sx: float, sy: float, scale: float) -> np.ndarray | None:
    """3x3 matrix: layer picture pixel (px, py, 1) -> canvas pixel (homogeneous), with 3D turns and perspective.
    canvas = T · perspective · Rx · Ry · R · Skew · S · (p - anchor). The preview builds the same matrix."""
    tf = lay["transform"]
    x, y = value_at(lay, "x", t) * scale, value_at(lay, "y", t) * scale
    rot = math.radians(value_at(lay, "rotation", t))
    skew = math.tan(math.radians(value_at(lay, "skew_x", t)))
    rx, ry = math.radians(value_at(lay, "rotate_x", t)), math.radians(value_at(lay, "rotate_y", t))
    a, b = sx * scale / k, sy * scale / k
    c, s = math.cos(rot), math.sin(rot)
    m00, m01, m10, m11 = c * a, (c * skew - s) * b, s * a, (s * skew + c) * b
    ax, ay = tf["anchor_x"] * w, tf["anchor_y"] * h
    X = np.array([m00, m01, -(m00 * ax + m01 * ay)])
    Y = np.array([m10, m11, -(m10 * ax + m11 * ay)])
    cX, sX, cY, sY = math.cos(rx), math.sin(rx), math.cos(ry), math.sin(ry)
    A0 = cY * X
    A1 = cX * Y + sY * sX * X
    A2 = sX * Y - sY * cX * X
    d = tf["perspective"] * scale
    e3 = np.array([0.0, 0.0, 1.0])
    if d > 0:
        r2 = A2 + d * e3
        return np.array([d * A0 + x * r2, d * A1 + y * r2, r2])
    return np.array([A0 + x * e3, A1 + y * e3, e3])


def _warp(size: tuple[int, int], pic: Image.Image, M: np.ndarray, pad: int = 2):
    """The picture through a 3x3 matrix (picture pixel -> canvas pixel) onto a canvas of `size`: (img, (x0, y0))."""
    w, h = pic.size
    cs = [M @ np.array([px, py, 1.0]) for px, py in ((0, 0), (w, 0), (0, h), (w, h))]
    if min(c[2] for c in cs) <= 1e-3 * max(1e-9, abs(M[2, 2])) or M[2, 2] <= 0:
        return None
    pts = [(c[0] / c[2], c[1] / c[2]) for c in cs]
    x0 = max(0, math.floor(min(p[0] for p in pts)) - pad)
    y0 = max(0, math.floor(min(p[1] for p in pts)) - pad)
    x1 = min(size[0], math.ceil(max(p[0] for p in pts)) + pad)
    y1 = min(size[1], math.ceil(max(p[1] for p in pts)) + pad)
    if x1 <= x0 or y1 <= y0:
        return None
    try:
        inv = np.linalg.inv(M) @ np.array([[1.0, 0, x0], [0, 1.0, y0], [0, 0, 1.0]])
    except np.linalg.LinAlgError:
        return None
    if abs(inv[2, 2]) < 1e-12:
        return None
    inv = inv / inv[2, 2]
    out = pic.convert("RGBa").transform((x1 - x0, y1 - y0), Image.PERSPECTIVE, tuple(inv.flatten()[:8]),
                                        resample=Image.BICUBIC).convert("RGBA")
    return out, (x0, y0)


def text_units(layer: dict):
    """The text layer cut into letters/words for the animator: ((W, H) of the whole picture, [(piece, x, y)], scale)."""
    t, k = layer["text"], render_scale(layer)
    st = tr.TextStyle(size=t["size"] * k, color=t["color"], stroke_width=t["stroke_width"] * k,
                      stroke_color=t["stroke_color"], shadow_opacity=t["shadow_opacity"], shadow_blur=t["shadow_blur"] * k,
                      shadow_dx=t["shadow_dx"] * k, shadow_dy=t["shadow_dy"] * k, letter_spacing=t["letter_spacing"] * k,
                      line_spacing=t["line_spacing"], align=t["align"], max_width=(t["max_width"] * k) or None,
                      padding=4 * k)
    size, pieces = tr.render_units(t["text"] or " ", t["font_id"], st, t["animator"]["by"])
    return size, pieces, k


def units_json(comp: dict, layer_id: str) -> dict:
    """The animator's pieces of one text layer for the app's preview (PNG pieces + where they sit)."""
    import base64
    lay = next((l for l in comp["layers"] if l["id"] == layer_id and l["type"] == "text"), None)
    if lay is None:
        raise ValueError("No such text layer")
    (W, H), pieces, k = text_units(lay)
    out = []
    for img, x, y in pieces:
        b = io.BytesIO()
        img.save(b, "PNG")
        out.append({"x": x, "y": y, "w": img.width, "h": img.height, "png": base64.b64encode(b.getvalue()).decode()})
    return {"w": W, "h": H, "scale": k, "units": out}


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
                               value_at(layer, "sweep", t), (value_at(layer, "draw_start", t), value_at(layer, "draw_end", t))), 1.0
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
            if not lay["hidden"] and (base is not None or not clip):
                placed = self._motion_blurred(canvas, lay, t, scale) if lay.get("motion_blur") else self._draw(canvas, lay, t, scale)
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

    def _draw(self, canvas: Image.Image, lay: dict, t: float, scale: float):
        """One layer at time t, placed: (picture, (x0, y0)) or None."""
        if not (lay["start"] <= t < lay["end"]):
            return None
        op = value_at(lay, "opacity", t)
        sx, sy = value_at(lay, "scale_x", t), value_at(lay, "scale_y", t)
        rv = value_at(lay, "reveal", t)
        if op <= 0.001 or abs(sx) < 1e-4 or abs(sy) < 1e-4:
            return None
        if lay["type"] == "particles":
            return self._particles(canvas, lay, t, sx, sy, op, scale)
        if rv <= 0:
            return None
        if lay["type"] == "text" and lay["text"].get("animator", {}).get("on") and not lay["text"].get("counter"):
            return self._animated_text(canvas, lay, t, sx, sy, op, scale)
        pic, k = self.layer_picture(lay, t)
        if pic is None:  # (a video before its start or after its end has no picture)
            return None
        pic = _reveal(pic, rv, lay["reveal_dir"])
        return self._place(canvas, pic, k, lay, t, sx, sy, op, scale)

    def _motion_blurred(self, canvas: Image.Image, lay: dict, t: float, scale: float):
        """Motion blur: the layer drawn at MB_SAMPLES moments over the shutter (half a frame) and averaged."""
        fps = self.c["fps"] if self._fps is None else self._fps
        W, H = canvas.size
        acc = None
        for j in range(MB_SAMPLES):
            tt = t - MB_SHUTTER / fps * j / (MB_SAMPLES - 1)
            pl = self._draw(canvas, lay, tt, scale)
            if pl is None:
                continue
            img, (x0, y0) = pl
            if acc is None:
                acc = np.zeros((H, W, 4), np.float32)
            a = np.asarray(img, np.float32)
            a[..., :3] *= a[..., 3:4] / 255.0           # premultiplied, so soft edges average correctly
            acc[y0:y0 + a.shape[0], x0:x0 + a.shape[1]] += a[:H - y0, :W - x0]
        if acc is None:
            return None
        acc /= MB_SAMPLES
        al = acc[..., 3:4]
        rgb = np.where(al > 0, acc[..., :3] * 255.0 / np.maximum(al, 1e-6), 0)
        out = Image.fromarray(np.dstack([rgb, al]).round().clip(0, 255).astype(np.uint8), "RGBA")
        box = out.getbbox()
        return None if box is None else (out.crop(box), (box[0], box[1]))

    def _units(self, lay: dict):
        key = ("units", lay["id"], json.dumps(lay["text"], sort_keys=True))
        if key not in self._text:
            self._text[key] = text_units(lay)
        return self._text[key]

    def _animated_text(self, canvas: Image.Image, lay: dict, t: float, sx: float, sy: float, op: float, scale: float):
        """Text animator: every letter (or word) placed on its own with its own offset, scale, turn, blur, opacity."""
        (Wp, Hp), pieces, k = self._units(lay)
        if not pieces:
            return None
        an = lay["text"]["animator"]
        orders = anim_orders(len(pieces), an["order"])
        omax = max(orders)
        Hm = homography(lay, t, Wp, Hp, k, sx, sy, scale)
        W, H = canvas.size
        out = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        tl, life = t - lay["start"], lay["end"] - lay["start"]
        for (img, px, py), o in zip(pieces, orders):
            uo, dx, dy, us, ur, ub = anim_state(an, o, omax, tl, life)
            if uo <= 0.002 or abs(us) < 1e-4:
                continue
            cx, cy = px + img.width / 2, py + img.height / 2
            c, s_ = math.cos(math.radians(ur)), math.sin(math.radians(ur))
            # piece pixel -> whole-picture pixel: T(c + d) · R · S · T(-c) · T(piece origin)
            U = np.array([[c * us, -s_ * us, 0.0], [s_ * us, c * us, 0.0], [0.0, 0.0, 1.0]])
            U[0, 2] = cx + dx * k - (U[0, 0] * cx + U[0, 1] * cy) + (U[0, 0] * px + U[0, 1] * py)
            U[1, 2] = cy + dy * k - (U[1, 0] * cx + U[1, 1] * cy) + (U[1, 0] * px + U[1, 1] * py)
            pl = _warp(canvas.size, img, Hm @ U, math.ceil(ub * scale * 3) + 2)
            if pl is None:
                continue
            pimg, (x0, y0) = pl
            if ub * scale > 0.05:
                pimg = pimg.filter(ImageFilter.GaussianBlur(ub * scale))
            if uo < 0.999:
                pimg.putalpha(pimg.getchannel("A").point(lambda v, f=uo: round(v * f)))
            out.alpha_composite(pimg, (x0, y0))
        box = out.getbbox()
        if box is None:
            return None
        blur = value_at(lay, "blur", t) * scale
        pad = math.ceil(blur * 3) + 2
        x0, y0 = max(0, box[0] - pad), max(0, box[1] - pad)
        return self._finish(canvas, out.crop((x0, y0, min(W, box[2] + pad), min(H, box[3] + pad))), x0, y0, lay, t, op, scale)

    def _place(self, canvas: Image.Image, pic: Image.Image, k: float, lay: dict, t: float, sx: float, sy: float,
               op: float, scale: float):
        """The layer moved/turned/scaled onto the canvas grid: (picture, (x0, y0)), or None when it is off screen."""
        tf = lay["transform"]
        if abs(value_at(lay, "rotate_x", t)) > 1e-6 or abs(value_at(lay, "rotate_y", t)) > 1e-6:
            return self._place3d(canvas, pic, k, lay, t, sx, sy, op, scale)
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
        return self._finish(canvas, out, x0, y0, lay, t, op, scale)

    def _place3d(self, canvas: Image.Image, pic: Image.Image, k: float, lay: dict, t: float, sx: float, sy: float,
                 op: float, scale: float):
        """A layer turned in 3D (rotate X / Y with perspective): an exact projective transform of its picture."""
        w, h = pic.size
        Hm = homography(lay, t, w, h, k, sx, sy, scale)
        corners = [Hm @ np.array([px, py, 1.0]) for px, py in ((0, 0), (w, 0), (0, h), (w, h))]
        if min(c[2] for c in corners) <= 1e-3 * max(1e-9, abs(Hm[2, 2])) or Hm[2, 2] <= 0:
            return None  # (part of) the layer is behind the viewer
        pts = [(c[0] / c[2], c[1] / c[2]) for c in corners]
        blur = value_at(lay, "blur", t) * scale
        pad = math.ceil(blur * 3) + 2
        x0 = max(0, math.floor(min(p[0] for p in pts)) - pad)
        y0 = max(0, math.floor(min(p[1] for p in pts)) - pad)
        x1 = min(canvas.width, math.ceil(max(p[0] for p in pts)) + pad)
        y1 = min(canvas.height, math.ceil(max(p[1] for p in pts)) + pad)
        if x1 <= x0 or y1 <= y0:
            return None
        try:
            inv = np.linalg.inv(Hm) @ np.array([[1.0, 0, x0], [0, 1.0, y0], [0, 0, 1.0]])
        except np.linalg.LinAlgError:
            return None
        if abs(inv[2, 2]) < 1e-12:
            return None
        inv = inv / inv[2, 2]
        data = tuple(inv.flatten()[:8])
        out = pic.convert("RGBa").transform((x1 - x0, y1 - y0), Image.PERSPECTIVE, data, resample=Image.BICUBIC).convert("RGBA")
        return self._finish(canvas, out, x0, y0, lay, t, op, scale)

    def _particles(self, canvas: Image.Image, lay: dict, t: float, sx: float, sy: float, op: float, scale: float):
        """All living particles of the layer, drawn (anti-aliased) in the layer's place."""
        p = lay["particles"]
        x, y = value_at(lay, "x", t) * scale, value_at(lay, "y", t) * scale
        rot = math.radians(value_at(lay, "rotation", t))
        skew = math.tan(math.radians(value_at(lay, "skew_x", t)))
        c, s = math.cos(rot), math.sin(rot)
        a, b = sx * scale, sy * scale
        m00, m01, m10, m11 = c * a, (c * skew - s) * b, s * a, (s * skew + c) * b
        W, H = canvas.size
        out = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        age_t = t - lay["start"]
        SS = 4  # drawn 4x larger, then shrunk: smooth edges
        for i in range(p["count"]):
            st = particle(p, i, age_t)
            if st is None:
                continue
            px, py, size, alpha, prot, col, flip = st
            if size <= 0.05 or alpha <= 0.002:
                continue
            cr, sr = math.cos(math.radians(prot)), math.sin(math.radians(prot))
            pts = []
            for qx, qy in particle_outline(p["shape"], size):
                qy *= flip
                lx, ly = px + cr * qx - sr * qy, py + sr * qx + cr * qy
                pts.append((m00 * lx + m01 * ly + x, m10 * lx + m11 * ly + y))
            bx0, by0 = math.floor(min(q[0] for q in pts)) - 1, math.floor(min(q[1] for q in pts)) - 1
            bx1, by1 = math.ceil(max(q[0] for q in pts)) + 1, math.ceil(max(q[1] for q in pts)) + 1
            if bx1 <= 0 or by1 <= 0 or bx0 >= W or by0 >= H:
                continue
            pw, ph = bx1 - bx0, by1 - by0
            if pw * ph > W * H * 4:
                continue
            m = Image.new("L", (pw * SS, ph * SS), 0)
            ImageDraw.Draw(m).polygon([((q[0] - bx0) * SS, (q[1] - by0) * SS) for q in pts], fill=255)
            m = m.resize((pw, ph), Image.BOX)
            if alpha < 0.999:
                m = m.point(lambda v, al=alpha: round(v * al))
            patch = Image.new("RGBA", (pw, ph), tr._rgba(col)[:3] + (0,))
            patch.putalpha(m)
            cx0, cy0 = max(0, bx0), max(0, by0)
            crop = patch.crop((cx0 - bx0, cy0 - by0, min(W, bx1) - bx0, min(H, by1) - by0))
            out.alpha_composite(crop, (cx0, cy0))
        box = out.getbbox()
        if box is None:
            return None
        blur = value_at(lay, "blur", t) * scale
        pad = math.ceil(blur * 3) + 2
        x0, y0 = max(0, box[0] - pad), max(0, box[1] - pad)
        out = out.crop((x0, y0, min(W, box[2] + pad), min(H, box[3] + pad)))
        return self._finish(canvas, out, x0, y0, lay, t, op, scale)

    def _finish(self, canvas: Image.Image, out: Image.Image, x0: int, y0: int, lay: dict, t: float, op: float, scale: float):
        """Blur, then the layer effects (drop shadow, glow), then opacity. Same order as the preview."""
        blur = value_at(lay, "blur", t) * scale
        if blur > 0.05:
            out = out.filter(ImageFilter.GaussianBlur(blur))
        fx = lay.get("effects") or {}
        sh, gl = fx.get("shadow") or {}, fx.get("glow") or {}
        if sh.get("on") or gl.get("on"):
            m = 2
            if sh.get("on"):
                m = max(m, math.ceil(sh["blur"] * scale * 3 + max(abs(sh["dx"]), abs(sh["dy"])) * scale) + 2)
            if gl.get("on"):
                m = max(m, math.ceil(gl["radius"] * scale * 3) + 2)
            W, H = canvas.size
            nx0, ny0 = max(0, x0 - m), max(0, y0 - m)
            nx1, ny1 = min(W, x0 + out.width + m), min(H, y0 + out.height + m)
            big = Image.new("RGBA", (nx1 - nx0, ny1 - ny0), (0, 0, 0, 0))
            big.paste(out, (x0 - nx0, y0 - ny0))
            res = Image.new("RGBA", big.size, (0, 0, 0, 0))
            A = big.getchannel("A")
            if sh.get("on") and sh["opacity"] > 0:
                sa = A.filter(ImageFilter.GaussianBlur(sh["blur"] * scale)) if sh["blur"] > 0 else A
                sa = sa.point(lambda v: round(v * sh["opacity"]))
                layer = Image.new("RGBA", big.size, tr._rgba(sh["color"])[:3] + (0,))
                layer.putalpha(sa)
                res.paste(layer, (round(sh["dx"] * scale), round(sh["dy"] * scale)))  # the shadow, moved
            if gl.get("on") and gl["strength"] > 0:
                r = gl["radius"] * scale
                if gl["color"]:
                    ga = A.filter(ImageFilter.GaussianBlur(r)) if r > 0 else A
                    g = Image.new("RGBA", big.size, tr._rgba(gl["color"])[:3] + (0,))
                    g.putalpha(ga)
                else:
                    g = big.convert("RGBa").filter(ImageFilter.GaussianBlur(r)).convert("RGBA") if r > 0 else big
                n = math.ceil(gl["strength"])
                each = gl["strength"] / n
                ge = g.copy()
                ge.putalpha(g.getchannel("A").point(lambda v: round(v * each)))
                for _ in range(n):  # several soft copies on top of each other: a stronger glow (as the preview)
                    res.alpha_composite(ge)
            res.alpha_composite(big)
            out, x0, y0 = res, nx0, ny0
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
