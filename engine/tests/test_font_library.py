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


def test_bangla_public_first_then_token():
    """A public backup downloads with no token; a private one (404 to anyone without a token) asks for it."""
    import hashlib
    import httpx
    p = next(x for x in L.library()["packs"] if x["source"] == "github")
    body = b"font"
    pk = {**p, "files": [{**p["files"][0], "sha256": hashlib.sha256(body).hexdigest()}]}
    public = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, content=body)))
    assert list(L._fetch(public, pk, None).values()) == [body]
    def private(r):
        ok = r.headers.get("Authorization") == "Bearer good"
        return httpx.Response(200 if ok else 404, content=body)
    c = httpx.Client(transport=httpx.MockTransport(private))
    with pytest.raises(RuntimeError, match="token"):
        L._fetch(c, pk, None)
    assert list(L._fetch(c, pk, "good").values()) == [body]
