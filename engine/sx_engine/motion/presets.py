"""Built-in Motion Graphics Studio presets and the user's own presets.

Every preset is a full, editable composition (layers + keyframes, see comp.py), not a flat video. Categories that are
not built yet say so ("phase") instead of showing empty or fake templates."""
from __future__ import annotations

import json
import re
import time
import uuid
from pathlib import Path

from sx_engine.core.config import settings
from sx_engine.motion import comp as C

CATEGORIES = [
    ("titles", "Animated Titles", 1), ("lower_thirds", "Lower Thirds", 1), ("callouts", "Callouts & Annotations", 1),
    ("social", "Social Media Graphics", 1), ("infographics", "Infographics", 2), ("logo", "Logo Animation", 2),
    ("shapes", "Shape Animation", 2), ("3d", "3D Motion Graphics", 3), ("transitions", "Motion Transitions", 2),
    ("backgrounds", "Animated Backgrounds", 2), ("particles", "Particle Effects", 3), ("text", "Text Animation", 2),
]
CATEGORY_IDS = {c[0] for c in CATEGORIES} | {"custom"}


# ---------------- small builders ----------------
def k(t: float, v, ease: str = "out", bez: list[float] | None = None) -> dict:
    d = {"t": t, "v": v, "ease": ease}
    if bez:
        d["bez"] = bez
    return d


BACK = [0.34, 1.56, 0.64, 1]       # overshoot then settle
SMOOTH = [0.22, 1, 0.36, 1]        # quick start, long soft landing


def text(name: str, txt: str, x: float, y: float, size: float, color: str = "#FFFFFF", *, ax: float = 0.5,
         ay: float = 0.5, keys: dict | None = None, start: float = 0, end: float | None = None, **style) -> dict:
    return {"name": name, "type": "text", "start": start, "end": end,
            "text": {"text": txt, "size": size, "color": color, **style},
            "transform": {"x": x, "y": y, "anchor_x": ax, "anchor_y": ay}, "keys": keys or {}}


def shape(name: str, kind: str, x: float, y: float, w: float, h: float, color: str, *, ax: float = 0.5, ay: float = 0.5,
          radius: float = 0, keys: dict | None = None, start: float = 0, end: float | None = None,
          fill: bool = True, stroke_width: float = 0, stroke_color: str = "#FFFFFF", **tf) -> dict:
    return {"name": name, "type": "shape", "start": start, "end": end,
            "shape": {"kind": kind, "w": w, "h": h, "radius": radius, "color": color, "fill": fill,
                      "stroke_width": stroke_width, "stroke_color": stroke_color},
            "transform": {"x": x, "y": y, "anchor_x": ax, "anchor_y": ay, **tf}, "keys": keys or {}}


def fade(t_in: float, t_out: float, d: float = 0.35) -> list[dict]:
    return [k(t_in, 0), k(t_in + d, 1), k(t_out - d, 1, "in"), k(t_out, 0)]


def comp(name: str, layers: list[dict], *, w: int = 1920, h: int = 1080, dur: float = 5.0, bg: str | None = None) -> dict:
    for lay in layers:
        if lay.get("end") is None:
            lay["end"] = dur
    return C.clean({"name": name, "width": w, "height": h, "fps": 30, "duration": dur, "background": bg, "layers": layers})


# ---------------- Animated Titles ----------------
def title_cinematic(title="আপনার শিরোনাম", sub="SX STUDIO · MOTION", accent="#3B82F6", color="#FFFFFF", dur=5.0):
    return comp("Cinematic Glow Title", [
        shape("Glow", "ellipse", 960, 540, 1100, 360, accent, keys={
            "opacity": [k(0, 0), k(0.8, 0.55), k(dur - 0.6, 0.55, "in"), k(dur, 0)], "blur": [k(0, 140), k(1.2, 90)]}),
        text("Title", title, 960, 515, 132, color, shadow_opacity=0.5, shadow_blur=18, shadow_dy=6, keys={
            "y": [k(0.15, 590, "bezier", SMOOTH), k(1.1, 515)], "opacity": fade(0.15, dur),
            "blur": [k(0.15, 14, "out"), k(0.9, 0)]}),
        shape("Line", "rect", 960, 618, 460, 5, accent, radius=3, keys={
            "scale_x": [k(0.6, 0, "bezier", SMOOTH), k(1.5, 1)], "opacity": fade(0.6, dur)}),
        text("Subtitle", sub, 960, 672, 38, "#DBEAFE", letter_spacing=10, keys={
            "opacity": fade(0.9, dur), "y": [k(0.9, 700), k(1.6, 672)]}),
    ], dur=dur)


