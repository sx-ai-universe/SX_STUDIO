# SX Studio — notes for Claude

Read this first in every new session. The owner (Najmus Sakib) resets Windows from time to time, so a new
session must not need everything explained again.

## How to talk and work
- **Answer in Bangla** (বাংলা), simple words. Code, commands and file names stay in English.
- Before a bigger step (installing software, pushing, publishing a release, building a new installer, changing
  how the app stores data), say in a few lines what you will do, then do it once they agree.
- A finished change means: engine tests pass, UI typecheck and lint pass, and you looked at it in the app.
- Never write the zip password in any file or commit. They tell it in chat when needed.

## What SX Studio is
Offline-first AI video editing desktop app for Windows with first-class Bangla support.
Electron + React UI in `desktop/`, Python FastAPI engine in `engine/` (`sx_engine`), packaged with PyInstaller +
electron-builder (NSIS). Version 1.0.0. See `README.md` and `docs/`.

## Setting up a new PC
Full steps, in Bangla: **`HOW TO WORK ON SX STUDIO - Claude.txt`** (repo root). In short:
- Python **3.11.9** exactly, Node.js, Git, FFmpeg (all via winget), then `scripts\development\setup-dev.ps1`.
- If `engine\.venv` survived a reset but Python did not, reinstalling Python 3.11.9 makes the venv work again.
- Git is at `C:\Program Files\Git\cmd\git.exe`; the first push asks for a GitHub sign-in in the browser.

## Key commands
| What | Command |
|---|---|
| Engine tests (FFmpeg must be on PATH) | `cd engine; .\.venv\Scripts\python.exe -m pytest -q` |
| UI check | `cd desktop; npx tsc -b --noEmit; npm run lint` |
| Installer | `powershell -ExecutionPolicy Bypass -File scripts\packaging\build-exe.ps1` (`-InstallerOnly` when only the UI changed) |
| Publish an update | raise `version` in `desktop/package.json`, build, then `scripts\packaging\publish-release.ps1` |

## Decisions already made (do not undo without asking)
- Installer is named **`SX Studio Setup.exe`** (no version in the name). App name stays "SX Studio".
- Release zip `SX Studio Setup.zip` = setup + the two txt files in `scripts/packaging/zip/`, password-protected
  with **ZipCrypto** (Windows' own "Extract All" opens it). Not AES: Windows cannot open AES zips.
- **24 SX sound effects** are synthesised by `engine/sx_engine/audio/sounds.py` (`_sx_sounds`), pre-rendered in
  `assets/sounds/sx/` and shipped inside the installer like the fonts. They are always in the Sound library,
  come back if their file is missing, and cannot be removed. Free to use, also commercially.
  Re-make them with `scripts\development\make_sx_sounds.py` (same seeds, identical sounds).
- Auto-update reads GitHub Releases of the **public** repo `sx-ai-universe/SX_STUDIO-releases` (installers only).
  The code repo `sx-ai-universe/SX_STUDIO` is private and cannot serve updates.
- Hooks in React pages must stay above any early `return` (React error #310 crashed Sound Effects once);
  `npm run build` runs eslint `react-hooks/rules-of-hooks` so it cannot ship again.
- The 2-minute engine start wait (Windows Defender scans on a new PC) and the "choose a data folder off C:"
  flow are intentional.

## Open items (as of 2026-12-18)
- Create the public repo `SX_STUDIO-releases` on GitHub (owner has to do it), then publish the first release.
- Test the installer in Windows Sandbox (`Desktop\SX Studio test.wsb`, files in `I:\sxtest\setup`) and on a
  real second PC (Windows 10 if possible).
- Small edge cases in `desktop/electron/main.cjs`, left as they are for now: if moving the data folder fails
  half-way the pointer is not updated; if the engine exits at once the app still waits 2 minutes and shows
  "did not start" instead of the exit code.
- Later: a tutorial video once the app is finished; licensing ("SX Pro") is planned after 1.0.

## Where things live on the owner's PC
- Code: `I:\SX STUDIO`. App data: `J:\SX STUDIO\SX Studio Data` (database, models, sounds, logs).
- Installed app: `%LOCALAPPDATA%\Programs\SX Studio`.
- Claude backups: `I:\Backup SX Studio (… MB)` — chats, memory and settings, with a restore guide inside.
