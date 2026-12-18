"""Shared SX Audio Engine: every effect runs and changes the sound; exports, loudness and history are real."""
import subprocess
import wave
from pathlib import Path

import numpy as np
import pytest

from sx_engine.audio import effects as E
from sx_engine.audio import engine as A
from sx_engine.core.config import settings
from sx_engine.media import ff

pytestmark = pytest.mark.skipif(not settings.ffmpeg, reason="FFmpeg not installed")


@pytest.fixture(scope="module", autouse=True)
def _db():
    from sx_engine.projects.db import init_db
    init_db()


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
               "gate": {"threshold": -8}, "expander": {"threshold": -8}, "trim": {"start": 0.3}}.get(eid, {})
    out = tmp_path / f"{eid}.wav"
    A.write(voice, info, [{"id": eid, "params": params}], A.clean_out({"format": "wav"}), out)
    a, b = _read(voice), _read(out)
    assert np.abs(b).max() > 0.01, "silent output"
    n = min(len(a), len(b))
    diff = np.abs(a[:n] - b[:n]).mean() if eid not in ("speed", "trim", "loop") else abs(len(a) - len(b))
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


def test_analyzer_measures_real_numbers(voice, tmp_path):
    from sx_engine.audio import analyzer
    r = analyzer.analyze({"path": str(voice)})
    assert -40 < r["integrated"] < -5 and r["true_peak"] is not None and r["rms"] < 0
    assert r["spectrum"] and max(r["spectrum"], key=lambda b: b[1])[0] < 300   # the voice's 220 Hz is the loudest band
    assert 0.8 < r["phase"] <= 1.0                                            # left and right are nearly the same
    assert r["curve"] and r["scope"] and r["notes"]
    # a clipped file is found
    clipped = tmp_path / "clip.wav"
    _ff("-f", "lavfi", "-i", "sine=f=440:d=2", "-af", "volume=20dB", "-c:a", "pcm_s16le", str(clipped))
    r2 = analyzer.analyze({"path": str(clipped)})
    assert r2["clipped_runs"] > 0 and any(n["level"] == "bad" for n in r2["notes"])


def test_multitrack_mix_ducking_and_export(voice, tmp_path):
    from sx_engine.audio import project as P
    music = tmp_path / "music.wav"
    _ff("-f", "lavfi", "-i", "sine=f=1234:d=8", "-af", "volume=-12dB", "-ac", "2", str(music))
    proj = {"name": "Test mix", "tracks": [
        {"name": "Voice", "voice": True, "clips": [{"path": str(voice), "start": 2, "src_in": 0, "src_out": 3, "fade_in": 0.1}],
         "effects": [{"id": "compressor"}, {"id": "reverb", "params": {"mix": 0.1}}]},
        {"name": "Music", "duck": True, "volume_db": -3, "automation": [[0, 0], [7, -12]],
         "clips": [{"path": str(music), "start": 0, "src_in": 0, "src_out": 4, "loop": 2},
                   {"path": str(voice), "start": 6, "src_in": 0, "src_out": 1, "speed": 1.5, "pitch": 2, "reverse": True}]},
    ], "master": {"effects": [{"id": "limiter"}]}, "ducking": {"amount_db": 18, "threshold_db": -40}}
    p = P.save(proj)
    assert P.get(p["id"])["tracks"][1]["clips"][0]["loop"] == 2 and P.length(p) == 8
    out = tmp_path / "mix.wav"
    P.mixdown(p, out)
    x = _read(out)
    assert abs(len(x) / 48000 - 8) < 0.05
    def level(a, b, f=1234):     # the music tone's level in a window
        seg = x[int(a * 48000):int(b * 48000), 0]
        hz = np.fft.rfftfreq(seg.size, 1 / 48000)
        return np.abs(np.fft.rfft(seg))[(hz > f - 3) & (hz < f + 3)].max() / seg.size
    assert level(2.5, 4.5) < level(0.2, 1.8) * 0.6          # the music goes down while the voice speaks
    # no ducking without a voice track
    p2 = P.clean({**proj, "tracks": [proj["tracks"][1]]})
    P.mixdown(p2, tmp_path / "m2.wav")
    # a part, and the full export with loudness
    assert P.preview(proj, 1.0, 2.0)[:4] == b"RIFF"
    from sx_engine.core.jobs import jobs
    j = P.start_export(proj, {"format": "mp3", "lufs": -14, "folder": str(tmp_path)})
    import time as _t
    while j.status in ("queued", "running"):
        _t.sleep(0.2)
    assert j.status == "done", j.error
    assert abs(j.result["after"]["input_i"] + 14) < 1.0
    P.delete(p["id"])
    with pytest.raises(ValueError):
        P.clean({"tracks": [{"clips": [{"path": str(tmp_path / "missing.wav")}]}]})


