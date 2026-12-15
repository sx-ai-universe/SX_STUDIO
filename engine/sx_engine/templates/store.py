"""Template library. Built-in templates are SX Studio's own designs (no third-party assets). User templates are
saved to templates.json in the data folder and only ever contain settings, never media or fonts."""
from __future__ import annotations

import io
import json
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image

from sx_engine.captions import burn as cburn
from sx_engine.core.config import settings
from sx_engine.motion import graphics as mg

CATEGORIES = {"captions": "Caption styles", "motion": "Motion graphics"}
BUILTIN_LICENSE = "SX Studio original design — free to use in your videos, including commercial work"
_lock = threading.Lock()

_CAP = {
    "Classic white": {"color": "#FFFFFF", "stroke_width": 4, "stroke_color": "#000000", "shadow_opacity": 0.6, "size": 64},
    "Yellow bold": {"color": "#FFD400", "stroke_width": 6, "stroke_color": "#000000", "shadow_opacity": 0.5, "size": 72},
    "Black box": {"color": "#FFFFFF", "stroke_width": 0, "shadow_opacity": 0, "background_color": "#000000", "background_opacity": 0.65, "size": 60},
    "Reel purple": {"color": "#FFFFFF", "stroke_width": 8, "stroke_color": "#7C3AED", "shadow_opacity": 0.7, "size": 90, "position_y": 0.7, "max_width": 0.85},
    "Karaoke reel": {"color": "#FFFFFF", "stroke_width": 8, "stroke_color": "#000000", "shadow_opacity": 0.6, "size": 88, "position_y": 0.72, "max_width": 0.85, "animation": "pop", "highlight_color": "#FFD400"},
    "Word by word": {"color": "#FFFFFF", "stroke_width": 6, "stroke_color": "#000000", "shadow_opacity": 0.6, "size": 76, "animation": "reveal", "highlight_color": "#22D3EE"},
    "News ticker": {"color": "#FFFFFF", "stroke_width": 0, "shadow_opacity": 0, "background_color": "#B91C1C", "background_opacity": 0.92, "background_radius": 4, "size": 58, "position_y": 0.9, "animation": "fade"},
}
_MG = {
    "Name tag (purple)": {"kind": "lower_third", "title": "আপনার নাম", "subtitle": "পরিচয় / চ্যানেলের নাম", "accent": "#7C3AED"},
    "Name tag (centre, orange)": {"kind": "lower_third", "title": "আপনার নাম", "subtitle": "পরিচয়", "accent": "#F59E0B", "position": "center"},
    "Big title": {"kind": "title", "title": "ভিডিওর শিরোনাম", "subtitle": "ছোট বর্ণনা", "accent": "#22D3EE"},
    "Chapter title": {"kind": "title", "title": "পর্ব ১", "subtitle": "শুরু করা যাক", "accent": "#A855F7", "duration": 3.0},
    "Subscribe callout": {"kind": "callout", "title": "সাবস্ক্রাইব করুন", "accent": "#DC2626"},
    "Like & share callout": {"kind": "callout", "title": "লাইক ও শেয়ার করুন", "accent": "#2563EB"},
}


def _builtin() -> list[dict]:
    out = []
    for name, d in _CAP.items():
        out.append({"id": "b-cap-" + name.lower().replace(" ", "-"), "name": name, "category": "captions", "builtin": True,
                    "license": BUILTIN_LICENSE, "data": d})
    for name, d in _MG.items():
        out.append({"id": "b-mg-" + name.lower().replace(" ", "-").replace("(", "").replace(")", "").replace(",", ""),
                    "name": name, "category": "motion", "builtin": True, "license": BUILTIN_LICENSE, "data": d})
    return out


def _file() -> Path:
    return settings.data_dir / "templates.json"


def _load_user() -> list[dict]:
    p = _file()
    if not p.exists():
        return []
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []


def _save_user(items: list[dict]) -> None:
    p = _file()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(items, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(p)


def list_all(category: str | None = None) -> list[dict]:
    items = _builtin() + _load_user()
    return [t for t in items if not category or t["category"] == category]


def get(tid: str) -> dict:
    for t in list_all():
        if t["id"] == tid:
            return t
    raise KeyError(tid)


def _clean(category: str, data: dict) -> dict:
    if category == "captions":
        d = cburn.CaptionStyle.from_dict(data).to_dict()
        return {k: v for k, v in d.items() if k in data or k == "font_id"}
    if category == "motion":
        return mg.to_dict(mg.Graphic.from_dict(data))
    raise ValueError("category must be captions or motion")


def create(name: str, category: str, data: dict) -> dict:
    name = name.strip()[:60]
    if not name:
        raise ValueError("Give the template a name")
    t = {"id": "u-" + uuid.uuid4().hex[:12], "name": name, "category": category, "builtin": False,
         "license": "Your own template", "data": _clean(category, data),
         "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    with _lock:
        items = _load_user()
        if len(items) >= 500:
            raise ValueError("Too many templates (500). Delete some first.")
        items.append(t)
        _save_user(items)
    return t


def remove(tid: str) -> None:
    if tid.startswith("b-"):
        raise ValueError("Built-in templates cannot be deleted")
    with _lock:
        items = _load_user()
        keep = [t for t in items if t["id"] != tid]
        if len(keep) == len(items):
            raise KeyError(tid)
        _save_user(keep)


SAMPLE = "আজকে আমরা নতুন মাইক্রোফোন দেখবো"


def preview(tid: str, width: int = 480) -> bytes:
    t = get(tid)
    W, H = 1280, 720
    bg = Image.new("RGBA", (W, H), (0, 0, 0, 255))
    # soft gradient so white and black text both show
    for y in range(H):
        c = (30 + y * 40 // H, 27 + y * 10 // H, 75 - y * 30 // H, 255)
        bg.paste(c, (0, y, W, y + 1))
    if t["category"] == "captions":
        st = cburn.CaptionStyle.from_dict(t["data"])
        cue = {"start": 0, "end": 3, "text": SAMPLE, "words": []}
        img, pos = cburn.render_cue(SAMPLE, st, W, H, **cburn.state_at(cue, st, 1.6))
        bg.alpha_composite(img, (max(0, pos["x"]), max(0, pos["y"])))
    else:
        g = mg.Graphic.from_dict(t["data"])
        bg.alpha_composite(mg.Renderer(g, W, H).frame(min(1.5, g.duration / 2)))
    out = bg.convert("RGB").resize((width, round(width * H / W)), Image.LANCZOS)
    buf = io.BytesIO()
    out.save(buf, "JPEG", quality=86)
    return buf.getvalue()
