"""Model Manager.

Every file comes from catalog.json (pinned revision + size + SHA-256). Downloads:
- go to "<file>.part" and resume after an interruption (HTTP Range),
- are hashed while downloading and rejected if the SHA-256 does not match,
- are only marked installed after every file passed. Zips (runtimes) are extracted after the check,
  and the hash of every extracted file is recorded so "Verify" can re-check them later.
"""
from __future__ import annotations

import hashlib
import json
import logging
import shutil
import threading
import time
import zipfile
from functools import lru_cache
from pathlib import Path
from typing import Any

import httpx

from sx_engine import __version__
from sx_engine.core.config import settings
from sx_engine.core.jobs import Job, jobs

log = logging.getLogger(__name__)
CATALOG_PATH = Path(__file__).with_name("catalog.json")
MANIFEST = "sx-installed.json"
CHUNK = 1024 * 1024


@lru_cache(maxsize=1)
def catalog() -> list[dict]:
    return json.loads(CATALOG_PATH.read_text(encoding="utf-8"))["models"]


def spec(model_id: str) -> dict | None:
    return next((m for m in catalog() if m["id"] == model_id), None)


def model_dir(model_id: str) -> Path:
    root = settings.models_dir.resolve()
    d = (root / model_id).resolve()
    if d.parent != root:  # ids come from the catalog, but never allow escaping the models folder
        raise ValueError("Invalid model id")
    return d


def manifest(model_id: str) -> dict | None:
    p = model_dir(model_id) / MANIFEST
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def is_installed(model_id: str) -> bool:
    m = manifest(model_id)
    s = spec(model_id)
    return bool(m and s and m.get("revision") == s["revision"])


def installed_path(model_id: str) -> Path | None:
    return model_dir(model_id) if is_installed(model_id) else None


def _dir_size(d: Path) -> int:
    return sum(f.stat().st_size for f in d.rglob("*") if f.is_file()) if d.exists() else 0


def compatibility(s: dict, info: dict) -> tuple[bool, str | None]:
    gpus = info.get("gpus") or []
    need_cuda = (s.get("requires") or {}).get("cuda_min")
    if need_cuda:
        if not gpus:
            return False, "Needs an NVIDIA GPU."
        have = float(gpus[0].get("cuda_driver_version") or 0)
        if have < need_cuda:
            return False, f"Needs an NVIDIA driver with CUDA {need_cuda}+ (yours: {have})."
    if s["kind"] == "llm":
        vram = (gpus[0]["vram_total_mb"] / 1024) if gpus else 0
        if vram < s["vram_gb"] and info.get("ram_total_gb", 0) < s["ram_gb"]:
            return False, f"Needs about {s['vram_gb']} GB VRAM or {s['ram_gb']} GB RAM."
    return True, None


def best_runtime(info: dict) -> str:
    """The llama.cpp build that fits this PC."""
    for rid in ("llama-cuda13", "llama-cuda12"):
        ok, _ = compatibility(spec(rid), info)
        if ok:
            return rid
    return "llama-cpu"


def list_models(info: dict) -> list[dict]:
    out = []
    for s in catalog():
        d = model_dir(s["id"])
        ok, why = compatibility(s, info)
        job = jobs.active_for(s["id"])
        partial = any(d.glob("*.part")) if d.exists() else False
        out.append({
            "id": s["id"], "kind": s["kind"], "name": s["name"], "description": s["description"],
            "license": s["license"], "source": s["source"], "revision": s["revision"],
            "vram_gb": s.get("vram_gb"), "ram_gb": s.get("ram_gb"),
            "download_bytes": sum(f["size"] for f in s["files"]),
            "installed": is_installed(s["id"]), "disk_bytes": _dir_size(d), "partial": partial and not is_installed(s["id"]),
            "compatible": ok, "incompatible_reason": why,
            "job": job.to_dict() if job else None,
        })
    return out


