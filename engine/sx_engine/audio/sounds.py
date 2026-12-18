"""Sound effects library (Sound Effects Studio + Audio Studio): your own sounds (referenced where they are, never
copied or changed), sounds SX Studio synthesises itself, and sounds you generate with an AI provider.
Each sound has a library asset id, real file metadata, a cached waveform, favourites, folders, tags, a project,
"recently used", and duplicate detection by content hash. Batch jobs convert / normalise / rename / tag many at once.
"""
from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import threading
import time
import uuid
import wave
from pathlib import Path

import numpy as np

from sx_engine.audio import engine as A
from sx_engine.audio import tools as T
from sx_engine.core.jobs import Job, jobs
from sx_engine.core.config import settings
from sx_engine.media import ff

GROUPS: dict[str, list[str]] = {
    "Cinematic": ["Cinematic Impact", "Epic Boom", "Trailer Hit", "Risers", "Drops", "Whooshes", "Transitions", "Suspense", "Horror", "Dramatic Hits"],
    "Nature & Environment": ["Rain", "Thunder", "Wind", "Ocean", "River", "Forest", "Birds", "Fire", "Storm", "Ambient Environment"],
    "Human & Character": ["Footsteps", "Breathing", "Heartbeat", "Laughing", "Crying", "Screaming", "Clapping", "Crowd", "Talking Ambience"],
    "Technology & UI": ["Notifications", "Keyboard Typing", "Mouse Click", "Digital Beeps", "Futuristic Interface", "Computer Sounds", "Sci-Fi Effects", "Glitch Effects", "Robot Sounds"],
    "Movement & Action": ["Punch", "Kick", "Fighting", "Explosion", "Gunfire (fictional)", "Vehicle Movement", "Door Opening", "Object Falling", "Mechanical Movement"],
    "Everyday Objects": ["Glass Breaking", "Paper", "Camera Shutter", "Phone Ring", "Switches", "Tools", "Kitchen Sounds", "Household Sounds"],
    "Motion Graphics": ["Logo Reveal", "Text Animation", "Pop-up", "Swipe", "Slide", "Zoom", "Bounce", "Button Click", "Interface Transition"],
    "Music & Other": ["Background Music", "Podcast", "Corporate", "Documentary", "Foley", "Other"],
}
CATEGORIES = [c for cs in GROUPS.values() for c in cs]
OLD = {"Whoosh": "Whooshes", "Impact": "Cinematic Impact", "UI Sounds": "Button Click", "Ambient": "Ambient Environment", "Nature": "Rain", "Cinematic": "Cinematic Impact"}
AUDIO_EXT = {".wav", ".mp3", ".flac", ".aac", ".m4a", ".ogg", ".opus", ".aif", ".aiff", ".wma"}
SR = 48000
SX_LICENCE = "Made by SX Studio (synthesised) — free to use, also commercially"
USER_LICENCE = "Your own file — you are responsible for its rights"


def _dir() -> Path:
    d = A.home() / "sounds"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _db() -> Path:
    return _dir() / "sounds.json"


