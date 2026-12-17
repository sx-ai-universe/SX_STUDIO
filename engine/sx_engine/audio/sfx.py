"""Sound Effects Studio: AI generation through provider adapters, and the sound design assistant (local AI).

Providers (checked, 2026): ElevenLabs Sound Effects — official API /v1/sound-generation, model
eleven_text_to_sound_v2, 0.5–30 s per sound, optional seamless loop, English prompts work best, paid in credits from
your ElevenLabs plan; generated sounds may be used per your plan's terms. Local text-to-audio models were checked and
are not offered: Stable Audio Open (licence: Stability AI Community, gated download, ≈ 6 GB VRAM), AudioLDM 2
(CC-BY-NC-SA, non-commercial), AudioGen / MusicGen (CC-BY-NC weights). Nothing is generated locally, so nothing
pretends to be.
"""
from __future__ import annotations

import json
import re
import time
import uuid
from pathlib import Path

from sx_engine.audio import sounds as SND
from sx_engine.core.config import settings
from sx_engine.core.jobs import Job, jobs
from sx_engine.voice import eleven, keys

STYLES = {"Realistic": "realistic, natural recording", "Cinematic": "cinematic, big, trailer style", "Sci-Fi": "science fiction, futuristic, synthetic",
          "Horror": "horror, dark, eerie", "Fantasy": "fantasy, magical", "Ambient": "ambient, soft background atmosphere"}
INTENSITY = {1: "very soft, subtle", 2: "soft", 3: "", 4: "strong, powerful", 5: "extremely intense, huge"}
LOCAL_CHECKED = [
    {"name": "Stable Audio Open 1.0", "why": "Stability AI Community licence (revenue limit), gated download, ≈ 6 GB VRAM; not installed."},
    {"name": "AudioLDM 2", "why": "CC-BY-NC-SA weights: no commercial use."},
    {"name": "AudioGen (Meta)", "why": "CC-BY-NC weights: no commercial use."},
]


def providers() -> dict:
    return {"elevenlabs": {"name": "ElevenLabs Sound Effects", "available": keys.describe(eleven.KEY)["set"], "max_seconds": 30, "min_seconds": 0.5,
                           "loop": True, "variations": 4, "prompts": "English works best",
                           "licence": "Usable per your ElevenLabs plan's terms", "cost": "Uses credits from your ElevenLabs plan"},
            "local": {"available": False, "checked": LOCAL_CHECKED}, "styles": list(STYLES), "intensity": INTENSITY}


def _prompt(text: str, style: str | None, intensity: int) -> str:
    extra = ", ".join(x for x in (STYLES.get(style or ""), INTENSITY.get(intensity, "")) if x)
    return f"{text.strip()}{', ' + extra if extra else ''}"


def start_generate(text: str, style: str | None = None, intensity: int = 3, duration: float | None = None, variations: int = 2,
                   loop: bool = False, influence: float = 0.3, category: str = "Other") -> Job:
    if not text.strip():
        raise ValueError("Describe the sound first")
    if not keys.describe(eleven.KEY)["set"]:
        raise RuntimeError("AI sound generation needs your ElevenLabs API key (Voice Studio ▸ Voice library ▸ ElevenLabs). Local generation is not available.")
    if duration is not None and not 0.5 <= duration <= 30:
        raise ValueError("Length must be 0.5 – 30 seconds")
    n = max(1, min(4, int(variations)))
    prompt = _prompt(text, style, int(intensity))

    def run(job: Job) -> dict:
        folder = settings.exports_dir / "Sound Effects" / "Generated"
        folder.mkdir(parents=True, exist_ok=True)
        base = re.sub(r"[^\w\- ]+", "", text)[:40].strip() or "Sound"
        made = []
        for i in range(n):
            if job.cancelled:
                break
            job.update(i / n, f"Generating {i + 1} of {n}…")
            dest = folder / f"{base} {time.strftime('%H%M%S')}-{i + 1}.mp3"
            eleven.sound(prompt, dest, duration, influence, loop)
            made.append(SND.add_generated(dest, category, f"{base} ({i + 1})", "ElevenLabs Sound Effects — usable per your ElevenLabs plan",
                                          json.dumps({"prompt": prompt, "duration": duration, "loop": loop, "influence": influence})))
        return {"sounds": made, "prompt": prompt}
    return jobs.submit("sfx-generate", f"AI sound: {text[:40]}", run, target=f"sfxgen:{uuid.uuid4().hex[:6]}")


ASSIST_SCHEMA = {"type": "object", "additionalProperties": False, "required": ["summary", "items"], "properties": {
    "summary": {"type": "string"},
    "items": {"type": "array", "items": {"type": "object", "additionalProperties": False,
              "required": ["moment", "sound", "category", "library_id", "start", "volume_db", "fade_in", "fade_out", "effects", "layer_with", "why"],
              "properties": {"moment": {"type": "string"}, "sound": {"type": "string"}, "category": {"type": "string"}, "library_id": {"type": "string"},
                             "start": {"type": "number"}, "volume_db": {"type": "number"}, "fade_in": {"type": "number"}, "fade_out": {"type": "number"},
                             "effects": {"type": "string"}, "layer_with": {"type": "string"}, "why": {"type": "string"}}}}}}


