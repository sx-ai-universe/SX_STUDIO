"""Local LLM runtime.

Backends (both speak the OpenAI-compatible /v1/chat/completions API):
- "llama.cpp": SX Studio starts llama-server.exe (from an installed runtime) with an installed GGUF model,
  bound to 127.0.0.1 with a random port and a random API key. It is tied to the engine with a Windows
  Job Object, so it can never outlive SX Engine.
- "ollama": used only if the user already runs Ollama on this PC.
"""
from __future__ import annotations

import json
import logging
import os
import re
import secrets
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import httpx

from sx_engine.ai import providers
from sx_engine.core.config import settings
from sx_engine.gpu import workload
from sx_engine.models import manager

log = logging.getLogger(__name__)


# ---------- Windows: kill the child when the engine dies ----------
def _kill_on_close_job():
    if sys.platform != "win32":
        return None
    import ctypes
    from ctypes import wintypes

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class IO_COUNTERS(ctypes.Structure):
        _fields_ = [(n, ctypes.c_ulonglong) for n in ("r", "w", "o", "rb", "wb", "ob")]

    class BASIC(ctypes.Structure):
        _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                    ("LimitFlags", wintypes.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                    ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wintypes.DWORD),
                    ("Affinity", ctypes.c_size_t), ("PriorityClass", wintypes.DWORD),
                    ("SchedulingClass", wintypes.DWORD)]

    class EXT(ctypes.Structure):
        _fields_ = [("BasicLimitInformation", BASIC), ("IoInfo", IO_COUNTERS),
                    ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                    ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t)]

    k32.CreateJobObjectW.restype = wintypes.HANDLE
    job = k32.CreateJobObjectW(None, None)
    info = EXT()
    info.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    k32.SetInformationJobObject(wintypes.HANDLE(job), 9, ctypes.byref(info), ctypes.sizeof(info))
    return k32, job


_JOB = _kill_on_close_job()


def _attach(proc: subprocess.Popen) -> None:
    if _JOB:
        import ctypes
        from ctypes import wintypes
        k32, job = _JOB
        k32.AssignProcessToJobObject(wintypes.HANDLE(job), wintypes.HANDLE(int(proc._handle)))


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


THINK = re.compile(r"<think>.*?</think>\s*", re.S)


