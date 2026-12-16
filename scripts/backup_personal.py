"""Copy your personal SX Studio data into personal-backup/ so it is saved in the (private) GitHub repo.

Saves: your fonts, settings, word fixes and the project database (a consistent copy, even while the app runs).
Not saved: AI models (several GB, downloaded again from the AI Model Manager) and videos over 95 MB (GitHub limit).
Run:  engine\\.venv\\Scripts\\python.exe scripts\\backup_personal.py   then commit and push.
"""
import json, os, shutil, sqlite3, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
pointer = Path(os.environ.get("APPDATA", "")) / "SX Studio" / "sx-storage.json"
data = Path(json.loads(pointer.read_text(encoding="utf-8"))["data_dir"]) if pointer.exists() else None
if not data or not data.exists():
    sys.exit("SX Studio data folder not found (open SX Studio once and choose a folder).")
out = ROOT / "personal-backup" / "app-data"
out.mkdir(parents=True, exist_ok=True)
for name in ("settings.json", "spelling_fixes.json"):
    if (data / name).exists():
        shutil.copy2(data / name, out / name)
if (data / "fonts").exists():
    shutil.copytree(data / "fonts", out / "fonts", dirs_exist_ok=True)
if (data / "sx_studio.db").exists():
    src = sqlite3.connect(f"file:{data / 'sx_studio.db'}?mode=ro", uri=True)
    dst = sqlite3.connect(out / "sx_studio.db")
    src.backup(dst); dst.close(); src.close()
big = [p for p in (ROOT / "VIDEO").glob("*") if p.is_file() and p.stat().st_size > 95 * 2**20]
print("backed up from", data, "->", out)
if big:
    print("too big for GitHub, keep elsewhere:", ", ".join(p.name for p in big))
