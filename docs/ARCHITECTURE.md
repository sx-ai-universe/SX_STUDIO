# SX Studio — Architecture

SX Studio is two programs that ship in one installer:

| Part | Tech | Job |
|---|---|---|
| **SX Studio Desktop** (`desktop/`) | Electron + React + TypeScript + Vite + Tailwind | Windows app window, UI, file dialogs, starts and stops the engine |
| **SX Engine** (`engine/`) | Python 3.11 + FastAPI + SQLite | All heavy work: system detection, projects, media, transcription, rendering |

```
┌──────────────────────── SX Studio Desktop (Electron) ────────────────────────┐
│ main process (electron/main.cjs)                                             │
│   • creates the window (contextIsolation on, nodeIntegration off, sandbox)   │
│   • starts SX Engine as a child process with a random one-time token         │
│   • stops the engine when the app closes                                     │
│ preload (electron/preload.cjs) → exposes only window.sx = {engineUrl, token} │
│ renderer (src/, React) → talks to the engine over HTTP/WebSocket             │
└───────────────┬──────────────────────────────────────────────────────────────┘
                │  http://127.0.0.1:<port>  header: X-SX-Token
┌───────────────▼──────────────── SX Engine (Python) ──────────────────────────┐
│ sx_engine/api        REST + WebSocket routes                                 │
│ sx_engine/core       config, paths, auth token, logging                      │
│ sx_engine/gpu        hardware detection (CPU, RAM, NVIDIA, NVENC, disks)     │
│ sx_engine/projects   SQLite models + project service                         │
│ sx_engine/media      (Phase 6) FFprobe import, thumbnails, waveforms         │
│ sx_engine/typography (Phase 4) HarfBuzz/FreeType Bangla renderer             │
│ sx_engine/models + ai  Model Manager, Faster-Whisper ASR, LLM runtime, tools │
│ sx_engine/ai         (Phase 5) LLM provider adapters + validated tools       │
│ sx_engine/export     (Phase 11) render queue, NVENC with CPU fallback        │
│ sx_engine/premiere   (Phase 10) SRT / XML / alpha overlay export             │
└──────────────────────────────────────────────────────────────────────────────┘
```

## Key decisions (in plain words)

1. **Electron, not Tauri.** Electron has the most mature Windows installer and updater tooling (electron-builder + NSIS + electron-updater). Tauri would make a smaller app but adds risk for no clear gain here.
2. **Engine is a separate process.** If a transcription or render crashes, the window does not freeze or die. The engine can also be tested on its own and later used by a Premiere Pro panel.
3. **Engine only listens on 127.0.0.1 and needs a token.** Other computers on your network cannot reach it, and other programs on your PC cannot use it without the token Electron created at start-up.
4. **SQLite for data.** One file, no server to install, survives updates. It lives in your user data folder, never inside the install folder, so updates can't wipe it.
5. **No fake data.** Every number on the dashboard comes from the engine (real hardware, real projects). If something isn't available yet the UI says so.

## Data locations

