"""Download Library: the caption fonts, downloaded again on a new PC straight into the font folder.

English fonts come from their page on FontSpace (the same zip the user downloaded). The Bangla fonts have no
direct public download, so they come from the user's own private backup (a branch of their GitHub repository),
downloaded with no token while that backup is public, else read with a GitHub token the user gives once (kept encrypted with DPAPI on this PC, like the voice keys).
Every file is checked with SHA-256; a font is installed only when it matches exactly.
"""
from __future__ import annotations

import hashlib
import io
import json
import zipfile
from pathlib import Path
from typing import Callable
from urllib.parse import quote

import httpx
from fastapi import FastAPI
from pydantic import BaseModel, Field

from sx_engine.core.config import settings
from sx_engine.core.jobs import Job, jobs
from sx_engine.typography.fonts import fonts
from sx_engine.voice import keys

KEY = "github"
_LIB = Path(__file__).with_name("font_library.json")
UA = {"User-Agent": "SX-Studio"}


def library() -> dict:
    return json.loads(_LIB.read_text(encoding="utf-8"))


def _dest(pack: dict) -> Path:
    root = settings.data_dir / "fonts"
    return root / "english" if pack["lang"] == "en" else root


def _installed(pack: dict) -> bool:
    d = _dest(pack)
    return all((d / f["path"]).is_file() and (d / f["path"]).stat().st_size == f["size"] for f in pack["files"])


def listing() -> dict:
    lib = library()
    packs = [{k: v for k, v in p.items() if k not in ("files", "url", "zip_sha256")}
             | {"files": len(p["files"]), "bytes": sum(f["size"] for f in p["files"]), "installed": _installed(p)}
             for p in lib["packs"]]
    return {"packs": packs, "folder": str(settings.data_dir / "fonts"), "github": keys.describe(KEY)}


def _check(data: bytes, f: dict) -> bytes:
    if hashlib.sha256(data).hexdigest() != f["sha256"]:
        raise RuntimeError(f"{f['path']}: the downloaded file is not the same font (checksum differs)")
    return data


def _fetch(client: httpx.Client, pack: dict, token: str | None) -> dict[str, bytes]:
    if pack["source"] == "fontspace":
        r = client.get(pack["url"], headers=UA)
        r.raise_for_status()
        z = zipfile.ZipFile(io.BytesIO(r.content))
        return {f["path"]: _check(z.read(f["zip_path"]), f) for f in pack["files"]}
    g = library()["github"]
    out = {}
    for f in pack["files"]:
        path = quote(g["folder"] + "/" + f["path"])
        # a public backup downloads with no token at all; a private one needs the token
        r = client.get(f"https://raw.githubusercontent.com/{g['repo']}/{g['ref']}/{path}", headers=UA)
        if r.status_code == 404:
            if not token:
                raise RuntimeError("Your GitHub backup is private: add your GitHub token first (or make the backup public).")
            r = client.get(f"https://api.github.com/repos/{g['repo']}/contents/{path}?ref={g['ref']}",
                           headers={**UA, "Authorization": f"Bearer {token}", "Accept": "application/vnd.github.raw"})
            if r.status_code in (401, 403, 404):
                raise RuntimeError("GitHub refused the download: check that the token can read the SX_STUDIO repository.")
        r.raise_for_status()
        out[f["path"]] = _check(r.content, f)
    return out


def start_download(ids: list[str]) -> Job:
    lib = {p["id"]: p for p in library()["packs"]}
    want = [lib[i] for i in ids if i in lib]
    if not want:
        raise ValueError("Choose fonts to download")
    token = keys.get_key(KEY) if any(p["source"] == "github" for p in want) else None

    def run(job: Job) -> dict:
        done, failed = [], []
        with httpx.Client(follow_redirects=True, timeout=httpx.Timeout(30, read=120)) as client:
            for n, p in enumerate(want):
                if job.cancelled:
                    break
                job.update(n / len(want), f"Downloading {p['name']}… ({n + 1}/{len(want)})")
                try:
                    data = _fetch(client, p, token)
                except Exception as e:  # noqa: BLE001 — one font failing must not stop the others
                    failed.append({"id": p["id"], "name": p["name"], "error": str(e)})
                    continue
                d = _dest(p)
                d.mkdir(parents=True, exist_ok=True)
                for name, b in data.items():
                    tmp = d / (name + ".part")
                    tmp.write_bytes(b)
                    tmp.replace(d / name)
                done.append(p["name"])
        fonts.scan()  # the new fonts show in Caption Studio at once
        job.update(1.0, f"{len(done)} downloaded" + (f", {len(failed)} failed" if failed else ""))
        return {"downloaded": done, "failed": failed}

    return jobs.submit("font-library", f"Download {len(want)} font{'s' if len(want) > 1 else ''}", run, target="font-library")


def check_token(token: str) -> None:
    g = library()["github"]
    r = httpx.get(f"https://api.github.com/repos/{g['repo']}/branches/{g['ref']}",
                  headers={**UA, "Authorization": f"Bearer {token.strip()}"}, timeout=20)
    if r.status_code == 401:
        raise ValueError("GitHub did not accept this token: it is wrong, expired or deleted. Make a new one and paste it again.")
    if r.status_code != 200:
        raise ValueError("This token works but cannot see the SX_STUDIO repository. Make a classic token with the “repo” box ticked "
                         "(a fine-grained token must have sx-ai-universe as its owner and access to SX_STUDIO).")


class Ids(BaseModel):
    ids: list[str] = Field(..., max_length=200)


class Token(BaseModel):
    token: str = Field(..., min_length=10, max_length=300)


def mount(app: FastAPI, auth: list, wrap: Callable) -> None:
    @app.get("/library/fonts", dependencies=auth)
    def get_fonts() -> dict:
        return listing()

    @app.post("/library/fonts/download", dependencies=auth)
    def download(body: Ids) -> dict:
        return wrap(lambda: start_download(body.ids).to_dict())

    @app.put("/library/github-token", dependencies=auth)
    def put_token(body: Token) -> dict:
        def go():
            check_token(body.token)
            keys.set_key(KEY, body.token)
            return keys.describe(KEY)
        return wrap(go)

    @app.delete("/library/github-token", dependencies=auth)
    def del_token() -> dict:
        keys.delete_key(KEY)
        return keys.describe(KEY)
