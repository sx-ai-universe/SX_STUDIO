"""HTTP API of the shared SX Audio Engine (Audio Studio, used by Voice Studio too). All routes need the engine token.

GET    /audio/v2/effects                    effect registry: groups, parameters, help
GET    /audio/v2/presets                    mastering presets + your presets
PUT    /audio/v2/presets/{name}             save a preset {chain, out}
DELETE /audio/v2/presets/{name}
POST   /audio/v2/preview                    {source, chain, start, dur, bypass, out} → WAV (A/B listening)
POST   /audio/v2/process                    {source, chain, out, label} → job (new file, added to the library)
POST   /audio/v2/analyze                    {source} → job (LUFS, peaks, spectrum, stereo, clipping…)
POST   /audio/v2/beats                      {path, start, dur} → tempo and beat times
POST   /audio/v2/clip/normalize             {path, start, end, target_db} → gain to reach the target peak
POST   /audio/v2/clip/speech                {path, start, end, noise_db, min_silence} → parts with sound
POST   /audio/v2/clip/sync                  {ref, other} → offset (s) that lines `other` up with `ref`
GET    /audio/v2/history                    processed / recorded / mixed / generated files
DELETE /audio/v2/history/{id}               (the file itself is kept)
GET    /audio/v2/projects                   multitrack projects
GET    /audio/v2/projects/{id}
PUT    /audio/v2/projects                   save (checked) → the saved project
DELETE /audio/v2/projects/{id}
POST   /audio/v2/projects/preview           {project, start, dur} → WAV of the real mix with every effect
POST   /audio/v2/projects/export            {project, out, start?, end?} → job
POST   /audio/v2/record?name=               body: WAV bytes → saved in Recordings, added to the library
GET    /audio/v2/stems                      stem separation: installed?, size, GPU
POST   /audio/v2/stems/install              {gpu?} → job (private Python + PyTorch + Demucs in the models folder)
DELETE /audio/v2/stems                      remove it all
POST   /audio/v2/stems/separate             {source, model, two, device} → job (WAV stems, added to the library)
GET    /audio/v2/sounds                     sound library (categories, your sounds, SX-made sounds)
POST   /audio/v2/sounds/import              {paths, category} → your sounds (referenced, not copied)
POST   /audio/v2/sounds/sx-pack             synthesise the SX sound-effect pack
PATCH  /audio/v2/sounds/{id}                {favorite?, category?, name?}
DELETE /audio/v2/sounds/{id}
POST   /audio/v2/sounds/{id}/beats          tempo + beat times
GET    /audio/v2/status                     GPU / CUDA availability and what runs where
"""
from __future__ import annotations

from typing import Any, Callable

from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, Field

from sx_engine.audio import analyzer, effects as E, engine as A, project as P, tools as T

Source = dict[str, Any]


class Preview(BaseModel):
    source: Source
    chain: list[dict] = Field(default_factory=list, max_length=40)
    start: float = 0.0
    dur: float = Field(12.0, ge=0.5, le=60)
    bypass: bool = False
    out: dict = Field(default_factory=dict)


class Process(BaseModel):
    source: Source
    chain: list[dict] = Field(default_factory=list, max_length=40)
    out: dict = Field(default_factory=dict)
    label: str = Field("Processed", max_length=60)
    module: str = Field("audio", pattern="^(audio|voice)$")


class SourceOnly(BaseModel):
    source: Source


class PresetBody(BaseModel):
    chain: list[dict] = Field(default_factory=list, max_length=40)
    out: dict = Field(default_factory=dict)


class Span(BaseModel):
    path: str
    start: float = 0.0
    end: float = 0.0
    target_db: float = Field(-1.0, ge=-30, le=0)
    noise_db: float = Field(-38.0, ge=-90, le=-10)
    min_silence: float = Field(0.5, ge=0.1, le=10)


class Beats(BaseModel):
    path: str
    start: float = 0.0
    dur: float = Field(120.0, ge=3, le=600)


class Sync(BaseModel):
    ref: dict
    other: dict


class ProjPreview(BaseModel):
    project: dict
    start: float = 0.0
    dur: float = Field(15.0, ge=1, le=60)


class StemsInstall(BaseModel):
    gpu: bool | None = None


class StemsRun(BaseModel):
    source: Source
    model: str = "htdemucs"
    two: bool = True
    device: str = Field("auto", pattern="^(auto|cpu|cuda)$")


class SoundImport(BaseModel):
    paths: list[str] = Field(..., max_length=2000)
    category: str = "Other"
    folder: str = ""
    project: str = ""