def test_beat_detection(tmp_path):
    from sx_engine.audio import tools as T
    sr = 22050
    x = np.zeros(sr * 10)
    for i in range(20):                                  # 120 BPM clicks
        s = int(i * 0.5 * sr) + 1000
        x[s:s + 300] = np.hanning(300) * np.sin(np.arange(300) * 0.6)
    p = tmp_path / "beat.wav"
    with wave.open(str(p), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes((x * 30000).astype("<i2").tobytes())
    r = T.beats(str(p), 0, 10)
    assert abs(r["bpm"] - 120) < 3 and len(r["beats"]) >= 15


def test_sound_library(tmp_path, monkeypatch, voice):
    from sx_engine.audio import sounds as SND
    monkeypatch.setattr(SND, "_dir", lambda: tmp_path)
    pack = SND.make_sx_pack()
    assert len(pack) == 24 and all(Path(x["path"]).exists() and x["duration"] > 0.05 and not x["asset_id"] for x in pack)
    assert SND.ensure_asset(pack[0]["id"])                               # joins the media library when first used
    assert SND.make_sx_pack() == []                                      # not made twice
    for x in pack:                                                       # real sound, not silence, no clipping
        a = _read(Path(x["path"]))
        assert 0.01 < np.abs(a).max() <= 0.9, x["name"]
    r = SND.import_sounds([str(voice), str(tmp_path / "nope.wav")], "Podcast", folder="Mine")
    mine = r["added"]
    assert len(mine) == 1 and mine[0]["source"] == "user" and mine[0]["folder"] == "Mine" and mine[0]["peaks"]
    assert SND.import_sounds([str(voice)], "Podcast")["duplicates"]       # same content → reported, not added
    SND.update(mine[0]["id"], {"favorite": True, "tags": ["voice", "test"], "used": True})
    lst = SND.listing()
    assert any(x["favorite"] for x in lst["sounds"]) and len(lst["sounds"]) == 25 and lst["tags"] == ["test", "voice"]
    from sx_engine.core.config import settings
    monkeypatch.setenv("SX_EXPORTS_DIR", str(tmp_path / "exp"))
    job = SND.start_batch([pack[0]["id"], pack[1]["id"]], {"format": "mp3", "lufs": -16}, rename="{n} {name}", metadata={"artist": "SX"})
    res = _wait(job)
    assert res["ok"] == 2 and all(Path(f["output"]).name.startswith("00") and Path(f["output"]).suffix == ".mp3" for f in res["files"])
    SND.remove(mine[0]["id"])
    assert voice.exists()                                                 # your file is never deleted
    # the SX sounds always stay: they cannot be removed, a lost file comes back, a renamed one is not added twice
    with pytest.raises(ValueError):
        SND.remove(pack[0]["id"])
    Path(pack[1]["path"]).unlink()
    SND.update(pack[2]["id"], {"name": "My whoosh"})
    sx = [x for x in SND.listing()["sounds"] if x["source"] == "sx"]
    assert len(sx) == 24 and all(Path(x["path"]).exists() for x in sx) and any(x["name"] == "My whoosh" for x in sx)


def test_sx_sounds_from_app(tmp_path, monkeypatch):
    """A new data folder gets the copies that ship inside the app (assets/sounds/sx), byte for byte."""
    from sx_engine.audio import sounds as SND
    app_copy = tmp_path / "app"
    app_copy.mkdir()
    key = next(iter(SND._sx_sounds()))
    SND._write(app_copy / f"{key}.wav", SND._sx_sounds()[key][1]())
    monkeypatch.setattr(SND, "_dir", lambda: tmp_path / "data")
    monkeypatch.setattr(SND, "bundled_dir", lambda: app_copy)
    (tmp_path / "data").mkdir()
    SND.listing()
    got = next(x for x in SND._load() if x.get("sx_key") == key)
    assert Path(got["path"]).read_bytes() == (app_copy / f"{key}.wav").read_bytes()


def _wait(j):
    import time as _t
    while j.status in ("queued", "running"):
        _t.sleep(0.2)
    assert j.status == "done", j.error
    return j.result


def test_sound_design_export(tmp_path, monkeypatch, voice):
    """Mix + one stem per track at full length, and a NEW video copy with the mix (source untouched)."""
    from sx_engine.audio import project as P, sfx
    from sx_engine.core.config import settings
    import subprocess
    monkeypatch.setenv("SX_EXPORTS_DIR", str(tmp_path))
    vid = tmp_path / "v.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=160x90:d=3", "-f", "lavfi", "-i", "sine=200:d=3",
                    "-shortest", "-c:v", "libx264", "-c:a", "aac", str(vid)], check=True)
    before = vid.read_bytes()
    proj = {"id": "sdtest1234", "name": "SD test", "tracks": [
        {"id": "t1", "name": "Voice", "volume_db": 0, "pan": 0, "mute": False, "solo": False, "clips": [
            {"id": "c1", "path": str(voice), "name": "v", "start": 0, "src_in": 0, "src_out": 1.5, "gain_db": 0, "fade_in": 0, "fade_out": 0, "speed": 1, "loop": 1}]},
        {"id": "t2", "name": "SFX", "volume_db": -6, "pan": 0, "mute": False, "solo": False, "clips": [
            {"id": "c2", "path": str(voice), "name": "s", "start": 1.0, "src_in": 0, "src_out": 1.0, "gain_db": 0, "fade_in": 0, "fade_out": 0, "speed": 1, "loop": 1}]}]}
    res = _wait(sfx.start_design_export(proj, {"format": "wav"}, str(vid)))
    assert [f["label"] for f in res["files"]] == ["Mix", "Voice", "SFX"]
    lens = {round(A.info_of(Path(f["output"]))["duration"], 1) for f in res["files"]}
    assert len(lens) == 1                                                  # every stem lines up with the mix
    assert Path(res["video"]).exists() and vid.read_bytes() == before
    P.delete("sdtest1234")
