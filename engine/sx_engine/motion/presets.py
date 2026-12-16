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
    ("social", "Social Media Graphics", 1), ("infographics", "Infographics", 1), ("logo", "Logo Animation", 1),
    ("shapes", "Shape Animation", 1), ("3d", "3D Motion Graphics", 1), ("transitions", "Motion Transitions", 1),
    ("backgrounds", "Animated Backgrounds", 1), ("particles", "Particle Effects", 1), ("text", "Text Animation", 1),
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
POP = [0.34, 1.56, 0.64, 1]        # overshoots a little, then settles


def text(name: str, txt: str, x: float, y: float, size: float, color: str = "#FFFFFF", *, ax: float = 0.5,
         ay: float = 0.5, keys: dict | None = None, start: float = 0, end: float | None = None, **style) -> dict:
    return {"name": name, "type": "text", "start": start, "end": end,
            "effects": style.pop("effects", {}), "motion_blur": style.pop("motion_blur", False),
            "text": {"text": txt, "size": size, "color": color, **style},
            "transform": {"x": x, "y": y, "anchor_x": ax, "anchor_y": ay}, "keys": keys or {}}


def shape(name: str, kind: str, x: float, y: float, w: float, h: float, color: str, *, ax: float = 0.5, ay: float = 0.5,
          radius: float = 0, keys: dict | None = None, start: float = 0, end: float | None = None,
          fill: bool = True, stroke_width: float = 0, stroke_color: str = "#FFFFFF", sweep: float = 360,
          start_angle: float = -90, clip: bool = False, **tf) -> dict:
    return {"name": name, "type": "shape", "start": start, "end": end, "clip": clip, "motion_blur": tf.pop("motion_blur", False),
            "shape": {"kind": kind, "w": w, "h": h, "radius": radius, "color": color, "fill": fill,
                      "stroke_width": stroke_width, "stroke_color": stroke_color, "sweep": sweep, "start_angle": start_angle},
            "transform": {"x": x, "y": y, "anchor_x": ax, "anchor_y": ay, **tf}, "keys": keys or {}}


def image(name: str, asset_id: str, x: float, y: float, scale: float = 1.0, *, keys: dict | None = None,
          start: float = 0, end: float | None = None) -> dict:
    return {"name": name, "type": "image", "start": start, "end": end, "image": {"asset_id": asset_id},
            "transform": {"x": x, "y": y, "scale_x": scale, "scale_y": scale}, "keys": keys or {}}


def counter(name: str, to: float, x: float, y: float, size: float, color: str = "#FFFFFF", *, t0: float = 0.3,
            t1: float = 2.0, frm: float = 0, decimals: int = 0, prefix: str = "", suffix: str = "", bengali: bool = True,
            **kw) -> dict:
    lay = text(name, "", x, y, size, color, counter={"value": to, "decimals": decimals, "prefix": prefix, "suffix": suffix,
                                                      "bengali": bengali, "group": True}, **kw)
    lay["keys"]["count"] = [k(t0, frm), k(t1, to)]
    return lay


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


# ---------------- Infographics ----------------
def info_ring(value=75, label="কাজ সম্পন্ন", accent="#22D3EE", dur=5.0):
    sweep = 360 * value / 100
    return comp("Progress Ring", [
        shape("Track", "arc", 960, 500, 380, 380, "#000000", fill=False, stroke_width=30, stroke_color="#1F2937",
              keys={"opacity": fade(0, dur, 0.4)}),
        shape("Progress", "arc", 960, 500, 380, 380, "#000000", fill=False, stroke_width=30, stroke_color=accent, sweep=sweep,
              keys={"sweep": [k(0.3, 0, "bezier", SMOOTH), k(2.0, sweep)], "opacity": fade(0, dur, 0.4)}),
        counter("Number", value, 960, 500, 120, suffix="%", t0=0.3, t1=2.0, keys={"opacity": fade(0.2, dur, 0.4)}),
        text("Label", label, 960, 770, 54, "#E5E7EB", keys={"opacity": fade(0.9, dur), "y": [k(0.9, 800), k(1.5, 770)]}),
    ], dur=dur)


def info_bars(title="মাসিক ভিউ (হাজার)", values=(42, 68, 55, 90), labels=("জানু", "ফেব্রু", "মার্চ", "এপ্রিল"),
              accent="#8B5CF6", dur=6.0):
    top, base_y, max_h, gap = 200, 860, 520, 260
    x0 = 960 - gap * (len(values) - 1) / 2
    layers = [text("Title", title, 960, 140, 64, "#FFFFFF", keys={"opacity": fade(0, dur), "y": [k(0, 170), k(0.6, 140)]}),
              shape("Baseline", "rect", 960, base_y, gap * len(values), 4, "#475569", radius=2,
                    keys={"scale_x": [k(0.1, 0, "bezier", SMOOTH), k(0.8, 1)], "opacity": fade(0, dur)})]
    top_v = max(values)
    for i, (v, lab) in enumerate(zip(values, labels)):
        x, h, t = x0 + gap * i, max_h * v / top_v, 0.5 + 0.25 * i
        layers += [
            shape(f"Bar {i + 1}", "rect", x, base_y - 2, 150, h, accent, ay=1, radius=14,
                  keys={"h": [k(t, 0, "bezier", SMOOTH), k(t + 1.2, h)], "opacity": fade(t, dur, 0.2)}),
            counter(f"Value {i + 1}", v, x, base_y - h - 46, 48, t0=t, t1=t + 1.2,
                    keys={"y": [k(t, base_y - 46, "bezier", SMOOTH), k(t + 1.2, base_y - h - 46)], "opacity": fade(t, dur, 0.2)}),
            text(f"Label {i + 1}", lab, x, base_y + 50, 40, "#CBD5E1", keys={"opacity": fade(t, dur)}),
        ]
    return comp("Bar Chart", layers, dur=dur)


