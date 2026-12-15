"""Bangla spelling fixes for speech recognition output.

Whisper writes Bangla by sound ("মাইক্রফন", "বন্দুরা", "জখন"). This fixes the misspellings it makes again and
again, plus the user's own fixes (remembered when they correct a word). Rules only ever replace a word that is
not a real Bangla word with its standard spelling (প্রমিত বানান), so correct text is never changed. A word that
is both a real word and a common mistake (পাপ / পপ) is fixed only where the next word makes it certain.

Word timings stay with their word: when a fix makes one word into two ("আশকরি" → "আশা করি") its time is shared.
"""
from __future__ import annotations

import json
import re
import threading
from pathlib import Path

from sx_engine.core.config import settings

# Wrong word stem → standard spelling. The stem also matches with a common ending: মাইক্রফনটা → মাইক্রোফোনটা.
STEMS: dict[str, str] = {}


def _add(right: str, *wrong: str) -> None:
    for w in wrong:
        STEMS[w] = right


_add("মাইক্রোফোন", "মাইক্রফন", "মাইক্রফোন", "মাইক্রোফন", "মাইক্রমন", "মাইক্রফোন্", "মাইক্রোফন্", "মাইক্রফন্", "মাইক্ডে")
_add("বন্ধুরা", "বন্দুরা", "বন্দুরাে")
_add("বন্ধু", "বন্দু")
_add("আজকে", "আছকে", "আশকে")
_add("আজকের", "আছকের")
_add("রিভিউ", "রেভিয়", "রিভিয়", "রেভিউ", "রিভিয়ু")
_add("ব্র্যান্ড", "ব্রেন্ড", "ব্রান্ড", "ব্রেনড")
_add("কন্ডেন্সার", "কন্ডেন্সের", "কন্ডেন্সর")
_add("কোয়ালিটি", "ক্যালিটি", "কোযালিটি", "ক্ভালিটি", "কোলেটি", "কোয়ালেটি", "ক্যোয়ালিটি", "কুয়ালিটি")
_add("বিষয়", "বিশয়", "বিশয", "বিশায়", "বিশাই", "বিসয়")
_add("জিনিস", "জিনিশ", "জিনেশ", "জিনিষ", "জিনেস")
_add("ব্যবহার", "ব্যাভার", "বেভার", "ব্যাবহার", "ব্যভার")
_add("প্র্যাকটিক্যাল", "প্রেক্টিকল", "প্রাক্টিকল", "প্রেক্টিকাল", "প্রাক্টিকাল", "প্র্যাক্টিকল")
_add("সুবিধা", "সুবিদা", "শুবিধা", "শুবিদা")
_add("গেমিং", "গেমিংগ")
_add("স্ট্রিমিং", "স্ট্রিমিংগ", "স্টিমিং")
_add("অডিও", "আডিও", "আডেয়", "অডেও", "আডেও", "অডিয়")
_add("ভিডিও", "ভিডিয়", "ভিডেয়", "ভিডিয", "ভিডিয়ো")
_add("সুন্দর", "শুন্দর", "সুন্দোর", "শুন্দোর")
_add("ভালো", "বালো", "ফালো", "ভাললো")
_add("কারণ", "কারন")
_add("পছন্দ", "পছন্দো", "পছন্দু")
_add("মন্দ", "মন্দো")
_add("নতুন", "নতন", "নোতুন", "নোতন")
_add("লাইভ", "লাইপ", "লাইব")
_add("রেকর্ড", "রেকড", "রেকাট", "রেকট", "রিকাট", "রেকর্ট")
_add("রেকর্ডিং", "রেকাটিন", "রেকডিং", "রেকাটিং", "রেকর্ডিন", "রেকডিন")
_add("ইন্টারফেয়ার", "ইন্তারফেয়ার", "ইন্টারফেযার")
_add("ফাংশনালিটি", "ফান্কশনালিটি", "ফাংক্ষনালিটি", "ফাংক্ষ্নালিটি", "ফ্যাক্ষ্নালিটি")
_add("কানেক্ট", "কানেট", "কানেক", "কানেক্ত")
_add("কম্পিউটার", "কমপ্যিটুর", "কম্পিটার", "কমপিউটার")
_add("ম্যানুয়াল", "মেনুযাল", "মেনুয়াল", "মেন্যোয়াল", "মেনুয়েল")
_add("ওপেন", "ওপিন")
_add("স্ট্যান্ড", "স্টেন্ড", "স্টেন")
_add("ফিল্টার", "ফিল্টের", "ফিল্টর")
_add("প্লাস্টিক", "পলাস্টিক", "প্লাস্টিকের্")
_add("বাটন", "বাতন")
_add("ক্যাপসুল", "ক্যাপ্সল", "ক্যাপ্সুল")
_add("চ্যানেল", "চানেল", "চেনেল")
_add("সাবস্ক্রাইব", "সাব্স্ক্রাইব", "সাবস্ক্রেব", "সাব্স্রেপ", "সাবস্ক্রিপ")
_add("যাচ্ছি", "জাছি", "জাচ্ছি", "যাছি")
_add("যাচ্ছে", "জাছে", "জাচ্ছে", "যাছে", "দাছে")
_add("যাবো", "জাবো", "জাবা")
_add("যাবে", "জাবে")
_add("যাক", "জাক")
_add("যখন", "জখন", "যোখন", "জকন", "যকন", "জোখন")
_add("যে", "জে")
_add("জন্য", "জন্নো", "জনো", "যন্য")
_add("যদি", "যেদি", "যোদে", "যেদে", "যুদে", "যোদি", "জদি")
_add("সেক্ষেত্রে", "সেকেত্রে", "সেকেত্রাই")
_add("ক্ষেত্রে", "কেত্রে")
_add("সর্বশেষে", "সর্বশেশে", "সর্বসেশে")
_add("একদম", "একদোম", "এক্দম")
_add("হয়ে", "হোয়ে", "হোযে")
_add("কিন্তু", "কিন্তো", "কিন্তূ")
_add("খুবই", "খুবে")
_add("আশা করি", "আশকরি", "আসকরি", "আশকোরি", "আশহোগের")
_add("লেগেছে", "লিগেছে", "লোগেছে")
_add("পাচ্ছেন", "পাছেন", "পাছিন", "পাচেন")
_add("পাচ্ছি", "পাছি")
_add("থেকে", "তেকে")
_add("হচ্ছে", "হচে", "হোছে", "হোচ্ছে")
_add("থাকলে", "তাক্লে", "তাকলে")
_add("থাকেন", "তাকেন")
_add("রেখেছি", "রিখেছে", "রিখেছি")
_add("এটার", "ইটার")
_add("আমরা", "আমরে", "আমারা")
_add("এখানে", "একানে")
_add("উপরে", "উপারে")
_add("চলুন", "চোলন", "চোলুন", "চলোন")
_add("প্রথমে", "প্রত্মাই", "প্রতোমি")

