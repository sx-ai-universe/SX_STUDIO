"""SX AI Assistant: chat with the local model, which may propose one validated tool call per turn.

- The model must answer as JSON matching RESPONSE_SCHEMA (enforced by the server's grammar).
- The proposed tool call is validated (ai/tools.py). Invalid → reported, never run.
- Read-only tools run immediately and the model writes the answer from the real result.
- Tools that change something are returned as a proposal; they run only when the user confirms.
"""
from __future__ import annotations

import json
import logging

from sx_engine.ai import tools
from sx_engine.ai.llm import parse_json, runtime
from sx_engine.core.config import settings

log = logging.getLogger(__name__)


def _creator() -> str:
    """Who made SX Studio, from assets/creator.json (shipped with the app). Only filled-in fields are told."""
    try:
        c = json.loads((settings.assets_dir / "creator.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        c = {"name": "Najmus Sakib"}
    name = str(c.get("name") or "Najmus Sakib")
    bn = c.get("name_bn") or ""
    details = [f"Boss / Owner: {name}", f"Creator: {name}"]
    if c.get("role"):
        details.append(f"Role: {c['role']}")
    if c.get("bio"):
        details.append(f"About him: {c['bio']}")
    if c.get("phone"):
        details.append(f"Phone: {c['phone']}")
    if c.get("email"):
        details.append(f"Official Email: {c['email']}")
    details += [str(x) for x in c.get("links") or [] if x]
    lines = [
        f"Your Boss, Owner and Creator is {name}. He founded SX Studio and created you; without him you would not exist."
        " Always present him as your Boss, Owner and Creator. Never give a confusing answer about who made or owns you,"
        " and never say a team or a company made you.",
        f"When asked who your boss / owner / creator is, first give ONLY a short answer, for example:"
        f" \"My boss is {name}, the founder and creator of SX Studio.\""
        + (f" / Bangla: \"আমার বস {bn}, SX Studio-র প্রতিষ্ঠাতা ও নির্মাতা।\"" if bn else ""),
        "When the user asks for details or more about him (e.g. \"tell me more\", \"details\", \"বিস্তারিত\","
        " \"আরও বলো\"), do NOT repeat the short answer: give ALL the lines below as a list."
        " This includes a short follow-up like \"tell me more\" or \"আরও বলো\" right after you talked about him."
        " When the user asks for one contact item (phone, email, Facebook), give exactly that item right away,"
        " not the short answer. Write numbers, emails and links exactly as written here:",
        *[f"  * {d}" for d in details],
    ]
    if bn:
        lines.append(f"In Bangla always write his name exactly as {bn}.")
    lines.append("Never invent anything else about him (no other phone numbers, emails, ages or history). If asked"
                 " for something not listed above, say it is not shared in the app.")
    return "\n".join(lines)


SYSTEM = """You are SX AI Assistant inside SX Studio, a Windows video-editing app for Bangla and English creators.
Reply in the same language the user writes in (Bangla in Bangla script, English in English). Be short and practical.
You can use exactly one of these tools per answer, or "none":
{tools}
Rules:
- Use a tool only when the user clearly asks for that action or information. Otherwise tool = "none".
- Never claim an action happened; the app runs tools and reports results.
- Features that do not exist yet (captions, cutting, export, voice) are being built; say so honestly.
Answer ONLY as JSON: {{"reply": "...", "tool": "<tool name or none>", "arguments": {{...}}}}"""


def _schema() -> dict:
    return {"type": "object", "additionalProperties": False, "required": ["reply", "tool", "arguments"],
            "properties": {"reply": {"type": "string"}, "tool": {"type": "string", "enum": [*tools.TOOLS, "none"]},
                           "arguments": {"type": "object"}}}


def _is_bangla(text: str) -> bool:
    return sum("\u0980" <= c <= "\u09ff" for c in text) >= 2


CONFIRM_TEXT = {
    True: "এই কাজটি করার আগে আপনার অনুমতি দরকার। নিচে Confirm চাপুন।",
    False: "This needs your OK first. Press Confirm below to do it.",
}
OPEN_TEXT = {True: "খুলছি…", False: "Opening…"}


def chat(history: list[dict]) -> dict:
    bn = _is_bangla(next((m["content"] for m in reversed(history) if m["role"] == "user"), ""))
    lang_rule = ("The user wrote in Bangla: write \"reply\" in Bangla (বাংলা) script." if bn
                 else "The user wrote in English: write \"reply\" in English.")
    tool_lines = "\n".join(f"- {t['name']}: {t['description']} Arguments: {json.dumps(t['arguments'], ensure_ascii=False)}"
                           for t in tools.describe())
    messages = [{"role": "system", "content": SYSTEM.format(tools=tool_lines) + "\n" + _creator() + "\n" + lang_rule}, *history]
    raw = runtime.chat(messages, json_schema=_schema())
    try:
        data = parse_json(raw)
        reply, name, args = str(data["reply"]), str(data["tool"]), data.get("arguments") or {}
    except (ValueError, KeyError, TypeError):
        log.warning("Model returned non-JSON: %r", raw[:200])
        return {"reply": raw, "tool_call": None, "model": runtime.model_id}

    if name == "none":
        return {"reply": reply, "tool_call": None, "model": runtime.model_id}

    call: dict = {"name": name, "arguments": args}
    try:
        tool, parsed = tools.validate(name, args)
    except tools.ToolCallError as e:
        call.update(valid=False, error=str(e))
        return {"reply": reply, "tool_call": call, "model": runtime.model_id}

    call.update(valid=True, arguments=parsed.model_dump(), description=tool.description,
                needs_confirmation=tool.confirm)
    if tool.confirm:
        # The model must not claim it already happened: use fixed, honest wording.
        return {"reply": CONFIRM_TEXT[bn], "tool_call": call, "model": runtime.model_id}

    result = tool.fn(parsed)
    call["result"] = result
    if "ui_action" in result:
        return {"reply": OPEN_TEXT[bn], "tool_call": call, "model": runtime.model_id}
    # Facts are written by SX Studio from the real data (exact names, no model paraphrase).
    return {"reply": _facts(name, result, bn), "tool_call": call, "model": runtime.model_id}


MODES_BN = {"performance": "পারফরম্যান্স", "balanced": "ব্যালান্সড", "quality": "কোয়ালিটি", "cpu": "CPU কম্প্যাটিবিলিটি"}
STATUS_BN = {"draft": "ড্রাফট", "completed": "সম্পন্ন", "archived": "আর্কাইভড"}


def _facts(name: str, r: dict, bn: bool) -> str:
    if name == "system_status":
        vram = f" ({r['vram_gb']} GB VRAM)" if r.get("vram_gb") else ""
        if bn:
            mode = MODES_BN.get(r["performance_mode"], r["performance_mode"])
            return (f"আপনার PC: CPU {r['cpu']}, RAM {r['ram_gb']} GB, GPU {r['gpu'] or 'নেই'}{vram}। "
                    f"এখনকার মোড: {mode}।")
        return f"Your PC: CPU {r['cpu']}, RAM {r['ram_gb']} GB, GPU {r['gpu'] or 'none'}{vram}. Current mode: {r['performance_mode']}."
    if name == "list_projects":
        ps = r["projects"]
        if not ps:
            return "এখনো কোনো প্রজেক্ট নেই।" if bn else "You have no projects yet."
        lines = [f"• {p['name']} — {p['type']}, {STATUS_BN.get(p['status'], p['status']) if bn else p['status']}" for p in ps]
        return (f"আপনার {len(ps)}টি প্রজেক্ট:\n" if bn else f"Your {len(ps)} project(s):\n") + "\n".join(lines)
    return json.dumps(r, ensure_ascii=False)
