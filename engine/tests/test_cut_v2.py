"""Silence & Cut + Auto Cut v2: shared analysis, edit decision list, review / export, crossfade + jump zoom."""
import subprocess
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient

from sx_engine.api.app import create_app
from sx_engine.core.config import settings
from sx_engine.edit import analysis as A
from sx_engine.edit import auto_cut, edl
from sx_engine.edit import silence_cut as S
from sx_engine.media import analyze, ff

H = {"X-SX-Token": "test-token"}
need_ff = pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")
# Tone, silent 1–3 s and 4–5 s, 6 s total
TONE = "aevalsrc='if(between(t,1,3)+between(t,4,5),0,0.5*sin(2*PI*440*t))':s=48000:d=6"


def _audio(dur=6.0, quiet=((1, 3), (4, 5)), speech=((0, 1), (3, 4), (5, 6))):
    lv = np.full(int(dur / A.HOP), -20.0, np.float32)
    for a, b in quiet:
        lv[int(a / A.HOP):int(b / A.HOP)] = -80.0
    return {"levels": lv, "speech": [list(s) for s in speech], "duration": dur}


def test_timeline_helpers():
    assert A.runs(np.array([0, 1, 1, 1, 0, 1, 1, 0], bool), 2) == [(1, 4), (5, 7)]
    assert A.subtract([[0, 10]], [[2, 3], [5, 6]]) == [[0, 2], [3, 5], [6, 10]]
    assert A.overlaps(0, 4, [[1, 2], [3, 5]]) == pytest.approx(2.0)
    assert len(A.peaks(np.full(10000, -6.0, np.float32), 100)) == 100


def test_silence_regions_never_touch_speech_and_keep_pacing():
    edits, rep = S.analyze(_audio(), {"min_silence": 0.5, "long_pause": 1.5, "retain": 0.2, "pad_start": 0.05,
                                      "pad_end": 0.05, "low_volume": False, "breaths": False})
    kinds = sorted(e["kind"] for e in edits)
    assert kinds == ["long pause", "short pause"]
    for e in edits:
        assert e["confidence"] is not None and e["status"] in ("remove", "review") and e["reason"]
        assert A.overlaps(e["start"], e["end"], [[0, 1], [3, 4], [5, 6]]) == 0      # never into speech
        assert e["start"] >= 1.0 + 0.05 + 0.1 - 0.04 or e["start"] >= 4.0          # padding + half the kept pause
    long = next(e for e in edits if e["kind"] == "long pause")
    assert 1.0 < long["start"] < long["end"] < 3.0 and long["end"] - long["start"] > 1.5


def test_silence_low_volume_and_breaths_are_review_only():
    au = _audio(dur=8, quiet=((1, 3),), speech=((0, 1), (3, 5), (5.4, 8)))
    au["levels"][int(5.0 / A.HOP):int(5.4 / A.HOP)] = -30.0          # a breath (above silence, below words)
    au["levels"][int(1.5 / A.HOP):int(2.5 / A.HOP)] = -33.0          # hum, no speech
    edits, _ = S.analyze(au, {"threshold_db": -40, "min_silence": 0.3, "low_volume": True, "breaths": True})
    k = {e["kind"]: e for e in edits}
    assert "breath" in k and k["breath"]["status"] == "review"
    assert "low volume" in k and k["low volume"]["status"] == "review"


def test_edl_keeps_zooms_and_cmx():
    edits = edl.number([edl.edit("short pause", "x", "audio", 1, 2, confidence=0.9),
                        edl.edit("retake", "y", "transcript", 3, 4, confidence=0.6, status="review"),
                        edl.edit("filler", "z", "transcript", 5, 5.5, confidence=0.9, status="keep")])
    assert [e["id"] for e in edits] == ["e1", "e2", "e3"]
    assert edl.removed(edits) == [[1, 2]]                                   # only approved removals
    kept = edl.keeps(edits, 6)
    assert kept == [[0, 1], [2, 6]]
    assert edl.zooms(edits, kept, 1.1)[0] == 1.0
    text = edl.cmx3600("t", __import__("pathlib").Path("C:/x/clip.mp4"), kept, 25.0, True, True)
    assert text.startswith("TITLE: t") and "001" in text and "002" in text
    with pytest.raises(ValueError):
        edl.clean([{**edits[0], "start": 3, "end": 2}], 6)
    with pytest.raises(ValueError):
        edl.clean([{**edits[0], "status": "maybe"}], 6)


def test_premiere_xml_passes_structural_check():
    info = {"duration": 10.0, "fps": 25.0, "width": 1280, "height": 720, "kind": "video", "has_audio": True,
            "sample_rate": 48000}
    kept = [[0, 2.5], [3.0, 7.0], [8.2, 10.0]]
    text = auto_cut.premiere_xml(__import__("pathlib").Path("C:/x/clip.mp4"), info, kept, "t")
    r = edl.check_xml(text, kept, info)
    assert r["ok"] and r["clips"] == 3 and abs(r["frames"] - round(8.3 * 25)) <= 3


def _seg(words):
    return [{"start": words[0][1], "end": words[-1][2], "text": " ".join(w for w, *_ in words),
             "words": [{"word": w, "start": a, "end": b, "probability": p} for w, a, b, p in words]}]


