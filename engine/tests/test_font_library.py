"""Download Library: the font list is complete and every file is checked before it is saved."""
import json

import pytest

from sx_engine.typography import library as L


def test_every_pack_has_checked_files():
    lib = L.library()
    ids = [p["id"] for p in lib["packs"]]
    assert len(ids) == len(set(ids))
    for p in lib["packs"]:
        assert p["lang"] in ("bn", "en") and p["files"]
        assert p["source"] == ("github" if p["lang"] == "bn" else "fontspace")
        for f in p["files"]:
            assert len(f["sha256"]) == 64 and f["size"] > 0


def test_wrong_file_is_refused():
    with pytest.raises(RuntimeError):
        L._check(b"not a font", {"path": "x.ttf", "sha256": "0" * 64})


def test_bangla_needs_token(monkeypatch, tmp_path):
    p = next(x for x in L.library()["packs"] if x["source"] == "github")
    with pytest.raises(RuntimeError, match="token"):
        L._fetch(None, p, None)
