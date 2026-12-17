"""Phase 7: caption lines, SRT/VTT, Bangla caption rendering, burn-in with the HarfBuzz renderer."""
import hashlib
import subprocess
import time
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from sx_engine.api.app import create_app
from sx_engine.captions import burn as B
from sx_engine.captions import cues as C
from sx_engine.core.config import settings
from sx_engine.media import analyze, ff

H = {"X-SX-Token": "test-token"}


def W(start, end, word):
    return {"start": start, "end": end, "word": word, "probability": 0.9}


# ---------------- caption lines ----------------
def test_build_splits_on_sentence_pause_and_length():
    seg = {"start": 0, "end": 12, "text": "", "words": [
        W(0.0, 0.4, " আমি"), W(0.4, 0.8, " আজকে"), W(0.8, 1.3, " একটা"), W(1.3, 2.0, " মাইক্রোফোন"), W(2.0, 2.5, " দেখাবো।"),
        W(2.6, 3.0, " এটা"), W(3.0, 3.5, " খুব"), W(3.5, 4.0, " ভালো"),
        W(5.5, 6.0, " দাম"), W(6.0, 6.5, " কম"),  # 1.5 s pause before "দাম"
    ]}
    cues = C.build([seg], max_chars=42)
    assert [c["text"] for c in cues] == ["আমি আজকে একটা মাইক্রোফোন দেখাবো।", "এটা খুব ভালো", "দাম কম"]
    assert cues[0]["start"] == 0.0 and cues[0]["end"] == 2.5 and cues[2]["start"] == 5.5
    assert len(cues[0]["words"]) == 5


def test_whisper_fixes_stretched_words_and_bad_letter():
    # Real pattern seen on a Bangla review video: words stretched over background music.
    seg1 = {"start": 24.8, "end": 50.8, "text": "", "words": [
        W(24.84, 48.22, " ইটার"), W(48.22, 48.48, " ছোট"), W(48.48, 49.28, " ছোট")]}
    seg2 = {"start": 52.3, "end": 78.2, "text": "", "words": [
        W(52.36, 52.8, " এটা"), W(55.0, 55.38, " প্লেটের"), W(55.38, 78.2, " আছে")]}
    seg3 = {"start": 0, "end": 2, "text": "", "words": [W(0.1, 0.5, " রে\u09b5িউ"), W(0.5, 0.9, " ঵িডিও")]}
    cues = C.build([seg1, seg2, seg3], max_chars=60)
    first = next(c for c in cues if "ইটার" in c["text"])
    assert first["text"].startswith("ইটার ছোট") and first["start"] > 47 and first["end"] < 50
    last = next(c for c in cues if "আছে" in c["text"])
    assert last["end"] < 57
    assert all(c["end"] - c["start"] < 6 for c in cues)
    assert "রেভিউ ভিডিও" in " ".join(c["text"] for c in cues) and "\u09b5" not in "".join(c["text"] for c in cues)


def test_build_respects_max_chars():
    words = [W(i * 0.3, i * 0.3 + 0.28, " শব্দ") for i in range(40)]
    cues = C.build([{"start": 0, "end": 12, "text": "", "words": words}], max_chars=20)
    assert all(len(c["text"]) <= 20 for c in cues) and sum(len(c["words"]) for c in cues) == 40


def test_normalize_fixes_overlap_and_empty():
    out = C.normalize([{"start": 2, "end": 5, "text": "খ"}, {"start": 0, "end": 3, "text": "  ক  "},
                       {"start": 6, "end": 7, "text": "   "}])
    assert [c["text"] for c in out] == ["ক", "খ"] and out[0]["end"] == 2


def test_validate():
    with pytest.raises(C.CueError):
        C.validate([{"start": 3, "end": 2, "text": "x"}])


