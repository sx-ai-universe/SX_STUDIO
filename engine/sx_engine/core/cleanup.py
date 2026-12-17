"""Settings ▸ Clean up & reset: see what your work takes, free memory / GPU, and reset your work.

Only *work* is touched: the library list, projects, captions, motion compositions, previews and analysis caches,
activity history and temporary files. Never touched: your original media, your exports folder, installed AI models,
fonts, app settings (settings.json) and backups. Every reset is written to a small history file.
"""
from __future__ import annotations

import ctypes
import gc
import json
import logging
import os
import shutil
import sys
import time
from pathlib import Path

from sx_engine.core.config import settings

log = logging.getLogger("sx.cleanup")

# what each part is, for the UI (the UI shows its own words; these are for the log / history)
PARTS = {
    "cache": "Previews, thumbnails, waveforms, transcripts and cut analysis (made again when needed)",
    "library": "The Assets library list and your sounds in the Sound library (your original files stay on disk)",
    "projects": "Projects and caption tracks",
    "motion": "Motion Graphics compositions",
    "presets": "Your saved Motion Graphics presets",
    "activity": "Creative Growth history (activity log)",
    "temp": "Temporary files and old logs",
    "media": "Every video / audio in every tool: the library, their captions, cut analysis, previews (originals stay on disk)",
}


def _size(p: Path) -> tuple[int, int]:
    """(bytes, files) under p; missing → 0."""
    if p.is_file():
        return p.stat().st_size, 1
    total = n = 0
    if p.is_dir():
        for root, _, files in os.walk(p):
            for f in files:
                try:
                    total += os.path.getsize(os.path.join(root, f))
                    n += 1
                except OSError:
                    pass
    return total, n


def _dirs() -> dict[str, list[Path]]:
    d = settings.data_dir
    return {
        "cache": [settings.cache_dir / "assets"],
        "motion": [d / "motion" / "compositions"],
        "presets": [d / "motion" / "presets"],
        "temp": [d / "tmp"],
    }


def _rows() -> dict[str, int]:
    from sqlalchemy import text

    from sx_engine.projects.db import engine
    out = {}
    with engine.connect() as c:
        for t in ("assets", "projects", "caption_tracks", "activity"):
            try:
                out[t] = int(c.execute(text(f'SELECT COUNT(*) FROM "{t}"')).scalar() or 0)
            except Exception:  # noqa: BLE001 — a table that does not exist yet
                out[t] = 0
    return out


def _old_logs() -> list[Path]:
    """Rotated / old logs; the current engine.log is kept (it is open)."""
    return [p for p in settings.log_dir.glob("*") if p.is_file() and p.name != "engine.log"]


