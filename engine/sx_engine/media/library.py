"""Asset library. Stores only the path + facts about each file. Originals are never moved, renamed or written."""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import shutil
import time
from pathlib import Path

from sqlalchemy import select

from sx_engine.core.config import settings
from sx_engine.core.jobs import Job, jobs
from sx_engine.media import analyze, derive, ff
from sx_engine.projects.db import Activity, Asset, Project, SessionLocal, utcnow

log = logging.getLogger(__name__)
MAX_FILES_PER_IMPORT = 2000


def cache_of(asset_id: str) -> Path:
    root = (settings.cache_dir / "assets").resolve()
    d = (root / asset_id).resolve()
    if d.parent != root:
        raise ValueError("bad asset id")
    return d


def _status(a: Asset) -> str:
    p = Path(a.path)
    try:
        st = p.stat()
    except OSError:
        return "missing"
    if a.size is not None and (st.st_size != a.size or (a.mtime and abs(st.st_mtime - a.mtime) > 2)):
        return "changed"
    return "ok" if a.status != "error" else "error"


def _to_dict(a: Asset, *, details: bool = False) -> dict:
    c = cache_of(a.id)
    d = {
        "id": a.id, "project_id": a.project_id, "name": a.name or Path(a.path).name, "path": a.path, "kind": a.kind,
        "size": a.size, "duration": a.duration, "width": a.width, "height": a.height, "fps": a.fps,
        "vcodec": a.vcodec, "acodec": a.acodec, "has_audio": a.has_audio, "playable": a.playable,
        "status": _status(a), "error": a.error, "created_at": a.created_at.isoformat() if a.created_at else None,
        "has_thumb": (c / "thumb.jpg").exists(), "has_strip": (c / "strip.jpg").exists(),
        "has_waveform": (c / "wave.json").exists(), "has_proxy": (c / "proxy.mp4").exists(),
    }
    if details:
        d["info"] = json.loads(a.probe_json) if a.probe_json else None
        sp = c / "silence.json"
        d["silence"] = json.loads(sp.read_text(encoding="utf-8")) if sp.exists() else None
    return d


# ---------------- import ----------------
def _collect(paths: list[str]) -> tuple[list[Path], list[dict]]:
    files: list[Path] = []
    skipped: list[dict] = []
    for raw in paths:
        p = Path(raw)
        if p.is_dir():
            for root, _dirs, names in os.walk(p):
                for n in sorted(names):
                    if Path(n).suffix.lower() in analyze.ALL_EXT:
                        files.append(Path(root) / n)
        elif p.is_file():
            files.append(p)
        else:
            skipped.append({"path": raw, "reason": "Not found"})
    seen, unique = set(), []
    for f in files:
        k = os.path.normcase(str(f.resolve()))
        if k not in seen:
            seen.add(k)
            unique.append(f.resolve())
    if len(unique) > MAX_FILES_PER_IMPORT:
        skipped.append({"path": "…", "reason": f"Only the first {MAX_FILES_PER_IMPORT} files were imported"})
        unique = unique[:MAX_FILES_PER_IMPORT]
    return unique, skipped


def _derive_all(a_id: str, src: Path, info: dict) -> list[str]:
    c = cache_of(a_id)
    problems = []
    for label, fn in (("thumbnail", lambda: derive.thumbnail(src, info, c / "thumb.jpg")),
                      ("filmstrip", lambda: derive.filmstrip(src, info, c / "strip.jpg")),
                      ("waveform", lambda: derive.waveform(src, info, c / "wave.json"))):
        try:
            fn()
        except Exception as e:
            problems.append(f"{label}: {e}")
            log.warning("%s for %s failed: %s", label, src, e)
    return problems


