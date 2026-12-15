# SX Studio — Build Plan

## Development (today)

```powershell
# one-time
cd "I:\SX STUDIO\engine";  py -3.11 -m venv .venv;  .\.venv\Scripts\pip install -r requirements.txt
cd "I:\SX STUDIO\desktop"; npm install

# run the app (starts Vite, Electron, and the engine)
cd "I:\SX STUDIO\desktop"; npm run dev
```

`scripts/dev.ps1` does the same in one step.

## Release (Phase 12)

1. `engine/` → **PyInstaller** one-folder build → `SXEngine.exe` + DLLs.
2. FFmpeg/FFprobe (GPL build with NVENC) copied to `resources/ffmpeg/`. License text shipped in `LICENSES.md`.
3. `desktop/` → `vite build` → **electron-builder** with NSIS target, `extraResources` = engine folder + ffmpeg + fonts.
4. Output: `SX-Studio-Setup.exe` (installer, desktop + Start Menu shortcuts, uninstaller, install-folder choice).
5. **electron-updater** checks GitHub Releases; downloads are verified (SHA-512 + code signature when a certificate is available).
6. AI models are **not** inside the installer. The in-app Model Manager downloads them on demand into `%LOCALAPPDATA%\SX Studio\models`.
7. GitHub Actions (`windows-latest`) builds and attaches the installer to a Release on each version tag.

## Known packaging risks

| Risk | Plan |
|---|---|
| Installer has no code-signing certificate → Windows SmartScreen warning | Works unsigned; buy an OV/EV certificate before public release |
| CUDA/cuDNN DLLs for Faster-Whisper are ~1 GB | Download them with the first GPU model instead of bundling |
| HarfBuzz/FreeType/Pango on Windows | Use `uharfbuzz` + `freetype-py` wheels (no MSYS2 needed); Pango only if needed |
| FFmpeg GPL license | Ship as a separate executable, include license and source link |
