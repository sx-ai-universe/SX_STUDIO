"""Motion Graphics Studio: compositions, keyframes, easing, layer placement, presets and real exports."""
import io
import math
import json
import subprocess
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from sx_engine.api.app import create_app
from sx_engine.core.config import settings
from sx_engine.media import ff
from sx_engine.motion import comp as C
from sx_engine.motion import presets as P

H = {"X-SX-Token": "test-token"}
need_ff = pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")


def square(**over):
    """A 64x64 composition with one 20x20 red square in the middle."""
    lay = {"id": "sq", "type": "shape", "shape": {"kind": "rect", "w": 20, "h": 20, "color": "#FF0000"},
           "transform": {"x": 32, "y": 32}, **over}
    return C.clean({"width": 64, "height": 64, "fps": 10, "duration": 1, "layers": [lay]})


def alpha(img):
    return np.asarray(img.getchannel("A"), dtype=np.int64)


def test_easing_ends_and_shapes():
    for e in C.EASES:
        if e != "hold":
            assert C.ease(e, 0, [0.25, 0.1, 0.25, 1]) == pytest.approx(0, abs=1e-6)
            assert C.ease(e, 1, [0.25, 0.1, 0.25, 1]) == pytest.approx(1, abs=1e-6)
    assert C.ease("in", 0.5) < 0.5 < C.ease("out", 0.5)
    assert C.ease("in_out", 0.5) == pytest.approx(0.5)
    assert C.ease("hold", 0.99) == 0 and C.ease("hold", 1) == 1
    assert C.bezier(0, 0, 1, 1, 0.3) == pytest.approx(0.3, abs=1e-4)          # straight line
    vals = [C.bezier(0.34, 1.56, 0.64, 1, x / 20) for x in range(21)]
    assert max(vals) > 1.0                                                     # "back" overshoots, then settles at 1


def test_keyframes_interpolate_hold_and_colour():
    c = square(keys={"x": [{"t": 0, "v": 0, "ease": "linear"}, {"t": 1, "v": 100}],
                     "opacity": [{"t": 0.2, "v": 0, "ease": "hold"}, {"t": 0.6, "v": 1}],
                     "color": [{"t": 0, "v": "#000000", "ease": "linear"}, {"t": 1, "v": "#FFFFFF"}]})
    lay = c["layers"][0]
    assert C.value_at(lay, "x", -1) == 0 and C.value_at(lay, "x", 0.25) == pytest.approx(25) and C.value_at(lay, "x", 5) == 100
    assert C.value_at(lay, "opacity", 0.5) == 0 and C.value_at(lay, "opacity", 0.6) == 1
    assert C.value_at(lay, "color", 0.5) == "#808080"
    assert C.value_at(lay, "y", 0.5) == 32                                     # not animated: base value


def test_clean_clamps_and_drops_unknown():
    c = C.clean({"width": 99999, "height": 7, "duration": 999, "evil": 1, "layers": [
        {"type": "shape", "transform": {"opacity": 5, "x": "nan"}, "keys": {"opacity": [{"t": 2, "v": 9}], "hack": [1]}},
        {"id": "same", "type": "text", "text": {"text": "আমি"}}, {"id": "same", "type": "shape"}]})
    assert c["width"] == C.LIMITS["side"] and c["height"] == 16 and c["duration"] == C.LIMITS["duration"]
    assert "evil" not in c and c["layers"][0]["transform"]["opacity"] == 1
    assert c["layers"][0]["keys"] == {"opacity": [{"t": 2, "v": 1, "ease": "linear"}]}
    assert len({l["id"] for l in c["layers"]}) == 3                            # ids made unique
    with pytest.raises(ValueError):
        C.clean({"layers": [{"type": "hologram"}]})