def info_stat(value=12500, label="নতুন সাবস্ক্রাইবার", accent="#F59E0B", dur=5.0):
    return comp("Big Number", [
        counter("Number", value, 960, 480, 220, accent, suffix="+", t0=0.2, t1=2.2,
                keys={"opacity": fade(0.1, dur, 0.4), "scale_x": [k(0.1, 0.8, "bezier", BACK), k(0.8, 1)],
                      "scale_y": [k(0.1, 0.8, "bezier", BACK), k(0.8, 1)]}),
        shape("Line", "rect", 960, 640, 520, 6, accent, radius=3, keys={"scale_x": [k(0.8, 0, "bezier", SMOOTH), k(1.6, 1)],
                                                                       "opacity": fade(0.8, dur)}),
        text("Label", label, 960, 720, 64, "#FFFFFF", keys={"opacity": fade(1.0, dur), "y": [k(1.0, 750), k(1.6, 720)]}),
    ], dur=dur)


def info_pie(parts=((50, "ভিডিও", "#8B5CF6"), (30, "রিলস", "#22D3EE"), (20, "লাইভ", "#F59E0B")), title="কনটেন্ট ভাগ", dur=6.0):
    layers = [text("Title", title, 960, 130, 64, "#FFFFFF", keys={"opacity": fade(0, dur)})]
    a, t = -90.0, 0.4
    for i, (pct, name, col) in enumerate(parts):
        sw = 360 * pct / 100
        layers += [
            shape(f"Slice {i + 1}", "arc", 760, 560, 560, 560, col, start_angle=a, sweep=sw,
                  keys={"sweep": [k(t, 0, "out"), k(t + 0.7, sw)], "opacity": fade(t, dur, 0.1)}),
            shape(f"Dot {i + 1}", "ellipse", 1180, 440 + i * 110, 36, 36, col, keys={"opacity": fade(t + 0.3, dur)}),
            text(f"Name {i + 1}", f"{name}  ", 1220, 440 + i * 110, 48, "#E5E7EB", ax=0, keys={"opacity": fade(t + 0.3, dur)}),
            counter(f"Percent {i + 1}", pct, 1560, 440 + i * 110, 48, col, ax=1, suffix="%", t0=t, t1=t + 0.7,
                    keys={"opacity": fade(t + 0.3, dur)}),
        ]
        a, t = a + sw, t + 0.7
    return comp("Pie Chart", layers, dur=dur)


# ---------------- Logo Animation ----------------
LOGO = "builtin:sx-logo"


def logo_shine(tag="SX STUDIO", accent="#A78BFA", dur=4.0):
    return comp("Logo Shine", [
        image("Logo", LOGO, 960, 470, 0.8, keys={"scale_x": [k(0.1, 0, "bezier", BACK), k(0.8, 0.8)],
                                                 "scale_y": [k(0.1, 0, "bezier", BACK), k(0.8, 0.8)],
                                                 "opacity": [k(0.1, 0), k(0.3, 1), k(dur - 0.4, 1, "in"), k(dur, 0)]}),
        shape("Shine", "rect", 560, 470, 90, 700, "#FFFFFF", rotation=20, clip=True,
              keys={"x": [k(1.0, 560, "in_out"), k(1.9, 1360)], "opacity": [k(1.0, 0.55)]}),
        text("Name", tag, 960, 800, 64, "#FFFFFF", letter_spacing=14, keys={"opacity": fade(1.2, dur), "y": [k(1.2, 830), k(1.8, 800)]}),
        shape("Line", "rect", 960, 860, 260, 4, accent, radius=2, keys={"scale_x": [k(1.5, 0, "bezier", SMOOTH), k(2.2, 1)],
                                                                       "opacity": fade(1.5, dur)}),
    ], dur=dur)


def logo_ring(tag="আপনার ব্র্যান্ড", accent="#C084FC", dur=4.0):
    return comp("Logo Ring Burst", [
        shape("Ring", "arc", 960, 480, 520, 520, "#000000", fill=False, stroke_width=10, stroke_color=accent, sweep=360,
              keys={"sweep": [k(0, 0, "bezier", SMOOTH), k(1.1, 360)], "rotation": [k(0, -90), k(1.1, 0)],
                    "opacity": fade(0, dur, 0.3)}),
        shape("Burst", "ellipse", 960, 480, 520, 520, "#000000", fill=False, stroke_width=6, stroke_color=accent,
              keys={"scale_x": [k(1.0, 1), k(1.8, 1.5)], "scale_y": [k(1.0, 1), k(1.8, 1.5)], "opacity": [k(1.0, 0.8), k(1.8, 0)]}),
        image("Logo", LOGO, 960, 480, 0.75, keys={"scale_x": [k(0.5, 0, "bezier", BACK), k(1.2, 0.75)],
                                                  "scale_y": [k(0.5, 0, "bezier", BACK), k(1.2, 0.75)],
                                                  "rotation": [k(0.5, -25, "bezier", SMOOTH), k(1.2, 0)],
                                                  "opacity": [k(0.5, 0), k(0.7, 1), k(dur - 0.4, 1, "in"), k(dur, 0)]}),
        text("Tagline", tag, 960, 840, 60, "#FFFFFF", keys={"opacity": fade(1.3, dur), "reveal": [k(1.3, 0, "out"), k(2.0, 1)]}),
    ], dur=dur)


