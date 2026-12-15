"""Free fonts the user can download inside SX Studio.

Only fonts whose licence allows anyone to download and use them (SIL Open Font License) are listed, straight
from Google Fonts' public repository. Paid foundry fonts (Bongolipi, Lipighor, ...) forbid redistribution, so
they are never offered here: the user buys/downloads them from the foundry and adds the file with "Add font file".
"""
from __future__ import annotations

import io
import logging
import shutil
import urllib.request
from pathlib import Path

from fontTools.ttLib import TTFont, TTLibError

from sx_engine.core.config import settings
from sx_engine.typography.fonts import FONT_EXTS, fonts

log = logging.getLogger(__name__)
BASE = "https://raw.githubusercontent.com/google/fonts/main/"
MAX_FONT = 30 * 1024 * 1024

CATALOG: list[dict] = [
    {"id": "atma", "family": "Atma", "kind": "stylish", "note": "Hand-drawn, friendly — vlogs and reels",
     "files": ["ofl/atma/Atma-Regular.ttf", "ofl/atma/Atma-SemiBold.ttf", "ofl/atma/Atma-Bold.ttf"], "license": "ofl/atma/OFL.txt", "size_kb": 660},
    {"id": "balooda2", "family": "Baloo Da 2", "kind": "stylish", "note": "Round and bold — big captions, kids, fun",
     "files": ["ofl/balooda2/BalooDa2[wght].ttf"], "license": "ofl/balooda2/OFL.txt", "size_kb": 440},
    {"id": "mina", "family": "Mina", "kind": "stylish", "note": "Clean geometric display",
     "files": ["ofl/mina/Mina-Regular.ttf", "ofl/mina/Mina-Bold.ttf"], "license": "ofl/mina/OFL.txt", "size_kb": 300},
    {"id": "anekbangla", "family": "Anek Bangla", "kind": "stylish", "note": "Modern, from narrow to extra wide, thin to black",
     "files": ["ofl/anekbangla/AnekBangla[wdth,wght].ttf"], "license": "ofl/anekbangla/OFL.txt", "size_kb": 1310},
    {"id": "tirobangla-italic", "family": "Tiro Bangla Italic", "kind": "normal", "note": "Elegant book-style italic",
     "files": ["ofl/tirobangla/TiroBangla-Italic.ttf"], "license": "ofl/tirobangla/OFL.txt", "size_kb": 320},
    {"id": "hindsiliguri-weights", "family": "Hind Siliguri — more weights", "kind": "normal", "note": "Light, Medium and SemiBold for clean subtitles",
     "files": ["ofl/hindsiliguri/HindSiliguri-Light.ttf", "ofl/hindsiliguri/HindSiliguri-Medium.ttf", "ofl/hindsiliguri/HindSiliguri-SemiBold.ttf"],
     "license": "ofl/hindsiliguri/OFL.txt", "size_kb": 780},
]
FOUNDRIES = [
    {"name": "Bongolipi Font Foundry", "url": "https://bongolipi.com",
     "note": "Paid stylish Bangla fonts (BL Masud, BL Mayaboti, BL Sahara …). Their licence forbids sharing, so buy/download them there and add the file here."},
    {"name": "Lipighor Font Foundry", "url": "https://lipighor.com",
     "note": "Paid stylish Bangla fonts (Li Nahida Bornomala …). Buy/download them there and add the file here."},
]


def _dir() -> Path:
    return settings.data_dir / "fonts" / "free"


def _name(rel: str) -> str:
    return rel.rsplit("/", 1)[-1].replace("[", "-").replace("]", "").replace(",", "-")


def _spec(font_id: str) -> dict:
    for c in CATALOG:
        if c["id"] == font_id:
            return c
    raise KeyError(font_id)


def is_installed(c: dict) -> bool:
    return all((_dir() / _name(f)).exists() for f in c["files"])


def listing() -> dict:
    return {"fonts": [{**{k: v for k, v in c.items() if k not in ("files", "license")}, "license_name": "SIL Open Font License 1.1",
                       "installed": is_installed(c), "files": len(c["files"])} for c in CATALOG],
            "foundries": FOUNDRIES}


