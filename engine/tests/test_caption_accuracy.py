"""Caption accuracy: Bangla spelling fixes, short speech clips for Whisper, Bangla font check."""
import numpy as np

from sx_engine.captions import spelling as sp


def test_fixes_common_whisper_misspellings():
    t = sp.fix_text("বন্দুরা আছকে একটা মাইক্রফন রিভিউ করবো জখন যেদি আপনার পছন্দো হয়")
    assert t == "বন্ধুরা আজকে একটা মাইক্রোফোন রিভিউ করবো যখন যদি আপনার পছন্দ হয়"


def test_keeps_endings_punctuation_and_real_words():
    assert sp.fix_word("মাইক্রফনটা,") == "মাইক্রোফোনটা,"
    assert sp.fix_word("মাইক্রফোন্টা") == "মাইক্রোফোনটা"
    assert sp.fix_word("স্টেন্ডের") == "স্ট্যান্ডের"
    for w in ["আমি", "বন্দুক", "জের", "পাপ", "কানেক্টর", "মাইক্রোফোন", "FIFINE", "A6"]:
        assert sp.fix_word(w) == w


def test_context_rule_only_where_certain():
    assert sp.fix_text("একটা পাপ ফিল্টার") == "একটা পপ ফিল্টার"
    assert sp.fix_text("এটা পাপ কাজ") == "এটা পাপ কাজ"


def test_user_fixes_win_and_persist(tmp_path):
    f = sp.Fixes(tmp_path / "fixes.json")
    f.add("ইর্তে", "ইত্যাদি")
    assert sp.Fixes(tmp_path / "fixes.json").all() == {"ইর্তে": "ইত্যাদি"}
    assert sp.fix_word("ইর্তে", user=f.all()) == "ইত্যাদি"
    f.remove("ইর্তে")
    assert f.all() == {}
    for bad in [("", "x"), ("a b", "c"), ("same", "same")]:
        try:
            f.add(*bad)
            raise AssertionError(bad)
        except ValueError:
            pass


def test_cue_words_follow_the_fix():
    cue = {"id": "c1", "start": 0.0, "end": 2.0, "text": "আশকরি ভালো",
           "words": [{"start": 0.0, "end": 1.0, "word": "আশকরি", "p": 0.4}, {"start": 1.0, "end": 2.0, "word": "ভালো"}]}
    new, changes = sp.fix_cue(cue, {})
    assert new["text"] == "আশা করি ভালো"
    assert [w["word"] for w in new["words"]] == ["আশা", "করি", "ভালো"]
    assert new["words"][0]["end"] == new["words"][1]["start"] == 0.5
    assert changes == [("আশকরি", "আশা করি")]
    edited = {**cue, "text": "হাতে লেখা মাইক্রফন"}          # words no longer match: text only
    new, _ = sp.fix_cue(edited, {})
    assert new["text"] == "হাতে লেখা মাইক্রোফোন" and new["words"] == cue["words"]


def test_fix_cues_report():
    cues = [{"id": "a", "start": 0, "end": 1, "text": "ঠিক আছে", "words": []},
            {"id": "b", "start": 1, "end": 2, "text": "জখন আসবে", "words": []}]
    out, report = sp.fix_cues(cues, {})
    assert out[0]["text"] == "ঠিক আছে" and out[1]["text"] == "যখন আসবে"
    assert report == [{"id": "b", "start": 1, "before": "জখন আসবে", "after": "যখন আসবে",
                       "changes": [{"from": "জখন", "to": "যখন"}]}]


def test_speech_clips_are_short_and_cover_speech(monkeypatch):
    from sx_engine.ai import asr
    import faster_whisper.vad as vad

    sr = 16000
    # speech 0-25 s with no pause at all, silence, then 30-33 s
    monkeypatch.setattr(vad, "get_speech_timestamps",
                        lambda audio, opts: [{"start": 0, "end": 25 * sr}, {"start": 30 * sr, "end": 33 * sr}])
    clips = asr.speech_clips(np.zeros(40 * sr, dtype=np.float32), sr, 10.0)
    pairs = list(zip(clips[::2], clips[1::2]))
    assert all(b - a <= 10.0 + 1e-6 for a, b in pairs)
    assert pairs[0][0] == 0 and pairs[-1] == (30.0, 33.0)
    covered = sum(b - a for a, b in pairs)
    assert abs(covered - 28.0) < 1e-6


def test_max_length_fix_matches_ctranslate2():
    from sx_engine.ai import asr
    assert asr.MAX_LENGTH // 2 + 3 < 448


