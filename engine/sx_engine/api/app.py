"""SX Engine HTTP API. Bound to 127.0.0.1; every route except /health needs the X-SX-Token header."""
from __future__ import annotations

import asyncio
import hmac
import io
import json
import logging
from pathlib import Path
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from sx_engine import __version__
from sx_engine.ai import assistant, asr, tools as ai_tools
from sx_engine.ai import providers as ai_providers
from sx_engine.ai import llm as llm_module
from sx_engine.ai.llm import runtime as llm
from sx_engine.core.jobs import jobs
from sx_engine.captions import cues as cap_cues
from sx_engine.captions import store as captions
from sx_engine.edit import analysis as cut_analysis, audio_clean, auto_cut, edl, silence_cut
from sx_engine.motion import graphics as motion_gfx
from sx_engine.motion import comp as mg_comp_mod
from sx_engine.motion import presets as mg_presets
from sx_engine.templates import store as templates
from sx_engine.media import derive as media_derive
from sx_engine.media.library import cache_of
from sx_engine.media import ff as media_ff
from sx_engine.media import library
from sx_engine.models import manager as models
from sx_engine.core import user_settings
from sx_engine.core.config import settings, setup_logging
from sx_engine.gpu import detect, recommend
from sx_engine.typography import render, samples, shaping
from sx_engine.typography.fonts import fonts
from sx_engine.projects import service
from sx_engine.projects.db import init_db

log = logging.getLogger("sx_engine")

ProjectType = Literal["video_editing", "captions", "motion_graphics", "auto_cut", "audio"]


def require_token(x_sx_token: str = Header(default="")) -> None:
    if not hmac.compare_digest(x_sx_token, settings.token):
        raise HTTPException(status_code=401, detail="Invalid or missing engine token")


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    type: ProjectType = "video_editing"


class ProjectUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    status: Literal["draft", "completed", "archived"] | None = None


class PerformanceUpdate(BaseModel):
    performance_mode: Literal["performance", "balanced", "quality", "power_saving", "cpu"] | None = None
    vram_budget_percent: int | None = Field(default=None, ge=30, le=90)


HEX = r"^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$"


class RenderRequest(BaseModel):
    text: str = Field(min_length=1, max_length=2000)
    font_id: str = Field(min_length=1, max_length=64)
    size: float = Field(64, ge=8, le=400)
    weight: float | None = Field(None, ge=100, le=1000)
    color: str = Field("#FFFFFF", pattern=HEX)
    stroke_width: float = Field(0, ge=0, le=30)
    stroke_color: str = Field("#000000", pattern=HEX)
    shadow_color: str = Field("#000000", pattern=HEX)
    shadow_opacity: float = Field(0, ge=0, le=1)
    shadow_blur: float = Field(6, ge=0, le=50)
    shadow_dx: float = Field(3, ge=-100, le=100)
    shadow_dy: float = Field(3, ge=-100, le=100)
    letter_spacing: float = Field(0, ge=-20, le=100)
    line_spacing: float = Field(1.2, ge=0.6, le=4)
    align: Literal["left", "center", "right"] = "center"
    max_width: float | None = Field(None, ge=50, le=8000)
    background_color: str | None = Field(None, pattern=HEX)
    background_opacity: float = Field(1, ge=0, le=1)
    background_padding: float = Field(16, ge=0, le=200)
    background_radius: float = Field(12, ge=0, le=200)


class CheckRequest(BaseModel):
    font_id: str = Field(min_length=1, max_length=64)
    texts: list[str] = Field(min_length=1, max_length=50)


class TranscribeRequest(BaseModel):
    path: str = Field(min_length=3, max_length=1000)
    model_id: str | None = Field(None, max_length=64)
    language: Literal["auto", "bn", "en"] = "auto"


class LLMStart(BaseModel):
    model_id: str | None = Field(None, max_length=64)  # None = recommended / any installed


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=4000)


class ChatRequest(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=20)