def logo_minimal(tag="SX STUDIO", accent="#FFFFFF", dur=4.0):
    c = comp("Logo Blur Reveal", [
        image("Logo", LOGO, 960, 470, 0.7, keys={"blur": [k(0, 30), k(1.0, 0)], "opacity": fade(0, dur, 0.6),
                                                 "scale_x": [k(0, 0.85, "bezier", SMOOTH), k(1.6, 0.7)],
                                                 "scale_y": [k(0, 0.85, "bezier", SMOOTH), k(1.6, 0.7)]}),
        text("Name", tag, 960, 790, 56, accent, letter_spacing=20,
             keys={"opacity": fade(0.9, dur), "reveal": [k(0.9, 0, "bezier", SMOOTH), k(1.8, 1)]}),
    ], dur=dur)
    return _with_reveal(c, {"Name": "center"})


# ---------------- Shape Animation ----------------
def shape_burst(colors=("#8B5CF6", "#22D3EE", "#F472B6", "#FACC15"), dur=3.0):
    layers = []
    for i, col in enumerate(colors):
        t = 0.12 * i
        layers.append(shape(f"Ring {i + 1}", "ellipse", 960, 540, 300, 300, "#000000", fill=False, stroke_width=14 - 2 * i,
                            stroke_color=col, keys={"scale_x": [k(t, 0, "out"), k(t + 1.2, 1.3 + 0.5 * i)],
                                                    "scale_y": [k(t, 0, "out"), k(t + 1.2, 1.3 + 0.5 * i)],
                                                    "opacity": [k(t, 1), k(t + 0.7, 1, "in"), k(t + 1.3, 0)]}))
    layers.append(shape("Core", "ellipse", 960, 540, 120, 120, colors[0], keys={
        "scale_x": [k(0, 0, "bezier", BACK), k(0.5, 1), k(dur - 0.4, 1, "in"), k(dur, 0)],
        "scale_y": [k(0, 0, "bezier", BACK), k(0.5, 1), k(dur - 0.4, 1, "in"), k(dur, 0)]}))
    return comp("Shape Burst", layers, dur=dur)


def shape_orbit(colors=("#A78BFA", "#22D3EE", "#F472B6"), dur=4.0):
    layers = [shape("Center", "ellipse", 960, 540, 90, 90, "#FFFFFF", keys={"opacity": fade(0, dur, 0.4)})]
    for i, col in enumerate(colors):
        r0, size, radius = 0.5 + i * 0.25, 46 - 8 * i, 200 + 100 * i
        # the anchor sits `radius` left of the dot, on the centre: turning the layer moves the dot round it
        layers.append(shape(f"Moon {i + 1}", "ellipse", 960, 540, size, size, col, ax=0.5 - radius / size,
                            keys={"rotation": [k(0, 120 * i, "linear"), k(dur, 120 * i + 360 * r0 * (1 if i % 2 == 0 else -1))],
                                  "opacity": fade(0, dur, 0.4)}))
    return comp("Orbit Dots", layers, dur=dur)


def shape_bars(colors=("#7C3AED", "#A78BFA", "#22D3EE", "#F472B6", "#FACC15"), dur=3.0):
    layers = []
    for i, col in enumerate(colors):
        t = 0.08 * i
        layers.append(shape(f"Bar {i + 1}", "rect", 760 + 100 * i, 640, 60, 360, col, ay=1, radius=30, keys={
            "scale_y": [k(t, 0, "bezier", BACK), k(t + 0.6, 1), k(t + 1.1, 0.4, "in_out"), k(t + 1.6, 1), k(dur - 0.5 + t * 0.5, 1, "in"),
                        k(dur, 0)]}))
    return comp("Bouncing Bars", layers, dur=dur)


# ---------------- Motion Transitions (transparent: lay them over a cut) ----------------
def trans_wipe(colors=("#7C3AED", "#22D3EE", "#0F172A"), dur=1.6):
    layers = []
    for i, col in enumerate(colors):
        t = 0.1 * i
        layers.append(shape(f"Panel {i + 1}", "rect", 960, 540, 1920, 1080, col, ax=0, keys={
            "x": [k(t, 1920, "bezier", [0.7, 0, 0.3, 1]), k(t + 0.65, 0), k(0.9 + t, 0, "bezier", [0.7, 0, 0.3, 1]), k(1.5 + t, -1920)]}))
    for lay in layers:
        lay["transform"]["anchor_x"] = 0
    return comp("Colour Wipe", layers, dur=dur)


def trans_circle(color="#7C3AED", dur=1.6):
    return comp("Circle Reveal", [
        shape("Circle", "ellipse", 960, 540, 2300, 2300, color, keys={
            "scale_x": [k(0, 0, "bezier", [0.7, 0, 0.3, 1]), k(0.7, 1), k(0.9, 1, "bezier", [0.7, 0, 0.3, 1]), k(1.6, 0)],
            "scale_y": [k(0, 0, "bezier", [0.7, 0, 0.3, 1]), k(0.7, 1), k(0.9, 1, "bezier", [0.7, 0, 0.3, 1]), k(1.6, 0)]}),
    ], dur=dur)


def trans_stripes(color="#F472B6", n=6, dur=1.6):
    h = 1080 / n
    layers = []
    for i in range(n):
        t = 0.05 * i
        layers.append(shape(f"Stripe {i + 1}", "rect", 0, h * i, 1920, h + 2, color, ax=0, ay=0, keys={
            "scale_x": [k(t, 0, "bezier", [0.7, 0, 0.3, 1]), k(t + 0.5, 1)],
            "x": [k(0.85 + t, 0, "bezier", [0.7, 0, 0.3, 1]), k(1.35 + t, 1920)]}))
    return comp("Stripes Swipe", layers, dur=dur)


