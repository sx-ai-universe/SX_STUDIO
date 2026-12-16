"""AI fix for caption lines the speech recognition was not sure of.

A language model alone cannot know what was said, so each line is first listened to again by two speech models
(the Bangla model with a wider search, and Whisper large-v3 which hears English words better). Gemma 3 12B then
writes the line from what was heard: Bangla words in Bangla letters, English words in English letters, nothing
added. The answer is a suggestion; the editor shows it next to the line and the user decides.

Guards: an answer that does not sound like the line (romanised letters compared) is dropped, and so is one that is
much longer or shorter than what was heard.
"""
from __future__ import annotations

import difflib
import logging
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from sx_engine.ai import asr, llm
from sx_engine.captions import polish
from sx_engine.core.jobs import Job
from sx_engine.gpu import workload
from sx_engine.models import manager

log = logging.getLogger(__name__)

SECOND_EAR = "whisper-large-v3"     # better than the Bangla model at English words inside Bangla speech
MIN_ALIKE = 0.5                      # how alike the AI's line must sound to the line or what was heard (0..1)
_BN = re.compile(r"[ঀ-৿]")

SYSTEM = (
    "You correct one line of Bangla speech captions. The speaker mixes Bangla and English. A speech recogniser was "
    "unsure of some words (marked [?]). You also get what two other listens of the same audio heard, and the lines "
    "before and after for context. Write the line as it was most likely spoken: Bangla words in correct Bangla "
    "spelling and Bangla letters; English words, brands, product names and abbreviations in English letters "
    "even when every version shows them in Bangla letters (মাইক্রোফোন -> microphone, ইউএসবি -> USB, ইয়াং এজের -> "
    "young age-এর; Bangla endings stay attached with a hyphen: ভিডিওতে -> video-তে). Choose between the versions you were given, word by word; fix "
    "spelling. Never add words nobody heard, never translate, never summarise, never change the meaning, keep the "
    "word order. If the line is already right, return it unchanged. Answer as JSON {\"text\": \"...\"}."
)
SCHEMA = {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}


def available() -> str | None:
    return polish.available()


def _alike(a: str, b: str) -> float:
    return difflib.SequenceMatcher(None, polish._skel(polish._rom(a)), polish._skel(polish._rom(b))).ratio()


def _trim_neighbours(new: str, before: str, after: str) -> str:
    """A listen can catch a word of the next or previous line at the edge: those words belong there, not here."""
    w, a, b = new.split(), after.split(), before.split()
    for k in range(min(len(w) - 1, len(a)), 0, -1):
        if w[-k:] == a[:k]:
            w = w[:-k]
            break
    for k in range(min(len(w) - 1, len(b)), 0, -1):
        if w[:k] == b[-k:]:
            w = w[k:]
            break
    return " ".join(w)


def _supported(new: str, sources: list[str]) -> bool:
    """Every word of the AI's line was heard by some listen (or is in the line): nothing made up."""
    heard = [w for x in sources for w in x.split()]
    return all(max((_alike(w, h) for h in heard), default=0) >= 0.6 for w in new.split())


