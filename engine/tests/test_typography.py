"""Bangla typography tests. Renders must be correct, complete and unclipped in every bundled Bangla font."""
import json
import sys
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from sx_engine.api.app import create_app
from sx_engine.typography import render, samples, shaping
from sx_engine.typography.fonts import fonts

H = {"X-SX-Token": "test-token"}
ALL_TEXTS = samples.SENTENCES + [t for _, t in samples.FEATURES]
BENGALI_FONTS = [f for f in fonts.all() if f.category in ("bengali", "display")]
GOLDEN = Path(__file__).parent / "golden"

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "testing"))
from update_goldens import golden_cases  # noqa: E402


def ids(fs):
    return [f"{f.family}-{f.style}" for f in fs]


def test_bundled_bangla_fonts_found():
    fams = {f.family for f in BENGALI_FONTS}
    assert {"Noto Sans Bengali", "Hind Siliguri", "Tiro Bangla", "Noto Serif Bengali", "Galada"} <= fams


@pytest.mark.parametrize("f", BENGALI_FONTS, ids=ids(BENGALI_FONTS))
def test_font_validated_for_bangla(f):
    assert f.supports_bengali, f.problems
    assert f.bengali_coverage == 1.0 and f.bengali_shaping


def test_latin_only_font_is_not_marked_bangla():
    noto = next(f for f in fonts.all() if f.family == "Noto Sans")
    assert not noto.supports_bengali


@pytest.mark.parametrize("f", BENGALI_FONTS, ids=ids(BENGALI_FONTS))
def test_no_missing_glyphs_in_any_sample(f):
    font = shaping.load(f.id, 48.0, None)
    for t in ALL_TEXTS:
        gl = shaping.shape(t, font)
        assert all(g.gid != 0 for g in gl), f"missing glyph in {f.family}: {t}"


@pytest.mark.parametrize("f", BENGALI_FONTS, ids=ids(BENGALI_FONTS))
@pytest.mark.parametrize("conj", ["ক্ষ", "জ্ঞ", "ত্র", "শ্র", "ক্র", "প্র", "গ্র"])
def test_conjunct_forms_a_ligature(f, conj):
    # Broken rendering = the letters drawn one by one with a visible হসন্ত (্) between them.
    # Correct = a conjunct glyph (or base + ফলা mark) and no stand-alone হসন্ত glyph.
    font = shaping.load(f.id, 48.0, None)
    gl = shaping.shape(conj, font)
    naive = [font.ft.get_char_index(ord(c)) for c in conj]
    hasanta = font.ft.get_char_index(0x09CD)
    assert [g.gid for g in gl] != naive
    assert hasanta not in [g.gid for g in gl], f"visible হসন্ত in {conj} ({f.family})"


@pytest.mark.parametrize("f", BENGALI_FONTS, ids=ids(BENGALI_FONTS))
def test_i_kar_is_drawn_before_consonant(f):
    font = shaping.load(f.id, 48.0, None)
    gl = shaping.shape("কি", font)
    assert gl[0].gid != font.ft.get_char_index(ord("ক"))  # ি must move in front of ক


@pytest.mark.parametrize("f", BENGALI_FONTS, ids=ids(BENGALI_FONTS))
def test_reph_is_not_a_plain_ra(f):
    font = shaping.load(f.id, 48.0, None)
    gl = shaping.shape("র্ক", font)
    assert gl[0].gid != font.ft.get_char_index(ord("র"))  # র্ must become the রেফ mark, not র + ্


def test_shaping_changes_the_picture():
    f = fonts.default_bengali()
    shaped, _ = render.render("ক্ষমা প্রজ্ঞা কর্ম", f.id, render.TextStyle(size=48, align="left"))
    naive = render.render_naive("ক্ষমা প্রজ্ঞা কর্ম", f.id, 48)
    assert shaped.size != naive.size or np.abs(np.asarray(shaped)[..., 3].astype(int) - np.asarray(naive)[..., 3]).mean() > 1


@pytest.mark.parametrize("f", BENGALI_FONTS, ids=ids(BENGALI_FONTS))
def test_nothing_is_clipped(f):
    for t in ALL_TEXTS:
        img, st = render.render(t, f.id, render.TextStyle(size=48, stroke_width=4, shadow_opacity=0.5))
        x0, y0, x1, y1 = st["ink_box"]
        w, h = img.size
        assert x0 > 0 and y0 > 0 and x1 < w and y1 < h, f"clipped: {f.family}: {t}"


def test_mixed_script_runs():
    runs = shaping.split_runs("SX Studio দিয়ে Bangla caption বানাও 2026")
    assert [s for s, _ in runs] == ["latn", "beng", "latn", "beng"]
    assert "".join(t for _, t in runs) == "SX Studio দিয়ে Bangla caption বানাও 2026"