# Endings Bangla adds to a word; a stem fix keeps them (with or without a hasanta before them).
SUFFIXES = ("", "টা", "টি", "টাকে", "টিকে", "টির", "টার", "টায়", "টাই", "টাও", "টিই", "গুলো", "গুলি", "গুলোর",
            "ের", "এর", "র", "কে", "তে", "য়", "ে", "ও", "ই", "রা", "দের", "টুকু", "খানা")
# A real word that is also a common mistake, fixed only before these next words.
CONTEXT: dict[tuple[str, str], str] = {("পাপ", "ফিল্টার"): "পপ", ("পব", "ফিল্টার"): "পপ", ("পপ্", "ফিল্টার"): "পপ"}
_PUNCT = re.compile(r"^([\"'“‘(]*)(.*?)([।,.!?;:\"'”’)॥]*)$")


def _norm(w: str) -> str:
    return w.replace("঵", "ভ").replace("‌", "").replace("‍", "")


class Fixes:
    """The user's own word fixes, saved in the data folder."""

    def __init__(self, path: Path | None = None) -> None:
        self._path = path
        self._lock = threading.Lock()

    @property
    def path(self) -> Path:
        return self._path or settings.data_dir / "spelling_fixes.json"

    def all(self) -> dict[str, str]:
        try:
            d = json.loads(self.path.read_text(encoding="utf-8"))
            return {str(k): str(v) for k, v in d.items()} if isinstance(d, dict) else {}
        except (OSError, ValueError):
            return {}

    def add(self, wrong: str, right: str) -> dict[str, str]:
        wrong, right = _norm(wrong.strip()), _norm(right.strip())
        if not wrong or not right or wrong == right or " " in wrong or len(wrong) > 40 or len(right) > 60:
            raise ValueError("Give one wrong word and its right spelling.")
        with self._lock:
            d = self.all()
            if len(d) >= 5000 and wrong not in d:
                raise ValueError("The list is full (5000 words).")
            d[wrong] = right
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")
        return d

    def remove(self, wrong: str) -> dict[str, str]:
        with self._lock:
            d = self.all()
            d.pop(wrong, None)
            self.path.write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")
        return d


