"""Second listen: speech the fast pass skipped is found (also behind a stretched word) and put back."""
from sx_engine.ai.asr import find_holes


def test_holes_between_words_and_inside_stretched_words():
    speech = [(0.0, 10.0)]
    words = [(0.0, 0.5), (0.5, 1.0), (1.0, 4.0), (4.0, 4.5), (6.0, 6.5)]   # 1.0-4.0 is one "word" of 3 s
    assert find_holes(speech, words) == [(1.4, 3.6), (4.5, 6.0), (6.5, 10.0)]
    assert find_holes([(0.0, 1.0)], [(0.0, 0.5), (0.6, 1.0)]) == []          # short pauses are not holes



def test_ai_fix_drops_words_of_the_next_line_and_made_up_words():
    from sx_engine.captions.aifix import _supported, _trim_neighbours
    assert _trim_neighbours("আপনি যদি একদম কেউ হয়ে", "", "কেউ হয়ে থাকেন") == "আপনি যদি একদম"
    assert _trim_neighbours("এবং আপনি যদি", "ভাবছেন এবং", "") == "আপনি যদি"
    assert _supported("একটা USB টাইপ", ["একটা ইউএসজি টাইপ", "একটা ইউএসবি টাইপ"])
    assert not _supported("দেখতে সুন্দর ফিচার আছে", ["দেখতে সুন্দর"])
