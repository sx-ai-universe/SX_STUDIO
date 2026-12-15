# SX Studio — Module Status

Legend: ✅ Completed & tested · 🟡 Partial · ⏳ Not started (shows "Coming Soon" in the app) · ⛔ Blocked

| Module | Status | Phase | Notes |
|---|---|---|---|
| Desktop shell (Electron) | ✅ | 1 | Window, secure preload, starts/stops engine — launched and verified |
| SX Engine (FastAPI) | ✅ | 1 | 127.0.0.1 only, token auth — 10 automated tests pass |
| Database (SQLite) | ✅ | 1 | Projects, assets, activity; WAL mode; Bangla text round-trip tested |
| Dashboard | ✅ | 2 | Matches reference layout; all numbers come from the engine |
| Sidebar / top bar / search / notifications | ✅ | 2 | Collapsible sidebar, Ctrl+K search, Ctrl+N new project |
| Dark / light theme | ✅ | 2 | Remembered between sessions |
| Projects | ✅ | 2 | Create, rename, status, delete (record only, never media) |
| Settings | 🟡 | 2/3 | Profile, theme, system info, performance, live monitor, storage done; AI/model/shortcut/update sections later |
| System detection & monitoring | ✅ | 3 | CPU/RAM/GPU/VRAM/temperature, all drives, NVENC + NVDEC verified by real encode/decode, CPU encoder list, live WebSocket monitor |
| Performance modes | ✅ | 3 | Performance / Balanced / Quality / CPU Compatibility + VRAM budget; saved; drives model & encoder recommendations |
| SX AI Assistant panel | 🟡 | 5/9 | Real local chat (Qwen3 via llama.cpp), validated tool calls with confirmation; full command center in Phase 9 |
| Video preview card | ✅ | 2 | Plays a local file the user picks |
| Font & Typography / Font Manager | ✅ | 4 | HarfBuzz + FreeType renderer, font validation, test panel; 119 engine tests pass |
| AI engine & model manager | ✅ | 5 | Pinned + SHA-256-verified downloads with resume, Faster-Whisper ASR (GPU/CPU), llama.cpp / Ollama LLM, validated tools |
| Media engine / Assets | ✅ | 6 | FFprobe import, thumbnails, filmstrip, waveform, silence detection, NVENC→CPU preview copies, relink; originals never changed; 150 engine tests pass |
| Caption Studio | ✅ | 7 | Whisper Bangla/English captions (pause-aligned clips, no dropped speech), Bangla spelling fixes + your own word fixes, doubtful-word review, editor, styles, all user fonts, burn-in (NVENC); tested on a real 4K Bangla video. Wide-screen workspace (lines · fixed preview · fonts · style); exports SRT/VTT/JSON/TXT, transparent .mov, Premiere XML and MP4 to a folder you choose; instant SRT/JSON import with word timing. Automatic text is not 100% correct: check doubtful words before publishing |
| SRT Editor | ✅ | 7 | SRT/VTT import & export, retime, find & replace |
| Silence & Cut | ✅ | 7 | Pause detection, per-cut review, preview, frame-accurate new video |
| Audio Studio | ✅ | 7 | Noise reduction, EQ, de-esser, compressor, two-pass LUFS; A-B preview |
| Auto Cut System | ✅ | 7 | Pauses, retakes, fillers from the transcript; new video or Premiere XML (XML not yet tried in Premiere) |
| Text Animation | ✅ | 7 | Karaoke highlight, word reveal, pop, fade in captions |
| Motion Graphics | ✅ | 7 | Lower third, title, callout; ProRes 4444 / WebM alpha; place on video |
| Templates | ✅ | 7 | 13 built-in + user templates |
| Voice Studio, Sound Effects, B-Roll, Cut Detection, 3D Carousel | ⏳ | 8 | |
| AI Engineering / Editing assistants | ⏳ | 9 | |
| Premiere Bridge | ⏳ | 10 | Premiere Pro not installed on this PC yet |
| Render & Export | ⏳ | 11 | NVENC already verified working |
| Windows installer + updater | ⏳ | 12 | |
| SX Pro / Upgrade button | ⏳ | — | Disabled with explanation |
