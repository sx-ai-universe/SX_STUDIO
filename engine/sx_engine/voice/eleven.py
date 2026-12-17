"""ElevenLabs cloud voices. Every answer comes from the ElevenLabs API; nothing is invented when it fails.

The API key is read from the encrypted store (voice/keys.py) here in the engine only — it is never sent to the app.
"""
from __future__ import annotations

import time
from pathlib import Path

import httpx

from sx_engine.voice import keys

API = "https://api.elevenlabs.io"
KEY = "elevenlabs"
FORMATS = {"mp3": "mp3_44100_128", "wav": "pcm_44100"}


class ElevenError(RuntimeError):
    pass


def _key() -> str:
    k = keys.get_key(KEY)
    if not k:
        raise ElevenError("Add your ElevenLabs API key first (Voice Studio ▸ Providers).")
    return k


def _req(method: str, path: str, *, timeout: float = 60, **kw) -> httpx.Response:
    """One request; network errors, rate limits (429) and busy servers (5xx) are tried again up to 3 times."""
    import time
    headers = {"xi-api-key": _key(), **kw.pop("headers", {})}
    for attempt in range(4):
        try:
            r = httpx.request(method, API + path, headers=headers, timeout=timeout, **kw)
        except httpx.HTTPError as e:
            if attempt == 3:
                raise ElevenError(f"Could not reach ElevenLabs: {e}") from e
            time.sleep(2 ** attempt)
            continue
        if r.status_code in (429, 500, 502, 503, 504) and attempt < 3:
            time.sleep(float(r.headers.get("retry-after") or 2 ** (attempt + 1)))
            continue
        break
    if r.status_code >= 400:
        try:
            d = r.json().get("detail")
            msg = d.get("message") if isinstance(d, dict) else str(d)
        except Exception:  # noqa: BLE001
            msg = r.text[:300]
        raise ElevenError(f"ElevenLabs said ({r.status_code}): {msg}")
    return r


def check_key(value: str) -> dict:
    r = httpx.get(API + "/v1/user/subscription", headers={"xi-api-key": value.strip()}, timeout=30)
    if r.status_code >= 400:
        raise ElevenError("ElevenLabs did not accept this key.")
    return r.json()


def account() -> dict:
    s = _req("GET", "/v1/user/subscription").json()
    return {"tier": s.get("tier"), "characters_used": s.get("character_count"), "characters_limit": s.get("character_limit"),
            "voice_slots_used": s.get("voice_slots_used") or s.get("voice_count"), "voice_limit": s.get("voice_limit"),
            "can_clone": s.get("can_use_instant_voice_cloning"), "resets": s.get("next_character_count_reset_unix")}


def models() -> list[dict]:
    out = []
    for m in _req("GET", "/v1/models").json():
        if not m.get("can_do_text_to_speech"):
            continue
        out.append({"id": m["model_id"], "name": m.get("name"), "description": m.get("description"),
                    "languages": [{"id": l.get("language_id"), "name": l.get("name")} for l in m.get("languages") or []],
                    "style": bool(m.get("can_use_style")), "speaker_boost": bool(m.get("can_use_speaker_boost")),
                    "max_chars": m.get("maximum_text_length_per_request"),
                    # Eleven v3 reads expression tags such as [whispers] or [excited] in the text
                    "audio_tags": str(m["model_id"]).startswith("eleven_v3")})
    return out


def voices() -> list[dict]:
    r = _req("GET", "/v2/voices", params={"page_size": 100}).json()
    out = []
    for v in r.get("voices", []):
        lab = v.get("labels") or {}
        out.append({"id": v["voice_id"], "name": v.get("name"), "category": v.get("category"), "preview": v.get("preview_url"),
                    "gender": lab.get("gender"), "accent": lab.get("accent"), "age": lab.get("age"), "use": lab.get("use_case"),
                    "language": lab.get("language"), "description": v.get("description")})
    return out


def tts(text: str, voice_id: str, model_id: str, settings_: dict, out: Path, language: str | None = None, fmt: str = "mp3") -> Path:
    vs = {"stability": float(settings_.get("stability", 0.5)), "similarity_boost": float(settings_.get("similarity", 0.75))}
    if "style" in settings_:
        vs["style"] = float(settings_["style"])
    if "speaker_boost" in settings_:
        vs["use_speaker_boost"] = bool(settings_["speaker_boost"])
    if "speed" in settings_:
        vs["speed"] = float(settings_["speed"])
    body: dict = {"text": text, "model_id": model_id, "voice_settings": vs}
    if language:
        body["language_code"] = language
    if settings_.get("seed"):
        body["seed"] = int(settings_["seed"])
    r = _req("POST", f"/v1/text-to-speech/{voice_id}", params={"output_format": FORMATS[fmt]}, json=body, timeout=180)
    data = r.content
    if fmt == "wav":                                   # raw PCM 16-bit 44.1 kHz mono → WAV
        import wave
        with wave.open(str(out), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(44100)
            w.writeframes(data)
    else:
        out.write_bytes(data)
    return out


def clone(name: str, files: list[Path], description: str = "", remove_noise: bool = False) -> dict:
    fs = [("files", (f.name, f.read_bytes(), "audio/mpeg")) for f in files]
    r = _req("POST", "/v1/voices/add", data={"name": name, "description": description, "remove_background_noise": str(remove_noise).lower()},
             files=fs, timeout=300)
    return r.json()


def delete_voice(voice_id: str) -> None:
    _req("DELETE", f"/v1/voices/{voice_id}")


def history_note() -> str:
    return time.strftime("%Y-%m-%d %H:%M")


def sound(text: str, out: Path, duration: float | None = None, influence: float = 0.3, loop: bool = False) -> Path:
    """ElevenLabs text-to-sound-effects (official /v1/sound-generation). duration None = the model decides (0.5–30 s)."""
    body: dict = {"text": text, "prompt_influence": float(influence), "model_id": "eleven_text_to_sound_v2"}
    if duration:
        body["duration_seconds"] = float(duration)
    if loop:
        body["loop"] = True
    r = _req("POST", "/v1/sound-generation", params={"output_format": "mp3_44100_128"}, json=body, timeout=180)
    out.write_bytes(r.content)
    return out
