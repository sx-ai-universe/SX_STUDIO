"""Phase 6: media import, analysis, derived files, relink, signed media links, NVENC/CPU encoding.
Uses real media generated with FFmpeg (known silence pattern), so results can be checked exactly."""
import hashlib
import json
import os
import shutil
import subprocess
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from sx_engine.api.app import create_app
from sx_engine.core.config import settings
from sx_engine.media import analyze, derive, ff, library

pytestmark = pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")
H = {"X-SX-Token": "test-token"}
# Tone, except silent from 1–3 s and 4–5 s (6 s total)
TONE = "aevalsrc='if(between(t,1,3)+between(t,4,5),0,0.5*sin(2*PI*440*t))':s=48000:d=6"


def _ff(*args):
    subprocess.run([settings.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", *args], check=True,
                   creationflags=ff.NO_WINDOW)


@pytest.fixture(scope="module")
def media(tmp_path_factory):
    d = tmp_path_factory.mktemp("media")
    m = {}
    m["h264"] = d / "clip h264 বাংলা.mp4"
    _ff("-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=6", "-f", "lavfi", "-i", TONE,
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(m["h264"]))
    m["hevc10"] = d / "camera hevc10.mkv"
    _ff("-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=25:d=3", "-f", "lavfi", "-i", "sine=f=300:d=3",
        "-c:v", "libx265", "-pix_fmt", "yuv420p10le", "-x265-params", "log-level=error", "-c:a", "aac", str(m["hevc10"]))
    m["phone"] = d / "phone rotated.mp4"
    _ff("-display_rotation", "90", "-i", str(m["h264"]), "-c", "copy", str(m["phone"]))
    m["wav"] = d / "voice.wav"
    _ff("-f", "lavfi", "-i", TONE, str(m["wav"]))
    m["img"] = d / "photo.png"
    Image.new("RGB", (800, 600), (120, 40, 200)).save(m["img"])
    m["bad"] = d / "broken.mp4"
    m["bad"].write_bytes(os.urandom(4096))
    m["dir"] = d
    m["hashes"] = {k: hashlib.sha256(v.read_bytes()).hexdigest() for k, v in m.items() if isinstance(v, Path) and v.is_file()}
    return m


def test_describe(media):
    v = analyze.describe(media["h264"])
    assert v["kind"] == "video" and (v["width"], v["height"]) == (1280, 720) and v["fps"] == 30
    assert v["vcodec"] == "h264" and v["has_audio"] and v["playable"] and abs(v["duration"] - 6) < 0.1
    h = analyze.describe(media["hevc10"])
    assert h["vcodec"] == "hevc" and h["playable"] is False and any("preview copy" in n for n in h["notes"])
    r = analyze.describe(media["phone"])
    assert (r["width"], r["height"]) == (720, 1280) and abs(r["rotation"]) == 90  # shown upright
    assert analyze.describe(media["wav"])["kind"] == "audio"
    assert analyze.describe(media["img"])["kind"] == "image"
    with pytest.raises(ff.FFmpegError):
        analyze.describe(media["bad"])


def test_silence_matches_known_pattern(media):
    info = analyze.describe(media["wav"])
    r = derive.silence(media["wav"], info, -35, 0.5)
    assert len(r["silences"]) == 2
    (a1, b1), (a2, b2) = r["silences"]
    assert abs(a1 - 1) < 0.05 and abs(b1 - 3) < 0.05 and abs(a2 - 4) < 0.05 and abs(b2 - 5) < 0.05
    assert abs(r["silence_seconds"] - 3) < 0.1 and len(r["speech"]) == 3


def test_waveform_shows_silence(media, tmp_path):
    info = analyze.describe(media["wav"])
    w = derive.waveform(media["wav"], info, tmp_path / "w.json", buckets=60)  # 0.1 s per bucket
    assert len(w["peaks"]) == 60 and abs(w["duration"] - 6) < 0.05
    assert max(w["peaks"][12:28]) < 0.01 and min(w["peaks"][0:9]) > 0.3  # 1.2–2.8 s silent, 0–0.9 s loud


@pytest.fixture(scope="module")
def client():
    with TestClient(create_app()) as c:
        yield c


def _wait(client, job_id, timeout=120):
    t = time.time()
    while time.time() - t < timeout:
        j = client.get(f"/jobs/{job_id}", headers=H).json()
        if j["status"] not in ("queued", "running"):
            return j
        time.sleep(0.2)
    raise AssertionError("job timeout")


def test_import_folder_and_originals_untouched(client, media):
    job = client.post("/assets/import", headers=H, json={"paths": [str(media["dir"])]}).json()
    j = _wait(client, job["id"])
    assert j["status"] == "done", j
    r = j["result"]
    assert len(r["imported"]) == 5  # h264, hevc10, phone, wav, png
    assert len(r["errors"]) == 1 and "broken.mp4" in r["errors"][0]["path"]
    # originals: byte-for-byte identical, nothing written next to them
    for k, h in media["hashes"].items():
        assert hashlib.sha256(media[k].read_bytes()).hexdigest() == h, k
    assert sorted(p.name for p in media["dir"].iterdir()) == sorted(
        ["clip h264 বাংলা.mp4", "camera hevc10.mkv", "phone rotated.mp4", "voice.wav", "photo.png", "broken.mp4"])
    assets = client.get("/assets", headers=H).json()
    v = next(a for a in assets if a["name"] == "clip h264 বাংলা.mp4")
    assert v["has_thumb"] and v["has_strip"] and v["has_waveform"] and v["status"] == "ok"
    assert next(a for a in assets if a["kind"] == "image")["has_thumb"]
    # importing again updates instead of duplicating
    j2 = _wait(client, client.post("/assets/import", headers=H, json={"paths": [str(media["h264"])]}).json()["id"])
    assert len(j2["result"]["updated"]) == 1 and len(client.get("/assets", headers=H).json()) == len(assets)


def test_signed_media_links(client):
    a = next(x for x in client.get("/assets", headers=H).json() if x["kind"] == "video" and x["playable"])
    url = a["urls"]["original"]
    r = client.get(url, headers={"Range": "bytes=0-99"})
    assert r.status_code == 206 and len(r.content) == 100  # seeking works
    assert client.get(url.replace("sig=", "sig=0")).status_code == 403  # tampered
    assert client.get(f"/media/{a['id']}/original?exp=9999999999&sig=abc").status_code == 403
    other = url.replace("/original?", "/thumb?")  # a signature is only valid for its own file
    assert client.get(other).status_code == 403
    assert client.get(a["urls"]["thumb"]).headers["content-type"] == "image/jpeg"


def test_silence_api_and_cache(client):
    a = next(x for x in client.get("/assets", headers=H).json() if x["kind"] == "audio")
    r = client.post(f"/assets/{a['id']}/silence", headers=H, json={"noise_db": -35, "min_silence": 0.5}).json()
    assert len(r["silences"]) == 2
    assert client.get(f"/assets/{a['id']}", headers=H).json()["silence"]["silences"] == r["silences"]
    assert len(client.get(f"/assets/{a['id']}/waveform", headers=H).json()["peaks"]) > 100


def test_proxy_for_unplayable_video(client):
    a = next(x for x in client.get("/assets", headers=H).json() if x["vcodec"] == "hevc")
    j = _wait(client, client.post(f"/assets/{a['id']}/proxy", headers=H).json()["id"], timeout=300)
    assert j["status"] == "done", j
    assert j["result"]["encoder"] in ("h264_nvenc", "libx264")
    a2 = client.get(f"/assets/{a['id']}", headers=H).json()
    assert a2["has_proxy"]
    p = analyze.describe(library.cache_of(a["id"]) / "proxy.mp4")
    assert p["vcodec"] == "h264" and p["pix_fmt"] == "yuv420p" and p["height"] == 720 and p["playable"]


def test_encoder_falls_back_to_cpu(media, tmp_path):
    info = analyze.describe(media["h264"])
    # Ask for a broken "NVENC" preset: the CPU encoder must take over and say so.
    r = derive.encode_h264(media["h264"], tmp_path / "o.mp4", info,
                           {"hardware": True, "video_codec": "h264_nvenc", "preset": "not-a-preset"})
    assert r["encoder"] == "libx264" and r["fallback"] and r["fallback_reason"]
    assert analyze.describe(tmp_path / "o.mp4")["vcodec"] == "h264"


def test_missing_media_relink(client, media, tmp_path):
    moved_dir = tmp_path / "moved"
    moved_dir.mkdir()
    src = media["wav"]
    a = next(x for x in client.get("/assets", headers=H).json() if x["path"] == str(src.resolve()))
    moved = moved_dir / "renamed voice.wav"
    shutil.move(src, moved)
    try:
        assert client.get(f"/assets/{a['id']}", headers=H).json()["status"] == "missing"
        assert "original" not in client.get(f"/assets/{a['id']}", headers=H).json()["urls"]
        # wrong file → refused unless forced
        r = client.post(f"/assets/{a['id']}/relink", headers=H, json={"path": str(media["img"])})
        assert r.status_code == 409
        # automatic search finds it by content even after rename
        j = _wait(client, client.post("/assets/relink-search", headers=H, json={"folder": str(moved_dir)}).json()["id"])
        assert j["result"]["relinked"][0]["id"] == a["id"]
        got = client.get(f"/assets/{a['id']}", headers=H).json()
        assert got["status"] == "ok" and got["path"] == str(moved.resolve())
    finally:
        if moved.exists():
            shutil.move(moved, src)


def test_remove_keeps_original(client, media):
    a = next(x for x in client.get("/assets", headers=H).json() if x["kind"] == "image")
    cache = library.cache_of(a["id"])
    assert cache.exists()
    assert client.delete(f"/assets/{a['id']}", headers=H).status_code == 204
    assert not cache.exists() and media["img"].exists()
    assert client.get(f"/assets/{a['id']}", headers=H).status_code == 404


def test_api_validation(client):
    assert client.get("/assets").status_code == 401
    assert client.post("/assets/import", headers=H, json={"paths": []}).status_code == 422
    assert client.post("/assets/import", headers=H, json={"paths": ["x"], "project_id": "nope"}).status_code == 404
    assert client.post("/assets/relink-search", headers=H, json={"folder": "Z:/no/such"}).status_code == 404
    with pytest.raises(ValueError):
        library.cache_of("../../etc")
