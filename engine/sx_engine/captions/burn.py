"""Draws captions with SX Studio's own Bangla renderer and burns them into a NEW video file.

How: every caption line is rendered once to a transparent PNG (HarfBuzz + FreeType), the PNGs are
played back as a second video stream (FFmpeg concat list with exact durations) and laid over the
original with one overlay filter. Encoded with NVENC, falling back to the CPU encoder.
The source video is only read; the output always goes to a new file.
"""
from __future__ import annotations

import io
import logging
import math
import shutil
from dataclasses import asdict, dataclass, fields
from pathlib import Path
from typing import Callable

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from sx_engine.media import ff
from sx_engine.typography import render as tr
from sx_engine.typography.fonts import fonts

log = logging.getLogger(__name__)


ANIMATIONS = {
    "none": "Still",
    "karaoke": "Highlight the spoken word",
    "reveal": "Words appear as they are spoken",
    "pop": "Pop in + highlight the spoken word",
    "fade": "Fade in and out",
    "typewriter": "Typed in from the left with a cursor, then the spoken word lights up",
    "letter_spin": "Each letter spins in, then the spoken word lights up",
    "letter_rise": "Letters rise in one after another, then the spoken word lights up",
    "slide_up": "The line slides up, then the spoken word lights up",
    "blur_in": "The line comes out of a blur, then the spoken word lights up",
}
# animations with an entrance drawn frame by frame, then the spoken word in the highlight colour
INTRO = ("typewriter", "letter_spin", "letter_rise", "slide_up", "blur_in")
TYPE_MAX, SPIN_MAX = 2.5, 1.6         # the typing / spinning in takes at most this long (seconds)
SPIN_DUR, SPIN_STAGGER = 0.4, 0.04    # one letter's spin, and the gap before the next one starts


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
    animation: str = "none"  # one of ANIMATIONS
    highlight_color: str = "#FFD400"

    @classmethod
    def from_dict(cls, d: dict | None) -> "CaptionStyle":
        names = {f.name for f in fields(cls)}
        st = cls(**{k: v for k, v in (d or {}).items() if k in names})
        st.size = min(max(float(st.size), 8), 400)
        st.position_y = min(max(float(st.position_y), 0.02), 0.98)
        st.max_width = min(max(float(st.max_width), 0.2), 1.0)
        if st.animation not in ANIMATIONS:
            st.animation = "none"
        for k in ("color", "stroke_color", "shadow_color", "background_color", "highlight_color"):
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


_ONE_LINE: dict = {}


def _one_line_height(st: "CaptionStyle", w: int, h: int, ts) -> int:
    """Height of a single caption line in this style (cached): the anchor that keeps every caption in one place."""
    key = (st.font_id, round(ts.size, 2), st.weight, round(ts.stroke_width, 2), round(ts.shadow_blur, 2), round(ts.shadow_dy, 2),
           st.line_spacing, st.background_color, round(ts.background_padding, 2), w, h)
    if key not in _ONE_LINE:
        if len(_ONE_LINE) > 64:
            _ONE_LINE.clear()
        _ONE_LINE[key] = tr.render("আমি", st.font_id, ts, None)[0].height
    return _ONE_LINE[key]


