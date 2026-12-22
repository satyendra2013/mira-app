#!/usr/bin/env python3
"""
Generate MIRA app icons matching the SplashScreen logo design.

Design:
  - Rounded-rectangle background with gradient #0c90f5 → #0059aa (top-left → bottom-right)
  - Bold white "M" centred in the container
  - Small circle (#7cc5ff) in the bottom-right corner

Outputs (all written to resources/icons/):
  icon.png          – 1024×1024  (main app icon, also used on Linux)
  icon-tray.png     – 22×22      (system tray, 1×)
  icon-tray@2x.png  – 44×44      (system tray, 2×)
  icon.ico          – multi-size 16–256 px (Windows)
  icon.icns         – macOS native bundle icon (via iconutil)
"""

import os
import sys
import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

# ── Brand colours ────────────────────────────────────────────────────────────
MIRA_500 = np.array([12, 144, 245], dtype=np.float32)   # #0c90f5
MIRA_700 = np.array([0, 89, 170],  dtype=np.float32)    # #0059aa
MIRA_300 = (124, 197, 255, 230)                          # #7cc5ff  (with slight alpha)
WHITE    = (255, 255, 255, 255)

# ── Gradient helper ───────────────────────────────────────────────────────────

def make_gradient(size: int) -> np.ndarray:
    """RGBA array with diagonal (top-left → bottom-right) gradient."""
    xs = np.linspace(0, 1, size, dtype=np.float32)
    ys = np.linspace(0, 1, size, dtype=np.float32)
    xv, yv = np.meshgrid(xs, ys)
    t = ((xv + yv) / 2)[..., np.newaxis]           # shape (H, W, 1)
    rgb = (1 - t) * MIRA_500 + t * MIRA_700         # interpolate
    alpha = np.full((size, size, 1), 255, dtype=np.float32)
    rgba = np.concatenate([rgb, alpha], axis=-1).astype(np.uint8)
    return rgba


def rounded_mask(size: int, radius: int) -> Image.Image:
    """L-mode mask with a rounded-rectangle."""
    mask = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return mask


# ── Icon drawing ──────────────────────────────────────────────────────────────

def _best_bold_font(size: int) -> ImageFont.ImageFont | ImageFont.FreeTypeFont:
    """Try several system paths for a bold/heavy font, fall back to default."""
    candidates = [
        # macOS
        "/System/Library/Fonts/Helvetica.ttc",
        "/System/Library/Fonts/HelveticaNeue.ttc",
        "/System/Library/Fonts/SFNSDisplay.ttf",
        "/System/Library/Fonts/SFNSText.ttf",
        "/Library/Fonts/Arial Bold.ttf",
        # Linux
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
        # Windows (when run on Windows)
        "C:/Windows/Fonts/arialbd.ttf",
    ]
    for path in candidates:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                pass
    return ImageFont.load_default()


