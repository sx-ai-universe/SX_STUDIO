"""Voice Studio: Bengali number reading, dictionary, splitting, key encryption, the API without a key (no fake answers)."""
import pytest
from fastapi.testclient import TestClient

from sx_engine.api.app import create_app
from sx_engine.voice import keys, service as S, text as T

H = {"X-SX-Token": "test-token"}


def test_bengali_numbers():
    assert T.bn_int(0) == "শূন্য" and T.bn_int(99) == "নিরানব্বই" and T.bn_int(105) == "একশো পাঁচ"
    assert T.bn_int(123456) == "এক লাখ তেইশ হাজার চারশো ছাপ্পান্ন"
    assert T.bn_int(25_000_000) == "দুই কোটি পঞ্চাশ লাখ"
    t = T.bn_normalize("দাম ৳১,২৫০.৫০ টাকা, ছাড় ১৫%। ফোন 01712345678")
    assert "এক হাজার দুইশো পঞ্চাশ দশমিক পাঁচ শূন্য টাকা," in t and "টাকা টাকা" not in t
    assert "পনেরো শতাংশ" in t and "শূন্য এক সাত এক" in t


def test_dictionary_and_prepare(tmp_path, monkeypatch):
    monkeypatch.setattr(T, "_lex_file", lambda: tmp_path / "lex.json")
    T.save_lexicon([{"word": "YouTube", "say": "ইউটিউব", "lang": "bn"}, {"word": "", "say": "x"}])
    assert len(T.lexicon()) == 1
    assert T.prepare("SX স্টুডিও YouTube ২ টি", "bn") == "এস এক্স স্টুডিও ইউটিউব দুই টি"    # abbreviation in Bengali letters
    assert T.prepare("SX on YouTube has 1,250 cats, 15% off", "en") == "S X on YouTube has one thousand two hundred fifty cats, fifteen percent off"
    assert T.unreadable("এস এক্স Studio", "bn") == ["Studio"]
    assert T.en_int(1_000_021) == "one million twenty-one"


def test_split_long_text():
    parts = S.split("এক। " * 300, 400)
    assert all(len(p) <= 400 for p in parts) and "".join(parts).count("এক") == 300


def test_key_is_encrypted(tmp_path, monkeypatch):
    monkeypatch.setattr(keys, "_file", lambda n: tmp_path / f"{n}.bin")
    keys.set_key("t", "sk_secret_1234")
    assert b"sk_secret" not in (tmp_path / "t.bin").read_bytes()
    assert keys.get_key("t") == "sk_secret_1234" and keys.describe("t") == {"set": True, "hint": "…1234"}


def test_api_without_key_is_honest(tmp_path, monkeypatch):
    monkeypatch.setattr(keys, "_file", lambda n: tmp_path / f"{n}.bin")
    with TestClient(create_app()) as c:
        p = c.get("/voice/providers", headers=H).json()
        assert p["elevenlabs"] == {"set": False, "hint": None}
        assert {m["id"] for m in p["local"]["models"]} == {"mms-ben", "mms-eng", "kokoro-en"}
        r = c.get("/voice/eleven/voices", headers=H)
        assert r.status_code == 409 and "API key" in r.json()["detail"]
        assert c.post("/voice/clone", headers=H, json={"name": "x", "paths": [], "consent": {}}).status_code == 422
        r = c.post("/voice/prepare", headers=H, json={"text": "SX ১০%", "language": "bn"}).json()
        assert r["text"] == "এস এক্স দশ শতাংশ" and r["unreadable"] == []
