"""SX AI Assistant: chat with the local model, which may propose one validated tool call per turn.

- The model must answer as JSON matching RESPONSE_SCHEMA (enforced by the server's grammar).
- The proposed tool call is validated (ai/tools.py). Invalid → reported, never run.
- Read-only tools run immediately and the model writes the answer from the real result.
- Tools that change something are returned as a proposal; they run only when the user confirms.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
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
        "Use the short answer only for \"who is your boss / owner / creator\". Any other question about him"
        " (what he does, his work, his address, his age...) must be answered directly from the lines below;"
        " if the asked item is not in them (for example his address), say that it is not shared in the app and"
        " offer his email or Facebook from the lines below instead.",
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
- Questions about SX Studio (what a tool does, how to use it, a problem): answer from the GUIDE below, step by step,
  with the exact button names as written there. To solve a problem, give the fix from the GUIDE. Never invent buttons,
  tools or features that are not in the GUIDE; if it is not there, say you are not sure.
- Tools marked SOON are not built yet; say so honestly.
Answer ONLY as JSON: {{"reply": "...", "tool": "<tool name or none>", "arguments": {{...}}}}"""


_GUIDE_FILE = Path(__file__).with_name("app_guide.md")


def _guide() -> list[dict]:
    """Every section of app_guide.md: id, title, keywords, en and bn text."""
    out = []
    for part in _GUIDE_FILE.read_text(encoding="utf-8").split("\n## ")[1:]:
        head, _, body = part.partition("\n")
        pid, title, keys = (x.strip() for x in (head.split("|") + ["", ""])[:3])
        en, _, bn = body.partition("[bn]")
        out.append({"id": pid, "title": title, "keys": [k.strip().lower() for k in keys.split(",") if k.strip()] + [title.lower()],
                    "en": en.replace("[en]", "").strip(), "bn": bn.strip()})
    return out


def _hit(key: str, t: str) -> bool:
    """English / Banglish keys match whole words; Bangla keys match anywhere (ক্যাপশনের, ক্যাপশনে…)."""
    return bool(re.search(rf"(?<![a-z]){re.escape(key)}(?![a-z])", t)) if key.isascii() else key in t


def guide_match(question: str) -> list[tuple[int, dict]]:
    """Sections that match the question, best first: (score, section). A problem ("fix-") section beats a tool section."""
    t = " ".join(question.lower().split())
    res = []
    for sec in _guide():
        sc = sum(len(k) for k in sec["keys"] if _hit(k, t))
        if sc:
            # a problem beats a tool; the overview of the whole app only when no tool is named
            res.append((sc + (100 if sec["id"].startswith("fix-") else -100 if sec["id"] == "overview" else 0), sec))
    return sorted(res, key=lambda x: -x[0])


_ACTION = ("open", "khulo", "khol", "খোলো", "খুলো", "খুলুন", "খোল ", "খুলে দাও", "নিয়ে যাও", "niye jao", "go to", "যাও",
           "create", "banao", "বানাও", "বানিয়ে দাও", "change", "set ", "চালু করো", "বদলাও", "status", "স্ট্যাটাস",
           "list my", "আমার প্রজেক্ট", "amar project")


def guide_answer(history: list[dict], bn: bool) -> str | None:
    """A question about how SX Studio works or a problem in it → the written guide text, word for word.
    An action ("open Caption Studio", "create a project") → None, so the model can use a tool."""
    q = next((m["content"] for m in reversed(history) if m["role"] == "user"), "")
    asks = _has(q, "how", "what", "why", "kivabe", "kibhabe", "kemne", "kemon", "ki ", "kaj ki", "keno", "কিভাবে", "কীভাবে",
                "কেমনে", "কেমন", "কী", "কি ", "কি?", "কাজ", "কেন", "সমস্যা", "হচ্ছে না", "হয় না", "?")
    if _has(q, *_ACTION) and not asks:
        return None
    hits = guide_match(q)
    if not hits:
        return None
    best = hits[0][1]
    return best["bn" if bn else "en"]


_OPEN = ("open", "khulo", "kholo", "khol ", "খোলো", "খুলো", "খুলুন", "খুলে দাও", "খুলে দিন", "নিয়ে যাও", "niye jao", "go to", "এ যাও", "তে যাও")


def page_to_open(question: str) -> str | None:
    """The page asked to be opened ("Caption Studio খোলো", "open settings"), or None."""
    if not _has(question, *_OPEN):
        return None
    pages = set(tools.PAGES.__args__)
    hit = next((s["id"] for _, s in guide_match(question) if s["id"] in pages), None)
    return hit


def guide_context(question: str) -> str:
    """For the model: the two best-matching sections (English), or the overview."""
    hits = guide_match(question)[:2]
    secs = [s for _, s in hits] or [s for s in _guide() if s["id"] == "overview"]
    return "\n\n".join(f"### {s['title']}\n{s['en']}" for s in secs)


