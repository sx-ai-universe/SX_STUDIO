"""Phase 7: Motion Graphics (keyframed Bangla graphics, alpha export, burn) and the Templates library."""
import io
import subprocess
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from sx_engine.api.app import create_app
from sx_engine.core.config import settings
from sx_engine.media import analyze, ff
from sx_engine.motion import graphics as G

H = {"X-SX-Token": "test-token"}
need_ff = pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")


def alpha_sum(img):
    return int(np.array(img.getchannel("A"), dtype=np.int64).sum())


@pytest.mark.parametrize("kind", list(G.KINDS))
def test_animates_in_holds_and_out(kind):
    g = G.Graphic.from_dict({"kind": kind, "title": "নাজমুস সাকিব", "subtitle": "টেক রিভিউ", "duration": 3})
    r = G.Renderer(g, 640, 360)
    assert r.missing == 0
    a0, a_in, a_hold, a_hold2, a_end = (alpha_sum(r.frame(t)) for t in (0.0, 0.12, 1.4, 1.8, 3.0))
    assert a0 < a_hold * 0.1 and a_end < a_hold * 0.1      # starts and ends invisible
    assert a_in < a_hold                                   # still coming in
    assert abs(a_hold - a_hold2) / a_hold < (0.12 if kind == "callout" else 0.02)  # holds (callout pulses ±2.5%)


def test_validation_and_missing_glyphs():
    with pytest.raises(ValueError):
        G.Graphic.from_dict({"kind": "explosion"})
    with pytest.raises(ValueError):
        G.Graphic.from_dict({"title": "  "})
    with pytest.raises(ValueError):
        G.Graphic.from_dict({"accent": "purple-ish"})
    g = G.Graphic.from_dict({"size": 99, "duration": 0.1})
    assert g.size == 2.5 and g.duration == 1.5
    assert G.Renderer(G.Graphic.from_dict({"kind": "callout", "title": "সাবস্ক্রাইব 🔔"}), 640, 360).missing >= 1


def test_lower_third_text_revealed_by_box():
    g = G.Graphic.from_dict({"kind": "lower_third", "title": "নাজমুস সাকিব", "subtitle": "", "box_opacity": 0})
    r = G.Renderer(g, 1280, 720)
    full = np.array(r.frame(1.5).getchannel("A"))
    part = np.array(r.frame(0.3).getchannel("A"))
    fx = np.nonzero(full.max(axis=0) > 0)[0]
    px = np.nonzero(part.max(axis=0) > 0)[0]
    assert px.min() <= fx.min() + 1 and px.max() < fx.max()   # wipe from the left


@need_ff
def test_export_prores_and_webm_have_alpha(tmp_path):
    g = G.Graphic.from_dict({"kind": "title", "title": "শিরোনাম", "duration": 1.5})
    for fmt, ext, pix in (("prores", ".mov", "yuva444p"), ("webm", ".webm", None)):
        out = tmp_path / f"t{ext}"
        r = G.export_alpha(g, 320, 180, 30, fmt, out)
        assert out.exists() and r["frames"] == 45
        info = analyze.describe(out)
        assert abs(info["duration"] - 1.5) < 0.1 and info["width"] == 320
        if pix:
            p = subprocess.run([settings.ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=pix_fmt",
                                "-of", "csv=p=0", str(out)], capture_output=True, text=True, creationflags=ff.NO_WINDOW).stdout
            assert p.strip().startswith(pix)
        else:  # VP9 alpha is stored as side data; decode with libvpx and check transparency
            png = ff.run(["-c:v", "libvpx-vp9", "-ss", "0.9", "-i", str(out), "-frames:v", "1", "-f", "image2pipe",
                          "-vcodec", "png", "pipe:1"], capture=True)
            a = np.array(Image.open(io.BytesIO(png)).convert("RGBA").getchannel("A"))
            assert a.min() == 0 and a.max() > 200


