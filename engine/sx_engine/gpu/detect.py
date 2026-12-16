"""Hardware detection. Every value here is read from the real machine.

Anything that cannot be detected is returned as None — never guessed.
"""
from __future__ import annotations

import functools
import logging
import os
import platform
import subprocess
import tempfile
import threading
from typing import Any

import psutil

from sx_engine.core.config import settings

log = logging.getLogger(__name__)
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

try:
    import pynvml  # from nvidia-ml-py

    pynvml.nvmlInit()
    _NVML = True
except Exception:  # no NVIDIA driver / not an NVIDIA GPU
    _NVML = False


def _run(cmd: list[str], timeout: float = 15) -> subprocess.CompletedProcess | None:
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                              creationflags=_NO_WINDOW, encoding="utf-8", errors="replace")
    except (OSError, subprocess.TimeoutExpired):
        return None


def _cpu_name() -> str:
    if platform.system() == "Windows":
        r = _run(["powershell", "-NoProfile", "-Command", "(Get-CimInstance Win32_Processor).Name"])
        if r and r.returncode == 0 and r.stdout.strip():
            return r.stdout.strip().splitlines()[0]
    return platform.processor() or "Unknown CPU"


def gpu_static() -> list[dict[str, Any]]:
    if not _NVML:
        return []
    gpus = []
    driver = pynvml.nvmlSystemGetDriverVersion()
    cuda = pynvml.nvmlSystemGetCudaDriverVersion_v2()
    for i in range(pynvml.nvmlDeviceGetCount()):
        h = pynvml.nvmlDeviceGetHandleByIndex(i)
        mem = pynvml.nvmlDeviceGetMemoryInfo(h)
        name = pynvml.nvmlDeviceGetName(h)
        gpus.append({
            "index": i,
            "name": name.decode() if isinstance(name, bytes) else name,
            "vram_total_mb": round(mem.total / 1024**2),
            "driver_version": driver.decode() if isinstance(driver, bytes) else driver,
            "cuda_driver_version": f"{cuda // 1000}.{(cuda % 1000) // 10}",
        })
    return gpus


# Encoders SX Studio will use later; listed = compiled into this FFmpeg build.
_ENCODERS = ("libx264", "libx265", "prores_ks", "libvpx-vp9", "aac", "libmp3lame", "flac")


@functools.lru_cache(maxsize=1)
def ffmpeg_capabilities() -> dict[str, Any]:
    """Checks FFmpeg, and that NVENC really encodes and NVDEC really decodes (tiny test clips)."""
    exe = settings.ffmpeg
    caps: dict[str, Any] = {"ffmpeg_path": exe, "ffprobe_path": settings.ffprobe, "version": None,
                            "nvenc_h264": False, "nvenc_hevc": False, "nvenc_listed": False,
                            "nvdec_h264": False, "encoders": {e: False for e in _ENCODERS}}
    if not exe:
        return caps
    v = _run([exe, "-hide_banner", "-version"])
    if v and v.returncode == 0:
        caps["version"] = v.stdout.splitlines()[0]
    enc = _run([exe, "-hide_banner", "-encoders"])
    enc_text = enc.stdout if enc else ""
    names = {ln.split()[1] for ln in enc_text.splitlines() if len(ln.split()) > 1}
    caps["encoders"] = {e: e in names for e in _ENCODERS}
    caps["nvenc_listed"] = "h264_nvenc" in names
    if caps["nvenc_listed"]:
        for codec, key in (("h264_nvenc", "nvenc_h264"), ("hevc_nvenc", "nvenc_hevc")):
            t = _run([exe, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                      "color=c=black:s=256x256:d=0.2", "-c:v", codec, "-f", "null", "-"], timeout=30)
            caps[key] = bool(t and t.returncode == 0)
    if caps["nvenc_h264"]:
        caps["nvdec_h264"] = _test_nvdec(exe)
    return caps


