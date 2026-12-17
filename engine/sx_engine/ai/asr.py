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
    if getattr(sys, "frozen", False):  # packaged SXEngine.exe (older builds kept the DLLs in its own folder)
        roots.add(getattr(sys, "_MEIPASS", os.path.dirname(sys.executable)))
    roots.add(str(manager.model_dir(GPU_PACK)))  # "GPU speed-up for captions", downloaded in the AI Model Manager
    for root in roots:
        for d in glob.glob(os.path.join(root, "nvidia", "*", "bin")):
            try:
                os.add_dll_directory(d)
                os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")
            except OSError:
                pass


def cuda_ready() -> bool:
    """The NVIDIA DLLs Whisper needs on the GPU can be found (picks up a GPU speed-up installed since start)."""
    if sys.platform != "win32":
        return True
    _add_cuda_dll_dirs()
    return any(os.path.exists(os.path.join(d, "cublas64_12.dll")) and
               any(os.path.exists(os.path.join(e, "cudnn64_9.dll")) for e in os.environ.get("PATH", "").split(os.pathsep))
               for d in os.environ.get("PATH", "").split(os.pathsep))


GPU_PACK = "whisper-gpu"
_add_cuda_dll_dirs()

_lock = threading.Lock()  # one model in memory at a time (VRAM)
_loaded: dict = {"key": None, "model": None}


PIPELINE = 6  # bump when transcription output changes: old cached transcripts are not reused
SR = 16000
LEAD = 1           # seconds of silence put before the audio
HOLE_MIN = 0.6     # speech this long with no words gets a second listen
LONG_WORD = 1.2    # a "word" longer than this is the model jumping over speech
LONG_EDGE = 0.4    # of such a word only this much at each end is taken as real
MAX_LENGTH = 880   # CTranslate2 >= 4.9 lets Whisper write max_length/2 tokens: 440 + a 3-token prompt < 448 positions
CLIP_SECONDS = 10.0
CHUNK_SECONDS = 15   # batched decoding: 15 s pieces cut at pauses. 30 s pieces made Bangla repeat itself at the end
EN_MODEL = "whisper-en-distil"  # distil-large-v3.5: English only, never writes another script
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
    if device == "cuda" and not cuda_ready():
        raise RuntimeError("GPU speed-up for captions is not installed (AI Model Manager)")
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
    if language == "en" and manager.is_installed(EN_MODEL):
        return EN_MODEL, t["device"], t["compute_type"]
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