class LLMRuntime:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self.proc: subprocess.Popen | None = None
        self.backend: str | None = None  # "llama.cpp" | "ollama"
        self.model_id: str | None = None
        self.base_url: str | None = None
        self.api_key: str | None = None
        self.state = "stopped"  # stopped / starting / running / error
        self.error: str | None = None
        self.gpu_layers: int | None = None
        self.log_path = settings.log_dir / "llm-server.log"

    # ---------- lifecycle ----------
    def status(self) -> dict:
        if self.backend == "llama.cpp" and self.proc and self.proc.poll() is not None and self.state == "running":
            self.state, self.error = "error", f"AI server stopped unexpectedly (exit code {self.proc.returncode})."
        return {"state": self.state, "backend": self.backend, "model_id": self.model_id, "error": self.error,
                "gpu_layers": self.gpu_layers}

    def _server_exe(self, runtime_id: str) -> Path:
        d = manager.installed_path(runtime_id)
        if d is None:
            raise RuntimeError("The AI Runtime is not installed. Install it in the AI Model Manager.")
        exe = next(d.rglob("llama-server.exe"), None)
        if exe is None:
            raise RuntimeError("llama-server.exe is missing from the AI Runtime. Use Verify / reinstall.")
        return exe

    def start(self, model_id: str, runtime_id: str, use_gpu: bool, ctx: int = 8192, parallel: int = 1) -> dict:
        with self._lock:
            s = manager.spec(model_id)
            if s is None or s["kind"] != "llm":
                raise ValueError(f"{model_id} is not a language model.")
            model_dir = manager.installed_path(model_id)
            if model_dir is None:
                raise RuntimeError(f"{s['name']} is not installed.")
            gguf = model_dir / s["files"][0]["path"]
            exe = self._server_exe(runtime_id)
            self.stop()
            port, key = _free_port(), secrets.token_urlsafe(24)
            self.gpu_layers = 999 if use_gpu and runtime_id != "llama-cpu" else 0
            args = [str(exe), "-m", str(gguf), "--host", "127.0.0.1", "--port", str(port), "--api-key", key,
                    "-c", str(ctx), "-ngl", str(self.gpu_layers), "--jinja", "--no-webui",
                    "-t", str(min(workload.profile()["threads"], workload.CORES))]
            if parallel > 1:  # several requests at once (caption polish): ctx is shared between the slots
                args += ["-np", str(parallel), "-fa", "on", "-ctk", "q8_0", "-ctv", "q8_0"]  # half-size memory: fits 12 GB
            self.log_path.parent.mkdir(parents=True, exist_ok=True)
            logf = self.log_path.open("w", encoding="utf-8", errors="replace")
            flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
            self.proc = subprocess.Popen(args, stdout=logf, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                         cwd=str(exe.parent), creationflags=flags)
            _attach(self.proc)
            workload.tune(self.proc)
            self.backend, self.model_id, self.api_key = "llama.cpp", model_id, key
            self.base_url = f"http://127.0.0.1:{port}"
            self.state, self.error = "starting", None
        # wait for the model to load (outside the lock so status() stays responsive)
        deadline = time.time() + 180
        while time.time() < deadline:
            if self.proc.poll() is not None:
                tail = self._log_tail()
                self.state, self.error = "error", f"AI server exited (code {self.proc.returncode}). {tail}"
                raise RuntimeError(self.error)
            try:
                r = httpx.get(f"{self.base_url}/health", timeout=2)
                if r.status_code == 200:
                    self.state = "running"
                    log.info("LLM %s running on %s (ngl=%s)", model_id, self.base_url, self.gpu_layers)
                    return self.status()
            except httpx.HTTPError:
                pass
            time.sleep(0.15)
        self.stop()
        self.state, self.error = "error", "AI server did not become ready within 3 minutes."
        raise RuntimeError(self.error)

    def use_ollama(self, model: str) -> dict:
        with self._lock:
            self.stop()
            self.backend, self.model_id, self.base_url, self.api_key = "ollama", model, providers.OLLAMA_URL, "ollama"
            self.state, self.error, self.gpu_layers = "running", None, None
            return self.status()

    def stop(self) -> None:
        with self._lock:
            if self.proc and self.proc.poll() is None:
                self.proc.terminate()
                try:
                    self.proc.wait(10)
                except subprocess.TimeoutExpired:
                    self.proc.kill()
            self.proc = None
            self.backend = self.model_id = self.base_url = self.api_key = None
            self.state, self.gpu_layers = "stopped", None

    def _log_tail(self, n: int = 400) -> str:
        try:
            return self.log_path.read_text(encoding="utf-8", errors="replace")[-n:].strip()
        except OSError:
            return ""

    # ---------- inference ----------
    def chat(self, messages: list[dict], *, json_schema: dict | None = None, max_tokens: int = 700,
             temperature: float = 0.3, timeout: float = 180) -> str:
        if self.state != "running" or not self.base_url:
            raise RuntimeError("No AI model is running. Start one in the AI Model Manager.")
        body: dict = {"model": self.model_id, "messages": messages, "max_tokens": max_tokens,
                      "temperature": temperature, "stream": False}
        if self.backend == "llama.cpp":
            body["chat_template_kwargs"] = {"enable_thinking": False}  # Qwen3: answer directly
        if json_schema:
            body["response_format"] = {"type": "json_schema",
                                       "json_schema": {"name": "sx_response", "schema": json_schema, "strict": True}}
        r = httpx.post(f"{self.base_url}/v1/chat/completions", json=body, timeout=timeout,
                       headers={"Authorization": f"Bearer {self.api_key}"})
        if r.status_code != 200:
            raise RuntimeError(f"AI server error {r.status_code}: {r.text[:300]}")
        text = r.json()["choices"][0]["message"].get("content") or ""
        return THINK.sub("", text).strip()


runtime = LLMRuntime()


def _free_ram_bytes() -> int:
    try:
        import psutil
        return int(psutil.virtual_memory().available)
    except Exception:  # noqa: BLE001
        return 0


def warm(model_id: str) -> None:
    """Read the model file once in the background so Windows keeps it in its file cache (RAM).
    On a hard disk the first start then takes seconds instead of half a minute. Uses spare RAM only:
    skipped when the file would not fit with 4 GB to spare; Windows frees that cache by itself when
    another program needs the memory. Nothing is loaded on the GPU."""
    def run() -> None:
        try:
            s = manager.spec(model_id)
            d = manager.installed_path(model_id)
            if not s or d is None:
                return
            f = d / s["files"][0]["path"]
            size = f.stat().st_size
            if _free_ram_bytes() < size + 4 * 1024**3:
                log.info("AI warm-up skipped: not enough free RAM for %s", f.name)
                return
            t = time.time()
            with f.open("rb", buffering=0) as fh:
                while fh.read(16 * 1024 * 1024):
                    if runtime.state in ("starting", "running"):
                        break  # the server is reading it now anyway
                    time.sleep(0.002)  # stay gentle on the disk
            log.info("AI model %s warmed in %.1fs", f.name, time.time() - t)
        except OSError as e:
            log.info("AI warm-up skipped: %s", e)
    threading.Thread(target=run, name="llm-warm", daemon=True).start()


def parse_json(text: str) -> dict:
    """Models sometimes wrap JSON in ``` fences; accept that, nothing looser."""
    t = text.strip()
    if t.startswith("```"):
        t = re.sub(r"^```(?:json)?\s*|\s*```$", "", t)
    return json.loads(t)
