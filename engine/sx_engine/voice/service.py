"""Voice Studio jobs: speak a text, a multi-speaker dialogue, clone a voice (with consent). Output goes through the
shared SX Audio Engine (format, loudness, effects), into the library and the shared history."""
from __future__ import annotations

import json
import re
import time
import uuid
from pathlib import Path

from sx_engine.audio import engine as A
from sx_engine.audio import project as P
from sx_engine.core.config import settings
from sx_engine.core.jobs import Job, jobs
from sx_engine.media import ff
from sx_engine.voice import eleven, local, text as T


def out_dir() -> Path:
    d = settings.exports_dir / "Voice"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _tmp() -> Path:
    d = settings.data_dir / "voice" / "tmp"
    d.mkdir(parents=True, exist_ok=True)
    return d


def split(text: str, limit: int) -> list[str]:
    """Sentences (Bengali । too), packed up to `limit` characters; very long sentences are cut at commas / spaces."""
    sents = [s.strip() for s in re.split(r"(?<=[.!?।॥\n])\s+", text) if s.strip()]
    out, cur = [], ""
    for s in sents:
        while len(s) > limit:
            cut = max(s.rfind(",", 0, limit), s.rfind(" ", 0, limit))
            cut = cut if cut > limit // 3 else limit
            out.append(s[:cut + 1].strip())
            s = s[cut + 1:].strip()
        if cur and len(cur) + 1 + len(s) > limit:
            out.append(cur)
            cur = s
        else:
            cur = f"{cur} {s}".strip()
    if cur:
        out.append(cur)
    return out


def _clean_voice(v: dict) -> dict:
    prov = v.get("provider")
    if prov not in ("local", "elevenlabs"):
        raise ValueError("Choose a voice")
    if prov == "local":
        if v.get("model") not in local.MODELS:
            raise ValueError("Unknown local voice")
        if not local.model_state().get(v["model"], {}).get("verified"):
            raise RuntimeError(f"Install {local.MODELS[v['model']]['name']} first (Voice Studio ▸ Voices).")
    elif not v.get("voice") or not v.get("model"):
        raise ValueError("Choose an ElevenLabs voice and model")
    return v


def _speak(job: Job, v: dict, text: str, p0: float, p1: float, language: str | None) -> tuple[Path, float]:
    """One voice reads `text` → a WAV (several parts joined, 0.25 s between them)."""
    lang = language or (local.MODELS[v["model"]]["language"] if v["provider"] == "local" else None)
    t = T.prepare(text, lang, v.get("read_numbers", True), v.get("use_lexicon", True))
    if not t:
        raise ValueError("The text is empty")
    limit = 400 if v["provider"] == "local" else 2400
    parts = split(t, limit)
    tag = uuid.uuid4().hex[:8]
    files = [_tmp() / f"{tag}-{i}.{'wav' if v['provider'] == 'local' else 'mp3'}" for i in range(len(parts))]
    if v["provider"] == "local":
        local.synth(v["model"], [{"text": s, "out": str(f)} for s, f in zip(parts, files)], v.get("params") or {}, job, p0, p0 + (p1 - p0) * 0.9)
    else:
        for i, (s, f) in enumerate(zip(parts, files)):
            if job.cancelled:
                raise RuntimeError("Cancelled")
            job.update(p0 + (p1 - p0) * 0.9 * i / len(parts), f"ElevenLabs speaking… {i + 1}/{len(parts)}")
            eleven.tts(s, v["voice"], v["model"], v.get("params") or {}, f, v.get("language") or None)
    joined = _tmp() / f"{tag}.wav"
    if len(files) == 1:
        ff.run(["-i", str(files[0]), "-c:a", "pcm_s16le", "-ar", "44100", str(joined)])
    else:
        ins = []
        for f in files:
            ins += ["-i", str(f)]
        g = "".join(f"[{i}:a]aresample=44100,aformat=channel_layouts=mono,apad=pad_dur=0.25[a{i}];" for i in range(len(files)))
        g += "".join(f"[a{i}]" for i in range(len(files))) + f"concat=n={len(files)}:v=0:a=1[o]"
        ff.run([*ins, "-filter_complex", g, "-map", "[o]", "-c:a", "pcm_s16le", str(joined)])
    for f in files:
        f.unlink(missing_ok=True)
    return joined, float(A.info_of(joined)["duration"])


def _name(text: str, voice: dict) -> str:
    words = re.sub(r"[^\wঀ-৿ ]+", "", text)[:40].strip() or "Voice"
    return f"{voice.get('label') or voice.get('provider')} - {words}"


