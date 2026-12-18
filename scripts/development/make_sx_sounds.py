"""Writes the 24 SX sound effects into assets/sounds/sx/ so they ship inside the app (like the fonts).

The app copies them into the Sound library on every new data folder, and brings one back if its file goes missing.
They are synthesised from fixed seeds, so running this again gives exactly the same sounds.
Free to use everywhere, also commercially (made by SX Studio).

Run:  engine\\.venv\\Scripts\\python.exe scripts\\development\\make_sx_sounds.py
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "engine"))

from sx_engine.audio import sounds  # noqa: E402

out = ROOT / "assets" / "sounds" / "sx"
out.mkdir(parents=True, exist_ok=True)
pack = sounds._sx_sounds()
for name, (_cat, fn) in pack.items():
    sounds._write(out / f"{name}.wav", fn())
    print("wrote", name)
(out / "LICENCE.txt").write_text(sounds.SX_LICENCE + "\n", encoding="utf-8")
print(f"{len(pack)} sounds in {out}")