def _get(url: str, limit: int) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "SX-Studio"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read(limit + 1)
    if len(data) > limit:
        raise ValueError("The download is bigger than a font file can be.")
    return data


def _check_font(data: bytes) -> None:
    try:
        f = TTFont(io.BytesIO(data), lazy=True)
        f["cmap"]
    except (TTLibError, KeyError, ValueError, AssertionError) as e:
        raise ValueError(f"This is not a working font file ({e}).") from e


def _has_bangla(data: bytes) -> bool:
    try:
        cmap = TTFont(io.BytesIO(data), lazy=True).getBestCmap() or {}
    except Exception:  # noqa: BLE001 - already checked as a font; this is only a hint
        return False
    return 0x0995 in cmap and 0x09BE in cmap


def install(font_id: str) -> dict:
    c = _spec(font_id)
    d = _dir()
    d.mkdir(parents=True, exist_ok=True)
    got: list[tuple[Path, bytes]] = []
    for rel in c["files"]:
        data = _get(BASE + rel, MAX_FONT)
        _check_font(data)
        got.append((d / _name(rel), data))
    lic = _get(BASE + c["license"], 200_000)
    for p, data in got:  # all downloaded and checked before anything is written
        tmp = p.with_suffix(p.suffix + ".part")
        tmp.write_bytes(data)
        tmp.replace(p)
    (d / f"{font_id}-OFL.txt").write_bytes(lic)
    fonts.scan()
    return {"id": font_id, "installed": True, "files": [str(p) for p, _ in got]}


def remove(font_id: str) -> dict:
    c = _spec(font_id)
    for rel in c["files"]:
        (_dir() / _name(rel)).unlink(missing_ok=True)
    (_dir() / f"{font_id}-OFL.txt").unlink(missing_ok=True)
    fonts.scan()
    return {"id": font_id, "installed": False}


MAX_ZIP = 200 * 1024 * 1024


def add_user_fonts_zip(data: bytes) -> dict:
    """Every font inside a .zip (e.g. a backup of the user's fonts), added in one go. Other files are ignored."""
    import zipfile
    if len(data) > MAX_ZIP:
        raise ValueError("That .zip is too big.")
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as e:
        raise ValueError("This .zip file could not be opened.") from e
    added, skipped, total = [], [], 0
    for info in zf.infolist()[:500]:
        base = info.filename.replace("\\", "/").rsplit("/", 1)[-1]
        if info.is_dir() or "__MACOSX" in info.filename or Path(base).suffix.lower() not in FONT_EXTS:
            continue
        total += info.file_size
        if info.file_size > MAX_FONT or total > MAX_ZIP:
            skipped.append(base)
            continue
        try:
            added.append(add_user_font(base, zf.read(info), rescan=False))
        except ValueError:
            skipped.append(base)
    if not added:
        raise ValueError("No usable font files were found in this .zip.")
    fonts.scan()
    return {"family": f"{len(added)} fonts", "style": "", "bangla": any(a["bangla"] for a in added), "id": None,
            "path": str(settings.data_dir / "fonts"), "added": [a["path"] for a in added], "skipped": skipped}


def add_user_font(filename: str, data: bytes, rescan: bool = True) -> dict:
    """A font file the user owns (e.g. bought from a foundry), copied into SX Studio's own font folder."""
    name = Path(filename).name
    ext = Path(name).suffix.lower()
    if ext == ".zip":
        return add_user_fonts_zip(data)
    if ext not in FONT_EXTS:
        raise ValueError("Choose a .ttf, .otf or .ttc font file.")
    if not data or len(data) > MAX_FONT:
        raise ValueError("That file is empty or too big for a font.")
    _check_font(data)
    d = settings.data_dir / "fonts"
    d.mkdir(parents=True, exist_ok=True)
    safe = "".join(ch for ch in Path(name).stem if ch not in '<>:"/\\|?*').strip(" .")[:100] or "font"
    p, n = d / f"{safe}{ext}", 2
    while p.exists():
        if p.read_bytes() == data:
            break  # the same font again: nothing to do
        p, n = d / f"{safe} ({n}){ext}", n + 1
    else:
        p.write_bytes(data)
    if not rescan:
        return {"path": str(p), "family": Path(name).stem, "style": "", "bangla": _has_bangla(data), "id": None}
    found = [f for f in fonts.scan() if Path(f.path) == p]
    f = found[0] if found else None
    return {"path": str(p), "family": f.family if f else safe, "style": f.style if f else "",
            "bangla": bool(f and f.supports_bengali), "id": f.id if f else None}


