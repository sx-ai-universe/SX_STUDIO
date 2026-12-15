"""Speech-to-text with Faster-Whisper (CTranslate2). Reads media files; never modifies them."""
from __future__ import annotations

import glob
import logging
import os
import site
import sys
import threading
import time
from pathlib import Path

from sx_engine.core.jobs import Job, jobs
from sx_engine.models import manager

log = logging.getLogger(__name__)

LANGS = {"auto": None, "bn": "bn", "en": "en"}


def _add_cuda_dll_dirs() -> None:
    """The NVIDIA cuBLAS / cuDNN pip packages put their DLLs in site-packages/nvidia/*/bin."""
    if sys.platform != "win32":
        return
    roots = set(site.getsitepackages()) | {os.path.join(sys.prefix, "Lib", "site-packages")}
    for root in roots:
        for d in glob.glob(os.path.join(root, "nvidia", "*", "bin")):
            try:
                os.add_dll_directory(d)
                os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")
            except OSError:
                pass


_add_cuda_dll_dirs()

_lock = threading.Lock()  # one model in memory at a time (VRAM)
_loaded: dict = {"key": None, "model": None}


def _load(model_id: str, device: str, compute_type: str):
    from faster_whisper import WhisperModel

    key = (model_id, device, compute_type)
    if _loaded["key"] == key:
        return _loaded["model"]
    unload()
    path = manager.installed_path(model_id)
    if path is None:
        raise RuntimeError(f"Model {model_id} is not installed. Install it in the AI Model Manager.")
    t = time.time()
    model = WhisperModel(str(path), device=device, compute_type=compute_type,
                         cpu_threads=max(1, (os.cpu_count() or 2) // 2))
    log.info("Loaded %s on %s/%s in %.1fs", model_id, device, compute_type, time.time() - t)
    _loaded.update(key=key, model=model)
    return model


def unload() -> None:
    if _loaded["model"] is not None:
        _loaded.update(key=None, model=None)
        import gc
        gc.collect()


def loaded() -> dict | None:
    k = _loaded["key"]
    return {"model_id": k[0], "device": k[1], "compute_type": k[2]} if k else None


def pick_model(rec: dict) -> tuple[str, str, str]:
    """Model from the performance recommendation, falling back to whatever Whisper model is installed."""
    t = rec["transcription"]
    wanted = f"whisper-{t['model']}"
    if manager.is_installed(wanted):
        return wanted, t["device"], t["compute_type"]
    order = ["whisper-large-v3-turbo", "whisper-large-v3", "whisper-medium", "whisper-small", "whisper-tiny"]
    for mid in order:
        if manager.is_installed(mid):
            return mid, t["device"], t["compute_type"]
    raise RuntimeError("No Whisper model is installed. Install one in the AI Model Manager.")


def _transcribe(job: Job, path: Path, model_id: str, device: str, compute_type: str, language: str | None) -> dict:
    with _lock:
        job.update(0.0, f"Loading {model_id} on {device.upper()}…")
        try:
            model = _load(model_id, device, compute_type)
        except Exception as e:
            if device != "cuda":
                raise
            log.warning("GPU load failed (%s); falling back to CPU", e)
            device, compute_type = "cpu", "int8"
            model = _load(model_id, device, compute_type)
        t0 = time.time()
        segments, info = model.transcribe(str(path), language=language, word_timestamps=True, vad_filter=True,
                                          beam_size=5, condition_on_previous_text=False)
        out = []
        for seg in segments:  # generator: decoding happens while we iterate
            job.check_cancel()
            out.append({"start": round(float(seg.start), 3), "end": round(float(seg.end), 3), "text": seg.text.strip(),
                        "words": [{"start": round(float(w.start), 3), "end": round(float(w.end), 3), "word": w.word,
                                   "probability": round(float(w.probability), 3)} for w in (seg.words or [])]})
            if info.duration:
                job.update(seg.end / info.duration, f"Transcribing… {seg.end:.0f}s / {info.duration:.0f}s")
        took = time.time() - t0
    return {"file": str(path), "model_id": model_id, "device": device, "compute_type": compute_type,
            "language": info.language, "language_probability": round(float(info.language_probability), 3),
            "duration": round(float(info.duration), 2), "processing_seconds": round(took, 2),
            "speed_x": round(info.duration / took, 1) if took else None, "segments": out,
            "text": " ".join(s["text"] for s in out)}


def start_transcribe(path: str, rec: dict, model_id: str | None = None, language: str = "auto") -> Job:
    p = Path(path)
    if not p.is_file():
        raise FileNotFoundError(f"File not found: {path}")
    if language not in LANGS:
        raise ValueError("language must be auto, bn or en")
    if model_id:
        if not manager.is_installed(model_id) or manager.spec(model_id)["kind"] != "asr":
            raise RuntimeError(f"{model_id} is not an installed Whisper model.")
        t = rec["transcription"]
        mid, device, ct = model_id, t["device"], t["compute_type"]
    else:
        mid, device, ct = pick_model(rec)
    return jobs.submit("transcribe", f"Transcribe {p.name}",
                       lambda j: _transcribe(j, p, mid, device, ct, LANGS[language]), target=str(p))
