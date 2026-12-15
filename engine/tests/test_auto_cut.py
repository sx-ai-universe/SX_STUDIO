"""Phase 7: Auto Cut — retakes, fillers, pauses, merge, Premiere XML."""
import subprocess
import time
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from sx_engine.api.app import create_app
from sx_engine.captions import store
from sx_engine.core.config import settings
from sx_engine.edit import auto_cut as A
from sx_engine.media import ff

H = {"X-SX-Token": "test-token"}


def seg(words):
    """words: list of (text, start, end)"""
    return {"start": words[0][1], "end": words[-1][2], "text": " ".join(w[0] for w in words),
            "words": [{"word": " " + w, "start": s, "end": e} for w, s, e in words]}


RETAKE = [seg([("আজকে", 1.0, 1.4), ("আমরা", 1.4, 1.8), ("দেখবো,", 1.8, 2.2), ("আজকে", 2.6, 3.0), ("আমরা", 3.0, 3.4),
               ("দেখবো", 3.4, 3.8), ("নতুন", 3.8, 4.2), ("মাইক্রোফোন", 4.2, 4.9)])]


def test_retake_cuts_first_attempt():
    c = A.retakes(A.words_of(RETAKE))
    assert len(c) == 1 and c[0]["start"] == 1.0 and c[0]["end"] == 2.6
    assert c[0]["text"].startswith("আজকে আমরা দেখবো")


def test_reduplication_not_cut_but_filler_is():
    s = [seg([("ছোট", 0.5, 0.8), ("ছোট", 0.8, 1.1), ("উম", 1.4, 1.7), ("জিনিস", 1.9, 2.4)])]
    w = A.words_of(s)
    assert A.retakes(w) == []                       # one repeated word is Bangla grammar, not a retake
    f = A.fillers(w)
    assert len(f) == 1 and f[0]["text"] == "উম"
    assert len(A.stutters(w)) == 1                  # only when the user opts in


def test_plan_merges_and_counts():
    p = A.build_plan(RETAKE, [[2.2, 2.6], [5.0, 8.0]], 8.0, padding=0.1)
    reasons = [c["reason"] for c in p["cuts"]]
    assert any("retake" in r for r in reasons) and "pause" in reasons
    assert all(b["start"] > a["end"] for a, b in zip(p["cuts"], p["cuts"][1:]))  # merged, no overlaps
    assert p["counts"]["retake"] == 1 and p["new_duration"] < 8.0


def test_premiere_xml_frames():
    info = {"kind": "video", "duration": 10.0, "fps": 29.97, "width": 3840, "height": 2160, "has_audio": True, "channels": 2}
    x = A.premiere_xml(Path("C:/media/My clip.mp4"), info, [[0, 2], [3, 10]], "My clip - auto cut")
    root = ET.fromstring(x.split("\n", 2)[2])          # skip declaration + doctype
    seq = root.find("sequence")
    assert seq.find("rate/timebase").text == "30" and seq.find("rate/ntsc").text == "TRUE"
    v = seq.findall("media/video/track/clipitem")
    assert [(int(c.find("in").text), int(c.find("out").text)) for c in v] == [(0, 60), (90, 300)]
    assert [int(c.find("start").text) for c in v] == [0, 60]
    assert int(seq.find("duration").text) == 270
    assert len(seq.findall("media/audio/track")) == 2
    assert "My%20clip.mp4" in x and x.count("<pathurl>") == 1


need_ff = pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    mp = pytest.MonkeyPatch()
    mp.setenv("SX_EXPORTS_DIR", str(tmp_path_factory.mktemp("exp")))
    with TestClient(create_app()) as c:
        yield c
    mp.undo()


@need_ff
def test_autocut_api(client, tmp_path, monkeypatch):
    clip = tmp_path / "talk.mp4"
    subprocess.run([settings.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "testsrc2=s=320x180:r=30:d=8", "-f", "lavfi", "-i",
                    "aevalsrc='if(between(t,5,8),0,0.5*sin(2*PI*300*t))':s=48000:d=8",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(clip)],
                   check=True, creationflags=ff.NO_WINDOW)
    job = client.post("/assets/import", headers=H, json={"paths": [str(clip)]}).json()
    while client.get(f"/jobs/{job['id']}", headers=H).json()["status"] in ("queued", "running"):
        time.sleep(0.2)
    aid = next(a["id"] for a in client.get("/assets", headers=H).json() if a["name"] == "talk.mp4")

    real = store.transcriber

    def fake(asset_id, rec, language="auto", model_id=None):  # no Whisper model needed in tests
        p, info, a = store._source(asset_id)
        return p, info, a, "test-model", lambda job: {"segments": RETAKE, "reused": True}
    monkeypatch.setattr(store, "transcriber", fake)
    j = client.post("/edit/autocut/analyze", headers=H, json={"asset_id": aid}).json()
    while (st := client.get(f"/jobs/{j['id']}", headers=H).json())["status"] in ("queued", "running"):
        time.sleep(0.2)
    assert st["status"] == "done", st
    plan = st["result"]
    assert plan["counts"].get("retake") == 1 and plan["counts"].get("pause") == 1
    cuts = [[c["start"], c["end"]] for c in plan["cuts"]]
    x = client.post("/edit/autocut/xml", headers=H, json={"asset_id": aid, "cuts": cuts}).json()
    assert Path(x["output"]).exists() and x["pieces"] >= 2
    assert client.post("/edit/autocut/xml", headers=H, json={"asset_id": aid, "cuts": [[3, 1]]}).status_code == 422
    monkeypatch.setattr(store, "transcriber", real)