# ---------------- Animated Backgrounds ----------------
def bg_glow(bg="#0B0B1E", colors=("#7C3AED", "#22D3EE", "#DB2777"), dur=8.0):
    spots = [(500, 380), (1400, 300), (1100, 800)]
    layers = []
    for i, ((x, y), col) in enumerate(zip(spots, colors)):
        layers.append(shape(f"Glow {i + 1}", "ellipse", x, y, 900, 900, col, opacity=0.55, blur=160, keys={
            "x": [k(0, x, "in_out"), k(dur / 2, x + (180 if i % 2 else -180), "in_out"), k(dur, x)],
            "y": [k(0, y, "in_out"), k(dur / 2, y + (-120 if i else 140), "in_out"), k(dur, y)]}))
    return comp("Gradient Glow (loops)", layers, dur=dur, bg=bg)


def bg_shapes(bg="#111827", colors=("#8B5CF6", "#22D3EE", "#F472B6", "#FACC15", "#34D399"), dur=8.0):
    import random
    rnd = random.Random(7)  # fixed: the same every time
    layers = []
    for i in range(10):
        col = colors[i % len(colors)]
        kind = ("rect", "ellipse", "triangle")[i % 3]
        x, y, s = rnd.uniform(100, 1820), rnd.uniform(100, 980), rnd.uniform(40, 120)
        layers.append(shape(f"Shape {i + 1}", kind, x, y, s, s, col, radius=s * 0.2, fill=i % 2 == 0, stroke_width=0 if i % 2 == 0 else 6,
                            stroke_color=col, opacity=0.35, keys={
                                "rotation": [k(0, 0, "linear"), k(dur, 360 if i % 2 else -360)],
                                "y": [k(0, y, "in_out"), k(dur / 2, y - 60, "in_out"), k(dur, y)]}))
    return comp("Floating Shapes (loops)", layers, dur=dur, bg=bg)


def bg_bokeh(bg="#0A0A1F", color="#C4B5FD", dur=8.0):
    import random
    rnd = random.Random(3)
    layers = []
    for i in range(14):
        x, y, s = rnd.uniform(0, 1920), rnd.uniform(0, 1080), rnd.uniform(60, 220)
        layers.append(shape(f"Light {i + 1}", "ellipse", x, y, s, s, color, opacity=rnd.uniform(0.12, 0.35), blur=s * 0.15, keys={
            "x": [k(0, x, "in_out"), k(dur / 2, x + rnd.uniform(-90, 90), "in_out"), k(dur, x)],
            "y": [k(0, y, "in_out"), k(dur / 2, y + rnd.uniform(-60, 60), "in_out"), k(dur, y)]}))
    return comp("Bokeh Lights (loops)", layers, dur=dur, bg=bg)


# ---------------- Text Animation ----------------
def text_typewriter(line="টাইপ হচ্ছে একটি একটি করে...", color="#FFFFFF", dur=4.0):
    c = comp("Typewriter", [
        text("Text", line, 960, 540, 84, color, keys={"reveal": [k(0.2, 0, "linear"), k(2.2, 1)], "opacity": [k(dur - 0.4, 1, "in"), k(dur, 0)]}),
        shape("Cursor", "rect", 960, 540, 6, 100, "#A78BFA", keys={"opacity": [k(0, 1, "hold"), k(0.4, 0, "hold"), k(0.8, 1, "hold"), k(1.2, 0, "hold"),
                                                                                k(1.6, 1, "hold"), k(2.0, 0, "hold"), k(2.4, 1, "hold"), k(2.8, 0, "hold"),
                                                                                k(3.2, 1, "hold"), k(3.6, 0, "hold")]}),
    ], dur=dur)
    txt, cur = c["layers"]
    try:  # the cursor runs along the text as it is typed: from its left edge to its right edge
        img, kk, _ = C.text_image(txt)
        half = img.width / kk / 2 - 4 * 1
    except Exception:
        half = 400
    cur["keys"]["x"] = [{"t": 0.2, "v": 960 - half, "ease": "linear"}, {"t": 2.2, "v": 960 + half + 8, "ease": "linear"}]
    return c


def text_words(words=("এক", "দুই", "তিন!"), colors=("#FFFFFF", "#FACC15", "#F472B6"), dur=3.5):
    layers, x0, gap = [], 960 - 300 * (len(words) - 1) / 2, 300
    for i, (w, col) in enumerate(zip(words, colors)):
        t = 0.25 + 0.35 * i
        layers.append(text(f"Word {i + 1}", w, x0 + gap * i, 540, 130, col, shadow_opacity=0.4, shadow_blur=14, keys={
            "scale_x": [k(t, 0, "bezier", BACK), k(t + 0.45, 1)], "scale_y": [k(t, 0, "bezier", BACK), k(t + 0.45, 1)],
            "rotation": [k(t, -12, "out"), k(t + 0.45, 0)], "opacity": [k(t, 0), k(t + 0.1, 1), k(dur - 0.3, 1, "in"), k(dur, 0)]}))
    return comp("Word Pop", layers, dur=dur)


def text_rise(line1="নতুন ভিডিও", line2="প্রতি শুক্রবার", color="#FFFFFF", accent="#22D3EE", dur=4.0):
    c = comp("Rise & Fade Lines", [
        text("Line 1", line1, 960, 490, 110, color, keys={"y": [k(0.1, 560, "bezier", SMOOTH), k(0.9, 490)], "reveal": [k(0.1, 0, "bezier", SMOOTH), k(0.9, 1)],
                                                         "opacity": [k(dur - 0.5, 1, "in"), k(dur, 0)], "blur": [k(0.1, 10), k(0.7, 0)]}),
        text("Line 2", line2, 960, 610, 64, accent, letter_spacing=4, keys={"y": [k(0.4, 680, "bezier", SMOOTH), k(1.2, 610)],
                                                                            "reveal": [k(0.4, 0, "bezier", SMOOTH), k(1.2, 1)], "opacity": [k(dur - 0.5, 1, "in"), k(dur, 0)]}),
    ], dur=dur)
    return _with_reveal(c, {"Line 1": "up", "Line 2": "up"})


