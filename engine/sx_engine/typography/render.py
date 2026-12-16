"""Renders shaped text to a transparent RGBA image (PNG) with fill, outline, shadow and background.

The canvas is sized from the actual inked pixels, so tall marks (রেফ, চন্দ্রবিন্দু) and
low marks (উ-কার, ঊ-কার, র-ফলা) are never clipped.
"""
from __future__ import annotations

import hashlib
import io
import math
from dataclasses import dataclass, field

import freetype
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from sx_engine.typography import shaping
from sx_engine.typography.shaping import Glyph, LoadedFont


@dataclass
class TextStyle:
    size: float = 64
    weight: float | None = None  # variable fonts only
    color: str = "#FFFFFF"
    stroke_width: float = 0
    stroke_color: str = "#000000"
    shadow_color: str = "#000000"
    shadow_opacity: float = 0.0
    shadow_blur: float = 6
    shadow_dx: float = 3
    shadow_dy: float = 3
    letter_spacing: float = 0  # px between clusters (never inside a conjunct)
    line_spacing: float = 1.2  # multiple of the font's line height
    align: str = "center"  # left / center / right
    max_width: float | None = None  # wrap lines wider than this (px)
    background_color: str | None = None
    background_opacity: float = 1.0
    background_padding: float = 16
    background_radius: float = 12
    padding: float = 8
    features: dict = field(default_factory=dict)


def _rgba(hex_color: str, alpha: float = 1.0) -> tuple[int, int, int, int]:
    h = hex_color.lstrip("#")
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    if len(h) not in (6, 8) or any(c not in "0123456789abcdefABCDEF" for c in h):
        raise ValueError(f"Bad colour: {hex_color}")
    r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
    a = int(h[6:8], 16) / 255 if len(h) == 8 else 1.0
    return r, g, b, round(255 * a * alpha)


def _width(glyphs: list[Glyph], spacing: float) -> float:
    w, last = 0.0, None
    for g in glyphs:
        if spacing and last is not None and g.cluster != last:
            w += spacing
        w += g.x_advance
        last = g.cluster
    return w


def _layout_lines(text: str, font: LoadedFont, st: TextStyle) -> list[list[Glyph]]:
    return _layout(text, font, st)[0]


def _layout(text: str, font: LoadedFont, st: TextStyle) -> tuple[list[list[Glyph]], list[str]]:
    """Shape each paragraph; wrap on spaces when max_width is set. Shaping is done per line,
    so a conjunct is never split across lines. Also returns each line's text."""
    lines: list[list[Glyph]] = []
    texts: list[str] = []

    def add(t: str):
        lines.append(shaping.shape(t, font, st.weight, st.features))
        texts.append(t)
    for para in text.split("\n"):
        if not st.max_width or not para.strip():
            add(para)
            continue
        words, cur = para.split(" "), ""
        for w in words:
            trial = f"{cur} {w}" if cur else w
            if cur and _width(shaping.shape(trial, font, st.weight, st.features), st.letter_spacing) > st.max_width:
                add(cur)
                cur = w
            else:
                cur = trial
        add(cur)
    return lines, texts


def _word_index(texts: list[str]) -> list[list[int]]:
    """For every line, char index → index of the word (counting non-empty words across all lines), -1 for spaces."""
    out, n = [], 0
    for t in texts:
        m, in_word = [], False
        for ch in t:
            if ch.isspace():
                m.append(-1)
                in_word = False
            else:
                if not in_word:
                    in_word, n = True, n + 1
                m.append(n - 1)
        out.append(m)
    return out


