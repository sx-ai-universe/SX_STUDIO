"""Engine configuration: ports, token, and where user data lives."""
from __future__ import annotations

import json

import logging
import os
import secrets
import shutil
from dataclasses import dataclass, field
from pathlib import Path


def _default_data_dir() -> Path:
    base = os.environ.get("APPDATA") or str(Path.home() / ".config")
    return Path(base) / "SX Studio"


def _find_ffmpeg(name: str) -> str | None:
    """Bundled copy first (packaged app), then PATH."""
    bundled = os.environ.get("SX_FFMPEG_DIR")
    if bundled:
        p = Path(bundled) / f"{name}.exe"
        if p.exists():
            return str(p)
    found = shutil.which(name)
    if found:
        return found
    # A freshly installed FFmpeg is in the saved PATH, but programs started earlier
    # still have the old PATH. Read the saved one from the registry.
    return shutil.which(name, path=_saved_windows_path())


def _saved_windows_path() -> str:
    if os.name != "nt":
        return ""
    import winreg

    parts = []
    for root, key in ((winreg.HKEY_CURRENT_USER, r"Environment"),
                      (winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment")):
        try:
            with winreg.OpenKey(root, key) as k:
                parts.append(os.path.expandvars(winreg.QueryValueEx(k, "Path")[0]))
        except OSError:
            pass
    return os.pathsep.join(parts)


def _videos_folder() -> Path:
    """The real Windows Videos folder (it may be moved, e.g. to OneDrive)."""
    if os.name == "nt":
        try:
            import ctypes
            import uuid
            folderid_videos = uuid.UUID("18989B1D-99B5-455B-841C-AB7C74E4DDFC")
            guid = (ctypes.c_ubyte * 16).from_buffer_copy(folderid_videos.bytes_le)
            out = ctypes.c_wchar_p()
            if ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(guid), 0, None, ctypes.byref(out)) == 0:
                p = Path(out.value)
                ctypes.windll.ole32.CoTaskMemFree(out)
                return p
        except Exception:
            pass
    return Path.home() / "Videos"


def _picked(data_dir: Path, key: str) -> Path | None:
    """A folder the user chose in Settings (settings.json), if it is set and usable."""
    try:
        v = json.loads((data_dir / "settings.json").read_text(encoding="utf-8")).get(key)
    except (OSError, ValueError):
        return None
    if isinstance(v, str) and v.strip():
        p = Path(v)
        if p.is_absolute():
            return p
    return None


@dataclass
class Settings:
    port: int = int(os.environ.get("SX_ENGINE_PORT", "8765"))
    # No token given → a random one, so the API is never open by accident.
    token: str = field(default_factory=lambda: os.environ.get("SX_ENGINE_TOKEN") or secrets.token_hex(32))
    data_dir: Path = field(default_factory=lambda: Path(os.environ.get("SX_DATA_DIR") or _default_data_dir()))
    allowed_origins: tuple[str, ...] = (
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "null",  # Electron loading file:// in the packaged app
        "file://",  # what Chromium sends as the WebSocket Origin from a file:// page
    )

    @property
    def assets_dir(self) -> Path:
        """Bundled assets: SX_ASSETS_DIR in the packaged app, the repo's assets/ in development."""
        env = os.environ.get("SX_ASSETS_DIR")
        return Path(env) if env else Path(__file__).resolve().parents[3] / "assets"

    @property
    def cache_dir(self) -> Path:
        """Thumbnails, waveforms and preview copies. Safe to delete; rebuilt on demand."""
        return _picked(self.data_dir, "cache_dir") or self.data_dir / "cache"

    @property
    def models_dir(self) -> Path:
        """AI models and runtimes (large, re-downloadable) — kept out of Roaming on purpose."""
        env = os.environ.get("SX_MODELS_DIR")
        if env:
            return Path(env)
        picked = _picked(self.data_dir, "models_dir")
        if picked:
            return picked
        if os.environ.get("SX_DATA_DIR"):  # the user chose one folder for everything
            return self.data_dir / "models"
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(base) / "SX Studio" / "models"

    @property
    def font_dirs(self) -> list[tuple[Path, str]]:
        """(folder, source): fonts shipped with SX Studio, plus the user's own font folder."""
        return [(self.assets_dir / "fonts", "bundled"), (self.data_dir / "fonts", "user")]

    @property
    def exports_dir(self) -> Path:
        """Finished videos/SRT go to the user's Videos\\SX Studio folder (SX_EXPORTS_DIR overrides)."""
        env = os.environ.get("SX_EXPORTS_DIR")
        if env:
            return Path(env)
        picked = _picked(self.data_dir, "output_dir")
        if picked:
            return picked
        if os.environ.get("SX_DATA_DIR"):
            return self.data_dir / "exports"
        return _videos_folder() / "SX Studio"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "sx_studio.db"

    @property
    def log_dir(self) -> Path:
        return self.data_dir / "logs"

    @property
    def ffmpeg(self) -> str | None:
        return _find_ffmpeg("ffmpeg")

    @property
    def ffprobe(self) -> str | None:
        return _find_ffmpeg("ffprobe")


settings = Settings()


def setup_logging() -> None:
    settings.log_dir.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        handlers=[
            logging.StreamHandler(),
            logging.FileHandler(settings.log_dir / "engine.log", encoding="utf-8"),
        ],
    )
