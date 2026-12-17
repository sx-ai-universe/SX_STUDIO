"""Caption Studio layers: videos, pictures, sounds and text placed on the video and burned into the export."""
import subprocess
import time

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from sx_engine.api.app import create_app
from sx_engine.core.config import settings
from sx_engine.media import ff

H = {"X-SX-Token": "test-token"}
pytestmark = pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")


@pytest.fixture(scope="module")
def client():
    with TestClient(create_app()) as c:
        yield c


def _wait(client, j, t=120):
    t0 = time.time()
    while (s := client.get(f"/jobs/{j['id']}", headers=H).json())["status"] in ("queued", "running"):
        time.sleep(0.2)
        assert time.time() - t0 < t
    return s


def _ff(*a):
    subprocess.run([settings.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", *a], check=True, creationflags=ff.NO_WINDOW)


def test_layers_saved_and_burned(client, tmp_path):
    main = tmp_path / "main.mp4"
    _ff("-f", "lavfi", "-i", "color=c=black:s=320x180:r=25:d=3", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(main))
    clip = tmp_path / "broll.mp4"
    _ff("-f", "lavfi", "-i", "color=c=blue:s=160x90:r=25:d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(clip))
    pic = tmp_path / "logo.png"
    Image.new("RGBA", (40, 40), (255, 0, 0, 255)).save(pic)
    sfx = tmp_path / "ding.wav"
    _ff("-f", "lavfi", "-i", "sine=f=1000:d=0.5", str(sfx))

    a = _wait(client, client.post("/assets/import", headers=H, json={"paths": [str(main)]}).json())["result"]["imported"][0]
    tr = client.post("/captions/blank", headers=H, json={"asset_id": a["id"]}).json()
    layers = [
        {"kind": "image", "path": str(pic), "start": 0, "end": 3, "x": 0.1, "y": 0.15, "w": 0.1},
        {"kind": "video", "path": str(clip), "start": 1, "end": 2.5, "x": 0.75, "y": 0.75, "w": 0.4},
        {"kind": "audio", "path": str(sfx), "start": 1.0, "end": 1.5, "volume": 1},
        {"kind": "text", "text": "আমার লেখা", "start": 0, "end": 3, "x": 0.5, "y": 0.5, "style": {"size": 60, "color": "#00ff00"}},
    ]
    r = client.put(f"/captions/{tr['id']}", headers=H, json={"layers": layers})
    assert r.status_code == 200, r.text
    saved = r.json()["layers"]
    assert [l["kind"] for l in saved] == ["image", "video", "audio", "text"] and saved[3]["w"] is None
    assert client.get(f"/captions/{tr['id']}", headers=H).json()["layers"] == saved

    bad = client.put(f"/captions/{tr['id']}", headers=H, json={"layers": [{"kind": "image", "path": str(tmp_path / "nope.png")}]})
    assert bad.status_code == 422

    j = _wait(client, client.post(f"/captions/{tr['id']}/burn", headers=H, params={"folder": str(tmp_path)}).json())
    assert j["status"] == "done", j.get("error")
    out = j["result"]["output"]
    info = ff.probe(out)
    assert abs(float(info["format"]["duration"]) - 3) < 0.2
    assert any(s["codec_type"] == "audio" for s in info["streams"])
    frame = tmp_path / "f.png"
    _ff("-ss", "2", "-i", out, "-frames:v", "1", str(frame))
    im = Image.open(frame).convert("RGB")
    assert im.getpixel((32, 27))[0] > 150                     # red logo, top-left
    assert im.getpixel((240, 135))[2] > 150                   # blue B-roll, bottom-right
    assert im.getpixel((160, 90))[1] > 120 or max(im.crop((100, 70, 220, 110)).getdata(), key=lambda p: p[1])[1] > 150  # green text
    assert main.exists() and pic.exists()                     # inputs untouched
