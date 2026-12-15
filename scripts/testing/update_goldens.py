"""Re-creates the reference ("golden") images for the Bangla rendering tests.

Only run this after you have LOOKED at the new renders and confirmed they are correct
(e.g. with bangla_sheet.py). The tests compare every future render against these files.

Usage (from engine/):  $env:PYTHONPATH="."; .venv\\Scripts\\python.exe ..\\scripts\\testing\\update_goldens.py
"""
from pathlib import Path

from sx_engine.typography import render, samples
from sx_engine.typography.fonts import fonts

GOLDEN = Path(__file__).resolve().parents[2] / "engine" / "tests" / "golden"
FAMILIES = [("Noto Sans Bengali", "Regular"), ("Hind Siliguri", "Regular"), ("Hind Siliguri", "Bold")]


def golden_cases():
    for fam, style in FAMILIES:
        f = next(x for x in fonts.all() if x.family == fam and x.style == style)
        for i, text in enumerate(samples.SENTENCES):
            name = f"{fam.replace(' ', '')}-{style}-{i}.png"
            yield name, f.id, text


if __name__ == "__main__":
    GOLDEN.mkdir(parents=True, exist_ok=True)
    for name, fid, text in golden_cases():
        img, st = render.render(text, fid, render.TextStyle(size=48, align="left"))
        assert st["notdef"] == 0, (name, st)
        img.save(GOLDEN / name)
        print("wrote", name, img.size)
