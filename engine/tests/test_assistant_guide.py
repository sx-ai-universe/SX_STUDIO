"""SX AI Assistant answers how-to and problem questions about every tool from app_guide.md, word for word."""
from sx_engine.ai import assistant as AS


def _ask(q: str, bn: bool = True) -> str | None:
    return AS.guide_answer([{"role": "user", "content": q}], bn)


def test_every_section_has_both_languages():
    secs = AS._guide()
    assert len(secs) >= 25
    for s in secs:
        assert s["en"] and s["bn"] and s["keys"], s["id"]
        assert sum("\u0980" <= c <= "\u09ff" for c in s["bn"]) > 20, s["id"]       # the Bangla text is in Bangla


def test_questions_find_the_right_tool_or_fix():
    cases = {
        "ড্যাশবোর্ডের কাজ কী?": "dashboard", "ক্যাপশন স্টুডিওর কাজ কী?": "caption-studio", "video to srt er kaj ki": "srt-editor",
        "সাইলেন্স কাট কিভাবে ব্যবহার করে": "silence-cut", "auto cut ki kore": "auto-cut", "ভয়েস ক্লোন কিভাবে করবো": "voice-studio",
        "মোশন গ্রাফিক্সে লোগো কিভাবে দিবো": "motion-graphics", "সাউন্ড ইফেক্টস এর কাজ কি": "sound-effects",
        "নতুন পিসিতে মডেল কিভাবে নামাবো": "download-library", "সেটিংসে কী কী আছে?": "settings", "তোমার কী কী টুল আছে?": "overview",
        "ভিডিও অ্যাপে প্লে হচ্ছে না, কী করবো?": "fix-video-not-playing", "বাংলা ক্যাপশনে ভুল শব্দ আসে": "fix-wrong-words",
        "ক্যাপশনে বাংলা ভেঙে যাচ্ছে": "fix-bangla-broken", "অ্যাপ অনেক স্লো চলছে": "fix-slow", "ডাউনলোড আটকে গেছে": "fix-download",
        "What does Silence & Cut do?": "silence-cut", "how do I reset the app": "fix-reset",
    }
    for q, want in cases.items():
        assert AS.guide_match(q)[0][1]["id"] == want, q


def test_answers_in_the_users_language_and_leaves_actions_to_the_model():
    assert _ask("ড্যাশবোর্ডের কাজ কী?").startswith("Dashboard হলো")
    assert _ask("What does the Dashboard do?", bn=False).startswith("Dashboard is")
    assert _ask("ক্যাপশন স্টুডিও খোলো") is None                # open it → the model's open_page tool
    assert _ask("hello", bn=False) is None


def test_boss_word_only_on_its_own():
    assert AS._boss_answer([{"role": "user", "content": "আমার পিসির অবস্থা দেখাও"}], True) is None
    assert AS._boss_answer([{"role": "user", "content": "তোমার বস কে?"}], True)


def test_open_a_tool_by_name():
    assert AS.page_to_open("Video to SRT খোলো") == "srt-editor"
    assert AS.page_to_open("open sound effects") == "sound-effects"
    assert AS.page_to_open("ডাউনলোড লাইব্রেরি খুলে দাও") == "download-library"
    assert AS.page_to_open("ক্যাপশন স্টুডিওর কাজ কী?") is None
