"""Tools the AI is allowed to call — and nothing else.

Every call the model proposes is validated here (tool name must exist, arguments must match the
schema exactly; extra fields are rejected). Tools that change something need the user's confirmation
in the app before they run.
"""
from __future__ import annotations

from typing import Any, Callable, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from sx_engine.core import user_settings
from sx_engine.gpu import detect
from sx_engine.projects import service

PAGES = Literal["dashboard", "projects", "settings", "typography", "font-manager", "ai-models", "download-library",
                "caption-studio", "srt-editor", "silence-cut", "auto-cut", "text-animation", "motion-graphics",
                "audio-studio", "voice-studio", "sound-effects", "templates", "assets", "help"]


class _Args(BaseModel):
    model_config = ConfigDict(extra="forbid")


class NoArgs(_Args):
    pass


class CreateProjectArgs(_Args):
    name: str = Field(min_length=1, max_length=120)
    type: Literal["video_editing", "captions", "motion_graphics", "auto_cut", "audio"] = "video_editing"


class OpenPageArgs(_Args):
    page: PAGES


class SetModeArgs(_Args):
    mode: Literal["performance", "balanced", "quality", "power_saving", "cpu"]


def _system_status(_: NoArgs) -> dict:
    info = detect.system_info()
    g = (info.get("gpus") or [{}])[0]
    return {"cpu": info.get("cpu", {}).get("name"), "ram_gb": info.get("ram_total_gb"), "gpu": g.get("name"),
            "vram_gb": round(g.get("vram_total_mb", 0) / 1024, 1) if g else None,
            "performance_mode": user_settings.load()["performance_mode"]}


def _list_projects(_: NoArgs) -> dict:
    return {"projects": [{"name": p["name"], "type": p["type_label"], "status": p["status"]}
                         for p in service.list_projects(limit=20)]}


def _create_project(a: CreateProjectArgs) -> dict:
    p = service.create_project(a.name, a.type)
    return {"created": p["name"], "id": p["id"]}


def _open_page(a: OpenPageArgs) -> dict:
    return {"ui_action": {"navigate": a.page}}


def _set_mode(a: SetModeArgs) -> dict:
    user_settings.save({"performance_mode": a.mode})
    return {"performance_mode": a.mode}


class Tool:
    def __init__(self, name: str, description: str, args: type[_Args], fn: Callable[[Any], dict], confirm: bool):
        self.name, self.description, self.args, self.fn, self.confirm = name, description, args, fn, confirm


TOOLS: dict[str, Tool] = {t.name: t for t in [
    Tool("system_status", "Show this PC's CPU, RAM, GPU and the current performance mode.", NoArgs, _system_status, False),
    Tool("list_projects", "List the user's recent projects.", NoArgs, _list_projects, False),
    Tool("open_page", "Open a page of SX Studio.", OpenPageArgs, _open_page, False),
    Tool("create_project", "Create a new project with a name.", CreateProjectArgs, _create_project, True),
    Tool("set_performance_mode", "Change the performance mode (performance, balanced, quality, cpu).",
         SetModeArgs, _set_mode, True),
]}


def describe() -> list[dict]:
    return [{"name": t.name, "description": t.description, "arguments": t.args.model_json_schema().get("properties", {}),
             "needs_confirmation": t.confirm} for t in TOOLS.values()]


class ToolCallError(ValueError):
    pass


def validate(name: str, arguments: Any) -> tuple[Tool, _Args]:
    tool = TOOLS.get(name)
    if tool is None:
        raise ToolCallError(f"Unknown tool '{name}'")
    if not isinstance(arguments, dict):
        raise ToolCallError("Arguments must be an object")
    try:
        return tool, tool.args.model_validate(arguments)
    except ValidationError as e:
        raise ToolCallError("; ".join(f"{'.'.join(map(str, x['loc'])) or 'arguments'}: {x['msg']}" for x in e.errors()))


def run(name: str, arguments: Any) -> dict:
    tool, args = validate(name, arguments)
    return tool.fn(args)
