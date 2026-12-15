"""SX Engine HTTP API. Bound to 127.0.0.1; every route except /health needs the X-SX-Token header."""
from __future__ import annotations

import asyncio
import hmac
import json
import logging
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from sx_engine import __version__
from sx_engine.ai import providers as ai_providers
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
    performance_mode: Literal["performance", "balanced", "quality", "cpu"] | None = None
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
    log.info("SX Engine %s listening on 127.0.0.1:%s, data in %s", __version__, settings.port, settings.data_dir)
    yield


def create_app() -> FastAPI:
    setup_logging()
    init_db()
    app = FastAPI(title="SX Engine", version=__version__, lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.allowed_origins),
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["X-SX-Token", "Content-Type"],
        expose_headers=["X-SX-Render-Stats"],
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

    @app.get("/ai/status", dependencies=auth)
    def ai_status() -> dict:
        return ai_providers.status()

    @app.get("/dashboard/summary", dependencies=auth)
    def dashboard_summary() -> dict:
        return service.summary()

    @app.get("/activity", dependencies=auth)
    def activity(days: int = Query(30, ge=1, le=366)) -> list[dict]:
        return service.activity_by_day(days)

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
