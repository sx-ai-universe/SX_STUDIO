# SX Studio

**Your Creative World, Powered by AI.** — an offline-first AI video editing and creative automation desktop app for Windows, with first-class Bangla support.

> Status: **v0.6.0 — Phases 1–7 done (foundation, dashboard, system detection, Bangla typography, AI engine, media engine + Assets library, and the editing modules: Caption Studio, SRT Editor, Silence & Cut, Auto Cut, Audio Studio, Text Animation, Motion Graphics, Templates).** Modules of later phases show "Coming Soon" in the app. See [docs/MODULE_STATUS.md](docs/MODULE_STATUS.md).

## What works today
- Windows desktop window (Electron) that starts and stops its own local engine (Python/FastAPI)
- Dashboard matching the SX Studio reference design, with dark and light themes
- Real hardware detection: CPU, RAM, NVIDIA GPU, VRAM, driver, FFmpeg, NVENC and NVDEC (tested with a real encode/decode)
- Performance modes (Performance / Balanced / Quality / CPU) with hardware-based recommendations
- Live system monitor (WebSocket) and all-drives storage view
- Projects: create, rename, change status, delete (SQLite, Bangla names supported)
- Activity charts built from real project activity
- Local video preview, Ctrl+K search, notifications

## Run it (developer setup)
```powershell
powershell -ExecutionPolicy Bypass -File scripts\development\setup-dev.ps1
cd desktop
npm run dev
```
A Windows installer (`SX-Studio-Setup.exe`) arrives in Phase 12 — see [docs/BUILD_PLAN.md](docs/BUILD_PLAN.md).

## Project layout
| Folder | What's inside |
|---|---|
| `desktop/` | Electron main + preload (`electron/`), React UI (`src/`) |
| `engine/` | SX Engine (`sx_engine/`) and its tests (`tests/`) |
| `docs/` | Architecture, roadmap, module status, audit, build plan |
| `scripts/` | Developer and packaging scripts |
| `assets/` | Fonts, presets, icons (filled in later phases) |
| `models/` | Not committed — AI models are downloaded by the app |

## Tests
```powershell
cd engine; .\.venv\Scripts\python.exe -m pytest -q
cd desktop; npx tsc -b --noEmit
```

## Docs
[Architecture](docs/ARCHITECTURE.md) · [Roadmap](docs/DEVELOPMENT_ROADMAP.md) · [Module status](docs/MODULE_STATUS.md) · [Build plan](docs/BUILD_PLAN.md) · [Project audit](docs/PROJECT_AUDIT.md) · [Changelog](CHANGELOG.md)
