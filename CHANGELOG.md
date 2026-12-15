# Changelog

## 0.1.0 — 2026-12-15
### Added
- Phase 1 foundation: Electron desktop shell (context isolation, no Node in the page, sandbox), SX Engine (FastAPI on 127.0.0.1 with a per-launch token), SQLite database.
- Engine starts with the app and stops when the app closes.
- Real hardware detection: CPU, RAM, NVIDIA GPU/VRAM/driver/CUDA, FFmpeg, NVENC H.264/HEVC verified by test encode.
- Phase 2 UI: dashboard from the reference design, sidebar with all 23 modules, top bar, Ctrl+K search, notifications, dark/light theme (remembered), AI assistant panel (shows Offline honestly until Phase 5).
- Projects page: create, rename, status, delete with confirmation.
- Creative Growth and weekly Statistics charts from real activity.
- Local video preview player.
- Engine test suite (10 tests).
