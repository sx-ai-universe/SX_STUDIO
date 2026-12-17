"""Stem separation with Demucs (Meta, MIT licence): voice / drums / bass / other.

Demucs needs PyTorch: it runs in the private Python of core/pyrt.py (installed on request).
folder: a private Python 3.11 (python.org embeddable build), pip, PyTorch (CPU, or CUDA when an NVIDIA GPU is
there) and Demucs. Separation runs in that Python as a separate process; the engine only reads the WAVs it writes.
Model weights (htdemucs ≈ 80 MB) are downloaded by Demucs on first use into the same folder.
Remove deletes the whole folder.
"""
from __future__ import annotations

import json
import re
import time
from pathlib import Path

from sx_engine.audio import engine as A
from sx_engine.core import pyrt
from sx_engine.core.jobs import Job, jobs
from sx_engine.media import ff

PKGS = ["demucs==4.0.1", "soundfile==0.12.1", "numpy<2.3"]
MODELS = {"htdemucs": "Standard (fast)", "htdemucs_ft": "Best quality (4× slower)"}


def status() -> dict:
    st = pyrt.state()
    f = pyrt.feature("stems")
    info = {**f, "cuda": st.get("cuda"), "gpu_build": st.get("gpu_build")} if f else None
    return {"installed": bool(info), "info": info, "folder": str(pyrt.root()), "size": pyrt.size() if info else 0,
            "torch_ready": bool(st.get("torch")), "cuda_available": pyrt.has_cuda(), "models": MODELS,
            "licence": "Demucs: MIT (Meta). PyTorch: BSD."}


def start_install(gpu: bool | None = None) -> Job:
    def run(job: Job) -> dict:
        pyrt.ensure(job, gpu, PKGS, "stems")
        pyrt.run([str(pyrt.python()), "-c", "import demucs.pretrained, soundfile"], job, "Checking…", 0.97, 0.99)
        return status()
    return jobs.submit("stems-install", "Install stem separation (PyTorch + Demucs)", run, target="pyrt-install")


def remove() -> None:
    pyrt.remove_feature("stems", PKGS)


RUNNER = r'''
import sys, json, numpy as np, soundfile as sf, torch
from demucs.pretrained import get_model
from demucs.apply import apply_model
src, outdir, name, device, two = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5] == "1"
print("Loading model…", flush=True)
model = get_model(name); model.eval()
wav, sr = sf.read(src, dtype="float32", always_2d=True)
x = torch.from_numpy(wav.T.copy())
ref = x.mean(0); m, s = ref.mean(), ref.std() + 1e-8
x = (x - m) / s
dev = "cuda" if device == "cuda" and torch.cuda.is_available() else "cpu"
print("DEVICE", dev, flush=True)
with torch.no_grad():
    out = apply_model(model, x[None], device=dev, shifts=1, split=True, overlap=0.25, progress=True, num_workers=0)[0]
out = out * s + m
res = {}
names = list(model.sources)
if two:
    v = out[names.index("vocals")]
    stems = {"vocals": v, "no_vocals": out.sum(0) - v}
else:
    stems = {n: out[i] for i, n in enumerate(names)}
for n, t in stems.items():
    p = f"{outdir}/{n}.wav"
    sf.write(p, t.numpy().T, sr, subtype="PCM_24")
    res[n] = p
print("RESULT " + json.dumps(res), flush=True)
'''


def start_separate(src: dict, model: str = "htdemucs", two: bool = True, device: str = "auto") -> Job:
    if not status()["installed"]:
        raise RuntimeError("Stem separation is not installed yet.")
    if model not in MODELS:
        raise ValueError("Unknown model")
    p, info, _ = A.source(src)
    dev = "cuda" if (device == "cuda" or (device == "auto" and pyrt.state().get("cuda"))) else "cpu"
    folder = A.out_dir() / "Stems" / re.sub(r"[^\w\- ]+", "", p.stem)[:60]

    def run(job: Job) -> dict:
        t0 = time.time()
        dest = folder if not folder.exists() else A.unique(folder.parent, folder.name, "")
        dest.mkdir(parents=True, exist_ok=True)
        script = pyrt.root() / "run_stems.py"
        script.write_text(RUNNER, encoding="utf-8")
        tmp = A.home() / "tmp" / f"stem-in-{int(t0)}.wav"
        tmp.parent.mkdir(parents=True, exist_ok=True)
        try:
            job.update(0.02, "Reading the sound…")
            ff.run(["-i", str(p), "-vn", "-ac", "2", "-ar", "44100", "-c:a", "pcm_f32le", str(tmp)], duration=info.get("duration"), cancelled=lambda: job.cancelled)
            job.update(0.05, "Loading the model (the first time it is downloaded, ≈80 MB)…")
            def line(t: str) -> None:
                m = re.search(r"(\d+(?:\.\d+)?)/(\d+(?:\.\d+)?) \[", t)
                if m and float(m.group(2)):
                    job.update(0.08 + 0.85 * float(m.group(1)) / float(m.group(2)), f"Separating… {round(100 * float(m.group(1)) / float(m.group(2)))}%")
                elif "Downloading" in t:
                    job.update(0.06, "Downloading the model (first time only)…")
            text = pyrt.run([str(pyrt.python()), str(script), str(tmp), str(dest), model, dev, "1" if two else "0"], job, on_line=line)
        finally:
            tmp.unlink(missing_ok=True)
        m = re.search(r"RESULT (.*)", text)
        if not m:
            raise RuntimeError("Demucs gave no result:\n" + text[-500:])
        files = json.loads(m.group(1))
        used = "GPU" if "DEVICE cuda" in text else "CPU"
        out = {}
        for n, f in files.items():
            aid = A.add_to_library(Path(f))
            out[n] = {"path": f, "asset_id": aid}
            A.remember({"module": "audio", "kind": f"stem {n}", "output": f, "asset_id": aid, "source": str(p)})
        return {"stems": out, "folder": str(dest), "device": used, "seconds": round(time.time() - t0, 1)}
    return jobs.submit("stems", f"Separate stems of {p.name}", run, target=f"stems:{p}")