def test_bangla_font_check_ignores_archaic_letters():
    from sx_engine.typography import fonts as F

    for c in "ঌৠৡৢৣৄ":
        assert ord(c) not in F.BENGALI_REQUIRED
    for c in "কখঅআািীুূৃেৈোৌংঃঁ্ৎড়ঢ়য়০৯":
        assert ord(c) in F.BENGALI_REQUIRED


def test_long_phrase_is_split_evenly_without_orphans():
    from sx_engine.captions import cues as C

    text = "বন্ধুরা, আজকে একটা মাইক্রোফোন রিভিউ করব আমরা, সেটা হলো FIFINE ব্র্যান্ডের A6 মাইক্রোফোন।"
    toks = text.split()
    words = [{"start": i * 0.3, "end": i * 0.3 + 0.28, "word": " " + t} for i, t in enumerate(toks)]
    cues = C.build([{"start": 0, "end": 5, "text": text, "words": words}], max_chars=42)
    assert len(cues) == 3
    assert all(len(c["words"]) > 1 for c in cues)
    assert all(len(c["text"]) <= 42 for c in cues)
    assert " ".join(c["text"] for c in cues) == text


def test_clean_text_drops_broken_characters():
    from sx_engine.captions import cues as C

    assert C.clean_text("�উপার রি঵িউ") == "উপার রিভিউ"


# ---- import / export / folders (0.7) ----
def test_estimate_words_and_json_roundtrip():
    from sx_engine.captions import cues as C
    srt = "1\n00:00:01,000 --> 00:00:03,000\nআজকে আমরা, দেখব\n"
    cues = C.estimate_words(C.parse_srt(srt))
    ws = cues[0]["words"]
    assert [w["word"] for w in ws] == ["আজকে", "আমরা,", "দেখব"]
    assert ws[0]["start"] == 1.0 and abs(ws[-1]["end"] - 3.0) < 0.01
    assert all(a["end"] <= b["start"] + 1e-6 for a, b in zip(ws, ws[1:]))
    back = C.parse_json(C.to_json(cues, "x"))
    assert back[0]["text"] == cues[0]["text"] and len(back[0]["words"]) == 3
    seg = C.parse_json('{"segments":[{"start":0,"end":1.5,"text":" hello world "}]}')
    assert seg[0]["text"] == "hello world"


def test_bad_json_is_a_clear_error():
    import pytest
    from sx_engine.captions import cues as C
    with pytest.raises(C.CueError):
        C.parse_json("{not json")
    with pytest.raises(C.CueError):
        C.parse_json('{"cues": []}')


def test_picked_folders(tmp_path, monkeypatch):
    import json
    from sx_engine.core import config, user_settings
    monkeypatch.delenv("SX_EXPORTS_DIR", raising=False)
    monkeypatch.delenv("SX_MODELS_DIR", raising=False)
    s = config.Settings(data_dir=tmp_path)
    out = tmp_path / "D" / "exports"
    (tmp_path / "settings.json").write_text(json.dumps({"output_dir": str(out), "models_dir": str(tmp_path / "m")}))
    assert s.exports_dir == out and s.models_dir == tmp_path / "m"
    (tmp_path / "settings.json").write_text(json.dumps({"output_dir": "relative/path"}))
    assert s.exports_dir != tmp_path / "relative/path"
    assert user_settings.check_folder(str(out)) == str(out) and out.is_dir()
    import pytest
    with pytest.raises(ValueError):
        user_settings.check_folder("not/absolute")


def test_xml_with_caption_overlay(tmp_path):
    from sx_engine.edit import auto_cut
    info = {"fps": 25, "duration": 10, "kind": "video", "has_audio": True, "width": 1920, "height": 1080, "channels": 2}
    x = auto_cut.premiere_xml(tmp_path / "a.mp4", info, [[0.0, 10.0]], "s", tmp_path / "caps.mov")
    import xml.etree.ElementTree as ET
    root = ET.fromstring(x.split("\n", 2)[2])
    tracks = root.findall("./sequence/media/video/track")
    assert len(tracks) == 2 and tracks[1].find("clipitem/file/name").text == "caps.mov"
    assert tracks[1].find("clipitem/end").text == "250"


def test_transparent_video(tmp_path):
    import shutil, subprocess
    import pytest
    from sx_engine.captions import burn as B
    from sx_engine.media import ff
    try:
        ff._bin("ffmpeg")
    except Exception:
        pytest.skip("no ffmpeg")
    st = B.CaptionStyle.from_dict({})
    out = tmp_path / "c.mov"
    cues = [{"start": 0.2, "end": 1.0, "text": "আজকে আমরা", "words": []}]
    r = B.transparent({"width": 320, "height": 180, "duration": 2.5, "fps": 25}, cues, st, out)
    assert out.exists() and r["cues"] == 1
    probe = subprocess.run([ff._bin("ffprobe"), "-v", "error", "-show_entries", "stream=codec_name,pix_fmt,width,nb_frames",
                            "-of", "csv=p=0", str(out)], capture_output=True, text=True).stdout
    assert "qtrle" in probe and "argb" in probe and "320" in probe
    assert probe.strip().endswith(",62") or probe.strip().endswith(",63"), probe  # 2.5 s at 25 fps


