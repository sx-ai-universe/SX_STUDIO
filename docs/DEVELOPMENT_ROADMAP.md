# SX Studio — Development Roadmap

One module at a time: **implement → test → fix → commit → push → next**.

| Phase | Name | Deliverable | Depends on |
|---|---|---|---|
| 1 | Foundation | Electron shell starts SX Engine; secure token link; SQLite | — |
| 2 | Reference UI | Dashboard from the reference image, sidebar, top bar, AI panel, dark/light themes, Projects page | 1 |
| 3 | System detection | Live CPU/RAM/GPU/VRAM/disk, NVENC + FFmpeg capability check, performance modes | 1 |
| 4 | Bangla rendering | HarfBuzz + FreeType renderer, font manager, Bangla test suite with image comparison | 1 |
| 5 | AI engine | Model manager (download/verify), Faster-Whisper ASR, LLM adapters (Ollama / llama.cpp), validated tool calls | 3 |
| 6 | Media engine | FFprobe import, thumbnails, waveforms, silence detection, NVENC encode + CPU fallback | 3 |
| 7 | Caption & editing | Caption Studio, SRT Editor, Silence & Cut, Auto Cut, Text Animation, Motion Graphics, Audio Studio | 4, 5, 6 |
| 8 | Advanced modules | Voice Studio, SFX, B-Roll, Cut Detection, 3D Carousel, Fonts, Assets | 7 |
| 9 | SX AI Assistant | Natural-language commands → plan → confirm → run tools → undo | 5, 7 |
| 10 | Premiere Bridge | SRT/ASS/FCP XML, ProRes 4444 / WebM alpha overlays, tested import in Premiere | 7 |
| 11 | Render & projects | Render queue, export presets, autosave, recovery, undo/redo | 6 |
| 12 | Windows installer | PyInstaller engine + electron-builder NSIS → `SX-Studio-Setup.exe`, updater, GitHub Actions release | all |
| 13 | Final QA | Clean-machine install, full acceptance test list | 12 |

Status of each module is tracked in [MODULE_STATUS.md](MODULE_STATUS.md).