def _load() -> list[dict]:
    try:
        items = json.loads(_db().read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return []
    for x in items:                                   # older libraries
        x["category"] = OLD.get(x.get("category"), x.get("category")) if x.get("category") in OLD or x.get("category") in CATEGORIES else "Other"
        x.setdefault("tags", []), x.setdefault("folder", ""), x.setdefault("project", ""), x.setdefault("last_used", None), x.setdefault("source_info", "")
    return items


def _save(items: list[dict]) -> None:
    _db().write_text(json.dumps(items, ensure_ascii=False, indent=1), encoding="utf-8")


def _hash(p: Path) -> str:
    h = hashlib.sha1()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def _peaks(p: Path, n: int = 120) -> list[float]:
    try:
        raw = ff.run(["-i", str(p), "-t", "600", "-ac", "1", "-ar", "4000", "-f", "s16le", "pipe:1"], capture=True)
    except Exception:  # noqa: BLE001
        return []
    x = np.abs(np.frombuffer(raw, "<i2").astype(np.float32) / 32768)
    if not x.size:
        return []
    e = np.linspace(0, x.size, min(n, x.size) + 1).astype(int)
    return np.round(np.maximum.reduceat(x, e[:-1]), 3).tolist()


_pack_lock = threading.Lock()


def _ensure_pack() -> None:
    """The SX sounds ship inside the app (assets/sounds/sx) and are always in the library: on a new data folder (new
    PC, reinstalled Windows or SX Studio, another data drive) and whenever one of their files has gone missing."""
    with _pack_lock:
        try:
            make_sx_pack()
        except Exception:  # noqa: BLE001 - the "Add SX sound pack" button still works
            pass


def listing() -> dict:
    from sx_engine.media import library
    _ensure_pack()
    items = _load()
    fixed = False
    for x in items:
        x["missing"] = not Path(x["path"]).exists()
        # the media library was cleared (Settings ▸ Reset): forget the old link. The sound is put back in the
        # library only when it is played, edited or placed (ensure_asset), so a reset leaves every list empty.
        if x.get("asset_id") and library.get(x["asset_id"], details=False) is None:
            x["asset_id"] = None
            fixed = True
    if fixed:
        _save([{k: v for k, v in x.items() if k != "missing"} for x in items])
    return {"groups": GROUPS, "categories": CATEGORIES, "sounds": items,
            "folders": sorted({x["folder"] for x in items if x["folder"]}), "projects": sorted({x["project"] for x in items if x["project"]}),
            "tags": sorted({t for x in items for t in x["tags"]})}


def ensure_asset(sid: str) -> str:
    """The sound's media-library id, adding the file to the library the first time it is used."""
    from sx_engine.media import library
    items = _load()
    x = next((i for i in items if i["id"] == sid), None)
    if x is None:
        raise KeyError(sid)
    if x.get("asset_id") and library.get(x["asset_id"], details=False) is not None:
        return x["asset_id"]
    if not Path(x["path"]).exists():
        raise FileNotFoundError("This sound's file cannot be found any more.")
    x["asset_id"] = A.add_to_library(Path(x["path"]))
    _save(items)
    return x["asset_id"]


def reset() -> int:
    """Settings ▸ Reset: the user's own sounds leave the library list (their files stay on disk); the SX sounds that
    come with the app stay, unlinked from the cleared media library."""
    items = _load()
    keep = [{**x, "asset_id": None} for x in items if x["source"] == "sx"]
    _save(keep)
    return len(items) - len(keep)


def _entry(path: Path, category: str, source: str, licence: str, name: str | None = None, info: str = "", h: str | None = None) -> dict:
    meta = A.info_of(path)
    return {"id": uuid.uuid4().hex[:12], "name": name or path.stem, "path": str(path), "category": category if category in CATEGORIES else "Other",
            "source": source, "licence": licence, "source_info": info, "favorite": False, "duration": meta["duration"],
            "format": path.suffix.lstrip(".").upper(), "codec": meta.get("codec"), "sample_rate": meta.get("sample_rate"), "channels": meta.get("channels"),
            "size": path.stat().st_size, "hash": h or _hash(path), "peaks": _peaks(path), "asset_id": None,
            "bpm": None, "beats": None, "tags": [], "folder": "", "project": "", "last_used": None, "added": time.strftime("%Y-%m-%d %H:%M")}


def _expand(paths: list[str]) -> list[Path]:
    out: list[Path] = []
    for p in paths[:2000]:
        f = Path(p)
        if f.is_dir():
            out += [x for x in sorted(f.rglob("*")) if x.suffix.lower() in AUDIO_EXT][:2000]
        elif f.is_file():
            out.append(f)
    return out[:2000]


def import_sounds(paths: list[str], category: str, folder: str = "", project: str = "") -> dict:
    """Adds files (or whole folders). The same sound twice (same content) is reported, not added again."""
    items = _load()
    known = {x.get("hash"): x for x in items if x.get("hash")}
    added, dupes, bad = [], [], []
    for f in _expand(paths):
        try:
            h = _hash(f)
            if h in known:
                dupes.append({"path": str(f), "same_as": known[h]["name"]})
                continue
            e = _entry(f, category, "user", USER_LICENCE, h=h)
        except Exception:  # noqa: BLE001 — not audio
            bad.append(str(f))
            continue
        e["folder"], e["project"] = folder[:60], project[:60]
        items.append(e)
        known[h] = e
        added.append(e)
    _save(items)
    return {"added": added, "duplicates": dupes, "not_audio": bad}


def add_generated(path: Path, category: str, name: str, licence: str, info: str) -> dict:
    items = _load()
    e = _entry(path, category, "ai", licence, name, info)
    items.append(e)
    _save(items)
    return e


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
            if "tags" in patch:
                x["tags"] = sorted({str(t).strip()[:30] for t in patch["tags"] if str(t).strip()})[:20]
            for k in ("folder", "project"):
                if k in patch:
                    x[k] = str(patch[k] or "")[:60]
            if patch.get("used"):
                x["last_used"] = time.strftime("%Y-%m-%d %H:%M:%S")
            if not x.get("peaks") and Path(x["path"]).exists():
                x["peaks"] = _peaks(Path(x["path"]))
            _save(items)
            return x
    raise KeyError(sid)


def remove(sid: str) -> None:
    """Removes it from the list; your own file stays. The SX sounds come with the app and cannot be removed."""
    items = _load()
    if any(x["id"] == sid and x["source"] == "sx" for x in items):
        raise ValueError("SX sounds come with SX Studio and always stay in the library.")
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


# ---------------------------------------------------------------- batch processing
def start_batch(ids: list[str], out: dict, rename: str = "", metadata: dict | None = None, chain: list[dict] | None = None) -> Job:
    """Each chosen sound → a new file (format, sample rate, loudness / normalise, effects), named by `rename`
    ({name}, {n}, {category}), with metadata tags. Errors are reported per file; the job can be cancelled."""
    from sx_engine.audio import effects as E
    items = {x["id"]: x for x in _load()}
    todo = [items[i] for i in ids if i in items]
    if not todo:
        raise ValueError("Choose at least one sound")
    o = A.clean_out(out)
    fx = E.clean_chain(chain or [])
    meta = {k: str(v)[:200] for k, v in (metadata or {}).items() if k in ("title", "artist", "album", "genre", "comment", "copyright") and v}

    def run(job: Job) -> dict:
        folder = Path(o["folder"]) if o.get("folder") else settings.exports_dir / "Sound Effects" / "Batch"
        folder.mkdir(parents=True, exist_ok=True)
        done = []
        for n, x in enumerate(todo, 1):
            if job.cancelled:
                done.append({"name": x["name"], "error": "cancelled"})
                continue
            job.update((n - 1) / len(todo), f"{n}/{len(todo)} · {x['name']}")
            try:
                src = Path(x["path"])
                name = (rename or "{name}").replace("{name}", x["name"]).replace("{n}", f"{n:03d}").replace("{category}", x["category"])
                dest = A.unique(folder, name, A.FORMATS[o["format"]][0])
                A.write(src, A.info_of(src), fx, o, dest, cancelled=lambda: job.cancelled)
                if meta:
                    tmp = dest.with_name(dest.stem + ".tag" + dest.suffix)
                    args = ["-y", "-i", str(dest), "-map", "0", "-c", "copy"]
                    for k, v in meta.items():
                        args += ["-metadata", f"{k}={v.replace('{name}', x['name'])}"]
                    ff.run(args + [str(tmp)])
                    tmp.replace(dest)
                done.append({"name": x["name"], "output": str(dest)})
            except Exception as e:  # noqa: BLE001 — one bad file does not stop the others
                done.append({"name": x["name"], "error": str(e)[:300]})
        ok = sum(1 for d in done if "output" in d)
        A.remember({"module": "audio", "kind": "batch", "output": str(folder), "text": f"{ok} of {len(todo)} sounds"})
        return {"folder": str(folder), "files": done, "ok": ok, "failed": len(todo) - ok}
    return jobs.submit("sfx-batch", f"Batch: {len(todo)} sounds", run, target=f"batch:{uuid.uuid4().hex[:6]}")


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

    def heartbeat():
        t = _t(2.4)
        x = sum(np.sin(2 * np.pi * 48 * (t - d)) * np.exp(-((t - d).clip(0)) * 14) * (t >= d) * a for d, a in ((0.1, 1), (0.38, 0.7), (1.3, 1), (1.58, 0.7)))
        return _stereo(_norm(np.tanh(2 * x)))

    def beeps():
        t = _t(0.9)
        x = sum(np.sin(2 * np.pi * f * t) * ((t >= d) & (t < d + 0.12)) for f, d in ((1200, 0), (1600, 0.2), (2000, 0.4)))
        return _stereo(_norm(x * _env(len(t), 0.003, 0.05), 0.6))

    def glitch():
        rng = np.random.default_rng(12)
        n = int(0.8 * SR)
        x = np.zeros(n)
        for _ in range(14):
            a, ln = rng.integers(0, n - 2000), rng.integers(300, 2500)
            f = rng.choice([200, 800, 3000, 6000])
            x[a:a + ln] += np.sign(np.sin(2 * np.pi * f * np.arange(ln) / SR)) * rng.uniform(0.3, 1)
        return _stereo(_norm(np.round(x * 6) / 6, 0.7), -0.5, 0.5)

    def scifi():
        t = _t(1.2)
        f = 2000 * np.exp(-t * 4) + 300
        return _stereo(_norm(np.sin(2 * np.pi * np.cumsum(f) / SR) * np.sin(2 * np.pi * 30 * t) * _env(len(t), 0.01, 0.3)))

    def logo_reveal():
        r = riser()[: int(2.5 * SR)]
        hit = impact()
        x = np.concatenate([r * np.linspace(0.4, 1, len(r))[:, None], hit])
        return _norm(x)

    def pop_up():
        t = _t(0.25)
        f = 300 + 1500 * (1 - np.exp(-t * 30))
        return _stereo(_norm(np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 18), 0.7))

    def bounce():
        t = _t(1.0)
        x = sum(np.sin(2 * np.pi * (220 + 80 * k) * (t - d)) * np.exp(-((t - d).clip(0)) * 25) * (t >= d) * 0.6 ** k for k, d in enumerate((0, 0.3, 0.5, 0.62, 0.7)))
        return _stereo(_norm(x, 0.7))

    def shutter():
        n = int(0.25 * SR)
        c = _noise(n, 13) * np.exp(-np.arange(n) / SR * 60)
        c2 = np.roll(c, int(0.09 * SR)) * 0.7
        return _stereo(_norm(_bandpass_sweep(c + c2, 3000, 2500, 1.5), 0.7))

    def thunder():
        n = 6 * SR
        x = np.cumsum(_noise(n, 14)) * 0.01
        x -= np.convolve(x, np.ones(2401) / 2401, "same")
        env = np.exp(-np.arange(n) / SR * 0.8) * (1 + 0.6 * np.sin(np.arange(n) / SR * 3))
        return np.stack([_norm(x * env, 0.8), _norm(np.roll(x, 517) * env, 0.8)], 1)

    def wind():
        n = 15 * SR
        x = _bandpass_sweep(_noise(n, 15), 300, 900, 4) * (0.6 + 0.4 * np.sin(np.arange(n) / SR * 0.7))
        return np.stack([_norm(x, 0.3), _norm(np.roll(x, 2000), 0.3)], 1)

    def drop():
        t = _t(2.5)
        f = 400 * np.exp(-t * 2.5) + 35
        return _stereo(_norm(np.tanh(2 * np.sin(2 * np.pi * np.cumsum(f) / SR)) * _env(len(t), 0.005, 0.8)))

    def suspense():
        t = _t(10.0)
        x = sum(np.sin(2 * np.pi * f * t + np.sin(t * k)) for f, k in ((55, 0.3), (58.3, 0.21), (110.5, 0.13)))
        return _stereo(_norm(x * _env(len(t), 2, 2) * (0.7 + 0.3 * np.sin(t * 1.7)), 0.5), -0.3, 0.3)

    return {
        "Whoosh (rising)": ("Whooshes", whoosh), "Whoosh (falling)": ("Whooshes", whoosh_down), "Impact hit": ("Cinematic Impact", impact),
        "Deep boom": ("Epic Boom", boom), "Riser 4 s": ("Risers", riser), "Downlifter 3 s": ("Risers", downlifter),
        "Swipe transition": ("Swipe", swipe), "UI click": ("Button Click", ui_click), "UI pop": ("Pop-up", ui_pop),
        "UI notification": ("Notifications", ui_notify), "Room tone 30 s": ("Ambient Environment", room_tone), "Rain 20 s": ("Rain", rain),
        "Heartbeat": ("Heartbeat", heartbeat), "Digital beeps": ("Digital Beeps", beeps), "Glitch burst": ("Glitch Effects", glitch),
        "Sci-fi zap": ("Sci-Fi Effects", scifi), "Logo reveal (riser + hit)": ("Logo Reveal", logo_reveal), "Pop-up": ("Pop-up", pop_up),
        "Bounce": ("Bounce", bounce), "Camera shutter (synth)": ("Camera Shutter", shutter), "Thunder rumble": ("Thunder", thunder),
        "Wind 15 s": ("Wind", wind), "Bass drop": ("Drops", drop), "Suspense drone 10 s": ("Suspense", suspense),
    }


