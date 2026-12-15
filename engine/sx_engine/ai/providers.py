"""AI provider status. Phase 2 only *detects* a local runtime; chat and tools arrive in Phase 5."""
from __future__ import annotations

import json
import os
import urllib.request

OLLAMA_URL = os.environ.get("SX_OLLAMA_URL", "http://127.0.0.1:11434")


def _ollama_models() -> list[str] | None:
    try:
        with urllib.request.urlopen(f"{OLLAMA_URL}/api/tags", timeout=1.5) as r:
            return [m["name"] for m in json.load(r).get("models", [])]
    except Exception:
        return None


def status() -> dict:
    models = _ollama_models()
    online = bool(models)
    if models is None:
        reason = "No local AI runtime is running yet. The AI Model Manager arrives in Phase 5."
    elif not models:
        reason = "A local AI runtime is running but has no models installed."
    else:
        reason = None
    return {"online": online, "provider": "ollama" if models is not None else None,
            "models": models or [], "reason": reason}
