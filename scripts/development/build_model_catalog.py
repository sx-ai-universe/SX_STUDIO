"""Builds engine/sx_engine/models/catalog.json: every downloadable model / runtime with a pinned
source revision, exact size and SHA-256, so SX Studio can verify each file it downloads.

Run (from repo root):  engine\\.venv\\Scripts\\python.exe scripts\\development\\build_model_catalog.py
Re-run only when adding or upgrading models; review the diff before committing.
"""
import hashlib
import json
import re
import urllib.request
from pathlib import Path

OUT = Path(__file__).resolve().parents[2] / "engine" / "sx_engine" / "models" / "catalog.json"
UA = {"User-Agent": "sx-studio-catalog-builder"}

LLAMA_TAG = "b13335"


def get(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        return r.read()


def hf_files(repo: str, wanted: list[str]) -> tuple[str, list[dict]]:
    info = json.loads(get(f"https://huggingface.co/api/models/{repo}?blobs=true"))
    rev = info["sha"]
    by_name = {s["rfilename"]: s for s in info["siblings"]}
    files = []
    for name in wanted:
        s = by_name[name]
        url = f"https://huggingface.co/{repo}/resolve/{rev}/{name}"
        if s.get("lfs"):
            sha, size = s["lfs"]["sha256"], s["lfs"]["size"]
        else:  # small git file: hash it ourselves
            data = get(url)
            sha, size = hashlib.sha256(data).hexdigest(), len(data)
        files.append({"url": url, "path": name, "size": size, "sha256": sha})
    return rev, files


def gh_assets(tag: str, names: list[str]) -> list[dict]:
    html = get(f"https://github.com/ggml-org/llama.cpp/releases/expanded_assets/{tag}").decode()
    out = []
    for n in names:
        m = re.search(rf'releases/download/{tag}/{re.escape(n)}"', html)
        rest = html[m.end():m.end() + 6000]
        sha = re.search(r"sha256:([0-9a-f]{64})", rest).group(1)
        url = f"https://github.com/ggml-org/llama.cpp/releases/download/{tag}/{n}"
        req = urllib.request.Request(url, method="HEAD", headers=UA)
        with urllib.request.urlopen(req, timeout=60) as r:
            size = int(r.headers["Content-Length"])
        out.append({"url": url, "path": n, "size": size, "sha256": sha, "extract": True})
    return out


WHISPER = [
    # id, repo, files, VRAM GB (float16), label, note
    ("whisper-tiny", "Systran/faster-whisper-tiny", ["config.json", "model.bin", "tokenizer.json", "vocabulary.txt"], 0.5,
     "Whisper Tiny", "Very fast, low accuracy. Good for testing; weak for Bangla."),
    ("whisper-small", "Systran/faster-whisper-small", ["config.json", "model.bin", "tokenizer.json", "vocabulary.txt"], 1.0,
     "Whisper Small", "Fast; usable on CPU. Bangla accuracy is basic."),
    ("whisper-medium", "Systran/faster-whisper-medium", ["config.json", "model.bin", "tokenizer.json", "vocabulary.txt"], 2.5,
     "Whisper Medium", "Better accuracy, slower."),
    ("whisper-large-v3-turbo", "deepdml/faster-whisper-large-v3-turbo-ct2",
     ["config.json", "model.bin", "preprocessor_config.json", "tokenizer.json", "vocabulary.json"], 2.5,
     "Whisper Large v3 Turbo", "Near large-v3 quality at much higher speed. Best default on GPU."),
    ("whisper-large-v3", "Systran/faster-whisper-large-v3",
     ["config.json", "model.bin", "preprocessor_config.json", "tokenizer.json", "vocabulary.json"], 4.5,
     "Whisper Large v3", "Highest accuracy, slowest. Best for difficult Bangla audio."),
]
LLMS = [
    ("qwen3-0.6b", "Qwen/Qwen3-0.6B-GGUF", "Qwen3-0.6B-Q8_0.gguf", 1.2, "Qwen3 0.6B", "Tiny; for testing or very old PCs."),
    ("qwen3-1.7b", "Qwen/Qwen3-1.7B-GGUF", "Qwen3-1.7B-Q8_0.gguf", 2.5, "Qwen3 1.7B", "Small and quick; simple commands."),
    ("qwen3-4b", "Qwen/Qwen3-4B-GGUF", "Qwen3-4B-Q4_K_M.gguf", 3.5, "Qwen3 4B", "Good balance; understands Bangla and English."),
    ("qwen3-8b", "Qwen/Qwen3-8B-GGUF", "Qwen3-8B-Q4_K_M.gguf", 6.5, "Qwen3 8B", "Best quality that fits a 12 GB GPU."),
]

catalog = {"version": 1, "models": []}
for mid, repo, files, vram, label, note in WHISPER:
    rev, fs = hf_files(repo, files)
    catalog["models"].append({"id": mid, "kind": "asr", "name": label, "description": note, "license": "MIT",
                              "source": f"huggingface.co/{repo}", "revision": rev, "vram_gb": vram,
                              "whisper_name": mid.removeprefix("whisper-"), "files": fs})
for mid, repo, fname, vram, label, note in LLMS:
    rev, fs = hf_files(repo, [fname])
    catalog["models"].append({"id": mid, "kind": "llm", "name": label, "description": note, "license": "Apache-2.0",
                              "source": f"huggingface.co/{repo}", "revision": rev, "vram_gb": vram,
                              "ram_gb": round(vram + 1.5, 1), "files": fs})
catalog["models"] += [
    {"id": "llama-cuda13", "kind": "runtime", "name": "AI Runtime (NVIDIA, CUDA 13)", "license": "MIT",
     "description": "llama.cpp server for running AI models on NVIDIA GPUs (driver with CUDA 13+).",
     "source": "github.com/ggml-org/llama.cpp", "revision": LLAMA_TAG, "requires": {"cuda_min": 13.0},
     "files": gh_assets(LLAMA_TAG, [f"llama-{LLAMA_TAG}-bin-win-cuda-13.5-x64.zip", "cudart-llama-bin-win-cuda-13.5-x64.zip"])},
    {"id": "llama-cuda12", "kind": "runtime", "name": "AI Runtime (NVIDIA, CUDA 12)", "license": "MIT",
     "description": "llama.cpp server for older NVIDIA drivers (CUDA 12.4+).",
     "source": "github.com/ggml-org/llama.cpp", "revision": LLAMA_TAG, "requires": {"cuda_min": 12.4},
     "files": gh_assets(LLAMA_TAG, [f"llama-{LLAMA_TAG}-bin-win-cuda-12.4-x64.zip", "cudart-llama-bin-win-cuda-12.4-x64.zip"])},
    {"id": "llama-cpu", "kind": "runtime", "name": "AI Runtime (CPU only)", "license": "MIT",
     "description": "llama.cpp server for PCs without an NVIDIA GPU. Slower.",
     "source": "github.com/ggml-org/llama.cpp", "revision": LLAMA_TAG, "requires": {},
     "files": gh_assets(LLAMA_TAG, [f"llama-{LLAMA_TAG}-bin-win-cpu-x64.zip"])},
]
OUT.write_text(json.dumps(catalog, indent=1, ensure_ascii=False), encoding="utf-8")
print(f"{len(catalog['models'])} entries -> {OUT}")
for m in catalog["models"]:
    print(f"  {m['id']:24} {sum(f['size'] for f in m['files']) / 1e6:8.0f} MB  {m['revision'][:10]}")
