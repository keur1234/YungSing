"""Brand launcher icons + splash screens for the Android app (mobile/android).

    python scripts/make_android_icons.py
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
BRAND = ROOT / "frontend" / "public" / "brand"
RES = ROOT / "mobile" / "android" / "app" / "src" / "main" / "res"
BG = (17, 17, 17, 255)  # charcoal, same as the app background
DENS = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}


def mark() -> Image.Image:
    """The amber microphone cut out of the square app icon (its background is near-black)."""
    im = Image.open(BRAND / "app-icon-512.png").convert("RGBA")
    px = im.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, _ = px[x, y]
            # alpha from brightness so anti-aliased edges stay smooth
            a = max(0, min(255, int((max(r, g, b) - 30) * 255 / 170)))
            px[x, y] = (r, g, b, a)
    return im.crop(im.getbbox())


def fit(m: Image.Image, size: int, frac: float, bg=None) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), bg or (0, 0, 0, 0))
    s = int(size * frac)
    k = s / max(m.size)
    mm = m.resize((max(1, int(m.width * k)), max(1, int(m.height * k))), Image.LANCZOS)
    canvas.alpha_composite(mm, ((size - mm.width) // 2, (size - mm.height) // 2))
    return canvas


def main() -> None:
    m = mark()
    for d, k in DENS.items():
        out = RES / f"mipmap-{d}"
        legacy = int(48 * k)
        sq = fit(m, legacy, 0.62, BG)
        sq.save(out / "ic_launcher.png")
        mask = Image.new("L", sq.size, 0)
        ImageDraw.Draw(mask).ellipse((0, 0, legacy - 1, legacy - 1), fill=255)
        rnd = Image.new("RGBA", sq.size, (0, 0, 0, 0))
        rnd.paste(sq, mask=mask)
        rnd.save(out / "ic_launcher_round.png")
        # adaptive foreground: 108dp canvas, keep the mark inside the 66dp safe zone
        fit(m, int(108 * k), 0.5).save(out / "ic_launcher_foreground.png")
    (RES / "values" / "ic_launcher_background.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
        '    <color name="ic_launcher_background">#111111</color>\n</resources>\n', "utf-8")
    for f in RES.glob("drawable*/splash.png"):
        w, h = Image.open(f).size
        sp = Image.new("RGBA", (w, h), BG)
        side = int(min(w, h) * 0.32)
        sp.alpha_composite(fit(m, side, 1.0), ((w - side) // 2, (h - side) // 2))
        sp.convert("RGB").save(f)
    print("icons + splash updated")


if __name__ == "__main__":
    main()