def _download_file(client: httpx.Client, f: dict, dest_dir: Path, job: Job, done_before: int, total: int) -> Path:
    final = dest_dir / f["path"]
    part = final.with_name(final.name + ".part")
    final.parent.mkdir(parents=True, exist_ok=True)
    h = hashlib.sha256()
    have = 0
    if part.exists():  # resume: re-hash what we already have
        with part.open("rb") as fp:
            for chunk in iter(lambda: fp.read(CHUNK), b""):
                h.update(chunk)
                have += len(chunk)
        if have > f["size"]:
            part.unlink()
            h, have = hashlib.sha256(), 0
    if have < f["size"]:
        headers = {"Range": f"bytes={have}-"} if have else {}
        with client.stream("GET", f["url"], headers=headers) as r:
            if r.status_code == 200 and have:  # server ignored Range: start over
                h, have = hashlib.sha256(), 0
                part.unlink(missing_ok=True)
            elif r.status_code not in (200, 206):
                raise RuntimeError(f"Download failed: HTTP {r.status_code} for {f['path']}")
            t0, b0 = time.time(), have
            with part.open("ab") as fp:
                for chunk in r.iter_bytes(CHUNK):
                    job.check_cancel()
                    fp.write(chunk)
                    h.update(chunk)
                    have += len(chunk)
                    speed = (have - b0) / max(time.time() - t0, 0.001)
                    job.update((done_before + have) / total,
                               f"Downloading {f['path']} — {(done_before + have) / 1e6:.0f} / {total / 1e6:.0f} MB "
                               f"({speed / 1e6:.1f} MB/s)")
    if have != f["size"]:
        raise RuntimeError(f"{f['path']}: size {have} ≠ expected {f['size']} (download incomplete)")
    if h.hexdigest() != f["sha256"]:
        part.unlink(missing_ok=True)
        raise RuntimeError(f"{f['path']}: SHA-256 mismatch — file was corrupted or changed. Deleted; please retry.")
    part.replace(final)
    return final


def _hash_file(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as fp:
        for chunk in iter(lambda: fp.read(CHUNK), b""):
            h.update(chunk)
    return h.hexdigest()


def _install(job: Job, model_id: str) -> dict:
    s = spec(model_id)
    d = model_dir(model_id)
    d.mkdir(parents=True, exist_ok=True)
    total = sum(f["size"] for f in s["files"])
    free = shutil.disk_usage(d).free
    need = total * (2.2 if any(f.get("extract") for f in s["files"]) else 1.05)
    if free < need:
        raise RuntimeError(f"Not enough disk space: need {need / 1e9:.1f} GB, free {free / 1e9:.1f} GB on {d.anchor}")
    (d / MANIFEST).unlink(missing_ok=True)
    done = 0
    files_record: dict[str, str] = {}
    with httpx.Client(follow_redirects=True, timeout=httpx.Timeout(30, read=120),
                      headers={"User-Agent": f"SX-Studio/{__version__}"}) as client:
        for f in s["files"]:
            p = _download_file(client, f, d, job, done, total)
            done += f["size"]
            if f.get("extract"):
                job.update(message=f"Extracting {f['path']}…")
                with zipfile.ZipFile(p) as z:
                    for member in z.infolist():
                        target = (d / member.filename).resolve()
                        if not target.is_relative_to(d.resolve()):
                            raise RuntimeError("Unsafe path in archive")
                    z.extractall(d)
                    names = [m.filename for m in z.infolist() if not m.is_dir()]
                p.unlink()
                for n in names:
                    files_record[n] = _hash_file(d / n)
            else:
                files_record[f["path"]] = f["sha256"]
    (d / MANIFEST).write_text(json.dumps({"id": model_id, "revision": s["revision"], "installed_at": time.time(),
                                          "files": files_record}, indent=1), encoding="utf-8")
    log.info("Installed %s (%d files)", model_id, len(files_record))
    return {"installed": True, "files": len(files_record)}


def _verify(job: Job, model_id: str) -> dict:
    m = manifest(model_id)
    if not m:
        raise RuntimeError("Model is not installed.")
    d = model_dir(model_id)
    bad = []
    items = list(m["files"].items())
    for i, (name, sha) in enumerate(items):
        job.check_cancel()
        job.update(i / len(items), f"Checking {name}")
        p = d / name
        if not p.exists() or _hash_file(p) != sha:
            bad.append(name)
    if bad:
        (d / MANIFEST).unlink(missing_ok=True)  # no longer trusted: must be re-installed
        return {"ok": False, "bad_files": bad}
    return {"ok": True, "checked": len(items)}


_install_lock = threading.Lock()


def start_install(model_id: str) -> Job:
    if spec(model_id) is None:
        raise KeyError(model_id)
    with _install_lock:
        existing = jobs.active_for(model_id)
        if existing:
            return existing
        return jobs.submit("model-install", f"Install {spec(model_id)['name']}", lambda j: _install(j, model_id),
                           target=model_id)


def start_verify(model_id: str) -> Job:
    if spec(model_id) is None:
        raise KeyError(model_id)
    return jobs.submit("model-verify", f"Verify {spec(model_id)['name']}", lambda j: _verify(j, model_id),
                       target=model_id)


def remove(model_id: str) -> None:
    if spec(model_id) is None:
        raise KeyError(model_id)
    if jobs.active_for(model_id):
        raise RuntimeError("A download or check is running for this model. Cancel it first.")
    d = model_dir(model_id)
    if d.exists():
        shutil.rmtree(d)
