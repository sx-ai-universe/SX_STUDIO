"""Text before speech: your pronunciation dictionary, and numbers read out in Bengali words."""
from __future__ import annotations

import json
import re
from pathlib import Path

from sx_engine.core.config import settings

BN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
# 0–99 each have their own word in Bengali
BN_0_99 = (
    "শূন্য এক দুই তিন চার পাঁচ ছয় সাত আট নয় "
    "দশ এগারো বারো তেরো চোদ্দ পনেরো ষোলো সতেরো আঠারো উনিশ "
    "বিশ একুশ বাইশ তেইশ চব্বিশ পঁচিশ ছাব্বিশ সাতাশ আঠাশ ঊনত্রিশ "
    "ত্রিশ একত্রিশ বত্রিশ তেত্রিশ চৌত্রিশ পঁয়ত্রিশ ছত্রিশ সাঁইত্রিশ আটত্রিশ ঊনচল্লিশ "
    "চল্লিশ একচল্লিশ বিয়াল্লিশ তেতাল্লিশ চুয়াল্লিশ পঁয়তাল্লিশ ছেচল্লিশ সাতচল্লিশ আটচল্লিশ ঊনপঞ্চাশ "
    "পঞ্চাশ একান্ন বাহান্ন তিপ্পান্ন চুয়ান্ন পঞ্চান্ন ছাপ্পান্ন সাতান্ন আটান্ন ঊনষাট "
    "ষাট একষট্টি বাষট্টি তেষট্টি চৌষট্টি পঁয়ষট্টি ছেষট্টি সাতষট্টি আটষট্টি ঊনসত্তর "
    "সত্তর একাত্তর বাহাত্তর তিয়াত্তর চুয়াত্তর পঁচাত্তর ছিয়াত্তর সাতাত্তর আটাত্তর ঊনআশি "
    "আশি একাশি বিরাশি তিরাশি চুরাশি পঁচাশি ছিয়াশি সাতাশি আটাশি ঊননব্বই "
    "নব্বই একানব্বই বিরানব্বই তিরানব্বই চুরানব্বই পঁচানব্বই ছিয়ানব্বই সাতানব্বই আটানব্বই নিরানব্বই"
).split()
assert len(BN_0_99) == 100


def bn_int(n: int) -> str:
    """Whole number in Bengali words (Indian system: হাজার, লাখ, কোটি)."""
    if n < 0:
        return "ঋণাত্মক " + bn_int(-n)
    if n < 100:
        return BN_0_99[n]
    parts = []
    crore, n = divmod(n, 10_000_000)
    if crore:
        parts.append(f"{bn_int(crore)} কোটি")
    lakh, n = divmod(n, 100_000)
    if lakh:
        parts.append(f"{bn_int(lakh)} লাখ")
    thousand, n = divmod(n, 1000)
    if thousand:
        parts.append(f"{bn_int(thousand)} হাজার")
    hundred, n = divmod(n, 100)
    if hundred:
        parts.append(f"{BN_0_99[hundred]}শো")
    if n:
        parts.append(BN_0_99[n])
    return " ".join(parts)


def bn_number(s: str) -> str:
    """'1,250.75' or '১২৫০.৭৫' → words. Decimals digit by digit after দশমিক. Long digit strings (phone numbers) digit by digit."""
    t = s.translate(BN_DIGITS).replace(",", "")
    whole, _, frac = t.partition(".")
    if len(whole) > 9 or (len(whole) > 1 and whole.startswith("0")):
        out = " ".join(BN_0_99[int(d)] for d in whole)
    else:
        out = bn_int(int(whole or "0"))
    if frac:
        out += " দশমিক " + " ".join(BN_0_99[int(d)] for d in frac)
    return out


_NUM = re.compile(r"(?<![\w.])-?[0-9০-৯](?:[0-9০-৯,]*[0-9০-৯])?(?:\.[0-9০-৯]+)?")
_BN_CHARS = re.compile(r"[ঀ-৿]")


def is_bengali(text: str) -> bool:
    letters = [c for c in text if c.isalpha()]
    return bool(letters) and sum(bool(_BN_CHARS.match(c)) for c in letters) / len(letters) > 0.3


def bn_normalize(text: str) -> str:
    """Numbers, %, ৳ / Tk and common signs as spoken Bengali."""
    n = r"([0-9০-৯](?:[0-9০-৯,.]*[0-9০-৯])?)"
    t = re.sub(n + r"\s*%", lambda m: f"{m.group(1)} শতাংশ", text)
    t = re.sub(r"(?:৳|Tk\.?|BDT)\s*" + n + r"(\s*টাকা)?", lambda m: f"{m.group(1)} টাকা", t)   # "৳১০ টাকা" → once
    t = re.sub(n + r"\s*(?:৳|Tk\.?|BDT)", lambda m: f"{m.group(1)} টাকা", t)
    t = _NUM.sub(lambda m: ("ঋণাত্মক " if m.group(0).startswith("-") else "") + bn_number(m.group(0).lstrip("-").rstrip(",")), t)
    return t.replace("&", " এবং ")


# ---------------------------------------------------------------- pronunciation dictionary
def _lex_file() -> Path:
    d = settings.data_dir / "voice"
    d.mkdir(parents=True, exist_ok=True)
    return d / "lexicon.json"


def lexicon() -> list[dict]:
    try:
        return json.loads(_lex_file().read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return []


def save_lexicon(items: list[dict]) -> list[dict]:
    clean = []
    for x in items[:2000]:
        w, say = str(x.get("word") or "").strip()[:80], str(x.get("say") or "").strip()[:200]
        if w and say:
            clean.append({"word": w, "say": say, "case": bool(x.get("case"))})
    _lex_file().write_text(json.dumps(clean, ensure_ascii=False, indent=1), encoding="utf-8")
    return clean


def apply_lexicon(text: str, items: list[dict] | None = None) -> str:
    for x in sorted(items if items is not None else lexicon(), key=lambda x: -len(x["word"])):
        flags = 0 if x.get("case") else re.IGNORECASE
        # whole words; Bengali has no \\b between letters, so look at the neighbours
        text = re.sub(rf"(?<![\wঀ-৿]){re.escape(x['word'])}(?![\wঀ-৿])", x["say"], text, flags=flags)
    return text


def prepare(text: str, language: str | None, read_numbers: bool = True, use_lexicon: bool = True) -> str:
    """What is sent to the voice: dictionary first, then Bengali numbers (when the language is Bengali)."""
    t = apply_lexicon(text) if use_lexicon else text
    if read_numbers and (language == "bn" or (language is None and is_bengali(t))):
        t = bn_normalize(t)
    return re.sub(r"[ \t]+", " ", t).strip()


def unreadable(text: str, language: str) -> list[str]:
    """Words a single-script voice cannot say (e.g. English letters for the MMS Bengali voice)."""
    if language == "bn":
        return sorted(set(re.findall(r"[A-Za-z][A-Za-z'’.-]*", text)))[:30]
    if language == "en":
        return sorted(set(re.findall(r"[\u0980-\u09FF]+", text)))[:30]
    return []