def test_srt_roundtrip_bangla_and_vtt():
    cues = C.normalize([{"start": 0.5, "end": 2.25, "text": "আমার সোনার বাংলা"},
                        {"start": 3661.007, "end": 3662, "text": "Hello, ক্ষ জ্ঞ"}])
    srt = C.to_srt(cues)
    assert "00:00:00,500 --> 00:00:02,250" in srt and "01:01:01,007 --> 01:01:02,000" in srt
    back = C.parse_srt("﻿" + srt.replace("\n", "\r\n"))
    assert [(c["start"], c["end"], c["text"]) for c in back] == [(c["start"], c["end"], c["text"]) for c in cues]
    vtt = C.to_vtt(cues)
    assert vtt.startswith("WEBVTT") and "00:00:00.500" in vtt
    assert C.parse_srt(vtt)[1]["text"] == "Hello, ক্ষ জ্ঞ"


def test_parse_srt_tolerant():
    text = "1\n00:00:01,000 --> 00:00:02,000\n<i>এক</i>\nলাইন\n\n\n00:00:03.5 --> 00:00:04.000\n{\\an8}দুই\n"
    cues = C.parse_srt(text)
    assert [c["text"] for c in cues] == ["এক লাইন", "দুই"] and cues[1]["start"] == 3.5
    with pytest.raises(C.CueError):
        C.parse_srt("this is not a subtitle file")


def test_shift():
    out = C.shift([{"start": 0.2, "end": 1, "text": "ক"}, {"start": 2, "end": 3, "text": "খ"}], -0.5)
    assert out[0]["start"] == 0 and out[1]["start"] == 1.5


# ---------------- caption look ----------------
def test_render_cue_bangla_no_missing_glyphs_and_scaling():
    st = B.CaptionStyle.from_dict({"size": 64})
    img1080, p1 = B.render_cue("আমার সোনার বাংলা ক্ষ্ম র্ক্য", st, 1920, 1080)
    img4k, p4 = B.render_cue("আমার সোনার বাংলা ক্ষ্ম র্ক্য", st, 3840, 2160)
    assert p1["notdef"] == 0 and p4["notdef"] == 0
    assert abs(img4k.height / img1080.height - 2) < 0.1  # same look at any resolution
    assert p1["y"] + p1["h"] <= 1080 and abs((p1["y"] + p1["h"] / 2) / 1080 - 0.85) < 0.02


def test_render_cue_wraps_long_lines_inside_frame():
    st = B.CaptionStyle.from_dict({"size": 80, "max_width": 0.6})
    img, pos = B.render_cue("এটা একটা অনেক লম্বা ক্যাপশন লাইন যেটা ভেঙে দুই লাইনে যাওয়া উচিত", st, 1920, 1080)
    assert img.width <= 1920 * 0.6 + 60 and pos["x"] >= 0 and img.height > 150


def test_style_validation():
    with pytest.raises(ValueError):
        B.CaptionStyle.from_dict({"color": "not-a-colour"})
    st = B.CaptionStyle.from_dict({"position_y": 5, "size": 9999, "font_id": "nope"})
    assert st.position_y == 0.98 and st.size == 400 and st.font_id  # unknown font → default Bangla font


# ---------------- burn-in (real FFmpeg) ----------------
need_ff = pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")


@pytest.fixture(scope="module")
def clip(tmp_path_factory):
    d = tmp_path_factory.mktemp("cap")
    p = d / "clip.mp4"
    subprocess.run([settings.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "color=c=0x202020:s=1280x720:r=30:d=4", "-f", "lavfi", "-i", "sine=f=440:d=4",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(p)],
                   check=True, creationflags=ff.NO_WINDOW)
    return p


def _frame(path: Path, t: float) -> np.ndarray:
    return np.asarray(B.frame_at(path, t, 1280).convert("L"), dtype=np.float32)


