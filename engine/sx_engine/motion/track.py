"""Point tracking for Motion Graphics Studio: follow a spot in a video layer, so a text/shape can stick to it.

The spot is a small square around the point the user clicked. Frame by frame, that square is looked for near where it
was last (normalised cross-correlation, sub-pixel peak), on a grey copy of the video about 640 px wide. The pattern is
refreshed slowly while the match is good, so slow changes of light or angle are followed; a poor match stops the track
there instead of jumping to a wrong place."""
from __future__ import annotations

import math
from typing import Callable

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

from sx_engine.motion import comp as C

WORK_W = 640          # analysis width (pixels)
LOST = 0.45           # below this match score the spot is considered lost
ANCHOR = 0.6          # the spot's first look is trusted while it matches at least this well


def _matrix(lay: dict, t: float, w: float, h: float) -> tuple[np.ndarray, np.ndarray]:
    """2x2 matrix and offset taking a source-video pixel to the composition (same maths as the compositor, k = 1)."""
    tf = lay["transform"]
    sx, sy = C.value_at(lay, "scale_x", t), C.value_at(lay, "scale_y", t)
    rot = math.radians(C.value_at(lay, "rotation", t))
    skew = math.tan(math.radians(C.value_at(lay, "skew_x", t)))
    c, s = math.cos(rot), math.sin(rot)
    m = np.array([[c * sx, (c * skew - s) * sy], [s * sx, (s * skew + c) * sy]])
    anchor = np.array([tf["anchor_x"] * w, tf["anchor_y"] * h])
    pos = np.array([C.value_at(lay, "x", t), C.value_at(lay, "y", t)])
    return m, pos - m @ anchor


def to_source(lay: dict, t: float, w: float, h: float, xy) -> np.ndarray:
    m, off = _matrix(lay, t, w, h)
    return np.linalg.solve(m, np.asarray(xy, float) - off)


def to_comp(lay: dict, t: float, w: float, h: float, uv) -> np.ndarray:
    m, off = _matrix(lay, t, w, h)
    return m @ np.asarray(uv, float) + off


def _grey(im) -> np.ndarray:
    a = np.asarray(im, np.float32)
    return a[..., 0] * 0.299 + a[..., 1] * 0.587 + a[..., 2] * 0.114


def _match(img: np.ndarray, tpl: np.ndarray, cx: float, cy: float, r: int) -> tuple[float, float, float]:
    """Best place of `tpl` (its centre) within r pixels of (cx, cy): (x, y, score -1..1)."""
    th, tw = tpl.shape
    x0, y0 = int(round(cx)) - tw // 2 - r, int(round(cy)) - th // 2 - r
    H, W = img.shape
    xa, ya, xb, yb = max(0, x0), max(0, y0), min(W, x0 + tw + 2 * r), min(H, y0 + th + 2 * r)
    area = img[ya:yb, xa:xb]
    if area.shape[0] < th or area.shape[1] < tw:
        return cx, cy, -1.0
    win = sliding_window_view(area, (th, tw))
    tz = tpl - tpl.mean()
    tn = math.sqrt(float((tz * tz).sum())) or 1e-6
    num = np.einsum("ijkl,kl->ij", win, tz, optimize=True)
    # window energy around its own mean, from running sums
    s1 = sliding_window_view(area, (th, tw)).sum(axis=(2, 3))
    s2 = sliding_window_view(area * area, (th, tw)).sum(axis=(2, 3))
    var = np.maximum(s2 - s1 * s1 / (th * tw), 1e-6)
    score = num / (np.sqrt(var) * tn)
    j, i = np.unravel_index(int(np.argmax(score)), score.shape)
    best = float(score[j, i])

    def sub(a, b, c):  # parabola through three neighbours: the peak between pixels
        d = a - 2 * b + c
        return 0.0 if abs(d) < 1e-9 else max(-0.5, min(0.5, 0.5 * (a - c) / d))
    dx = sub(score[j, i - 1], score[j, i], score[j, i + 1]) if 0 < i < score.shape[1] - 1 else 0.0
    dy = sub(score[j - 1, i], score[j, i], score[j + 1, i]) if 0 < j < score.shape[0] - 1 else 0.0
    return xa + i + dx + tw / 2, ya + j + dy + th / 2, best