def test_autocut_suggestions_have_confidence_and_references():
    words = [("আজকে", 0.0, 0.3, 0.9), ("আমরা", 0.3, 0.6, 0.9), ("দেখবো", 0.6, 0.9, 0.9),
             ("আজকে", 1.2, 1.5, 0.9), ("আমরা", 1.5, 1.8, 0.9), ("দেখবো", 1.8, 2.1, 0.9), ("নতুন", 2.1, 2.4, 0.2),
             ("মাইক", 2.4, 2.8, 0.9)]
    au = {"levels": np.full(300, -20.0, np.float32), "speech": [[0, 3]], "duration": 3.0}
    edits, markers, rep = auto_cut.analyze(_seg(words), au, {"shots": [], "black": [], "freeze": []}, "talking_head", {})
    k = {e["kind"]: e for e in edits}
    assert "retake" in k and k["retake"]["ref"] and k["retake"]["text"].startswith("আজকে")
    assert 0.5 <= k["retake"]["confidence"] <= 0.95
    assert k["possible mistake"]["status"] == "review"                   # uncertain speech is never removed
    assert all(e["confidence"] is not None for e in edits) and rep["suggestions"]


def test_autocut_modes_and_duplicates():
    assert set(auto_cut.MODES) == {"talking_head", "interview", "documentary", "social", "vlog"}
    segs = [{"start": 0, "end": 2, "text": "এই মাইক্রোফোনটা খুবই ভালো কাজ করে"},
            {"start": 2, "end": 4, "text": "এটা অন্য কথা"},
            {"start": 4, "end": 6, "text": "এই মাইক্রোফোনটা খুবই ভালো কাজ করে"}]
    d = auto_cut.duplicates(segs)
    assert len(d) == 1 and d[0]["start"] == 0


@pytest.fixture(scope="module")
def clip(tmp_path_factory):
    d = tmp_path_factory.mktemp("cutv2")
    p = d / "talk v2.mp4"
    subprocess.run([settings.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "testsrc2=s=640x360:r=25:d=6", "-f", "lavfi", "-i", TONE, "-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-shortest", str(p)], check=True, creationflags=ff.NO_WINDOW)
    return p


@need_ff
def test_render_crossfade_and_jump_zoom_stay_in_sync(clip, tmp_path):
    info = analyze.describe(clip)
    out = tmp_path / "out.mp4"
    r = S.render(clip, info, [[1.2, 2.8], [4.1, 4.9]], out, {}, fade=0.03, crossfade=True, zooms=[1.0, 1.1, 1.0])
    assert r["crossfade"] and out.exists()
    got = analyze.describe(out)
    assert abs(got["duration"] - (6 - 1.6 - 0.8)) < 0.1
    assert (got["width"], got["height"]) == (640, 360)


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    mp = pytest.MonkeyPatch()
    mp.setenv("SX_EXPORTS_DIR", str(tmp_path_factory.mktemp("exp2")))
    with TestClient(create_app()) as c:
        yield c
    mp.undo()


def _wait(client, j, t=90):
    t0 = time.time()
    while (s := client.get(f"/jobs/{j['id']}", headers=H).json())["status"] in ("queued", "running"):
        time.sleep(0.2)
        assert time.time() - t0 < t
    return s


@need_ff
def test_v2_api_analyse_review_export(client, clip):
    _wait(client, client.post("/assets/import", headers=H, json={"paths": [str(clip)]}).json())
    aid = next(a["id"] for a in client.get("/assets", headers=H).json() if a["name"] == "talk v2.mp4")
    assert client.get(f"/edit/v2/edl/silence/{aid}", headers=H).json() == {}
    assert client.post("/edit/v2/export", headers=H, json={"asset_id": aid, "module": "silence", "format": "xml"}).status_code == 422
    s = _wait(client, client.post("/edit/v2/silence/analyze", headers=H,
                                  json={"asset_id": aid, "settings": {"use_vad": False, "min_silence": 0.5}}).json())
    assert s["status"] == "done", s
    d = client.get(f"/edit/v2/edl/silence/{aid}", headers=H).json()
    assert d["format"] == "sx-edl" and len(d["edits"]) == 2 and d["wave"]
    for e in d["edits"]:
        assert {"src_start", "src_end", "start", "end", "reason", "confidence", "status"} <= set(e)
    # the user keeps the second region: only one is cut
    d["edits"][1]["status"] = "keep"
    assert client.put(f"/edit/v2/edl/silence/{aid}", headers=H, json={"edits": d["edits"]}).json()["saved"] == 2
    bad = [{**d["edits"][0], "start": 5, "end": 1}]
    assert client.put(f"/edit/v2/edl/silence/{aid}", headers=H, json={"edits": bad}).status_code == 422
    x = client.post("/edit/v2/export", headers=H, json={"asset_id": aid, "module": "silence", "format": "xml"}).json()
    assert x["check"]["ok"] and x["pieces"] == 2
    for f in ("edl", "json"):
        assert client.post("/edit/v2/export", headers=H, json={"asset_id": aid, "module": "silence", "format": f}).json()["output"]
    v = _wait(client, client.post("/edit/v2/export", headers=H, json={"asset_id": aid, "module": "silence", "format": "video",
                                                                     "crossfade": True, "fade_ms": 20}).json())
    assert v["status"] == "done", v
    cut = d["edits"][0]["end"] - d["edits"][0]["start"]
    assert abs(v["result"]["new_duration"] - (6 - cut)) < 0.1
