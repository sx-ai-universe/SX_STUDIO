"""AI polish for Bangla transcripts: English words back into English, before caption lines are made.

The Bangla Whisper model writes English words in Bangla letters (মাইক্রোফোন). A local language model (Gemma 3 12B,
strong in Bangla and English) gets the transcript's distinct words and names the ones that are English, with their
English spelling. Guards, because a model can guess:
- a change is kept only if the English word SOUNDS like the Bangla letters (abbreviations by their letter names,
  so ইউএসবি = USB, and a made-up model name that sounds different is dropped),
- Bangla words are never changed, nothing is added, dropped or reordered,
- one decision per word, applied everywhere in the video (also with Bangla endings: মাইক্রোফোনটা -> microphone-টা).
Word timings stay. Distinct words go to llama-server's parallel slots, so even a 1-hour video takes about a minute.
"""
from __future__ import annotations

import difflib
import logging
import re
import json
import threading
from concurrent.futures import ThreadPoolExecutor

from sx_engine.ai import llm
from sx_engine.gpu import workload
from sx_engine.core.config import settings
from sx_engine.models import manager

log = logging.getLogger(__name__)

MODEL = "gemma3-12b"
RUNTIMES = ["llama-cuda13", "llama-cuda12", "llama-cpu"]
PARALLEL = 4
WORDS_PER_ASK = 40
MIN_SOUND = 0.55       # how alike the English must sound to the Bangla letters (0..1)

SYSTEM = (
    "A Bangladeshi speaker mixes Bangla and English. A speech recogniser wrote every English word in Bangla letters. "
    "You get distinct words of the transcript and the start of it (for the topic). For EVERY word decide: is it an "
    "English word, brand, product name or abbreviation written in Bangla letters? If yes give its English spelling "
    "with normal capitalisation (মাইক্রোফোন -> microphone, ফিফাইন -> Fifine, ইউএসবি -> USB, আরজিবি -> RGB, "
    "কংগ্রাচুলেশনস -> Congratulations); pick the spelling that fits the topic (বেস plate -> base, চিপ meaning cheap -> "
    "cheap). If it is a Bangla word, including everyday ones like আমি, মানে, কেবল, তো, give an empty string. Never "
    "translate Bangla, never invent a name or number that does not sound the same. Answer with one line per word, "
    "in the given order: the word, then =, then its English spelling or nothing (e.g. মাইক্রোফোন=microphone, আমি=). "
    "No other text."
)

# everyday Bangla words that sound like an English word: never "translated"
KEEP_BANGLA = {"আমি", "মানে", "কেবল", "তো", "যে", "সে", "না", "কি", "কী", "এই", "ওই", "তার", "বেশি", "সব", "আর", "হল", "হলো",
               "কার", "দেন", "নিন", "বস", "লাগে", "টাকা", "পাস", "বাস"}
_PUNCT = "।,.!?;:\"'()[]{}…-"
_BN = re.compile(r"[ঀ-৿]")
# Bangla endings a speaker puts on an English word: microphone-টা, video-তে
SUFFIXES = sorted({"টা", "টার", "টাকে", "টাও", "টাই", "টি", "টির", "টিকে", "গুলো", "গুলোর", "গুলোকে", "গুলি", "দের",
                   "ের", "এর", "র", "কে", "তে", "য়", "ে", "ও", "ই", "খানা"}, key=len, reverse=True)

# --- does the English sound like the Bangla letters? -------------------------------------------------------------
_V = {"অ": "o", "আ": "a", "ই": "i", "ঈ": "i", "উ": "u", "ঊ": "u", "ঋ": "ri", "এ": "e", "ঐ": "oi", "ও": "o", "ঔ": "ou",
      "া": "a", "ি": "i", "ী": "i", "ু": "u", "ূ": "u", "ৃ": "ri", "ে": "e", "ৈ": "oi", "ো": "o", "ৌ": "ou",
      "ং": "ng", "ঁ": "", "ঃ": "h"}
_C = {"ক": "k", "খ": "k", "গ": "g", "ঘ": "g", "ঙ": "ng", "চ": "ch", "ছ": "ch", "জ": "j", "ঝ": "j", "ঞ": "n", "ট": "t",
      "ঠ": "t", "ড": "d", "ঢ": "d", "ণ": "n", "ত": "t", "থ": "t", "দ": "d", "ধ": "d", "ন": "n", "প": "p", "ফ": "f",
      "ব": "b", "ভ": "v", "ম": "m", "য": "j", "র": "r", "ল": "l", "শ": "s", "ষ": "s", "স": "s", "হ": "h", "ড়": "r",
      "ঢ়": "r", "য়": "y", "ৎ": "t", "০": "0", "১": "1", "২": "2", "৩": "3", "৪": "4", "৫": "5", "৬": "6", "৭": "7",
      "৮": "8", "৯": "9"}
