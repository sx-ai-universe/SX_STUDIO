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
SHERPA_PKGS = ["sherpa-onnx==2.0.4", "soundfile==0.12.1", "numpy<2.3"]
LICENCE = "CC-BY-NC-4.0 — non-commercial use only (Meta MMS)"
KOKORO_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_0.tar.bz2"
# speaker ids read from the model's own metadata (id2speaker); only the English voices are offered
_KV = [(0, "Alloy", "female", "US"), (1, "Aoede", "female", "US"), (2, "Bella", "female", "US"), (3, "Heart", "female", "US"),
       (4, "Jessica", "female", "US"), (5, "Kore", "female", "US"), (6, "Nicole (soft, whispery)", "female", "US"), (7, "Nova", "female", "US"),
       (8, "River", "female", "US"), (9, "Sarah", "female", "US"), (10, "Sky", "female", "US"), (11, "Adam", "male", "US"),
       (12, "Echo", "male", "US"), (13, "Eric", "male", "US"), (14, "Fenrir", "male", "US"), (15, "Liam", "male", "US"),
       (16, "Michael", "male", "US"), (17, "Onyx (deep)", "male", "US"), (18, "Puck", "male", "US"), (20, "Alice", "female", "UK"),
       (21, "Emma", "female", "UK"), (22, "Isabella", "female", "UK"), (23, "Lily", "female", "UK"), (24, "Daniel", "male", "UK"),
       (25, "Fable", "male", "UK"), (26, "George", "male", "UK"), (27, "Lewis", "male", "UK")]
MODELS: dict[str, dict] = {
    "mms-ben": {"name": "Bengali (MMS)", "engine": "mms", "repo": "facebook/mms-tts-ben", "language": "bn", "languages": ["Bengali"],
                "size_mb": 145, "licence": LICENCE, "quality": "Clear, robotic in places; one voice", "ram": "≈1 GB", "vram": "≈0.5 GB (optional)",
                "offline": True, "controls": ["speed", "variation", "seed"],
                "test": "আমি বাংলায় কথা বলতে পারি।", "voices": [{"id": "default", "name": "MMS Bengali", "gender": "male", "accent": "Bengali"}]},
    "mms-eng": {"name": "English (MMS)", "engine": "mms", "repo": "facebook/mms-tts-eng", "language": "en", "languages": ["English"],
                "size_mb": 145, "licence": LICENCE, "quality": "Clear, plain; one voice", "ram": "≈1 GB", "vram": "≈0.5 GB (optional)",
                "offline": True, "controls": ["speed", "variation", "seed"],
                "test": "This is a test of the local English voice.", "voices": [{"id": "default", "name": "MMS English", "gender": "male", "accent": "neutral"}]},
    "kokoro-en": {"name": "English (Kokoro, 27 voices)", "engine": "kokoro", "language": "en", "languages": ["English (US)", "English (UK)"],
                  "size_mb": 135, "licence": "Apache-2.0 — free for commercial use", "quality": "Natural; male and female voices",
                  "ram": "≈1.5 GB", "vram": "not used (CPU, ONNX Runtime)", "offline": True, "controls": ["speed"],
                  "test": "Hello, this is a test of the local English voice.",
                  "voices": [{"id": str(i), "name": n, "gender": g, "accent": a} for i, n, g, a in _KV]},
}
# models looked at and NOT offered, and why (the spec asks to document this)
EVALUATED = [
    {"name": "Piper", "why": "No Bengali voice in the official Piper voice list; English voices have mixed dataset licences."},
    {"name": "XTTS-v2 (Coqui)", "why": "Does not list Bengali; Coqui Public Model Licence is non-commercial; needs ≈4 GB VRAM."},
    {"name": "Kokoro (other languages)", "why": "Kokoro v1.0 also speaks es, fr, hi, it, ja, pt, zh but not Bengali; only its English voices are offered."},
]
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
            "models": [{"id": k, **{x: v[x] for x in ("name", "engine", "language", "languages", "size_mb", "licence", "voices", "quality", "ram", "vram", "offline", "controls")},
                        **st.get(k, {})} for k, v in MODELS.items()],
            "controls": CONTROLS, "evaluated": EVALUATED, "gpu": _gpu()}


def _gpu() -> dict | None:
    from sx_engine.audio.tools import gpu_info
    return gpu_info()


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


