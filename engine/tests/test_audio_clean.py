"""Phase 7: Audio Studio — clean-up chain, loudness normalisation, preview and render."""
import hashlib
import subprocess
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient

from sx_engine.api.app import create_app
from sx_engine.core.config import settings
from sx_engine.edit import audio_clean as A
from sx_engine.media import analyze, ff

H = {"X-SX-Token": "test-token"}
need_ff = pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")


def test_settings_clamped_and_chain():
    s = A.AudioSettings.from_dict({"noise": 99, "presence": -50, "compress": 3, "target_lufs": -50, "junk": 1})
    assert s.noise == 40 and s.presence == -8 and s.compress == 1 and s.target_lufs == -30
    c = ",".join(A.chain(s))
    assert "afftdn=nr=40" in c and "acompressor" in c and "highpass" in c
    off = A.AudioSettings.from_dict({"noise": 0, "highpass": 0, "mud": 0, "presence": 0, "compress": 0})
    assert A.chain(off) == []
    assert set(A.PRESETS) >= {"YouTube voice", "Podcast"}


@pytest.fixture(scope="module")
def quiet_clip(tmp_path_factory):
    """A quiet 'voice' (tone bursts) with hiss, under a test picture: about -35 LUFS."""
    p = tmp_path_factory.mktemp("ac") / "quiet.mp4"
    tone = "aevalsrc='0.03*sin(2*PI*220*t)*(mod(floor(t*2),2))+0.003*(random(0)-0.5)':s=48000:d=8"
    subprocess.run([settings.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "testsrc2=s=320x180:r=25:d=8", "-f", "lavfi", "-i", tone, "-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-shortest", str(p)], check=True, creationflags=ff.NO_WINDOW)
    return p


@need_ff
def test_render_hits_target_and_keeps_video(quiet_clip, tmp_path):
    info = analyze.describe(quiet_clip)
    before_hash = hashlib.sha256(quiet_clip.read_bytes()).hexdigest()
    an = A.Analyzer(tmp_path / "cache")
    s = A.AudioSettings.from_dict(A.PRESETS["YouTube voice"])
    out = tmp_path / "clean.mp4"
    r = A.render(quiet_clip, info, s, an, out)
    assert r["before"]["input_i"] < -25
    assert abs(r["after"]["input_i"] - (-14)) < 1.0          # loudness target reached
    assert r["after"]["input_tp"] <= -1.4                     # no clipping
    o = analyze.describe(out)
    assert o["vcodec"] == "h264" and o["has_audio"] and abs(o["duration"] - info["duration"]) < 0.15
    # video stream copied bit-exact: same packets
    def vpk(p):
        return subprocess.run([settings.ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries",
                               "packet=size", "-of", "csv=p=0", str(p)], capture_output=True, text=True,
                              creationflags=ff.NO_WINDOW).stdout
    assert vpk(out) == vpk(quiet_clip)
    assert hashlib.sha256(quiet_clip.read_bytes()).hexdigest() == before_hash
    with pytest.raises(ValueError):
        A.render(quiet_clip, info, s, an, quiet_clip)


@need_ff
def test_preview_ab(quiet_clip, tmp_path):
    an = A.Analyzer(tmp_path / "c")
    s = A.AudioSettings()
    wet = A.preview(quiet_clip, s, an, 1.0, 3.0)
    dry = A.preview(quiet_clip, s, an, 1.0, 3.0, bypass=True)
    assert wet[:4] == b"RIFF" and dry[:4] == b"RIFF"
    rms = lambda b: float(np.sqrt(np.mean(np.frombuffer(b[44:], np.int16).astype(np.float64) ** 2)))  # noqa: E731
    assert rms(wet) > rms(dry) * 3     # much louder after normalisation


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    mp = pytest.MonkeyPatch()
    mp.setenv("SX_EXPORTS_DIR", str(tmp_path_factory.mktemp("exp")))
    with TestClient(create_app()) as c:
        yield c
    mp.undo()


@need_ff
def test_audio_api(client, quiet_clip):
    job = client.post("/assets/import", headers=H, json={"paths": [str(quiet_clip)]}).json()
    t0 = time.time()
    while client.get(f"/jobs/{job['id']}", headers=H).json()["status"] in ("queued", "running"):
        time.sleep(0.2)
        assert time.time() - t0 < 60
    aid = next(a["id"] for a in client.get("/assets", headers=H).json() if a["name"] == "quiet.mp4")
    pr = client.get("/audio/presets", headers=H).json()
    assert "Podcast" in pr["presets"]
    m = client.post("/audio/measure", headers=H, json={"asset_id": aid, "settings": pr["presets"]["Podcast"]}).json()
    assert m["original"]["input_i"] < -25 and m["target"] == -16
    w = client.post("/audio/preview", headers=H, json={"asset_id": aid, "start": 2, "duration": 2})
    assert w.status_code == 200 and w.headers["content-type"] == "audio/wav" and w.content[:4] == b"RIFF"
    j = client.post("/audio/render", headers=H, json={"asset_id": aid, "settings": pr["presets"]["Podcast"]}).json()
    while (st := client.get(f"/jobs/{j['id']}", headers=H).json())["status"] in ("queued", "running"):
        time.sleep(0.2)
    assert st["status"] == "done", st
    assert abs(st["result"]["after"]["input_i"] + 16) < 1.0
    assert client.post("/audio/measure", headers=H, json={"asset_id": "nope"}).status_code == 404
