"""Music & sound-design library: your own sounds (referenced where they are, not copied) and a pack of original
sound effects that SX Studio synthesises itself (no third-party recordings, so free to use in your videos).
Every sound gets a library asset id so it can go straight onto an Audio Studio track; beat detection adds
tempo and beat times for music.
"""
from __future__ import annotations

import json
import time
import uuid
import wave
from pathlib import Path

import numpy as np

from sx_engine.audio import engine as A
from sx_engine.audio import tools as T

CATEGORIES = ["Cinematic", "Documentary", "Corporate", "Podcast", "Ambient", "Nature", "Whoosh", "Impact", "Risers",
              "Transitions", "UI Sounds", "Foley", "Background Music"]
SR = 48000
SX_LICENCE = "Made by SX Studio (synthesised) — free to use"


def _dir() -> Path:
    d = A.home() / "sounds"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _db() -> Path:
    return _dir() / "sounds.json"


def _load() -> list[dict]:
    try:
        return json.loads(_db().read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return []


def _save(items: list[dict]) -> None:
    _db().write_text(json.dumps(items, ensure_ascii=False, indent=1), encoding="utf-8")


def listing() -> dict:
    items = _load()
    for x in items:
        x["missing"] = not Path(x["path"]).exists()
    return {"categories": CATEGORIES, "sounds": items}


def _entry(path: Path, category: str, source: str, licence: str, name: str | None = None) -> dict:
    info = A.info_of(path)
    return {"id": uuid.uuid4().hex[:12], "name": name or path.stem, "path": str(path), "category": category if category in CATEGORIES else "Foley",
            "source": source, "licence": licence, "favorite": False, "duration": info["duration"], "asset_id": A.add_to_library(path),
            "bpm": None, "beats": None, "added": time.strftime("%Y-%m-%d %H:%M")}


def import_sounds(paths: list[str], category: str) -> list[dict]:
    items = _load()
    known = {x["path"] for x in items}
    added = []
    for p in paths[:500]:
        f = Path(p)
        if not f.is_file() or str(f) in known:
            continue
        try:
            e = _entry(f, category, "user", "Your own file — you are responsible for its rights")
        except Exception:  # noqa: BLE001 — not audio
            continue
        items.append(e)
        added.append(e)
    _save(items)
    return added


def update(sid: str, patch: dict) -> dict:
    items = _load()
    for x in items:
        if x["id"] == sid:
            if "favorite" in patch:
                x["favorite"] = bool(patch["favorite"])
            if patch.get("category") in CATEGORIES:
                x["category"] = patch["category"]
            if patch.get("name"):
                x["name"] = str(patch["name"])[:80]
            _save(items)
            return x
    raise KeyError(sid)


def remove(sid: str) -> None:
    """Removes it from the library list. Your own file stays; an SX-made file is deleted (it can be made again)."""
    items = _load()
    for x in items:
        if x["id"] == sid and x["source"] == "sx":
            Path(x["path"]).unlink(missing_ok=True)
    _save([x for x in items if x["id"] != sid])


def detect_beats(sid: str) -> dict:
    items = _load()
    for x in items:
        if x["id"] == sid:
            r = T.beats(x["path"], 0, min(600.0, x["duration"] or 600))
            x["bpm"], x["beats"], x["beat_confidence"] = r["bpm"], r["beats"], r["confidence"]
            _save(items)
            return x
    raise KeyError(sid)


# ---------------------------------------------------------------- SX-made sound effects
def _t(d: float) -> np.ndarray:
    return np.arange(int(d * SR)) / SR


def _noise(n: int, seed: int) -> np.ndarray:
    return np.random.default_rng(seed).standard_normal(n)


def _bandpass_sweep(x: np.ndarray, f0: float, f1: float, q: float = 2.0) -> np.ndarray:
    """A resonant band-pass (state-variable filter) whose centre moves from f0 to f1."""
    y = np.zeros_like(x)
    low = band = 0.0
    fc = np.geomspace(f0, f1, len(x))
    f = 2 * np.sin(np.pi * fc / SR)
    damp = 1 / q
    for i in range(len(x)):
        high = x[i] - low - damp * band
        band += f[i] * high
        low += f[i] * band
        y[i] = band
    return y


def _env(n: int, attack: float, release: float, shape: float = 2.0) -> np.ndarray:
    a, r = int(attack * SR), int(release * SR)
    e = np.ones(n)
    if a:
        e[:a] = np.linspace(0, 1, a) ** shape
    if r:
        e[-r:] *= np.linspace(1, 0, r) ** shape
    return e


def _norm(x: np.ndarray, peak: float = 0.89) -> np.ndarray:
    return x / (np.abs(x).max() + 1e-9) * peak


def _stereo(x: np.ndarray, pan_from: float = 0.0, pan_to: float = 0.0) -> np.ndarray:
    p = np.linspace(pan_from, pan_to, len(x))
    s = np.stack([x * np.cos((p + 1) * np.pi / 4), x * np.sin((p + 1) * np.pi / 4)], 1)
    return s / (np.abs(s).max() + 1e-9) * np.abs(x).max()   # never louder than the mono source


def _sx_sounds() -> dict[str, tuple[str, callable]]:
    def whoosh():
        n = int(1.2 * SR)
        return _stereo(_norm(_bandpass_sweep(_noise(n, 1), 300, 4000, 3) * _env(n, 0.7, 0.45)), -0.8, 0.8)

    def whoosh_down():
        n = int(1.0 * SR)
        return _stereo(_norm(_bandpass_sweep(_noise(n, 2), 5000, 250, 3) * _env(n, 0.35, 0.6)), 0.7, -0.7)

    def impact():
        t = _t(2.0)
        body = np.sin(2 * np.pi * (55 * t - 15 * t ** 2 / 2)) * np.exp(-t * 2.5)
        hit = _bandpass_sweep(_noise(len(t), 3), 3000, 200, 1.5) * np.exp(-t * 18)
        return _stereo(_norm(np.tanh(2.5 * (body + 0.6 * hit))))

    def boom():
        t = _t(3.0)
        return _stereo(_norm(np.tanh(3 * np.sin(2 * np.pi * (40 * t - 8 * t ** 2 / 2)) * np.exp(-t * 1.4))))

    def riser():
        t = _t(4.0)
        f = 120 * 2 ** (t * 1.2)
        tone = np.sin(2 * np.pi * np.cumsum(f) / SR) + 0.5 * np.sin(2 * np.pi * np.cumsum(f * 1.5) / SR)
        air = _bandpass_sweep(_noise(len(t), 4), 400, 9000, 2)
        return _stereo(_norm((0.5 * tone + air) * (t / t[-1]) ** 2 * _env(len(t), 0, 0.03)))

    def downlifter():
        t = _t(3.0)
        f = 1500 * 2 ** (-t * 1.6)
        return _stereo(_norm((np.sin(2 * np.pi * np.cumsum(f) / SR) + _bandpass_sweep(_noise(len(t), 5), 6000, 200, 2)) * (1 - t / t[-1]) ** 2))

    def swipe():
        n = int(0.45 * SR)
        return _stereo(_norm(_bandpass_sweep(_noise(n, 6), 1500, 7000, 4) * _env(n, 0.15, 0.25)), -1, 1)

    def ui_click():
        t = _t(0.06)
        return _stereo(_norm(np.sin(2 * np.pi * 2200 * t) * np.exp(-t * 120) + 0.3 * _noise(len(t), 7) * np.exp(-t * 300), 0.6))

    def ui_pop():
        t = _t(0.18)
        f = 400 + 900 * np.exp(-t * 40)
        return _stereo(_norm(np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 25), 0.7))

    def ui_notify():
        t = _t(0.6)
        x = sum(np.sin(2 * np.pi * f * t) * np.exp(-(t - d).clip(0) * 9) * (t >= d) for f, d in ((880, 0), (1320, 0.12)))
        return _stereo(_norm(x, 0.6))

    def room_tone():
        n = 30 * SR
        b = np.cumsum(_noise(n, 8)) * 0.02
        b -= np.convolve(b, np.ones(4801) / 4801, "same")
        return _stereo(_norm(b, 0.05))

    def rain():
        n = 20 * SR
        x = _noise(n, 9) * 0.15
        drops = (np.random.default_rng(10).random(n) > 0.9993) * _noise(n, 11)
        x += np.convolve(drops, np.exp(-np.arange(400) / 40), "same")
        return np.stack([_norm(x, 0.25), _norm(np.roll(x, 911), 0.25)], 1)

    return {
        "Whoosh (rising)": ("Whoosh", whoosh), "Whoosh (falling)": ("Whoosh", whoosh_down), "Impact hit": ("Impact", impact),
        "Deep boom": ("Impact", boom), "Riser 4 s": ("Risers", riser), "Downlifter 3 s": ("Risers", downlifter),
        "Swipe transition": ("Transitions", swipe), "UI click": ("UI Sounds", ui_click), "UI pop": ("UI Sounds", ui_pop),
        "UI notification": ("UI Sounds", ui_notify), "Room tone 30 s": ("Ambient", room_tone), "Rain 20 s": ("Nature", rain),
    }


def _write(path: Path, x: np.ndarray) -> None:
    pcm = (np.clip(x, -1, 1) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(pcm.shape[1])
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def make_sx_pack() -> list[dict]:
    """Synthesises the SX sound pack (only the ones not there yet)."""
    items = _load()
    have = {x["name"] for x in items if x["source"] == "sx"}
    d = _dir() / "sx"
    d.mkdir(exist_ok=True)
    added = []
    for name, (cat, fn) in _sx_sounds().items():
        if name in have:
            continue
        p = d / f"{name}.wav"
        _write(p, fn())
        e = _entry(p, cat, "sx", SX_LICENCE, name)
        items.append(e)
        added.append(e)
    _save(items)
    return added
