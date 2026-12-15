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