def assist(scene: str, duration: float | None = None) -> dict:
    """A sound design plan from the local AI model, using the sounds that are really in your library where they fit."""
    from sx_engine.ai.llm import parse_json, runtime
    if runtime.state != "running":
        raise RuntimeError("Start the AI model first (AI Model Manager ▸ Start AI). The assistant runs on this PC.")
    lib = [x for x in SND._load() if Path(x["path"]).exists()][:200]
    listing = "\n".join(f"{x['id']} | {x['name']} | {x['category']} | {x['duration']:.1f}s" for x in lib) or "(the library is empty)"
    bn = bool(re.search(r"[ঀ-৿]", scene))
    sys = ("You are a film sound designer. Plan sound effects for the user's scene. For each item give: the moment, the sound, a category from this list: "
           f"{', '.join(SND.CATEGORIES)}; library_id = an id from the user's library below when one fits, else empty string; start time in seconds "
           f"(the video is {duration or 'unknown'} s long; 0 if unknown); a starting volume in dB (-30…0); fade in/out seconds; effects as short advice "
           "(reverb, delay, EQ: e.g. 'reverb 1.5 s, low-pass 8 kHz'); what to layer it with; why. 3–8 items. "
           + ("Write moment, sound, effects, layer_with, why and summary in Bangla." if bn else "Write in English.")
           + "\nLibrary (id | name | category | length):\n" + listing)
    raw = runtime.chat([{"role": "system", "content": sys}, {"role": "user", "content": scene}], json_schema=ASSIST_SCHEMA, max_tokens=1500)
    data = parse_json(raw) or {}
    ids = {x["id"]: x for x in lib}
    items = []
    for it in (data.get("items") or [])[:8]:
        if not isinstance(it, dict):
            continue
        if it.get("library_id") not in ids:            # only sounds that really exist
            it["library_id"] = ""
        it["category"] = it.get("category") if it.get("category") in SND.CATEGORIES else "Other"
        it["volume_db"] = max(-40.0, min(0.0, float(it.get("volume_db") or -12)))
        it["start"] = max(0.0, float(it.get("start") or 0))
        items.append(it)
    if not items:
        raise RuntimeError("The AI model did not return a usable plan. Try again or describe the scene in more detail.")
    return {"summary": str(data.get("summary") or ""), "items": items, "model": runtime.model_id}


def start_design_export(project: dict, out: dict, video_path: str | None = None, stems: bool = True) -> Job:
    """Sound design for a video: the full mix, each track alone (same length, starts at 0 — drop them on Premiere
    Pro tracks and they line up), and optionally a NEW copy of the video with the mix as its sound (picture copied
    untouched). The source video is never changed."""
    from sx_engine.audio import engine as A
    from sx_engine.audio import project as P
    from sx_engine.media import ff
    p = P.save(project)
    o = A.clean_out(out)
    vid = Path(video_path) if video_path else None
    if vid and not vid.is_file():
        raise ValueError("The video file is not there any more")

    def run(job: Job) -> dict:
        base = re.sub(r"[^\w\- ]+", "", p["name"])[:50].strip() or "Sound design"
        folder = (Path(o["folder"]) if o.get("folder") else settings.exports_dir / "Sound Effects" / "Sound design") / f"{base} {time.strftime('%Y-%m-%d %H%M')}"
        folder.mkdir(parents=True, exist_ok=True)
        work = A.home() / "tmp"
        work.mkdir(exist_ok=True)
        files = []
        targets = [("Mix", p)] + ([(t["name"], {**p, "tracks": [{**x, "mute": x["id"] != t["id"], "solo": False} for x in p["tracks"]]})
                                   for t in p["tracks"] if t["clips"]] if stems else [])
        for k, (label, proj) in enumerate(targets):
            if job.cancelled:
                break
            job.update(0.85 * k / len(targets), f"Rendering {label}…")
            tmp = work / f"sd-{uuid.uuid4().hex[:6]}.wav"
            try:
                P.mixdown(proj, tmp, cancelled=lambda: job.cancelled)
                dest = A.unique(folder, f"{base} - {label}", A.FORMATS[o["format"]][0])
                A.write(tmp, A.info_of(tmp), [], o if label == "Mix" else {**o, "lufs": None, "normalize": False}, dest, cancelled=lambda: job.cancelled)
            finally:
                tmp.unlink(missing_ok=True)
            files.append({"label": label, "output": str(dest)})
        video_out = None
        if vid and files and not job.cancelled:
            job.update(0.9, "Making a new video copy with this sound…")
            video_out = A.unique(folder, f"{vid.stem} - with sound design", vid.suffix if vid.suffix.lower() in (".mp4", ".mov", ".mkv") else ".mp4")
            ff.run(["-i", str(vid), "-i", files[0]["output"], "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "320k",
                    "-shortest", "-movflags", "+faststart", str(video_out)])
            A.add_to_library(video_out)
        mix_id = A.add_to_library(Path(files[0]["output"])) if files else None
        A.remember({"module": "audio", "kind": "sound design", "output": str(folder), "asset_id": mix_id, "project": p["id"],
                    "text": f"{len(files)} files" + (" + video" if video_out else "")})
        return {"folder": str(folder), "files": files, "video": str(video_out) if video_out else None, "asset_id": mix_id, "project_id": p["id"]}
    return jobs.submit("sfx-design", f"Sound design: {p['name']}", run, target=f"design:{p['id']}")
