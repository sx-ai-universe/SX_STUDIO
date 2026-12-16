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


def test_parallel_alpha_parts_keep_every_frame(tmp_path):
    from sx_engine.captions.burn import _split_concat
    rows = ["ffconcat version 1.0"]
    for i in range(300):  # many 1-frame animation steps (the old 3-decimal list lost time on these)
        rows += [f"file c{i}.png", f"duration {1 / 30:.6f}"]
    rows += ["file blank.png", "duration 50.000000", "file blank.png"]
    lst = tmp_path / "captions.ffconcat"
    lst.write_text("\n".join(rows) + "\n", encoding="utf-8")
    parts = _split_concat(lst, 30.0, 4)
    assert len(parts) >= 2 and sum(n for _, n in parts) == round((10 + 50) * 30)