_LETTER = {"A": "এ", "B": "বি", "C": "সি", "D": "ডি", "E": "ই", "F": "এফ", "G": "জি", "H": "এইচ", "I": "আই", "J": "জে",
           "K": "কে", "L": "এল", "M": "এম", "N": "এন", "O": "ও", "P": "পি", "Q": "কিউ", "R": "আর", "S": "এস", "T": "টি",
           "U": "ইউ", "V": "ভি", "W": "ডাব্লিউ", "X": "এক্স", "Y": "ওয়াই", "Z": "জেড", "0": "জিরো", "1": "ওয়ান",
           "2": "টু", "3": "থ্রি", "4": "ফোর", "5": "ফাইভ", "6": "সিক্স", "7": "সেভেন", "8": "এইট", "9": "নাইন"}


def _rom(s: str) -> str:
    return "".join(_C.get(ch) or _V.get(ch) or (ch.lower() if ch.isascii() else "") for ch in s)


def _skel(s: str) -> str:
    s = s.lower()
    for a, b in (("ph", "f"), ("ck", "k"), ("ch", "c"), ("c", "k"), ("q", "k"), ("x", "ks"), ("w", "o"), ("v", "b"),
                 ("z", "j"), ("y", "i")):
        s = s.replace(a, b)
    return re.sub(r"[^a-z0-9]", "", s)


def sounds_alike(bn: str, en: str) -> float:
    """0..1: how alike the English sounds to the Bangla letters. Abbreviations are also read letter by letter."""
    a = _skel(_rom(bn))
    best = difflib.SequenceMatcher(None, a, _skel(en)).ratio()
    if re.fullmatch(r"[A-Z0-9]{2,6}", en):  # USB = ইউএসবি
        spelled = _skel(_rom("".join(_LETTER.get(ch, ch) for ch in en)))
        best = max(best, difflib.SequenceMatcher(None, a, spelled).ratio())
    return best


# --- applying a glossary -------------------------------------------------------------------------------------------
def _key(w: str) -> str:
    return w.strip().strip(_PUNCT)


def _english_for(core: str, glossary: dict[str, str]) -> str | None:
    if core in glossary:
        return glossary[core]
    for suf in SUFFIXES:
        if core.endswith(suf) and core[: -len(suf)] in glossary:
            shown = "এ" + suf[1:] if suf.startswith("ে") else suf  # microphone-এর, computer-এ (not -ের, -ে)
            return f"{glossary[core[:-len(suf)]]}-{shown}"
    return None


def apply_glossary(segments: list[dict], glossary: dict[str, str]) -> tuple[list[dict], list[dict]]:
    """Every word found in the glossary becomes its English spelling (punctuation and timing kept)."""
    out, report = [], []
    for seg in segments:
        words, changes = [], []
        for w in seg.get("words") or []:
            raw = w["word"]
            core = _key(raw)
            en = _english_for(core, glossary) if core and _BN.search(core) else None
            if en is None:
                words.append(w)
                continue
            i = raw.find(core)
            words.append({**w, "word": raw[:i] + en + raw[i + len(core):]})
            changes.append((core, en))
        if changes:
            seg = {**seg, "words": words, "text": "".join(x["word"] for x in words).strip()}
            report.append({"start": seg["start"], "changes": changes})
        out.append(seg)
    return out, report


def available() -> str | None:
    """The runtime to use when the polish model and a runtime are installed, else None."""
    if not manager.is_installed(MODEL):
        return None
    return next((r for r in RUNTIMES if manager.is_installed(r)), None)


