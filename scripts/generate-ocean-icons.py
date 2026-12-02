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


def draw_ocean_waves(
    draw: ImageDraw.ImageDraw,
    size: int,
    c_horizon: tuple[int, int, int, int],
    c_wave1: tuple[int, int, int, int],
    c_wave2: tuple[int, int, int, int],
    c_crest: tuple[int, int, int, int],
    scale: float = 1.0,
) -> None:
    """Draw a minimalist layered Ocean horizon & wave emblem centered in (size, size)."""
    cx = size / 2.0
    cy = size / 2.0
    r_outer = size * 0.30 * scale

    # Subtle luminous sun/moon arc above the horizon
    arc_bbox = [
        cx - r_outer * 0.68,
        cy - r_outer * 0.85,
        cx + r_outer * 0.68,
        cy + r_outer * 0.51,
    ]
    draw.pieslice(arc_bbox, start=190, end=350, fill=c_horizon)

    # Three crisp layered wave ribbons
    def wave_polygon(y_base: float, amp: float, phase: float, thickness: float) -> list[tuple[float, float]]:
        pts_top: list[tuple[float, float]] = []
        pts_bot: list[tuple[float, float]] = []
        x_start = cx - size * 0.33 * scale
        x_end = cx + size * 0.33 * scale
        steps = 64
        for i in range(steps + 1):
            t = i / steps
            x = x_start + (x_end - x_start) * t
            # Taper amplitude smoothly near edges
            env = math.sin(math.pi * t) ** 0.7
            y = y_base - math.sin(t * math.pi * 2.0 + phase) * amp * env
            pts_top.append((x, y))
            pts_bot.append((x, y + thickness))
        return pts_top + list(reversed(pts_bot))

    s = size * scale
    draw.polygon(wave_polygon(cy + s * 0.02, s * 0.055, 0.2, s * 0.075), fill=c_crest)
    draw.polygon(wave_polygon(cy + s * 0.13, s * 0.050, 1.4, s * 0.075), fill=c_wave1)
    draw.polygon(wave_polygon(cy + s * 0.24, s * 0.042, 2.5, s * 0.070), fill=c_wave2)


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
    <linearGradient id="oceanWave" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="100%" stop-color="#0EA5E9"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="1024" rx="225" fill="url(#oceanBg)"/>
  <path d="M304 470 A208 208 0 0 1 720 470 Z" fill="#BAE6FD" fill-opacity="0.33"/>
  <path d="M180 510 Q346 430 512 510 T844 510 L844 585 Q678 505 512 585 T180 585 Z" fill="#E0F2FE"/>
  <path d="M180 622 Q346 548 512 622 T844 622 L844 696 Q678 622 512 696 T180 696 Z" fill="url(#oceanWave)"/>
  <path d="M180 734 Q346 668 512 734 T844 734 L844 804 Q678 738 512 804 T180 804 Z" fill="#0284C7" fill-opacity="0.92"/>
</svg>
"""

OCEAN_MARK_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <path d="M19 30 A13 13 0 0 1 45 30 Z" fill="currentColor" fill-opacity="0.35"/>
  <path d="M10 33 Q21 27 32 33 T54 33 L54 38 Q43 32 32 38 T10 38 Z" fill="currentColor"/>
  <path d="M10 41 Q21 36 32 41 T54 41 L54 46 Q43 41 32 46 T10 46 Z" fill="currentColor" fill-opacity="0.82"/>
  <path d="M10 49 Q21 44 32 49 T54 49 L54 54 Q43 49 32 54 T10 54 Z" fill="currentColor" fill-opacity="0.62"/>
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
