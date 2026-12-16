"""Running FFmpeg / FFprobe safely: argument lists (no shell), no console window, timeouts,
real progress from FFmpeg's -progress output, and cancel support."""
from __future__ import annotations

import json
import subprocess
import sys
import threading
from pathlib import Path
from typing import Callable

from sx_engine.core.config import settings
from sx_engine.gpu import workload

NO_WINDOW = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0


class FFmpegError(RuntimeError):
    pass


def _bin(name: str) -> str:
    p = settings.ffmpeg if name == "ffmpeg" else settings.ffprobe
    if not p:
        raise FFmpegError(f"{name} was not found. Install FFmpeg (see Settings → System).")
    return p


def probe(path: str | Path) -> dict:
    r = subprocess.run([_bin("ffprobe"), "-v", "error", "-print_format", "json", "-show_format", "-show_streams",
                        str(path)], capture_output=True, timeout=60, creationflags=NO_WINDOW)
    if r.returncode != 0:
        msg = r.stderr.decode("utf-8", "replace").strip().splitlines()
        raise FFmpegError(msg[-1] if msg else "ffprobe could not read this file")
    return json.loads(r.stdout.decode("utf-8", "replace"))


def run(args: list[str], *, timeout: float = 3600, duration: float | None = None,
        on_progress: Callable[[float], None] | None = None, cancelled: Callable[[], bool] | None = None,
        capture: bool = False) -> bytes:
    """Run ffmpeg. With duration + on_progress, reports 0..1 from FFmpeg's own out_time."""
    cmd = [_bin("ffmpeg"), "-hide_banner", "-nostdin", "-y"]
    if on_progress:
        cmd += ["-progress", "pipe:2", "-stats_period", "0.5"]
    cmd += args
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
                            stderr=subprocess.PIPE, creationflags=NO_WINDOW)
    workload.tune(proc)
    tail: list[str] = []
    out_chunks: list[bytes] = []

    def read_out():
        for chunk in iter(lambda: proc.stdout.read(65536), b""):
            out_chunks.append(chunk)

    t = threading.Thread(target=read_out, daemon=True) if capture else None
    if t:
        t.start()
    timer = threading.Timer(timeout, proc.kill)
    timer.start()
    try:
        for raw in proc.stderr:
            line = raw.decode("utf-8", "replace").strip()
            if cancelled and cancelled():
                proc.kill()
                break
            if line.startswith("out_time_us=") and on_progress and duration:
                try:
                    on_progress(min(1.0, int(line.split("=", 1)[1]) / 1e6 / duration))
                except ValueError:
                    pass
            elif "=" not in line or line.startswith(("[", "Error", "error")):
                tail = (tail + [line])[-15:]
        proc.wait()
    finally:
        timer.cancel()
    if t:
        t.join()
    if cancelled and cancelled():
        raise FFmpegError("cancelled")
    if proc.returncode != 0:
        raise FFmpegError("\n".join(l for l in tail if l)[-600:] or f"ffmpeg exited with {proc.returncode}")
    return b"".join(out_chunks)


def run_capture_stderr(args: list[str], timeout: float = 3600) -> str:
    """For analysis filters (silencedetect) that print results to the log."""
    proc = subprocess.Popen([_bin("ffmpeg"), "-hide_banner", "-nostdin", *args], stdout=subprocess.DEVNULL,
                            stderr=subprocess.PIPE, creationflags=NO_WINDOW)
    workload.tune(proc)
    try:
        _, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        proc.kill()
        raise FFmpegError("ffmpeg took too long")
    if proc.returncode != 0:
        raise FFmpegError(err.decode("utf-8", "replace")[-600:])
    return err.decode("utf-8", "replace")