def track(composition: dict, layer_id: str, t0: float, x: float, y: float, *, box: float = 160, t1: float | None = None,
          on_progress: Callable[[float], None] | None = None, cancelled: Callable[[], bool] | None = None) -> dict:
    """Follows the composition point (x, y) at time t0 on video layer `layer_id` until t1 (default: the layer's end).
    Returns {"points": [[t, x, y], ...] in composition pixels, one per frame, "lost_at": t or None}."""
    lay = next((l for l in composition["layers"] if l["id"] == layer_id), None)
    if not lay or lay["type"] != "video":
        raise ValueError("Pick a video layer to track")
    fps = composition["fps"]
    t1 = min(lay["end"], composition["duration"]) if t1 is None else min(t1, lay["end"])
    t0 = max(t0, lay["start"])
    if t1 - t0 < 1 / fps:
        raise ValueError("Move the playhead to where tracking should start (inside the video layer)")
    p, info = C._media(lay["video"]["asset_id"], "video")
    vw, vh = C.video_size(info)
    k = min(1.0, WORK_W / vw)
    rw, rh = max(2, round(vw * k / 2) * 2), max(2, round(vh * k / 2) * 2)
    k = rw / vw
    reader = C._VideoReader(p, info, fps, rw, rh)
    src = lambda t: lay["video"]["offset"] + t - lay["start"]
    try:
        u, v = to_source(lay, t0, vw, vh, (x, y)) * k
        half = max(16, int(box * k / 2))      # at least ~32 px of pattern: smaller spots slide over plain areas
        first = reader.frame(src(t0))
        if first is None:
            raise ValueError("The video has no picture at this moment")
        img = _grey(first)
        if not (half <= u < rw - half and half <= v < rh - half):
            raise ValueError("Click a point on the video (not too close to its edge)")
        cu, cv = int(round(u)), int(round(v))       # the pattern is cut at whole pixels: its centre is (cu, cv)
        off_u, off_v = u - cu, v - cv               # and the clicked point sits this far from it
        u, v = float(cu), float(cv)
        tpl = img[cv - half:cv + half, cu - half:cu + half].copy()
        orig = tpl.copy()
        r = max(12, half)
        n = int(round((t1 - t0) * fps))
        pts, lost = [[round(t0, 6), float(x), float(y)]], None
        for i in range(1, n + 1):
            if cancelled and cancelled():
                from sx_engine.core.jobs import Cancelled
                raise Cancelled()
            t = t0 + i / fps
            fr = reader.frame(src(t))
            if fr is None:
                break
            img = _grey(fr)
            # the first look of the spot cannot drift; the updated pattern follows changes of light and angle.
            # The first one wins whenever it still matches well, so small errors never add up.
            ou, ov, so = _match(img, orig, u, v, r)
            nu, nv, score = _match(img, tpl, u, v, r)
            anchored = so >= ANCHOR and so >= score - 0.15
            if anchored:
                nu, nv, score = ou, ov, so
            if score < LOST:
                lost = round(t, 6)
                break
            u, v = nu, nv
            ru, rv = int(round(u)), int(round(v))
            cur = img[rv - half:rv + half, ru - half:ru + half]
            if cur.shape == tpl.shape:
                tpl = (0.5 * tpl + 0.5 * cur) if anchored else (0.9 * tpl + 0.1 * cur)
            cx, cy = to_comp(lay, t, vw, vh, ((u + off_u) / k, (v + off_v) / k))
            pts.append([round(t, 6), round(float(cx), 2), round(float(cy), 2)])
            if on_progress and i % 5 == 0:
                on_progress(i / n)
        return {"points": pts, "lost_at": lost}
    finally:
        reader.close()


def apply(layer: dict, points: list[list[float]], t0: float) -> dict:
    """Keys x/y of `layer` so it follows the tracked points, keeping its distance from the spot at t0."""
    if not points:
        return layer
    dx = C.value_at(layer, "x", t0) - points[0][1]
    dy = C.value_at(layer, "y", t0) - points[0][2]
    a, b = points[0][0], points[-1][0]
    out = {**layer, "keys": dict(layer["keys"])}
    for prop, d, col in (("x", dx, 1), ("y", dy, 2)):
        keep = [kf for kf in layer["keys"].get(prop, []) if kf["t"] < a - 1e-4 or kf["t"] > b + 1e-4]
        new = [{"t": p[0], "v": round(p[col] + d, 2), "ease": "linear"} for p in points]
        out["keys"][prop] = sorted(keep + new, key=lambda kf: kf["t"])[:C.LIMITS["keys"]]
    return out
