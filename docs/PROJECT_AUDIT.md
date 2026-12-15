# SX Studio — Project & Environment Audit (2026-12-15)

## Starting point
`I:\SX STUDIO` was **empty** (0 files, no Git repository). Nothing existed to preserve; the project was started from scratch.

## Development PC
| Item | Found |
|---|---|
| OS | Windows 11 Pro, build 26300 |
| CPU | Intel Core i5-13500 (14 cores / 20 threads) |
| RAM | 31.7 GB |
| GPU | NVIDIA GeForce RTX 3060, 12 GB VRAM, driver 621.47, CUDA driver API 13.5 |
| NVENC | **Works** — H.264 and HEVC test encodes succeed through FFmpeg |
| CUDA toolkit (nvcc) | Not installed — not needed; AI runtimes ship their own CUDA libraries |
| Free disk | I: 340 GB, E: 240 GB, C: 132 GB (others listed in report) |
| Node.js / npm | v26.15.0 / 11.21.3 |
| Git | 2.56.1 |
| Python | **Was missing** → installed Python 3.11.9 (per-user, winget) |
| FFmpeg | **Was missing** → installed FFmpeg 9.1 full build (winget, includes NVENC) |
| Adobe Premiere Pro | **Not found** in `C:\Program Files\Adobe` — needed later for Phase 10 compatibility tests |
| Ollama / local LLM | Not installed — Phase 5 will add an in-app model manager |
| GitHub CLI (`gh`) | Not installed — plain Git is used for pushing |

## Issues found and fixed during setup
1. Electron's binary download did not unzip on Node 26 (empty `dist` folder). Fixed by unzipping the cached download with Windows; `scripts/development/setup-dev.ps1` now does this automatically.
2. Freshly installed FFmpeg was not on the PATH of already-running programs. The engine now also reads the saved Windows PATH from the registry.

## Risks to plan for
| Risk | Impact | Plan |
|---|---|---|
| Node 26 is very new; some build tools may not support it | Packaging could fail | Pin Node 22 LTS in GitHub Actions; test locally |
| Premiere Pro not installed | Can't verify XML import | Needed before Phase 10 sign-off |
| No code-signing certificate | SmartScreen warning on install, updater can't verify signatures | Ship hash-verified updates first; get a certificate before public release |
| Faster-Whisper on CUDA needs cuBLAS/cuDNN DLLs (~1 GB) | Installer size | Download with the first GPU model |
| Bangla shaping on Windows | Broken যুক্তাক্ষর if done wrong | `uharfbuzz` + `freetype-py` wheels, image-comparison tests (Phase 4) |