def title_pop(title="বড় খবর!", accent="#F59E0B", color="#111827", dur=4.0):
    return comp("Bold Pop Title", [
        shape("Box", "rect", 960, 540, 900, 210, accent, radius=26, keys={
            "scale_x": [k(0, 0, "bezier", BACK), k(0.55, 1), k(dur - 0.45, 1, "in"), k(dur, 0)],
            "rotation": [k(0, -6, "out"), k(0.6, -2)]}),
        text("Title", title, 960, 540, 128, color, keys={
            "scale_x": [k(0.25, 0.4, "bezier", BACK), k(0.8, 1)], "scale_y": [k(0.25, 0.4, "bezier", BACK), k(0.8, 1)],
            "rotation": [k(0.25, -8), k(0.8, -2)], "opacity": fade(0.25, dur - 0.1, 0.25)}),
    ], dur=dur)


def title_split(line1="নতুন পর্ব", line2="আজ রাত ৯টায়", accent="#EC4899", color="#FFFFFF", dur=5.0):
    return _with_reveal(comp("Split Reveal Title", [
        shape("Bar", "rect", 960, 540, 8, 230, accent, radius=4, keys={
            "scale_y": [k(0, 0, "bezier", SMOOTH), k(0.5, 1), k(dur - 0.4, 1, "in"), k(dur, 0)]}),
        text("Line 1", line1, 940, 485, 104, color, ax=1, align="right", shadow_opacity=0.4, shadow_blur=10,
             keys={"reveal": [k(0.45, 0, "bezier", SMOOTH), k(1.2, 1), k(dur - 0.6, 1, "in"), k(dur - 0.1, 0)]}),
        text("Line 2", line2, 980, 598, 74, accent, ax=0, align="left",
             keys={"reveal": [k(0.75, 0, "bezier", SMOOTH), k(1.5, 1), k(dur - 0.6, 1, "in"), k(dur - 0.1, 0)]}),
    ], dur=dur), {"Line 1": "right", "Line 2": "left"})


def _with_reveal(c: dict, dirs: dict[str, str]) -> dict:
    for lay in c["layers"]:
        if lay["name"] in dirs:
            lay["reveal_dir"] = dirs[lay["name"]]
    return c


def title_minimal(title="শুরু হোক নতুন গল্প", color="#FFFFFF", dur=5.0):
    return comp("Minimal Focus Title", [
        text("Title", title, 960, 540, 110, color, letter_spacing=4, shadow_opacity=0.35, shadow_blur=14, keys={
            "blur": [k(0, 26, "bezier", SMOOTH), k(1.3, 0), k(dur - 1, 0, "in"), k(dur, 22)],
            "opacity": fade(0, dur, 0.9), "scale_x": [k(0, 1.12, "bezier", SMOOTH), k(dur, 1)],
            "scale_y": [k(0, 1.12, "bezier", SMOOTH), k(dur, 1)]}),
    ], dur=dur)


# ---------------- Lower Thirds ----------------
def lower_clean(name="নাজমুস সাকিব", role="Creator · SX Studio", accent="#7C3AED", color="#FFFFFF",
                box="#111827", x=120.0, dur=5.0):
    y = 880
    return comp("Clean Bar Lower Third", [
        shape("Box", "rect", x, y, 720, 150, box, ax=0, radius=14, opacity=0.9, keys={
            "scale_x": [k(0.15, 0, "bezier", SMOOTH), k(0.85, 1), k(dur - 0.5, 1, "in"), k(dur - 0.05, 0)]}),
        shape("Accent", "rect", x, y, 14, 150, accent, ax=0, radius=4, keys={
            "scale_y": [k(0, 0, "bezier", SMOOTH), k(0.4, 1), k(dur - 0.35, 1, "in"), k(dur, 0)]}),
        text("Name", name, x + 46, y - 26, 60, color, ax=0, align="left", keys={
            "x": [k(0.45, x + 6, "bezier", SMOOTH), k(1.05, x + 46)], "opacity": fade(0.45, dur - 0.3, 0.3)}),
        text("Role", role, x + 48, y + 38, 34, "#D1D5DB", ax=0, align="left", keys={
            "x": [k(0.6, x + 8, "bezier", SMOOTH), k(1.2, x + 48)], "opacity": fade(0.6, dur - 0.35, 0.3)}),
    ], dur=dur)