KOKORO_RUNNER = r'''
import sys, json, os, soundfile as sf, sherpa_onnx
job = json.load(open(sys.argv[1], encoding="utf-8"))
d = job["dir"]
cfg = sherpa_onnx.OfflineTtsConfig(model=sherpa_onnx.OfflineTtsModelConfig(
    kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(model=os.path.join(d, "model.int8.onnx"), voices=os.path.join(d, "voices.bin"),
        tokens=os.path.join(d, "tokens.txt"), lexicon=os.path.join(d, "lexicon-gb-en.txt" if job.get("uk") else "lexicon-us-en.txt"),
        data_dir=os.path.join(d, "espeak-ng-data"), dict_dir=os.path.join(d, "dict"), lang="en-gb" if job.get("uk") else "en-us"),
    num_threads=4, provider="cpu"), max_num_sentences=1)
tts = sherpa_onnx.OfflineTts(cfg)
print("READY", tts.sample_rate, "cpu", flush=True)
for i, it in enumerate(job["items"]):
    a = tts.generate(it["text"], sid=int(job.get("voice", 0)), speed=float(job.get("speed", 1.0)))
    if len(a.samples) == 0:
        raise SystemExit("The voice produced no sound for this text.")
    sf.write(it["out"], a.samples, a.sample_rate, subtype="PCM_16")
    print("DONE", i, round(len(a.samples) / a.sample_rate, 3), flush=True)
'''


def kokoro_dir() -> Path:
    return pyrt.root() / "voices" / "kokoro-int8-multi-lang-v1_0"


def synth(model_id: str, items: list[dict], params: dict, job: Job | None = None, p0: float = 0.05, p1: float = 0.95, voice: str | None = None) -> list[float]:
    """items: [{text, out}] → WAV files; returns their durations. Runs in a separate process that ends afterwards,
    so the model never stays in memory / VRAM."""
    m = MODELS[model_id]
    if m["engine"] == "kokoro":
        script = pyrt.root() / "run_kokoro.py"
        script.write_text(KOKORO_RUNNER, encoding="utf-8")
        vid = int(voice or 3)
        body = {"dir": str(kokoro_dir()), "items": items, "voice": vid, "speed": params.get("speed", 1.0), "uk": 20 <= vid <= 27}
    else:
        script = pyrt.root() / "run_tts.py"
        script.write_text(RUNNER, encoding="utf-8")
        body = {"repo": m["repo"], "items": items, "device": "cuda" if pyrt.state().get("cuda") and params.get("device") != "cpu" else "cpu",
                "speed": params.get("speed", 1.0), "variation": params.get("variation", 0.667), "seed": params.get("seed", 0)}
    spec = _work() / f"job-{uuid.uuid4().hex[:8]}.json"
    spec.write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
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
        if m["engine"] == "kokoro":
            if not pyrt.feature("tts-kokoro"):
                pyrt.ensure(job, gpu, SHERPA_PKGS, "tts-kokoro", p_end=0.3, torch=False)
            if not (kokoro_dir() / "model.int8.onnx").exists():
                import tarfile
                arc = pyrt.root() / "voices" / "kokoro.tar.bz2"
                pyrt.download(KOKORO_URL, arc, job, f"Downloading {m['name']}…", 0.3, 0.8)
                job.update(0.82, "Unpacking…")
                with tarfile.open(arc, "r:bz2") as tf:
                    tf.extractall(arc.parent, filter="data")
                arc.unlink(missing_ok=True)
        elif not pyrt.feature("tts"):
            pyrt.ensure(job, gpu, PKGS, "tts", p_end=0.85)
        job.update(0.86, f"Testing {m['name']} with a sentence…")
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
    if m["engine"] == "kokoro":
        shutil.rmtree(kokoro_dir(), ignore_errors=True)
    else:
        shutil.rmtree(pyrt.root() / "hf" / "hub" / ("models--" + m["repo"].replace("/", "--")), ignore_errors=True)
    st = model_state()
    st.pop(model_id, None)
    _state().write_text(json.dumps(st))
    if not any(MODELS[k]["engine"] == "mms" for k in st):
        if pyrt.feature("tts"):
            pyrt.remove_feature("tts", PKGS)
    if "kokoro-en" not in st and pyrt.feature("tts-kokoro"):
        pyrt.remove_feature("tts-kokoro", SHERPA_PKGS)