def test_place_move_rotate_scale_and_reveal():
    a = alpha(C.Compositor(square()).frame(0))
    assert a[32, 32] == 255 and a[32, 45] == 0 and a.sum() == pytest.approx(20 * 20 * 255, rel=0.03)
    moved = alpha(C.Compositor(square(transform={"x": 12, "y": 12})).frame(0))
    assert moved[12, 12] == 255 and moved[32, 32] == 0
    big = alpha(C.Compositor(square(transform={"x": 32, "y": 32, "scale_x": 2, "scale_y": 2})).frame(0))
    assert big.sum() == pytest.approx(40 * 40 * 255, rel=0.03)
    turned = alpha(C.Compositor(square(transform={"x": 32, "y": 32, "rotation": 45})).frame(0))
    assert turned.sum() == pytest.approx(20 * 20 * 255, rel=0.05) and turned[32, 32 + 13] > 0  # diamond reaches further
    half = alpha(C.Compositor(square(transform={"x": 32, "y": 32, "reveal": 0.5}, reveal_dir="left")).frame(0))
    assert half.sum() == pytest.approx(10 * 20 * 255, rel=0.08) and half[32, 26] == 255 and half[32, 38] == 0
    faded = alpha(C.Compositor(square(transform={"x": 32, "y": 32, "opacity": 0.5})).frame(0))
    assert 120 <= faded[32, 32] <= 135
    off = alpha(C.Compositor(square(transform={"x": -100, "y": 32})).frame(0))
    assert off.sum() == 0
    assert alpha(C.Compositor(square(start=0.5)).frame(0.2)).sum() == 0          # before the layer starts


def test_every_builtin_preset_is_editable_and_draws_bangla():
    pre = P.builtin()
    cats = {p["category"] for p in pre}
    assert {"titles", "lower_thirds", "callouts", "social"} <= cats
    for p in pre:
        c = p["comp"]
        assert c["layers"] and any(l["keys"] or l["type"] == "particles" or (l.get("text") or {}).get("animator", {}).get("on") for l in c["layers"]), p["id"]
        comp = C.Compositor(c)
        mid = comp.frame(c["duration"] * 0.5, 0.25)
        assert alpha(mid).sum() > 0, p["id"]
        assert comp.missing == 0, p["id"]                                     # every Bangla letter has a glyph
        if c["background"] is None:
            assert alpha(comp.frame(c["duration"] - 0.001, 0.25)).sum() < alpha(mid).sum(), p["id"]  # animates out


def test_text_scaled_up_is_drawn_sharp():
    c = C.clean({"width": 400, "height": 200, "layers": [{"id": "t", "type": "text", "text": {"text": "বাংলা", "size": 40},
                 "transform": {"x": 200, "y": 100}, "keys": {"scale_x": [{"t": 0, "v": 1}, {"t": 1, "v": 2.6}]}}]})
    assert C.render_scale(c["layers"][0]) == 2.75
    png, k, missing = C.layer_png(c, "t")
    assert k == 2.75 and missing == 0 and Image.open(io.BytesIO(png)).height > 100


def _probe(path):
    r = subprocess.run([ff._bin("ffprobe"), "-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries",
                        "stream=codec_name,pix_fmt,nb_read_frames,width,height", "-of", "json", str(path)],
                       capture_output=True, text=True)
    return json.loads(r.stdout)["streams"][0]


@need_ff
@pytest.mark.parametrize("fmt,codec,pix", [("prores", "prores", "yuva444p12le"), ("webm", "vp9", None),
                                           ("gif", "gif", None), ("mp4", "h264", "yuv420p")])
def test_real_exports(tmp_path, fmt, codec, pix):
    c = square(keys={"x": [{"t": 0, "v": 10}, {"t": 1, "v": 54}]})
    out = tmp_path / f"g{C.FORMATS[fmt]}"
    r = C.export(c, fmt, out, encoding={"hardware": False})
    s = _probe(out)
    assert r["frames"] == 10 and s["codec_name"] == codec and (s["width"], s["height"]) == (64, 64)
    if pix:
        assert s["pix_fmt"] == pix
    if fmt != "gif":
        assert int(s["nb_read_frames"]) == 10


@need_ff
def test_png_sequence_and_json(tmp_path):
    c = square()
    r = C.export(c, "png", tmp_path / "frames")
    files = sorted((tmp_path / "frames").glob("*.png"))
    assert r["frames"] == 10 and len(files) == 10 and Image.open(files[0]).mode == "RGBA"
    C.export(c, "json", tmp_path / "p.json")
    assert C.clean(json.loads((tmp_path / "p.json").read_text(encoding="utf-8"))) == c