def lower_pill(name="নাজমুস সাকিব", role="ভিডিও এডিটর", accent="#06B6D4", dur=5.0):
    x, y = 110, 900
    return comp("Gradient Pill Lower Third", [
        shape("Pill", "rect", x, y, 640, 110, accent, ax=0, radius=55, keys={
            "x": [k(0, -700, "bezier", SMOOTH), k(0.7, x), k(dur - 0.6, x, "in"), k(dur, -700)]}),
        shape("Dot", "ellipse", x + 55, y, 70, 70, "#FFFFFF", keys={
            "scale_x": [k(0.5, 0, "bezier", BACK), k(0.9, 1)], "scale_y": [k(0.5, 0, "bezier", BACK), k(0.9, 1)],
            "x": [k(dur - 0.6, x + 55, "in"), k(dur, -645)]}),
        text("Name", name, x + 115, y - 2, 52, "#FFFFFF", ax=0, align="left", keys={
            "opacity": fade(0.55, dur - 0.4, 0.3), "x": [k(0.55, x + 145), k(1.0, x + 115), k(dur - 0.6, x + 115, "in"), k(dur, -585)]}),
        text("Role", role, x + 20, y + 85, 34, "#E0F2FE", ax=0, align="left", shadow_opacity=0.5, shadow_blur=6, keys={
            "opacity": fade(0.9, dur - 0.4, 0.3), "y": [k(0.9, y + 60), k(1.3, y + 85)]}),
    ], dur=dur)


def lower_news(name="ঢাকা থেকে সরাসরি", role="BREAKING · আজকের প্রধান খবর", accent="#DC2626", dur=6.0):
    x, y = 0, 860
    return _with_reveal(comp("News Strip Lower Third", [
        shape("Top", "rect", x, y, 1180, 96, accent, ax=0, keys={"reveal": [k(0, 0, "bezier", SMOOTH), k(0.6, 1), k(dur - 0.5, 1, "in"), k(dur, 0)]}),
        shape("Bottom", "rect", x, y + 96, 1380, 66, "#0F172A", ax=0, ay=0, keys={"reveal": [k(0.2, 0, "bezier", SMOOTH), k(0.85, 1), k(dur - 0.5, 1, "in"), k(dur, 0)]}),
        text("Headline", name, 70, y, 56, "#FFFFFF", ax=0, align="left", keys={"opacity": fade(0.5, dur - 0.4, 0.25)}),
        text("Ticker", role, 72, y + 129, 32, "#E5E7EB", ax=0, align="left", keys={
            "opacity": fade(0.75, dur - 0.4, 0.25), "x": [k(0.75, 120), k(1.2, 72)]}),
    ], dur=dur), {"Top": "left", "Bottom": "left"})


def lower_minimal(name="নাজমুস সাকিব", role="SX Studio", accent="#FACC15", dur=5.0):
    x, y = 140, 880
    return _with_reveal(comp("Minimal Line Lower Third", [
        shape("Line", "rect", x, y, 6, 130, accent, radius=3, keys={
            "scale_y": [k(0, 0, "bezier", SMOOTH), k(0.45, 1), k(dur - 0.4, 1, "in"), k(dur, 0)]}),
        text("Name", name, x + 28, y - 24, 58, "#FFFFFF", ax=0, align="left", shadow_opacity=0.5, shadow_blur=8, keys={
            "reveal": [k(0.35, 0, "bezier", SMOOTH), k(1.0, 1), k(dur - 0.6, 1, "in"), k(dur - 0.1, 0)]}),
        text("Role", role, x + 30, y + 36, 32, accent, ax=0, align="left", letter_spacing=3, keys={
            "reveal": [k(0.55, 0, "bezier", SMOOTH), k(1.2, 1), k(dur - 0.6, 1, "in"), k(dur - 0.1, 0)]}),
    ], dur=dur), {"Name": "left", "Role": "left"})


