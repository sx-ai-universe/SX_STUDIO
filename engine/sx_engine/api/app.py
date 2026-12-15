"""SX Engine HTTP API. Bound to 127.0.0.1; every route except /health needs the X-SX-Token header."""
from __future__ import annotations

import asyncio
import hmac
import logging
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from sx_engine import __version__
from sx_engine.ai import providers as ai_providers
from sx_engine.core import user_settings
from sx_engine.core.config import settings, setup_logging
from sx_engine.gpu import detect, recommend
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
