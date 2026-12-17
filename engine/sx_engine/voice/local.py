"""Local text-to-speech: Meta MMS-TTS (VITS) models, run in the private Python (core/pyrt.py).

The registry lists only models whose language and licence were checked on their model card, and a model counts
as working only after it has been downloaded AND a test sentence was synthesised here ("verified").
MMS-TTS is CC-BY-NC-4.0: free for non-commercial use only — the app says so next to every voice.
"""
from __future__ import annotations

import json
import time
import uuid
from pathlib import Path

from sx_engine.core import pyrt
from sx_engine.core.config import settings
from sx_engine.core.jobs import Job, jobs

PKGS = ["transformers==4.46.3", "soundfile==0.12.1", "numpy<2.3"]
LICENCE = "CC-BY-NC-4.0 — non-commercial use only (Meta MMS)"
MODELS: dict[str, dict] = {
    "mms-ben": {"name": "Bengali (MMS)", "repo": "facebook/mms-tts-ben", "language": "bn", "size_mb": 145, "licence": LICENCE,
                "test": "আমি বাংলায় কথা বলতে পারি।", "voices": [{"id": "default", "name": "MMS Bengali", "gender": "male"}]},
    "mms-eng": {"name": "English (MMS)", "repo": "facebook/mms-tts-eng", "language": "en", "size_mb": 145, "licence": LICENCE,
                "test": "This is a test of the local English voice.", "voices": [{"id": "default", "name": "MMS English", "gender": "male"}]},
}
# what these models really let you change
CONTROLS = {"speed": {"label": "Speed", "min": 0.5, "max": 2.0, "default": 1.0, "step": 0.05},
            "variation": {"label": "Expressiveness", "min": 0.1, "max": 1.0, "default": 0.667, "step": 0.01,
                          "help": "How much the voice varies (VITS noise scale)"},
            "seed": {"label": "Take", "min": 0, "max": 9999, "default": 0, "step": 1, "help": "A different take of the same text"}}


def _state() -> Path:
    return pyrt.root() / "tts-models.json"


def model_state() -> dict:
    try:
        return json.loads(_state().read_text())
    except Exception:  # noqa: BLE001
        return {}


def status() -> dict:
    st = model_state()
    return {"runtime": bool(pyrt.feature("tts")), "torch_ready": bool(pyrt.state().get("torch")), "cuda": pyrt.state().get("cuda"),
            "cuda_available": pyrt.has_cuda(), "folder": str(pyrt.root()),
            "models": [{"id": k, **{x: v[x] for x in ("name", "language", "size_mb", "licence", "voices")}, **st.get(k, {})} for k, v in MODELS.items()],
            "controls": CONTROLS}


RUNNER = r'''
import sys, json, numpy as np, soundfile as sf, torch
from transformers import VitsModel, AutoTokenizer
job = json.load(open(sys.argv[1], encoding="utf-8"))
dev = "cuda" if job.get("device") == "cuda" and torch.cuda.is_available() else "cpu"
tok = AutoTokenizer.from_pretrained(job["repo"])
model = VitsModel.from_pretrained(job["repo"]).to(dev).eval()
model.speaking_rate = float(job.get("speed", 1.0))
model.noise_scale = float(job.get("variation", 0.667))
sr = model.config.sampling_rate
print("READY", sr, dev, flush=True)
for i, it in enumerate(job["items"]):
    torch.manual_seed(int(job.get("seed", 0)) + i)
    ids = tok(it["text"], return_tensors="pt").to(dev)
    if ids["input_ids"].shape[-1] < 2:
        raise SystemExit("This voice cannot read this text (no letters it knows).")
    with torch.no_grad():
        wav = model(**ids).waveform[0].float().cpu().numpy()
    sf.write(it["out"], wav, sr, subtype="PCM_16")
    print("DONE", i, round(len(wav) / sr, 3), flush=True)
'''


def _work() -> Path:
    d = settings.data_dir / "voice" / "tmp"
    d.mkdir(parents=True, exist_ok=True)
    return d


def synth(model_id: str, items: list[dict], params: dict, job: Job | None = None, p0: float = 0.05, p1: float = 0.95) -> list[float]:
    """items: [{text, out}] → WAV files; returns their durations."""
    m = MODELS[model_id]
    script = pyrt.root() / "run_tts.py"
    script.write_text(RUNNER, encoding="utf-8")
    spec = _work() / f"job-{uuid.uuid4().hex[:8]}.json"
    spec.write_text(json.dumps({"repo": m["repo"], "items": items, "device": "cuda" if pyrt.state().get("cuda") else "cpu",
                                "speed": params.get("speed", 1.0), "variation": params.get("variation", 0.667),
                                "seed": params.get("seed", 0)}, ensure_ascii=False), encoding="utf-8")
    durs: list[float] = []

    def line(t: str) -> None:
        if t.startswith("DONE") and job:
            durs.append(float(t.split()[2]))
            job.update(p0 + (p1 - p0) * len(durs) / len(items), f"Speaking… {len(durs)}/{len(items)}")
        elif t.startswith("READY") and job:
            job.update(p0, "Speaking…")
    try:
        out = pyrt.run([str(pyrt.python()), str(script), str(spec)], job, on_line=line, timeout=3600)
    finally:
        spec.unlink(missing_ok=True)
    if not durs:
        durs = [float(x.split()[2]) for x in out.splitlines() if x.startswith("DONE")]
    return durs


def start_install(model_id: str, gpu: bool | None = None) -> Job:
    if model_id not in MODELS:
        raise ValueError("Unknown voice model")
    m = MODELS[model_id]

    def run(job: Job) -> dict:
        if not pyrt.feature("tts"):
            pyrt.ensure(job, gpu, PKGS, "tts", p_end=0.85)
        job.update(0.86, f"Downloading {m['name']} (≈{m['size_mb']} MB) and testing it…")
        out = _work() / f"verify-{model_id}.wav"
        t0 = time.time()
        durs = synth(model_id, [{"text": m["test"], "out": str(out)}], {}, job, 0.87, 0.99)
        ok = bool(durs) and durs[0] > 0.3 and out.exists()
        out.unlink(missing_ok=True)
        if not ok:
            raise RuntimeError("The model was downloaded but did not produce speech.")
        st = model_state()
        st[model_id] = {"installed": True, "verified": True, "verified_at": time.strftime("%Y-%m-%d %H:%M"), "test_seconds": round(time.time() - t0, 1)}
        _state().write_text(json.dumps(st))
        return status()
    return jobs.submit("tts-install", f"Install local voice: {m['name']}", run, target="pyrt-install")


def remove_model(model_id: str) -> None:
    import shutil
    m = MODELS[model_id]
    cache = pyrt.root() / "hf" / "hub" / ("models--" + m["repo"].replace("/", "--"))
    shutil.rmtree(cache, ignore_errors=True)
    st = model_state()
    st.pop(model_id, None)
    _state().write_text(json.dumps(st))
    if not st:
        pyrt.remove_feature("tts", PKGS)