class SoundBatch(BaseModel):
    ids: list[str] = Field(..., max_length=2000)
    out: dict = Field(default_factory=dict)
    rename: str = Field("", max_length=120)
    metadata: dict = Field(default_factory=dict)
    chain: list[dict] = Field(default_factory=list)


class SfxGenerate(BaseModel):
    text: str = Field(..., min_length=1, max_length=450)
    style: str | None = None
    intensity: int = Field(3, ge=1, le=5)
    duration: float | None = Field(None, ge=0.5, le=30)
    variations: int = Field(2, ge=1, le=4)
    loop: bool = False
    influence: float = Field(0.3, ge=0, le=1)
    category: str = "Other"


class SfxAssist(BaseModel):
    scene: str = Field(..., min_length=2, max_length=3000)
    duration: float | None = None


class DesignExport(BaseModel):
    project: dict
    out: dict = Field(default_factory=dict)
    video_path: str | None = None
    stems: bool = True


class ProjExport(BaseModel):
    project: dict
    out: dict = Field(default_factory=dict)
    start: float | None = None
    end: float | None = None


def mount(app: FastAPI, auth: list, wrap: Callable) -> None:
    def ok(fn):
        return wrap(fn)

    @app.get("/audio/v2/effects", dependencies=auth)
    def effects() -> dict:
        return E.registry()

    @app.get("/audio/v2/presets", dependencies=auth)
    def get_presets() -> dict:
        return T.presets()

    @app.put("/audio/v2/presets/{name}", dependencies=auth)
    def put_preset(name: str, body: PresetBody) -> dict:
        return ok(lambda: T.save_preset(name, body.chain, body.out))

    @app.delete("/audio/v2/presets/{name}", dependencies=auth, status_code=204, response_class=Response)
    def del_preset(name: str) -> Response:
        T.delete_preset(name)
        return Response(status_code=204)

    @app.post("/audio/v2/preview", dependencies=auth)
    def preview(body: Preview) -> Response:
        out = ok(lambda: A.clean_out(body.out)) if body.out else {}
        wav = ok(lambda: A.preview(body.source, body.chain, body.start, body.dur, body.bypass, out))
        return Response(wav, media_type="audio/wav", headers={"Cache-Control": "no-store"})

    @app.post("/audio/v2/process", dependencies=auth)
    def process(body: Process) -> dict:
        return ok(lambda: A.start_process(body.source, body.chain, body.out, body.label, body.module).to_dict())

    @app.post("/audio/v2/analyze", dependencies=auth)
    def analyze(body: SourceOnly) -> dict:
        return ok(lambda: analyzer.start(body.source).to_dict())

    @app.post("/audio/v2/beats", dependencies=auth)
    def beats(body: Beats) -> dict:
        return ok(lambda: T.beats(body.path, body.start, body.dur))

    @app.post("/audio/v2/clip/normalize", dependencies=auth)
    def clip_normalize(body: Span) -> dict:
        return ok(lambda: T.normalize_gain(body.path, body.start, body.end, body.target_db))

    @app.post("/audio/v2/clip/speech", dependencies=auth)
    def clip_speech(body: Span) -> dict:
        return ok(lambda: {"keep": T.speech_spans(body.path, body.start, body.end, body.noise_db, body.min_silence)})

    @app.post("/audio/v2/clip/sync", dependencies=auth)
    def clip_sync(body: Sync) -> dict:
        return ok(lambda: T.sync_offset(body.ref, body.other))

    @app.get("/audio/v2/history", dependencies=auth)
    def history() -> list[dict]:
        return A.history()

    @app.delete("/audio/v2/history/{hid}", dependencies=auth, status_code=204, response_class=Response)
    def forget(hid: str) -> Response:
        A.forget(hid)
        return Response(status_code=204)

    @app.get("/audio/v2/projects", dependencies=auth)
    def projects() -> list[dict]:
        return P.list_projects()

    @app.get("/audio/v2/projects/{pid}", dependencies=auth)
    def get_project(pid: str) -> dict:
        return ok(lambda: P.get(pid))

    @app.put("/audio/v2/projects", dependencies=auth)
    def put_project(body: dict) -> dict:
        return ok(lambda: P.save(body))

    @app.delete("/audio/v2/projects/{pid}", dependencies=auth, status_code=204, response_class=Response)
    def del_project(pid: str) -> Response:
        P.delete(pid)
        return Response(status_code=204)

    @app.post("/audio/v2/projects/preview", dependencies=auth)
    def project_preview(body: ProjPreview) -> Response:
        return Response(ok(lambda: P.preview(body.project, body.start, body.dur)), media_type="audio/wav", headers={"Cache-Control": "no-store"})

    @app.post("/audio/v2/projects/export", dependencies=auth)
    def project_export(body: ProjExport) -> dict:
        return ok(lambda: P.start_export(body.project, body.out, body.start, body.end).to_dict())

    @app.post("/audio/v2/record", dependencies=auth)
    async def record(request: Request, name: str | None = None) -> dict:
        data = await request.body()
        if len(data) > 2_000_000_000:
            return wrap(lambda: (_ for _ in ()).throw(ValueError("Recording too large")))
        return ok(lambda: A.save_recording(data, name))

    from sx_engine.audio import sounds as SND

    @app.get("/audio/v2/sounds", dependencies=auth)
    def sounds() -> dict:
        return SND.listing()

    @app.post("/audio/v2/sounds/import", dependencies=auth)
    def sounds_import(body: SoundImport) -> dict:
        return ok(lambda: SND.import_sounds(body.paths, body.category, body.folder, body.project))

    @app.post("/audio/v2/sounds/batch", dependencies=auth)
    def sounds_batch(body: SoundBatch) -> dict:
        return ok(lambda: SND.start_batch(body.ids, body.out, body.rename, body.metadata, body.chain).to_dict())

    from sx_engine.audio import sfx as SFX

    @app.get("/sfx/providers", dependencies=auth)
    def sfx_providers() -> dict:
        return SFX.providers()

    @app.post("/sfx/generate", dependencies=auth)
    def sfx_generate(body: SfxGenerate) -> dict:
        return ok(lambda: SFX.start_generate(body.text, body.style, body.intensity, body.duration, body.variations, body.loop, body.influence, body.category).to_dict())

    @app.post("/sfx/assist", dependencies=auth)
    def sfx_assist(body: SfxAssist) -> dict:
        return ok(lambda: SFX.assist(body.scene, body.duration))

    @app.post("/sfx/design-export", dependencies=auth)
    def sfx_design_export(body: DesignExport) -> dict:
        return ok(lambda: SFX.start_design_export(body.project, body.out, body.video_path, body.stems).to_dict())

    @app.post("/audio/v2/sounds/sx-pack", dependencies=auth)
    def sounds_pack() -> list[dict]:
        return ok(SND.make_sx_pack)

    @app.patch("/audio/v2/sounds/{sid}", dependencies=auth)
    def sounds_patch(sid: str, body: dict) -> dict:
        return ok(lambda: SND.update(sid, body))

    @app.post("/audio/v2/sounds/{sid}/asset", dependencies=auth)
    def sounds_asset(sid: str) -> dict:
        return ok(lambda: {"asset_id": SND.ensure_asset(sid)})

    @app.delete("/audio/v2/sounds/{sid}", dependencies=auth, status_code=204, response_class=Response)
    def sounds_del(sid: str) -> Response:
        try:
            SND.remove(sid)
        except ValueError as e:  # an SX sound: it comes with the app and always stays
            raise HTTPException(422, str(e))
        return Response(status_code=204)

    @app.post("/audio/v2/sounds/{sid}/beats", dependencies=auth)
    def sounds_beats(sid: str) -> dict:
        return ok(lambda: SND.detect_beats(sid))

    from sx_engine.audio import stems as S

    @app.get("/audio/v2/stems", dependencies=auth)
    def stems_status() -> dict:
        return S.status()

    @app.post("/audio/v2/stems/install", dependencies=auth)
    def stems_install(body: StemsInstall) -> dict:
        return ok(lambda: S.start_install(body.gpu).to_dict())

    @app.delete("/audio/v2/stems", dependencies=auth, status_code=204, response_class=Response)
    def stems_remove() -> Response:
        ok(S.remove)
        return Response(status_code=204)

    @app.post("/audio/v2/stems/separate", dependencies=auth)
    def stems_separate(body: StemsRun) -> dict:
        return ok(lambda: S.start_separate(body.source, body.model, body.two, body.device).to_dict())

    @app.get("/audio/v2/status", dependencies=auth)
    def status() -> dict:
        return {"cuda": T.has_cuda(), "gpu": T.gpu_info(), "dsp": "cpu", "note": "Effects, mixing and analysis run on the CPU (fast for audio). "
                "AI models use the GPU when CUDA is found, otherwise the CPU."}
