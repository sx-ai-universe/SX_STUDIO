"""Settings ▸ Clean up & reset: only work is removed; originals, exports, models, fonts and settings stay."""
import hashlib
import subprocess
import time

import pytest
from fastapi.testclient import TestClient

from sx_engine.api.app import create_app
from sx_engine.core.config import settings
from sx_engine.media import ff

H = {"X-SX-Token": "test-token"}
need_ff = pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")


@pytest.fixture(scope="module")
def client():
    with TestClient(create_app()) as c:
        yield c


def _wait(client, j, t=60):
    t0 = time.time()
    while (s := client.get(f"/jobs/{j['id']}", headers=H).json())["status"] in ("queued", "running"):
        time.sleep(0.2)
        assert time.time() - t0 < t
    return s


def test_free_memory_and_report(client):
    r = client.post("/system/free-memory", headers=H).json()
    assert r["after"]["whisper"] is None and "process_mb" in r["after"]
    rep = client.get("/system/cleanup", headers=H).json()
    assert {"cache", "library", "projects", "motion", "presets", "activity", "temp"} <= set(rep["parts"])
    assert isinstance(rep["history"], list)


def test_reset_needs_confirmation_and_known_parts(client):
    assert client.post("/system/reset", headers=H, json={"parts": ["cache"]}).status_code == 422
    assert client.post("/system/reset", headers=H, json={"parts": ["models"], "confirm": "RESET"}).status_code == 422
    assert client.post("/system/reset", headers=H, json={"parts": [], "confirm": "RESET"}).status_code == 422


@need_ff
def test_reset_work_keeps_originals_and_settings(client, tmp_path):
    clip = tmp_path / "keep me.mp4"
    subprocess.run([settings.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "testsrc2=s=320x180:r=25:d=2", "-f", "lavfi", "-i", "sine=d=2", "-c:v", "libx264",
                    "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(clip)], check=True, creationflags=ff.NO_WINDOW)
    digest = hashlib.sha256(clip.read_bytes()).hexdigest()
    _wait(client, client.post("/assets/import", headers=H, json={"paths": [str(clip)]}).json())
    model_marker = settings.models_dir / "marker.txt"
    model_marker.parent.mkdir(parents=True, exist_ok=True)
    model_marker.write_text("model")
    (settings.data_dir / "settings.json").write_text('{"x": 1}', encoding="utf-8")
    assert client.get("/assets", headers=H).json()
    before = client.get("/system/cleanup", headers=H).json()
    assert before["parts"]["library"]["items"] >= 1 and before["parts"]["cache"]["bytes"] > 0

    r = client.post("/system/reset", headers=H, json={"parts": ["library", "projects", "activity", "temp"],
                                                       "confirm": "RESET"}).json()
    assert "cache" in r["parts"] and r["freed_bytes"] > 0          # previews go with the library
    assert client.get("/assets", headers=H).json() == []
    after = client.get("/system/cleanup", headers=H).json()
    assert after["parts"]["cache"]["bytes"] == 0 and after["history"][0]["at"] == r["at"]
    # untouched
    assert hashlib.sha256(clip.read_bytes()).hexdigest() == digest
    assert model_marker.read_text() == "model"
    assert (settings.data_dir / "settings.json").read_text(encoding="utf-8") == '{"x": 1}'
    # the app still works after a reset: the same file imports again
    _wait(client, client.post("/assets/import", headers=H, json={"paths": [str(clip)]}).json())
    assert len(client.get("/assets", headers=H).json()) == 1



@need_ff
def test_reset_media_takes_every_file_out_of_every_tool(client, tmp_path):
    clip = tmp_path / "work.mp4"
    subprocess.run([settings.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "testsrc2=s=320x180:r=25:d=2", "-f", "lavfi", "-i", "sine=d=2", "-c:v", "libx264",
                    "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(clip)], check=True, creationflags=ff.NO_WINDOW)
    digest = hashlib.sha256(clip.read_bytes()).hexdigest()
    _wait(client, client.post("/assets/import", headers=H, json={"paths": [str(clip)]}).json())
    rep = client.get("/system/cleanup", headers=H).json()["parts"]["media"]
    assert rep["items"] >= 1 and rep["bytes"] > 0
    r = client.post("/system/reset", headers=H, json={"parts": ["media"], "confirm": "RESET"}).json()
    assert {"media", "library", "cache"} <= set(r["parts"])
    assert client.get("/assets", headers=H).json() == []
    assert client.get("/system/cleanup", headers=H).json()["parts"]["media"] == {"bytes": 0, "items": 0, "captions": 0}
    assert hashlib.sha256(clip.read_bytes()).hexdigest() == digest   # the original on disk is untouched


@need_ff
def test_reset_clears_sounds_from_every_list(client):
    """Sound Effects sounds join the media library only when used; a reset takes them out of every picker
    and opening the Sound library afterwards does not put them back."""
    pack = client.post("/audio/v2/sounds/sx-pack", headers=H).json()
    sx = next(x for x in pack if x["source"] == "sx")
    names = lambda: {a["name"] for a in client.get("/assets", headers=H).json()}
    client.get("/audio/v2/sounds", headers=H)
    assert not any(n.endswith(".wav") and n.startswith(sx["name"]) for n in names())   # listing adds nothing
    aid = client.post(f"/audio/v2/sounds/{sx['id']}/asset", headers=H).json()["asset_id"]
    assert client.get(f"/assets/{aid}", headers=H).status_code == 200                  # used → in the library
    assert client.post("/system/reset", headers=H, json={"parts": ["media"], "confirm": "RESET"}).status_code == 200
    lib = client.get("/audio/v2/sounds", headers=H).json()["sounds"]
    assert client.get("/assets", headers=H).json() == []                                # gone from every list
    assert all(x["source"] == "sx" and not x["asset_id"] for x in lib)                 # SX sounds stay, unlinked
