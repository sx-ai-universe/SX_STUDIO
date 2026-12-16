# Personal backup (keep this repository PRIVATE)

- `app-data/` — your SX Studio fonts, settings, word fixes and project database.
  Restore: copy its contents into your SX Studio data folder (e.g. `H:\SX Studio Data`) while SX Studio is closed.
- `../Bangla Fonts/` — the font files you bought or downloaded (licensed to you; do not share them).
- AI models are not here: install them again in SX Studio's AI Model Manager.
- Refresh this backup: `engine\.venv\Scripts\python.exe scripts\backup_personal.py`, then commit and push.