def draw_icon(px: int) -> Image.Image:
    """
    Draw the MIRA logo at *px × px* pixels.

    Parameters
    ----------
    px : Total canvas side length in pixels.

    Apple HIG: the visible artwork should occupy ~82 % of the canvas
    (≈ 9 % transparent padding on each side) so the icon appears the
    same visual weight as first-party apps in the Dock.
    """
    canvas = Image.new("RGBA", (px, px), (0, 0, 0, 0))

    # 1. Artwork inset  (9 % padding each side  →  82 % fill)
    pad    = int(px * 0.09)
    art_sz = px - 2 * pad          # side length of the coloured badge

    # 2. Gradient background (sized to the badge, not the full canvas)
    grad = Image.fromarray(make_gradient(art_sz), "RGBA")

    # 3. Rounded-rectangle mask  (radius ≈ 22.5 % of badge — Apple squircle)
    radius = max(2, int(art_sz * 0.225))
    mask   = rounded_mask(art_sz, radius)

    badge = Image.new("RGBA", (art_sz, art_sz), (0, 0, 0, 0))
    badge.paste(grad, (0, 0), mask)

    canvas.paste(badge, (pad, pad), badge)

    draw = ImageDraw.Draw(canvas)

    # 4. "M" letter  ─ target height ≈ 52 % of badge size
    target_h = int(art_sz * 0.52)
    font = _best_bold_font(target_h)

    bbox = draw.textbbox((0, 0), "M", font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    # Centre within the badge area (offset by pad)
    tx = pad + (art_sz - tw) // 2 - bbox[0]
    ty = pad + (art_sz - th) // 2 - bbox[1]

    # Subtle drop-shadow at larger sizes
    if px >= 64:
        so = max(1, px // 128)
        draw.text((tx + so, ty + so), "M", fill=(0, 0, 0, 55), font=font)

    draw.text((tx, ty), "M", fill=WHITE, font=font)

    return canvas


# ── Resize helper ─────────────────────────────────────────────────────────────

def resize(img: Image.Image, size: int) -> Image.Image:
    return img.resize((size, size), Image.LANCZOS)


# ── ICNS builder ──────────────────────────────────────────────────────────────

def build_icns(src_1024: Path, dst: Path) -> bool:
    """Build icon.icns via macOS iconutil (no-op on non-macOS)."""
    if shutil.which("iconutil") is None:
        print("  ⚠  iconutil not found – skipping icon.icns")
        return False

    iconset = Path(tempfile.mkdtemp(suffix=".iconset"))
    try:
        img = Image.open(src_1024).convert("RGBA")
        for s in [16, 32, 128, 256, 512]:
            resize(img, s).save(iconset / f"icon_{s}x{s}.png")
            resize(img, s * 2).save(iconset / f"icon_{s}x{s}@2x.png")
        # 1024×1024 is the "512@2x" entry
        resize(img, 1024).save(iconset / "icon_512x512@2x.png")

        result = subprocess.run(
            ["iconutil", "-c", "icns", str(iconset), "-o", str(dst)],
            capture_output=True, text=True,
        )
        if result.returncode != 0:
            print(f"  ⚠  iconutil error: {result.stderr.strip()}")
            return False
        return True
    finally:
        shutil.rmtree(iconset, ignore_errors=True)


# ── Main ──────────────────────────────────────────────────────────────────────

def main() -> None:
    icons_dir = Path(__file__).resolve().parent.parent / "resources" / "icons"
    icons_dir.mkdir(parents=True, exist_ok=True)

    print("✦  Generating MIRA icons …\n")

    # 1. icon.png  (1024 × 1024)
    icon_1024 = draw_icon(1024)
    png_path = icons_dir / "icon.png"
    icon_1024.save(png_path, "PNG", optimize=True)
    print(f"  ✓  icon.png          1024 × 1024")

    # 2. System-tray icons
    #    macOS tray expects ~22 px (1×) or ~44 px (2×)
    tray_1x = resize(draw_icon(88), 22)
    tray_2x = resize(draw_icon(88), 44)
    tray_1x.save(icons_dir / "icon-tray.png",     "PNG", optimize=True)
    tray_2x.save(icons_dir / "icon-tray@2x.png",  "PNG", optimize=True)
    print(f"  ✓  icon-tray.png       22 × 22")
    print(f"  ✓  icon-tray@2x.png    44 × 44")

    # 3. icon.ico  (Windows multi-size)
    #    Pillow resizes from the source when sizes= is given to a large RGBA image.
    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    ico_path  = icons_dir / "icon.ico"
    # Build a 256×256 base (largest embedded raster in ICO) and let Pillow downsample
    ico_base  = resize(icon_1024, 256).convert("RGBA")
    ico_base.save(ico_path, format="ICO", sizes=ico_sizes)
    print(f"  ✓  icon.ico          16 – 256 px (multi-size)")

    # 4. icon.icns  (macOS)
    icns_path = icons_dir / "icon.icns"
    ok = build_icns(png_path, icns_path)
    if ok:
        print(f"  ✓  icon.icns         macOS native bundle icon")

    print("\n✦  All icons written to resources/icons/\n")


if __name__ == "__main__":
    main()