@need_ff
def test_burn_shows_caption_only_during_its_time(clip, tmp_path):
    info = analyze.describe(clip)
    cues = [{"start": 1.0, "end": 2.0, "text": "আমার সোনার বাংলা"}]
    st = B.CaptionStyle.from_dict({"size": 70, "color": "#FFFFFF", "stroke_width": 0, "shadow_opacity": 0})
    out = tmp_path / "out.mp4"
    before = hashlib.sha256(clip.read_bytes()).hexdigest()
    r = B.burn(clip, info, cues, st, out, {"hardware": True, "video_codec": "h264_nvenc"})
    assert r["encoder"] in ("h264_nvenc", "libx264") and r["missing_glyphs"] == 0
    assert hashlib.sha256(clip.read_bytes()).hexdigest() == before  # original untouched
    o = analyze.describe(out)
    assert abs(o["duration"] - 4) < 0.15 and o["has_audio"] and (o["width"], o["height"]) == (1280, 720)
    band = slice(int(720 * 0.75), int(720 * 0.95))
    assert _frame(out, 0.5)[band].max() < 80  # no caption yet (background is dark grey)
    assert _frame(out, 1.5)[band].max() > 200  # white Bangla text on screen
    assert _frame(out, 3.0)[band].max() < 80  # gone again
    # same pixels as the preview renderer (text drawn by HarfBuzz/FreeType, not drawtext)
    img, pos = B.render_cue(cues[0]["text"], st, 1280, 720)
    ink_cols = np.where(np.asarray(img)[:, :, 3].max(axis=0) > 128)[0]
    lit_cols = np.where(_frame(out, 1.5)[band].max(axis=0) > 150)[0]
    assert abs((lit_cols.min()) - (pos["x"] + ink_cols.min())) <= 3 and abs(lit_cols.max() - (pos["x"] + ink_cols.max())) <= 3


@need_ff
def test_burn_refuses_to_overwrite_original(clip):
    info = analyze.describe(clip)
    with pytest.raises(ValueError):
        B.burn(clip, info, [{"start": 0, "end": 1, "text": "ক"}], B.CaptionStyle.from_dict({}), clip, {})


# ---------------- API ----------------
@pytest.fixture(scope="module")
def client(tmp_path_factory, monkeypatch_module):
    monkeypatch_module.setenv("SX_EXPORTS_DIR", str(tmp_path_factory.mktemp("exports")))
    with TestClient(create_app()) as c:
        yield c


@pytest.fixture(scope="module")
def monkeypatch_module():
    mp = pytest.MonkeyPatch()
    yield mp
    mp.undo()


def _wait(client, jid, timeout=180):
    t = time.time()
    while time.time() - t < timeout:
        j = client.get(f"/jobs/{jid}", headers=H).json()
        if j["status"] not in ("queued", "running"):
            return j
        time.sleep(0.2)
    raise AssertionError("timeout")


