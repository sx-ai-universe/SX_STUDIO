# Changelog

## 0.3.0 — 2026-12-15 (Phase 4: Bangla typography engine)
### Added
- Bangla text renderer in SX Engine: HarfBuzz shaping + FreeType drawing, so যুক্তাক্ষর, কার, ফলা, রেফ, চন্দ্রবিন্দু and হসন্ত are correct (never FFmpeg drawtext).
- Mixed Bangla/English text: each part is shaped with a font that has its letters, with automatic fallback (Noto Sans Bengali / Noto Sans).
- Caption styling: colour, outline, shadow, background box, letter/line spacing, alignment, word wrap, variable weight. Canvas sized from the real ink, so nothing is clipped.
- Font Manager: loads fonts from `assets/fonts` and `%APPDATA%\SX Studio\fonts` without installing them in Windows; checks Bangla character coverage and shaping rules; finds duplicates; favourites.
- 6 bundled Bangla fonts (Noto Sans/Serif Bengali, Hind Siliguri Regular/Bold, Tiro Bangla, Galada) + Noto Sans, all SIL Open Font License (licenses in `assets/fonts/licenses`).
- Font & Typography page: caption style preview and the Bangla Font Test Panel (engine render vs. app render, pass/fail per test).
- API: `/fonts`, `/fonts/refresh`, `/fonts/{id}/file`, `/typography/render`, `/typography/check`, `/typography/samples`.
- 98 new automated tests (119 total): no missing glyphs, conjuncts form, ই-কার reorders, রেফ forms, no clipping, golden-image comparison, API validation.

## 0.2.0 — 2026-12-15 (Phase 3: system detection)
### Added
- NVDEC hardware-decode test (real decode of a 4:2:0 clip), CPU encoder availability list.
- All-drives storage view.
- Performance modes (Performance, Balanced, Quality, CPU Compatibility) with a VRAM budget slider, saved in `settings.json`.
- Recommendation engine: Whisper model, encoder/preset, decoder, LLM size and job limits from real hardware + mode.
- Live System Monitor over WebSocket (`/ws/stats`) with 60-second charts for CPU, RAM, GPU, VRAM.
### Fixed
- Hardware info was re-detected on every request (cache was on the wrong function) — now detected once, thread-safe.
- Real server lacked a WebSocket library (`websockets` added; test added).
- Engine token no longer appears in server logs (redacted).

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