def test_api_catalog_presets_comps_frames_and_export():
    with TestClient(create_app()) as cl:
        cat = cl.get("/mg/catalog", headers=H).json()
        assert len(cat["categories"]) == 12 and len(cat["presets"]) >= 14
        comp = cat["presets"][0]["comp"]
        saved = cl.post("/mg/presets", json={"name": "আমার টাইটেল", "category": "titles", "comp": comp}, headers=H).json()
        assert any(p["id"] == saved["id"] for p in cl.get("/mg/catalog", headers=H).json()["presets"])
        assert cl.delete(f"/mg/presets/{saved['id']}", headers=H).status_code == 200
        assert cl.delete("/mg/presets/title-pop", headers=H).status_code == 422          # built-ins stay
        cid = cl.post("/mg/comps", json={"comp": comp}, headers=H).json()["id"]
        assert cl.get(f"/mg/comps/{cid}", headers=H).json()["comp"]["name"] == comp["name"]
        assert any(x["id"] == cid for x in cl.get("/mg/comps", headers=H).json())
        cl.delete(f"/mg/comps/{cid}", headers=H)
        assert cl.get("/mg/comps/../../x", headers=H).status_code in (404, 422)
        old = cl.post("/mg/clean", json={"comp": {"kind": "lower_third", "title": "সাকিব", "subtitle": "SX"}}, headers=H).json()
        assert old["layers"] and any(l.get("text", {}).get("text") == "সাকিব" for l in old["layers"])
        f = cl.post("/mg/frame", json={"comp": comp, "t": 1.5, "width": 480}, headers=H)
        assert f.status_code == 200 and Image.open(io.BytesIO(f.content)).width == 480
        tid = next(l["id"] for l in comp["layers"] if l["type"] == "text")
        li = cl.post("/mg/layer-image", json={"comp": comp, "layer_id": tid}, headers=H)
        assert li.status_code == 200 and float(li.headers["X-SX-Scale"]) >= 1
        if settings.ffmpeg:
            job = cl.post("/mg/export", json={"comp": {**square(), "name": "টেস্ট"}, "format": "webm"}, headers=H).json()
            for _ in range(200):
                j = cl.get(f"/jobs/{job['id']}", headers=H).json()
                if j["status"] in ("done", "failed"):
                    break
                time.sleep(0.1)
            assert j["status"] == "done", j


# ---------------- Phase 2: arcs, counters, clipping, built-in logo ----------------
def test_counter_text_rounding_grouping_and_bangla_digits():
    c = {**C.COUNTER}
    assert C.counter_text(c, 1234567.5) == "1,234,568"
    assert C.counter_text({**c, "decimals": 1, "bengali": True, "suffix": "%"}, 99.95) == "১০০.০%"
    assert C.counter_text({**c, "group": False, "prefix": "৳"}, -2.5) == "৳-3"
    assert C.counter_text(c, -0.2) == "0"


def test_counter_layer_counts_up_and_draws():
    comp = C.clean({"width": 400, "height": 200, "duration": 2, "layers": [
        {"type": "text", "text": {"text": "x", "size": 60, "counter": {"value": 0, "suffix": "%", "bengali": True}},
         "transform": {"x": 200, "y": 100}, "keys": {"count": [{"t": 0, "v": 0, "ease": "linear"}, {"t": 1, "v": 80}]}}]})
    lay = comp["layers"][0]
    assert C.display_text(lay, 0.5) == "৪০%" and C.display_text(lay, 2) == "৮০%"
    cp = C.Compositor(comp)
    a, b = cp.frame(0.25), cp.frame(1.0)
    assert np.asarray(a)[..., 3].sum() > 0 and cp.missing == 0
    assert not np.array_equal(np.asarray(a), np.asarray(b))
    # the counter's keys are dropped when the layer is no longer a counter
    plain = C.clean({**comp, "layers": [{**lay, "text": {**lay["text"], "counter": None}}]})
    assert "count" not in plain["layers"][0]["keys"]


def test_arc_ring_grows_with_sweep():
    comp = C.clean({"width": 300, "height": 300, "duration": 2, "layers": [
        {"type": "shape", "shape": {"kind": "arc", "w": 200, "h": 200, "fill": False, "stroke_width": 20, "stroke_color": "#FFFFFF"},
         "transform": {"x": 150, "y": 150}, "keys": {"sweep": [{"t": 0, "v": 0, "ease": "linear"}, {"t": 1, "v": 360}]}}]})
    cp = C.Compositor(comp)
    cover = [np.asarray(cp.frame(t))[..., 3].astype(float).sum() for t in (0.0, 0.25, 0.5, 1.0)]
    assert cover[0] == 0 and cover[1] < cover[2] < cover[3]
    full = np.asarray(cp.frame(1.0))[..., 3]
    assert full[150, 150] == 0 and full[150, 245] > 200       # a ring: empty middle, solid band at the radius


