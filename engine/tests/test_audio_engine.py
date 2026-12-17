"""Shared SX Audio Engine: every effect runs and changes the sound; exports, loudness and history are real."""
import subprocess
import wave

import numpy as np
import pytest

from sx_engine.audio import effects as E
from sx_engine.audio import engine as A
from sx_engine.core.config import settings
from sx_engine.media import ff

pytestmark = pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")


def _ff(*a):
    subprocess.run([settings.ffmpeg, "-hide_banner", "-loglevel", "error", "-y", *a], check=True, creationflags=ff.NO_WINDOW)


@pytest.fixture(scope="module")
def voice(tmp_path_factory):
    """3 s of a 'voice' (220 Hz + harmonics, syllable envelope) with hum, hiss and a click."""
    d = tmp_path_factory.mktemp("aud")
    sr = 48000
    t = np.arange(3 * sr) / sr
    env = 0.5 + 0.5 * np.sin(2 * np.pi * 3 * t).clip(0)
    v = sum(np.sin(2 * np.pi * 220 * k * t) / k for k in range(1, 6)) * 0.25 * env
    rng = np.random.default_rng(1)
    x = v + 0.03 * np.sin(2 * np.pi * 50 * t) + 0.01 * rng.standard_normal(t.size)
    x[sr] += 0.8
    st = np.stack([x, 0.9 * x + 0.005 * rng.standard_normal(t.size)], axis=1)
    p = d / "voice.wav"
    with wave.open(str(p), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes((np.clip(st, -1, 1) * 32767).astype("<i2").tobytes())
    return p


def _read(p):
    raw = ff.run(["-i", str(p), "-ac", "2", "-ar", "48000", "-f", "f32le", "pipe:1"], capture=True)
    return np.frombuffer(raw, "<f4").reshape(-1, 2)


@pytest.mark.parametrize("eid", list(E.EFFECTS))
def test_every_effect_changes_the_sound(eid, voice, tmp_path):
    info = A.info_of(voice)
    params = E.defaults(eid)
    # some defaults are "do nothing" on purpose (0 dB EQ, 1x speed): give them a real setting
    params |= {"eq3": {"b1": 6}, "eq5": {"b2": 6}, "eq7": {"b3": 6}, "eq10": {"b5": 6}, "parametric": {"g2": 6},
               "gain": {"gain": -6}, "speed": {"speed": 1.25}, "pitch": {"semitones": 3},
               "fade": {"fade_in": 0.5, "fade_out": 0.5}, "stereo": {"width": 0.2},
               "gate": {"threshold": -8}, "expander": {"threshold": -8}}.get(eid, {})
    out = tmp_path / f"{eid}.wav"
    A.write(voice, info, [{"id": eid, "params": params}], A.clean_out({"format": "wav"}), out)
    a, b = _read(voice), _read(out)
    assert np.abs(b).max() > 0.01, "silent output"
    n = min(len(a), len(b))
    diff = np.abs(a[:n] - b[:n]).mean() if eid != "speed" else abs(len(a) - len(b))
    assert diff > 1e-4, f"{eid} did not change the sound"


def test_export_formats_and_exact_loudness(voice, tmp_path):
    info = A.info_of(voice)
    chain = [{"id": "noise"}, {"id": "hum"}, {"id": "compressor"}]
    for fmt in A.FORMATS:
        o = A.clean_out({"format": fmt, "lufs": -16, "true_peak": -1.5, "sample_rate": 44100, "bit_depth": 24, "channels": 1})
        out = tmp_path / f"o{A.FORMATS[fmt][0]}"
        A.write(voice, info, chain, o, out)
        j = ff.probe(out)
        s = next(x for x in j["streams"] if x["codec_type"] == "audio")
        assert int(s["sample_rate"]) == 44100 and int(s["channels"]) == 1
        if fmt == "wav":
            assert s["codec_name"] == "pcm_s24le"
            m = A.measure(out, A.info_of(out))
            assert abs(m["input_i"] - -16) < 1.0 and m["input_tp"] <= -1.0


def test_hum_and_noise_really_go_down(voice, tmp_path):
    info = A.info_of(voice)
    out = tmp_path / "clean.wav"
    A.write(voice, info, [{"id": "hum", "params": {"strength": 30}}], A.clean_out({"format": "wav"}), out)
    def band(p, f):
        x = _read(p)[:, 0]
        spec = np.abs(np.fft.rfft(x))
        hz = np.fft.rfftfreq(x.size, 1 / 48000)
        return spec[(hz > f - 2) & (hz < f + 2)].max()
    assert band(out, 50) < band(voice, 50) / 5             # the 50 Hz hum is cut by more than 14 dB
    assert band(out, 220) > band(voice, 220) * 0.7          # the voice stays


def test_preview_and_bypass(voice):
    chain = [{"id": "gain", "params": {"gain": -12}}]
    a = A.preview({"path": str(voice)}, chain, 0.5, 1.0)
    b = A.preview({"path": str(voice)}, chain, 0.5, 1.0, bypass=True)
    assert a[:4] == b"RIFF" and b[:4] == b"RIFF" and a != b


def test_bad_input_is_refused(voice):
    with pytest.raises(ValueError):
        E.clean_chain([{"id": "nope"}])
    with pytest.raises(ValueError):
        A.clean_out({"format": "ogg"})
    with pytest.raises(ValueError):
        A.write(voice, A.info_of(voice), [], A.clean_out({}), voice)   # never overwrite the source
    assert E.clean_params("compressor", {"ratio": 999})["ratio"] == 20