| What | Where |
|---|---|
| Database, settings | `%APPDATA%\SX Studio\` (override with `SX_DATA_DIR`) |
| Logs | `%APPDATA%\SX Studio\logs\` |
| Exported videos, SRT/VTT | the Windows Videos folder → `SX Studio\` (override with `SX_EXPORTS_DIR`) |
| Thumbnails, waveforms, preview copies | `%APPDATA%\SX Studio\cache\assets\<id>\` (safe to delete; originals stay where the user keeps them) |
| AI models & runtimes | `%LOCALAPPDATA%\SX Studio\models\<id>\` (+ `sx-installed.json` with file hashes) |
| Bundled fonts | `assets/fonts/` (OFL licenses in `assets/fonts/licenses/`) |
| User fonts | `%APPDATA%\SX Studio\fonts\` |

## API (Phase 1–2)

All routes need header `X-SX-Token`, except `/health`.

| Method | Path | Returns |
|---|---|---|
| GET | `/health` | `{status, version}` |
| GET | `/system/info` | static hardware: CPU, RAM, GPU, driver, NVENC, FFmpeg, OS |
| GET | `/system/stats` | live: CPU %, RAM %, GPU %, VRAM, disk |
| GET | `/projects` | list, newest first |
| POST | `/projects` | create `{name, type}` |
| PATCH | `/projects/{id}` | rename / change status |
| DELETE | `/projects/{id}` | removes the project record only (never media files) |
| GET | `/activity?days=N` | per-day counts of real project events |
| GET | `/dashboard/summary` | counts for the stat cards |
| GET | `/system/drives` | every drive: total, free, percent |
| GET / PUT | `/settings/performance` | mode + VRAM budget, and the resulting recommendation |
| WS | `/ws/stats?token=…&interval=1` | live stats stream (token in query because browsers can't send WS headers; redacted from logs) |
| GET | `/ai/status` | AI state: running model, installed models, why offline |
| GET | `/models` | model catalog with install state, compatibility, recommendation |
| POST | `/models/{id}/install` · `/verify` | background job: download+verify / re-check files |
| DELETE | `/models/{id}` | remove a model from disk |
| GET/POST | `/jobs`, `/jobs/{id}`, `/jobs/{id}/cancel` | background job progress / cancel |
| POST | `/asr/transcribe` | Whisper transcription job (word timestamps) |
| GET/POST | `/llm/status`, `/llm/start`, `/llm/stop` | local language model server |
| POST | `/ai/chat` | assistant reply + validated tool proposal |
| GET/POST | `/ai/tools`, `/ai/tools/run` | allowed tools / run a user-confirmed tool |
| POST | `/assets/import` | background job: probe, fingerprint, thumbnail, filmstrip, waveform `{paths[], project_id?}` |
| GET | `/assets`, `/assets/{id}` | library (status ok / missing / changed) with signed media links |
| PATCH / DELETE | `/assets/{id}` | move to project / remove from library (record + cache only, never the original) |
| POST | `/assets/{id}/relink`, `/assets/relink-search` | relink one file (content check) / find missing files in a folder |
| GET / POST | `/assets/{id}/waveform`, `/assets/{id}/silence` | waveform peaks / silence detection |
| POST | `/assets/{id}/proxy` | background job: 720p H.264 preview copy (NVENC → libx264 fallback) |
| GET / POST | `/captions`, `/captions/auto`, `/captions/import`, `/captions/blank` | caption tracks: list / Whisper job / from SRT-VTT / empty |
| GET / PUT / DELETE | `/captions/{id}` | read, save lines + style (validated), delete |
| GET / POST | `/captions/{id}/export`, `/captions/{id}/save` | SRT/VTT download / save to Videos\SX Studio |
| POST | `/captions/render-cue`, `/captions/{id}/preview` | one caption as PNG (player overlay) / exact export frame |
| POST | `/captions/{id}/burn` | background job: new video with captions (NVENC → libx264) |
| POST | `/edit/silence/detect`, `/edit/silence/render` | pause plan / background job: new video without the chosen cuts |
| POST | `/edit/autocut/analyze`, `/edit/autocut/xml` | job: cut plan (pauses, retakes, fillers) / Premiere Pro XML of kept parts |
| GET / POST | `/audio/presets`, `/audio/measure`, `/audio/preview`, `/audio/render` | voice clean-up presets, loudness, 10 s WAV A/B, job: new file |
| GET / POST | `/motion/kinds`, `/motion/preview`, `/motion/export`, `/motion/burn` | motion graphic frame PNG / job: alpha clip / job: on a video |
| GET / POST / DELETE | `/templates`, `/templates/{id}`, `/templates/{id}/preview` | template library |
| GET | `/media/{id}/{thumb\|strip\|proxy\|original}?exp&sig` | file stream with Range; HMAC-signed short-lived link instead of the token |

Recommendation logic lives in `sx_engine/gpu/recommend.py`; user settings in `sx_engine/core/user_settings.py` (atomic writes).