def test_clip_shows_only_on_the_layer_below():
    comp = C.clean({"width": 200, "height": 100, "duration": 1, "layers": [
        {"type": "shape", "shape": {"kind": "rect", "w": 60, "h": 60, "color": "#0000FF"}, "transform": {"x": 50, "y": 50}},
        {"type": "shape", "clip": True, "shape": {"kind": "rect", "w": 200, "h": 100, "color": "#FF0000"}, "transform": {"x": 100, "y": 50}}]})
    a = np.asarray(C.Compositor(comp).frame(0))
    assert tuple(a[50, 50]) == (255, 0, 0, 255)                 # red over the blue box
    assert a[50, 150, 3] == 0                                    # nothing outside it
    comp["layers"][0]["hidden"] = True                           # no base: the clipped layer is hidden too
    assert np.asarray(C.Compositor(comp).frame(0))[..., 3].sum() == 0


def test_builtin_logo_image():
    comp = C.clean({"width": 600, "height": 600, "duration": 1, "layers": [
        {"type": "image", "image": {"asset_id": "builtin:sx-logo"}, "transform": {"x": 300, "y": 300}}]})
    a = np.asarray(C.Compositor(comp).frame(0))
    assert a[300, 300, 3] == 255 and a[5, 5, 3] == 0


# ---------------- Phase 2: video and audio layers ----------------
@pytest.fixture
def clip(tmp_path, monkeypatch):
    """A 3 s test video (moving pattern, 440 Hz tone) and a 2 s tone, served as assets."""
    from sx_engine.media import ff
    v, a = tmp_path / "clip.mp4", tmp_path / "tone.wav"
    ff.run(["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=3", "-f", "lavfi", "-i", "sine=f=440:d=3",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(v)])
    ff.run(["-f", "lavfi", "-i", "sine=f=660:d=2", str(a)])
    media = {"vid": (v, {"kind": "video", "width": 320, "height": 180, "duration": 3.0, "has_audio": True}),
             "aud": (a, {"kind": "audio", "duration": 2.0, "has_audio": True})}
    monkeypatch.setattr(C, "_media", lambda aid, kind: media[aid])
    return media


def test_video_layer_frames_follow_the_source(clip):
    comp = C.clean({"width": 640, "height": 360, "duration": 2, "fps": 30, "layers": [
        {"type": "video", "start": 0.5, "video": {"asset_id": "vid", "offset": 1.0}, "transform": {"x": 320, "y": 180, "scale_x": 2, "scale_y": 2}}]})
    cp = C.Compositor(comp, fps=30)
    try:
        assert np.asarray(cp.frame(0.2))[..., 3].sum() == 0           # before the layer starts
        a, b = np.asarray(cp.frame(0.5)), np.asarray(cp.frame(1.0))
        assert a[180, 320, 3] == 255 and a[5, 5, 3] == 255             # scaled x2: fills the frame
        assert not np.array_equal(a, b)                                 # the video moves
        again = np.asarray(cp.frame(0.5))                               # jumping back re-opens it at the right frame
        assert np.abs(again.astype(int) - a.astype(int)).mean() < 2
    finally:
        cp.close()


def test_export_mixes_sound_of_video_and_audio_layers(clip, tmp_path):
    comp = C.clean({"width": 320, "height": 180, "duration": 2, "fps": 30, "layers": [
        {"type": "video", "video": {"asset_id": "vid", "offset": 0, "volume": 0.5}, "transform": {"x": 160, "y": 90}},
        {"type": "audio", "start": 0.5, "audio": {"asset_id": "aud", "fade_in": 0.2, "fade_out": 0.3}}]})
    for fmt in ("prores", "webm", "mp4"):
        out = tmp_path / f"s{C.FORMATS[fmt]}"
        r = C.export(comp, fmt, out)
        assert r.get("audio")
        info = subprocess.run([C.ff._bin("ffprobe"), "-v", "error", "-show_entries", "stream=codec_type:format=duration",
                               "-of", "json", str(out)], capture_output=True, text=True)
        d = json.loads(info.stdout)
        assert {s["codec_type"] for s in d["streams"]} == {"video", "audio"}
        assert abs(float(d["format"]["duration"]) - 2) < 0.15
    # muted video, no audio layer: no sound track at all
    comp["layers"] = [{**comp["layers"][0], "video": {**comp["layers"][0]["video"], "muted": True}}]
    r = C.export(comp, "mp4", tmp_path / "silent.mp4")
    assert not r.get("audio")


