"""AI status for the dashboard / assistant panel: what is really running and installed."""
from __future__ import annotations

import json
import os
import urllib.request

OLLAMA_URL = os.environ.get("SX_OLLAMA_URL", "http://127.0.0.1:11434")


def ollama_models() -> list[str] | None:
    """Models of a user-run Ollama, or None if Ollama is not running."""
    try:
        with urllib.request.urlopen(f"{OLLAMA_URL}/api/tags", timeout=1.5) as r:
            return [m["name"] for m in json.load(r).get("models", [])]
    except Exception:
        return None


def status(llm: dict, asr_loaded: dict | None, installed: list[str]) -> dict:
    online = llm["state"] == "running"
    has_llm = any(i.startswith("qwen") for i in installed)
    has_runtime = any(i.startswith("llama-") for i in installed)
    if online:
        reason = None
    elif llm["state"] == "starting":
        reason = "The AI model is loading…"
    elif llm["state"] == "error":
        reason = llm["error"]
    elif not (has_llm and has_runtime):
        reason = "No AI model installed yet. Open the AI Model Manager to download one."
    else:
        reason = "An AI model is installed but not started."
    return {"online": online, "state": llm["state"], "provider": llm["backend"],
            "models": [llm["model_id"]] if online else [], "reason": reason,
            "can_start": has_llm and has_runtime and llm["state"] in ("stopped", "error"),
            "asr_loaded": asr_loaded, "installed": installed, "ollama": ollama_models()}
