"""Build web/video brand assets from the source artwork in data/img.

    .venv\\Scripts\\python.exe scripts\\make_brand_assets.py

Inputs : data/img/YoungSing_logo.png (transparent, dark text), data/img/YoungSing_karaoke_bg.png
Outputs: frontend/public/brand/*  and  backend/youngsing/assets/brand/stage-bg.jpg (video export)
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "data" / "img"
WEB = ROOT / "frontend" / "public" / "brand"
API = ROOT / "backend" / "youngsing" / "assets" / "brand"
LIGHT_TEXT = (244, 241, 234)  # --text of the dark theme
DARK_BG = (13, 13, 15)


def crop_alpha(im: Image.Image, pad: int = 0) -> Image.Image:
    a = np.array(im)[..., 3]
    ys, xs = np.where(a > 8)
    box = (max(0, xs.min() - pad), max(0, ys.min() - pad), min(im.width, xs.max() + 1 + pad), min(im.height, ys.max() + 1 + pad))
    return im.crop(box)


def main() -> None:
    WEB.mkdir(parents=True, exist_ok=True)
    API.mkdir(parents=True, exist_ok=True)
    logo = crop_alpha(Image.open(SRC / "YoungSing_logo.png").convert("RGBA"), pad=8)
    logo.save(WEB / "logo.png", optimize=True)  # original colours, for light backgrounds

    # dark-theme version: recolour the near-black wordmark, keep the amber mic
    x = np.array(logo).astype(np.int16)
    rgb = x[..., :3]
    dark = (rgb.max(axis=2) - rgb.min(axis=2) < 40) & (rgb.max(axis=2) < 140)
    x[dark, 0], x[dark, 1], x[dark, 2] = LIGHT_TEXT
    light = Image.fromarray(x.astype(np.uint8), "RGBA")
    w = 900
    light.resize((w, round(light.height * w / light.width)), Image.LANCZOS).save(WEB / "logo-light.png", optimize=True)

    # microphone mark: the amber part left of the first empty column gap
    a = np.array(logo)[..., 3] > 8
    cols = a.any(axis=0)
    xs = np.where(cols)[0]
    gap = next(i for i in range(xs[0] + 20, len(cols)) if not cols[i])
    mark = crop_alpha(logo.crop((0, 0, gap, logo.height)))
    side = max(mark.size)
    sq = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    sq.paste(mark, ((side - mark.width) // 2, (side - mark.height) // 2))
    for s in (512, 192, 64, 32):
        sq.resize((s, s), Image.LANCZOS).save(WEB / f"mark-{s}.png", optimize=True)
    # app/touch icon: mark on the dark brand tile
    for s in (180, 512):
        tile = Image.new("RGBA", (s, s), DARK_BG + (255,))
        m = sq.resize((int(s * 0.72), int(s * 0.72)), Image.LANCZOS)
        tile.paste(m, ((s - m.width) // 2, (s - m.height) // 2), m)
        tile.save(WEB / f"app-icon-{s}.png", optimize=True)

    bg = Image.open(SRC / "YoungSing_karaoke_bg.png").convert("RGB")
    bg_w = bg.resize((1920, round(bg.height * 1920 / bg.width)), Image.LANCZOS)
    bg_w.save(WEB / "stage-bg.jpg", quality=86, optimize=True, progressive=True)
    bg_w.resize((960, round(bg_w.height / 2)), Image.LANCZOS).save(WEB / "stage-bg-960.jpg", quality=82, optimize=True)
    bg_w.save(API / "stage-bg.jpg", quality=90, optimize=True)
    for f in sorted(WEB.iterdir()):
        print(f"{f.name:22} {f.stat().st_size // 1024:5} KB")


if __name__ == "__main__":
    main()
