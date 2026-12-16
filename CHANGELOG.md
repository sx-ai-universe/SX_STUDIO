# Changelog

## 0.7.5
- English words in English: after Bangla transcription, Gemma 3 12B (new in the AI Model Manager) marks the words that are English written in Bangla letters (মাইক্রোফোন → microphone, মাইক্রোফোনটা → microphone-টা). A change is kept only if the English sounds like the Bangla letters; Bangla words are never changed; decided words are remembered, so the next video needs no AI time for them.
- Bangla captions: new Bangla Whisper model (Bengali.AI fine-tune, Apache-2.0) in the AI Model Manager, used by default for Bangla. Transcription is batched in 15 s pieces: a 3-minute video took 4 min before and now takes 10 s (about 3 minutes for 1 hour on an RTX 3060), with no repeated or missing words at piece ends.
- Captions stay in one place: below the middle a 2-line caption grows upward from the same bottom edge as a 1-line one (above the middle it grows downward), in the preview and the export alike.
- Caption Studio stays smooth on long videos: the line list is no longer redrawn every frame while playing.
## 0.7.4
- Auto-update: the installed app checks GitHub Releases at start and every 6 hours, asks before downloading, downloads only the changed parts and asks to restart. Projects, fonts and AI models stay as they are.
- scripts/packaging/publish-release.ps1 publishes a built installer to GitHub Releases.

## 0.7.3 — 2026-12-16 (font backup and restore)
- Windows installer (Phase 12): scripts/packaging/build-exe.ps1 builds release/SX-Studio-Setup-<version>.exe — the engine packed with PyInstaller (incl. NVIDIA CUDA DLLs for GPU captions), FFmpeg and fonts inside; you choose the install folder; it opens maximized and asks where to keep all its files.
- Your files always go to their own "SX Studio Data" folder, never inside the app's install folder, and the choice is also remembered in AppData, so uninstalling and reinstalling finds your projects, fonts and AI models again. A file still in use on the old drive no longer stops the move.
- Dashboard: same layout as before, but on very wide screens (2400px+, e.g. 5120x1440) it fits exactly one screen height, no cut-off at the bottom. The welcome SX logo is now a real 3D block spinning inside glowing orbit rings, and the Creative Modules cards keep their size and style but tilt in 3D toward the mouse with floating extruded icons.
- Dashboard: new System Pulse card (live CPU, RAM, GPU and VRAM rings with a 60-second chart) and a 3D Studio Cube (drag to spin, click a face to open that tool) fill the empty space under Statistics.
- Font Manager ▸ Your fonts: “Back up my fonts” zips every font of your own into OneDrive (Documents ▸ SX Studio Font Backup ▸ All my fonts.zip); “Restore my fonts” finds that backup on any computer signed in to the same OneDrive and installs the fonts that are missing, in one click. The banner says how many backed-up fonts are not installed yet.

## 0.7.2 — 2026-12-16 (restore fonts from a backup)
- “Add font file or .zip…” also takes a .zip: every font inside is checked and added in one go (other files are skipped). Handy for restoring your own font backup on a new computer.

## 0.7.1 — 2026-12-16 (get fonts inside the app)
- Font Manager ▸ Get fonts: one-click download of free stylish Bangla fonts (Atma, Baloo Da 2, Mina, Anek Bangla) and clean ones (Tiro Bangla Italic, more Hind Siliguri weights) from Google Fonts. All are SIL Open Font License; each download is checked to be a real font before it is saved, and the licence is saved next to it.
- “Add font file…” copies a font you own (.ttf/.otf/.ttc) into SX Studio's font folder. Downloaded and added fonts appear in Caption Studio's fonts and styles at once.
- Codepotro Abu Sayed (stylish, OFL) is now bundled with SX Studio.
- Bongolipi and Lipighor fonts are not offered for download: their licences forbid sharing them. Font Manager links to both foundries; buy or download there and add the file.