@need_ff
def test_caption_api_flow(client, clip):
    j = _wait(client, client.post("/assets/import", headers=H, json={"paths": [str(clip)]}).json()["id"])
    aid = (j["result"]["imported"] or j["result"]["updated"])[0]["id"]
    srt = "1\n00:00:00,500 --> 00:00:01,500\nপ্রথম লাইন\n\n2\n00:00:02,000 --> 00:00:03,000\nদ্বিতীয় লাইন\n"
    t = client.post("/captions/import", headers=H, json={"asset_id": aid, "text": srt}).json()
    assert t["count"] == 2 and t["source"] == "srt"
    tid = t["id"]
    # edit text + style
    cues = t["cues"]
    cues[0]["text"] = "সম্পাদিত লাইন"
    r = client.put(f"/captions/{tid}", headers=H, json={"cues": cues, "style": {"size": 72, "color": "#FFD400"}})
    assert r.status_code == 200 and r.json()["cues"][0]["text"] == "সম্পাদিত লাইন" and r.json()["style"]["size"] == 72
    bad = client.put(f"/captions/{tid}", headers=H, json={"cues": [{"start": 2, "end": 1, "text": "x"}]})
    assert bad.status_code == 422
    assert client.put(f"/captions/{tid}", headers=H, json={"style": {"color": "zzz"}}).status_code == 422
    # export
    e = client.get(f"/captions/{tid}/export?format=srt", headers=H)
    assert "সম্পাদিত লাইন" in e.content.decode("utf-8") and "attachment" in e.headers["content-disposition"]
    saved = Path(client.post(f"/captions/{tid}/save?format=srt", headers=H).json()["path"])
    assert saved.read_bytes().startswith(b"\xef\xbb\xbf") and saved.parent == settings.exports_dir
    ass = client.get(f"/captions/{tid}/export?format=ass", headers=H).content.decode("utf-8")
    assert "Dialogue: 0,0:00:00.50,0:00:01.50,Default,,0,0,0,,সম্পাদিত লাইন" in ass
    csv_ = client.get(f"/captions/{tid}/export?format=csv", headers=H).content.decode("utf-8")
    assert "2,2.000,3.000,দ্বিতীয় লাইন" in csv_
    for fmt in ("mp3", "wav"):
        r = client.post(f"/captions/{tid}/audio?format={fmt}", headers=H)
        assert r.status_code == 200, r.text
        au = Path(r.json()["path"])
        assert au.suffix == f".{fmt}" and au.stat().st_size > 1000 and au != clip
    # preview frame
    p = client.post(f"/captions/{tid}/preview", headers=H, json={"t": 0.8, "width": 640})
    assert p.headers["content-type"] == "image/jpeg" and p.content[:2] == b"\xff\xd8"
    # burn job → new file in exports, original kept
    j = _wait(client, client.post(f"/captions/{tid}/burn", headers=H).json()["id"])
    assert j["status"] == "done", j
    out = Path(j["result"]["output"])
    assert out.exists() and out.parent == settings.exports_dir and out != clip
    assert client.get("/captions", headers=H, params={"asset_id": aid}).json()[0]["id"] == tid
    assert client.delete(f"/captions/{tid}", headers=H).status_code == 204
    assert client.get(f"/captions/{tid}", headers=H).status_code == 404


def test_caption_api_validation(client):
    assert client.get("/captions").status_code == 401
    assert client.post("/captions/import", headers=H, json={"asset_id": "nope", "text": "1\n00:00:01,000 --> 00:00:02,000\nx"}).status_code == 404
    assert client.post("/captions/auto", headers=H, json={"asset_id": "nope"}).status_code == 404


def test_typewriter_and_letter_spin_build_up_letter_by_letter():
    cue = {"start": 0.0, "end": 3.0, "text": "আমি স্বপ্ন দেখি"}
    for anim in B.INTRO:
        st = B.CaptionStyle.from_dict({"animation": anim, "stroke_width": 0, "shadow_opacity": 0, "highlight_color": "#FFD400"})
        assert st.animation == anim
        pic = lambda t: np.asarray(B.render_cue(cue["text"], st, 1280, 720, **B.state_at(cue, st, t))[0])
        ink = lambda t: (pic(t)[..., 3] > 128).sum()
        early, late = ink(0.03), ink(2.9)
        assert late > 0 and early < late * 0.6, anim          # only a part (or faint) at the start, the whole line at the end
        assert late == (np.asarray(B.render_cue(cue["text"], st, 1280, 720)[0])[..., 3] > 128).sum(), anim
        end = pic(2.9)
        yellow = (end[..., 3] > 200) & (end[..., 0] > 200) & (end[..., 1] > 180) & (end[..., 2] < 80)
        assert yellow.sum() > 50, anim                          # the spoken word is in the highlight colour
    # a Bangla conjunct with its vowel sign is one typed letter: আ মি স্ব প্ন দে খি
    assert B.tr.letter_count("আমি স্বপ্ন দেখি") == 6


@need_ff
def test_burn_with_typewriter(clip, tmp_path):
    info = analyze.describe(clip)
    st = B.CaptionStyle.from_dict({"size": 70, "animation": "typewriter", "stroke_width": 0, "shadow_opacity": 0})
    out = tmp_path / "tw.mp4"
    B.burn(clip, info, [{"start": 1.0, "end": 3.0, "text": "আমার সোনার বাংলা"}], st, out, {"hardware": False})
    band = slice(int(720 * 0.75), int(720 * 0.95))
    lit = lambda t: (_frame(out, t)[band] > 150).sum()
    assert 0 < lit(1.1) < lit(2.5)