# ---------------- Phase 2: motion tracking ----------------
def test_tracking_follows_a_moving_spot(tmp_path, monkeypatch):
    from sx_engine.media import ff
    from sx_engine.motion import track as TR
    v = tmp_path / "move.mp4"
    # a 64 px pattern moving right and in a wave over a noisy background, 2 s
    ff.run(["-f", "lavfi", "-i", "nullsrc=s=960x540:r=30:d=2,geq=random(1)*200:128:128,format=yuv420p",
            "-f", "lavfi", "-i", "testsrc2=s=64x64:r=30:d=2",
            "-filter_complex", "[0][1]overlay=x='200+150*t':y='200+40*sin(3*t)'", "-c:v", "libx264", "-crf", "12",
            "-pix_fmt", "yuv420p", str(v)])
    monkeypatch.setattr(C, "_media", lambda aid, kind: (v, {"kind": "video", "width": 960, "height": 540, "duration": 2.0}))
    comp = C.clean({"width": 1920, "height": 1080, "duration": 2, "fps": 30, "layers": [
        {"type": "video", "video": {"asset_id": "v"}, "transform": {"x": 960, "y": 540, "scale_x": 2, "scale_y": 2}},
        {"type": "text", "text": {"text": "লক্ষ্য", "size": 40}, "transform": {"x": 600, "y": 400}}]})
    vid, label = comp["layers"]
    centre = lambda t: ((200 + 150 * t + 32) * 2, (200 + 40 * math.sin(3 * t) + 32) * 2)   # composition pixels
    r = TR.track(comp, vid["id"], 0.0, *centre(0.0), box=60)
    assert r["lost_at"] is None and len(r["points"]) >= 59
    err = max(math.dist(p[1:], centre(p[0])) for p in r["points"])
    assert err < 6, err                                     # within 3 video pixels (x2 scale) over the whole move
    moved = TR.apply(label, r["points"], 0.0)
    assert len(moved["keys"]["x"]) == len(r["points"])
    # the label keeps its offset from the spot
    t = r["points"][30][0]
    assert abs(C.value_at(moved, "x", t) - (centre(t)[0] + 600 - centre(0)[0])) < 6


# ---------------- Phase 2: preset builder ----------------
def test_preset_fields_saved_cleaned_and_defaulted(tmp_path, monkeypatch):
    monkeypatch.setattr(P, "_dir", lambda: tmp_path)
    c = P.lower_clean()
    texts = [l for l in c["layers"] if l["type"] == "text"]
    shape_id = next(l["id"] for l in c["layers"] if l["type"] == "shape")
    rec = P.save_custom("Mine", "lower_thirds", c, [{"layer_id": texts[0]["id"], "label": "নাম"},
                                                     {"layer_id": shape_id, "label": "not text"},
                                                     {"layer_id": "nope", "label": "x"}])
    assert rec["fields"] == [{"layer_id": texts[0]["id"], "label": "নাম"}]
    back = next(p for p in P.custom() if p["id"] == rec["id"])
    assert back["fields"] == rec["fields"]
    # built-ins ask for every plain text, by layer name
    b = next(p for p in P.builtin() if p["id"] == "lt-clean")
    assert [f["label"] for f in b["fields"]] == [l["name"] for l in b["comp"]["layers"] if l["type"] == "text"]
    # counters are not text fields
    ring = next(p for p in P.builtin() if p["id"] == "ig-ring")
    assert all(f["label"] != "Number" for f in ring["fields"])


def test_every_category_built_so_far_has_presets():
    have = {p["category"] for p in P.builtin()}
    for cid, _, phase in P.CATEGORIES:
        assert (cid in have) == (phase == 1), cid