user_fixes = Fixes()


def fix_word(word: str, nxt: str = "", user: dict[str, str] | None = None) -> str:
    """The standard spelling of one word (punctuation around it kept), or the word unchanged."""
    m = _PUNCT.match(_norm(word))
    if not m:
        return word
    pre, core, post = m.groups()
    if not core:
        return word
    user = user or {}
    if core in user:
        return pre + user[core] + post
    n = _PUNCT.match(_norm(nxt))
    nxt_core = fix_word(n.group(2), "", user) if n and n.group(2) else ""
    for (w, before), right in CONTEXT.items():
        if core == w and nxt_core.startswith(before):
            return pre + right + post
    for stem in sorted(STEMS, key=len, reverse=True):
        if core.startswith(stem):
            rest = core[len(stem):]
            if rest and len(stem) <= 2:               # জে → যে, but জের is a real word
                continue
            tail = rest[1:] if rest.startswith("্") else rest     # মাইক্রফোন্টা: hasanta before the ending
            if tail in SUFFIXES and (rest == tail or tail):
                return pre + STEMS[stem] + tail + post
    return pre + core + post


def fix_text(text: str, user: dict[str, str] | None = None) -> str:
    words = text.split(" ")
    return " ".join(fix_word(w, words[i + 1] if i + 1 < len(words) else "", user) for i, w in enumerate(words))


def fix_cue(cue: dict, user: dict[str, str] | None = None) -> tuple[dict, list[tuple[str, str]]]:
    """A cue with fixed spelling and the (before, after) word pairs that changed."""
    changes: list[tuple[str, str]] = []
    words = cue.get("words") or []
    if words and " ".join(w["word"] for w in words).split() == cue["text"].split():
        out = []
        for i, w in enumerate(words):
            nxt = words[i + 1]["word"] if i + 1 < len(words) else ""
            new = fix_word(w["word"], nxt, user)
            if new == w["word"]:
                out.append(w)
                continue
            changes.append((w["word"], new))
            parts = new.split()
            span = (w["end"] - w["start"]) / len(parts)
            for k, part in enumerate(parts):          # one word became two: share its time
                out.append({**w, "word": part, "start": round(w["start"] + k * span, 3),
                            "end": round(w["start"] + (k + 1) * span, 3)})
        text = " ".join(w["word"] for w in out)
        return {**cue, "text": text, "words": out}, changes
    # Text edited by hand (no matching word list): fix the text only.
    tokens = cue["text"].split(" ")
    new_tokens = [fix_word(t, tokens[i + 1] if i + 1 < len(tokens) else "", user) for i, t in enumerate(tokens)]
    changes = [(a, b) for a, b in zip(tokens, new_tokens) if a != b]
    return {**cue, "text": " ".join(new_tokens)}, changes


def fix_cues(cues: list[dict], user: dict[str, str] | None = None) -> tuple[list[dict], list[dict]]:
    """All cues fixed, and a list of what changed per cue (for the review list)."""
    user = user if user is not None else user_fixes.all()
    out, report = [], []
    for c in cues:
        nc, ch = fix_cue(c, user)
        out.append(nc)
        if ch:
            report.append({"id": c["id"], "start": c["start"], "before": c["text"], "after": nc["text"],
                           "changes": [{"from": a, "to": b} for a, b in ch]})
    return out, report
