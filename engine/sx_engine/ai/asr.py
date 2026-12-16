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
from sx_engine.gpu import workload
from sx_engine.models import manager

log = logging.getLogger(__name__)

LANGS = {"auto": None, "bn": "bn", "en": "en"}


def _add_cuda_dll_dirs() -> None:
    """The NVIDIA cuBLAS / cuDNN pip packages put their DLLs in site-packages/nvidia/*/bin."""
    if sys.platform != "win32":
        return
    roots = set(site.getsitepackages()) | {os.path.join(sys.prefix, "Lib", "site-packages")}
    if getattr(sys, "frozen", False):  # packaged SXEngine.exe keeps the DLLs in its own folder
        roots.add(getattr(sys, "_MEIPASS", os.path.dirname(sys.executable)))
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


PIPELINE = 3         # bump when transcription changes, so cached transcripts are made again
MAX_LENGTH = 880   # CTranslate2 >= 4.9 lets Whisper write max_length/2 tokens: 440 + a 3-token prompt < 448 positions
CLIP_SECONDS = 10.0
CHUNK_SECONDS = 15   # batched decoding: 15 s pieces cut at pauses. 30 s pieces made Bangla repeat itself at the end
BN_MODEL = "whisper-bn-medium"  # Bengali.AI's Bangla fine-tune: far fewer wrong words than large-v3 on Bangla


def speech_clips(audio, sr: int = 16000, max_seconds: float = CLIP_SECONDS) -> list[float]:
    """Speech stretches of at most `max_seconds`, joined at pauses: [start, end, start, end, …] in seconds.

    Whisper works on 30 s windows, but a window holds at most ~440 text tokens and Bangla needs about three a
    letter, so long windows lose the end of their speech. Short clips cut at pauses keep every word."""
    from faster_whisper.vad import VadOptions, get_speech_timestamps

    clips: list[list[float]] = []
    for s in get_speech_timestamps(audio, VadOptions(min_silence_duration_ms=250, speech_pad_ms=150)):
        a, b = s["start"] / sr, s["end"] / sr
        if clips and b - clips[-1][0] <= max_seconds and a - clips[-1][1] < 1.5:
            clips[-1][1] = b
            continue
        while b - a > max_seconds:          # a long stretch with no pause at all
            clips.append([a, a + max_seconds])
            a += max_seconds
        clips.append([a, b])
    return [round(x, 3) for c in clips for x in c]


def _halves_max_length() -> bool:
    import ctranslate2

    major, minor = (int(x) for x in ctranslate2.__version__.split(".")[:2])
    return (major, minor) >= (4, 9)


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
                         cpu_threads=workload.profile()["threads"])
    # CTranslate2 4.9 stops Whisper after half of max_length tokens (224 of 448). Bangla needs about three tokens
    # a letter, so a 30 s window of speech was cut off and whole sentences went missing. 896 gives back the
    # model's real 448-token window (tests/test_asr_tokens.py guards this).
    if _halves_max_length():
        model.max_length = MAX_LENGTH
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


def pick_model(rec: dict, language: str | None = None) -> tuple[str, str, str]:
    """Model from the performance recommendation, falling back to whatever Whisper model is installed.

    Bangla (or not yet known) speech gets large-v3 when it is installed: on Bangla, large-v3-turbo leaves out
    and garbles far more words (measured on a 3-minute Bangla review), and accuracy matters more than speed."""
    t = rec["transcription"]
    if language in (None, "bn") and manager.is_installed(BN_MODEL):
        return BN_MODEL, t["device"], t["compute_type"]
    if language in (None, "bn") and t["device"] == "cuda" and manager.is_installed("whisper-large-v3"):
        return "whisper-large-v3", t["device"], t["compute_type"]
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
        from faster_whisper import decode_audio

        job.update(0.0, "Finding speech…")
        audio = decode_audio(str(path), sampling_rate=16000)
        from faster_whisper import BatchedInferencePipeline

        if (manager.spec(model_id) or {}).get("language") == "bn":
            language = "bn"  # a Bangla-only model: never let it guess another language
        # Batched: several 15 s pieces decoded at once on the GPU, about 20x faster than real time on an RTX 3060
        # (a 1-hour video in about 3 minutes) and no lost or repeated words at piece ends.
        job.update(0.0, "Transcribing…")
        want = workload.profile()["whisper_batch"]
        # about 250 MB of GPU memory per 15 s piece in a batch; fewer pieces at once when VRAM is short
        batch = workload.fit_batch(want, per_item_mb=250) if device == "cuda" else min(want, 4)
        while True:
            try:
                segments, info = BatchedInferencePipeline(model).transcribe(
                    audio, language=language, word_timestamps=True, beam_size=5, condition_on_previous_text=False,
                    batch_size=batch, chunk_length=CHUNK_SECONDS)
                out = _collect(job, segments, info)
                break
            except Exception as e:
                if not (device == "cuda" and workload.is_oom(e)):
                    raise
                if batch > 1:  # GPU memory full: same work in smaller batches
                    batch //= 2
                    log.warning("GPU memory full; retrying with batch %d", batch)
                else:          # still full: finish on the CPU and system RAM
                    log.warning("GPU memory full even at batch 1; transcribing on the CPU")
                    device, compute_type = "cpu", "int8"
                    model = _load(model_id, device, compute_type)
                    batch = 4
                job.update(0.0, f"GPU memory was full; continuing with smaller batches ({device.upper()})…")
        took = time.time() - t0
    return {"file": str(path), "model_id": model_id, "device": device, "compute_type": compute_type,
            "language": info.language, "language_probability": round(float(info.language_probability), 3),
            "duration": round(float(info.duration), 2), "processing_seconds": round(took, 2),
            "speed_x": round(info.duration / took, 1) if took else None, "segments": out, "batch_size": batch,
            "text": " ".join(s["text"] for s in out)}


def _collect(job: Job, segments, info) -> list[dict]:
    out = []
    for seg in segments:  # generator: decoding happens while we iterate
        job.check_cancel()
        workload.thermal.cool_down(job._cancel.is_set,
                                   lambda m: job.update(seg.end / (info.duration or 1), m))
        out.append({"start": round(float(seg.start), 3), "end": round(float(seg.end), 3), "text": seg.text.strip(),
                    "words": [{"start": round(float(w.start), 3), "end": round(float(w.end), 3), "word": w.word,
                               "probability": round(float(w.probability), 3)} for w in (seg.words or [])]})
        if info.duration:
            job.update(seg.end / info.duration, f"Transcribing… {seg.end:.0f}s / {info.duration:.0f}s")
    return out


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
        mid, device, ct = pick_model(rec, LANGS[language])
    return jobs.submit("transcribe", f"Transcribe {p.name}",
                       lambda j: _transcribe(j, p, mid, device, ct, LANGS[language]), target=str(p))
