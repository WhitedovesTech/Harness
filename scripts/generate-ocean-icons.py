#!/usr/bin/env python3
"""
Generate original Ocean brand icons, favicons, mobile assets, and SVG marks
across production, development, and nightly channels.
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent

# Supersampling factor for crisp anti-aliased rendering
SS = 4


def lerp_color(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, t))
    return (
        int(c1[0] + (c2[0] - c1[0]) * t),
        int(c1[1] + (c2[1] - c1[1]) * t),
        int(c1[2] + (c2[2] - c1[2]) * t),
    )


def make_gradient(size: int, top: tuple[int, int, int], bottom: tuple[int, int, int]) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 255))
    px = img.load()
    for y in range(size):
        t = y / max(1, size - 1)
        r, g, b = lerp_color(top, bottom, t)
        for x in range(size):
            px[x, y] = (r, g, b, 255)
    return img


def rounded_rect_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(mask)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return mask


def cubic_bezier_polygon(
    segments: list[tuple[tuple[float, float], tuple[float, float], tuple[float, float], tuple[float, float]]],
    size: int,
    scale: float = 1.0,
    samples: int = 28,
) -> list[tuple[float, float]]:
    """Evaluate closed cubic Bezier segments in 0..64 space into scaled canvas coordinates."""
    half = size / 2.0
    factor = (size / 64.0) * scale
    pts: list[tuple[float, float]] = []
    for p0, p1, p2, p3 in segments:
        for i in range(samples):
            t = i / samples
            u = 1.0 - t
            x = u**3 * p0[0] + 3 * u**2 * t * p1[0] + 3 * u * t**2 * p2[0] + t**3 * p3[0]
            y = u**3 * p0[1] + 3 * u**2 * t * p1[1] + 3 * u * t**2 * p2[1] + t**3 * p3[1]
            pts.append((half + (x - 32.0) * factor, half + (y - 32.0) * factor))
    return pts


RIBBON_1 = [
    ((22.8, 10.6), (34.8, 6.4), (48.4, 13.0), (52.2, 25.4)),
    ((52.2, 25.4), (55.0, 34.8), (51.8, 45.0), (43.4, 51.4)),
    ((43.4, 51.4), (48.4, 43.8), (49.8, 34.2), (47.0, 26.0)),
    ((47.0, 26.0), (43.4, 15.8), (33.0, 11.8), (24.4, 15.4)),
    ((24.4, 15.4), (22.8, 16.0), (21.4, 15.6), (20.8, 14.4)),
    ((20.8, 14.4), (20.1, 13.0), (21.0, 11.3), (22.8, 10.6)),
]

RIBBON_2 = [
    ((21.4, 20.2), (31.0, 15.2), (43.0, 19.8), (46.0, 30.4)),
    ((46.0, 30.4), (49.0, 41.2), (42.4, 53.2), (30.2, 56.0)),
    ((30.2, 56.0), (21.4, 58.0), (13.0, 54.6), (8.2, 48.0)),
    ((8.2, 48.0), (15.6, 51.4), (24.4, 51.2), (31.4, 46.6)),
    ((31.4, 46.6), (38.6, 41.8), (41.6, 33.2), (38.0, 27.0)),
    ((38.0, 27.0), (35.0, 21.8), (28.4, 22.2), (24.2, 24.8)),
    ((24.2, 24.8), (21.0, 26.8), (17.2, 25.6), (17.0, 22.6)),
    ((17.0, 22.6), (16.9, 21.2), (18.8, 21.6), (21.4, 20.2)),
]

RIBBON_3 = [
    ((27.6, 29.2), (33.2, 28.8), (38.0, 33.0), (38.2, 39.0)),
    ((38.2, 39.0), (38.4, 44.6), (34.4, 49.6), (28.6, 51.6)),
    ((28.6, 51.6), (32.8, 47.6), (34.6, 42.8), (33.6, 38.2)),
    ((33.6, 38.2), (32.6, 34.4), (29.8, 32.4), (27.0, 32.4)),
    ((27.0, 32.4), (25.5, 32.4), (25.2, 29.4), (27.6, 29.2)),
]


def draw_ocean_waves(
    draw: ImageDraw.ImageDraw,
    size: int,
    c_horizon: tuple[int, int, int, int],
    c_wave1: tuple[int, int, int, int],
    c_wave2: tuple[int, int, int, int],
    c_crest: tuple[int, int, int, int],
    scale: float = 1.0,
) -> None:
    """Draw the curling 3-ribbon Ocean wave crest emblem centered in (size, size)."""
    _ = c_horizon
    draw.polygon(cubic_bezier_polygon(RIBBON_1, size, scale=scale * 1.16), fill=c_crest)
    draw.polygon(cubic_bezier_polygon(RIBBON_2, size, scale=scale * 1.16), fill=c_wave1)
    draw.polygon(cubic_bezier_polygon(RIBBON_3, size, scale=scale * 1.16), fill=c_wave2)


def render_icon(
    out_size: int,
    variant: str,
    rounded: bool = True,
    transparent_bg: bool = False,
    mark_scale: float = 1.0,
) -> Image.Image:
    s = out_size * SS
    if transparent_bg:
        canvas = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    else:
        if variant == "prod":
            canvas = make_gradient(s, (9, 9, 11), (22, 22, 26))
        elif variant == "dev":
            canvas = make_gradient(s, (24, 24, 27), (39, 39, 42))
        else:  # nightly
            canvas = make_gradient(s, (9, 9, 11), (30, 30, 34))

    draw = ImageDraw.Draw(canvas, "RGBA")

    if not transparent_bg and variant == "dev":
        # Subtle blueprint grid lines
        grid_color = (255, 255, 255, 18)
        step = max(16, s // 12)
        w = max(1, s // 256)
        for pos in range(step, s, step):
            draw.line([(pos, 0), (pos, s)], fill=grid_color, width=w)
            draw.line([(0, pos), (s, pos)], fill=grid_color, width=w)

    if transparent_bg:
        # Monochrome white mark (for Android adaptive foreground / notification / monochrome)
        draw_ocean_waves(
            draw,
            s,
            c_horizon=(255, 255, 255, 170),
            c_crest=(255, 255, 255, 245),
            c_wave1=(255, 255, 255, 255),
            c_wave2=(255, 255, 255, 190),
            scale=mark_scale,
        )
    elif variant == "prod":
        draw_ocean_waves(
            draw,
            s,
            c_horizon=(255, 255, 255, 85),
            c_crest=(255, 255, 255, 245),
            c_wave1=(244, 244, 245, 255),
            c_wave2=(212, 212, 216, 205),
            scale=mark_scale,
        )
    elif variant == "dev":
        draw_ocean_waves(
            draw,
            s,
            c_horizon=(255, 255, 255, 90),
            c_crest=(255, 255, 255, 255),
            c_wave1=(228, 228, 231, 245),
            c_wave2=(161, 161, 170, 215),
            scale=mark_scale,
        )
    else:  # nightly
        draw_ocean_waves(
            draw,
            s,
            c_horizon=(255, 255, 255, 85),
            c_crest=(255, 255, 255, 255),
            c_wave1=(244, 244, 245, 240),
            c_wave2=(212, 212, 216, 195),
            scale=mark_scale,
        )

    if rounded and not transparent_bg:
        mask = rounded_rect_mask(s, int(s * 0.22))
        canvas.putalpha(mask)

    return canvas.resize((out_size, out_size), Image.Resampling.LANCZOS)


def save_ico(base_img_1024: Image.Image, path: Path, sizes: tuple[int, ...] = (16, 24, 32, 48, 64, 128, 256)) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    imgs = [base_img_1024.resize((sz, sz), Image.Resampling.LANCZOS) for sz in sizes]
    imgs[-1].save(path, format="ICO", sizes=[(sz, sz) for sz in sizes])


def save_png(img: Image.Image, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, format="PNG")


def write_text(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


OCEAN_LOGO_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" fill="none">
  <defs>
    <linearGradient id="oceanBg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#09090B"/>
      <stop offset="100%" stop-color="#16161A"/>
    </linearGradient>
    <linearGradient id="oceanWave" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="100%" stop-color="#E4E4E7"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="1024" rx="225" fill="url(#oceanBg)"/>
  <g transform="translate(512 512) scale(18.56) translate(-32 -32)">
    <path d="M22.8 10.6 C34.8 6.4 48.4 13.0 52.2 25.4 C55.0 34.8 51.8 45.0 43.4 51.4 C48.4 43.8 49.8 34.2 47.0 26.0 C43.4 15.8 33.0 11.8 24.4 15.4 C22.8 16.0 21.4 15.6 20.8 14.4 C20.1 13.0 21.0 11.3 22.8 10.6 Z" fill="#FFFFFF" fill-opacity="0.94"/>
    <path d="M21.4 20.2 C31.0 15.2 43.0 19.8 46.0 30.4 C49.0 41.2 42.4 53.2 30.2 56.0 C21.4 58.0 13.0 54.6 8.2 48.0 C15.6 51.4 24.4 51.2 31.4 46.6 C38.6 41.8 41.6 33.2 38.0 27.0 C35.0 21.8 28.4 22.2 24.2 24.8 C21.0 26.8 17.2 25.6 17.0 22.6 C16.9 21.2 18.8 21.6 21.4 20.2 Z" fill="url(#oceanWave)"/>
    <path d="M27.6 29.2 C33.2 28.8 38.0 33.0 38.2 39.0 C38.4 44.6 34.4 49.6 28.6 51.6 C32.8 47.6 34.6 42.8 33.6 38.2 C32.6 34.4 29.8 32.4 27.0 32.4 C25.5 32.4 25.2 29.4 27.6 29.2 Z" fill="#D4D4D8" fill-opacity="0.72"/>
  </g>
</svg>
"""