def _ask(words: list[str], topic: str) -> dict[str, str]:
    user = f"Start of the transcript: {topic}\n\nWords:\n" + "\n".join(words)
    try:
        # plain "word=english" lines, not a JSON schema: the schema's grammar made the answers 3.4x slower
        text = llm.runtime.chat([{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}],
                                max_tokens=1400, temperature=0.0, timeout=300)
        out = {"words": [{"bn": ln.split("=", 1)[0].strip().lstrip("-*•0123456789. "), "en": ln.split("=", 1)[1].strip()}
                         for ln in text.splitlines() if "=" in ln]}
    except Exception as e:  # one bad answer must not stop the captions
        log.warning("polish batch failed: %s", e)
        return {}
    asked = set(words)
    found = {}
    for item in out.get("words", []):
        bn, en = _key(item.get("bn", "")), item.get("en", "").strip().strip(_PUNCT)
        if bn not in asked or not en or _BN.search(en) or len(en.split()) > 2 or bn in KEEP_BANGLA or len(_rom(bn)) < 3:
            continue
        # the model often gives the bare English for an inflected word (মাইক্রোফোনটা -> microphone): keep the ending
        stem = next((bn[:-len(x)] for x in SUFFIXES if bn.endswith(x) and len(bn) > len(x) + 1
                     and sounds_alike(bn[:-len(x)], en) > sounds_alike(bn, en)), None)
        key = stem or bn
        if sounds_alike(key, en) >= MIN_SOUND:
            found[key] = en
    return found


def _memory_path():
    return settings.data_dir / "english_words.json"


def _load_memory() -> dict[str, str]:
    """Words decided before ("" = Bangla). Kept between videos, so each word is asked only once, ever."""
    try:
        return json.loads(_memory_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _save_memory(m: dict[str, str]) -> None:
    try:
        _memory_path().write_text(json.dumps(m, ensure_ascii=False, indent=0), encoding="utf-8")
    except OSError as e:
        log.warning("could not save english_words.json: %s", e)


def polish(segments: list[dict], progress=None, cancelled=None) -> tuple[list[dict], list[dict]]:
    """Segments with English words in English, plus a report [{start, changes:[(bangla, english)]}].

    Words decided in earlier videos are applied straight away; only new words are asked (the AI starts only then)."""
    counts: dict[str, int] = {}
    for s in segments:
        for w in s.get("words") or []:
            k = _key(w["word"])
            if k and _BN.search(k):
                counts[k] = counts.get(k, 0) + 1
    memory = _load_memory()
    need = [k for k in sorted(counts, key=lambda k: -counts[k]) if k not in memory and k not in KEEP_BANGLA]
    runtime_id = available()
    if need and runtime_id:
        st = llm.runtime.status()
        started_here = not (st.get("state") == "running" and st.get("model_id") == MODEL)
        parallel = workload.profile()["llm_parallel"]
        if started_here:
            v = workload.vram()
            # the 12B model needs about 7.5 GB of GPU memory plus ~0.4 GB per parallel slot; else run it on the CPU
            on_gpu = runtime_id != "llama-cpu" and (v is None or v["free_mb"] >= 7700 + 400 * parallel)
            if on_gpu and v and parallel >= 4 and v["free_mb"] >= 7700 + 400 * 8:
                parallel = 8  # a 12 GB card with room to spare answers 8 at once (~20% faster than 4)
            if not on_gpu and runtime_id != "llama-cpu":
                log.warning("Not enough free GPU memory for the caption AI; using the CPU (slower)")
                parallel = 2
            try:
                llm.runtime.start(MODEL, runtime_id, use_gpu=on_gpu, ctx=3072 * parallel, parallel=parallel)
            except Exception as e:  # the captions are still made, just without English spelling
                log.warning("Caption AI could not start (%s); captions kept as transcribed", e)
                return apply_glossary(segments, {k: v for k, v in memory.items() if v})
        try:
            topic = " ".join(s["text"] for s in segments)[:600]
            batches = [need[i:i + WORDS_PER_ASK] for i in range(0, len(need), WORDS_PER_ASK)]
            lock, done = threading.Lock(), [0]

            def work(b: list[str]) -> None:
                if cancelled and cancelled():
                    return
                workload.thermal.cool_down(cancelled)
                found = _ask(b, topic)
                with lock:
                    memory.update({w: "" for w in b})
                    memory.update(found)
                    done[0] += 1
                    if progress:
                        progress(done[0] / len(batches))

            with ThreadPoolExecutor(parallel) as ex:
                list(ex.map(work, batches))
            _save_memory(memory)
        finally:
            if started_here:
                llm.runtime.stop()
    glossary = {k: v for k, v in memory.items() if v}
    out, report = apply_glossary(segments, glossary)
    log.info("Caption polish: %d new words asked, %d words to English", len(need), sum(len(r["changes"]) for r in report))
    return out, report


__all__ = ["polish", "apply_glossary", "sounds_alike", "available", "MODEL"]