def render_cue(text: str, st: CaptionStyle, w: int, h: int, *, word_colors: list[str | None] | None = None,
               scale: float = 1.0, alpha: float = 1.0, letters: int | None = None,
               spin: float | None = None, span: float = 10.0, intro: dict | None = None) -> tuple[Image.Image, dict]:
    """The caption as it will appear on a w x h frame (transparent image + where it goes).
    word_colors / scale / alpha are one animation state (see states())."""
    k = _scale(w, h)
    ts = tr.TextStyle(size=st.size * k, weight=st.weight, color=st.color, stroke_width=st.stroke_width * k,
                      stroke_color=st.stroke_color, shadow_color=st.shadow_color, shadow_opacity=st.shadow_opacity,
                      shadow_blur=st.shadow_blur * k, shadow_dx=st.shadow_dx * k, shadow_dy=st.shadow_dy * k,
                      letter_spacing=st.letter_spacing * k, line_spacing=st.line_spacing, align="center",
                      max_width=w * st.max_width, background_color=st.background_color,
                      background_opacity=st.background_opacity, background_padding=st.background_padding * k,
                      background_radius=st.background_radius * k,
                      padding=8 * k + (st.background_padding * k if st.background_color else 0))
    dy = 0.0
    if intro and intro["kind"] in ("letter_spin", "letter_rise"):
        img, stats = _spun(text, st, ts, intro["t"], intro["span"], intro["kind"])
    elif spin is not None:
        img, stats = _spun(text, st, ts, spin, span)
    elif intro:
        img, stats, dy = _entrance(text, st, ts, word_colors, intro)
    else:
        img, stats = tr.render(text, st.font_id, ts, word_colors, letters)
    x = round((w - img.width) / 2)
    # One line sits exactly where Position says. Two lines do not jump around it: below the middle of the frame they
    # grow upward (the bottom edge stays put), above the middle they grow downward (the top edge stays put).
    one = _one_line_height(st, w, h, ts)
    if st.position_y >= 0.5:
        y = round(st.position_y * h + one / 2 - img.height)
    else:
        y = round(st.position_y * h - one / 2)
    margin = round(0.02 * h)
    y = min(max(y, margin), h - img.height - margin) if img.height < h - 2 * margin else max(0, (h - img.height) // 2)
    if intro and intro.get("grow"):   # a blurred picture was made larger on every side: keep the text in place
        x, y = x - intro["grow"], y - intro["grow"]
    y += round(dy)
    if scale != 1.0:  # grow / shrink around the caption's centre
        cx, cy = x + img.width / 2, y + img.height / 2
        img = img.resize((max(1, round(img.width * scale)), max(1, round(img.height * scale))), Image.LANCZOS)
        x, y = round(cx - img.width / 2), round(cy - img.height / 2)
    if alpha < 1.0:
        a = img.getchannel("A").point(lambda v: round(v * max(alpha, 0)))
        img.putalpha(a)
    return img, {"x": x, "y": y, "w": img.width, "h": img.height, "notdef": stats.get("notdef", 0)}


def _spin_timing(n: int, span: float) -> tuple[float, float]:
    """(one letter's spin, gap between letters): shortened so the whole spin-in fits SPIN_MAX and the cue."""
    total = min(SPIN_MAX, span * 0.8, SPIN_DUR + SPIN_STAGGER * max(0, n - 1))
    k = total / (SPIN_DUR + SPIN_STAGGER * max(0, n - 1)) if n else 1
    return SPIN_DUR * k, SPIN_STAGGER * k


def _spun(text: str, st: "CaptionStyle", ts, tl: float, span: float = 10.0, kind: str = "letter_spin") -> tuple[Image.Image, dict]:
    """Letter spin / letter rise at tl seconds into the cue, as the motion graphics presets of the same name:
    spin = letters in a fixed random order turn in from -200° and grow from 20%; rise = letters one after another
    come up from below out of a blur. The background box (if any) stays still under them."""
    import random
    canvas, stats = tr.render(text, st.font_id, ts, None, 0)   # the background box only (same size as the whole line)
    _, pieces = tr.render_units(text, st.font_id, ts, "letter")
    dur, gap = _spin_timing(len(pieces), span)
    order = list(range(len(pieces)))
    if kind == "letter_spin":
        rank = sorted(order, key=lambda i: (random.Random(977 * 1000 + i).random(), i))
        order = [0] * len(pieces)
        for r, i in enumerate(rank):
            order[i] = r
    for i, (img, px, py) in enumerate(pieces):
        u = min(max((tl - order[i] * gap) / dur, 0.0), 1.0) if dur > 0 else 1.0
        if u <= 0:
            continue
        f = (1 - u) ** 3   # how far from its place (ease out)
        piece = img
        cx, cy = px + img.width / 2, py + img.height / 2
        if f > 1e-3:
            if kind == "letter_rise":   # up from below, out of a blur, fading in
                r = f * ts.size * 0.07
                g = math.ceil(r * 2.5) + 1
                piece = Image.new("RGBA", (img.width + 2 * g, img.height + 2 * g), (0, 0, 0, 0))
                piece.paste(img, (g, g))
                if r > 0.3:
                    piece = piece.filter(ImageFilter.GaussianBlur(r))
                cy += f * ts.size * 0.65
            else:   # turn in from -200° while growing from 20%
                sc = 0.2 + 0.8 * (1 - f)
                piece = img.resize((max(1, round(img.width * sc)), max(1, round(img.height * sc))), Image.LANCZOS)
                piece = piece.rotate(200 * f, resample=Image.BICUBIC, expand=True)
            piece.putalpha(piece.getchannel("A").point(lambda v, a=1 - f: round(v * a)))
        _paste(canvas, piece, cx, cy)
    return canvas, stats


def _paste(canvas: Image.Image, piece: Image.Image, cx: float, cy: float) -> None:
    x, y = round(cx - piece.width / 2), round(cy - piece.height / 2)
    layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    layer.paste(piece, (x, y))
    canvas.alpha_composite(layer)


def _entrance(text: str, st: "CaptionStyle", ts, word_colors, intro: dict) -> tuple[Image.Image, dict, float]:
    """Typewriter / slide up / blur in at intro["t"] of intro["I"] seconds. Returns (picture, stats, move down px)."""
    import dataclasses
    u = min(max(intro["t"] / max(intro["I"], 1e-6), 0.0), 1.0)
    e = 1 - (1 - u) ** 3   # ease out
    kind = intro["kind"]
    if kind == "typewriter":   # wiped in from the left (only the letters: a background box stays still), cursor at the edge
        bare = dataclasses.replace(ts, background_color=None)
        img, stats = tr.render(text, st.font_id, bare, word_colors)
        canvas, _ = tr.render(text, st.font_id, ts, None, 0)   # the background box alone (or nothing), same size
        box = stats.get("ink_box") or [0, 0, img.width, img.height]
        x0, x1 = box[0], box[2]
        edge = x0 + (x1 - x0 + ts.size * 0.15) * u
        soft = max(2.0, ts.size * 0.18)
        xs = np.arange(img.width, dtype=np.float32)
        ramp = np.clip((edge - xs) / soft, 0, 1)
        a = (np.asarray(img.getchannel("A"), np.float32) * ramp[None, :]).astype(np.uint8)
        img.putalpha(Image.fromarray(a))
        canvas.alpha_composite(img)
        if u < 1:   # the cursor
            cw = max(2, round(ts.size * 0.07))
            cx = min(max(edge - soft / 2, x0), x1 + cw)
            ImageDraw.Draw(canvas).rounded_rectangle([cx, box[1], cx + cw, box[3]], radius=cw / 2,
                                                     fill=tr._rgba(st.highlight_color))
        return canvas, stats, 0.0
    img, stats = tr.render(text, st.font_id, ts, word_colors)
    if kind == "slide_up":
        img.putalpha(img.getchannel("A").point(lambda v: round(v * e)))
        return img, stats, (1 - e) * ts.size * 0.8
    # blur_in
    r = (1 - e) * ts.size * 0.18
    if r > 0.3:
        g = math.ceil(r * 2.5)
        big = Image.new("RGBA", (img.width + 2 * g, img.height + 2 * g), (0, 0, 0, 0))
        big.paste(img, (g, g))
        img = big.filter(ImageFilter.GaussianBlur(r))
        intro["grow"] = g
    img.putalpha(img.getchannel("A").point(lambda v: round(v * min(1.0, e * 1.3))))
    return img, stats, 0.0


def intro_length(anim: str, text: str, span: float) -> float:
    """How long the entrance takes (seconds)."""
    L = tr.letter_count(text)
    if anim == "typewriter":
        return min(TYPE_MAX, span * 0.6, max(0.35, L * 0.06))
    if anim in ("letter_spin", "letter_rise"):
        dur, gap = _spin_timing(L, span)
        return dur + gap * max(0, L - 1)
    return min(0.35, span * 0.5)


def word_times(cue: dict) -> list[tuple[float, float]]:
    """Start/end of every word of the cue's (possibly edited) text. Whisper timings when the words still match,
    otherwise spread over the cue by word length."""
    words = cue["text"].split()
    ws = cue.get("words") or []
    if words and len(ws) == len(words):
        return [(float(w["start"]), float(w["end"])) for w in ws]
    total = sum(len(w) for w in words) or 1
    t, out, span = float(cue["start"]), [], float(cue["end"]) - float(cue["start"])
    for w in words:
        d = span * len(w) / total
        out.append((t, t + d))
        t += d
    return out


POP = [0.72, 0.86, 0.96, 1.04, 1.0]
FADE_IN, FADE_OUT = [0.2, 0.45, 0.7, 0.9], [0.7, 0.4, 0.15]


def states(cue: dict, st: CaptionStyle, fps: float = 30.0) -> list[tuple[float, float, dict]]:
    """The cue as a list of (start, end, render kwargs) pieces that cover [cue.start, cue.end]."""
    a, b = float(cue["start"]), float(cue["end"])
    anim = st.animation
    if anim == "none" or b - a < 0.05:
        return [(a, b, {})]
    n = len(cue["text"].split())
    out: list[tuple[float, float, dict]] = []
    if anim in INTRO:   # the entrance frame by frame, then the spoken word lights up (as Highlight)
        times = word_times(cue)
        starts = [max(a, min(b, s0)) for s0, _ in times]
        spoken = lambda t: sum(1 for s0 in starts if s0 <= t) - 1
        cols = lambda k: [st.highlight_color if j == k else st.color for j in range(n)]
        I = min(intro_length(anim, cue["text"], b - a), b - a)
        f, t = 1 / fps, a
        while t < a + I - 1e-6:
            e = min(a + I, t + f)
            mid = (t + e) / 2
            out.append((t, e, {"intro": {"kind": anim, "t": mid - a, "I": I, "span": b - a}, "word_colors": cols(spoken(mid))}))
            t = e
        bounds = sorted({a + I, b, *[s0 for s0 in starts if a + I < s0 < b]})
        for s0, s1 in zip(bounds, bounds[1:]):
            if s1 - s0 > 1e-3:
                out.append((s0, s1, {"word_colors": cols(spoken(s0))}))
        return out
    if anim == "fade":
        f = 1 / fps
        ins = FADE_IN if b - a > (len(FADE_IN) + len(FADE_OUT)) * f else []
        outs = FADE_OUT if ins else []
        t = a
        for al in ins:
            out.append((t, t + f, {"alpha": al}))
            t += f
        mid_end = b - len(outs) * f
        out.append((t, mid_end, {}))
        t = mid_end
        for al in outs:
            out.append((t, t + f, {"alpha": al}))
            t += f
        return out
    times = word_times(cue)
    base, hi = st.color, st.highlight_color
    bounds = [max(a, min(b, s)) for s, _ in times] + [b]

    def colors(k: int) -> list[str | None]:
        if anim == "reveal":
            return [base if j < k else hi if j == k else None for j in range(n)]
        return [hi if j == k else base for j in range(n)]
    # before the first word is spoken
    if bounds[0] > a + 1e-3:
        out.append((a, bounds[0], {"word_colors": [None] * n if anim == "reveal" else [base] * n}))
    for k in range(n):
        s0, s1 = bounds[k], bounds[k + 1]
        if s1 - s0 > 1e-3:
            out.append((s0, s1, {"word_colors": colors(k)}))
    if anim == "pop" and out:  # scale the first frames up
        f = 1 / fps
        first_s, first_e, kw = out[0]
        pops, t = [], first_s
        for sc in POP:
            if t + f > first_e:
                break
            pops.append((t, t + f, {**kw, "scale": sc}))
            t += f
        out = pops + ([(t, first_e, kw)] if first_e - t > 1e-3 else []) + out[1:]
    return out


def state_at(cue: dict, st: CaptionStyle, t: float, fps: float = 30.0) -> dict:
    for s0, s1, kw in states(cue, st, fps):
        if s0 <= t < s1:
            return kw
    return {}


def frame_at(src: Path, t: float, width: int) -> Image.Image:
    data = ff.run(["-ss", f"{max(t, 0):.3f}", "-i", str(src), "-frames:v", "1", "-vf", f"scale={width}:-2",
                   "-f", "image2pipe", "-vcodec", "png", "pipe:1"], capture=True, timeout=60)
    return Image.open(io.BytesIO(data)).convert("RGBA")


def preview(src: Path, info: dict, text: str | None, st: CaptionStyle, t: float, width: int = 960,
            cue: dict | None = None) -> bytes:
    """One video frame with the caption drawn exactly like the final export (same renderer, scaled).
    With `cue`, the animation state at time t is shown."""
    W, H = info["width"], info["height"]
    frame = frame_at(src, t, width)
    if text:
        kw = state_at({**cue, "text": text}, st, t, float(info.get("fps") or 30)) if cue else {}
        cap, pos = render_cue(text, st, W, H, **kw)  # at full resolution, then scaled: identical to the export
        k = frame.width / W
        cap = cap.resize((max(1, round(cap.width * k)), max(1, round(cap.height * k))), Image.LANCZOS)
        frame.alpha_composite(cap, (round(pos["x"] * k), round(pos["y"] * k)))
    buf = io.BytesIO()
    frame.convert("RGB").save(buf, "JPEG", quality=88)
    return buf.getvalue()


def _draw_batch(style: dict, W: int, H: int, work: str, jobs: list[tuple[str, str, dict, bool]]) -> int:
    """Worker process: draw and save a batch of caption states (see _overlay_list). Returns missing glyphs."""
    st = CaptionStyle.from_dict(style)
    missing = 0
    for name, text, kw, first in jobs:
        img, pos = render_cue(text, st, W, H, **kw)
        full = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        px, py = pos["x"], pos["y"]
        if px < 0 or py < 0:
            img = img.crop((max(0, -px), max(0, -py), img.width, img.height))
            px, py = max(0, px), max(0, py)
        full.alpha_composite(img, (px, py))
        full.save(Path(work) / name, compress_level=1)
        missing += pos["notdef"] if first else 0
    return missing


def _overlay_list(cues: list[dict], st: CaptionStyle, W: int, H: int, duration: float, work: Path,
                  on_progress: Callable[[float], None] | None, fps: float = 30.0) -> tuple[Path, int]:
    """One full-frame transparent PNG per caption state, listed with its duration for ffmpeg's concat.
    Drawn on several CPU threads at once (the drawing and PNG packing let go of Python's lock)."""
    from concurrent.futures import ThreadPoolExecutor

    from sx_engine.gpu import workload

    work.mkdir(parents=True, exist_ok=True)
    blank = work / "blank.png"
    Image.new("RGBA", (W, H), (0, 0, 0, 0)).save(blank, compress_level=1)
    lines = ["ffconcat version 1.0"]
    todo: list[tuple[str, str, dict, bool]] = []
    t = 0.0
    for i, c in enumerate(cues):
        if c["start"] >= duration:
            break
        if c["start"] > t + 0.001:
            lines += ["file blank.png", f"duration {c['start'] - t:.6f}"]
        end = min(c["end"], duration)
        for si, (s0, s1, kw) in enumerate(states({**c, "end": end}, st, fps)):
            s0 = max(s0, t)
            if s1 - s0 < 1e-4:
                continue
            name = f"c{i:05d}_{si:03d}.png"
            todo.append((name, c["text"], kw, si == 0))
            lines += [f"file {name}", f"duration {s1 - s0:.6f}"]
            t = s1
        t = max(t, end)
    if duration > t:
        lines += ["file blank.png", f"duration {duration - t:.6f}"]
    lines.append("file blank.png")  # concat quirk: the last file's duration needs a following entry

    def draw(job: tuple[str, str, dict, bool]) -> int:
        name, text, kw, first = job
        img, pos = render_cue(text, st, W, H, **kw)
        full = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        px, py = pos["x"], pos["y"]
        if px < 0 or py < 0:  # a popped caption wider than the frame: crop instead of moving it
            img = img.crop((max(0, -px), max(0, -py), img.width, img.height))
            px, py = max(0, px), max(0, py)
        full.alpha_composite(img, (px, py))
        full.save(work / name, compress_level=1)
        return pos["notdef"] if first else 0

    missing = 0
    workers = max(1, min(8, workload.profile()["threads"]))
    if len(todo) >= 400 and workers > 2:
        # long videos: separate processes (threads stop scaling at ~3x because of Python's lock)
        from concurrent.futures import ProcessPoolExecutor, as_completed
        size = max(20, len(todo) // (workers * 6))
        batches = [todo[i:i + size] for i in range(0, len(todo), size)]
        done = 0
        try:
            with ProcessPoolExecutor(workers) as ex:
                futs = [ex.submit(_draw_batch, st.to_dict(), W, H, str(work), b) for b in batches]
                for f in as_completed(futs):
                    missing += f.result()
                    done += 1
                    if on_progress:
                        on_progress(done / len(batches))
            todo = []
        except Exception as e:  # e.g. no process support here: draw on threads instead
            log.warning("drawing in processes failed (%s); using threads", e)
    with ThreadPoolExecutor(workers) as ex:
        for n, m in enumerate(ex.map(draw, todo)):
            missing += m
            if on_progress and (n % 4 == 0 or n + 1 == len(todo)):
                on_progress((n + 1) / max(len(todo), 1))
    lst = work / "captions.ffconcat"
    lst.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return lst, missing


def transparent(info: dict, cues: list[dict], st: CaptionStyle, out: Path, *,
                on_progress: Callable[[float, str], None] | None = None,
                cancelled: Callable[[], bool] | None = None) -> dict:
    """Only the captions, on a transparent background, same size/fps/length as the video.
    QuickTime Animation (RLE + alpha): lossless, and empty frames cost almost nothing."""
    W, H, dur = info["width"], info["height"], float(info["duration"] or 0)
    if not (W and H and dur):
        raise ValueError("This file has no video picture to match.")
    fps = float(info.get("fps") or 30.0)
    work = out.parent / f".sx-captions-{out.stem}"
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.stem + ".part.mov")
    say = on_progress or (lambda *_: None)
    try:
        lst, missing = _overlay_list(cues, st, W, H, dur, work, lambda x: say(0.3 * x, "Drawing captions…"), fps)
        _write_alpha(lst, fps, dur, tmp, work, lambda x: say(0.3 + 0.7 * x, f"Writing transparent video… {round(x * 100)}%"),
                     cancelled)
        tmp.replace(out)
        return {"output": str(out), "cues": len(cues), "missing_glyphs": missing, "encoder": "qtrle (alpha)"}
    finally:
        shutil.rmtree(work, ignore_errors=True)
        tmp.unlink(missing_ok=True)


def _split_concat(lst: Path, fps: float, parts: int) -> list[tuple[Path, int]]:
    """The concat list cut into `parts` lists of about equal length, each with its exact frame count (cuts land on
    whole frames, so the joined video stays in sync to the frame)."""
    rows = lst.read_text(encoding="utf-8").splitlines()[1:]
    entries = [(rows[i][5:], float(rows[i + 1].split()[1])) for i in range(0, len(rows) - 1, 2) if rows[i + 1].startswith("duration")]
    total = sum(d for _, d in entries)
    target = total / parts
    # a long still (a silent stretch) is cut too, so every part gets its share of the work
    step = max(target / 2, 1.0)
    entries = [(f, d / k) for f, d in entries for k in [max(1, math.ceil(d / step))] for _ in range(k)]
    groups: list[list[tuple[str, float]]] = [[]]
    acc = 0.0
    for e in entries:
        groups[-1].append(e)
        acc += e[1]
        if acc >= target * len(groups) and len(groups) < parts:
            groups.append([])
    groups = [g for g in groups if g]
    out, frames_done, t = [], 0, 0.0
    for i, g in enumerate(groups):
        t += sum(d for _, d in g)
        frames = (round(total * fps) if i == len(groups) - 1 else round(t * fps)) - frames_done
        frames_done += frames
        body = ["ffconcat version 1.0"] + [x for f, d in g for x in (f"file {f}", f"duration {d:.6f}")] + [f"file {g[-1][0]}"]
        pl = lst.with_name(f"part{i:02d}.ffconcat")
        pl.write_text("\n".join(body) + "\n", encoding="utf-8")
        out.append((pl, frames))
    return out


def _write_alpha(lst: Path, fps: float, dur: float, tmp: Path, work: Path, progress: Callable[[float], None],
                 cancelled: Callable[[], bool] | None) -> None:
    """QuickTime Animation (qtrle) is one CPU core per file, so long videos are written in parts side by side
    (one ffmpeg each) and joined without re-encoding."""
    from concurrent.futures import ThreadPoolExecutor

    from sx_engine.gpu import workload

    parts = max(1, min(8, int(dur // 90), workload.profile()["threads"] // 2))
    pieces = _split_concat(lst, fps, parts) if parts > 1 else []
    if len(pieces) <= 1:
        # the fps filter (not -r) keeps every still's full duration; tpad makes it exactly as long as the video
        ff.run(["-f", "concat", "-safe", "0", "-i", str(lst), "-vf", f"fps={fps:.6g},tpad=stop_mode=clone:stop_duration=5",
                "-t", f"{dur:.3f}", "-c:v", "qtrle", "-pix_fmt", "argb", str(tmp)], duration=dur,
               on_progress=progress, cancelled=cancelled, timeout=12 * 3600)
        return
    done = [0.0] * len(pieces)
    lengths = [n / fps for _, n in pieces]

    def one(i: int) -> Path:
        pl, n = pieces[i]
        o = work / f"part{i:02d}.mov"

        def tick(x: float) -> None:
            done[i] = x * lengths[i]
            progress(sum(done) / sum(lengths))
        ff.run(["-f", "concat", "-safe", "0", "-i", str(pl), "-vf", f"fps={fps:.6g},tpad=stop_mode=clone:stop_duration=5",
                "-frames:v", str(n), "-c:v", "qtrle", "-pix_fmt", "argb", str(o)], duration=lengths[i],
               on_progress=tick, cancelled=cancelled, timeout=12 * 3600)
        return o

    with ThreadPoolExecutor(len(pieces)) as ex:
        outs = list(ex.map(one, range(len(pieces))))
    joined = work / "parts.ffconcat"
    joined.write_text("ffconcat version 1.0\n" + "".join(f"file {o.name}\n" for o in outs), encoding="utf-8")
    ff.run(["-f", "concat", "-safe", "0", "-i", str(joined), "-c", "copy", str(tmp)], timeout=3600)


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
        lst, missing = _overlay_list(cues, st, W, H, dur, work, lambda x: say(0.05 * x, "Drawing captions…"),
                                     float(info.get("fps") or 30.0))
        fc = "[0:v][1:v]overlay=0:0:format=auto:eof_action=pass:repeatlast=0,format=yuv420p[v]"
        base = ["-i", str(src), "-f", "concat", "-safe", "0", "-i", str(lst), "-filter_complex", fc,
                "-map", "[v]", "-map", "0:a?", "-c:a", "copy", "-movflags", "+faststart", "-shortest", str(tmp)]
        attempts = []
        if encoding.get("hardware") and encoding.get("video_codec") == "h264_nvenc":
            attempts.append(("h264_nvenc", ["-hwaccel", "cuda"] if hw_decode else [],
                             ["-c:v", "h264_nvenc", "-preset", encoding.get("preset") or "p4", "-rc", "vbr", "-cq", "19", "-b:v", "0",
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