class ToolRun(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    arguments: dict = Field(default_factory=dict)


class ImportRequest(BaseModel):
    paths: list[str] = Field(min_length=1, max_length=500)
    project_id: str | None = Field(None, max_length=36)


class AssetPatch(BaseModel):
    project_id: str | None = Field(None, max_length=36)


class RelinkRequest(BaseModel):
    path: str = Field(min_length=3, max_length=1000)
    force: bool = False


class SearchRequest(BaseModel):
    folder: str = Field(min_length=2, max_length=1000)


class SilenceRequest(BaseModel):
    noise_db: float = Field(-35, ge=-80, le=-10)
    min_silence: float = Field(0.5, ge=0.1, le=10)


class CueIn(BaseModel):
    id: str | None = Field(None, max_length=40)
    start: float = Field(ge=0, le=86400)
    end: float = Field(ge=0, le=86400)
    text: str = Field(max_length=500)
    words: list[dict] = Field(default_factory=list, max_length=200)


class CaptionAuto(BaseModel):
    asset_id: str = Field(max_length=36)
    language: Literal["auto", "bn", "en"] = "auto"
    model_id: str | None = Field(None, max_length=60)
    max_chars: int = Field(42, ge=10, le=120)
    fast: bool = False  # one guess per piece: about 25% quicker, a few more wrong words


class CaptionAiFix(BaseModel):
    lines: dict[int, list[str]] = Field(max_length=2000)   # line index -> its doubtful words


class CaptionImport(BaseModel):
    asset_id: str = Field(max_length=36)
    text: str = Field(min_length=5, max_length=2_000_000)
    name: str = Field("Imported captions", max_length=200)


class SpellingFix(BaseModel):
    wrong: str = Field(min_length=1, max_length=40)
    right: str = Field(min_length=1, max_length=60)


class CaptionBlank(BaseModel):
    asset_id: str = Field(max_length=36)


class CaptionPatch(BaseModel):
    cues: list[CueIn] | None = Field(None, max_length=20000)
    style: dict | None = None
    name: str | None = Field(None, max_length=200)
    layers: list[dict] | None = Field(None, max_length=60)


class SilenceDetect(BaseModel):
    asset_id: str = Field(max_length=36)
    noise_db: float = Field(-35, ge=-80, le=-10)
    min_silence: float = Field(0.6, ge=0.1, le=10)
    padding: float = Field(0.15, ge=0, le=2)
    min_cut: float = Field(0.3, ge=0.05, le=10)


class SilenceRender(BaseModel):
    asset_id: str = Field(max_length=36)
    cuts: list[list[float]] = Field(max_length=5000)


class AudioJob(BaseModel):
    asset_id: str = Field(max_length=36)
    settings: dict = Field(default_factory=dict)


class AudioPreview(AudioJob):
    start: float = Field(0, ge=0)
    duration: float = Field(10, gt=0, le=30)
    bypass: bool = False


class AutoCutAnalyze(BaseModel):
    asset_id: str = Field(max_length=36)
    language: Literal["auto", "bn", "en"] = "bn"
    model_id: str | None = Field(None, max_length=60)
    noise_db: float = Field(-35, ge=-80, le=-10)
    min_silence: float = Field(0.6, ge=0.1, le=10)
    padding: float = Field(0.15, ge=0, le=2)
    pauses: bool = True
    retakes: bool = True
    fillers: bool = True
    stutters: bool = False


class AutoCutXml(BaseModel):
    asset_id: str = Field(max_length=36)
    cuts: list[list[float]] = Field(max_length=5000)


class ResetBody(BaseModel):
    parts: list[str]
    confirm: str = ""


class CutAnalyze(BaseModel):
    asset_id: str = Field(max_length=36)
    settings: dict = Field(default_factory=dict)
    mode: Literal["talking_head", "interview", "documentary", "social", "vlog"] = "talking_head"
    language: Literal["auto", "bn", "en"] = "bn"
    model_id: str | None = Field(None, max_length=60)


class EdlSave(BaseModel):
    edits: list[dict] = Field(max_length=20000)
    markers: list[dict] | None = Field(None, max_length=20000)


class CutExport(BaseModel):
    asset_id: str = Field(max_length=36)
    module: Literal["silence", "autocut"]
    format: Literal["video", "xml", "edl", "json"]
    fade_ms: float = Field(10, ge=5, le=500)
    crossfade: bool = False
    jump_zoom: float = Field(1.0, ge=1.0, le=1.3)


class MotionPreview(BaseModel):
    graphic: dict
    t: float = Field(0, ge=0, le=60)
    width: int = Field(960, ge=64, le=3840)
    height: int = Field(540, ge=64, le=3840)


class MotionExport(BaseModel):
    graphic: dict
    format: Literal["prores", "webm"] = "prores"
    width: int = Field(1920, ge=64, le=7680)
    height: int = Field(1080, ge=64, le=7680)
    fps: float = Field(30, ge=10, le=120)


class MotionBurn(BaseModel):
    graphic: dict
    asset_id: str = Field(max_length=36)
    at: float = Field(0, ge=0)


class MgComp(BaseModel):
    comp: dict


class MgGenerate(BaseModel):
    prompt: str = Field(min_length=1, max_length=2000)
    preset: str | None = Field(default=None, max_length=100)


class MgPreset(BaseModel):
    name: str = Field(max_length=120)
    category: str = Field("custom", max_length=30)
    comp: dict
    fields: list[dict] | None = None   # the texts "Fill in" asks for: [{layer_id, label}]


class MgLayerImage(BaseModel):
    comp: dict
    layer_id: str = Field(max_length=40)
    color: str | None = Field(None, max_length=9)


class MgFrame(BaseModel):
    comp: dict
    t: float = Field(0, ge=0)
    width: int = Field(960, ge=32, le=4096)


class MgExport(BaseModel):
    comp: dict
    format: Literal["prores", "webm", "mp4", "gif", "png", "json"] = "prores"
    asset_id: str | None = Field(None, max_length=36)   # mp4 only: lay the graphic on this video
    at: float = Field(0, ge=0)


class MgTrack(BaseModel):
    comp: dict
    layer_id: str = Field(max_length=40)    # the video layer
    t: float = Field(ge=0)
    x: float
    y: float
    box: float = Field(160, ge=16, le=800)


class TemplateIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    category: Literal["captions", "motion"]
    data: dict


class CueRender(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    style: dict = Field(default_factory=dict)
    width: int = Field(ge=64, le=7680)
    height: int = Field(ge=64, le=7680)
    # animation preview: the cue's timing and the playhead
    start: float | None = None
    end: float | None = None
    words: list[dict] = Field(default_factory=list, max_length=400)
    t: float | None = None


class CaptionPreview(BaseModel):
    t: float = Field(0, ge=0)
    text: str | None = Field(None, max_length=500)
    style: dict | None = None
    width: int = Field(960, ge=160, le=1920)


def _with_urls(a: dict) -> dict:
    """Short-lived signed links so <img>/<video> can load media without the engine token."""
    urls = {}
    for variant, ok in (("thumb", a["has_thumb"]), ("strip", a["has_strip"]), ("proxy", a["has_proxy"]),
                        ("original", a["status"] in ("ok", "changed"))):
        if ok:
            urls[variant] = f"/media/{a['id']}/{variant}?{library.sign(a['id'], variant)}"
    return {**a, "urls": urls}


def _recommendation() -> dict:
    s = user_settings.load()
    return recommend.recommend(detect.system_info(), s["performance_mode"], s["vram_budget_percent"])


def _pick_llm() -> str | None:
    """The language model Start AI uses: the recommended one if installed, else the last installed one."""
    wanted = _recommendation()["llm"]["model_id"]
    installed = [m["id"] for m in models.catalog() if m["kind"] == "llm" and models.is_installed(m["id"])]
    if not installed:
        return None
    return wanted if wanted in installed else installed[-1]


def _warm_llm() -> None:
    detect.system_info()
    m = _pick_llm()
    if m:
        llm_module.warm(m)


def _start_llm(model_id: str | None) -> dict:
    rec = _recommendation()
    info = detect.system_info()
    if model_id is None:
        model_id = _pick_llm()
        if model_id is None:
            raise RuntimeError("No language model is installed. Install one in the AI Model Manager.")
    runtime_id = models.best_runtime(info)
    if not models.is_installed(runtime_id):
        raise RuntimeError(f"The AI Runtime ({models.spec(runtime_id)['name']}) is not installed.")
    return llm.start(model_id, runtime_id, use_gpu=rec["llm"]["device"] == "cuda")


def _performance_payload() -> dict:
    s = user_settings.load()
    return {
        "settings": s,
        "modes": recommend.MODES,
        "recommendation": recommend.recommend(detect.system_info(), s["performance_mode"], s["vram_budget_percent"]),
    }


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Hardware + NVENC probing takes a few seconds; do it in the background.
    asyncio.get_running_loop().run_in_executor(None, detect.system_info)
    # Read the AI model file into spare RAM in the background, so Start AI is quick even on a hard disk.
    asyncio.get_running_loop().run_in_executor(None, _warm_llm)
    from sx_engine.gpu import workload
    workload.thermal.start()  # temperature watchdog: warns, and slows SX Studio down if the PC gets too hot
    log.info("SX Engine %s listening on 127.0.0.1:%s, data in %s", __version__, settings.port, settings.data_dir)
    yield
    llm.stop()
    jobs.shutdown()


def create_app() -> FastAPI:
    setup_logging()
    init_db()
    app = FastAPI(title="SX Engine", version=__version__, lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.allowed_origins),
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["X-SX-Token", "Content-Type"],
        expose_headers=["X-SX-Render-Stats", "X-SX-Cue-Pos", "X-SX-Missing"],
    )
    auth = [Depends(require_token)]

    @app.get("/health")
    def health() -> dict:
        return {"status": "ok", "version": __version__}

    @app.get("/system/info", dependencies=auth)
    def system_info() -> dict:
        return detect.system_info()

    @app.get("/system/stats", dependencies=auth)
    def system_stats() -> dict:
        return detect.live_stats()

    @app.get("/system/readiness", dependencies=auth)
    def system_readiness() -> dict:
        return detect.readiness()

    # ---------------- Settings ▸ Clean up & reset ----------------
    @app.get("/system/cleanup", dependencies=auth)
    def cleanup_report() -> dict:
        from sx_engine.core import cleanup
        return cleanup.report()

    @app.post("/system/free-memory", dependencies=auth)
    def cleanup_free_memory() -> dict:
        from sx_engine.core import cleanup
        return cleanup.free_memory()

    @app.post("/system/reset", dependencies=auth)
    def cleanup_reset(body: ResetBody) -> dict:
        from sx_engine.core import cleanup
        if body.confirm != "RESET":
            raise HTTPException(422, "Type RESET to confirm.")
        try:
            return cleanup.reset(body.parts)
        except ValueError as e:
            raise HTTPException(422, str(e))
        except RuntimeError as e:
            raise HTTPException(409, str(e))

    @app.get("/system/drives", dependencies=auth)
    def system_drives() -> list[dict]:
        return detect.drives()

    @app.get("/settings/performance", dependencies=auth)
    def get_performance() -> dict:
        return _performance_payload()

    @app.put("/settings/performance", dependencies=auth)
    def put_performance(body: PerformanceUpdate) -> dict:
        user_settings.save(body.model_dump(exclude_none=True))
        return _performance_payload()

    @app.websocket("/ws/stats")
    async def ws_stats(ws: WebSocket, token: str = "", interval: float = 1.0) -> None:
        # Browsers can't send custom headers on WebSockets, so the token comes as a query value.
        origin = ws.headers.get("origin")
        if not hmac.compare_digest(token, settings.token) or (origin and origin not in settings.allowed_origins):
            await ws.close(code=1008)
            return
        interval = min(max(interval, 0.5), 10.0)
        await ws.accept()
        loop = asyncio.get_running_loop()
        try:
            while True:
                await ws.send_json(await loop.run_in_executor(None, detect.live_stats))
                await asyncio.sleep(interval)
        except (WebSocketDisconnect, RuntimeError):
            pass

    # ---------------- Fonts & typography (Phase 4) ----------------
    @app.get("/fonts", dependencies=auth)
    def list_fonts() -> dict:
        return {"fonts": [f.to_dict() | {"path": None} for f in fonts.all()],
                "folders": [{"path": str(p), "source": s} for p, s in settings.font_dirs]}

    @app.post("/fonts/refresh", dependencies=auth)
    def refresh_fonts() -> dict:
        fonts.scan()
        shaping.load.cache_clear()
        return list_fonts()

    @app.get("/fonts/catalog", dependencies=auth)
    def font_catalog() -> dict:
        from sx_engine.typography import catalog
        return catalog.listing()

    @app.post("/fonts/catalog/{font_id}", dependencies=auth)
    def font_catalog_install(font_id: str) -> dict:
        from sx_engine.typography import catalog
        try:
            return catalog.install(font_id)
        except KeyError:
            raise HTTPException(404, "Not in the font list")
        except ValueError as e:
            raise HTTPException(422, str(e))
        except OSError as e:  # no internet, GitHub unreachable, disk full
            raise HTTPException(502, f"Download failed: {getattr(e, 'reason', None) or e}")

    @app.delete("/fonts/catalog/{font_id}", dependencies=auth)
    def font_catalog_remove(font_id: str) -> dict:
        from sx_engine.typography import catalog
        try:
            return catalog.remove(font_id)
        except KeyError:
            raise HTTPException(404, "Not in the font list")

    @app.get("/fonts/backup", dependencies=auth)
    def font_backup_status() -> dict:
        from sx_engine.typography import catalog
        return catalog.backup_status()

    @app.post("/fonts/backup/restore", dependencies=auth)
    def font_backup_restore() -> dict:
        from sx_engine.typography import catalog
        try:
            return catalog.restore_backup()
        except ValueError as e:
            raise HTTPException(422, str(e))

    @app.post("/fonts/backup", dependencies=auth)
    def font_backup_make() -> dict:
        from sx_engine.typography import catalog
        try:
            return catalog.make_backup()
        except (ValueError, OSError) as e:
            raise HTTPException(422, str(e))

    @app.post("/fonts/upload", dependencies=auth)
    async def font_upload(request: Request, name: str = Query(..., max_length=200)) -> dict:
        from sx_engine.typography import catalog
        data = await request.body()
        try:
            return catalog.add_user_font(name, data)
        except ValueError as e:
            raise HTTPException(422, str(e))

    @app.get("/fonts/{font_id}/file", dependencies=auth)
    def font_file(font_id: str) -> FileResponse:
        # Only files the scanner found can be served — never an arbitrary path.
        f = fonts.get(font_id)
        if f is None or not f.valid:
            raise HTTPException(404, "Font not found")
        return FileResponse(f.path, media_type="font/ttf")

    @app.get("/typography/samples", dependencies=auth)
    def typography_samples() -> dict:
        return {"sentences": samples.SENTENCES, "features": [{"label": l, "text": t} for l, t in samples.FEATURES]}

    @app.post("/typography/render", dependencies=auth)
    def typography_render(body: RenderRequest) -> Response:
        if fonts.get(body.font_id) is None:
            raise HTTPException(404, "Font not found")
        try:
            png, stats = render.render_png(body.text, body.font_id, render.TextStyle(**body.model_dump(exclude={"text", "font_id"})))
        except ValueError as e:
            raise HTTPException(422, str(e))
        return Response(png, media_type="image/png", headers={
            "X-SX-Render-Stats": json.dumps({k: stats[k] for k in ("notdef", "glyphs", "lines", "fonts_used", "size")})})

    @app.post("/typography/check", dependencies=auth)
    def typography_check(body: CheckRequest) -> dict:
        """Shapes each text and reports missing glyphs and fallback use — no image."""
        f = fonts.get(body.font_id)
        if f is None:
            raise HTTPException(404, "Font not found")
        loaded = shaping.load(f.id, 48.0, None)
        out = []
        for t in body.texts:
            gl = shaping.shape(t, loaded)
            used = sorted({g.font.info.family for g in gl})
            out.append({"text": t, "glyphs": len(gl), "notdef": sum(g.gid == 0 for g in gl),
                        "fonts_used": used, "fallback": any(u != f.family for u in used)})
        return {"font": f.family, "results": out}

    # ---------------- Assets / media (Phase 6) ----------------
    @app.post("/assets/import", dependencies=auth)
    def import_assets(body: ImportRequest) -> dict:
        try:
            return library.start_import(body.paths, body.project_id).to_dict()
        except KeyError:
            raise HTTPException(404, "Project not found")

    @app.get("/assets", dependencies=auth)
    def list_assets(project_id: str | None = None, kind: Literal["video", "audio", "image"] | None = None,
                    q: str | None = Query(None, max_length=200)) -> list[dict]:
        return [_with_urls(a) for a in library.list_assets(project_id, kind, q)]

    @app.post("/assets/relink-search", dependencies=auth)
    def relink_search(body: SearchRequest) -> dict:
        try:
            return library.start_search(body.folder).to_dict()
        except FileNotFoundError:
            raise HTTPException(404, "Folder not found")

    @app.get("/assets/{asset_id}", dependencies=auth)
    def get_asset(asset_id: str) -> dict:
        a = library.get(asset_id)
        if a is None:
            raise HTTPException(404, "Asset not found")
        return _with_urls(a)

    @app.patch("/assets/{asset_id}", dependencies=auth)
    def patch_asset(asset_id: str, body: AssetPatch) -> dict:
        try:
            return _with_urls(library.update(asset_id, body.project_id))
        except KeyError:
            raise HTTPException(404, "Asset or project not found")

    @app.delete("/assets/{asset_id}", dependencies=auth, status_code=204, response_class=Response)
    def delete_asset(asset_id: str) -> Response:
        try:
            library.remove(asset_id)
        except KeyError:
            raise HTTPException(404, "Asset not found")
        return Response(status_code=204)

    @app.post("/assets/{asset_id}/relink", dependencies=auth)
    def relink_asset(asset_id: str, body: RelinkRequest) -> dict:
        try:
            return _with_urls(library.relink(asset_id, body.path, body.force))
        except KeyError:
            raise HTTPException(404, "Asset not found")
        except FileNotFoundError:
            raise HTTPException(404, "File not found")
        except library.RelinkMismatch as e:
            raise HTTPException(409, str(e))
        except media_ff.FFmpegError as e:
            raise HTTPException(422, str(e))

    @app.get("/assets/{asset_id}/waveform", dependencies=auth)
    def asset_waveform(asset_id: str) -> dict:
        w = library.waveform(asset_id)
        if w is None:
            raise HTTPException(404, "No waveform for this asset")
        return w

    @app.post("/assets/{asset_id}/silence", dependencies=auth)
    def asset_silence(asset_id: str, body: SilenceRequest) -> dict:
        try:
            return library.detect_silence(asset_id, body.noise_db, body.min_silence)
        except KeyError:
            raise HTTPException(404, "Asset not found")
        except FileNotFoundError as e:
            raise HTTPException(409, str(e))
        except media_ff.FFmpegError as e:
            raise HTTPException(422, str(e))

    @app.post("/assets/{asset_id}/proxy", dependencies=auth)
    def asset_proxy(asset_id: str) -> dict:
        try:
            rec = _recommendation()
            return library.start_proxy(asset_id, rec["encoding"], rec["decoding"]["hardware"]).to_dict()
        except KeyError:
            raise HTTPException(404, "Asset not found")
        except (FileNotFoundError, ValueError) as e:
            raise HTTPException(409, str(e))

    @app.get("/media/{asset_id}/{variant}")
    def media_file(asset_id: str, variant: Literal["thumb", "strip", "proxy", "original"],
                   exp: int = Query(...), sig: str = Query(..., max_length=64)) -> FileResponse:
        """No token header here (img/video tags can't send it): access needs a valid signed link instead."""
        if not library.check_sig(asset_id, variant, exp, sig):
            raise HTTPException(403, "Link expired or invalid")
        try:
            f = library.file_for(asset_id, variant)
        except KeyError:
            f = None
        if f is None:
            raise HTTPException(404, "Not available")
        return FileResponse(f, headers={"Cache-Control": "private, max-age=3600"})

    # ---------------- Captions / SRT (Phase 7) ----------------
    def _cap_errors(fn):
        try:
            return fn()
        except KeyError:
            raise HTTPException(404, "Not found")
        except FileNotFoundError as e:
            raise HTTPException(409, str(e))
        except cap_cues.CueError as e:
            raise HTTPException(422, str(e))
        except (ValueError, RuntimeError) as e:
            raise HTTPException(422 if isinstance(e, ValueError) else 409, str(e))
        except media_ff.FFmpegError as e:
            raise HTTPException(422, str(e))

    @app.get("/captions", dependencies=auth)
    def list_captions(asset_id: str | None = None) -> list[dict]:
        return captions.list_tracks(asset_id)

    @app.post("/captions/auto", dependencies=auth)
    def captions_auto(body: CaptionAuto) -> dict:
        return _cap_errors(lambda: captions.start_auto(body.asset_id, _recommendation(), body.language, body.model_id,
                                                       body.max_chars, body.fast).to_dict())

    @app.get("/captions-ai", dependencies=auth)
    def captions_ai_status() -> dict:
        from sx_engine.captions import aifix
        return {"available": bool(aifix.available())}

    @app.post("/captions/{track_id}/ai-fix", dependencies=auth)
    def captions_ai_fix(track_id: str, body: CaptionAiFix) -> dict:
        return _cap_errors(lambda: captions.start_ai_fix(track_id, _recommendation(), body.lines).to_dict())

    @app.post("/captions/import", dependencies=auth)
    def captions_import(body: CaptionImport) -> dict:
        return _cap_errors(lambda: captions.import_srt(body.asset_id, body.text, body.name))

    @app.get("/captions-spelling", dependencies=auth)
    def spelling_list() -> dict:
        from sx_engine.captions import spelling
        return {"fixes": spelling.user_fixes.all(), "builtin": len(spelling.STEMS)}

    @app.post("/captions-spelling", dependencies=auth)
    def spelling_add(body: SpellingFix) -> dict:
        from sx_engine.captions import spelling
        return {"fixes": _cap_errors(lambda: spelling.user_fixes.add(body.wrong, body.right))}

    @app.delete("/captions-spelling/{wrong}", dependencies=auth)
    def spelling_remove(wrong: str) -> dict:
        from sx_engine.captions import spelling
        return {"fixes": spelling.user_fixes.remove(wrong)}

    @app.post("/captions/{track_id}/fix-spelling", dependencies=auth)
    def fix_spelling(track_id: str, apply: bool = False) -> dict:
        return _cap_errors(lambda: captions.fix_spelling(track_id, apply))

    @app.post("/captions/blank", dependencies=auth)
    def captions_blank(body: CaptionBlank) -> dict:
        return _cap_errors(lambda: captions.blank(body.asset_id))

    @app.post("/captions/render-cue", dependencies=auth)
    def render_cue(body: CueRender) -> Response:
        """The caption exactly as the export draws it, for a frame of width x height (the player size)."""
        from sx_engine.captions import burn as cburn

        def go():
            st = cburn.CaptionStyle.from_dict(body.style)
            kw = {}
            if body.t is not None and body.start is not None and body.end is not None and body.end > body.start:
                kw = cburn.state_at({"text": body.text, "start": body.start, "end": body.end, "words": body.words}, st, body.t)
            img, pos = cburn.render_cue(body.text, st, body.width, body.height, **kw)
            buf = io.BytesIO()
            img.save(buf, "PNG", compress_level=1)
            return buf.getvalue(), pos
        png, pos = _cap_errors(go)
        return Response(png, media_type="image/png", headers={"X-SX-Cue-Pos": json.dumps(pos), "Cache-Control": "no-store"})

    @app.get("/captions/{track_id}", dependencies=auth)
    def get_captions(track_id: str) -> dict:
        return _cap_errors(lambda: captions.get(track_id))

    @app.put("/captions/{track_id}", dependencies=auth)
    def put_captions(track_id: str, body: CaptionPatch) -> dict:
        cues = [c.model_dump() for c in body.cues] if body.cues is not None else None
        return _cap_errors(lambda: captions.update(track_id, cues=cues, style=body.style, name=body.name, layers=body.layers))


    @app.delete("/captions/{track_id}", dependencies=auth, status_code=204, response_class=Response)
    def delete_captions(track_id: str) -> Response:
        _cap_errors(lambda: captions.remove(track_id))
        return Response(status_code=204)

    @app.get("/settings/storage", dependencies=auth)
    def get_storage() -> dict:
        s = user_settings.load()
        return {"picked": {k: s.get(k) for k in user_settings.FOLDER_KEYS},
                "effective": {"output_dir": str(settings.exports_dir), "models_dir": str(settings.models_dir),
                              "cache_dir": str(settings.cache_dir), "data_dir": str(settings.data_dir)}}

    @app.put("/settings/storage", dependencies=auth)
    def put_storage(body: dict) -> dict:
        patch = {}
        for k in user_settings.FOLDER_KEYS:
            if k in body:
                v = body[k]
                if v in (None, ""):
                    patch[k] = None
                elif isinstance(v, str) and len(v) < 500:
                    try:
                        patch[k] = user_settings.check_folder(v)
                    except ValueError as e:
                        raise HTTPException(400, str(e)) from e
                else:
                    raise HTTPException(400, f"{k}: not a folder path")
        user_settings.save(patch)
        return get_storage()

    @app.post("/captions/{track_id}/transparent", dependencies=auth)
    def transparent_captions(track_id: str, folder: str | None = None, xml: bool = False) -> dict:
        return _cap_errors(lambda: captions.start_transparent(track_id, folder, xml).to_dict())

    @app.get("/captions/{track_id}/export", dependencies=auth)
    def export_captions(track_id: str, format: Literal["srt", "vtt", "json", "txt", "ass", "csv"] = "srt") -> Response:
        body, filename = _cap_errors(lambda: captions.export_text(track_id, format))
        from urllib.parse import quote
        return Response(body.encode("utf-8"), media_type={"srt": "application/x-subrip", "vtt": "text/vtt", "json": "application/json", "txt": "text/plain", "ass": "text/plain", "csv": "text/csv"}[format],
                        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"})

    @app.post("/captions/{track_id}/save", dependencies=auth)
    def save_captions(track_id: str, format: Literal["srt", "vtt", "json", "txt", "ass", "csv"] = "srt", folder: str | None = None) -> dict:
        return {"path": _cap_errors(lambda: captions.save_text(track_id, format, folder))}

    @app.post("/captions/{track_id}/audio", dependencies=auth)
    def save_caption_audio(track_id: str, format: Literal["mp3", "wav", "m4a"] = "mp3", folder: str | None = None) -> dict:
        return {"path": _cap_errors(lambda: captions.save_audio(track_id, format, folder))}

    @app.post("/captions/{track_id}/preview", dependencies=auth)
    def preview_captions(track_id: str, body: CaptionPreview) -> Response:
        jpg = _cap_errors(lambda: captions.preview(track_id, body.t, body.text, body.style, body.width))
        return Response(jpg, media_type="image/jpeg", headers={"Cache-Control": "no-store"})

    @app.post("/captions/{track_id}/burn", dependencies=auth)
    def burn_captions(track_id: str, folder: str | None = None) -> dict:
        rec = _recommendation()
        return _cap_errors(lambda: captions.start_burn(track_id, rec["encoding"], rec["decoding"]["hardware"], folder).to_dict())

    # ---------------- Silence & Cut (Phase 7) ----------------
    @app.post("/edit/silence/detect", dependencies=auth)
    def silence_detect(body: SilenceDetect) -> dict:
        def go():
            p, info, _ = captions._source(body.asset_id)
            if not info.get("has_audio"):
                raise ValueError("This file has no audio.")
            return silence_cut.detect(p, info, body.noise_db, body.min_silence, body.padding, body.min_cut)
        return _cap_errors(go)

    @app.post("/edit/silence/render", dependencies=auth)
    def silence_render(body: SilenceRender) -> dict:
        rec = _recommendation()

        def go():
            p, info, a = captions._source(body.asset_id)
            if info.get("kind") not in ("video", "audio"):
                raise ValueError("Only video or audio can be cut.")
            cuts = silence_cut.validate_cuts(body.cuts, float(info["duration"]))
            ext = ".mp4" if info["kind"] == "video" else ".m4a"
            out = captions.unique_path(settings.exports_dir, f"{Path(a.name or a.path).stem} - silence cut", ext)

            def run(job):
                return silence_cut.render(p, info, cuts, out, rec["encoding"], hw_decode=rec["decoding"]["hardware"],
                                          on_progress=lambda x, m: job.update(x, m), cancelled=lambda: job.cancelled)
            return jobs.submit("silence-cut", f"Cut silences from {p.name}", run, target=f"cut:{body.asset_id}").to_dict()
        return _cap_errors(go)

    @app.get("/captions-animations", dependencies=auth)
    def caption_animations() -> dict:
        from sx_engine.captions import burn as cburn
        return cburn.ANIMATIONS

    # ---------------- Motion Graphics (Phase 7) ----------------
    @app.get("/motion/kinds", dependencies=auth)
    def motion_kinds() -> dict:
        return {"kinds": motion_gfx.KINDS, "default": motion_gfx.to_dict(motion_gfx.Graphic.from_dict({}))}

    @app.post("/motion/preview", dependencies=auth)
    def motion_preview(body: MotionPreview) -> Response:
        def go():
            return motion_gfx.preview_png(motion_gfx.Graphic.from_dict(body.graphic), body.t, body.width, body.height)
        png, missing = _cap_errors(go)
        return Response(png, media_type="image/png", headers={"X-SX-Missing": str(missing), "Cache-Control": "no-store"})

    @app.post("/motion/export", dependencies=auth)
    def motion_export(body: MotionExport) -> dict:
        def go():
            g = motion_gfx.Graphic.from_dict(body.graphic)
            ext = ".mov" if body.format == "prores" else ".webm"
            name = "".join(ch for ch in g.title if ch.isalnum() or ch in " -_")[:40].strip() or "graphic"
            out = captions.unique_path(settings.exports_dir, f"{name} - {motion_gfx.KINDS[g.kind].lower()}", ext)
            W, H = body.width // 2 * 2, body.height // 2 * 2

            def run(job):
                return motion_gfx.export_alpha(g, W, H, body.fps, body.format, out,
                                               on_progress=lambda x, m: job.update(x, m), cancelled=lambda: job.cancelled)
            return jobs.submit("motion-export", f"Export {motion_gfx.KINDS[g.kind]}", run, target=f"motion:{out.name}").to_dict()
        return _cap_errors(go)

    # ---------------- Motion Graphics Studio (layers + keyframes) ----------------
    @app.get("/mg/catalog", dependencies=auth)
    def mg_catalog() -> dict:
        return _cap_errors(lambda: {"categories": [{"id": c, "name": n, "phase": ph} for c, n, ph in mg_presets.CATEGORIES],
                                    "presets": mg_presets.builtin() + mg_presets.custom()})

    @app.post("/mg/generate", dependencies=auth)
    def mg_generate(body: MgGenerate) -> dict:
        """A sentence -> a ready composition (the local AI picks a preset and writes its texts)."""
        from sx_engine.motion import generate as mg_generate_mod
        try:
            return mg_generate_mod.generate(body.prompt, body.preset)
        except RuntimeError as e:
            raise HTTPException(409, str(e)) from e
        except ValueError as e:
            raise HTTPException(400, str(e)) from e

    @app.post("/mg/presets", dependencies=auth)
    def mg_save_preset(body: MgPreset) -> dict:
        return _cap_errors(lambda: mg_presets.save_custom(body.name, body.category, body.comp, body.fields))

    @app.delete("/mg/presets/{pid}", dependencies=auth)
    def mg_delete_preset(pid: str) -> dict:
        _cap_errors(lambda: mg_presets.delete_custom(pid))
        return {"ok": True}

    @app.get("/mg/comps", dependencies=auth)
    def mg_comps() -> list[dict]:
        return mg_presets.list_comps()

    @app.get("/mg/comps/{cid}", dependencies=auth)
    def mg_comp(cid: str) -> dict:
        return _cap_errors(lambda: {"id": cid, "comp": mg_presets.get_comp(cid)})

    @app.post("/mg/comps", dependencies=auth)
    def mg_new_comp(body: MgComp) -> dict:
        return _cap_errors(lambda: mg_presets.save_comp(body.comp))

    @app.put("/mg/comps/{cid}", dependencies=auth)
    def mg_put_comp(cid: str, body: MgComp) -> dict:
        return _cap_errors(lambda: mg_presets.save_comp(body.comp, cid))

    @app.delete("/mg/comps/{cid}", dependencies=auth)
    def mg_delete_comp(cid: str) -> dict:
        _cap_errors(lambda: mg_presets.delete_comp(cid))
        return {"ok": True}

    @app.post("/mg/clean", dependencies=auth)
    def mg_clean(body: MgComp) -> dict:
        """Checks an imported file; an old Motion Graphics template (a form, not layers) becomes a composition."""
        def go():
            d = body.comp
            if "layers" not in d and "kind" in d:
                return mg_presets.from_graphic(d)
            return mg_comp_mod.clean(d.get("comp") if isinstance(d.get("comp"), dict) else d)
        return _cap_errors(go)

    @app.post("/mg/layer-image", dependencies=auth)
    def mg_layer_image(body: MgLayerImage) -> Response:
        png, k, missing = _cap_errors(lambda: mg_comp_mod.layer_png(mg_comp_mod.clean(body.comp), body.layer_id, body.color))
        return Response(png, media_type="image/png", headers={"X-SX-Scale": str(k), "X-SX-Missing": str(missing),
                                                              "Cache-Control": "no-store"})

    @app.post("/mg/text-units", dependencies=auth)
    def mg_text_units(body: MgLayerImage) -> dict:
        return _cap_errors(lambda: mg_comp_mod.units_json(mg_comp_mod.clean(body.comp), body.layer_id))

    @app.post("/mg/frame", dependencies=auth)
    def mg_frame(body: MgFrame) -> Response:
        png, missing = _cap_errors(lambda: mg_comp_mod.frame_png(mg_comp_mod.clean(body.comp), body.t, body.width))
        return Response(png, media_type="image/png", headers={"X-SX-Missing": str(missing), "Cache-Control": "no-store"})

    @app.post("/mg/export", dependencies=auth)
    def mg_export(body: MgExport) -> dict:
        rec = _recommendation()

        def go():
            c = mg_comp_mod.clean(body.comp)
            video = None
            if body.format == "mp4" and body.asset_id:
                p, info, a = captions._source(body.asset_id)
                if info.get("kind") != "video":
                    raise ValueError("Motion graphics can only be placed on a video.")
                video = (p, info, body.at)
            name = "".join(ch for ch in c["name"] if ch.isalnum() or ch in " -_")[:50].strip() or "graphic"
            suffix = {"png": " - frames", "json": " - project"}.get(body.format, "")
            out = captions.unique_path(settings.exports_dir, name + suffix, mg_comp_mod.FORMATS[body.format])

            def run(job):
                return mg_comp_mod.export(c, body.format, out, video=video, encoding=rec["encoding"],
                                          on_progress=lambda x, m: job.update(x, m), cancelled=lambda: job.cancelled)
            return jobs.submit("mg-export", f"Export {c['name']}", run, target=f"mg:{out.name}").to_dict()
        return _cap_errors(go)

    @app.post("/mg/track", dependencies=auth)
    def mg_track(body: MgTrack) -> dict:
        def go():
            from sx_engine.motion import track as mg_track_mod
            c = mg_comp_mod.clean(body.comp)

            def run(job):
                return mg_track_mod.track(c, body.layer_id, body.t, body.x, body.y, box=body.box,
                                          on_progress=lambda x: job.update(x, "Tracking…"), cancelled=lambda: job.cancelled)
            return jobs.submit("mg-track", "Motion tracking", run, target=f"mg-track:{body.layer_id}").to_dict()
        return _cap_errors(go)

    @app.post("/motion/burn", dependencies=auth)
    def motion_burn(body: MotionBurn) -> dict:
        rec = _recommendation()

        def go():
            g = motion_gfx.Graphic.from_dict(body.graphic)
            p, info, a = captions._source(body.asset_id)
            if info.get("kind") != "video":
                raise ValueError("Motion graphics can only be placed on a video.")
            out = captions.unique_path(settings.exports_dir, f"{Path(a.name or a.path).stem} - {motion_gfx.KINDS[g.kind].lower()}", ".mp4")

            def run(job):
                return motion_gfx.burn(g, p, info, body.at, out, rec["encoding"], hw_decode=rec["decoding"]["hardware"],
                                       on_progress=lambda x, m: job.update(x, m), cancelled=lambda: job.cancelled)
            return jobs.submit("motion-burn", f"{motion_gfx.KINDS[g.kind]} on {p.name}", run, target=f"motionburn:{body.asset_id}").to_dict()
        return _cap_errors(go)

    # ---------------- Templates (Phase 7) ----------------
    @app.get("/templates", dependencies=auth)
    def list_templates(category: str | None = None) -> dict:
        return {"categories": templates.CATEGORIES, "templates": templates.list_all(category)}

    @app.post("/templates", dependencies=auth)
    def create_template(body: TemplateIn) -> dict:
        return _cap_errors(lambda: templates.create(body.name, body.category, body.data))

    @app.delete("/templates/{tid}", dependencies=auth)
    def delete_template(tid: str) -> dict:
        _cap_errors(lambda: templates.remove(tid))
        return {"ok": True}

    @app.get("/templates/{tid}/preview", dependencies=auth)
    def template_preview(tid: str, width: int = Query(480, ge=120, le=1280)) -> Response:
        return Response(_cap_errors(lambda: templates.preview(tid, width)), media_type="image/jpeg",
                        headers={"Cache-Control": "max-age=300"})

    # ---------------- Auto Cut (Phase 7) ----------------
    @app.post("/edit/autocut/analyze", dependencies=auth)
    def autocut_analyze(body: AutoCutAnalyze) -> dict:
        rec = _recommendation()

        def go():
            p, info, a, mid, get = captions.transcriber(body.asset_id, rec, body.language, body.model_id)

            def run(job):
                r = get(job)
                job.update(0.97, "Finding pauses and retakes…")
                sil = media_derive.silence(p, info, body.noise_db, body.min_silence)["silences"] if body.pauses else []
                plan = auto_cut.build_plan(r["segments"], sil, float(info["duration"]), padding=body.padding,
                                           use_pauses=body.pauses, use_retakes=body.retakes, use_fillers=body.fillers,
                                           use_stutters=body.stutters)
                return {**plan, "model_id": mid, "transcript_reused": bool(r.get("reused"))}
            return jobs.submit("auto-cut", f"Auto Cut plan for {p.name}", run, target=f"autocut:{body.asset_id}").to_dict()
        return _cap_errors(go)

    @app.post("/edit/autocut/xml", dependencies=auth)
    def autocut_xml(body: AutoCutXml) -> dict:
        def go():
            p, info, a = captions._source(body.asset_id)
            if info.get("kind") not in ("video", "audio"):
                raise ValueError("Only video or audio can be cut.")
            dur = float(info["duration"])
            keeps = silence_cut.keeps_from_cuts(silence_cut.validate_cuts(body.cuts, dur), dur)
            stem = f"{Path(a.name or a.path).stem} - auto cut"
            out = captions.unique_path(settings.exports_dir, stem, ".xml")
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(auto_cut.premiere_xml(p, info, keeps, stem), encoding="utf-8")
            return {"output": str(out), "pieces": len(keeps)}
        return _cap_errors(go)

    # ---------------- Silence & Cut v2 + Auto Cut v2: shared SX Analysis Engine and EDL ----------------
    def _cut_src(asset_id: str):
        p, info, a = captions._source(asset_id)
        if info.get("kind") not in ("video", "audio"):
            raise ValueError("Only video or audio can be cut.")
        if not info.get("has_audio"):
            raise ValueError("This file has no audio.")
        return p, {**info, "fingerprint": a.fingerprint}, a, cache_of(asset_id) / "analysis"

    @app.post("/edit/v2/silence/analyze", dependencies=auth)
    def cut_silence_analyze(body: CutAnalyze) -> dict:
        rec = _recommendation()

        def go():
            p, info, a, cache = _cut_src(body.asset_id)
            want_words = bool(body.settings.get("fillers"))
            get = captions.transcriber(body.asset_id, rec, body.language, body.model_id)[4] if want_words else None

            def run(job):
                use_vad = bool(body.settings.get("use_vad", True))
                au = cut_analysis.audio_analysis(p, info, cache, use_vad=use_vad, cancelled=lambda: job.cancelled,
                                                 progress=lambda f, m: job.update(f * (0.6 if want_words else 0.95), m))
                words = None
                if get:
                    r = get(captions._Part(job, 0.6, 0.95))
                    words = auto_cut.words_of(r["segments"])
                job.update(0.97, "Listing the regions…")
                edits, report = silence_cut.analyze(au, body.settings, words)
                d = edl.doc("silence", a, info, edits, report.pop("settings"), report=report, speech=au["speech"],
                            markers=[], wave=cut_analysis.peaks(au["levels"]))
                return edl.save(cache, d)
            return jobs.submit("silence-cut", f"Silence & Cut analysis of {p.name}", run,
                               target=f"cut:{body.asset_id}").to_dict()
        return _cap_errors(go)

    @app.post("/edit/v2/autocut/analyze", dependencies=auth)
    def cut_autocut_analyze(body: CutAnalyze) -> dict:
        rec = _recommendation()

        def go():
            p, info, a, cache = _cut_src(body.asset_id)
            _, _, _, mid, get = captions.transcriber(body.asset_id, rec, body.language, body.model_id)

            def run(job):
                au = cut_analysis.audio_analysis(p, info, cache, cancelled=lambda: job.cancelled,
                                                 progress=lambda f, m: job.update(0.2 * f, m))
                vis = cut_analysis.visual(p, info, cache, hw=bool(rec["decoding"]["hardware"]),
                                          cancelled=lambda: job.cancelled, progress=lambda f, m: job.update(0.2 + 0.2 * f, m))
                r = get(captions._Part(job, 0.4, 0.95))
                job.update(0.97, "Reading the transcript for retakes, repeats and mistakes…")
                edits, markers, report = auto_cut.analyze(r["segments"], au, vis, body.mode, body.settings)
                d = edl.doc("autocut", a, info, edits, report.pop("settings"), report={**report, "model_id": mid,
                            "transcript_reused": bool(r.get("reused"))}, speech=au["speech"], markers=markers,
                            wave=cut_analysis.peaks(au["levels"]),
                            transcript=[{"start": s["start"], "end": s["end"], "text": s.get("text", "")} for s in r["segments"]])
                return edl.save(cache, d)
            return jobs.submit("auto-cut", f"Auto Cut analysis of {p.name}", run, target=f"autocut:{body.asset_id}").to_dict()
        return _cap_errors(go)

    @app.get("/edit/v2/edl/{module}/{asset_id}", dependencies=auth)
    def cut_edl_get(module: str, asset_id: str) -> dict:
        def go():
            d = edl.load(cache_of(asset_id) / "analysis", module)
            return d or {}
        return _cap_errors(go)

    @app.put("/edit/v2/edl/{module}/{asset_id}", dependencies=auth)
    def cut_edl_put(module: str, asset_id: str, body: EdlSave) -> dict:
        def go():
            cache = cache_of(asset_id) / "analysis"
            d = edl.load(cache, module)
            if not d:
                raise ValueError("Analyse the file first.")
            d["edits"] = edl.clean(body.edits, float(d["duration"]))
            if body.markers is not None:
                d["markers"] = body.markers
            edl.save(cache, d)
            return {"saved": len(d["edits"])}
        return _cap_errors(go)

    @app.post("/edit/v2/export", dependencies=auth)
    def cut_export(body: CutExport) -> dict:
        rec = _recommendation()

        def go():
            p, info, a, cache = _cut_src(body.asset_id)
            d = edl.load(cache, body.module)
            if not d:
                raise ValueError("Analyse the file first.")
            label = "silence cut" if body.module == "silence" else "auto cut"
            stem = f"{Path(a.name or a.path).stem} - {label}"
            if body.format != "video":
                ext = {"xml": ".xml", "edl": ".edl", "json": ".sxedl.json"}[body.format]
                return edl.export_files(body.format, d, p, info, captions.unique_path(settings.exports_dir, stem, ext))
            dur = float(info["duration"])
            kept = edl.keeps(d["edits"], dur)
            cuts = silence_cut.validate_cuts(edl.removed(d["edits"]), dur)
            z = edl.zooms(d["edits"], kept, body.jump_zoom) if body.jump_zoom > 1.0 and info["kind"] == "video" else None
            out = captions.unique_path(settings.exports_dir, stem, ".mp4" if info["kind"] == "video" else ".m4a")

            def run(job):
                return silence_cut.render(p, info, cuts, out, rec["encoding"], hw_decode=rec["decoding"]["hardware"],
                                          on_progress=lambda x, m: job.update(x, m), cancelled=lambda: job.cancelled,
                                          fade=body.fade_ms / 1000, crossfade=body.crossfade, zooms=z)
            return jobs.submit("silence-cut" if body.module == "silence" else "auto-cut", f"Render {stem}", run,
                               target=f"cut:{body.asset_id}").to_dict()
        return _cap_errors(go)

    # ---------------- Audio Studio (Phase 7) ----------------
    def _audio_src(asset_id: str):
        p, info, a = captions._source(asset_id)
        if not info.get("has_audio"):
            raise ValueError("This file has no audio.")
        return p, info, a, audio_clean.Analyzer(cache_of(asset_id) / "audio")

    @app.get("/audio/presets", dependencies=auth)
    def audio_presets() -> dict:
        return {"default": audio_clean.asdict(audio_clean.AudioSettings()),
                "presets": {k: audio_clean.asdict(audio_clean.AudioSettings.from_dict(v)) for k, v in audio_clean.PRESETS.items()}}

    @app.post("/audio/measure", dependencies=auth)
    def audio_measure(body: AudioJob) -> dict:
        def go():
            p, info, _, an = _audio_src(body.asset_id)
            s = audio_clean.AudioSettings.from_dict(body.settings)
            return {"original": an.original(p), "processed": an.processed(p, s), "target": s.target_lufs}
        return _cap_errors(go)

    @app.post("/audio/preview", dependencies=auth)
    def audio_preview(body: AudioPreview) -> Response:
        def go():
            p, info, _, an = _audio_src(body.asset_id)
            s = audio_clean.AudioSettings.from_dict(body.settings)
            start = min(body.start, max(0.0, float(info["duration"]) - 1))
            return audio_clean.preview(p, s, an, start, body.duration, body.bypass)
        return Response(_cap_errors(go), media_type="audio/wav")

    @app.post("/audio/render", dependencies=auth)
    def audio_render(body: AudioJob) -> dict:
        def go():
            p, info, a, an = _audio_src(body.asset_id)
            s = audio_clean.AudioSettings.from_dict(body.settings)
            ext = ".mp4" if info["kind"] == "video" else ".m4a"
            out = captions.unique_path(settings.exports_dir, f"{Path(a.name or a.path).stem} - clean audio", ext)

            def run(job):
                return audio_clean.render(p, info, s, an, out, on_progress=lambda x, m: job.update(x, m),
                                          cancelled=lambda: job.cancelled)
            return jobs.submit("audio-clean", f"Clean audio of {p.name}", run, target=f"audio:{body.asset_id}").to_dict()
        return _cap_errors(go)

    # ---------------- Shared SX Audio Engine (Audio Studio + Voice Studio) ----------------
    from sx_engine.audio import api as audio_api
    audio_api.mount(app, auth, _cap_errors)
    from sx_engine.voice import api as voice_api
    voice_api.mount(app, auth, _cap_errors)
    from sx_engine.typography import library as font_library
    font_library.mount(app, auth, _cap_errors)

    # ---------------- Jobs ----------------
    @app.get("/jobs", dependencies=auth)
    def list_jobs() -> list[dict]:
        return [j.to_dict() for j in jobs.list()]

    @app.get("/jobs/{job_id}", dependencies=auth)
    def get_job(job_id: str) -> dict:
        j = jobs.get(job_id)
        if j is None:
            raise HTTPException(404, "Job not found")
        return j.to_dict()

    @app.post("/jobs/{job_id}/cancel", dependencies=auth)
    def cancel_job(job_id: str) -> dict:
        if not jobs.cancel(job_id):
            raise HTTPException(409, "Job is not running")
        return {"cancelled": True}

    # ---------------- AI Model Manager (Phase 5) ----------------
    @app.get("/models", dependencies=auth)
    def list_models() -> dict:
        info = detect.system_info()
        root = settings.models_dir
        root.mkdir(parents=True, exist_ok=True)
        import shutil as _sh
        rec = _recommendation()
        return {"models": models.list_models(info), "folder": str(root), "free_bytes": _sh.disk_usage(root).free,
                "recommended": {"asr": f"whisper-{rec['transcription']['model']}", "llm": rec["llm"]["model_id"],
                                "runtime": models.best_runtime(info)},
                "recommendation": {"transcription": rec["transcription"], "llm": rec["llm"]}}

    @app.post("/models/{model_id}/install", dependencies=auth)
    def install_model(model_id: str) -> dict:
        try:
            return models.start_install(model_id).to_dict()
        except KeyError:
            raise HTTPException(404, "Unknown model")

    @app.post("/models/{model_id}/verify", dependencies=auth)
    def verify_model(model_id: str) -> dict:
        try:
            return models.start_verify(model_id).to_dict()
        except KeyError:
            raise HTTPException(404, "Unknown model")

    @app.delete("/models/{model_id}", dependencies=auth, status_code=204, response_class=Response)
    def remove_model(model_id: str) -> Response:
        s = models.spec(model_id)
        if s and (llm.model_id == model_id or (s["kind"] == "runtime" and llm.backend == "llama.cpp")):
            llm.stop()  # never delete files a running AI server is using
        if (asr.loaded() or {}).get("model_id") == model_id:
            asr.unload()
        try:
            models.remove(model_id)
        except KeyError:
            raise HTTPException(404, "Unknown model")
        except RuntimeError as e:
            raise HTTPException(409, str(e))
        return Response(status_code=204)

    # ---------------- Speech to text ----------------
    @app.post("/asr/transcribe", dependencies=auth)
    def transcribe(body: TranscribeRequest) -> dict:
        try:
            return asr.start_transcribe(body.path, _recommendation(), body.model_id, body.language).to_dict()
        except FileNotFoundError as e:
            raise HTTPException(404, str(e))
        except (RuntimeError, ValueError) as e:
            raise HTTPException(409, str(e))

    # ---------------- Local LLM ----------------
    @app.get("/llm/status", dependencies=auth)
    def llm_status() -> dict:
        return llm.status()

    @app.post("/llm/start", dependencies=auth)
    def llm_start(body: LLMStart) -> dict:
        if body.model_id and models.spec(body.model_id) is None:
            raise HTTPException(404, "Unknown model")
        try:
            return _start_llm(body.model_id)
        except (RuntimeError, ValueError) as e:
            raise HTTPException(409, str(e))

    @app.post("/llm/stop", dependencies=auth)
    def llm_stop() -> dict:
        llm.stop()
        return llm.status()

    @app.post("/ai/chat", dependencies=auth)
    def ai_chat(body: ChatRequest) -> dict:
        if llm.status()["state"] != "running":
            raise HTTPException(409, "No AI model is running. Start one in the AI Model Manager.")
        try:
            return assistant.chat([m.model_dump() for m in body.messages])
        except RuntimeError as e:
            raise HTTPException(502, str(e))

    @app.get("/ai/tools", dependencies=auth)
    def ai_tool_list() -> list[dict]:
        return ai_tools.describe()

    @app.post("/ai/tools/run", dependencies=auth)
    def ai_tool_run(body: ToolRun) -> dict:
        """Runs a tool the user confirmed in the app. Validated again here."""
        try:
            return {"result": ai_tools.run(body.name, body.arguments)}
        except ai_tools.ToolCallError as e:
            raise HTTPException(422, str(e))

    @app.get("/ai/status", dependencies=auth)
    def ai_status() -> dict:
        return ai_providers.status(llm.status(), asr.loaded(),
                                   [m["id"] for m in models.catalog() if models.is_installed(m["id"])])

    @app.get("/dashboard/summary", dependencies=auth)
    def dashboard_summary() -> dict:
        return service.summary()

    @app.get("/activity", dependencies=auth)
    def activity(days: int = Query(30, ge=1, le=366)) -> list[dict]:
        return service.activity_by_day(days)

    @app.get("/activity/minutes", dependencies=auth)
    def activity_minutes(since: int = Query(..., ge=0)) -> list[int]:
        return service.activity_minutes(since)

    @app.get("/projects", dependencies=auth)
    def projects(limit: int | None = Query(None, ge=1, le=500)) -> list[dict]:
        return service.list_projects(limit)

    @app.post("/projects", dependencies=auth, status_code=201)
    def create_project(body: ProjectCreate) -> dict:
        return service.create_project(body.name, body.type)

    @app.patch("/projects/{pid}", dependencies=auth)
    def update_project(pid: str, body: ProjectUpdate) -> dict:
        p = service.update_project(pid, body.name, body.status)
        if p is None:
            raise HTTPException(404, "Project not found")
        return p

    @app.delete("/projects/{pid}", dependencies=auth, status_code=204, response_class=Response)
    def delete_project(pid: str) -> Response:
        if not service.delete_project(pid):
            raise HTTPException(404, "Project not found")
        return Response(status_code=204)

    return app