def _import(job: Job, paths: list[str], project_id: str | None) -> dict:
    files, skipped = _collect(paths)
    imported, updated, errors = [], [], []
    for i, f in enumerate(files):
        job.check_cancel()
        job.update(i / max(len(files), 1), f"Reading {f.name} ({i + 1}/{len(files)})")
        try:
            info = analyze.describe(f)
        except (ff.FFmpegError, OSError) as e:
            errors.append({"path": str(f), "reason": str(e)[:300]})
            continue
        st = f.stat()
        fp = analyze.fingerprint(f)
        with SessionLocal() as s:
            existing = s.scalars(select(Asset).where(Asset.path == str(f))).first()
            a = existing or Asset(path=str(f), project_id=project_id)
            a.name, a.kind, a.size, a.mtime, a.fingerprint = f.name, info["kind"], st.st_size, st.st_mtime, fp
            a.duration, a.width, a.height, a.fps = info["duration"], info["width"], info["height"], info["fps"]
            a.vcodec, a.acodec, a.has_audio, a.playable = info["vcodec"], info["acodec"], info["has_audio"], info["playable"]
            a.probe_json, a.status, a.error, a.updated_at = json.dumps(info), "ok", None, utcnow()
            if project_id and not a.project_id:
                a.project_id = project_id
            if not existing:
                s.add(a)
                s.flush()
                s.add(Activity(project_id=project_id, kind="asset_imported"))
            s.commit()
            aid = a.id
        problems = _derive_all(aid, f, info)
        (updated if existing else imported).append({"id": aid, "name": f.name, "kind": info["kind"],
                                                    "warnings": problems + info["notes"]})
    return {"imported": imported, "updated": updated, "skipped": skipped, "errors": errors}


def start_import(paths: list[str], project_id: str | None = None) -> Job:
    if project_id:
        with SessionLocal() as s:
            if s.get(Project, project_id) is None:
                raise KeyError("project")
    title = f"Import {Path(paths[0]).name}" + (f" + {len(paths) - 1} more" if len(paths) > 1 else "")
    return jobs.submit("import", title, lambda j: _import(j, paths, project_id), target="import")


# ---------------- queries ----------------
def list_assets(project_id: str | None = None, kind: str | None = None, q: str | None = None) -> list[dict]:
    with SessionLocal() as s:
        stmt = select(Asset).order_by(Asset.created_at.desc())
        if project_id:
            stmt = stmt.where(Asset.project_id == project_id)
        if kind:
            stmt = stmt.where(Asset.kind == kind)
        out = [_to_dict(a) for a in s.scalars(stmt)]
    if q:
        ql = q.lower()
        out = [a for a in out if ql in a["name"].lower() or ql in a["path"].lower()]
    return out


def get(asset_id: str, details: bool = True) -> dict | None:
    with SessionLocal() as s:
        a = s.get(Asset, asset_id)
        return _to_dict(a, details=details) if a else None


def _row(asset_id: str) -> Asset:
    with SessionLocal() as s:
        a = s.get(Asset, asset_id)
        if a is None:
            raise KeyError(asset_id)
        return a


def update(asset_id: str, project_id: str | None) -> dict:
    with SessionLocal() as s:
        a = s.get(Asset, asset_id)
        if a is None:
            raise KeyError(asset_id)
        if project_id and s.get(Project, project_id) is None:
            raise KeyError("project")
        a.project_id = project_id
        a.updated_at = utcnow()
        s.commit()
        return _to_dict(a)


def remove(asset_id: str) -> None:
    """Removes the library entry and SX Studio's own cache files. The original file is not touched."""
    with SessionLocal() as s:
        a = s.get(Asset, asset_id)
        if a is None:
            raise KeyError(asset_id)
        s.delete(a)
        s.commit()
    shutil.rmtree(cache_of(asset_id), ignore_errors=True)


# ---------------- relink ----------------
class RelinkMismatch(ValueError):
    pass


def relink(asset_id: str, new_path: str, force: bool = False) -> dict:
    p = Path(new_path)
    if not p.is_file():
        raise FileNotFoundError(new_path)
    a = _row(asset_id)
    fp = analyze.fingerprint(p)
    if a.fingerprint and fp != a.fingerprint and not force:
        raise RelinkMismatch("This is not the same file (content differs). Choose the original, or relink anyway.")
    info = analyze.describe(p)
    st = p.stat()
    with SessionLocal() as s:
        a = s.get(Asset, asset_id)
        a.path, a.name, a.size, a.mtime, a.fingerprint = str(p.resolve()), p.name, st.st_size, st.st_mtime, fp
        a.kind, a.duration, a.width, a.height, a.fps = info["kind"], info["duration"], info["width"], info["height"], info["fps"]
        a.vcodec, a.acodec, a.has_audio, a.playable = info["vcodec"], info["acodec"], info["has_audio"], info["playable"]
        a.probe_json, a.status, a.error, a.updated_at = json.dumps(info), "ok", None, utcnow()
        s.commit()
    if fp != (a.fingerprint or fp) or not (cache_of(asset_id) / "thumb.jpg").exists():
        shutil.rmtree(cache_of(asset_id), ignore_errors=True)
        _derive_all(asset_id, p, info)
    return get(asset_id)


