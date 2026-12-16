"""AI motion graphics generator: a sentence ("a 3D title for my travel vlog, blue") -> a ready composition.

The local language model (the same one the SX AI Assistant uses) does not draw anything itself. It picks the
built-in preset that fits the request, writes the texts for that preset's fields and may pick an accent colour and
a length. The preset is then built with those values, so the result is always a valid, editable composition
(layers and keyframes) and the preview and export draw it exactly. Nothing happens without a running model.
"""
from __future__ import annotations

import inspect
import re

from sx_engine.ai.llm import parse_json, runtime
from sx_engine.motion import presets as P

HEX = re.compile(r"^#[0-9A-Fa-f]{6}$")


def _catalog() -> list[dict]:
    out = []
    for cat, pid, fn in P.BUILTIN:
        c = fn()
        texts = [l["text"]["text"] for l in c["layers"] if l["type"] == "text" and not l["text"].get("counter")]
        names = [l["name"] for l in c["layers"] if l["type"] == "text" and not l["text"].get("counter")]
        out.append({"id": pid, "category": cat, "name": c["name"], "fields": names, "example_texts": texts,
                    "seconds": c["duration"], "has_accent": "accent" in inspect.signature(fn).parameters})
    return out


SYSTEM = """You design motion graphics for SX Studio, a video editing app for Bangla and English creators.
The user describes the graphic they want. Choose the ONE preset below that fits best, then write the texts for its
fields, in order (same number of texts as the preset has fields; keep each short, like the example texts).
Write the texts in the language the user wrote in (Bangla in Bangla script; Bangla written in English letters also
means Bangla script), unless they ask for another language or give the exact words, which you then use as given.
Pick "accent" as a #RRGGBB colour that suits the request (or "" to keep the preset's colour), and "seconds"
(1 to 20, or 0 to keep the preset's length). "name" is a short title for the graphic. "why" is one short sentence.
Presets (id · category · name · fields · example texts · default seconds):
{catalog}
Answer ONLY as JSON: {{"preset": "...", "texts": ["..."], "accent": "", "seconds": 0, "name": "...", "why": "..."}}"""


def _schema(ids: list[str]) -> dict:
    return {"type": "object", "additionalProperties": False,
            "required": ["preset", "texts", "accent", "seconds", "name", "why"],
            "properties": {"preset": {"type": "string", "enum": ids},
                           "texts": {"type": "array", "items": {"type": "string"}, "maxItems": 12},
                           "accent": {"type": "string"}, "seconds": {"type": "number"},
                           "name": {"type": "string"}, "why": {"type": "string"}}}


def build(preset_id: str, texts: list[str], accent: str = "", seconds: float = 0, name: str = "") -> dict:
    """The chosen preset, built with the given colour/length, with its text fields filled in order."""
    fn = next((f for _, pid, f in P.BUILTIN if pid == preset_id), None)
    if fn is None:
        raise ValueError(f"Unknown preset: {preset_id}")
    params = inspect.signature(fn).parameters
    kw = {}
    if accent and HEX.match(accent) and "accent" in params:
        kw["accent"] = accent.upper()
    if seconds and "dur" in params:
        kw["dur"] = max(1.0, min(20.0, float(seconds)))
    c = fn(**kw)
    fields = [l for l in c["layers"] if l["type"] == "text" and not l["text"].get("counter")]
    for lay, txt in zip(fields, texts):
        txt = str(txt).strip()
        if txt:
            lay["text"]["text"] = txt[:600]
    if name.strip():
        c["name"] = name.strip()[:120]
    return c


def generate(prompt: str, preset: str | None = None) -> dict:
    """preset: a style to use (a one-click idea): the AI then only writes its texts, colour and length."""
    prompt = prompt.strip()
    if not prompt:
        raise ValueError("Describe the graphic you want.")
    if runtime.state != "running":
        raise RuntimeError("The AI is not running. Press Start AI (SX AI Assistant or AI Model Manager) first.")
    cat = _catalog()
    if preset:
        cat = [p for p in cat if p["id"] == preset] or cat
    lines = "\n".join(f"- {p['id']} · {p['category']} · {p['name']} · fields {p['fields']} · {p['example_texts']} · {p['seconds']}s"
                      for p in cat)
    from sx_engine.ai.assistant import _is_bangla, _is_banglish
    lang = ("The user wrote in Bangla: write the texts in Bangla script (unless they give exact words in another language)."
            if _is_bangla(prompt) or _is_banglish(prompt) else
            "The user wrote in English: write the texts in English (unless they ask for Bangla or give exact Bangla words).")
    messages = [{"role": "system", "content": SYSTEM.format(catalog=lines) + "\n" + lang},
                {"role": "user", "content": prompt[:2000]}]
    raw = runtime.chat(messages, json_schema=_schema([p["id"] for p in cat]), max_tokens=600, temperature=0.4)
    try:
        d = parse_json(raw)
        pid = str(d["preset"])
        texts = [str(x) for x in d.get("texts") or []]
    except (ValueError, KeyError, TypeError) as e:
        raise RuntimeError("The AI gave an answer SX Studio could not use. Try again or say it differently.") from e
    comp = build(pid, texts, str(d.get("accent") or ""), float(d.get("seconds") or 0), str(d.get("name") or ""))
    chosen = next(p for p in cat if p["id"] == pid)
    return {"comp": comp, "preset": pid, "preset_name": chosen["name"], "category": chosen["category"],
            "why": str(d.get("why") or "")[:300], "model": runtime.model_id}


__all__ = ["generate", "build"]