# ---------------- 3D Motion Graphics ----------------
def glow(color: str = "", radius: float = 20, strength: float = 1.0) -> dict:
    return {"glow": {"on": True, "color": color, "radius": radius, "strength": strength}}


def drop(dy: float = 24, blur: float = 28, opacity: float = 0.55) -> dict:
    return {"shadow": {"on": True, "color": "#000000", "opacity": opacity, "blur": blur, "dx": 0, "dy": dy}}


def particles(name: str, x: float, y: float, *, start: float = 0, end: float | None = None, effects: dict | None = None,
              keys: dict | None = None, **p) -> dict:
    return {"name": name, "type": "particles", "start": start, "end": end, "particles": p, "effects": effects or {},
            "transform": {"x": x, "y": y}, "keys": keys or {}}


def d3_flip_title(title="নতুন অধ্যায়", sub="SX STUDIO · 3D", accent="#A78BFA", dur=4.5):
    t = text("Title", title, 960, 500, 150, "#FFFFFF", keys={"rotate_y": [k(0.2, -95, "bezier", BACK), k(1.2, 0)],
                                                                "opacity": [k(0.2, 0), k(0.35, 1), k(dur - 0.4, 1, "in"), k(dur, 0)]})
    t["effects"] = glow(accent, 22, 1.2)
    t["transform"]["perspective"] = 1200
    s = text("Sub", sub, 960, 650, 44, accent, letter_spacing=12, keys={"rotate_x": [k(0.8, 90, "bezier", SMOOTH), k(1.6, 0)],
                                                                         "opacity": [k(0.8, 0), k(1.0, 1), k(dur - 0.4, 1, "in"), k(dur, 0)]})
    return comp("3D Flip Title", [t, s], dur=dur)


def d3_card_spin(tag="SX STUDIO", accent="#7C3AED", dur=4.0):
    card = shape("Card", "rect", 960, 470, 440, 440, accent, radius=60,
                 keys={"rotate_y": [k(0.0, -180, "bezier", SMOOTH), k(1.6, 0), k(dur, 20, "in_out")],
                       "opacity": [k(0, 0), k(0.25, 1), k(dur - 0.3, 1, "in"), k(dur, 0)]})
    card["effects"] = drop(40, 40, 0.6)
    logo = image("Logo", LOGO, 960, 470, 0.7, keys={"rotate_y": [k(0.0, -180, "bezier", SMOOTH), k(1.6, 0), k(dur, 20, "in_out")],
                                                    "opacity": [k(0, 0), k(0.25, 1), k(dur - 0.3, 1, "in"), k(dur, 0)]})
    name = text("Name", tag, 960, 820, 64, "#FFFFFF", letter_spacing=14,
                keys={"rotate_x": [k(1.2, -90, "bezier", BACK), k(2.0, 0)], "opacity": [k(1.2, 0), k(1.4, 1), k(dur - 0.3, 1, "in"), k(dur, 0)]})
    return comp("3D Card Spin", [card, logo, name], dur=dur, bg="#0B0B1E")


def d3_tilt_lower(name="নাজমুস সাকিব", role="ক্রিয়েটর · SX Studio", accent="#22D3EE", dur=5.0):
    tilt = {"rotate_x": [k(0.2, -90, "bezier", BACK), k(1.0, 0), k(dur - 0.8, 0, "in"), k(dur - 0.1, 90)]}
    bar = shape("Bar", "rect", 160, 840, 760, 150, "#111827", ax=0, ay=0.5, radius=18, keys=dict(tilt))
    bar["effects"] = drop(18, 24, 0.5)
    acc = shape("Accent", "rect", 160, 840, 14, 150, accent, ax=0, ay=0.5, radius=7, keys=dict(tilt))
    n = text("Name", name, 210, 815, 62, "#FFFFFF", ax=0, keys=dict(tilt))
    r = text("Role", role, 210, 878, 34, accent, ax=0, keys=dict(tilt))
    for lay in (bar, acc, n, r):
        lay["transform"]["anchor_y"] = 0.5
    return comp("3D Tilt Lower Third", [bar, acc, n, r], dur=dur)


def d3_swing(title="দোল খাওয়া লেখা", accent="#F472B6", dur=4.0):
    sw = [k(0, -35, "in_out"), k(1.0, 35, "in_out"), k(2.0, -35, "in_out"), k(3.0, 35, "in_out"), k(4.0, -35, "in_out")]
    t = text("Title", title, 960, 540, 140, "#FFFFFF", keys={"rotate_y": sw[: int(dur) + 1],
                                                                "opacity": [k(0, 0), k(0.3, 1), k(dur - 0.3, 1, "in"), k(dur, 0)]})
    t["transform"]["perspective"] = 1000
    t["effects"] = {**glow(accent, 18, 1.0), **drop(30, 30, 0.5)}
    return comp("3D Swing Text", [t], dur=dur)