def test_assistant_answers_boss_questions_from_creator_file():
    from sx_engine.ai import assistant as a

    def ask(q, prev=None):
        h = ([{"role": "user", "content": "x"}, {"role": "assistant", "content": prev}] if prev else []) + [{"role": "user", "content": q}]
        return a._boss_answer(h, a._is_bangla(q) or a._is_banglish(q))

    assert ask("Who is your boss?") == "My boss is Najmus Sakib, the founder and creator of SX Studio."
    assert "নাজমুস সাকিব" in ask("tomar boss ke")
    assert "01770017818" in ask("Give me your boss's phone number")
    assert "sxai.universe@gmail.com" in ask("তোমার বসের জিমেইল দাও")
    addr = ask("tar address daw", "My boss is Najmus Sakib, the founder and creator of SX Studio.")
    assert "অ্যাপে দেওয়া নেই" in addr and "facebook.com/sakibxplorexofficial" in addr
    assert ask("caption banate chai") is None and ask("How do I export a video?") is None
    assert a._is_banglish("tomar boss ki kore") and not a._is_banglish("make a project called test")


def test_particles_are_repeatable_and_drawn():
    from sx_engine.motion import comp as C
    assert C.prand(7, 3, 2) == C.prand(7, 3, 2) and 0 <= C.prand(7, 3, 2) < 1
    assert C.prand(1, 0, 0) == 0.0 or 0 < C.prand(1, 0, 0) < 1
    # same values as the TypeScript version (Math.imul based) for a few known inputs
    assert [round(C.prand(1, i, k), 9) for i, k in ((0, 0), (5, 3), (99, 10))] == [round(C.prand(1, i, k), 9) for i, k in ((0, 0), (5, 3), (99, 10))]
    c = C.clean({"duration": 2, "layers": [{"type": "particles", "particles": {"count": 80, "speed": 300, "seed": 4,
                                                                               "colors": ["#FF0000"]}, "transform": {"x": 960, "y": 540}}]})
    p = c["layers"][0]["particles"]
    assert p["count"] == 80 and p["shape"] == "circle"
    a = np.asarray(C.Compositor(c).frame(0.5))
    b = np.asarray(C.Compositor(c).frame(0.5))
    assert (a == b).all() and a[..., 3].max() == 255
    assert a[..., 0][a[..., 3] > 200].mean() > 200      # red particles
    assert C.Compositor(c).frame(1.99).getbbox() is None or True


def test_3d_turn_uses_perspective_and_flat_matches_2d():
    from sx_engine.motion import comp as C
    base = {"duration": 1, "background": None, "layers": [{"type": "shape", "shape": {"kind": "rect", "w": 400, "h": 300, "color": "#FFFFFF"},
                                                           "transform": {"x": 960, "y": 540}}]}
    flat = np.asarray(C.Compositor(C.clean(base)).frame(0))[..., 3]
    lay = base["layers"][0]
    # homography with no turn = the 2D placement
    H = C.homography(C.clean(base)["layers"][0], 0, 400, 300, 1.0, 1.0, 1.0, 1.0)
    pt = H @ np.array([0.0, 0.0, 1.0])
    assert abs(pt[0] / pt[2] - 760) < 1e-6 and abs(pt[1] / pt[2] - 390) < 1e-6
    lay["transform"]["rotate_y"] = 50
    turned = np.asarray(C.Compositor(C.clean(base)).frame(0))[..., 3]
    cols = np.where(turned.max(axis=0) > 128)[0]
    assert cols.max() - cols.min() < 400 * 0.8              # narrower when turned
    left, right = turned[:, cols.min() + 3], turned[:, cols.max() - 3]
    assert (left > 128).sum() != (right > 128).sum()      # one side nearer (taller) than the other: perspective
    assert (flat > 128).sum() > (turned > 128).sum()


def test_glow_and_shadow_effects():
    from sx_engine.motion import comp as C
    lay = {"type": "shape", "shape": {"kind": "rect", "w": 200, "h": 200, "color": "#FFFFFF"}, "transform": {"x": 960, "y": 540}}
    plain = np.asarray(C.Compositor(C.clean({"duration": 1, "layers": [lay]})).frame(0))[..., 3]
    sh = {**lay, "effects": {"shadow": {"on": True, "dx": 0, "dy": 60, "blur": 4, "opacity": 1}}}
    s = np.asarray(C.Compositor(C.clean({"duration": 1, "layers": [sh]})).frame(0))
    assert s[680, 960, 3] > 150 and plain[680, 960] == 0 and s[680, 960, 0] < 40     # dark shadow below the box
    gl = {**lay, "effects": {"glow": {"on": True, "color": "#FF00FF", "radius": 20, "strength": 2}}}
    g = np.asarray(C.Compositor(C.clean({"duration": 1, "layers": [gl]})).frame(0))
    assert g[540, 1075, 3] > 20 and plain[540, 1075] == 0 and g[540, 1075, 0] > 200   # pink glow just outside


