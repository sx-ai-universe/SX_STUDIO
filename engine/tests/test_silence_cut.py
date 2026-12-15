"""Phase 7: Silence & Cut — planning cuts and rendering a new video without the silent parts."""
import hashlib
import subprocess
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient

from sx_engine.api.app import create_app
from sx_engine.core.config import settings
from sx_engine.edit import silence_cut as S
from sx_engine.media import analyze, derive, ff

H = {"X-SX-Token": "test-token"}
# Tone, silent 1–3 s and 4–5 s, 6 s total
TONE = "aevalsrc='if(between(t,1,3)+between(t,4,5),0,0.5*sin(2*PI*440*t))':s=48000:d=6"


def test_plan_pads_and_drops_short():
    p = S.plan([[0.0, 0.5], [1.0, 3.0], [4.0, 4.4], [5.5, 6.0]], 6.0, padding=0.15, min_cut=0.3)
    # leading silence: cut from 0 up to `padding` before the first word; trailing: from `padding` after the
    # last word to the end; 4.0–4.4 becomes 0.1 s after padding → not worth a cut
    assert p["cuts"] == [[0.0, 0.35], [1.15, 2.85], [5.65, 6.0]]
    assert p["cut_count"] == 3 and abs(p["new_duration"] - (6 - p["removed_seconds"])) < 0.01


def test_keeps_and_validation():
    assert S.keeps_from_cuts([[1, 2], [3, 4]], 5) == [[0, 1], [2, 3], [4, 5]]
    assert S.keeps_from_cuts([[0, 1], [0.5, 2]], 3) == [[2, 3]]  # overlapping cuts merge
    with pytest.raises(ValueError):
        S.validate_cuts([[2, 1]], 5)
    with pytest.raises(ValueError):
        S.validate_cuts([[0, 5]], 5)  # nothing left


need_ff = pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")


@pytest.fixture(scope="module")
def clip(tmp_path_factory):
    p = tmp_path_factory.mktemp("sc") / "talk.mp4"
    subprocess.run([settings.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "testsrc2=s=640x360:r=30:d=6", "-f", "lavfi", "-i", TONE, "-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-shortest", str(p)], check=True, creationflags=ff.NO_WINDOW)
    return p


@need_ff
def test_detect_and_render_removes_silence(clip, tmp_path):
    info = analyze.describe(clip)
    d = S.detect(clip, info, -35, 0.5, 0.1, 0.3)
    assert d["cut_count"] == 2
    (a1, b1), (a2, b2) = d["cuts"]
    assert abs(a1 - 1.1) < 0.06 and abs(b1 - 2.9) < 0.06 and abs(a2 - 4.1) < 0.06 and abs(b2 - 4.9) < 0.06
    before = hashlib.sha256(clip.read_bytes()).hexdigest()
    out = tmp_path / "cut.mp4"
    r = S.render(clip, info, d["cuts"], out, {"hardware": True, "video_codec": "h264_nvenc"})
    assert r["encoder"] in ("h264_nvenc", "libx264") and r["pieces"] == 3
    assert hashlib.sha256(clip.read_bytes()).hexdigest() == before  # original untouched
    o = analyze.describe(out)
    assert abs(o["duration"] - d["new_duration"]) < 0.12 and o["has_audio"] and o["vcodec"] == "h264"
    # the long silences are gone: only short padded gaps (< 0.3 s) remain
    s2 = derive.silence(out, o, -35, 0.25)
    assert all(b - a < 0.3 for a, b in s2["silences"])


@need_ff
def test_render_refuses_original_as_output(clip):
    with pytest.raises(ValueError):
        S.render(clip, analyze.describe(clip), [[1, 2]], clip, {})


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    mp = pytest.MonkeyPatch()
    mp.setenv("SX_EXPORTS_DIR", str(tmp_path_factory.mktemp("exp")))
    with TestClient(create_app()) as c:
        yield c
    mp.undo()


@need_ff
def test_silence_api(client, clip):
    t0 = time.time()
    job = client.post("/assets/import", headers=H, json={"paths": [str(clip)]}).json()
    while client.get(f"/jobs/{job['id']}", headers=H).json()["status"] in ("queued", "running"):
        time.sleep(0.2)
        assert time.time() - t0 < 60
    aid = next(a["id"] for a in client.get("/assets", headers=H).json() if a["name"] == "talk.mp4")
    d = client.post("/edit/silence/detect", headers=H, json={"asset_id": aid, "noise_db": -35, "min_silence": 0.5}).json()
    assert d["cut_count"] == 2
    keep_one = d["cuts"][:1]  # the user un-ticked the second cut
    j = client.post("/edit/silence/render", headers=H, json={"asset_id": aid, "cuts": keep_one}).json()
    while (s := client.get(f"/jobs/{j['id']}", headers=H).json())["status"] in ("queued", "running"):
        time.sleep(0.2)
    assert s["status"] == "done", s
    assert abs(s["result"]["new_duration"] - (6 - (keep_one[0][1] - keep_one[0][0]))) < 0.05
    assert client.post("/edit/silence/render", headers=H, json={"asset_id": aid, "cuts": [[3, 1]]}).status_code == 422
    assert client.post("/edit/silence/detect", headers=H, json={"asset_id": "nope"}).status_code == 404
