"""Turns detected hardware + the chosen performance mode into concrete processing settings.

These are the settings later phases will actually use (transcription in Phase 5,
encoding in Phase 11). Numbers are sizing estimates from the model publishers'
published memory needs; Phase 5 will measure real usage on this PC and adjust.
"""
from __future__ import annotations

from typing import Any, Literal

from sx_engine.gpu import workload

Mode = Literal["performance", "balanced", "quality", "power_saving", "cpu"]

MODES: dict[str, dict[str, str]] = {
    "performance": {"label": "Performance", "summary": "Fastest results. Uses the GPU fully, slightly lower quality."},
    "balanced": {"label": "Balanced", "summary": "Good speed and quality. Recommended for most work."},
    "quality": {"label": "Quality", "summary": "Best accuracy and image quality. Slower."},
    "power_saving": {"label": "Power Saving", "summary": "Cooler and quieter: fewer CPU cores, smaller GPU batches. Slower."},
    "cpu": {"label": "CPU Compatibility", "summary": "Does not use the graphics card. Slowest, but works on any PC."},
}

# Approximate VRAM needs of Faster-Whisper models (GB), float16 on GPU.
_WHISPER_VRAM = {"large-v3": 4.5, "large-v3-turbo": 2.5, "medium": 2.5, "small": 1.0}


def _pick_whisper(mode: Mode, budget_gb: float, has_gpu: bool) -> dict[str, Any]:
    if mode == "cpu" or not has_gpu:
        return {"model": "small", "device": "cpu", "compute_type": "int8",
                "why": "No GPU used: the small model keeps CPU transcription at a usable speed."}
    wanted = {"quality": ["large-v3", "large-v3-turbo", "medium", "small"],
              "balanced": ["large-v3-turbo", "medium", "small"],
              "performance": ["large-v3-turbo", "small"],
              "power_saving": ["large-v3-turbo", "medium", "small"]}[mode]
    for m in wanted:
        if _WHISPER_VRAM[m] <= budget_gb:
            return {"model": m, "device": "cuda", "compute_type": "float16",
                    "why": f"Needs about {_WHISPER_VRAM[m]} GB VRAM, within your {budget_gb:.1f} GB budget."}
    return {"model": "small", "device": "cpu", "compute_type": "int8",
            "why": "Not enough free VRAM for a GPU model; using CPU."}


def _pick_encoder(mode: Mode, ff: dict[str, Any]) -> dict[str, Any]:
    nvenc = ff.get("nvenc_h264") and mode != "cpu"
    if nvenc:
        preset = {"performance": "p2", "balanced": "p4", "quality": "p7", "power_saving": "p4"}[mode]
        return {"video_codec": "h264_nvenc", "hevc_codec": "hevc_nvenc" if ff.get("nvenc_hevc") else "libx265",
                "preset": preset, "hardware": True,
                "why": "NVENC passed a real test encode on this PC."}
    preset = {"performance": "veryfast", "balanced": "medium", "quality": "slow", "power_saving": "fast",
              "cpu": "medium"}[mode]
    have_x264 = ff.get("encoders", {}).get("libx264", False)
    return {"video_codec": "libx264" if have_x264 else None, "hevc_codec": "libx265", "preset": preset,
            "hardware": False,
            "why": "CPU mode selected." if mode == "cpu" else "NVENC not available; using CPU encoding."}


def _pick_llm(mode: Mode, budget_gb: float, ram_gb: float, has_gpu: bool) -> dict[str, Any]:
    # 4-bit quantized models: ~0.6 GB per billion parameters + ~1 GB context.
    if mode != "cpu" and has_gpu and budget_gb >= 6.5 and mode != "performance":
        return {"model_id": "qwen3-8b", "size": "8B", "quantization": "Q4_K_M", "device": "cuda",
                "why": "Fits fully in your VRAM budget; best quality for Bangla and English."}
    if mode != "cpu" and has_gpu and budget_gb >= 3.5:
        return {"model_id": "qwen3-4b", "size": "4B", "quantization": "Q4_K_M", "device": "cuda",
                "why": "Fast and fits the VRAM budget with room for video work."}
    if ram_gb >= 16:
        return {"model_id": "qwen3-4b", "size": "4B", "quantization": "Q4_K_M", "device": "cpu",
                "why": "Runs on CPU and system RAM (slower than GPU)."}
    return {"model_id": "qwen3-1.7b", "size": "1.7B", "quantization": "Q8_0", "device": "cpu",
            "why": "Small model for limited RAM."}


def recommend(info: dict[str, Any], mode: Mode, vram_budget_percent: int) -> dict[str, Any]:
    gpus = info.get("gpus") or []
    has_gpu = bool(gpus)
    vram_total_gb = gpus[0]["vram_total_mb"] / 1024 if has_gpu else 0.0
    budget_gb = round(vram_total_gb * vram_budget_percent / 100, 1)
    ff = info.get("ffmpeg", {})
    return {
        "mode": mode,
        "vram_budget_gb": budget_gb,
        "transcription": _pick_whisper(mode, budget_gb, has_gpu),
        "encoding": _pick_encoder(mode, ff),
        "decoding": {"hardware": bool(ff.get("nvdec_h264")) and mode != "cpu"},
        "llm": _pick_llm(mode, budget_gb, info.get("ram_total_gb", 0), has_gpu),
        # Parallel background jobs: GPU work is serialized; CPU work uses half the threads.
        "max_parallel_jobs": 1 if mode in ("quality", "power_saving") else 2,
        "cpu_threads": workload.profile(mode)["threads"],
        "cpu_threads_total": workload.THREADS,
        "priority": workload.profile(mode)["priority"],
    }