def _transcribe(job: Job, path: Path, model_id: str, device: str, compute_type: str, language: str | None,
                fast: bool = False) -> dict:
    """fast: one guess per piece instead of five (about 25% quicker, a few more wrong words)."""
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
        import numpy as np

        # One second of silence in front: without it Whisper drops the very first words ("Assalamu alaikum").
        padded = np.concatenate([np.zeros(LEAD * SR, dtype=audio.dtype), audio])

        only = (manager.spec(model_id) or {}).get("language")
        if only:
            language = only  # a one-language model: never let it guess another language
        # Batched: several 15 s pieces decoded at once on the GPU, about 20x faster than real time on an RTX 3060
        # (a 1-hour video in about 3 minutes) and no lost or repeated words at piece ends.
        job.update(0.0, "Transcribing…")
        want = workload.profile()["whisper_batch"]
        # about 250 MB of GPU memory per 15 s piece in a batch; fewer pieces at once when VRAM is short
        batch = workload.fit_batch(want, per_item_mb=250) if device == "cuda" else min(want, 4)
        while True:
            try:
                segments, info = BatchedInferencePipeline(model).transcribe(
                    padded, language=language, word_timestamps=True, beam_size=1 if fast else 5, condition_on_previous_text=False,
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
        out = _fill_holes(job, model, audio, drop_squeezed(out), language, batch)
        took = time.time() - t0
    duration = len(audio) / SR
    return {"file": str(path), "model_id": model_id, "device": device, "compute_type": compute_type,
            "language": info.language, "language_probability": round(float(info.language_probability), 3),
            "duration": round(duration, 2), "processing_seconds": round(took, 2),
            "speed_x": round(duration / took, 1) if took else None, "segments": out, "batch_size": batch,
            "text": " ".join(s["text"] for s in out)}


def _t(x: float) -> float:
    return round(max(0.0, float(x) - LEAD), 3)


def _collect(job: Job, segments, info) -> list[dict]:
    out = []
    total = (info.duration or LEAD + 1) - LEAD
    for seg in segments:  # generator: decoding happens while we iterate
        job.check_cancel()
        workload.thermal.cool_down(job._cancel.is_set, lambda m: job.update(0.9 * _t(seg.end) / total, m))
        out.append({"start": _t(seg.start), "end": _t(seg.end), "text": seg.text.strip(),
                    "words": [{"start": _t(w.start), "end": _t(w.end), "word": w.word,
                               "probability": round(float(w.probability), 3)} for w in (seg.words or [])]})
        job.update(0.9 * _t(seg.end) / total, f"Transcribing… {_t(seg.end):.0f}s / {total:.0f}s")
    return out


def find_holes(speech: list[tuple[float, float]], words: list[tuple[float, float]], min_len: float = HOLE_MIN) -> list[tuple[float, float]]:
    """Stretches inside detected speech where no word was written (the model skipped them)."""
    holes = []
    # A word stretched over several seconds hides skipped speech (the model jumped over it): only its ends count
    ws = sorted(x for a, b in words for x in (((a, a + LONG_EDGE), (b - LONG_EDGE, b)) if b - a > LONG_WORD else ((a, b),)))
    for s, e in speech:
        cur = s
        for a, b in ws:
            if b <= cur or a >= e:
                continue
            if a - cur >= min_len:
                holes.append((round(cur, 2), round(a, 2)))
            cur = max(cur, b)
        if e - cur >= min_len:
            holes.append((round(cur, 2), round(e, 2)))
    return holes


def drop_squeezed(out: list[dict], run: int = 4, tiny: float = 0.04) -> list[dict]:
    """Words the model wrote with almost no time each (4+ in a row): it lost the timing of that stretch, and the
    same words are heard again at their real time by the second listen. Kept, they would show twice."""
    res = []
    for seg in out:
        ws, keep, i = seg["words"], [], 0
        while i < len(ws):
            j = i
            while j < len(ws) and ws[j]["end"] - ws[j]["start"] <= tiny:
                j += 1
            if j - i >= run:
                i = j
                continue
            keep.extend(ws[i:max(j, i + 1)])
            i = max(j, i + 1)
        if len(keep) == len(ws):
            res.append(seg)
        elif keep:
            res.append({**seg, "start": keep[0]["start"], "end": keep[-1]["end"], "words": keep,
                        "text": "".join(w["word"] for w in keep).strip()})
    return res


def _fill_holes(job: Job, model, audio, out: list[dict], language: str | None, batch: int = 8) -> list[dict]:
    """Second listen: where someone is speaking but the fast pass wrote nothing (or stretched one word over it),
    listen to that stretch again on its own. A gap inside a line re-transcribes the whole line (the fast pass's
    timings there are wrong, so patching would scramble the word order); a gap between lines becomes a new line.
    A new version replaces the old one only when it has more to say, so a second listen never loses words."""
    from faster_whisper.vad import VadOptions, get_speech_timestamps

    job.update(0.9, "Checking for missed words…")
    speech = [(r["start"] / SR, r["end"] / SR) for r in
              get_speech_timestamps(audio, VadOptions(min_silence_duration_ms=300, speech_pad_ms=100))]
    holes = find_holes(speech, [(w["start"], w["end"]) for s in out for w in s["words"]])
    redo: dict[int, list[tuple[float, float]]] = {}
    gaps: list[tuple[float, float]] = []
    for s, e in holes:
        k = next((n for n, x in enumerate(out) if x["start"] <= s < x["end"]), None)
        if k is None:
            gaps.append((s, e))
        else:
            redo.setdefault(k, []).append((s, e))
    work = [("line", k, out[k]["start"], out[k]["end"]) for k in redo] + [("gap", None, s, e) for s, e in gaps]
    # every piece to listen to: a line with a gap in short parts (before the gap, the gap, after it: a long piece
    # makes Whisper skip the same words again); a gap on its own. All are heard in ONE batched pass on the GPU.
    parts: list[list[tuple[float, float]]] = []
    for kind, k, s, e in work:
        cuts = [s] + [t for h in redo[k] for t in h] + [e] if kind == "line" else [s, e]
        parts.append([(a, b) for a, b in zip(cuts, cuts[1:]) if b - a >= 0.3])
    job.update(0.92, f"Listening again where words were missed ({len(work)} places)…")
    heard = _listen_many(model, audio, [p for ps in parts for p in ps], language, batch)
    added, replaced, n = [], 0, 0
    for (kind, k, s, e), ps in zip(work, parts):
        words: list[dict] = []
        for _ in ps:
            for w in heard[n]:
                if words and w["word"].strip() == words[-1]["word"].strip() and w["start"] - words[-1]["end"] < 0.4:
                    continue  # the same word heard at the seam of two pieces
                if not words or w["start"] >= words[-1]["start"]:
                    words.append(w)
            n += 1
        if not words:
            continue
        text = "".join(w["word"] for w in words).strip()
        if kind == "gap":
            added.append({"start": words[0]["start"], "end": words[-1]["end"], "text": text, "words": words,
                          "filled": True})
        elif len(text) > len(out[k]["text"]) * 1.05:
            out[k] = {**out[k], "words": words, "text": text, "filled": True}
            replaced += 1
    if work:
        log.info("Second listen: %d lines listened to again (%d improved), %d new lines", len(redo), replaced, len(added))
    return sorted(out + added, key=lambda x: x["start"])


def _listen_many(model, audio, pieces: list[tuple[float, float]], language: str | None, batch: int) -> list[list[dict]]:
    """Words heard in each (start, end) piece, all pieces in one batched pass. Each piece gets a second of audio
    around it for context and half a second of silence in front; they are laid one after another (silence between)
    so every word can be traced back to its piece."""
    import numpy as np
    from faster_whisper import BatchedInferencePipeline

    if not pieces:
        return []
    lead = np.zeros(SR // 2, dtype=audio.dtype)
    chunks, clips, where = [], [], []
    at = 0
    for a, b in pieces:
        b = min(b, a + 26.0)  # one clip must fit Whisper's 30 s window
        cs, ce = max(0.0, a - 1.0), min(len(audio) / SR, b + 1.0)
        x = np.concatenate([lead, audio[int(cs * SR):int(ce * SR)], lead])
        clips.append({"start": at / SR, "end": (at + len(x)) / SR})
        where.append((at / SR, (at + len(x)) / SR, cs, a, b))
        chunks.append(x)
        at += len(x)
    out: list[list[dict]] = [[] for _ in pieces]
    try:
        segs, _ = BatchedInferencePipeline(model).transcribe(
            np.concatenate(chunks), language=language, clip_timestamps=clips, batch_size=max(1, batch),
            beam_size=5, condition_on_previous_text=False, word_timestamps=True, chunk_length=30)
        for seg in segs:
            for w in seg.words or []:
                i = next((k for k, (s0, s1, *_) in enumerate(where) if s0 <= w.start < s1), None)
                if i is None:
                    continue
                s0, _, cs, a, b = where[i]
                t0, t1 = w.start - s0 - 0.5 + cs, w.end - s0 - 0.5 + cs
                if a - 0.15 <= t0 < b and w.probability >= 0.2 and w.word.strip():
                    out[i].append({"start": round(max(t0, a - 0.15), 3), "end": round(min(t1, b + 0.3), 3),
                                   "word": w.word, "probability": round(float(w.probability), 3)})
    except Exception as ex:  # a failed second listen never costs the captions already made
        log.warning("second listen failed: %s", ex)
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