def start_speak(text: str, voice: dict, out: dict, chain: list[dict] | None = None, language: str | None = None) -> Job:
    v = _clean_voice(voice)
    o = A.clean_out(out)
    if len(text) > 50_000:
        raise ValueError("At most 50,000 characters at once")

    def run(job: Job) -> dict:
        t0 = time.time()
        wav, dur = _speak(job, v, text, 0.02, 0.85, language)
        try:
            info = A.info_of(wav)
            dest = A.unique(Path(o["folder"]) if o.get("folder") else out_dir(), o.get("name") or _name(text, v), A.FORMATS[o["format"]][0])
            job.update(0.88, "Format and loudness…")
            A.write(wav, info, chain or [], o, dest, cancelled=lambda: job.cancelled)
        finally:
            wav.unlink(missing_ok=True)
        after = A.measure(dest, A.info_of(dest))
        aid = A.add_to_library(dest)
        h = A.remember({"module": "voice", "kind": "tts", "output": str(dest), "asset_id": aid, "text": text[:500],
                        "provider": v["provider"], "voice": v.get("label") or v.get("voice") or v.get("model"),
                        "settings": {k: v.get(k) for k in ("provider", "model", "voice", "params", "language", "label")},
                        "after": after, "duration": dur, "seconds": round(time.time() - t0, 1)})
        return {"output": str(dest), "asset_id": aid, "duration": dur, "after": after, "history_id": h["id"]}
    return jobs.submit("voice-tts", f"Speak: {text[:40]}", run, target=f"voice:{uuid.uuid4().hex[:6]}")


def start_dialogue(lines: list[dict], speakers: dict[str, dict], out: dict, gap: float = 0.35, name: str = "Dialogue") -> Job:
    if not lines:
        raise ValueError("Write the dialogue first")
    sp = {k: _clean_voice(v) for k, v in speakers.items()}
    for ln in lines:
        if ln.get("speaker") not in sp:
            raise ValueError(f"Choose a voice for {ln.get('speaker')}")
    o = A.clean_out(out)

    def run(job: Job) -> dict:
        order = list(dict.fromkeys(ln["speaker"] for ln in lines))
        tracks = {s: {"id": uuid.uuid4().hex[:8], "name": s, "voice": True, "clips": []} for s in order}
        keep = settings.data_dir / "voice" / "dialogue" / uuid.uuid4().hex[:10]
        keep.mkdir(parents=True, exist_ok=True)
        t = 0.0
        for i, ln in enumerate(lines):
            wav, dur = _speak(job, sp[ln["speaker"]], ln["text"], 0.02 + 0.8 * i / len(lines), 0.02 + 0.8 * (i + 1) / len(lines), None)
            who = re.sub(r"[^\w ]+", "", ln["speaker"])[:20]
            dest = keep / f"{i + 1:03d} {who}.wav"
            wav.replace(dest)
            tracks[ln["speaker"]]["clips"].append({"path": str(dest), "name": f"{ln['speaker']}: {ln['text'][:30]}", "start": t,
                                                   "src_in": 0, "src_out": dur})
            t += dur + gap
        proj = P.save({"name": name, "tracks": list(tracks.values())})
        job.update(0.85, "Mixing the dialogue…")
        tmp = _tmp() / f"dlg-{uuid.uuid4().hex[:6]}.wav"
        try:
            P.mixdown(proj, tmp, cancelled=lambda: job.cancelled)
            dest = A.unique(Path(o["folder"]) if o.get("folder") else out_dir(), o.get("name") or name, A.FORMATS[o["format"]][0])
            A.write(tmp, A.info_of(tmp), [], o, dest, cancelled=lambda: job.cancelled)
        finally:
            tmp.unlink(missing_ok=True)
        aid = A.add_to_library(dest)
        after = A.measure(dest, A.info_of(dest))
        A.remember({"module": "voice", "kind": "dialogue", "output": str(dest), "asset_id": aid, "provider": "mixed",
                    "text": " / ".join(f"{ln['speaker']}: {ln['text']}" for ln in lines)[:500], "project": proj["id"], "after": after})
        return {"output": str(dest), "asset_id": aid, "project_id": proj["id"], "after": after, "lines": len(lines)}
    return jobs.submit("voice-dialogue", f"Dialogue: {name}", run, target=f"dialogue:{uuid.uuid4().hex[:6]}")


# ---------------------------------------------------------------- cloning, only with consent
def _consents() -> Path:
    return settings.data_dir / "voice" / "consents.json"


def clone(name: str, paths: list[str], consent: dict, description: str = "", remove_noise: bool = False) -> dict:
    if not (consent.get("own_voice_or_permission") and consent.get("no_impersonation") and str(consent.get("speaker") or "").strip()):
        raise ValueError("Cloning needs the speaker's name and both consent confirmations.")
    files = [Path(p) for p in paths if Path(p).is_file()]
    if not files:
        raise ValueError("Add at least one recording of the voice (1–5 minutes of clean speech is best).")
    r = eleven.clone(name, files, description, remove_noise)
    rec = {"at": time.strftime("%Y-%m-%d %H:%M:%S"), "voice_id": r.get("voice_id"), "name": name, "speaker": consent["speaker"],
           "statement": "Speaker's own voice or written permission; not used to impersonate or deceive.", "files": [str(f) for f in files]}
    try:
        data = json.loads(_consents().read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        data = []
    data.append(rec)
    _consents().parent.mkdir(parents=True, exist_ok=True)
    _consents().write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    return {"voice_id": r.get("voice_id"), "consent": rec}