def _schema() -> dict:
    return {"type": "object", "additionalProperties": False, "required": ["reply", "tool", "arguments"],
            "properties": {"reply": {"type": "string"}, "tool": {"type": "string", "enum": [*tools.TOOLS, "none"]},
                           "arguments": {"type": "object"}}}


def _is_bangla(text: str) -> bool:
    return sum("\u0980" <= c <= "\u09ff" for c in text) >= 2


_BANGLISH = set("""ami amar amake tumi tomar tomake apni apnar apnake se tar tader onar uni ki ke keno kothay kivabe kemne kemon
koto koyta kon kar kare ache achen nai nei hobe hoy hoyeche korbo koro kore korte korchi korechi korsi dao daw den diba dibe
bolo bolen bol bolte chai chaichi lagbe pari parbo parba parben ekta eta eita oita ota ei oi ar aro r na hae ha haa bhai vai
jano janen jante dekhao dekhan banao banate baniyeche banaise toiri thake thaken kaj kam sathe theke jonno shob sob""".split())


def _words(text: str) -> list[str]:
    return re.findall(r"[a-zঀ-৿]+", text.lower())


def _is_banglish(text: str) -> bool:
    """Bangla written in English letters, e.g. "tomar boss ke", "tar address daw"."""
    w = [x for x in _words(text) if x.isascii()]
    return len(w) >= 2 and sum(x in _BANGLISH for x in w) >= max(1, len(w) // 3)


def _has(text: str, *keys: str) -> bool:
    t = text.lower()
    return any(k in t for k in keys)


def _boss_answer(history: list[dict], bn: bool) -> str | None:
    """A question about SX Studio's boss → the answer from creator.json; anything else → None (the model answers)."""
    try:
        c = json.loads((settings.assets_dir / "creator.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    q = next((m["content"] for m in reversed(history) if m["role"] == "user"), "")
    prev = next((m["content"] for m in reversed(history[:-1]) if m["role"] == "assistant"), "")
    name, name_bn = c.get("name") or "Najmus Sakib", c.get("name_bn") or c.get("name") or "নাজমুস সাকিব"
    about_boss = _has(q, "boss", "owner", "creator", "founder", "maker", "malik", "মালিক", "নির্মাতা", "প্রতিষ্ঠাতা",
                      "made you", "created you", "built you", "make you", "create you", "baniyeche", "banaise", "banaiche",
                      "banalo", "toiri", "বানিয়েছে", "বানাইছে", "তৈরি করেছে", "বানিয়েছেন", "তৈরি করেছেন")
    # "বস" only as its own word (বস, বসের, বসকে), not inside অবস্থা, বসানো…
    about_boss = about_boss or bool(re.search(r"(?<![\u0980-\u09ff])বস(?:ের|কে|ে)?(?![\u0980-\u09ff])", q))
    pronoun = _has(f" {q.lower()} ", " tar ", " tar?", " his ", " him ", " he ", " onar ", " uni ", " তার ", " তাঁর ",
                   " ওনার ", " উনি ", " তিনি ", " তাকে ")
    follow = pronoun and (name in prev or name_bn in prev)
    more_only = _words(q) in (["tell", "me", "more"], ["more"], ["aro", "bolo"], ["আরও", "বলো"], ["আরো", "বলো"], ["details"],
                              ["বিস্তারিত"], ["bistarito"], ["aro", "bolen"], ["আরও", "বলুন"])
    if not (about_boss or follow or (more_only and (name in prev or name_bn in prev))):
        return None

    phone, email = c.get("phone") or "", c.get("email") or ""
    links = [str(x) for x in c.get("links") or [] if x]
    fb = next((x.split(":", 1)[1].strip() if x.lower().startswith("facebook:") else x for x in links if "facebook" in x.lower()), "")
    N = name_bn if bn else name
    short = (f"আমার বস {name_bn}, SX Studio-র প্রতিষ্ঠাতা ও নির্মাতা।" if bn
             else f"My boss is {name}, the founder and creator of SX Studio.")

    def contact_lines() -> list[str]:
        out = []
        if phone: out.append(("ফোন: " if bn else "Phone: ") + phone)
        if email: out.append(("অফিসিয়াল ইমেইল: " if bn else "Official Email: ") + email)
        if fb: out.append(("ফেসবুক: " if bn else "Facebook: ") + fb)
        return out

    def missing(what_bn: str, what_en: str) -> str:
        c_ = contact_lines()
        head = (f"{N}-এর {what_bn} অ্যাপে দেওয়া নেই।" if bn else f"{name}'s {what_en} is not shared in the app.")
        if c_:
            head += (" তাঁর সাথে এভাবে যোগাযোগ করতে পারেন:\n" if bn else " You can reach him here:\n") + "\n".join(f"* {x}" for x in c_)
        return head

    if _has(q, "phone", "number", "nambar", "nombor", "mobile", "call", "contact no", "ফোন", "নাম্বার", "নম্বর", "মোবাইল"):
        if not phone:
            return missing("ফোন নম্বর", "phone number")
        return f"{N}-এর ফোন নম্বর: {phone}" if bn else f"{name}'s phone number: {phone}"
    if _has(q, "email", "e-mail", "gmail", "mail", "ইমেইল", "ইমেল", "জিমেইল", "মেইল"):
        if not email:
            return missing("ইমেইল", "email")
        return f"{N}-এর অফিসিয়াল ইমেইল: {email}" if bn else f"{name}'s official email: {email}"
    if _has(q, "facebook", " fb", "fb ", "ফেসবুক"):
        if not fb:
            return missing("ফেসবুক", "Facebook")
        return f"{N}-এর ফেসবুক: {fb}" if bn else f"{name}'s Facebook: {fb}"
    if _has(q, "address", "addres", "adress", "thikana", "tikana", "kothay thake", "where does he live", "where is he",
            "location", "ঠিকানা", "কোথায় থাকে", "কোথায় থাকেন", "বাসা", "basa"):
        return missing("ঠিকানা", "address")
    if _has(q, "contact", "reach", "jogajog", "যোগাযোগ"):
        c_ = contact_lines()
        if not c_:
            return missing("যোগাযোগের তথ্য", "contact details")
        return ((f"{N}-এর সাথে যোগাযোগ:\n" if bn else f"How to reach {name}:\n") + "\n".join(f"* {x}" for x in c_))
    details = more_only or _has(q, "detail", "more about", "tell me about", "who is he", "bistarito", "bistarit", "porichoy",
                                "aro bolo", "aro jante", "বিস্তারিত", "আরও", "আরো", "পরিচয়", "সম্পর্কে")
    if details:
        rows = [("বস / মালিক: " if bn else "Boss / Owner: ") + N, ("নির্মাতা: " if bn else "Creator: ") + N]
        if c.get("bio"):
            rows.append(("পরিচয়: " if bn else "About: ") + str(c["bio"]))
        return short + "\n" + "\n".join(f"* {x}" for x in rows + contact_lines())
    if _has(q, "ki kore", "ki koren", "what does", "what do", "his work", "kaj ki", "kam ki", "কী করে", "কি করে", "কী করেন",
            "কি করেন", "কাজ"):
        return (f"{name_bn} SX Studio-র প্রতিষ্ঠাতা ও নির্মাতা। তিনিই SX Studio আর আমাকে তৈরি করেছেন।" if bn
                else f"{name} is the founder and creator of SX Studio. He built SX Studio and created me.")
    return short


CONFIRM_TEXT = {
    True: "এই কাজটি করার আগে আপনার অনুমতি দরকার। নিচে Confirm চাপুন।",
    False: "This needs your OK first. Press Confirm below to do it.",
}
OPEN_TEXT = {True: "খুলছি…", False: "Opening…"}


def chat(history: list[dict]) -> dict:
    last = next((m["content"] for m in reversed(history) if m["role"] == "user"), "")
    bn = _is_bangla(last) or _is_banglish(last)
    boss = _boss_answer(history, bn)
    if boss is not None:  # questions about the boss are answered from creator.json, word for word
        return {"reply": boss, "tool_call": None, "model": runtime.model_id}
    page = page_to_open(last)
    if page:  # "open Caption Studio" → open it directly (small models garble this)
        tool, parsed = tools.validate("open_page", {"page": page})
        call = {"name": "open_page", "arguments": parsed.model_dump(), "valid": True, "description": tool.description,
                "needs_confirmation": False, "result": tool.fn(parsed)}
        return {"reply": OPEN_TEXT[bn], "tool_call": call, "model": runtime.model_id}
    howto = guide_answer(history, bn)
    if howto is not None:  # how SX Studio works / a problem in it: the written guide, word for word
        return {"reply": howto, "tool_call": None, "model": runtime.model_id}
    lang_rule = ("The user wrote in Bangla (maybe in English letters): write \"reply\" in Bangla (বাংলা) script." if bn
                 else "The user wrote in English: write \"reply\" in English.")
    tool_lines = "\n".join(f"- {t['name']}: {t['description']} Arguments: {json.dumps(t['arguments'], ensure_ascii=False)}"
                           for t in tools.describe())
    prev_q = next((m["content"] for m in reversed(history[:-1]) if m["role"] == "user"), "")
    guide = "GUIDE (SX Studio, the parts that match the question):\n" + guide_context(last + " " + prev_q)
    messages = [{"role": "system", "content": SYSTEM.format(tools=tool_lines) + "\n" + guide + "\n" + _creator() + "\n" + lang_rule},
                *history[-8:]]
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
