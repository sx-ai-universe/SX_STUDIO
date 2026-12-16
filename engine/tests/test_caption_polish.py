from sx_engine.captions.polish import apply_glossary, sounds_alike


def _seg():
    words = [("আজকে", 0.0, 0.4), (" মাইক্রোফোনটা", 0.4, 0.9), (" ইউএসবি", 0.9, 1.2), (" মাইক্রোফোন,", 1.2, 1.6), (" করব।", 1.6, 2.0)]
    return {"start": 0.0, "end": 2.0, "text": "আজকে মাইক্রোফোনটা ইউএসবি মাইক্রোফোন, করব।",
            "words": [{"word": w, "start": a, "end": b, "probability": 0.9} for w, a, b in words]}


def test_english_words_everywhere_with_bangla_endings_and_timing():
    [seg], report = apply_glossary([_seg()], {"মাইক্রোফোন": "microphone", "ইউএসবি": "USB"})
    assert seg["text"] == "আজকে microphone-টা USB microphone, করব।"
    assert (seg["words"][1]["start"], seg["words"][1]["end"]) == (0.4, 0.9)
    assert len(report[0]["changes"]) == 3


def test_guesses_that_do_not_sound_alike_are_rejected():
    assert sounds_alike("মাইক্রোফোন", "microphone") > 0.8
    assert sounds_alike("ইউএসবি", "USB") > 0.8
    assert sounds_alike("এসিক্স", "A6") > 0.8
    assert sounds_alike("এসিক্স", "S6") < sounds_alike("এসিক্স", "A6")
    assert sounds_alike("একটার", "one") < 0.55


def test_vowel_sign_endings_are_written_readably():
    seg = {"start": 0, "end": 1, "text": "কম্পিউটারে মাইক্রোফোনের", "words": [
        {"word": "কম্পিউটারে", "start": 0, "end": 0.5}, {"word": " মাইক্রোফোনের", "start": 0.5, "end": 1}]}
    [out], _ = apply_glossary([seg], {"কম্পিউটার": "computer", "মাইক্রোফোন": "microphone"})
    assert out["text"] == "computer-এ microphone-এর"
