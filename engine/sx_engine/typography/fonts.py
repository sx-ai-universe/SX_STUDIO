"""Font Manager: finds fonts in SX Studio's own folders (no Windows install needed),
reads their details and checks whether they can really render Bangla.
"""
from __future__ import annotations

import hashlib
import logging
import threading
from dataclasses import asdict, dataclass, field
from pathlib import Path

from fontTools.ttLib import TTFont, TTLibError

from sx_engine.core.config import settings

log = logging.getLogger(__name__)

FONT_EXTS = {".ttf", ".otf", ".ttc"}  # WOFF/WOFF2 are web-only wrappers; convert them to TTF first


def _cps(*ranges: tuple[int, int]) -> list[int]:
    return [c for a, b in ranges for c in range(a, b + 1)]


# Sanskrit-only letters (ঌ ৠ ৡ, their vowel signs, ৄ) that modern Bangla text never uses. Many good Bangla fonts
# leave them out, so they must not make a font count as "not Bangla".
BENGALI_ARCHAIC = {0x098C, 0x09C4, 0x09E0, 0x09E1, 0x09E2, 0x09E3}
# Used now and then (ঽ avagraha, ৳ taka sign): a font without them still works; we only say so.
BENGALI_OPTIONAL = {0x09BD, 0x09F3}
# Every Bengali character a caption font must have. Unassigned code points in the block are skipped.
BENGALI_REQUIRED = [c for c in _cps(
    (0x0981, 0x0983), (0x0985, 0x098C), (0x098F, 0x0990), (0x0993, 0x09A8), (0x09AA, 0x09B0),
    (0x09B2, 0x09B2), (0x09B6, 0x09B9), (0x09BC, 0x09C4), (0x09C7, 0x09C8), (0x09CB, 0x09CE),
    (0x09D7, 0x09D7), (0x09DC, 0x09DD), (0x09DF, 0x09E3), (0x09E6, 0x09EF), (0x09F3, 0x09F3),
) if c not in BENGALI_ARCHAIC | BENGALI_OPTIONAL]
LATIN_REQUIRED = _cps((0x0041, 0x005A), (0x0061, 0x007A), (0x0030, 0x0039))


@dataclass
class FontInfo:
    id: str
    path: str
    file: str
    source: str  # bundled / user
    category: str  # folder name: bengali, english, display, ...
    family: str = ""
    style: str = ""
    weight: int = 400
    is_variable: bool = False
    axes: dict[str, list[float]] = field(default_factory=dict)  # tag -> [min, default, max]
    glyph_count: int = 0
    bengali_coverage: float = 0.0
    bengali_missing: list[str] = field(default_factory=list)
    bengali_shaping: bool = False  # has OpenType rules for Bengali (needed for যুক্তাক্ষর, রেফ, কার)
    latin_coverage: float = 0.0
    size_kb: int = 0
    valid: bool = True
    problems: list[str] = field(default_factory=list)
    duplicate_of: str | None = None

    @property
    def supports_bengali(self) -> bool:
        return self.valid and self.bengali_coverage >= 0.98 and self.bengali_shaping

    def to_dict(self) -> dict:
        return {**asdict(self), "supports_bengali": self.supports_bengali}


def _inspect(path: Path, source: str, category: str) -> FontInfo:
    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    info = FontInfo(id=digest[:16], path=str(path), file=path.name, source=source, category=category,
                    size_kb=round(len(data) / 1024))
    try:
        f = TTFont(str(path), lazy=True, fontNumber=0)
    except (TTLibError, OSError, ValueError) as e:
        info.valid = False
        info.problems.append(f"Not a readable font file: {e}")
        return info
    try:
        name = f["name"]
        info.family = str(name.getBestFamilyName() or path.stem)
        info.style = str(name.getBestSubFamilyName() or "Regular")
        if "OS/2" in f:
            info.weight = int(f["OS/2"].usWeightClass)
        if "fvar" in f:
            info.is_variable = True
            info.axes = {a.axisTag: [a.minValue, a.defaultValue, a.maxValue] for a in f["fvar"].axes}
        info.glyph_count = int(f["maxp"].numGlyphs)
        cmap = f.getBestCmap() or {}
        have_bn = [c for c in BENGALI_REQUIRED if c in cmap]
        info.bengali_coverage = round(len(have_bn) / len(BENGALI_REQUIRED), 3)
        if have_bn:  # only report missing characters for fonts that are meant to be Bengali
            info.bengali_missing = [chr(c) for c in BENGALI_REQUIRED if c not in cmap]
            rare = [chr(c) for c in sorted(BENGALI_OPTIONAL) if c not in cmap]
            if rare:
                info.problems.append(f"No {' '.join(rare)} (rarely used): those characters show as boxes in this font.")
        info.latin_coverage = round(sum(c in cmap for c in LATIN_REQUIRED) / len(LATIN_REQUIRED), 3)
        if "GSUB" in f and f["GSUB"].table.ScriptList:
            tags = {r.ScriptTag for r in f["GSUB"].table.ScriptList.ScriptRecord}
            info.bengali_shaping = bool(tags & {"bng2", "beng"})
        if have_bn and not info.bengali_shaping:
            info.problems.append("Has Bangla letters but no Bangla shaping rules: যুক্তাক্ষর and কার will break.")
        elif 0 < info.bengali_coverage < 0.98:
            info.problems.append(f"Missing {len(info.bengali_missing)} Bangla characters.")
    except Exception as e:  # malformed tables
        info.valid = False
        info.problems.append(f"Font tables could not be read: {e}")
    finally:
        f.close()
    return info


class FontManager:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._fonts: dict[str, FontInfo] = {}
        self._scanned = False

    def scan(self) -> list[FontInfo]:
        found: dict[str, FontInfo] = {}
        for root, source in settings.font_dirs:
            if source == "user":
                root.mkdir(parents=True, exist_ok=True)
            if not root.exists():
                continue
            for p in sorted(root.rglob("*")):
                if p.suffix.lower() not in FONT_EXTS or not p.is_file():
                    continue
                category = p.parent.name.lower() if p.parent != root else ("user" if source == "user" else "other")
                try:
                    info = _inspect(p, source, category)
                except OSError as e:
                    log.warning("Cannot read font %s: %s", p, e)
                    continue
                if info.id in found:  # same file content already found
                    info.duplicate_of = found[info.id].file
                    info.id = hashlib.sha256(str(p).encode()).hexdigest()[:16]
                found[info.id] = info
        with self._lock:
            self._fonts = found
            self._scanned = True
        log.info("Font scan: %d fonts", len(found))
        return list(found.values())

    def all(self) -> list[FontInfo]:
        if not self._scanned:
            self.scan()
        return sorted(self._fonts.values(), key=lambda f: (f.category != "bengali", f.family, f.weight))

    def get(self, font_id: str) -> FontInfo | None:
        if not self._scanned:
            self.scan()
        return self._fonts.get(font_id)

    def default_bengali(self) -> FontInfo | None:
        fonts = [f for f in self.all() if f.supports_bengali and not f.duplicate_of]
        noto = [f for f in fonts if f.family == "Noto Sans Bengali"]
        return (noto or fonts or [None])[0]

    def default_latin(self) -> FontInfo | None:
        fonts = [f for f in self.all() if f.valid and f.latin_coverage == 1.0 and not f.duplicate_of]
        noto = [f for f in fonts if f.family == "Noto Sans"]
        return (noto or fonts or [None])[0]


fonts = FontManager()