def test_wrapping_keeps_conjuncts_whole():
    f = fonts.default_bengali()
    _, st = render.render(samples.SENTENCES[4], f.id, render.TextStyle(size=48, max_width=400))
    assert st["lines"] >= 2 and st["notdef"] == 0


def test_bad_colour_rejected():
    with pytest.raises(ValueError):
        render.render("ক", fonts.default_bengali().id, render.TextStyle(color="red"))


@pytest.mark.parametrize("name,fid,text", list(golden_cases()), ids=[c[0] for c in golden_cases()])
def test_matches_golden_image(name, fid, text):
    """Compare with the reviewed reference image. Fails if a code or library change alters the look."""
    path = GOLDEN / name
    assert path.exists(), f"missing golden {name}: run scripts/testing/update_goldens.py after reviewing"
    img, _ = render.render(text, fid, render.TextStyle(size=48, align="left"))
    ref = Image.open(path).convert("RGBA")
    assert img.size == ref.size
    diff = np.abs(np.asarray(img, dtype=np.int16)[..., 3] - np.asarray(ref, dtype=np.int16)[..., 3])
    assert diff.mean() < 0.5 and (diff > 64).mean() < 0.001


# ---------------- API ----------------
@pytest.fixture(scope="module")
def client():
    with TestClient(create_app()) as c:
        yield c


def test_api_lists_fonts_without_paths(client):
    r = client.get("/fonts", headers=H).json()
    assert len(r["fonts"]) >= 7 and all(f["path"] is None for f in r["fonts"])


def test_api_render_png(client):
    fid = fonts.default_bengali().id
    r = client.post("/typography/render", headers=H, json={"text": "বাংলা ক্ষ জ্ঞ", "font_id": fid, "size": 48,
                                                           "stroke_width": 3, "background_color": "#7C3AED"})
    assert r.status_code == 200 and r.headers["content-type"] == "image/png"
    assert r.content[:8] == b"\x89PNG\r\n\x1a\n"
    assert json.loads(r.headers["x-sx-render-stats"])["notdef"] == 0


def test_api_render_validation(client):
    fid = fonts.default_bengali().id
    assert client.post("/typography/render", headers=H, json={"text": "ক", "font_id": fid, "color": "red"}).status_code == 422
    assert client.post("/typography/render", headers=H, json={"text": "ক", "font_id": "nope"}).status_code == 404
    assert client.post("/typography/render", headers=H, json={"text": "", "font_id": fid}).status_code == 422
    assert client.post("/typography/render", json={"text": "ক", "font_id": fid}).status_code == 401


def test_api_font_file_only_for_known_ids(client):
    fid = fonts.default_bengali().id
    assert client.get(f"/fonts/{fid}/file", headers=H).content[:4] in (b"\x00\x01\x00\x00", b"OTTO", b"true")
    assert client.get("/fonts/..%2F..%2Fsecret/file", headers=H).status_code == 404


def test_api_check(client):
    fid = fonts.default_bengali().id
    r = client.post("/typography/check", headers=H, json={"font_id": fid, "texts": samples.SENTENCES}).json()
    assert all(x["notdef"] == 0 for x in r["results"])


def test_english_font_missing_a_comma_keeps_its_design(monkeypatch):
    """A demo English font without ',' : only the comma uses the fallback font, the letters keep the chosen font.
    Bangla runs are not split (one font for the whole run, so conjuncts shape)."""
    fb = fonts.default_latin()
    primary_info = next(f for f in fonts.scan() if f.latin_coverage > 0.9 and f.id != fb.id)
    primary = shaping.load(primary_info.id, 48, None)
    real = shaping.LoadedFont.has_char
    monkeypatch.setattr(shaping.LoadedFont, "has_char", lambda self, cp: False if (self is primary and cp == ord(",")) else real(self, cp))
    gl = shaping.shape("Hello, world", primary)
    used = {g.cluster: g.font.info.id for g in gl}
    assert used[0] == primary_info.id and used[7] == primary_info.id     # H, w
    assert used[5] != primary_info.id                                     # the comma
    bn = shaping.shape("কৃষ্ণ", shaping.load(next(f for f in fonts.scan() if f.bengali_shaping).id, 48, None))
    assert len({g.font.info.id for g in bn}) == 1


def test_squeezed_words_are_dropped():
    from sx_engine.ai.asr import drop_squeezed
    W = lambda t, a, b: {"word": " " + t, "start": a, "end": b}
    seg = {"start": 0, "end": 3, "text": "x", "words": [W("My", 0, 0.4), W("accent", 0.5, 1)] + [W(x, 1.2, 1.21) for x in "a b c d e".split()]}
    assert drop_squeezed([seg])[0]["text"] == "My accent"
    ok = {"start": 0, "end": 1, "text": "a b", "words": [W("a", 0, 0.01), W("b", 0.2, 0.5)]}
    assert drop_squeezed([ok]) == [ok]
