"""API keys, encrypted with Windows DPAPI (only this Windows user on this PC can decrypt them).

Keys live in the data folder as encrypted bytes, never in the repository, never sent back to the app screen:
the app only learns whether a key is set and its last 4 characters.
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import sys
from pathlib import Path

from sx_engine.core.config import settings

ENTROPY = b"SX Studio voice keys v1"


class _Blob(ctypes.Structure):
    _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _blob(b: bytes) -> _Blob:
    buf = ctypes.create_string_buffer(b, len(b))
    return _Blob(len(b), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char)))


def _crypt(data: bytes, protect: bool) -> bytes:
    if sys.platform != "win32":
        raise RuntimeError("Secure key storage needs Windows")
    c32, k32 = ctypes.windll.crypt32, ctypes.windll.kernel32
    out = _Blob()
    fn = c32.CryptProtectData if protect else c32.CryptUnprotectData
    ok = fn(ctypes.byref(_blob(data)), None, ctypes.byref(_blob(ENTROPY)), None, None, 0x1, ctypes.byref(out))  # UI_FORBIDDEN
    if not ok:
        raise RuntimeError("Windows could not " + ("encrypt" if protect else "decrypt") + " the key")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        k32.LocalFree(out.pbData)


def _file(name: str) -> Path:
    d = settings.data_dir / "secrets"
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{name}.bin"


def set_key(name: str, value: str) -> None:
    value = value.strip()
    if not value or len(value) > 500:
        raise ValueError("Paste the API key")
    _file(name).write_bytes(_crypt(value.encode(), True))


def get_key(name: str) -> str | None:
    f = _file(name)
    if not f.exists():
        return None
    return _crypt(f.read_bytes(), False).decode()


def delete_key(name: str) -> None:
    _file(name).unlink(missing_ok=True)


def describe(name: str) -> dict:
    try:
        k = get_key(name)
    except Exception:  # noqa: BLE001 — e.g. the data folder was copied from another PC
        return {"set": False, "hint": None, "error": "Saved key cannot be read on this PC — enter it again."}
    return {"set": bool(k), "hint": f"…{k[-4:]}" if k else None}