def memory() -> dict:
    """What the engine holds in memory right now."""
    from sx_engine.ai import asr
    from sx_engine.ai.llm import runtime as llm
    out = {"whisper": asr.loaded(), "assistant": None, "process_mb": None, "gpu_used_mb": None, "gpu_total_mb": None}
    try:
        st = llm.status()
        out["assistant"] = st.get("model_id") if st.get("state") == "running" else None
    except Exception:  # noqa: BLE001
        pass
    try:
        import psutil
        out["process_mb"] = round(psutil.Process().memory_info().rss / 2**20)
    except Exception:  # noqa: BLE001
        pass
    try:
        import subprocess
        r = subprocess.run(["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"],
                           capture_output=True, text=True, timeout=5, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        used, total = (int(x) for x in r.stdout.strip().splitlines()[0].split(","))
        out["gpu_used_mb"], out["gpu_total_mb"] = used, total
    except Exception:  # noqa: BLE001
        pass
    return out


def report() -> dict:
    rows = _rows()
    parts = {}
    for k, paths in _dirs().items():
        b = f = 0
        for p in paths:
            x, y = _size(p)
            b, f = b + x, f + y
        parts[k] = {"bytes": b, "files": f}
    lb = sum(_size(p)[0] for p in _old_logs())
    parts["temp"]["bytes"] += lb
    parts["library"] = {"bytes": 0, "items": rows["assets"]}
    parts["projects"] = {"bytes": 0, "items": rows["projects"], "captions": rows["caption_tracks"]}
    parts["activity"] = {"bytes": 0, "items": rows["activity"]}
    parts["media"] = {"bytes": parts["cache"]["bytes"], "items": rows["assets"], "captions": rows["caption_tracks"]}
    db = settings.db_path
    return {"parts": parts, "database_bytes": sum(_size(Path(str(db) + s))[0] for s in ("", "-wal", "-shm")),
            "memory": memory(), "history": history()}


def free_memory() -> dict:
    """Unload AI models, stop the assistant server, empty GPU caches and give memory back to Windows."""
    from sx_engine.ai import asr
    from sx_engine.ai.llm import runtime as llm
    before = memory()
    asr.unload()
    try:
        llm.stop()
    except Exception:  # noqa: BLE001
        pass
    try:  # Silero voice detection (cut analysis) is cached by faster-whisper
        from faster_whisper import vad
        if hasattr(vad.get_vad_model, "cache_clear"):
            vad.get_vad_model.cache_clear()
    except Exception:  # noqa: BLE001
        pass
    try:
        from sx_engine.typography import shaping
        for f in vars(shaping).values():
            if hasattr(f, "cache_clear") and callable(f):
                f.cache_clear()
    except Exception:  # noqa: BLE001
        pass
    gc.collect()
    if "torch" in sys.modules:
        try:
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:  # noqa: BLE001
            pass
    if sys.platform == "win32":
        try:  # hand unused pages back to Windows (Task Manager shows the drop)
            h = ctypes.windll.kernel32.GetCurrentProcess()
            ctypes.windll.psapi.EmptyWorkingSet(h)
        except Exception:  # noqa: BLE001
            pass
    after = memory()
    return {"before": before, "after": after}


def _rm(p: Path) -> int:
    b, _ = _size(p)
    if p.is_dir():
        shutil.rmtree(p, ignore_errors=True)
    elif p.exists():
        try:
            p.unlink()
        except OSError:
            return 0
    return b


def reset(parts: list[str]) -> dict:
    """Delete the chosen kinds of work. Refuses while something is still being made."""
    from sqlalchemy import text

    from sx_engine.core.jobs import jobs
    from sx_engine.projects.db import engine
    bad = [p for p in parts if p not in PARTS]
    if bad:
        raise ValueError(f"Unknown part: {', '.join(bad)}")
    if not parts:
        raise ValueError("Choose what to reset.")
    busy = [j for j in jobs.list() if j.status in ("queued", "running")]
    if busy:
        raise RuntimeError(f"Wait for “{busy[0].title}” to finish (or cancel it) before resetting.")
    t0 = time.time()
    rep = report()["parts"]
    free_memory()                                   # nothing may hold a file we delete
    freed = 0
    if "media" in parts:                            # every video / audio out of every tool
        parts = [*parts, *(p for p in ("library", "cache") if p not in parts)]
    if "library" in parts and "cache" not in parts:
        parts = [*parts, "cache"]                   # previews of removed library items are useless
    dirs = _dirs()
    for k in ("cache", "motion", "presets", "temp"):
        if k in parts:
            for p in dirs[k]:
                freed += _rm(p)
                p.mkdir(parents=True, exist_ok=True)
            if k == "temp":
                for p in _old_logs():
                    freed += _rm(p)
    with engine.begin() as c:
        if "projects" in parts or "library" in parts:
            c.execute(text("DELETE FROM caption_tracks"))
        if "library" in parts:
            c.execute(text("DELETE FROM assets"))
        if "projects" in parts:
            if "library" not in parts:
                c.execute(text("UPDATE assets SET project_id = NULL"))
            c.execute(text("DELETE FROM projects"))
        if "activity" in parts:
            c.execute(text("DELETE FROM activity"))
    if "library" in parts:                          # the Sound Effects library too: your sounds leave the list
        from sx_engine.audio import sounds as SND
        SND.reset()
    with engine.connect() as c:                     # give the space back
        c.execute(text("PRAGMA wal_checkpoint(TRUNCATE)"))
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as c:
        c.execute(text("VACUUM"))
    entry = {"at": time.strftime("%Y-%m-%d %H:%M:%S"), "parts": sorted(set(parts)), "freed_bytes": freed,
             "items": {k: rep[k].get("items", rep[k].get("files", 0)) for k in set(parts) if k in rep},
             "seconds": round(time.time() - t0, 1)}
    _remember(entry)
    log.info("Reset %s: freed %.1f MB", entry["parts"], freed / 2**20)
    return entry


def _history_file() -> Path:
    return settings.data_dir / "reset_history.json"


def history() -> list[dict]:
    try:
        return json.loads(_history_file().read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return []


def _remember(entry: dict) -> None:
    h = [entry, *history()][:50]
    _history_file().write_text(json.dumps(h, ensure_ascii=False, indent=1), encoding="utf-8")
