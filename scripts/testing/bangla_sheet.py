"""Renders every Bangla test text in every Bangla font into one PNG sheet for a visual check.

Usage (from engine/):  .venv\\Scripts\\python.exe ..\\scripts\\testing\\bangla_sheet.py <out.png> [font family filter]
"""
import sys

from PIL import Image, ImageDraw

from sx_engine.typography import render, samples
from sx_engine.typography.fonts import fonts

out = sys.argv[1]
flt = sys.argv[2].lower() if len(sys.argv) > 2 else ""
texts = samples.SENTENCES + [t for _, t in samples.FEATURES]
rows = []
for f in fonts.all():
    if not f.supports_bengali or (flt and flt not in f.family.lower()):
        continue
    for t in texts:
        img, st = render.render(t, f.id, render.TextStyle(size=40, align="left", padding=6))
        rows.append((f"{f.family} {f.style}  notdef={st['notdef']}", img))

W = max(r[1].width for r in rows) + 20
H = sum(r[1].height + 22 for r in rows) + 10
sheet = Image.new("RGBA", (W, H), (18, 16, 40, 255))
d = ImageDraw.Draw(sheet)
y = 5
for label, img in rows:
    d.text((10, y), label, fill=(150, 150, 190, 255))
    sheet.alpha_composite(img, (10, y + 14))
    y += img.height + 22
sheet.save(out)
print(f"{len(rows)} rows -> {out}")