# ---------------- Particle Effects ----------------
def pt_confetti(title="অভিনন্দন!", colors=("#F472B6", "#A78BFA", "#22D3EE", "#FACC15", "#34D399"), dur=4.0):
    conf = dict(count=260, emit_time=0.25, direction=-90, spread=70, speed=1500, speed_var=0.45, gravity=1500, life=3.2,
                life_var=0.3, size=26, size_var=0.45, shape="confetti", colors=list(colors), spin=540, fade_in=0.02, fade_out=0.2)
    left = particles("Confetti left", 200, 1150, start=0.2, seed=11, **{**conf, "direction": -65})
    right = particles("Confetti right", 1720, 1150, start=0.2, seed=29, **{**conf, "direction": -115})
    t = text("Title", title, 960, 520, 150, "#FFFFFF", keys={"scale_x": [k(0.3, 0, "bezier", BACK), k(0.9, 1)],
                                                                "scale_y": [k(0.3, 0, "bezier", BACK), k(0.9, 1)],
                                                                "opacity": [k(0.3, 1), k(dur - 0.4, 1, "in"), k(dur, 0)]})
    t["effects"] = drop(10, 20, 0.45)
    return comp("Confetti Celebration", [t, left, right], dur=dur)


def pt_sparkle(title="জাদুকরী মুহূর্ত", accent="#FDE68A", dur=4.0):
    sp = particles("Sparkles", 960, 520, count=140, emit_time=dur - 1.2, emitter_w=1000, emitter_h=260, direction=-90, spread=360,
                   speed=40, speed_var=0.8, gravity=-20, life=1.2, life_var=0.5, size=30, size_var=0.6, size_end=0.0, shape="star",
                   colors=["#FFFFFF", accent, "#F0ABFC"], spin=120, fade_in=0.3, fade_out=0.5, seed=5, effects=glow("", 10, 1.5))
    t = text("Title", title, 960, 520, 130, "#FFFFFF", keys={"opacity": [k(0.2, 0), k(0.8, 1), k(dur - 0.5, 1, "in"), k(dur, 0)],
                                                                "blur": [k(0.2, 18), k(0.9, 0)]})
    t["effects"] = glow(accent, 26, 1.0)
    return comp("Sparkle Title", [t, sp], dur=dur, bg="#0B0B1E")


def pt_snow(dur=8.0):
    back = particles("Snow far", 960, -40, count=260, emit_time=dur, prewarm=True, emitter_w=2300, direction=90, spread=20,
                     speed=70, speed_var=0.4, gravity=0, wind=8, life=14, life_var=0.2, size=7, size_var=0.5, shape="circle",
                     colors=["#FFFFFF"], fade_in=0.02, fade_out=0.05, seed=3, keys={"blur": [k(0, 1.5)], "opacity": [k(0, 0.6)]})
    front = particles("Snow near", 960, -60, count=140, emit_time=dur, prewarm=True, emitter_w=2300, direction=90, spread=25,
                      speed=150, speed_var=0.4, gravity=0, wind=15, life=8, life_var=0.2, size=16, size_var=0.5, shape="circle",
                      colors=["#FFFFFF", "#E0F2FE"], fade_in=0.02, fade_out=0.05, seed=9)
    return comp("Snowfall (loop)", [back, front], dur=dur, bg="#0F172A")


def pt_embers(dur=8.0):
    e = particles("Embers", 960, 1120, count=220, emit_time=dur, prewarm=True, emitter_w=2000, direction=-90, spread=30,
                  speed=170, speed_var=0.6, gravity=-30, wind=20, life=6, life_var=0.4, size=10, size_var=0.6, size_end=0.2,
                  shape="circle", colors=["#F97316", "#FACC15", "#EF4444"], fade_in=0.1, fade_out=0.5, seed=17,
                  effects=glow("", 12, 2.0))
    return comp("Rising Embers (loop)", [e], dur=dur, bg="#120806")


def pt_fireworks(colors=("#F472B6", "#22D3EE", "#FACC15", "#A78BFA"), dur=5.0):
    lays = []
    spots = [(560, 380, 0.3), (1360, 320, 1.0), (960, 460, 1.8), (700, 300, 2.6), (1250, 420, 3.2)]
    for i, (x, y, t0) in enumerate(spots):
        lays.append(particles(f"Burst {i + 1}", x, y, start=t0, end=min(dur, t0 + 2.2), count=130, emit_time=0, direction=0,
                              spread=360, speed=420, speed_var=0.35, gravity=220, life=1.6, life_var=0.3, size=9, size_var=0.4,
                              size_end=0.3, shape="circle", colors=[colors[i % len(colors)], "#FFFFFF"], fade_in=0.0, fade_out=0.6,
                              seed=100 + i, effects=glow("", 10, 1.5)))
    return comp("Fireworks", lays, dur=dur, bg="#05050F")


def pt_fireworks_title(title="মহান বিজয় দিবস", accent="#22C55E", dur=5.0):
    c = pt_fireworks(colors=(accent, "#EF4444", "#FACC15", "#FFFFFF"), dur=dur)
    return comp("Fireworks Title", c["layers"] + [
        text("Title", title, 960, 820, 130, "#FFFFFF", stroke_width=6, stroke_color=accent, effects=glow(accent, 18, 1.0),
             animator=anim(by="letter", stagger=0.06, duration=0.6, dy=70, scale=0.6, opacity=0, ease="back"))], dur=dur, bg="#05050F")


# ---------------- Letter animation, lines that draw on, paths, motion blur ----------------
def anim(**a) -> dict:
    """A text animator (each letter / word comes in one after another)."""
    return {"on": True, **a}


def line(name: str, x: float, y: float, w: float, h: float, points: list, color: str, *, width: float = 12,
         arrow: str = "none", smooth: bool = True, closed: bool = False, t0: float = 0.2, t1: float = 1.2,
         start: float = 0, end: float | None = None, keys: dict | None = None, **tf) -> dict:
    """A line shape that draws itself on between t0 and t1."""
    return {"name": name, "type": "shape", "start": start, "end": end,
            "shape": {"kind": "path", "w": w, "h": h, "color": color, "fill": False, "stroke_width": width, "stroke_color": color,
                      "points": points, "smooth": smooth, "closed": closed, "arrow": arrow},
            "transform": {"x": x, "y": y, **tf}, "keys": {"draw_end": [k(t0, 0, "in_out"), k(t1, 1, "linear")], **(keys or {})}}