def _write(path: Path, x: np.ndarray) -> None:
    pcm = (np.clip(x, -1, 1) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(pcm.shape[1])
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


def bundled_dir() -> Path:
    """The SX sounds that ship inside the app (scripts/development/make_sx_sounds.py writes them)."""
    return settings.assets_dir / "sounds" / "sx"


def _sx_file(key: str, fn) -> Path:
    """The sound's file in the data folder: copied from the app's own copy, or synthesised if the app has none."""
    d = _dir() / "sx"
    d.mkdir(exist_ok=True)
    p = d / f"{key}.wav"
    if not p.exists():
        src = bundled_dir() / f"{key}.wav"
        if src.exists():
            shutil.copyfile(src, p)
        else:
            _write(p, fn())
    return p


def make_sx_pack() -> list[dict]:
    """Puts every SX sound in the library and brings back any whose file is missing. Your renames, tags, folders and
    favourites are kept (a sound is known by its sx_key, not by its name)."""
    items = _load()
    have = {x.get("sx_key") or Path(x["path"]).stem: x for x in items if x["source"] == "sx"}
    added, changed = [], False
    for key, (cat, fn) in _sx_sounds().items():
        x = have.get(key)
        if x is not None:
            if not Path(x["path"]).exists():
                x["path"], x["asset_id"], changed = str(_sx_file(key, fn)), None, True
            if x.get("sx_key") != key:
                x["sx_key"], changed = key, True
            continue
        e = _entry(_sx_file(key, fn), cat, "sx", SX_LICENCE, key)
        e["sx_key"] = key
        items.append(e)
        added.append(e)
    if added or changed or not _db().exists():
        _save(items)
    return added