@need_ff
def test_burn_places_graphic_at_time(tmp_path):
    src = tmp_path / "v.mp4"
    subprocess.run([settings.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "color=c=black:s=640x360:r=30:d=5", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(src)],
                   check=True, creationflags=ff.NO_WINDOW)
    info = analyze.describe(src)
    g = G.Graphic.from_dict({"kind": "callout", "title": "সাবস্ক্রাইব করুন", "accent": "#FF0000", "duration": 2})
    out = tmp_path / "o.mp4"
    G.burn(g, src, info, 2.0, out, {})
    from sx_engine.captions.burn import frame_at

    def red(t):
        a = np.array(frame_at(out, t, 640).convert("RGB")).astype(int)
        return int(((a[..., 0] > 150) & (a[..., 1] < 80)).sum())
    assert red(1.0) == 0 and red(3.0) > 500 and red(4.6) == 0
    assert abs(analyze.describe(out)["duration"] - 5) < 0.1
    with pytest.raises(ValueError):
        G.burn(g, src, info, 0, src, {})


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    mp = pytest.MonkeyPatch()
    mp.setenv("SX_EXPORTS_DIR", str(tmp_path_factory.mktemp("exp")))
    mp.setenv("SX_DATA_DIR", str(tmp_path_factory.mktemp("data")))
    with TestClient(create_app()) as c:
        yield c
    mp.undo()


def test_templates_api(client):
    r = client.get("/templates", headers=H).json()
    built = r["templates"]
    assert {t["category"] for t in built} == {"captions", "motion"} and all(t["builtin"] for t in built)
    assert all("license" in t for t in built)
    p = client.get(f"/templates/{built[0]['id']}/preview", headers=H)
    assert p.status_code == 200 and p.content[:2] == b"\xff\xd8"
    mg_t = next(t for t in built if t["category"] == "motion")
    assert client.get(f"/templates/{mg_t['id']}/preview", headers=H).status_code == 200
    new = client.post("/templates", headers=H, json={"name": "আমার স্টাইল", "category": "captions",
                                                      "data": {"color": "#00FF00", "size": 70, "animation": "karaoke"}}).json()
    assert new["id"].startswith("u-") and new["data"]["color"] == "#00FF00" and new["data"]["animation"] == "karaoke"
    assert any(t["id"] == new["id"] for t in client.get("/templates?category=captions", headers=H).json()["templates"])
    assert client.post("/templates", headers=H, json={"name": "x", "category": "motion", "data": {"kind": "nope"}}).status_code == 422
    assert client.delete(f"/templates/{built[0]['id']}", headers=H).status_code == 422
    assert client.delete(f"/templates/{new['id']}", headers=H).status_code == 200
    assert client.delete(f"/templates/{new['id']}", headers=H).status_code == 404


def test_motion_api(client):
    k = client.get("/motion/kinds", headers=H).json()
    assert set(k["kinds"]) == set(G.KINDS)
    pv = client.post("/motion/preview", headers=H, json={"graphic": {"kind": "title", "title": "শিরোনাম"}, "t": 1.5, "width": 320, "height": 180})
    assert pv.status_code == 200 and pv.headers["x-sx-missing"] == "0" and pv.content[:4] == b"\x89PNG"
    assert client.post("/motion/preview", headers=H, json={"graphic": {"kind": "bad"}}).status_code == 422
    if settings.ffmpeg:
        j = client.post("/motion/export", headers=H, json={"graphic": {"kind": "callout", "title": "লাইক", "duration": 1.5},
                                                           "format": "webm", "width": 320, "height": 180}).json()
        t0 = time.time()
        while (st := client.get(f"/jobs/{j['id']}", headers=H).json())["status"] in ("queued", "running"):
            time.sleep(0.2)
            assert time.time() - t0 < 60
        assert st["status"] == "done", st
        assert st["result"]["output"].endswith(".webm")