# ---------------- Callouts ----------------
def callout_pointer(label="এখানে ক্লিক করুন", accent="#22C55E", tx=1000.0, ty=600.0, dur=4.0):
    return comp("Pointer Callout", [
        shape("Ring", "ellipse", tx, ty, 120, 120, accent, fill=False, stroke_width=8, stroke_color=accent, keys={
            "scale_x": [k(0, 0, "bezier", BACK), k(0.45, 1)], "scale_y": [k(0, 0, "bezier", BACK), k(0.45, 1)],
            "opacity": fade(0, dur, 0.2)}),
        shape("Dot", "ellipse", tx, ty, 26, 26, accent, keys={"opacity": fade(0.1, dur, 0.2)}),
        shape("Line", "rect", tx + 60, ty - 6, 260, 6, accent, ax=0, rotation=-28, keys={
            "scale_x": [k(0.35, 0, "bezier", SMOOTH), k(0.8, 1)], "opacity": fade(0.35, dur, 0.2)}),
        shape("Label box", "rect", tx + 280, ty - 175, 420, 96, "#0F172A", ax=0, radius=16, stroke_width=4,
              stroke_color=accent, keys={"scale_x": [k(0.7, 0, "bezier", BACK), k(1.1, 1)], "opacity": fade(0.7, dur, 0.2)}),
        text("Label", label, tx + 490, ty - 175, 44, "#FFFFFF", keys={"opacity": fade(0.95, dur, 0.25)}),
    ], dur=dur)


def callout_box(label="গুরুত্বপূর্ণ", accent="#F97316", dur=4.0):
    return comp("Highlight Box Callout", [
        shape("Frame", "rect", 960, 520, 620, 340, accent, fill=False, stroke_width=8, stroke_color=accent, radius=18, keys={
            "scale_x": [k(0, 1.25, "bezier", SMOOTH), k(0.5, 1)], "scale_y": [k(0, 1.25, "bezier", SMOOTH), k(0.5, 1)],
            "opacity": fade(0, dur, 0.3)}),
        shape("Tag", "rect", 650, 350, 300, 70, accent, ax=0, radius=12, keys={
            "scale_x": [k(0.4, 0, "bezier", BACK), k(0.8, 1)], "opacity": fade(0.4, dur, 0.2)}),
        text("Tag text", label, 800, 350, 40, "#FFFFFF", keys={"opacity": fade(0.65, dur, 0.2)}),
    ], dur=dur)


def callout_arrow(label="এটা দেখুন", accent="#E11D48", dur=4.0):
    return comp("Arrow Note Callout", [
        shape("Shaft", "rect", 700, 540, 300, 14, accent, ax=0, radius=7, keys={
            "scale_x": [k(0.2, 0, "bezier", SMOOTH), k(0.7, 1)], "opacity": fade(0.2, dur, 0.2)}),
        shape("Head", "triangle", 1000, 540, 70, 70, accent, ax=0.2, keys={
            "x": [k(0.2, 700, "bezier", SMOOTH), k(0.7, 1000), k(1.2, 1015, "in_out"), k(1.7, 1000, "in_out"),
                  k(2.2, 1015, "in_out"), k(2.7, 1000)], "opacity": fade(0.2, dur, 0.2)}),
        text("Note", label, 690, 540, 58, "#FFFFFF", ax=1, align="right", stroke_width=6, stroke_color=accent, keys={
            "opacity": fade(0.5, dur, 0.25), "x": [k(0.5, 650), k(0.9, 690)]}),
    ], dur=dur)