def _draw_mask(lines: list[list[Glyph]], font: LoadedFont, st: TextStyle,
               words: list[list[int]] | None = None) -> tuple[np.ndarray, dict]:
    """Rasterize all glyphs into one 8-bit alpha mask. Returns (mask, stats). With `words` (from _word_index),
    stats["labels"] is an int16 array: the word index that inked each pixel (-1 = none)."""
    line_h = font.line_height * st.line_spacing
    widths = [_width(ln, st.letter_spacing) for ln in lines]
    block_w = max(widths) if widths else 0
    pieces = []  # (bitmap ndarray, left, top) in layout coordinates (y down, baseline of line 0 = 0)
    notdef = 0
    for li, ln in enumerate(lines):
        x = {"left": 0, "center": (block_w - widths[li]) / 2, "right": block_w - widths[li]}.get(st.align, 0)
        base_y = li * line_h
        last = None
        for g in ln:
            if st.letter_spacing and last is not None and g.cluster != last:
                x += st.letter_spacing
            last = g.cluster
            if g.gid == 0:
                notdef += 1
            gx, gy = x + g.x_offset, base_y - g.y_offset
            ft = g.font.ft
            with g.font.lock:
                frac = gx - math.floor(gx)
                ft.set_transform(freetype.Matrix(65536, 0, 0, 65536), freetype.Vector(int(frac * 64), 0))
                ft.load_glyph(g.gid, freetype.FT_LOAD_DEFAULT | freetype.FT_LOAD_NO_BITMAP)
                ft.glyph.render(freetype.FT_RENDER_MODE_NORMAL)
                bm = ft.glyph.bitmap
                if bm.width and bm.rows:
                    arr = np.array(bm.buffer, dtype=np.uint8).reshape(bm.rows, bm.pitch)[:, :bm.width].copy()
                    wi = -1
                    if words is not None and li < len(words) and words[li]:
                        wl = words[li]
                        wi = wl[min(max(g.cluster, 0), len(wl) - 1)]
                    pieces.append((arr, math.floor(gx) + ft.glyph.bitmap_left, round(gy) - ft.glyph.bitmap_top, wi))
            x += g.x_advance
    # Canvas = union of inked pixels and the nominal line boxes.
    top = min([p[2] for p in pieces] + [-font.ascender])  # noqa: E501
    bottom = max([p[2] + p[0].shape[0] for p in pieces] + [(len(lines) - 1) * line_h - font.descender])
    left = min([p[1] for p in pieces] + [0])
    right = max([p[1] + p[0].shape[1] for p in pieces] + [block_w])
    pad = math.ceil(st.padding + st.stroke_width + (st.shadow_blur * 2 + max(abs(st.shadow_dx), abs(st.shadow_dy)) if st.shadow_opacity else 0)
                    + (st.background_padding if st.background_color else 0))
    W, H = math.ceil(right - left) + 2 * pad, math.ceil(bottom - top) + 2 * pad
    mask = np.zeros((max(H, 1), max(W, 1)), dtype=np.uint8)
    ox, oy = pad - math.floor(left), pad - math.floor(top)
    labels = np.full(mask.shape, -1, dtype=np.int16) if words is not None else None
    for arr, px, py, wi in pieces:
        y0, x0 = py + oy, px + ox
        region = mask[y0:y0 + arr.shape[0], x0:x0 + arr.shape[1]]
        a = arr[:region.shape[0], :region.shape[1]]
        if labels is not None:
            lr = labels[y0:y0 + a.shape[0], x0:x0 + a.shape[1]]
            lr[a > region] = wi
        np.maximum(region, a, out=region)
    stats = {"lines": len(lines), "glyphs": sum(len(ln) for ln in lines), "notdef": notdef,
             "fonts_used": sorted({g.font.info.family for ln in lines for g in ln}),
             "text_box": [pad, pad, W - pad, H - pad], "ink_box": _ink_box(mask)}
    if labels is not None:
        stats["labels"] = labels
    return mask, stats


def _ink_box(mask: np.ndarray) -> list[int] | None:
    ys, xs = np.nonzero(mask)
    return None if len(xs) == 0 else [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]


_DILATED: dict[tuple, np.ndarray] = {}


def _dilate(mask: np.ndarray, r: float) -> np.ndarray:
    """Round outline: max of the mask shifted over a disc of radius r. Remembered for the last few masks:
    every animation step of a caption line (only the word colours change) has the same outline."""
    key = (mask.shape, round(r, 3), hashlib.blake2b(mask.tobytes(), digest_size=16).digest())
    hit = _DILATED.get(key)
    if hit is not None:
        return hit.copy()
    out = _dilate_now(mask, r)
    if len(_DILATED) >= 32:
        _DILATED.clear()
    _DILATED[key] = out
    return out.copy()