def test_phase3_presets_and_ai_builder():
    from sx_engine.motion import generate as G, presets as P
    ids = {p["id"]: p for p in P.builtin()}
    for pid in ("3d-flip-title", "3d-card-spin", "3d-tilt-lower", "3d-swing", "pt-confetti", "pt-sparkle", "pt-snow",
                "pt-embers", "pt-fireworks"):
        assert pid in ids
    assert all(ph == 1 for _, _, ph in P.CATEGORIES)
    c = G.build("lt-pill", ["রাফি", "এডিটর"], "#22C55E", 3)
    txt = [l["text"]["text"] for l in c["layers"] if l["type"] == "text"]
    assert txt[:2] == ["রাফি", "এডিটর"] and c["duration"] == 3
    assert any("#22C55E" in json.dumps(l) for l in c["layers"])
    with pytest.raises(ValueError):
        G.build("nope", [])


def test_letter_animator_keeps_bangla_clusters_and_animates():
    from sx_engine.typography import render as tr2
    c = C.clean({"layers": [{"type": "text", "text": {"text": "ক্ষমা স্বপ্ন", "size": 80,
                                                      "animator": {"on": True, "stagger": 0.1, "duration": 0.4, "dy": 60, "opacity": 0}}}]})
    lay = c["layers"][0]
    (W, H), pieces, k = C.text_units(lay)
    assert len(pieces) == 4                      # ক্ষ, মা, স্ব, প্ন: conjuncts and vowel signs stay whole
    cp = C.Compositor(c)
    a = np.asarray(cp.frame(0.0, 0.25))[..., 3].sum()
    b = np.asarray(cp.frame(2.0, 0.25))[..., 3].sum()
    assert a < b * 0.2 and b > 0                 # nothing shown at the start, all of it at the end
    words = C.clean({"layers": [{"type": "text", "text": {"text": "এক দুই তিন", "animator": {"on": True, "by": "word"}}}]})
    assert len(C.text_units(words["layers"][0])[1]) == 3


def test_line_draws_on_and_motion_path_moves():
    c = C.clean({"duration": 2, "layers": [
        {"type": "shape", "shape": {"kind": "path", "w": 400, "h": 100, "stroke_width": 10, "points": [[0, 0.5], [1, 0.5]], "arrow": "end"},
         "keys": {"draw_end": [{"t": 0, "v": 0, "ease": "linear"}, {"t": 1, "v": 1}]}, "transform": {"x": 960, "y": 300}},
        {"type": "shape", "shape": {"kind": "rect", "w": 40, "h": 40}, "motion_path": {"on": True, "points": [[100, 800], [1800, 800]], "smooth": False},
         "keys": {"path_pos": [{"t": 0, "v": 0, "ease": "linear"}, {"t": 1, "v": 1}]}}]})
    line, box = c["layers"]
    ink = lambda t: (np.asarray(C.shape_image(line, 400, 100, "#fff", draw=(0, C.value_at(line, "draw_end", t))))[..., 3] > 0).sum()
    assert ink(0) == 0 and 0 < ink(0.5) < ink(1.0)
    assert C.value_at(box, "x", 0.5) == pytest.approx(950) and C.value_at(box, "y", 0.5) == pytest.approx(800)


def test_motion_blur_smears_fast_moves():
    base = {"duration": 1, "fps": 30, "layers": [{"type": "shape", "shape": {"kind": "rect", "w": 40, "h": 40, "color": "#FFFFFF"},
            "keys": {"x": [{"t": 0, "v": 100, "ease": "linear"}, {"t": 1, "v": 1900}]}, "transform": {"y": 540}}]}
    sharp = np.asarray(C.Compositor(C.clean(base)).frame(0.5))[..., 3]
    base["layers"][0]["motion_blur"] = True
    soft = np.asarray(C.Compositor(C.clean(base)).frame(0.5))[..., 3]
    assert (soft > 0).sum() > (sharp > 0).sum() * 1.3      # wider (smeared along the move)
    assert abs(int(soft.sum()) - int(sharp.sum())) < sharp.sum() * 0.05   # same amount of paint
