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
    ((23.5, 11.5), (34.5, 7.5), (47.5, 13.5), (51.5, 25.5)),
    ((51.5, 25.5), (54.5, 34.5), (51.5, 44.5), (43.5, 50.8)),
    ((43.5, 50.8), (48.2, 43.5), (49.5, 34.2), (46.8, 26.2)),
    ((46.8, 26.2), (43.2, 16.5), (33.2, 12.6), (24.8, 16.2)),
    ((24.8, 16.2), (23.4, 16.8), (22.0, 16.4), (21.3, 15.2)),
    ((21.3, 15.2), (20.6, 13.8), (21.5, 12.2), (23.5, 11.5)),
]

RIBBON_2 = [
    ((22.0, 21.0), (31.2, 16.2), (42.6, 20.6), (45.6, 30.8)),
    ((45.6, 30.8), (48.6, 41.2), (42.2, 52.8), (30.5, 55.6)),
    ((30.5, 55.6), (22.0, 57.6), (13.8, 54.4), (8.8, 48.2)),
    ((8.8, 48.2), (16.0, 51.4), (24.4, 51.2), (31.2, 46.8)),
    ((31.2, 46.8), (38.2, 42.2), (41.2, 33.6), (37.8, 27.6)),
    ((37.8, 27.6), (34.8, 22.4), (28.4, 22.8), (24.4, 25.4)),
    ((24.4, 25.4), (21.2, 27.4), (17.6, 26.2), (17.4, 23.2)),
    ((17.4, 23.2), (17.2, 21.8), (19.2, 22.4), (22.0, 21.0)),
]

RIBBON_3 = [
    ((27.8, 29.8), (33.0, 29.4), (37.6, 33.4), (37.8, 39.2)),
    ((37.8, 39.2), (38.0, 44.6), (34.2, 49.4), (28.6, 51.4)),
    ((28.6, 51.4), (32.6, 47.6), (34.4, 42.8), (33.4, 38.4)),
    ((33.4, 38.4), (32.5, 34.8), (29.8, 32.8), (27.2, 32.8)),
    ((27.2, 32.8), (25.8, 32.8), (25.4, 30.0), (27.8, 29.8)),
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
            canvas = make_gradient(s, (6, 22, 44), (11, 52, 92))
        elif variant == "dev":
            canvas = make_gradient(s, (10, 58, 118), (2, 132, 199))
        else:  # nightly
            canvas = make_gradient(s, (15, 16, 53), (30, 27, 92))

    draw = ImageDraw.Draw(canvas, "RGBA")

    if not transparent_bg and variant == "dev":
        # Subtle blueprint grid lines
        grid_color = (255, 255, 255, 22)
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
            c_crest=(255, 255, 255, 255),
            c_wave1=(255, 255, 255, 225),
            c_wave2=(255, 255, 255, 190),
            scale=mark_scale,
        )
    elif variant == "prod":
        draw_ocean_waves(
            draw,
            s,
            c_horizon=(186, 230, 253, 85),
            c_crest=(224, 242, 254, 255),
            c_wave1=(56, 189, 248, 255),
            c_wave2=(14, 165, 233, 240),
            scale=mark_scale,
        )
    elif variant == "dev":
        draw_ocean_waves(
            draw,
            s,
            c_horizon=(255, 255, 255, 90),
            c_crest=(255, 255, 255, 255),
            c_wave1=(186, 230, 253, 245),
            c_wave2=(125, 211, 252, 235),
            scale=mark_scale,
        )
    else:  # nightly
        draw_ocean_waves(
            draw,
            s,
            c_horizon=(165, 243, 252, 85),
            c_crest=(94, 234, 212, 255),
            c_wave1=(45, 212, 191, 250),
            c_wave2=(56, 189, 248, 235),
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
      <stop offset="0%" stop-color="#06162C"/>
      <stop offset="100%" stop-color="#0B345C"/>
    </linearGradient>
    <linearGradient id="oceanWave" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#7DD3FC"/>
      <stop offset="100%" stop-color="#0EA5E9"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="1024" rx="225" fill="url(#oceanBg)"/>
  <g transform="translate(512 512) scale(18.56) translate(-32 -32)">
    <path d="M23.5 11.5 C34.5 7.5 47.5 13.5 51.5 25.5 C54.5 34.5 51.5 44.5 43.5 50.8 C48.2 43.5 49.5 34.2 46.8 26.2 C43.2 16.5 33.2 12.6 24.8 16.2 C23.4 16.8 22.0 16.4 21.3 15.2 C20.6 13.8 21.5 12.2 23.5 11.5 Z" fill="#E0F2FE"/>
    <path d="M22.0 21.0 C31.2 16.2 42.6 20.6 45.6 30.8 C48.6 41.2 42.2 52.8 30.5 55.6 C22.0 57.6 13.8 54.4 8.8 48.2 C16.0 51.4 24.4 51.2 31.2 46.8 C38.2 42.2 41.2 33.6 37.8 27.6 C34.8 22.4 28.4 22.8 24.4 25.4 C21.2 27.4 17.6 26.2 17.4 23.2 C17.2 21.8 19.2 22.4 22.0 21.0 Z" fill="url(#oceanWave)"/>
    <path d="M27.8 29.8 C33.0 29.4 37.6 33.4 37.8 39.2 C38.0 44.6 34.2 49.4 28.6 51.4 C32.6 47.6 34.4 42.8 33.4 38.4 C32.5 34.8 29.8 32.8 27.2 32.8 C25.8 32.8 25.4 30.0 27.8 29.8 Z" fill="#0284C7" fill-opacity="0.92"/>
  </g>
</svg>
"""

OCEAN_MARK_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <path d="M23.5 11.5 C34.5 7.5 47.5 13.5 51.5 25.5 C54.5 34.5 51.5 44.5 43.5 50.8 C48.2 43.5 49.5 34.2 46.8 26.2 C43.2 16.5 33.2 12.6 24.8 16.2 C23.4 16.8 22.0 16.4 21.3 15.2 C20.6 13.8 21.5 12.2 23.5 11.5 Z" fill="currentColor" fill-opacity="0.95"/>
  <path d="M22.0 21.0 C31.2 16.2 42.6 20.6 45.6 30.8 C48.6 41.2 42.2 52.8 30.5 55.6 C22.0 57.6 13.8 54.4 8.8 48.2 C16.0 51.4 24.4 51.2 31.2 46.8 C38.2 42.2 41.2 33.6 37.8 27.6 C34.8 22.4 28.4 22.8 24.4 25.4 C21.2 27.4 17.6 26.2 17.4 23.2 C17.2 21.8 19.2 22.4 22.0 21.0 Z" fill="currentColor"/>
  <path d="M27.8 29.8 C33.0 29.4 37.6 33.4 37.8 39.2 C38.0 44.6 34.2 49.4 28.6 51.4 C32.6 47.6 34.4 42.8 33.4 38.4 C32.5 34.8 29.8 32.8 27.2 32.8 C25.8 32.8 25.4 30.0 27.8 29.8 Z" fill="currentColor" fill-opacity="0.78"/>
</svg>
"""


def render_social_card() -> Image.Image:
    w, h = 2400, 1260
    bg = Image.new("RGB", (w, h), (6, 22, 44))
    px = bg.load()
    for y in range(h):
        c = lerp_color((6, 22, 44), (12, 54, 96), y / (h - 1))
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
    draw.text((760, 440), "Ocean", fill=(240, 249, 255), font=font_title)
    draw.text((766, 625), "Minimal workspace for coding agents", fill=(125, 211, 252), font=font_sub)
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