# ---------------- personal font backup (OneDrive) ----------------
BACKUP_DIR = "SX Studio Font Backup"
BACKUP_ZIP = "All my fonts.zip"


def _backup_roots() -> list[Path]:
    """Where a backup may live: OneDrive (synced to the cloud, so it survives a dead computer), then Documents."""
    import os
    roots: list[Path] = []
    for var in ("OneDrive", "OneDriveConsumer", "OneDriveCommercial"):
        v = os.environ.get(var)
        if v:
            roots.append(Path(v) / "Documents")
            roots.append(Path(v))
    home = Path.home()
    roots += [home / "OneDrive" / "Documents", home / "OneDrive", home / "Documents"]
    out: list[Path] = []
    for r in roots:
        if r not in out:
            out.append(r)
    return out


def find_backup() -> Path | None:
    for r in _backup_roots():
        p = r / BACKUP_DIR / BACKUP_ZIP
        if p.is_file():
            return p
    return None


def _installed_sizes() -> set[tuple[str, int]]:
    d = settings.data_dir / "fonts"
    return {(p.name.lower(), p.stat().st_size) for p in d.rglob("*") if p.is_file()} if d.exists() else set()


def backup_status() -> dict:
    import zipfile
    p = find_backup()
    if p is None:
        return {"found": False, "path": None, "fonts": 0, "missing": 0,
                "save_to": str(_backup_roots()[0] / BACKUP_DIR / BACKUP_ZIP) if _backup_roots() else None}
    have = _installed_sizes()
    try:
        names = [(i.filename.rsplit("/", 1)[-1], i.file_size) for i in zipfile.ZipFile(p).infolist()
                 if not i.is_dir() and "__MACOSX" not in i.filename and Path(i.filename).suffix.lower() in FONT_EXTS]
    except zipfile.BadZipFile:
        return {"found": False, "path": str(p), "fonts": 0, "missing": 0, "broken": True}
    missing = [n for n, size in names if (n.lower(), size) not in have]
    return {"found": True, "path": str(p), "fonts": len(names), "missing": len(missing), "missing_names": missing[:50]}


def restore_backup() -> dict:
    p = find_backup()
    if p is None:
        raise ValueError("No font backup found in OneDrive or Documents.")
    return add_user_fonts_zip(p.read_bytes())


def make_backup() -> dict:
    """Every font in the user's own font folder, zipped into OneDrive (or Documents), replacing the old zip."""
    import zipfile
    src = settings.data_dir / "fonts"
    files = [f for f in src.rglob("*") if f.is_file() and f.suffix.lower() in FONT_EXTS] if src.exists() else []
    if not files:
        raise ValueError("You have no fonts of your own to back up yet.")
    roots = [r for r in _backup_roots() if r.exists()] or [Path.home() / "Documents"]
    dest = roots[0] / BACKUP_DIR
    dest.mkdir(parents=True, exist_ok=True)
    out = dest / BACKUP_ZIP
    tmp = out.with_suffix(".zip.part")
    seen: set[str] = set()
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(files):
            if f.name.lower() in seen:
                continue
            seen.add(f.name.lower())
            z.write(f, f.name)
    tmp.replace(out)
    readme = dest / "README.txt"
    if not readme.exists():
        readme.write_text("Your own fonts, backed up by SX Studio. For your own use only - paid font licences usually "
                          "do not allow sharing.\n\nOn a new computer: SX Studio > Font Manager > Restore my fonts.\n",
                          encoding="utf-8")
    return {"path": str(out), "fonts": len(seen), "onedrive": "onedrive" in str(out).lower()}