## 0.7.0 — 2026-12-16 (Caption Studio for wide screens, exports to any folder)
- Caption Studio fills the window: lines on the left, the video in the middle (it stays put while the line list scrolls with playback — “Follow” turns that off), style on the right. On very wide screens (2400 px and up, e.g. 5120×1440) fonts get their own panel. The AI panel steps aside in Caption Studio and SRT Editor.
- Import a video straight from Caption Studio: “Choose file…” from any drive, drop a file, or paste a path.
- Style panel: 16 full looks drawn with your font (switching looks leaves nothing behind), fonts as cards showing your own line in each font, size quick picks and boxed sliders, 16 colour sets, a 40-colour palette for text / spoken word / outline / shadow / box plus HEX and a colour picker, compact effects, animation and position cards.
- Export window: SRT, VTT, JSON (with every word's timing), plain text, transparent captions video (.mov, QuickTime Animation with alpha, same size/fps/length as the video), transparent captions + Premiere/Resolve XML (video on V1, captions on V2), and burned-in MP4. Everything is saved to a folder you choose (“Change…”, or “Ask me where to save every time”).
- Settings ▸ Storage folders: choose where exports, AI models and the preview cache go, so nothing big has to land on C:.
- Importing SRT / VTT / JSON (SX Studio, plain list or Whisper-style) is instant: every word gets an estimated timing for word animations, and Bangla spelling fixes are applied.

## 0.6.1 — 2026-12-16 (caption accuracy)
- Speech recognition no longer drops Bangla speech. CTranslate2 4.9 let Whisper write only 224 tokens per 30-second window, and Bangla needs about three tokens a letter, so long stretches of speech were missing from captions. Audio is now cut at pauses into clips of at most 10 s and the token limit is restored; every spoken stretch is transcribed.
- Bangla (and not-yet-detected) speech uses Whisper Large v3 when installed; Large v3 Turbo garbled most Bangla words in testing.
- Bangla spelling fixes: 187 misspellings (of 71 words) Whisper makes again and again (মাইক্রফন → মাইক্রোফোন, জখন → যখন, যেদি → যদি …), with word endings kept; applied automatically to new Bangla captions, or on demand with “Fix Bangla spelling” (review list, undo). Your own corrections can be remembered (“Always X → Y”, “My word fixes”).
- Doubtful words are listed under each line and can be stepped through (“Check N doubtful words”).
- Editing a line keeps its word timings, so word animations (karaoke, reveal) keep working after corrections.
- Better line breaks: a long sentence is cut into even lines, preferably after a comma, and no single word is left alone on screen.
- Fonts: a Bangla font is no longer rejected for lacking Sanskrit-only letters (ঌ ৠ ৡ ৢ ৣ ৄ) that modern Bangla never uses; all 13 of the user's Unicode Bangla fonts are now usable in captions.
- Words the recogniser was unsure of: Bangla words under 0.8 confidence (Whisper is over-sure on Bangla) or with broken characters; broken characters (U+FFFD) are removed.
- Caption Studio workspace redesign: toolbar (undo/redo, spelling, doubtful words, export), lines list, preview with frame step, stop, full screen and safe-area guide, multi-track timeline (waveform, lines you drag to move or retime, words with doubtful ones marked, zoom), tabbed style inspector (presets with previews, searchable fonts, colour sets and HEX input, outline, shadow/glow, box, animation, position).
- 11 new tests (203 total).

## 0.6.0 — 2026-12-16 (Phase 7: editing modules)
### Added
- Caption Studio: Bangla/English captions from Whisper word timings, split into readable lines; fixes for two real Whisper problems found on a Bangla test video (an invalid letter U+09B5 written for ভ, and words stretched over background music).
- Caption editor: edit text and timing, set from playhead, split, merge, delete, add, undo/redo, find & replace, shift all, autosave; live preview drawn by SX Engine (identical to the export) and an exact export-frame view.
- Caption style presets and font choice, including the user's own Bangla fonts (stored only on this PC, never uploaded).
- Burn captions into a new video with the HarfBuzz/FreeType renderer (NVENC, CPU fallback). Tested on a 4K Bangla review video: 2:52 rendered in ~85 s.
- SRT Editor: import SRT/VTT (BOM, Windows line ends, tags tolerated), export SRT (UTF-8 with BOM for Premiere Pro) and VTT.
- Silence & Cut: find pauses (threshold, minimum length, padding), review and untick every cut, hear the result before rendering, then make a new video with frame-accurate cuts and 10 ms audio fades (NVENC, CPU fallback).
- Exports go to the Windows Videos\SX Studio folder; "Show in folder" in the desktop app.
- Audio Studio: noise reduction, rumble cut, EQ (warmth, boxiness, clarity), de-esser, compressor, two-pass loudness to −14 / −16 / −23 LUFS; original/cleaned A-B preview; video stream copied untouched. Tested: −20.3 → −14.1 LUFS on the 4K test video in under 30 s.
- Auto Cut: pauses, retakes (a phrase started again) and filler sounds from the transcript, each cut reviewable with its reason and words; new video or Premiere Pro XML. Single repeated words are off by default because Bangla repeats words on purpose (ছোট ছোট).
- Text Animation: animated captions — highlight the spoken word, word-by-word reveal, pop-in, fade — driven by Whisper word timings; the renderer can colour or hide single words without moving anything (correct for pre-base vowel signs and conjuncts).
- Motion Graphics: animated lower third, title and callout with Bangla text; transparent ProRes 4444 / WebM export, or placed on a video.
- Templates: 13 built-in caption and motion templates (original designs, free to use) and your own saved templates.
- Desktop: SX Studio Start menu / Desktop shortcuts, app icon; the app opens the built interface from the shortcut.
- 42 new tests (192 total).

## 0.5.0 — 2026-12-15 (Phase 6: media engine & Assets library)
### Added
- Assets page: import videos, audio and images (files, whole folders, or drag & drop in the desktop app); grid with thumbnails and hover-scrub filmstrip; search, type and project filters.
- FFprobe analysis: duration, resolution (phone rotation corrected), frame rate, variable frame rate, HDR, codecs, bit rate; tells whether the app can play the file directly.
- Thumbnails, 10-frame filmstrips and audio waveforms (peak + RMS) made in SX Studio's cache folder. Original media is only ever read: never moved, renamed or changed (tested byte-for-byte).
- Preview copies for files the player cannot open (e.g. HEVC 10-bit camera footage): 720p H.264 using NVENC with NVDEC decoding, automatic fallback to the CPU encoder (libx264) if the GPU fails. Measured 12x realtime for 4K HEVC 10-bit on RTX 3060.
- Silence detection (FFmpeg silencedetect) with adjustable threshold and minimum length; shown on the waveform, click to jump.
- Transcribe any imported clip with Whisper (Phase 5 engine), click a line to jump.
- Missing media: moved/renamed files are detected; relink by choosing the file (content check prevents wrong files) or let SX Studio search a folder and find them by content.
- Media playback through short-lived signed links (HMAC), so the token never appears in URLs; seeking works (HTTP Range).
- Database schema v2 with automatic, additive migration (existing data kept).
- 11 new tests with real generated media (150 total): exact silence positions, waveform, rotation, HEVC proxy, CPU fallback, relink, signed links, originals untouched.

## 0.4.0 — 2026-12-15 (Phase 5: AI engine & Model Manager)
### Added
- AI Model Manager page: Whisper (tiny → large-v3, large-v3-turbo), Qwen3 language models (0.6B–8B) and the llama.cpp AI Runtime (CUDA 13 / CUDA 12 / CPU, chosen automatically for the PC).
- Every download is pinned to an exact source version and checked with SHA-256; interrupted downloads resume; disk-space check; Verify re-checks installed files; Remove with confirmation.
- Background jobs with real progress, speed and cancel (`/jobs`).
- Speech-to-text with Faster-Whisper on GPU (float16) or CPU (int8), automatic language detection (Bangla/English), word timestamps, VAD. Measured 64x realtime on RTX 3060 (tiny model).
- Local LLM server (llama.cpp) bound to 127.0.0.1 with a random port and key, killed automatically if SX Engine exits or crashes; Ollama used if the user already runs it.
- SX AI Assistant panel now chats for real (Bangla and English). The AI can only use 5 validated tools; actions that change something (create project, change performance mode) run only after the user presses Confirm. Facts (PC info, project list) are written from real data, never invented by the model.
- 20 new tests (139 total): pinned catalog, simulated downloads (hash mismatch, resume, zip path traversal), tool validation, assistant honesty, API errors.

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
