"""Smart CPU / GPU workload control: how hard SX Studio may push this PC, measured live.

- Each performance mode gives a CPU share (how many logical processors FFmpeg, Whisper and the AI server may
  use) and a process priority. Below-normal priority keeps Windows, the browser and Premiere responsive.
- GPU work (NVENC/NVDEC video, Whisper on CUDA, the AI model) is used only where it passed a real test on this
  PC; the batch size follows the free VRAM, and on "out of memory" the work retries smaller, then on the CPU.
- A watchdog reads the GPU temperature (NVIDIA driver) and the CPU temperature when a real sensor is readable
  (LibreHardwareMonitor / OpenHardwareMonitor running; Windows itself does not report CPU core temperature).
  Warm: a warning. Hot: new FFmpeg runs get half the processors and long jobs pause between pieces until the
  hardware cools down (at most a minute at a time), so a job never fails because of heat.
Nothing here touches media or project files.
"""
from __future__ import annotations

import logging
import subprocess
import sys
import threading
import time
from typing import Any

import psutil

from sx_engine.core import user_settings

log = logging.getLogger(__name__)

try:
    import pynvml

    pynvml.nvmlInit()
    _NVML = True
except Exception:
    _NVML = False

THREADS = psutil.cpu_count(logical=True) or 4
CORES = psutil.cpu_count(logical=False) or max(1, THREADS // 2)

# Share of logical processors and priority per mode. Never 100%: two stay free for Windows even at full speed.
PROFILES: dict[str, dict[str, Any]] = {
    "performance":  {"cpu_share": 1.0, "priority": "normal", "whisper_batch": 16, "llm_parallel": 4},
    "balanced":     {"cpu_share": 0.7, "priority": "below_normal", "whisper_batch": 16, "llm_parallel": 4},
    "quality":      {"cpu_share": 0.7, "priority": "below_normal", "whisper_batch": 8, "llm_parallel": 4},
    "power_saving": {"cpu_share": 0.4, "priority": "below_normal", "whisper_batch": 4, "llm_parallel": 2},
    "cpu":          {"cpu_share": 0.8, "priority": "below_normal", "whisper_batch": 4, "llm_parallel": 2},
}
GPU_WARM, GPU_HOT = 80, 86      # °C; the RTX 3060 slows itself down at about 93 °C
CPU_WARM, CPU_HOT = 88, 95      # °C; Intel 13th gen limit is 100 °C
_PRIORITY = {"normal": psutil.NORMAL_PRIORITY_CLASS if sys.platform == "win32" else 0,
             "below_normal": psutil.BELOW_NORMAL_PRIORITY_CLASS if sys.platform == "win32" else 10}


def mode() -> str:
    m = user_settings.load().get("performance_mode", "balanced")
    return m if m in PROFILES else "balanced"


def profile(m: str | None = None) -> dict[str, Any]:
    """Concrete limits for a mode, adjusted for heat right now."""
    m = m or mode()
    p = dict(PROFILES[m])
    threads = max(2, min(THREADS - 2, round(THREADS * p["cpu_share"]))) if THREADS > 4 else THREADS
    if thermal.state == "hot":
        threads = max(2, threads // 2)
        p["whisper_batch"] = max(1, p["whisper_batch"] // 2)
        p["llm_parallel"] = max(1, p["llm_parallel"] // 2)
    p.update(mode=m, threads=threads, thermal=thermal.state)
    return p


def tune(proc: subprocess.Popen | int, threads: int | None = None) -> None:
    """Apply the mode's processor count and priority to a child process (FFmpeg, llama-server)."""
    p = profile()
    try:
        ps = psutil.Process(proc if isinstance(proc, int) else proc.pid)
        n = threads or p["threads"]
        if n < THREADS:
            ps.cpu_affinity(list(range(n)))  # the first processors are the fast P-cores on Intel 12th-14th gen
        ps.nice(_PRIORITY[p["priority"]])
    except (psutil.Error, OSError, ValueError) as e:  # the process may already have finished
        log.debug("could not tune process: %s", e)


# --- GPU memory -----------------------------------------------------------------------------------------------------
def vram() -> dict[str, int] | None:
    if not _NVML:
        return None
    try:
        m = pynvml.nvmlDeviceGetMemoryInfo(pynvml.nvmlDeviceGetHandleByIndex(0))
        return {"total_mb": m.total // 2**20, "used_mb": m.used // 2**20, "free_mb": m.free // 2**20}
    except Exception:
        return None


def fit_batch(want: int, per_item_mb: int, reserve_mb: int = 1024) -> int:
    """Largest power-of-two batch (<= want) that fits the free VRAM and the user's VRAM budget."""
    v = vram()
    if v is None:
        return want
    budget = v["total_mb"] * user_settings.load().get("vram_budget_percent", 75) / 100
    room = min(v["free_mb"] - reserve_mb, budget - v["used_mb"] + per_item_mb * want)  # our own model is in "used"
    b = want
    while b > 1 and b * per_item_mb > room:
        b //= 2
    return b


def is_oom(e: BaseException) -> bool:
    s = str(e).lower()
    return "out of memory" in s or "cuda_error_out_of_memory" in s or "cublas_status_alloc_failed" in s


# --- temperature watchdog ---------------------------------------------------------------------------------------------
def _gpu_live() -> dict[str, Any] | None:
    if not _NVML:
        return None
    try:
        h = pynvml.nvmlDeviceGetHandleByIndex(0)
        out: dict[str, Any] = {"temperature_c": pynvml.nvmlDeviceGetTemperature(h, pynvml.NVML_TEMPERATURE_GPU)}
        try:
            out["power_w"] = round(pynvml.nvmlDeviceGetPowerUsage(h) / 1000)
            out["power_limit_w"] = round(pynvml.nvmlDeviceGetEnforcedPowerLimit(h) / 1000)
        except Exception:
            pass
        try:
            out["encoder_percent"] = pynvml.nvmlDeviceGetEncoderUtilization(h)[0]
            out["decoder_percent"] = pynvml.nvmlDeviceGetDecoderUtilization(h)[0]
        except Exception:
            pass
        return out
    except Exception:
        return None


def _cpu_temp() -> float | None:
    """CPU package temperature from LibreHardwareMonitor / OpenHardwareMonitor when one is running, else None."""
    if sys.platform != "win32":
        try:
            t = psutil.sensors_temperatures()
            vals = [x.current for v in t.values() for x in v if x.current]
            return max(vals) if vals else None
        except Exception:
            return None
    for ns in ("root/LibreHardwareMonitor", "root/OpenHardwareMonitor"):
        try:
            r = subprocess.run(["powershell", "-NoProfile", "-Command",
                                f"(Get-CimInstance -Namespace {ns} -ClassName Sensor -ErrorAction Stop | Where-Object "
                                "{ $_.SensorType -eq 'Temperature' -and $_.Name -match 'CPU Package|Core Max' } | "
                                "Measure-Object -Property Value -Maximum).Maximum"],
                               capture_output=True, text=True, timeout=8,
                               creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if r.returncode == 0 and r.stdout.strip():
                return round(float(r.stdout.strip().replace(",", ".")), 1)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            pass
    return None


class Thermal:
    """Polls temperatures in the background (only while the engine runs; ~0% CPU)."""

    def __init__(self) -> None:
        self.state = "ok"            # ok | warm | hot
        self.gpu: dict[str, Any] | None = None
        self.cpu_c: float | None = None
        self.cpu_sensor = False
        self.warnings: list[str] = []
        self._started = False
        self._lock = threading.Lock()

    def start(self) -> None:
        with self._lock:
            if self._started:
                return
            self._started = True
        threading.Thread(target=self._loop, name="sx-thermal", daemon=True).start()

    def _loop(self) -> None:
        n = 0
        while True:
            try:
                self.gpu = _gpu_live()
                if n % 5 == 0:  # CPU sensor via WMI is slower: every 10 s
                    self.cpu_c = _cpu_temp()
                    self.cpu_sensor = self.cpu_c is not None
                self._judge()
            except Exception as e:  # never let the watchdog die
                log.debug("thermal poll failed: %s", e)
            n += 1
            time.sleep(2)

    def _judge(self) -> None:
        g = (self.gpu or {}).get("temperature_c")
        c = self.cpu_c
        warn = []
        hot = (g is not None and g >= GPU_HOT) or (c is not None and c >= CPU_HOT)
        warm = (g is not None and g >= GPU_WARM) or (c is not None and c >= CPU_WARM)
        if g is not None and g >= GPU_WARM:
            warn.append(f"GPU is {g} °C" + (" — slowing SX Studio down until it cools" if g >= GPU_HOT else ""))
        if c is not None and c >= CPU_WARM:
            warn.append(f"CPU is {c:.0f} °C" + (" — slowing SX Studio down until it cools" if c >= CPU_HOT else ""))
        new = "hot" if hot else "warm" if warm else "ok"
        if new != self.state:
            log.warning("Temperature state %s -> %s (%s)", self.state, new, "; ".join(warn) or "normal")
        self.state, self.warnings = new, warn

    def cool_down(self, cancelled=None, say=None, max_wait: float = 60) -> float:
        """Called by long jobs between pieces: while hot, wait (up to max_wait s) for the hardware to cool."""
        t0 = time.time()
        while self.state == "hot" and time.time() - t0 < max_wait:
            if cancelled and cancelled():
                break
            if say:
                say("Cooling down: " + "; ".join(self.warnings))
            time.sleep(2)
        return time.time() - t0


thermal = Thermal()


def live() -> dict[str, Any]:
    p = profile()
    return {"mode": p["mode"], "threads": p["threads"], "threads_total": THREADS, "priority": p["priority"],
            "thermal": thermal.state, "warnings": thermal.warnings, "cpu_temperature_c": thermal.cpu_c,
            "cpu_sensor": thermal.cpu_sensor, "gpu": thermal.gpu, "vram": vram()}


__all__ = ["profile", "tune", "fit_batch", "is_oom", "thermal", "live", "vram", "PROFILES", "mode"]
