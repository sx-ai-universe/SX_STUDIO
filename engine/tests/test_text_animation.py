"""Phase 7: Text Animation — per-word colour/visibility in the Bangla renderer and animated caption burn-in."""
import subprocess

import numpy as np
import pytest

from sx_engine.captions import burn as B
from sx_engine.core.config import settings
from sx_engine.media import analyze, ff
from sx_engine.typography import render as tr
from sx_engine.typography.fonts import fonts

TEXT = "আমরা আজকে মাইক্রোফোন দেখবো"


@pytest.fixture(scope="module")
def font_id():
    f = fonts.default_bengali()
    if not f:
        pytest.skip("no Bangla font")
    return f.id


def _ink_cols(img):
    a = np.array(img.getchannel("A"))
    cols = np.nonzero(a.max(axis=0) > 128)[0]
    return cols.min(), cols.max()


def test_hidden_words_keep_positions(font_id):
    st = tr.TextStyle(size=60)
    full, _ = tr.render(TEXT, font_id, st)
    first, _ = tr.render(TEXT, font_id, st, ["#FFFFFF", None, None, None])
    last, _ = tr.render(TEXT, font_id, st, [None, None, None, "#FFFFFF"])
    assert full.size == first.size == last.size                     # same canvas: frames line up exactly
    f0, f1 = _ink_cols(full)
    a0, a1 = _ink_cols(first)
    b0, b1 = _ink_cols(last)
    assert abs(a0 - f0) <= 1 and a1 < (f0 + f1) / 2                 # first word on the left only
    assert abs(b1 - f1) <= 1 and b0 > (f0 + f1) / 2                 # last word on the right only
    # visible word pixels are identical to the full render (nothing moved)
    A, F = np.array(first), np.array(full)
    m = A[..., 3] > 200
    assert np.abs(A[m][:, :3].astype(int) - F[m][:, :3].astype(int)).max() <= 1


def test_highlight_colour_only_on_that_word(font_id):
    img, _ = tr.render(TEXT, font_id, tr.TextStyle(size=60), ["#FFFFFF", "#FF0000", "#FFFFFF", "#FFFFFF"])
    a = np.array(img)
    red = (a[..., 0] > 200) & (a[..., 1] < 60) & (a[..., 3] > 200)
    white = (a[..., 1] > 200) & (a[..., 3] > 200)
    assert red.sum() > 50 and white.sum() > red.sum()
    rc = np.nonzero(red.any(axis=0))[0]
    f0, f1 = _ink_cols(img)
    assert f0 < rc.min() and rc.max() < f1                         # second word: inside, not at the edges


CUE = {"start": 1.0, "end": 3.0, "text": "এক দুই তিন",
       "words": [{"word": "এক", "start": 1.2, "end": 1.6}, {"word": "দুই", "start": 1.6, "end": 2.2}, {"word": "তিন", "start": 2.2, "end": 2.9}]}


def _covers(states, a, b):
    assert abs(states[0][0] - a) < 1e-6 and abs(states[-1][1] - b) < 1e-6
    assert all(abs(x[1] - y[0]) < 1e-6 for x, y in zip(states, states[1:]))


def test_states_karaoke_reveal_pop_fade():
    st = B.CaptionStyle.from_dict({"animation": "karaoke", "highlight_color": "#FF0000"})
    s = B.states(CUE, st)
    _covers(s, 1.0, 3.0)
    assert s[0][2]["word_colors"] == ["#FFFFFF"] * 3                  # before the first word
    assert B.state_at(CUE, st, 1.8)["word_colors"] == ["#FFFFFF", "#FF0000", "#FFFFFF"]
    rv = B.CaptionStyle.from_dict({"animation": "reveal"})
    assert B.state_at(CUE, rv, 1.1)["word_colors"] == [None, None, None]
    assert B.state_at(CUE, rv, 2.5)["word_colors"] == ["#FFFFFF", "#FFFFFF", rv.highlight_color]
    pop = B.states(CUE, B.CaptionStyle.from_dict({"animation": "pop"}))
    _covers(pop, 1.0, 3.0)
    assert [x[2].get("scale") for x in pop[:5]] == B.POP
    fade = B.states(CUE, B.CaptionStyle.from_dict({"animation": "fade"}))
    _covers(fade, 1.0, 3.0)
    assert fade[0][2]["alpha"] < 0.5 and fade[-1][2]["alpha"] < 0.5
    assert B.CaptionStyle.from_dict({"animation": "explode"}).animation == "none"
    # edited text no longer matches Whisper's words: timing is spread over the cue
    edited = {**CUE, "text": "এক দুই তিন চার"}
    wt = B.word_times(edited)
    assert len(wt) == 4 and abs(wt[0][0] - 1.0) < 1e-6 and abs(wt[-1][1] - 3.0) < 1e-6


@pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")
def test_burn_karaoke_highlight_moves(tmp_path):
    src = tmp_path / "v.mp4"
    subprocess.run([settings.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "color=c=0x202020:s=640x360:r=30:d=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(src)],
                   check=True, creationflags=ff.NO_WINDOW)
    info = analyze.describe(src)
    st = B.CaptionStyle.from_dict({"animation": "karaoke", "highlight_color": "#FF0000", "size": 90,
                                   "shadow_opacity": 0, "stroke_width": 0})
    out = tmp_path / "o.mp4"
    B.burn(src, info, [CUE], st, out, {})

    def red_centre(t):
        a = np.array(B.frame_at(out, t, 640).convert("RGB")).astype(int)
        red = (a[..., 0] > 150) & (a[..., 1] < 90) & (a[..., 2] < 90)
        xs = np.nonzero(red.any(axis=0))[0]
        return None if len(xs) == 0 else xs.mean()
    assert red_centre(1.1) is None                    # before the first word: no highlight
    x1, x3 = red_centre(1.4), red_centre(2.6)
    assert x1 is not None and x3 is not None and x1 < x3   # highlight moves left → right with the speech
    assert red_centre(3.5) is None                    # caption gone after its end
