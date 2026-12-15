"""User settings stored in <data dir>/settings.json.

Written atomically (temp file + rename) so a crash can never leave a half-written file.
"""
from __future__ import annotations

import json
import logging
import os
import threading
from typing import Any

from sx_engine.core.config import settings

log = logging.getLogger(__name__)
_lock = threading.Lock()

DEFAULTS: dict[str, Any] = {
    "performance_mode": "balanced",
    # Never let SX Studio's own GPU work use more than this share of total VRAM,
    # so Windows, the browser and Premiere keep enough memory.
    "vram_budget_percent": 75,
    # Folders the user picked (None = the default). Everything big goes where the user says, not to C:.
    "output_dir": None,
    "models_dir": None,
    "cache_dir": None,
}
FOLDER_KEYS = ("output_dir", "models_dir", "cache_dir")


def check_folder(path: str) -> str:
    """An absolute folder SX Studio can write to (created if missing). Raises ValueError otherwise."""
    from pathlib import Path
    p = Path(path.strip().strip('"'))
    if not p.is_absolute() or not p.anchor:
        raise ValueError("Choose a full folder path, for example D:\\SX Studio.")
    try:
        p.mkdir(parents=True, exist_ok=True)
        probe = p / ".sx-write-test"
        probe.write_bytes(b"ok")
        probe.unlink()
    except OSError as e:
        raise ValueError(f"SX Studio cannot write to {p}: {e.strerror or e}") from e
    return str(p)


def _path():
    return settings.data_dir / "settings.json"


def load() -> dict[str, Any]:
    with _lock:
        try:
            data = json.loads(_path().read_text(encoding="utf-8"))
        except FileNotFoundError:
            data = {}
        except (OSError, ValueError) as e:
            log.warning("settings.json unreadable (%s); using defaults", e)
            data = {}
    return {**DEFAULTS, **{k: v for k, v in data.items() if k in DEFAULTS}}


def save(patch: dict[str, Any]) -> dict[str, Any]:
    current = load()
    current.update({k: v for k, v in patch.items() if k in DEFAULTS})
    with _lock:
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        tmp = _path().with_suffix(".json.tmp")
        tmp.write_text(json.dumps(current, indent=2, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, _path())
    return current