def tx_letter_rise(title="অক্ষরে অক্ষরে", color="#FFFFFF", accent="#22D3EE", dur=4.0):
    return comp("Letter Rise", [
        text("Title", title, 960, 540, 140, color, shadow_opacity=0.4, shadow_blur=14,
             animator=anim(by="letter", stagger=0.06, duration=0.6, dy=90, opacity=0, blur=8, ease="out", exit=True)),
        line("Underline", 960, 640, 620, 40, [[0.02, 0.6], [0.5, 0.35], [0.98, 0.55]], accent, width=10, t0=0.9, t1=1.6,
             keys={"draw_start": [k(dur - 0.6, 0, "in_out"), k(dur, 1)]}),
    ], dur=dur)


def tx_letter_pop(title="ধামাকা অফার!", color="#FACC15", dur=3.5):
    return comp("Letter Pop", [
        text("Title", title, 960, 540, 150, color, stroke_width=8, stroke_color="#111827",
             animator=anim(by="letter", stagger=0.05, duration=0.45, scale=0, opacity=0, ease="back", order="center")),
    ], dur=dur, bg="#111827")


def tx_blur_words(line1="শব্দে শব্দে ফুটে ওঠা লেখা", color="#FFFFFF", dur=4.0):
    return comp("Words Blur In", [
        text("Line", line1, 960, 540, 100, color, max_width=1500,
             animator=anim(by="word", stagger=0.18, duration=0.7, scale=1.25, opacity=0, blur=22, ease="out", exit=True)),
    ], dur=dur)


def tx_letter_spin(title="ঘূর্ণি", color="#F472B6", dur=3.5):
    return comp("Letter Spin", [
        text("Title", title, 960, 540, 170, color, effects={"glow": glow("", 18, 1.2)},
             animator=anim(by="letter", stagger=0.08, duration=0.7, rotation=-200, scale=0.2, opacity=0, ease="out", order="random")),
    ], dur=dur, bg="#0B0B1E")


def callout_draw_arrow(label="এখানে দেখুন", accent="#FACC15", dur=4.0):
    return comp("Hand-drawn Arrow", [
        line("Arrow", 980, 600, 520, 260, [[0.03, 0.85], [0.3, 0.2], [0.65, 0.75], [0.97, 0.15]], accent, width=12, arrow="end",
             t0=0.2, t1=1.1, keys={"opacity": [k(dur - 0.4, 1, "in"), k(dur, 0)]}),
        text("Note", label, 700, 740, 60, "#FFFFFF", stroke_width=6, stroke_color="#111827",
             animator=anim(by="letter", stagger=0.04, duration=0.4, dy=30, opacity=0, exit=True), start=0.9),
    ], dur=dur)


def callout_circle_mark(label="গুরুত্বপূর্ণ!", accent="#EF4444", dur=4.0):
    return comp("Circle It", [
        line("Circle", 960, 520, 520, 300, [[0.5, 0.06], [0.95, 0.45], [0.55, 0.95], [0.06, 0.55], [0.4, 0.1], [0.6, 0.08]], accent,
             width=10, t0=0.2, t1=1.0, keys={"draw_start": [k(dur - 0.6, 0, "in_out"), k(dur, 1)]}),
        text("Note", label, 960, 760, 64, accent, stroke_width=6, stroke_color="#FFFFFF",
             animator=anim(by="word", stagger=0.12, duration=0.45, scale=0, opacity=0, ease="back", exit=True), start=0.9),
    ], dur=dur)


def callout_underline(word="সবচেয়ে সহজ উপায়", accent="#22C55E", color="#FFFFFF", dur=4.0):
    return comp("Swoosh Underline", [
        text("Words", word, 960, 500, 110, color, keys={"opacity": fade(0.1, dur, 0.3)}),
        line("Swoosh", 960, 600, 760, 70, [[0.02, 0.55], [0.35, 0.85], [0.7, 0.6], [0.98, 0.2]], accent, width=14, t0=0.5, t1=1.2, keys={"draw_start": [k(dur - 0.6, 0, "in_out"), k(dur, 1)]}),
        line("Swoosh 2", 990, 625, 600, 50, [[0.04, 0.5], [0.5, 0.8], [0.97, 0.3]], accent, width=8, t0=0.9, t1=1.5, opacity=0.7, keys={"draw_start": [k(dur - 0.7, 0, "in_out"), k(dur - 0.1, 1)]}),
    ], dur=dur)


def shape_route(start_label="ঢাকা", end_label="চট্টগ্রাম", accent="#22D3EE", dur=5.0):
    pts = [[0.04, 0.85], [0.3, 0.3], [0.6, 0.7], [0.96, 0.15]]
    x, y, w, h = 960, 560, 1300, 520
    path = [[x - w / 2 + u * w, y - h / 2 + v * h] for u, v in pts]   # the same curve, in picture pixels
    return comp("Route on a Map", [
        line("Route", x, y, w, h, pts, accent, width=8, t0=0.4, t1=3.4, keys={"draw_end": [k(0.4, 0, "in_out"), k(3.4, 1)]}),
        shape("Start", "ellipse", path[0][0], path[0][1], 36, 36, "#FFFFFF", keys={"scale_x": [k(0, 0, "bezier", POP), k(0.4, 1)],
                                                                                "scale_y": [k(0, 0, "bezier", POP), k(0.4, 1)]}),
        shape("Traveller", "triangle", 0, 0, 70, 50, "#FACC15", start=0.4, motion_blur=True) | {
            "motion_path": {"on": True, "points": path, "smooth": True, "orient": True},
            "keys": {"path_pos": [k(0.4, 0, "in_out"), k(3.4, 1)]}},
        text("From", start_label, path[0][0], path[0][1] + 60, 52, "#FFFFFF", keys={"opacity": fade(0.2, dur, 0.3)}),
        text("To", end_label, path[-1][0], path[-1][1] - 60, 52, accent, start=3.2,
             animator=anim(by="letter", stagger=0.05, duration=0.4, dy=30, opacity=0)),
    ], dur=dur, bg="#0F172A")


