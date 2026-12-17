"""Audio Studio API: effects, presets, preview, process, analyze, projects, record, clip tools — through HTTP."""
import io
import time
import wave

import numpy as np
import pytest
from fastapi.testclient import TestClient

from sx_engine.api.app import create_app
from sx_engine.core.config import settings

H = {"X-SX-Token": "test-token"}
pytestmark = pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")


@pytest.fixture(scope="module")
def client():
    with TestClient(create_app()) as c:
        yield c


def _wav(sec=4.0, f=330, sr=48000):
    t = np.arange(int(sec * sr)) / sr
    x = 0.3 * np.sin(2 * np.pi * f * t) * (np.sin(2 * np.pi * 1.5 * t) > 0)   # sound, silence, sound…
    b = io.BytesIO()
    with wave.open(b, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes((x * 32767).astype("<i2").tobytes())
    return b.getvalue()


def _wait(client, j, t=120):
    t0 = time.time()
    while (s := client.get(f"/jobs/{j['id']}", headers=H).json())["status"] in ("queued", "running"):
        time.sleep(0.2)
        assert time.time() - t0 < t
    return s


def test_audio_studio_api(client, tmp_path):
    reg = client.get("/audio/v2/effects", headers=H).json()
    assert len(reg["effects"]) >= 39 and "repair" in reg["groups"]
    pre = client.get("/audio/v2/presets", headers=H).json()
    assert {"YouTube", "Podcast", "Dialogue"} <= set(pre["mastering"])

    rec = client.post("/audio/v2/record", headers=H, params={"name": "test take"}, content=_wav())
    assert rec.status_code == 200, rec.text
    rec = rec.json()
    src = {"asset_id": rec["asset_id"]}
    assert client.post("/audio/v2/record", headers=H, content=b"not a wav").status_code == 422

    chain = [{"id": "noise"}, {"id": "compressor"}]
    wav = client.post("/audio/v2/preview", headers=H, json={"source": src, "chain": chain, "start": 0, "dur": 2})
    assert wav.status_code == 200 and wav.content[:4] == b"RIFF"

    j = _wait(client, client.post("/audio/v2/process", headers=H, json={"source": src, "chain": chain,
              "out": {"format": "flac", "lufs": -18, "folder": str(tmp_path)}}).json())
    assert j["status"] == "done", j.get("error")
    assert abs(j["result"]["after"]["input_i"] + 18) < 1 and j["result"]["asset_id"]
    assert client.get("/audio/v2/history", headers=H).json()[0]["output"] == j["result"]["output"]

    a = _wait(client, client.post("/audio/v2/analyze", headers=H, json={"source": src}).json())
    assert a["status"] == "done" and a["result"]["integrated"] < 0 and a["result"]["spectrum"]

    keep = client.post("/audio/v2/clip/speech", headers=H, json={"path": rec["path"], "start": 0, "end": 4, "min_silence": 0.2}).json()["keep"]
    assert len(keep) >= 2
    g = client.post("/audio/v2/clip/normalize", headers=H, json={"path": rec["path"], "start": 0, "end": 4}).json()
    assert 8 < g["gain_db"] < 12                                    # 0.3 peak ≈ -10.5 dB → +9.5 dB to -1 dB
    s = client.post("/audio/v2/clip/sync", headers=H, json={"ref": {"path": rec["path"], "src_in": 0, "src_out": 4},
                                                             "other": {"path": rec["path"], "src_in": 0.5, "src_out": 4}}).json()
    assert abs(s["offset"] - 0.5) < 0.05 or abs(s["offset"] + 0.5) < 0.05

    proj = {"name": "API mix", "tracks": [{"name": "A", "clips": [{"path": rec["path"], "asset_id": rec["asset_id"], "src_out": 4}]}]}
    saved = client.put("/audio/v2/projects", headers=H, json=proj).json()
    assert client.get(f"/audio/v2/projects/{saved['id']}", headers=H).json()["name"] == "API mix"
    assert any(p["id"] == saved["id"] for p in client.get("/audio/v2/projects", headers=H).json())
    pv = client.post("/audio/v2/projects/preview", headers=H, json={"project": proj, "start": 0, "dur": 2})
    assert pv.status_code == 200 and pv.content[:4] == b"RIFF"
    ex = _wait(client, client.post("/audio/v2/projects/export", headers=H, json={"project": saved, "out": {"format": "wav", "folder": str(tmp_path)}}).json())
    assert ex["status"] == "done", ex.get("error")
    client.delete(f"/audio/v2/projects/{saved['id']}", headers=H)

    assert client.put("/audio/v2/presets/Mine", headers=H, json={"chain": chain, "out": {"lufs": -16}}).status_code == 200
    assert "Mine" in client.get("/audio/v2/presets", headers=H).json()["user"]
    client.delete("/audio/v2/presets/Mine", headers=H)
    assert client.get("/audio/v2/status", headers=H).json()["dsp"] == "cpu"
