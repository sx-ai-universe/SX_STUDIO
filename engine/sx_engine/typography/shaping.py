"""Text shaping with HarfBuzz.

Shaping is what turns the Unicode letters ক + ্ + ষ into the single conjunct glyph ক্ষ,
moves ি before its consonant, puts রেফ on top, and so on. Plain FFmpeg drawtext skips it,
which is why Bangla breaks there.

Mixed Bangla/English text is split into runs, and each run is shaped with a font that
actually has its characters (the chosen font first, then a fallback).
"""
from __future__ import annotations

import threading
from dataclasses import dataclass
from functools import lru_cache

import freetype
import uharfbuzz as hb

from sx_engine.typography.fonts import FontInfo, fonts

ZWNJ, ZWJ = 0x200C, 0x200D


def _script_of(cp: int) -> str | None:
    """'beng', 'latn', or None for characters shared by all scripts (spaces, punctuation, digits)."""
    if 0x0980 <= cp <= 0x09FF or cp in (ZWNJ, ZWJ, 0x0964, 0x0965):  # dandas are used with Bangla
        return "beng"
    if (0x41 <= cp <= 0x5A) or (0x61 <= cp <= 0x7A) or (0xC0 <= cp <= 0x24F):
        return "latn"
    return None


def split_runs(text: str) -> list[tuple[str, str]]:
    """[(script, text)]: shared characters join the run before them (or after, at the start)."""
    runs: list[list] = []
    pending = ""
    for ch in text:
        s = _script_of(ord(ch))
        if s is None:
            if runs:
                runs[-1][1] += ch
            else:
                pending += ch
            continue
        if runs and runs[-1][0] == s:
            runs[-1][1] += ch
        else:
            runs.append([s, pending + ch])
            pending = ""
    if pending:
        runs.append(["latn", pending])
    return [(s, t) for s, t in runs]


class LoadedFont:
    """A font at one size and weight, opened in both HarfBuzz (shaping) and FreeType (drawing)."""

    def __init__(self, info: FontInfo, size_px: float, weight: float | None):
        self.info = info
        self.size_px = size_px
        data = open(info.path, "rb").read()
        self.hb_face = hb.Face(data)
        self.upem = self.hb_face.upem
        self.hb_font = hb.Font(self.hb_face)
        self.hb_font.scale = (int(size_px * 64), int(size_px * 64))  # 26.6 fixed point, same as FreeType
        self.ft = freetype.Face(info.path)
        self.ft.set_char_size(int(size_px * 64))
        if info.is_variable and "wght" in info.axes and weight is not None:
            lo, _, hi = info.axes["wght"]
            w = min(max(weight, lo), hi)
            self.hb_font.set_variations({"wght": w})
            coords = [w if a == "wght" else info.axes[a][1] for a in info.axes]
            self.ft.set_var_design_coords(coords)
        self.lock = threading.Lock()  # FreeType faces are not thread-safe
        self.ascender = self.ft.size.ascender / 64
        self.descender = self.ft.size.descender / 64  # negative
        self.line_height = self.ft.size.height / 64

    def has_char(self, cp: int) -> bool:
        return self.ft.get_char_index(cp) != 0


@lru_cache(maxsize=64)
def load(font_id: str, size_px: float, weight: float | None) -> LoadedFont:
    info = fonts.get(font_id)
    if info is None:
        raise KeyError(f"Unknown font id {font_id}")
    return LoadedFont(info, size_px, weight)


@dataclass
class Glyph:
    font: LoadedFont
    gid: int
    cluster: int  # index of the first character of this glyph's cluster in the whole text
    x_advance: float  # pixels
    x_offset: float
    y_offset: float


def _font_for_run(primary: LoadedFont, script: str, text: str, size: float, weight: float | None) -> LoadedFont:
    cps = [ord(c) for c in text if not c.isspace() and ord(c) not in (ZWNJ, ZWJ)]
    if all(primary.has_char(c) for c in cps):
        return primary
    fb = fonts.default_bengali() if script == "beng" else fonts.default_latin()
    if fb is not None and fb.id != primary.info.id:
        fallback = load(fb.id, size, weight)
        if all(fallback.has_char(c) for c in cps):
            return fallback
    return primary  # nothing better: missing glyphs will be reported as .notdef


def shape(text: str, primary: LoadedFont, weight: float | None = None, features: dict | None = None) -> list[Glyph]:
    glyphs: list[Glyph] = []
    offset = 0
    for script, run in split_runs(text):
        font = _font_for_run(primary, script, run, primary.size_px, weight)
        buf = hb.Buffer()
        buf.add_str(run)
        buf.direction = "ltr"
        buf.script = "Beng" if script == "beng" else "Latn"
        buf.language = "bn" if script == "beng" else "en"
        hb.shape(font.hb_font, buf, features or {})
        # cluster values from add_str are character indexes within the run
        for gi, gp in zip(buf.glyph_infos, buf.glyph_positions):
            glyphs.append(Glyph(font, gi.codepoint, offset + gi.cluster,
                                gp.x_advance / 64, gp.x_offset / 64, gp.y_offset / 64))
        offset += len(run)
    return glyphs


def shape_naive(text: str, font: LoadedFont) -> list[Glyph]:
    """One glyph per character, no shaping — what a broken renderer does. Used only by tests."""
    out = []
    for i, ch in enumerate(text):
        gid = font.ft.get_char_index(ord(ch))
        font.ft.load_glyph(gid, freetype.FT_LOAD_DEFAULT)
        out.append(Glyph(font, gid, i, font.ft.glyph.advance.x / 64, 0, 0))
    return out