# ---------------- Social Media Graphics ----------------
def social_follow(label="Subscribe", accent="#EF4444", dur=4.0):
    return comp("Subscribe Button", [
        shape("Button", "rect", 960, 900, 420, 110, accent, radius=55, keys={
            "scale_x": [k(0.1, 0, "bezier", BACK), k(0.55, 1), k(1.6, 1, "in_out"), k(1.75, 0.92, "in_out"), k(1.95, 1),
                        k(dur - 0.4, 1, "in"), k(dur, 0)],
            "scale_y": [k(0.1, 0, "bezier", BACK), k(0.55, 1), k(1.6, 1, "in_out"), k(1.75, 0.92, "in_out"), k(1.95, 1),
                        k(dur - 0.4, 1, "in"), k(dur, 0)],
            "color": [k(1.6, accent, "linear"), k(1.75, "#4B5563", "hold"), k(dur, "#4B5563")]}),
        text("Label", label, 960, 900, 54, "#FFFFFF", keys={"opacity": [k(0.35, 0), k(0.6, 1), k(dur - 0.45, 1, "in"), k(dur - 0.2, 0)]}),
        shape("Cursor", "triangle", 1180, 1000, 46, 56, "#FFFFFF", rotation=-120, stroke_width=3, stroke_color="#111827", keys={
            "x": [k(0.8, 1400, "bezier", SMOOTH), k(1.5, 1110)], "y": [k(0.8, 1080, "bezier", SMOOTH), k(1.5, 930)],
            "opacity": fade(0.8, dur - 0.3, 0.2)}),
    ], dur=dur)


def social_reel_hook(line1="৩টা ভুল", line2="যা সবাই করে", accent="#FACC15", dur=4.0):
    return comp("Reel Hook (9:16)", [
        shape("Box 1", "rect", 540, 760, 760, 170, accent, radius=20, rotation=-3, keys={
            "scale_x": [k(0, 0, "bezier", BACK), k(0.45, 1)], "opacity": fade(0, dur, 0.2)}),
        text("Line 1", line1, 540, 760, 120, "#111827", rotation=-3, keys={
            "scale_x": [k(0.2, 0.5, "bezier", BACK), k(0.6, 1)], "scale_y": [k(0.2, 0.5, "bezier", BACK), k(0.6, 1)],
            "opacity": fade(0.2, dur, 0.2)}),
        shape("Box 2", "rect", 540, 950, 840, 150, "#FFFFFF", radius=20, rotation=2, keys={
            "scale_x": [k(0.45, 0, "bezier", BACK), k(0.9, 1)], "opacity": fade(0.45, dur, 0.2)}),
        text("Line 2", line2, 540, 950, 92, "#111827", rotation=2, keys={"opacity": fade(0.7, dur, 0.2),
                                                                           "y": [k(0.7, 990), k(1.0, 950)]}),
    ], w=1080, h=1920, dur=dur)


def social_quote(quote="সৃজনশীলতা হলো বুদ্ধিমত্তার আনন্দ।", author="— Albert Einstein", bg="#1E1B4B", accent="#A78BFA", dur=6.0):
    return comp("Quote Card (1:1)", [
        text("Mark", "“", 540, 300, 260, accent, keys={"opacity": fade(0, dur, 0.6), "y": [k(0, 340), k(0.8, 300)]}),
        text("Quote", quote, 540, 540, 70, "#FFFFFF", max_width=860, line_spacing=1.35, keys={
            "opacity": fade(0.3, dur, 0.7), "blur": [k(0.3, 12), k(1.1, 0)]}),
        shape("Rule", "rect", 540, 760, 160, 4, accent, radius=2, keys={"scale_x": [k(1.0, 0, "bezier", SMOOTH), k(1.6, 1)]}),
        text("Author", author, 540, 820, 40, accent, letter_spacing=2, keys={"opacity": fade(1.2, dur, 0.5)}),
    ], w=1080, h=1080, dur=dur, bg=bg)


BUILTIN = [
    ("titles", "title-cinematic", title_cinematic), ("titles", "title-pop", title_pop),
    ("titles", "title-split", title_split), ("titles", "title-minimal", title_minimal),
    ("lower_thirds", "lt-clean", lower_clean), ("lower_thirds", "lt-pill", lower_pill),
    ("lower_thirds", "lt-news", lower_news), ("lower_thirds", "lt-minimal", lower_minimal),
    ("callouts", "co-pointer", callout_pointer), ("callouts", "co-box", callout_box), ("callouts", "co-arrow", callout_arrow),
    ("social", "so-follow", social_follow), ("social", "so-reel-hook", social_reel_hook), ("social", "so-quote", social_quote),
]