def _search(job: Job, folder: str) -> dict:
    """Finds moved/renamed originals of missing assets inside a folder (by size, then fingerprint)."""
    missing = [a for a in list_assets() if a["status"] == "missing"]
    with SessionLocal() as s:
        want = {}
        for a in missing:
            row = s.get(Asset, a["id"])
            if row.size and row.fingerprint:
                want.setdefault(row.size, []).append((row.id, row.fingerprint))
    found = []
    n = 0
    for root, _d, names in os.walk(folder):
        for name in names:
            job.check_cancel()
            n += 1
            if n % 200 == 0:
                job.update(None, f"Searched {n} files…")
            p = Path(root) / name
            try:
                size = p.stat().st_size
            except OSError:
                continue
            for aid, fp in list(want.get(size, [])):
                if analyze.fingerprint(p) == fp:
                    relink(aid, str(p))
                    found.append({"id": aid, "path": str(p)})
                    want[size].remove((aid, fp))
    return {"searched": n, "relinked": found, "still_missing": sum(len(v) for v in want.values())}


def start_search(folder: str) -> Job:
    if not Path(folder).is_dir():
        raise FileNotFoundError(folder)
    return jobs.submit("relink-search", f"Find missing media in {Path(folder).name}", lambda j: _search(j, folder),
                       target="relink")


# ---------------- analysis / derived media ----------------
def _src(asset_id: str) -> tuple[Path, dict]:
    a = _row(asset_id)
    p = Path(a.path)
    if not p.is_file():
        raise FileNotFoundError("The original file is missing. Relink it first.")
    return p, json.loads(a.probe_json or "{}")


def detect_silence(asset_id: str, noise_db: float, min_silence: float) -> dict:
    p, info = _src(asset_id)
    r = derive.silence(p, info, noise_db, min_silence)
    out = cache_of(asset_id) / "silence.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(r), encoding="utf-8")
    return r


def waveform(asset_id: str) -> dict | None:
    f = cache_of(asset_id) / "wave.json"
    return json.loads(f.read_text(encoding="utf-8")) if f.exists() else None


def start_proxy(asset_id: str, encoding: dict, hw_decode: bool = False) -> Job:
    p, info = _src(asset_id)
    if info.get("kind") != "video":
        raise ValueError("Preview copies are only made for videos.")
    existing = jobs.active_for(f"proxy:{asset_id}")
    if existing:
        return existing

    def run(job: Job) -> dict:
        t = time.time()
        r = derive.encode_h264(p, cache_of(asset_id) / "proxy.mp4", info, encoding, hw_decode=hw_decode,
                               on_progress=lambda x: job.update(x, f"Encoding preview copy… {round(x * 100)}%"),
                               cancelled=lambda: job.cancelled)
        r["seconds"] = round(time.time() - t, 1)
        r["realtime_x"] = round((info.get("duration") or 0) / max(r["seconds"], 0.01), 1)
        return r
    return jobs.submit("proxy", f"Preview copy of {p.name}", run, target=f"proxy:{asset_id}")


# ---------------- signed media URLs (the <video> tag cannot send the token header) ----------------
def sign(asset_id: str, variant: str, ttl: int = 6 * 3600) -> str:
    exp = int(time.time()) + ttl
    mac = hmac.new(settings.token.encode(), f"{asset_id}:{variant}:{exp}".encode(), hashlib.sha256).hexdigest()[:32]
    return f"exp={exp}&sig={mac}"


def check_sig(asset_id: str, variant: str, exp: int, sig: str) -> bool:
    if exp < time.time():
        return False
    mac = hmac.new(settings.token.encode(), f"{asset_id}:{variant}:{exp}".encode(), hashlib.sha256).hexdigest()[:32]
    return hmac.compare_digest(mac, sig)


def file_for(asset_id: str, variant: str) -> Path | None:
    if variant == "original":
        a = _row(asset_id)
        return Path(a.path) if Path(a.path).is_file() else None
    name = {"thumb": "thumb.jpg", "strip": "strip.jpg", "proxy": "proxy.mp4"}.get(variant)
    if not name:
        return None
    f = cache_of(asset_id) / name
    return f if f.exists() else None