# ---- fonts: free catalog + the user's own font files (0.7.1) ----
import pytest as _pytest


@_pytest.fixture(autouse=True)
def _rescan_fonts_after():
    yield
    from sx_engine.typography.fonts import fonts
    fonts._scanned = False  # a test may have pointed the registry at a temporary folder


def _font_bytes():
    from pathlib import Path
    from sx_engine.core.config import settings
    return (settings.assets_dir / "fonts" / "display" / "Galada-Regular.ttf").read_bytes()


def test_add_user_font_and_reject_junk(tmp_path, monkeypatch):
    import pytest
    from sx_engine.core.config import settings
    from sx_engine.typography import catalog
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    r = catalog.add_user_font("My Font.ttf", _font_bytes())
    assert r["bangla"] and (tmp_path / "fonts" / "My Font.ttf").exists()
    again = catalog.add_user_font("My Font.ttf", _font_bytes())  # same file twice: no copy
    assert again["path"] == r["path"]
    with pytest.raises(ValueError):
        catalog.add_user_font("evil.exe", b"MZ")
    with pytest.raises(ValueError):
        catalog.add_user_font("fake.ttf", b"not a font at all")


def test_catalog_install_uses_checked_downloads(tmp_path, monkeypatch):
    import pytest
    from sx_engine.core.config import settings
    from sx_engine.typography import catalog
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    good = _font_bytes()
    monkeypatch.setattr(catalog, "_get", lambda url, limit: good if url.endswith(".ttf") else b"OFL")
    r = catalog.install("mina")
    assert len(r["files"]) == 2 and catalog.is_installed(catalog._spec("mina"))
    assert {f["id"]: f["installed"] for f in catalog.listing()["fonts"]}["mina"]
    catalog.remove("mina")
    assert not catalog.is_installed(catalog._spec("mina"))
    monkeypatch.setattr(catalog, "_get", lambda url, limit: b"<html>error</html>")
    with pytest.raises(ValueError):
        catalog.install("atma")
    assert not list((tmp_path / "fonts" / "free").glob("*.ttf"))  # nothing half-installed
    assert all(f["kind"] in ("stylish", "normal") for f in catalog.listing()["fonts"])
    assert not any("bongolipi" in u or "lipighor" in u for c in catalog.CATALOG for u in c["files"])


def test_add_fonts_from_zip(tmp_path, monkeypatch):
    import io, zipfile
    import pytest
    from sx_engine.core.config import settings
    from sx_engine.typography import catalog
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("Fonts/A.ttf", _font_bytes())
        z.writestr("__MACOSX/Fonts/._A.ttf", b"junk")
        z.writestr("readme.txt", "hi")
        z.writestr("broken.ttf", b"nope")
    r = catalog.add_user_font("All my fonts.zip", buf.getvalue())
    assert len(r["added"]) == 1 and r["skipped"] == ["broken.ttf"] and r["bangla"]
    assert (tmp_path / "fonts" / "A.ttf").exists()
    with pytest.raises(ValueError):
        catalog.add_user_font("x.zip", b"not a zip")


def test_font_backup_roundtrip(tmp_path, monkeypatch):
    from sx_engine.core.config import settings
    from sx_engine.typography import catalog
    data, cloud = tmp_path / "data", tmp_path / "OneDrive"
    cloud.mkdir()
    monkeypatch.setattr(settings, "data_dir", data)
    monkeypatch.setattr(catalog, "_backup_roots", lambda: [cloud])
    assert not catalog.backup_status()["found"]
    catalog.add_user_font("Mine.ttf", _font_bytes())
    r = catalog.make_backup()
    assert r["fonts"] == 1 and (cloud / catalog.BACKUP_DIR / catalog.BACKUP_ZIP).exists()
    st = catalog.backup_status()
    assert st["found"] and st["fonts"] == 1 and st["missing"] == 0
    (data / "fonts" / "Mine.ttf").unlink()  # "new computer"
    assert catalog.backup_status()["missing"] == 1
    assert len(catalog.restore_backup()["added"]) == 1
    assert (data / "fonts" / "Mine.ttf").exists() and catalog.backup_status()["missing"] == 0