def _dilate_now(mask: np.ndarray, r: float) -> np.ndarray:
    ri = math.ceil(r)
    out = mask.copy()
    h, w = mask.shape
    for dy in range(-ri, ri + 1):
        for dx in range(-ri, ri + 1):
            if dx * dx + dy * dy > r * r + 0.5:
                continue
            # in place on the overlapping part (a fresh full-size array per offset made 4K captions slow)
            dst = out[max(dy, 0):h + min(dy, 0), max(dx, 0):w + min(dx, 0)]
            np.maximum(dst, mask[max(-dy, 0):h - max(dy, 0), max(-dx, 0):w - max(dx, 0)], out=dst)
    return out


def _layer(mask: np.ndarray, rgba: tuple[int, int, int, int]) -> Image.Image:
    img = Image.new("RGBA", (mask.shape[1], mask.shape[0]), rgba[:3] + (0,))
    a = (mask.astype(np.uint16) * rgba[3] // 255).astype(np.uint8)
    img.putalpha(Image.fromarray(a, "L"))
    return img


def letter_count(text: str) -> int:
    """How many letters (whole syllables: a Bangla conjunct with its vowel signs is one) the text has."""
    return 1 + max([max(m) if m else -1 for m in _cluster_index([[] for _ in text.split("\n")], text.split("\n"))] + [-1])


def render(text: str, font_id: str, st: TextStyle, word_colors: list[str | None] | None = None,
           letters: int | None = None) -> tuple[Image.Image, dict]:
    """word_colors: one entry per word (whitespace-separated) — a colour, or None to hide that word while keeping
    every other word exactly where it is in the full line (used for animated captions)."""
    font = shaping.load(font_id, float(st.size), st.weight)
    lines, texts = _layout(text, font, st)
    if letters is not None:   # typewriter: only the first `letters` letters, each where it sits in the whole text
        mask, stats = _draw_mask(lines, font, st, _cluster_index(lines, texts))
        labels = stats.pop("labels")
        mask = np.where((labels >= 0) & (labels < letters), mask, 0).astype(np.uint8)
        # (stats["ink_box"] stays the whole line's: the background box does not grow while typing)
        word_colors = None
    else:
        mask, stats = _draw_mask(lines, font, st, _word_index(texts) if word_colors is not None else None)
    color_img = None
    if word_colors is not None:
        labels = stats.pop("labels")
        n = len(word_colors)
        vis = np.array([c is not None for c in word_colors] + [True], dtype=bool)  # last = unlabeled pixels
        idx = np.where((labels >= 0) & (labels < n), labels, n)
        mask = np.where(vis[idx], mask, 0).astype(np.uint8)
        pal = np.array([_rgba(c)[:3] if c else (0, 0, 0) for c in word_colors] + [_rgba(st.color)[:3]], dtype=np.uint8)
        rgb = pal[idx]
        color_img = Image.fromarray(np.dstack([rgb, mask]), "RGBA")
        stats["ink_box"] = _ink_box(mask) or stats["ink_box"]
    canvas = Image.new("RGBA", (mask.shape[1], mask.shape[0]), (0, 0, 0, 0))

    if st.background_color and stats["ink_box"]:
        x0, y0, x1, y1 = stats["ink_box"]
        p = st.background_padding
        bg = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        ImageDraw.Draw(bg).rounded_rectangle([x0 - p, y0 - p, x1 + p, y1 + p], radius=st.background_radius,
                                             fill=_rgba(st.background_color, st.background_opacity))
        canvas.alpha_composite(bg)

    outline = _dilate(mask, st.stroke_width) if st.stroke_width > 0 else mask
    if st.shadow_opacity > 0:
        sh = _layer(outline, _rgba(st.shadow_color, st.shadow_opacity))
        if st.shadow_blur:
            sh = sh.filter(ImageFilter.GaussianBlur(st.shadow_blur))
        moved = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        moved.paste(sh, (round(st.shadow_dx), round(st.shadow_dy)))
        canvas.alpha_composite(moved)
    if st.stroke_width > 0:
        canvas.alpha_composite(_layer(outline, _rgba(st.stroke_color)))
    canvas.alpha_composite(color_img if color_img is not None else _layer(mask, _rgba(st.color)))
    stats["size"] = list(canvas.size)
    return canvas, stats


def _joins(prev: str, ch: str) -> bool:
    """Whether ch belongs to the same letter as the char before it (a vowel sign, hasanta, nukta, chandrabindu;
    or the consonant after a hasanta: a conjunct like ক্ষ, স্ব). ZWNJ after a hasanta stops the conjunct."""
    import unicodedata
    if ch in "\u200c\u200d" or unicodedata.category(ch) in ("Mn", "Mc", "Me"):
        return True
    return prev == "\u09cd" or prev == "\u200d"


def _cluster_index(lines: list[list[Glyph]], texts: list[str]) -> list[list[int]]:
    """For every line, char index -> letter number counting across all lines, -1 for spaces. A letter is a whole
    syllable: a Bangla conjunct with its vowel signs stays one letter."""
    out, n = [], 0
    for ln, t in zip(lines, texts):
        m = [-1] * len(t)
        prev = ""
        for i, ch in enumerate(t):
            if ch.isspace():
                prev = ""
                continue
            if not (prev and _joins(prev, ch)):
                n += 1
            m[i] = n - 1
            prev = ch
        out.append(m)
    return out


def render_units(text: str, font_id: str, st: TextStyle, by: str = "letter") -> tuple[tuple[int, int], list[tuple[Image.Image, int, int]]]:
    """The text cut into letters (or words) for per-letter animation: each piece is drawn on its own (fill, outline,
    shadow), exactly where it sits in the whole text. Returns ((W, H) of the whole picture, [(piece, x, y)])."""
    font = shaping.load(font_id, float(st.size), st.weight)
    lines, texts = _layout(text, font, st)
    index = _word_index(texts) if by == "word" else _cluster_index(lines, texts)
    mask, stats = _draw_mask(lines, font, st, index)
    labels = stats.pop("labels")
    n = 1 + max([max(m) if m else -1 for m in index] + [-1])
    pieces = []
    for u in range(n):
        m = np.where(labels == u, mask, 0).astype(np.uint8)
        box = _ink_box(m)
        if box is None:
            continue
        canvas = Image.new("RGBA", (mask.shape[1], mask.shape[0]), (0, 0, 0, 0))
        outline = _dilate_now(m, st.stroke_width) if st.stroke_width > 0 else m
        if st.shadow_opacity > 0:
            sh = _layer(outline, _rgba(st.shadow_color, st.shadow_opacity))
            if st.shadow_blur:
                sh = sh.filter(ImageFilter.GaussianBlur(st.shadow_blur))
            moved = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
            moved.paste(sh, (round(st.shadow_dx), round(st.shadow_dy)))
            canvas.alpha_composite(moved)
        if st.stroke_width > 0:
            canvas.alpha_composite(_layer(outline, _rgba(st.stroke_color)))
        canvas.alpha_composite(_layer(m, _rgba(st.color)))
        bb = canvas.getbbox()
        if bb:
            pieces.append((canvas.crop(bb), bb[0], bb[1]))
    return (mask.shape[1], mask.shape[0]), pieces


def render_png(text: str, font_id: str, st: TextStyle) -> tuple[bytes, dict]:
    img, stats = render(text, font_id, st)
    buf = io.BytesIO()
    img.save(buf, "PNG", optimize=False)
    return buf.getvalue(), stats


def render_naive(text: str, font_id: str, size: float) -> Image.Image:
    """No shaping (what FFmpeg drawtext-style rendering does). For tests and the comparison view."""
    font = shaping.load(font_id, float(size), None)
    glyphs = shaping.shape_naive(text, font)
    mask, _ = _draw_mask([glyphs], font, TextStyle(size=size))  # noqa
    return _layer(mask, (255, 255, 255, 255))