def _heard(model, audio, s: float, e: float, language: str | None, prompt: str) -> str:
    import numpy as np

    cs, ce = max(0.0, s - 0.1), min(len(audio) / asr.SR, e + 0.1)
    clip = np.concatenate([np.zeros(asr.SR // 2, dtype=audio.dtype), audio[int(cs * asr.SR):int(ce * asr.SR)]])
    try:
        segs, _ = model.transcribe(clip, language=language, beam_size=5, vad_filter=False,
                                   condition_on_previous_text=False, initial_prompt=prompt[-120:] or None,
                                   max_new_tokens=200)
        return " ".join(x.text.strip() for x in segs).strip()
    except Exception as ex:
        log.warning("listen %.1f-%.1f failed: %s", s, e, ex)
        return ""


def run(job: Job, path, cues: list[dict], wanted: list[int], rec: dict, doubt: dict[int, list[str]]) -> dict:
    """Suggestions [{id, index, old, new}] for the lines at `wanted` (indexes into cues)."""
    from faster_whisper import decode_audio

    runtime_id = available()
    if not runtime_id:
        raise RuntimeError("The caption AI (Gemma 3 12B) is not installed. Install it in the AI Model Manager.")
    wanted = [i for i in wanted if 0 <= i < len(cues) and cues[i]["text"].strip()]
    if not wanted:
        return {"suggestions": [], "checked": 0}
    t = rec["transcription"]
    device, ct = t["device"], t["compute_type"]
    t0 = time.time()
    job.update(0.02, "Reading the audio…")
    audio = decode_audio(str(path), sampling_rate=asr.SR)

    heard: dict[int, list[str]] = {i: [] for i in wanted}
    ears = [m for m in (asr.BN_MODEL, SECOND_EAR) if manager.is_installed(m)]
    for n, mid in enumerate(ears):
        with asr._lock:
            job.update(0.05 + 0.4 * n / len(ears), f"Listening again ({mid})…")
            try:
                model = asr._load(mid, device, ct)
            except Exception as e:
                log.warning("could not load %s on %s (%s); using the CPU", mid, device, e)
                model = asr._load(mid, "cpu", "int8")
            for k, i in enumerate(wanted):
                job.check_cancel()
                prev = cues[i - 1]["text"] if i > 0 else ""
                heard[i].append(_heard(model, audio, cues[i]["start"], cues[i]["end"], "bn", prev))
                job.update(0.05 + 0.4 * (n + (k + 1) / len(wanted)) / len(ears),
                           f"Listening again ({mid})… {k + 1}/{len(wanted)}")
            del model  # the language model needs this GPU memory
    log.info("AI fix: listening done in %.1fs", time.time() - t0)
    asr.unload()  # free the GPU for the language model

    job.update(0.5, "Starting the caption AI…")
    st = llm.runtime.status()
    started_here = not (st.get("state") == "running" and st.get("model_id") == polish.MODEL)
    parallel = workload.profile()["llm_parallel"]
    if started_here:
        v = workload.vram()
        on_gpu = runtime_id != "llama-cpu" and (v is None or v["free_mb"] >= 7700 + 400 * parallel)
        if not on_gpu:
            parallel = 2
        llm.runtime.start(polish.MODEL, runtime_id, use_gpu=on_gpu, ctx=2048 * parallel, parallel=parallel)
    log.info("AI fix: caption AI ready at %.1fs", time.time() - t0)
    out: list[dict] = []
    lock, done = threading.Lock(), [0]

    def ask(i: int) -> None:
        if job.cancelled:
            return
        c = cues[i]
        marked = " ".join(f"{w}[?]" if w in doubt.get(i, []) else w for w in c["text"].split())
        user = (f"Line before: {cues[i - 1]['text'] if i > 0 else '-'}\n"
                f"Line: {marked}\n"
                + "".join(f"Another listen heard: {h}\n" for h in heard[i] if h)
                + f"Line after: {cues[i + 1]['text'] if i + 1 < len(cues) else '-'}")
        try:
            r = llm.parse_json(llm.runtime.chat([{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}],
                                                json_schema=SCHEMA, max_tokens=300, temperature=0.0, timeout=120))
            new = re.sub(r"\s+", " ", str(r.get("text", "")).replace("[?]", "")).strip()
        except Exception as e:
            log.warning("AI fix for line %d failed: %s", i, e)
            new = ""
        new = _trim_neighbours(new, cues[i - 1]["text"] if i > 0 else "", cues[i + 1]["text"] if i + 1 < len(cues) else "")
        old = c["text"].strip()
        sources = [old] + [h for h in heard[i] if h]
        ok = (new and new != old and _BN.search(new + old) and _supported(new, sources)
              and max(_alike(new, x) for x in sources) >= MIN_ALIKE
              and 0.5 <= len(new) / max(1, max(len(x) for x in sources)) <= 1.6)
        with lock:
            if ok:
                out.append({"id": c.get("id"), "index": i, "old": old, "new": new})
            done[0] += 1
            job.update(0.55 + 0.45 * done[0] / len(wanted), f"AI is checking the lines… {done[0]}/{len(wanted)}")

    try:
        with ThreadPoolExecutor(parallel) as ex:
            list(ex.map(ask, wanted))
    finally:
        if started_here:
            llm.runtime.stop()
    out.sort(key=lambda x: x["index"])
    log.info("AI caption fix: %d lines checked, %d suggestions", len(wanted), len(out))
    return {"suggestions": out, "checked": len(wanted)}