def shape_fly_through(title="দ্রুত গতিতে", accent="#A78BFA", dur=3.0):
    return comp("Fly Through (motion blur)", [
        shape("Bar", "rect", 0, 540, 900, 22, accent, radius=11, motion_blur=True, keys={
            "x": [k(0.0, -600, "in_out"), k(0.8, 2500)]}),
        text("Title", title, 960, 540, 140, "#FFFFFF", motion_blur=True, keys={
            "x": [k(0.2, -700, "bezier", SMOOTH), k(0.8, 960), k(dur - 0.6, 960, "in"), k(dur, 2700)]}),
    ], dur=dur, bg="#0B0B1E")


BUILTIN = [
    ("titles", "title-cinematic", title_cinematic), ("titles", "title-pop", title_pop),
    ("titles", "title-split", title_split), ("titles", "title-minimal", title_minimal),
    ("lower_thirds", "lt-clean", lower_clean), ("lower_thirds", "lt-pill", lower_pill),
    ("lower_thirds", "lt-news", lower_news), ("lower_thirds", "lt-minimal", lower_minimal),
    ("callouts", "co-pointer", callout_pointer), ("callouts", "co-box", callout_box), ("callouts", "co-arrow", callout_arrow),
    ("social", "so-follow", social_follow), ("social", "so-reel-hook", social_reel_hook), ("social", "so-quote", social_quote),
    ("infographics", "ig-ring", info_ring), ("infographics", "ig-bars", info_bars), ("infographics", "ig-stat", info_stat),
    ("infographics", "ig-pie", info_pie),
    ("logo", "logo-shine", logo_shine), ("logo", "logo-ring", logo_ring), ("logo", "logo-minimal", logo_minimal),
    ("shapes", "sh-burst", shape_burst), ("shapes", "sh-orbit", shape_orbit), ("shapes", "sh-bars", shape_bars),
    ("transitions", "tr-wipe", trans_wipe), ("transitions", "tr-circle", trans_circle), ("transitions", "tr-stripes", trans_stripes),
    ("backgrounds", "bg-glow", bg_glow), ("backgrounds", "bg-shapes", bg_shapes), ("backgrounds", "bg-bokeh", bg_bokeh),
    ("text", "tx-typewriter", text_typewriter), ("text", "tx-words", text_words), ("text", "tx-rise", text_rise),
    ("3d", "3d-flip-title", d3_flip_title), ("3d", "3d-card-spin", d3_card_spin), ("3d", "3d-tilt-lower", d3_tilt_lower),
    ("3d", "3d-swing", d3_swing),
    ("particles", "pt-confetti", pt_confetti), ("particles", "pt-sparkle", pt_sparkle), ("particles", "pt-snow", pt_snow),
    ("particles", "pt-embers", pt_embers), ("particles", "pt-fireworks", pt_fireworks),
    ("particles", "pt-fireworks-title", pt_fireworks_title),
    ("text", "tx-letter-rise", tx_letter_rise), ("text", "tx-letter-pop", tx_letter_pop), ("text", "tx-blur-words", tx_blur_words),
    ("text", "tx-letter-spin", tx_letter_spin), ("callouts", "co-draw-arrow", callout_draw_arrow),
    ("callouts", "co-circle-mark", callout_circle_mark), ("callouts", "co-underline", callout_underline),
    ("shapes", "sh-route", shape_route), ("shapes", "sh-fly-through", shape_fly_through),
]


def clean_fields(c: dict, fields) -> list[dict]:
    """The texts a preset asks for when it is used ("Fill in"): [{layer_id, label}], text layers only, at most 12.
    None = every plain text layer, labelled with its layer name."""
    texts = {l["id"]: l for l in c["layers"] if l["type"] == "text" and not l["text"].get("counter")}
    if fields is None:
        return [{"layer_id": i, "label": l["name"]} for i, l in texts.items()][:12]
    out = []
    for f in fields if isinstance(fields, list) else []:
        if isinstance(f, dict) and f.get("layer_id") in texts and all(o["layer_id"] != f["layer_id"] for o in out):
            out.append({"layer_id": f["layer_id"], "label": str(f.get("label") or texts[f["layer_id"]]["name"])[:40]})
    return out[:12]


def builtin() -> list[dict]:
    out = []
    for cat, pid, fn in BUILTIN:
        c = fn()
        out.append({"id": pid, "name": c["name"], "category": cat, "builtin": True, "comp": c,
                    "fields": clean_fields(c, None)})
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
            c = C.clean(d["comp"])
            out.append({"id": f.stem, "name": d["name"], "category": d.get("category", "custom"), "builtin": False,
                        "comp": c, "fields": clean_fields(c, d.get("fields")), "created_at": d.get("created_at")})
        except Exception:  # a broken file must not hide the others
            continue
    return out


def save_custom(name: str, category: str, composition: dict, fields: list | None = None) -> dict:
    if category not in CATEGORY_IDS:
        category = "custom"
    c = C.clean(composition)
    pid = "u-" + uuid.uuid4().hex[:12]
    rec = {"name": (name.strip() or c["name"])[:120], "category": category, "comp": c, "fields": clean_fields(c, fields),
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
