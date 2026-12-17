"""HTTP API of Voice Studio (all routes need the engine token).

GET    /voice/providers                 local runtime + models (verified?), ElevenLabs key set? (never the key)
PUT    /voice/keys/elevenlabs           {key} → checked with ElevenLabs, then stored encrypted (DPAPI)
DELETE /voice/keys/elevenlabs
GET    /voice/eleven/account | models | voices      straight from the ElevenLabs API
DELETE /voice/eleven/voices/{id}
POST   /voice/local/install             {model, gpu?} → job (private Python + PyTorch + model, then a test sentence)
DELETE /voice/local/{model}
POST   /voice/speak                     {text, voice, out, chain?, language?} → job (new file in the library)
POST   /voice/dialogue                  {lines, speakers, out, gap, name} → job (mix + an Audio Studio multitrack project)
POST   /voice/clone                     {name, paths, consent, description, remove_noise} → ElevenLabs voice id
GET    /voice/lexicon  PUT /voice/lexicon       pronunciation dictionary
POST   /voice/segments                  {session?, items:[{index,text}], voice, language?} → job (a new take per sentence; old takes kept)
GET    /voice/segments/file?path=       a take's WAV (only files inside the voice segments folder)
POST   /voice/build                     {segments, out, name, text} → job (joined file + Audio Studio project)
POST   /voice/sample-check              {path} → is this recording good enough for cloning? (real measurements)
POST   /voice/prepare                   {text, language} → exactly what the voice will read (numbers, dictionary)
"""
from __future__ import annotations

from typing import Callable

from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from sx_engine.voice import editor as ED, eleven, keys, local, service as S, text as T


class KeyBody(BaseModel):
    key: str = Field(..., max_length=500)


class Install(BaseModel):
    model: str
    gpu: bool | None = None


class Speak(BaseModel):
    text: str = Field(..., max_length=50_000)
    voice: dict
    out: dict = Field(default_factory=dict)
    chain: list[dict] = Field(default_factory=list, max_length=40)
    language: str | None = None


class Dialogue(BaseModel):
    lines: list[dict] = Field(..., max_length=500)
    speakers: dict[str, dict]
    out: dict = Field(default_factory=dict)
    gap: float = Field(0.35, ge=0, le=5)
    name: str = Field("Dialogue", max_length=80)
    volumes: dict[str, float] = Field(default_factory=dict)
    stems: bool = False
    regenerate: list[int] = Field(default_factory=list)


class Clone(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)
    paths: list[str] = Field(..., max_length=25)
    consent: dict
    description: str = Field("", max_length=500)
    remove_noise: bool = False


class Lexicon(BaseModel):
    items: list[dict] = Field(default_factory=list, max_length=2000)


class Segments(BaseModel):
    session: str | None = None
    items: list[dict] = Field(..., max_length=300)
    voice: dict
    language: str | None = None


class Build(BaseModel):
    segments: list[dict] = Field(..., max_length=300)
    out: dict = Field(default_factory=dict)
    name: str = Field("Voice edit", max_length=80)
    text: str = Field("", max_length=50_000)


class PathBody(BaseModel):
    path: str


class Prepare(BaseModel):
    text: str = Field(..., max_length=50_000)
    language: str | None = None


def mount(app: FastAPI, auth: list, wrap: Callable) -> None:
    def ok(fn):
        try:
            return wrap(fn)
        except eleven.ElevenError as e:
            from fastapi import HTTPException
            raise HTTPException(502, str(e))

    @app.get("/voice/providers", dependencies=auth)
    def providers() -> dict:
        return {"local": local.status(), "elevenlabs": keys.describe(eleven.KEY)}

    @app.put("/voice/keys/elevenlabs", dependencies=auth)
    def put_key(body: KeyBody) -> dict:
        def go():
            eleven.check_key(body.key)
            keys.set_key(eleven.KEY, body.key)
            return keys.describe(eleven.KEY)
        return ok(go)

    @app.delete("/voice/keys/elevenlabs", dependencies=auth, status_code=204, response_class=Response)
    def del_key() -> Response:
        keys.delete_key(eleven.KEY)
        return Response(status_code=204)

    @app.get("/voice/eleven/account", dependencies=auth)
    def e_account() -> dict:
        return ok(eleven.account)

    @app.get("/voice/eleven/models", dependencies=auth)
    def e_models() -> list[dict]:
        return ok(eleven.models)

    @app.get("/voice/eleven/voices", dependencies=auth)
    def e_voices() -> list[dict]:
        return ok(eleven.voices)

    @app.delete("/voice/eleven/voices/{vid}", dependencies=auth, status_code=204, response_class=Response)
    def e_delete(vid: str) -> Response:
        ok(lambda: eleven.delete_voice(vid))
        return Response(status_code=204)

    @app.post("/voice/local/install", dependencies=auth)
    def l_install(body: Install) -> dict:
        return ok(lambda: local.start_install(body.model, body.gpu).to_dict())

    @app.delete("/voice/local/{model}", dependencies=auth, status_code=204, response_class=Response)
    def l_remove(model: str) -> Response:
        ok(lambda: local.remove_model(model))
        return Response(status_code=204)

    @app.post("/voice/speak", dependencies=auth)
    def speak(body: Speak) -> dict:
        return ok(lambda: S.start_speak(body.text, body.voice, body.out, body.chain, body.language).to_dict())

    @app.post("/voice/dialogue", dependencies=auth)
    def dialogue(body: Dialogue) -> dict:
        return ok(lambda: S.start_dialogue(body.lines, body.speakers, body.out, body.gap, body.name, body.volumes, body.stems, body.regenerate).to_dict())

    @app.post("/voice/clone", dependencies=auth)
    def clone(body: Clone) -> dict:
        return ok(lambda: S.clone(body.name, body.paths, body.consent, body.description, body.remove_noise))

    @app.post("/voice/segments", dependencies=auth)
    def segments(body: Segments) -> dict:
        return ok(lambda: ED.start_segments(body.session, body.items, body.voice, body.language).to_dict())

    @app.get("/voice/segments/file", dependencies=auth)
    def segment_file(path: str) -> FileResponse:
        try:
            return FileResponse(ED.file_for(path), media_type="audio/wav")
        except KeyError:
            raise HTTPException(404, "Not found")

    @app.post("/voice/build", dependencies=auth)
    def build(body: Build) -> dict:
        return ok(lambda: ED.start_build(body.segments, body.out, body.name, body.text).to_dict())

    @app.get("/voice/clones", dependencies=auth)
    def clones() -> list[dict]:
        return S.clone_profiles()

    @app.post("/voice/sample-check", dependencies=auth)
    def sample_check(body: PathBody) -> dict:
        return ok(lambda: S.sample_check(body.path))

    @app.get("/voice/lexicon", dependencies=auth)
    def get_lex() -> list[dict]:
        return T.lexicon()

    @app.put("/voice/lexicon", dependencies=auth)
    def put_lex(body: Lexicon) -> list[dict]:
        return T.save_lexicon(body.items)

    @app.post("/voice/prepare", dependencies=auth)
    def prepare(body: Prepare) -> dict:
        t = T.prepare(body.text, body.language)
        return {"text": t, "unreadable": T.unreadable(t, body.language) if body.language in ("bn", "en") else []}
