"""A private Python for the heavy AI features (PyTorch based), installed on request into the models folder.

The packaged engine has no pip, and PyTorch is far too large to ship. So features that need it (stem separation,
local text-to-speech) install, once, a python.org embeddable Python 3.11 + pip + PyTorch (CPU, or CUDA when an
NVIDIA GPU is there) into models/pyrt, then only their own packages. Each feature runs its script there as a
separate process; the engine only reads the files it writes. Everything can be removed again.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import time
import zipfile
from pathlib import Path
from typing import Callable

import httpx

from sx_engine.core.config import settings
from sx_engine.core.jobs import Job
from sx_engine.media import ff

PY_URL = "https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip"
GETPIP_URL = "https://bootstrap.pypa.io/get-pip.py"
TORCH = ["torch==2.5.1", "torchaudio==2.5.1"]


def root() -> Path:
    return Path(settings.models_dir) / "pyrt"


def python() -> Path:
    return root() / "py" / "python.exe"


def _state_file() -> Path:
    return root() / "features.json"


def state() -> dict:
    try:
        st = json.loads(_state_file().read_text()) if python().exists() else {}
        if st.get("torch") and not st.get("python"):
            st["python"] = "3.11.9"          # made by an older version
        return st
    except Exception:  # noqa: BLE001
        return {}


def feature(name: str) -> dict | None:
    return state().get("features", {}).get(name)


def size() -> int:
    r = root()
    return sum(f.stat().st_size for f in r.rglob("*") if f.is_file()) if r.exists() else 0


def has_cuda() -> bool:
    try:
        r = subprocess.run(["nvidia-smi", "-L"], capture_output=True, text=True, timeout=5, creationflags=ff.NO_WINDOW)
        return r.returncode == 0 and "GPU" in r.stdout
    except Exception:  # noqa: BLE001
        return False


def env() -> dict:
    return {**os.environ, "PYTHONNOUSERSITE": "1", "PIP_DISABLE_PIP_VERSION_CHECK": "1", "PYTHONIOENCODING": "utf-8",
            "TORCH_HOME": str(root() / "torch"), "HF_HOME": str(root() / "hf"), "HF_HUB_DISABLE_TELEMETRY": "1"}


def run(args: list[str], job: Job | None, msg: str = "", p0: float = 0, p1: float = 1, timeout: float = 3 * 3600,
        on_line: Callable[[str], None] | None = None) -> str:
    """Run a command of the private Python; progress from pip / tqdm output; cancel kills it."""
    proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env(), creationflags=ff.NO_WINDOW, cwd=str(root()))
    lines: list[str] = []
    buf = b""
    t0 = time.time()
    while True:
        ch = proc.stdout.read(512)  # type: ignore[union-attr]
        if not ch:
            break
        buf += ch
        parts = re.split(rb"[\r\n]", buf)
        buf = parts.pop()
        for raw in parts:
            line = raw.decode("utf-8", "replace").strip()
            if not line:
                continue
            m = re.search(r"Progress (\d+) of (\d+)", line)
            if m:
                got, n = int(m.group(1)), int(m.group(2))
                if job and n and (n > 20 << 20 or got == n):
                    job.update(p0 + (p1 - p0) * got / n, f"{msg} {got >> 20}/{n >> 20} MB")
                continue
            lines.append(line)
            if on_line:
                on_line(line)
            elif job and line.startswith(("Collecting", "Downloading", "Installing")):
                job.update(job.progress, f"{msg} {line[:90]}")
        if job and job.cancelled:
            proc.kill()
            raise RuntimeError("Cancelled")
        if time.time() - t0 > timeout:
            proc.kill()
            raise RuntimeError("Took too long")
    if buf:
        lines.append(buf.decode("utf-8", "replace"))
    if proc.wait() != 0:
        raise RuntimeError("\n".join(lines[-10:]))
    return "\n".join(lines)


def download(url: str, dest: Path, job: Job, msg: str, p0: float, p1: float) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    with httpx.stream("GET", url, follow_redirects=True, timeout=60) as r:
        r.raise_for_status()
        n = int(r.headers.get("content-length") or 0)
        got = 0
        with open(tmp, "wb") as f:
            for chunk in r.iter_bytes(1 << 16):
                if job.cancelled:
                    raise RuntimeError("Cancelled")
                f.write(chunk)
                got += len(chunk)
                if n:
                    job.update(p0 + (p1 - p0) * got / n, f"{msg} {got >> 20}/{n >> 20} MB")
    tmp.replace(dest)


def ensure(job: Job, gpu: bool | None, packages: list[str], name: str, p_end: float = 0.97, torch: bool = True) -> dict:
    """Python + pip (once), PyTorch (once, when `torch`), then `packages`; marks feature `name` as installed."""
    gpu = has_cuda() if gpu is None else gpu
    r = root()
    st = state()
    if not python().exists() or not st.get("python"):
        if r.exists():
            shutil.rmtree(r, ignore_errors=True)
        (r / "py").mkdir(parents=True)
        z = r / "python.zip"
        download(PY_URL, z, job, "Downloading Python…", 0.0, 0.03)
        with zipfile.ZipFile(z) as zf:
            zf.extractall(r / "py")
        z.unlink()
        next((r / "py").glob("python3*._pth")).write_text("python311.zip\n.\nLib\\site-packages\nimport site\n")
        download(GETPIP_URL, r / "get-pip.py", job, "Downloading pip…", 0.03, 0.04)
        run([str(python()), str(r / "get-pip.py"), "--no-warn-script-location"], job, "Installing pip…", 0.04, 0.06)
        (r / "get-pip.py").unlink(missing_ok=True)
        st = {"python": "3.11.9", "features": {}}
        _state_file().write_text(json.dumps(st))
    if torch and not st.get("torch"):
        index = "https://download.pytorch.org/whl/cu121" if gpu else "https://download.pytorch.org/whl/cpu"
        run([str(python()), "-m", "pip", "install", "--no-warn-script-location", "--progress-bar", "raw", *TORCH, "--index-url", index],
            job, f"Installing PyTorch ({'NVIDIA GPU' if gpu else 'CPU'})…", 0.06, 0.75)
        out = run([str(python()), "-c", "import torch; print('CUDA', torch.cuda.is_available())"], job, "Checking…", 0.75, 0.76)
        st = {**state(), "torch": TORCH[0], "gpu_build": gpu, "cuda": "CUDA True" in out}
        _state_file().write_text(json.dumps(st))
    run([str(python()), "-m", "pip", "install", "--no-warn-script-location", "--progress-bar", "raw", *packages], job,
        f"Installing {name}…", 0.76, p_end)
    st = state()
    st.setdefault("features", {})[name] = {"packages": packages, "installed": time.strftime("%Y-%m-%d %H:%M")}
    _state_file().write_text(json.dumps(st))
    return st


def remove_feature(name: str, packages: list[str]) -> None:
    """Uninstall a feature; when no other feature is left the whole private Python goes."""
    st = state()
    feats = st.get("features", {})
    feats.pop(name, None)
    if not feats:
        shutil.rmtree(root(), ignore_errors=True)
        if root().exists():
            raise RuntimeError("Could not delete everything (a file is in use). Close the app and try again.")
        return
    pkgs = [re.split(r"[=<>]", p)[0] for p in packages if not p.startswith(("numpy", "soundfile"))]
    if pkgs:
        subprocess.run([str(python()), "-m", "pip", "uninstall", "-y", *pkgs], env=env(), capture_output=True, creationflags=ff.NO_WINDOW)
    _state_file().write_text(json.dumps(st))