def _test_nvdec(exe: str) -> bool:
    """Encode a 0.5 s clip, then decode it with the NVIDIA hardware decoder (h264_cuvid)."""
    with tempfile.TemporaryDirectory(prefix="sx_nvdec_") as d:
        clip = os.path.join(d, "t.mp4")
        mk = _run([exe, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                   # yuv420p like real camera footage; NVDEC can't decode 4:4:4 H.264.
                   "testsrc=s=256x256:d=0.5", "-pix_fmt", "yuv420p", "-c:v", "h264_nvenc", "-y", clip], timeout=30)
        if not (mk and mk.returncode == 0):
            return False
        dec = _run([exe, "-hide_banner", "-loglevel", "error", "-c:v", "h264_cuvid", "-i", clip,
                    "-f", "null", "-"], timeout=30)
        return bool(dec and dec.returncode == 0)


def drives() -> list[dict[str, Any]]:
    out = []
    for p in psutil.disk_partitions(all=False):
        if "cdrom" in p.opts or not p.fstype:
            continue
        try:
            u = psutil.disk_usage(p.mountpoint)
        except OSError:
            continue
        out.append({"mount": p.mountpoint, "fstype": p.fstype,
                    "total_gb": round(u.total / 1024**3, 1), "free_gb": round(u.free / 1024**3, 1),
                    "percent": u.percent})
    return out


def _os_name() -> str:
    if platform.system() == "Windows":
        build = int(platform.version().split(".")[-1] or 0)
        return f"Windows {'11' if build >= 22000 else platform.release()} (build {build})"
    return f"{platform.system()} {platform.release()}"


_info_lock = threading.Lock()


@functools.lru_cache(maxsize=1)
def _system_info_uncached() -> dict[str, Any]:
    vm = psutil.virtual_memory()
    return {
        "os": _os_name(),
        "cpu": {"name": _cpu_name(), "cores": psutil.cpu_count(logical=False),
                "threads": psutil.cpu_count(logical=True)},
        "ram_total_gb": round(vm.total / 1024**3, 1),
        "gpus": gpu_static(),
        "ffmpeg": ffmpeg_capabilities(),
    }


def system_info() -> dict[str, Any]:
    """Static hardware info. Detected once (the GPU tests take a few seconds), then cached.
    The lock stops two requests from running the tests at the same time."""
    with _info_lock:
        return _system_info_uncached()


def live_stats() -> dict[str, Any]:
    vm = psutil.virtual_memory()
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    disk = psutil.disk_usage(str(settings.data_dir))
    gpu = None
    if _NVML:
        try:
            h = pynvml.nvmlDeviceGetHandleByIndex(0)
            util = pynvml.nvmlDeviceGetUtilizationRates(h)
            mem = pynvml.nvmlDeviceGetMemoryInfo(h)
            gpu = {"util_percent": util.gpu,
                   "vram_used_mb": round(mem.used / 1024**2),
                   "vram_total_mb": round(mem.total / 1024**2)}
            try:
                gpu["temperature_c"] = pynvml.nvmlDeviceGetTemperature(h, pynvml.NVML_TEMPERATURE_GPU)
            except Exception:
                pass
        except Exception as e:  # GPU reset / driver hiccup
            log.warning("GPU stats unavailable: %s", e)
    from sx_engine.gpu import workload
    if gpu is not None and workload.thermal.gpu:
        gpu.update({k: v for k, v in workload.thermal.gpu.items() if k != "temperature_c"})
    return {
        "workload": workload.live(),
        "cpu_temperature_c": workload.thermal.cpu_c,
        "cpu_percent": psutil.cpu_percent(interval=None),
        "ram_percent": vm.percent,
        "ram_used_gb": round(vm.used / 1024**3, 1),
        "ram_total_gb": round(vm.total / 1024**3, 1),
        "gpu": gpu,
        "disk": {"path": str(settings.data_dir.anchor or settings.data_dir),
                 "used_gb": round(disk.used / 1024**3, 1),
                 "total_gb": round(disk.total / 1024**3, 1),
                 "percent": disk.percent},
    }


def readiness() -> dict[str, Any]:
    """What is ready right now, item by item, so the UI can explain 'System Ready'."""
    info = system_info()
    checks = {
        "engine": True,
        "database": settings.db_path.exists(),
        "ffmpeg": info["ffmpeg"]["ffmpeg_path"] is not None,
        "nvidia_gpu": len(info["gpus"]) > 0,
        "nvenc": info["ffmpeg"]["nvenc_h264"],
        "nvdec": info["ffmpeg"]["nvdec_h264"],
    }
    return {"checks": checks, "percent": round(100 * sum(checks.values()) / len(checks))}