def builtin() -> list[dict]:
    out = []
    for cat, pid, fn in BUILTIN:
        c = fn()
        out.append({"id": pid, "name": c["name"], "category": cat, "builtin": True, "comp": c})
    return out


# ---------------- the user's own presets (JSON files) ----------------
def _dir() -> Path:
    d = settings.data_dir / "motion" / "presets"
    d.mkdir(parents=True, exist_ok=True)
    return d


def custom() -> list[dict]:
    out = []
    for f in sorted(_dir().glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
            out.append({"id": f.stem, "name": d["name"], "category": d.get("category", "custom"), "builtin": False,
                        "comp": C.clean(d["comp"]), "created_at": d.get("created_at")})
        except Exception:  # a broken file must not hide the others
            continue
    return out


def save_custom(name: str, category: str, composition: dict) -> dict:
    if category not in CATEGORY_IDS:
        category = "custom"
    c = C.clean(composition)
    pid = "u-" + uuid.uuid4().hex[:12]
    rec = {"name": (name.strip() or c["name"])[:120], "category": category, "comp": c,
           "created_at": time.strftime("%Y-%m-%dT%H:%M:%S")}
    (_dir() / f"{pid}.json").write_text(json.dumps(rec, ensure_ascii=False), encoding="utf-8")
    return {"id": pid, "builtin": False, **rec}


def delete_custom(pid: str) -> None:
    if not re.fullmatch(r"u-[0-9a-f]{12}", pid):
        raise ValueError("Built-in presets cannot be deleted")
    (_dir() / f"{pid}.json").unlink(missing_ok=True)


def from_graphic(g: dict) -> dict:
    """An old Motion Graphics template (lower third / title / callout form) as an editable composition."""
    kind, title, sub = g.get("kind"), g.get("title") or "Title", g.get("subtitle") or ""
    accent, color = g.get("accent") or "#7C3AED", g.get("text_color") or "#FFFFFF"
    dur = float(g.get("duration") or 4)
    if kind == "title":
        c = title_cinematic(title, sub, accent, color, dur)
    elif kind == "callout":
        c = callout_box(title, accent, dur)
    else:
        x = {"left": 120.0, "center": 600.0, "right": 1080.0}.get(g.get("position"), 120.0)
        c = lower_clean(title, sub, accent, color, g.get("box_color") or "#111827", x, dur)
    if g.get("font_id"):
        for lay in c["layers"]:
            if lay["type"] == "text":
                lay["text"]["font_id"] = g["font_id"]
    return C.clean(c)


# ---------------- saved compositions (the user's motion graphics projects) ----------------
def _comps() -> Path:
    d = settings.data_dir / "motion" / "compositions"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _comp_file(cid: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{12}", cid):
        raise ValueError("No such composition")
    return _comps() / f"{cid}.json"


def list_comps() -> list[dict]:
    out = []
    for f in sorted(_comps().glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            c = json.loads(f.read_text(encoding="utf-8"))
            out.append({"id": f.stem, "name": c.get("name"), "width": c.get("width"), "height": c.get("height"),
                        "duration": c.get("duration"), "layers": len(c.get("layers") or []),
                        "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(f.stat().st_mtime))})
        except Exception:
            continue
    return out


def get_comp(cid: str) -> dict:
    f = _comp_file(cid)
    if not f.exists():
        raise ValueError("No such composition")
    return C.clean(json.loads(f.read_text(encoding="utf-8")))


def save_comp(composition: dict, cid: str | None = None) -> dict:
    c = C.clean(composition)
    cid = cid or uuid.uuid4().hex[:12]
    f = _comp_file(cid)
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps(c, ensure_ascii=False), encoding="utf-8")
    tmp.replace(f)  # never a half-written project file
    return {"id": cid, "comp": c}


def delete_comp(cid: str) -> None:
    _comp_file(cid).unlink(missing_ok=True)