OCEAN_MARK_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <path d="M22.8 10.6 C34.8 6.4 48.4 13.0 52.2 25.4 C55.0 34.8 51.8 45.0 43.4 51.4 C48.4 43.8 49.8 34.2 47.0 26.0 C43.4 15.8 33.0 11.8 24.4 15.4 C22.8 16.0 21.4 15.6 20.8 14.4 C20.1 13.0 21.0 11.3 22.8 10.6 Z" fill="currentColor" fill-opacity="0.94"/>
  <path d="M21.4 20.2 C31.0 15.2 43.0 19.8 46.0 30.4 C49.0 41.2 42.4 53.2 30.2 56.0 C21.4 58.0 13.0 54.6 8.2 48.0 C15.6 51.4 24.4 51.2 31.4 46.6 C38.6 41.8 41.6 33.2 38.0 27.0 C35.0 21.8 28.4 22.2 24.2 24.8 C21.0 26.8 17.2 25.6 17.0 22.6 C16.9 21.2 18.8 21.6 21.4 20.2 Z" fill="currentColor"/>
  <path d="M27.6 29.2 C33.2 28.8 38.0 33.0 38.2 39.0 C38.4 44.6 34.4 49.6 28.6 51.6 C32.8 47.6 34.6 42.8 33.6 38.2 C32.6 34.4 29.8 32.4 27.0 32.4 C25.5 32.4 25.2 29.4 27.6 29.2 Z" fill="currentColor" fill-opacity="0.72"/>
</svg>
"""


def render_social_card() -> Image.Image:
    w, h = 2400, 1260
    bg = Image.new("RGB", (w, h), (9, 9, 11))
    px = bg.load()
    for y in range(h):
        c = lerp_color((9, 9, 11), (22, 22, 26), y / (h - 1))
        for x in range(w):
            px[x, y] = c
    icon = render_icon(420, "prod", rounded=True)
    bg.paste(icon, (260, (h - 420) // 2), icon)
    draw = ImageDraw.Draw(bg)
    try:
        font_title = ImageFont.truetype("C:/Windows/Fonts/segoeuib.ttf", 148)
        font_sub = ImageFont.truetype("C:/Windows/Fonts/segoeui.ttf", 58)
    except Exception:
        font_title = ImageFont.load_default()
        font_sub = ImageFont.load_default()
    draw.text((760, 440), "Ocean", fill=(255, 255, 255), font=font_title)
    draw.text((766, 625), "Minimal workspace for coding agents", fill=(161, 161, 170), font=font_sub)
    return bg


def main() -> None:
    # Remove legacy t3-black-* files if present
    for old_name in [
        "t3-black-web-apple-touch-180.png",
        "t3-black-web-favicon-16x16.png",
        "t3-black-web-favicon-32x32.png",
        "t3-black-web-favicon.ico",
        "t3-black-web-icon-192x192.png",
        "t3-black-web-icon-512x512.png",
        "t3-black-windows.ico",
        "black-ios-1024.png",
        "black-macos-1024.png",
        "black-universal-1024.png",
    ]:
        p = ROOT / "assets" / "prod" / old_name
        if p.exists():
            p.unlink()

    channels = {
        "prod": {
            "ios": "assets/prod/ocean-ios-1024.png",
            "macos": "assets/prod/ocean-macos-1024.png",
            "universal": "assets/prod/ocean-universal-1024.png",
            "apple_touch": "assets/prod/ocean-web-apple-touch-180.png",
            "web_192": "assets/prod/ocean-web-icon-192x192.png",
            "web_512": "assets/prod/ocean-web-icon-512x512.png",
            "fav_16": "assets/prod/ocean-web-favicon-16x16.png",
            "fav_32": "assets/prod/ocean-web-favicon-32x32.png",
            "fav_ico": "assets/prod/ocean-web-favicon.ico",
            "win_ico": "assets/prod/ocean-windows.ico",
        },
        "dev": {
            "ios": "assets/dev/blueprint-ios-1024.png",
            "macos": "assets/dev/blueprint-macos-1024.png",
            "universal": "assets/dev/blueprint-universal-1024.png",
            "apple_touch": "assets/dev/blueprint-web-apple-touch-180.png",
            "web_192": "assets/dev/blueprint-web-icon-192x192.png",
            "web_512": "assets/dev/blueprint-web-icon-512x512.png",
            "fav_16": "assets/dev/blueprint-web-favicon-16x16.png",
            "fav_32": "assets/dev/blueprint-web-favicon-32x32.png",
            "fav_ico": "assets/dev/blueprint-web-favicon.ico",
            "win_ico": "assets/dev/blueprint-windows.ico",
        },
        "nightly": {
            "ios": "assets/nightly/nightly-ios-1024.png",
            "macos": "assets/nightly/nightly-macos-1024.png",
            "universal": "assets/nightly/nightly-universal-1024.png",
            "apple_touch": "assets/nightly/nightly-web-apple-touch-180.png",
            "web_192": "assets/nightly/nightly-web-icon-192x192.png",
            "web_512": "assets/nightly/nightly-web-icon-512x512.png",
            "fav_16": "assets/nightly/nightly-web-favicon-16x16.png",
            "fav_32": "assets/nightly/nightly-web-favicon-32x32.png",
            "fav_ico": "assets/nightly/nightly-web-favicon.ico",
            "win_ico": "assets/nightly/nightly-windows.ico",
        },
    }

    rendered_1024: dict[str, Image.Image] = {}
    for variant, paths in channels.items():
        ios_img = render_icon(1024, variant, rounded=False)
        rounded_img = render_icon(1024, variant, rounded=True)
        rendered_1024[variant] = rounded_img

        save_png(ios_img, ROOT / paths["ios"])
        save_png(rounded_img, ROOT / paths["macos"])
        save_png(rounded_img, ROOT / paths["universal"])
        save_png(rounded_img.resize((180, 180), Image.Resampling.LANCZOS), ROOT / paths["apple_touch"])
        save_png(rounded_img.resize((192, 192), Image.Resampling.LANCZOS), ROOT / paths["web_192"])
        save_png(rounded_img.resize((512, 512), Image.Resampling.LANCZOS), ROOT / paths["web_512"])
        save_png(rounded_img.resize((16, 16), Image.Resampling.LANCZOS), ROOT / paths["fav_16"])
        save_png(rounded_img.resize((32, 32), Image.Resampling.LANCZOS), ROOT / paths["fav_32"])
        save_ico(rounded_img, ROOT / paths["fav_ico"], sizes=(16, 32, 48))
        save_ico(rounded_img, ROOT / paths["win_ico"])

        # Replace Icon Composer Assets with Ocean SVG
        icon_assets_dir = ROOT / "assets" / variant / "app-icon.icon" / "Assets"
        if icon_assets_dir.exists():
            for existing in icon_assets_dir.glob("*"):
                existing.unlink()
            write_text(icon_assets_dir / "ocean-mark.svg", OCEAN_MARK_SVG)

    write_text(ROOT / "assets/prod/logo.svg", OCEAN_LOGO_SVG)

    # Web public icons (development uses dev/prod; default to prod for clean Ocean branding)
    prod_img = rendered_1024["prod"]
    for target_dir in [ROOT / "apps/web/public", ROOT / "apps/marketing/public"]:
        save_png(prod_img.resize((180, 180), Image.Resampling.LANCZOS), target_dir / "apple-touch-icon.png")
        save_png(prod_img.resize((16, 16), Image.Resampling.LANCZOS), target_dir / "favicon-16x16.png")
        save_png(prod_img.resize((32, 32), Image.Resampling.LANCZOS), target_dir / "favicon-32x32.png")
        save_ico(prod_img, target_dir / "favicon.ico", sizes=(16, 32, 48))
    save_png(prod_img.resize((192, 192), Image.Resampling.LANCZOS), ROOT / "apps/web/public/icon-192x192.png")
    save_png(prod_img.resize((512, 512), Image.Resampling.LANCZOS), ROOT / "apps/web/public/icon-512x512.png")

    # Desktop resources
    save_ico(prod_img, ROOT / "apps/desktop/resources/icon.ico")
    save_png(prod_img, ROOT / "apps/desktop/resources/icon.png")

    # Tauri v2 desktop icons (RGBA)
    tauri_icons = ROOT / "apps/tauri/src-tauri/icons"
    save_png(prod_img.resize((32, 32), Image.Resampling.LANCZOS).convert("RGBA"), tauri_icons / "32x32.png")
    save_png(prod_img.resize((128, 128), Image.Resampling.LANCZOS).convert("RGBA"), tauri_icons / "128x128.png")
    save_png(prod_img.resize((256, 256), Image.Resampling.LANCZOS).convert("RGBA"), tauri_icons / "128x128@2x.png")
    save_png(prod_img.convert("RGBA"), tauri_icons / "icon.png")
    save_ico(prod_img, tauri_icons / "icon.ico")

    # Marketing WebP assets
    prod_img.save(ROOT / "apps/marketing/src/assets/icon.webp", format="WEBP", quality=95)
    rendered_1024["nightly"].save(ROOT / "apps/marketing/src/assets/icon-nightly.webp", format="WEBP", quality=95)
    render_social_card().save(ROOT / "apps/marketing/src/assets/social-card.webp", format="WEBP", quality=92)

    # Mobile assets
    mobile_assets = ROOT / "apps/mobile/assets"
    save_png(make_gradient(432, (10, 58, 118), (2, 132, 199)), mobile_assets / "android-icon-background-dev.png")
    save_png(make_gradient(432, (15, 16, 53), (30, 27, 92)), mobile_assets / "android-icon-background-nightly.png")
    save_png(render_icon(432, "prod", rounded=False, transparent_bg=True, mark_scale=0.82), mobile_assets / "android-icon-foreground.png")
    save_png(render_icon(432, "prod", rounded=False, transparent_bg=True, mark_scale=0.82), mobile_assets / "android-icon-mark.png")
    save_png(render_icon(96, "prod", rounded=False, transparent_bg=True, mark_scale=0.95), mobile_assets / "android-notification-icon.png")
    save_png(render_icon(1152, "dev", rounded=True), mobile_assets / "android-splash-icon-dev.png")
    save_png(render_icon(1152, "nightly", rounded=True), mobile_assets / "android-splash-icon-nightly.png")
    save_png(render_icon(1152, "prod", rounded=True), mobile_assets / "android-splash-icon-prod.png")

    widget_t3 = mobile_assets / "widget" / "T3Mark.svg"
    if widget_t3.exists():
        widget_t3.unlink()
    write_text(mobile_assets / "widget" / "OceanMark.svg", OCEAN_MARK_SVG)

    print("Generated all Ocean brand assets successfully.")


if __name__ == "__main__":
    main()
