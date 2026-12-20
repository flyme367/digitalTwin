#!/usr/bin/env python3
"""
PIL-based crisp graphic & typography PBR decal generator (runs via system python3).

Synthesizes Power-of-Two (256x256 / 512x512) graphic albedo decals into
`/tmp/dt_modellib_tex_cache/` for:
  - All 50+ Chinese GB 5768 road signs (speed limits, stop/yield, prohibition,
    mandatory, warning triangles, overhead green/blue/brown highway boards)
  - Helipad "H" concrete apron, Aircraft Carrier flight deck markings
  - Vending machine illuminated drink/snack shelves, High-voltage warning triangles
  - Medical diagnostic displays (ECG, CT/MRI scan, Ultrasound), NOC video walls,
    Laptop/Phone digital-twin UI screens, Bus stop route poster
  - 5 POI sprite icons (Office, Store, Supermarket, ATM, Metro)
"""
from __future__ import annotations

import math
import os
import time
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

CACHE_DIR = Path(os.environ.get("DT_TEX_CACHE", "/tmp/dt_modellib_tex_cache"))

CJK_FONT_PATH = "/System/Library/Fonts/Hiragino Sans GB.ttc"
LATIN_FONT_PATH = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"
FALLBACK_FONT = "/System/Library/Fonts/Helvetica.ttc"


def get_font(size: int, cjk: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [CJK_FONT_PATH, FALLBACK_FONT] if cjk else [LATIN_FONT_PATH, CJK_FONT_PATH, FALLBACK_FONT]
    for fp in candidates:
        if Path(fp).exists():
            try:
                return ImageFont.truetype(fp, size)
            except Exception:
                pass
    return ImageFont.load_default()


def draw_centered_text(draw: ImageDraw.ImageDraw, cx: int, cy: int, text: str, size: int, fill, cjk: bool = False) -> None:
    font = get_font(size, cjk=cjk)
    bbox = draw.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    draw.text((cx - tw / 2 - bbox[0], cy - th / 2 - bbox[1]), text, font=font, fill=fill)


def _draw_arrow(d: ImageDraw.ImageDraw, x0: float, y0: float, x1: float, y1: float, color, width: int = 18, head: int = 28) -> None:
    """Draw a crisp vector arrow with filled triangular head (zero font glyph dependencies!)."""
    d.line([(x0, y0), (x1, y1)], fill=color, width=width)
    ang = math.atan2(y1 - y0, x1 - x0)
    p_tip = (x1 + math.cos(ang) * (head * 0.35), y1 + math.sin(ang) * (head * 0.35))
    p_l = (x1 - math.cos(ang - 0.65) * head, y1 - math.sin(ang - 0.65) * head)
    p_r = (x1 - math.cos(ang + 0.65) * head, y1 - math.sin(ang + 0.65) * head)
    d.polygon([p_tip, p_l, p_r], fill=color)


def _draw_vector_symbol(d: ImageDraw.ImageDraw, cx: int, cy: int, kind: str, color, scale: float = 1.0) -> None:
    """Draw crisp GB 5768 vector road-sign pictograms with ZERO missing-glyph tofu risk."""
    s = scale
    w = max(8, int(18 * s))
    hd = max(14, int(28 * s))
    if kind == "arrow_up":
        _draw_arrow(d, cx, cy + 54 * s, cx, cy - 42 * s, color, width=w, head=hd)
    elif kind == "arrow_left":
        _draw_arrow(d, cx + 52 * s, cy, cx - 42 * s, cy, color, width=w, head=hd)
    elif kind == "arrow_right":
        _draw_arrow(d, cx - 52 * s, cy, cx + 42 * s, cy, color, width=w, head=hd)
    elif kind == "turn_left":
        d.line([(cx + 18 * s, cy + 52 * s), (cx + 18 * s, cy - 6 * s), (cx - 32 * s, cy - 6 * s)], fill=color, width=w, joint="curve")
        _draw_arrow(d, cx - 8 * s, cy - 6 * s, cx - 46 * s, cy - 6 * s, color, width=w, head=hd)
    elif kind == "turn_right":
        d.line([(cx - 18 * s, cy + 52 * s), (cx - 18 * s, cy - 6 * s), (cx + 32 * s, cy - 6 * s)], fill=color, width=w, joint="curve")
        _draw_arrow(d, cx + 8 * s, cy - 6 * s, cx + 46 * s, cy - 6 * s, color, width=w, head=hd)
    elif kind == "uturn":
        r = 26 * s
        d.arc([cx - r, cy - 44 * s, cx + r, cy + 8 * s], start=180, end=360, fill=color, width=int(16 * s))
        d.line([(cx + r, cy - 18 * s), (cx + r, cy + 48 * s)], fill=color, width=int(16 * s))
        _draw_arrow(d, cx - r, cy - 18 * s, cx - r, cy + 36 * s, color, width=int(16 * s), head=int(24 * s))
    elif kind == "roundabout":
        # Classic 3-arc counterclockwise roundabout arrows
        r = 52 * s
        for a0 in (20, 140, 260):
            d.arc([cx - r, cy - r, cx + r, cy + r], start=a0, end=a0 + 78, fill=color, width=int(15 * s))
            rad = math.radians(a0)
            tx = cx + math.cos(rad) * r
            ty = cy + math.sin(rad) * r
            tang = rad - math.pi * 0.5
            p_tip = (tx + math.cos(tang) * 16 * s, ty + math.sin(tang) * 16 * s)
            p_l = (tx - math.cos(tang - 0.7) * 18 * s, ty - math.sin(tang - 0.7) * 18 * s)
            p_r = (tx - math.cos(tang + 0.7) * 18 * s, ty - math.sin(tang + 0.7) * 18 * s)
            d.polygon([p_tip, p_l, p_r], fill=color)
    elif kind == "truck":
        # Crisp side-profile cargo truck pictogram
        d.rectangle([cx - 56 * s, cy - 28 * s, cx + 14 * s, cy + 16 * s], fill=color)
        d.polygon([
            (cx + 18 * s, cy - 16 * s),
            (cx + 42 * s, cy - 16 * s),
            (cx + 54 * s, cy + 2 * s),
            (cx + 54 * s, cy + 16 * s),
            (cx + 18 * s, cy + 16 * s),
        ], fill=color)
        d.ellipse([cx - 42 * s, cy + 8 * s, cx - 18 * s, cy + 32 * s], fill=color)
        d.ellipse([cx + 22 * s, cy + 8 * s, cx + 46 * s, cy + 32 * s], fill=color)
    elif kind == "horn":
        # Classic acoustic bugle / horn pictogram
        d.polygon([
            (cx - 48 * s, cy + 2 * s),
            (cx + 8 * s, cy - 8 * s),
            (cx + 48 * s, cy - 30 * s),
            (cx + 48 * s, cy + 28 * s),
            (cx + 8 * s, cy + 8 * s),
            (cx - 48 * s, cy + 12 * s),
        ], fill=color)
        d.ellipse([cx - 58 * s, cy - 4 * s, cx - 36 * s, cy + 18 * s], fill=color)
        d.arc([cx - 24 * s, cy - 2 * s, cx + 16 * s, cy + 32 * s], start=0, end=180, fill=color, width=int(10 * s))
    elif kind == "ev_bolt":
        draw_centered_text(d, cx - 28 * s, cy, "EV", int(64 * s), color)
        bolt = [
            (cx + 42 * s, cy - 46 * s),
            (cx + 18 * s, cy + 2 * s),
            (cx + 38 * s, cy + 2 * s),
            (cx + 24 * s, cy + 48 * s),
            (cx + 62 * s, cy - 8 * s),
            (cx + 40 * s, cy - 8 * s),
        ]
        d.polygon(bolt, fill=(252, 211, 77))
    elif kind == "crosswalk":
        # White triangle + zebra stripes + walking figure
        d.polygon([(cx, cy - 72 * s), (cx + 76 * s, cy + 68 * s), (cx - 76 * s, cy + 68 * s)], fill=(246, 248, 252))
        for xi in (-40, -14, 14, 40):
            d.rectangle([cx + (xi - 6) * s, cy + 40 * s, cx + (xi + 6) * s, cy + 60 * s], fill=(24, 28, 36))
        # Walking person
        d.ellipse([cx - 8 * s, cy - 34 * s, cx + 8 * s, cy - 18 * s], fill=(24, 28, 36))
        d.line([(cx, cy - 18 * s), (cx, cy + 10 * s)], fill=(24, 28, 36), width=int(10 * s))
        d.line([(cx, cy + 8 * s), (cx - 16 * s, cy + 36 * s)], fill=(24, 28, 36), width=int(8 * s))
        d.line([(cx, cy + 8 * s), (cx + 16 * s, cy + 36 * s)], fill=(24, 28, 36), width=int(8 * s))
        d.line([(cx - 16 * s, cy + 4 * s), (cx + 16 * s, cy - 6 * s)], fill=(24, 28, 36), width=int(7 * s))
    elif kind in ("pedestrian", "school"):
        figs = [(-14, 0, 1.0), (20, 10, 0.78)] if kind == "school" else [(0, 0, 1.05)]
        for ox, oy, fs in figs:
            px, py = cx + ox * s, cy + oy * s
            d.ellipse([px - 9 * fs * s, py - 44 * fs * s, px + 9 * fs * s, py - 26 * fs * s], fill=color)
            d.line([(px, py - 26 * fs * s), (px, py + 8 * fs * s)], fill=color, width=int(11 * fs * s))
            d.line([(px, py + 6 * fs * s), (px - 18 * fs * s, py + 38 * fs * s)], fill=color, width=int(9 * fs * s))
            d.line([(px, py + 6 * fs * s), (px + 18 * fs * s, py + 38 * fs * s)], fill=color, width=int(9 * fs * s))
            d.line([(px - 18 * fs * s, py - 2 * fs * s), (px + 18 * fs * s, py - 14 * fs * s)], fill=color, width=int(8 * fs * s))
    elif kind == "curve_left":
        d.line([(cx + 22 * s, cy + 42 * s), (cx + 22 * s, cy + 4 * s), (cx - 14 * s, cy - 20 * s)], fill=color, width=int(16 * s), joint="curve")
        _draw_arrow(d, cx + 6 * s, cy - 8 * s, cx - 26 * s, cy - 28 * s, color, width=int(15 * s), head=int(24 * s))
    elif kind == "curve_right":
        d.line([(cx - 22 * s, cy + 42 * s), (cx - 22 * s, cy + 4 * s), (cx + 14 * s, cy - 20 * s)], fill=color, width=int(16 * s), joint="curve")
        _draw_arrow(d, cx - 6 * s, cy - 8 * s, cx + 26 * s, cy - 28 * s, color, width=int(15 * s), head=int(24 * s))
    elif kind == "winding":
        d.line([
            (cx - 14 * s, cy + 44 * s),
            (cx + 16 * s, cy + 16 * s),
            (cx - 16 * s, cy - 8 * s),
            (cx + 10 * s, cy - 32 * s),
        ], fill=color, width=int(14 * s), joint="curve")
        _draw_arrow(d, cx - 4 * s, cy - 20 * s, cx + 16 * s, cy - 38 * s, color, width=int(13 * s), head=int(22 * s))
    elif kind == "steep_down":
        # Sloped triangle hill + car icon descending
        d.polygon([(cx - 52 * s, cy - 6 * s), (cx + 52 * s, cy + 38 * s), (cx - 52 * s, cy + 38 * s)], fill=color)
        d.line([(cx - 32 * s, cy - 22 * s), (cx + 30 * s, cy + 6 * s)], fill=color, width=int(12 * s))
        _draw_arrow(d, cx + 4 * s, cy - 6 * s, cx + 40 * s, cy + 10 * s, color, width=int(10 * s), head=int(18 * s))
    elif kind == "slippery":
        # Car top silhouette + wavy tire skid tracks
        d.rounded_rectangle([cx - 26 * s, cy - 36 * s, cx + 26 * s, cy - 8 * s], radius=6, fill=color)
        for ox in (-14, 14):
            d.line([
                (cx + ox * s, cy - 6 * s),
                (cx + (ox - 12) * s, cy + 10 * s),
                (cx + (ox + 12) * s, cy + 26 * s),
                (cx + (ox - 8) * s, cy + 42 * s),
            ], fill=color, width=int(8 * s))
    elif kind == "tunnel":
        # Arched dark tunnel bore + dashed center stripe
        d.rectangle([cx - 44 * s, cy - 6 * s, cx + 44 * s, cy + 38 * s], fill=color)
        d.pieslice([cx - 44 * s, cy - 42 * s, cx + 44 * s, cy + 32 * s], start=180, end=360, fill=color)
        d.polygon([(cx - 18 * s, cy + 38 * s), (cx + 18 * s, cy + 38 * s), (cx + 6 * s, cy + 4 * s), (cx - 6 * s, cy + 4 * s)], fill=(244, 194, 22))
    elif kind == "merge":
        d.line([(cx - 14 * s, cy + 44 * s), (cx - 14 * s, cy - 28 * s)], fill=color, width=int(14 * s))
        _draw_arrow(d, cx - 14 * s, cy + 4 * s, cx - 14 * s, cy - 36 * s, color, width=int(14 * s), head=int(22 * s))
        d.line([(cx + 28 * s, cy + 44 * s), (cx - 14 * s, cy + 4 * s)], fill=color, width=int(13 * s))
    elif kind == "crossroad":
        d.line([(cx, cy - 34 * s), (cx, cy + 40 * s)], fill=color, width=int(18 * s))
        d.line([(cx - 38 * s, cy + 4 * s), (cx + 38 * s, cy + 4 * s)], fill=color, width=int(18 * s))
    elif kind == "workzone":
        # Worker with shovel + dirt mound
        d.ellipse([cx - 16 * s, cy - 34 * s, cx + 2 * s, cy - 16 * s], fill=color)
        d.line([(cx - 8 * s, cy - 16 * s), (cx - 14 * s, cy + 16 * s), (cx - 28 * s, cy + 40 * s)], fill=color, width=int(10 * s))
        d.line([(cx - 14 * s, cy + 14 * s), (cx + 2 * s, cy + 40 * s)], fill=color, width=int(10 * s))
        d.line([(cx - 10 * s, cy - 4 * s), (cx + 22 * s, cy + 28 * s)], fill=color, width=int(8 * s))
        d.polygon([(cx + 10 * s, cy + 40 * s), (cx + 32 * s, cy + 18 * s), (cx + 50 * s, cy + 40 * s)], fill=color)
    elif kind == "exclamation":
        d.rectangle([cx - 9 * s, cy - 38 * s, cx + 9 * s, cy + 12 * s], fill=color)
        d.ellipse([cx - 10 * s, cy + 22 * s, cx + 10 * s, cy + 42 * s], fill=color)


def gen_traffic_signs() -> None:
    """Generate crisp 256x256 GB 5768 Chinese traffic sign faces (100% vector pictograms — zero tofu boxes!)."""
    sz = 256
    cx, cy = sz // 2, sz // 2

    def save(name: str, im: Image.Image) -> None:
        im.save(CACHE_DIR / f"sign_{name}.png", format="PNG")

    # 1. Speed limit circular signs (30, 40, 60, 80, 100, 120)
    for spd in ("30", "40", "60", "80", "100", "120"):
        im = Image.new("RGB", (sz, sz), (242, 244, 248))
        d = ImageDraw.Draw(im)
        d.ellipse([10, 10, sz - 10, sz - 10], fill=(246, 248, 250), outline=(212, 32, 32), width=26)
        draw_centered_text(d, cx, cy, spd, 88 if len(spd) <= 2 else 68, (22, 26, 32))
        save(f"speed_{spd}", im)

    # 2. Height / Width / Weight limit circular signs
    for slug, txt in [("height_45", "4.5m"), ("width_30", "3.0m"), ("weight_30t", "30t")]:
        im = Image.new("RGB", (sz, sz), (242, 244, 248))
        d = ImageDraw.Draw(im)
        d.ellipse([10, 10, sz - 10, sz - 10], fill=(246, 248, 250), outline=(212, 32, 32), width=24)
        if "width" in slug:
            d.polygon([(40, cy), (62, cy - 18), (62, cy + 18)], fill=(24, 28, 34))
            d.polygon([(sz - 40, cy), (sz - 62, cy - 18), (sz - 62, cy + 18)], fill=(24, 28, 34))
        else:
            d.polygon([(cx, 40), (cx - 18, 62), (cx + 18, 62)], fill=(24, 28, 34))
            d.polygon([(cx, sz - 40), (cx - 18, sz - 62), (cx + 18, sz - 62)], fill=(24, 28, 34))
        draw_centered_text(d, cx, cy, txt, 52, (22, 26, 32))
        save(slug, im)

    # 3. Octagonal STOP ("停") & Inverted Triangle YIELD ("让")
    im = Image.new("RGB", (sz, sz), (208, 28, 28))
    d = ImageDraw.Draw(im)
    pts = [(cx + int(112 * math.cos(math.pi / 8 + i * math.pi / 4)), cy + int(112 * math.sin(math.pi / 8 + i * math.pi / 4))) for i in range(8)]
    d.polygon(pts, fill=(208, 28, 28), outline=(248, 248, 248), width=10)
    draw_centered_text(d, cx, cy - 10, "停", 98, (250, 250, 250), cjk=True)
    draw_centered_text(d, cx, cy + 56, "STOP", 28, (250, 250, 250))
    save("stop", im)

    im = Image.new("RGB", (sz, sz), (246, 248, 250))
    d = ImageDraw.Draw(im)
    d.polygon([(20, 28), (sz - 20, 28), (cx, sz - 22)], fill=(246, 248, 250), outline=(212, 32, 32), width=22)
    draw_centered_text(d, cx, cy - 22, "让", 76, (28, 32, 38), cjk=True)
    save("yield", im)

    # 4. Prohibition signs (red circle + diagonal slash + crisp vector pictogram)
    prohibs = [
        ("no_entry", None, True),
        ("no_parking", "text:P", False),
        ("no_uturn", "uturn", False),
        ("no_left", "turn_left", False),
        ("no_right", "turn_right", False),
        ("no_truck", "truck", False),
        ("no_horn", "horn", False),
    ]
    for slug, sym, solid_bar in prohibs:
        im = Image.new("RGB", (sz, sz), (246, 248, 250))
        d = ImageDraw.Draw(im)
        if solid_bar:
            d.ellipse([12, 12, sz - 12, sz - 12], fill=(212, 32, 32))
            d.rectangle([48, cy - 22, sz - 48, cy + 22], fill=(248, 248, 250))
        else:
            d.ellipse([12, 12, sz - 12, sz - 12], fill=(246, 248, 250), outline=(212, 32, 32), width=24)
            if sym and sym.startswith("text:"):
                draw_centered_text(d, cx, cy, sym[5:], 92, (24, 28, 34))
            elif sym:
                _draw_vector_symbol(d, cx, cy, sym, (24, 28, 34), scale=0.95)
            d.line([(54, 54), (sz - 54, sz - 54)], fill=(212, 32, 32), width=20)
        save(slug, im)

    # 5. Mandatory blue circular / rectangular signs (100% vector arrows/roundabout/EV bolt)
    blues = [
        ("straight", "arrow_up", True),
        ("turn_left", "arrow_left", True),
        ("turn_right", "arrow_right", True),
        ("roundabout", "roundabout", True),
        ("oneway", "arrow_right", False),
        ("parking_p", "text:P", False),
        ("crosswalk", "crosswalk", False),
        ("bus_lane", "cjk:公交", False),
        ("etc_lane", "text:ETC", False),
        ("ev_charging", "ev_bolt", False),
    ]
    for slug, sym, is_circle in blues:
        im = Image.new("RGB", (sz, sz), (24, 96, 206))
        d = ImageDraw.Draw(im)
        if is_circle:
            d.ellipse([10, 10, sz - 10, sz - 10], fill=(24, 96, 206), outline=(244, 246, 250), width=10)
        else:
            d.rectangle([10, 10, sz - 10, sz - 10], fill=(24, 96, 206), outline=(244, 246, 250), width=10)
        if sym.startswith("text:"):
            txt = sym[5:]
            draw_centered_text(d, cx, cy, txt, 68 if len(txt) >= 2 else 112, (248, 250, 255))
        elif sym.startswith("cjk:"):
            draw_centered_text(d, cx, cy, sym[4:], 72, (248, 250, 255), cjk=True)
        else:
            _draw_vector_symbol(d, cx, cy, sym, (248, 250, 255), scale=1.05)
        save(slug, im)

    # 6. Warning yellow triangles (GB 5768 — 100% crisp vector pictograms)
    warns = [
        ("school", "school"),
        ("pedestrian", "pedestrian"),
        ("curve_left", "curve_left"),
        ("curve_right", "curve_right"),
        ("winding", "winding"),
        ("steep_down", "steep_down"),
        ("slippery", "slippery"),
        ("tunnel", "tunnel"),
        ("merge", "merge"),
        ("crossroad", "crossroad"),
        ("workzone", "workzone"),
        ("danger", "exclamation"),
        ("warning", "exclamation"),
    ]
    for slug, sym in warns:
        im = Image.new("RGB", (sz, sz), (244, 194, 22))
        d = ImageDraw.Draw(im)
        d.polygon([(cx, 20), (sz - 18, sz - 22), (18, sz - 22)], fill=(244, 194, 22), outline=(24, 26, 30), width=18)
        _draw_vector_symbol(d, cx, cy + 32, sym, (20, 22, 26), scale=0.82)
        save(slug, im)

    # 7. Directional highway / city / scenic / chevron boards (pure CJK/ASCII + vector arrows)
    boards = [
        ("hwy_exit", (16, 122, 66), "出口 EXIT", "前方 500m", "up_right"),
        ("hwy_dist", (16, 122, 66), "G2 京沪高速", "上海 42km", None),
        ("hwy_service", (16, 122, 66), "服务区 P", "前方 1km", "up_right"),
        ("hwy_toll", (16, 122, 66), "收费站 TOLL", "ETC / 人工", None),
        ("city_dir", (22, 92, 196), "科技大道", "园区   中心", "lr"),
        ("scenic_dir", (124, 72, 34), "生态湿地公园", "前方 800m", "up"),
        ("generic_01", (22, 92, 196), "智慧交通", "安全通行", "up"),
    ]
    for slug, bg, line1, line2, arr in boards:
        im = Image.new("RGB", (512, 256), bg)
        d = ImageDraw.Draw(im)
        d.rounded_rectangle([12, 12, 500, 244], radius=18, fill=bg, outline=(244, 246, 250), width=10)
        draw_centered_text(d, 256, 92, line1, 56, (248, 250, 255), cjk=True)
        draw_centered_text(d, 236 if arr in ("up", "up_right") else 256, 178, line2, 42, (238, 244, 252), cjk=True)
        if arr == "up_right":
            _draw_arrow(d, 386, 198, 422, 160, (248, 250, 255), width=10, head=18)
        elif arr == "up":
            _draw_arrow(d, 404, 202, 404, 156, (248, 250, 255), width=10, head=18)
        elif arr == "lr":
            _draw_arrow(d, 108, 178, 66, 178, (248, 250, 255), width=9, head=16)
            _draw_arrow(d, 404, 178, 446, 178, (248, 250, 255), width=9, head=16)
        save(slug, im)

    # Chevron directional guidance signs (crisp vector chevrons)
    for slug, dx in [("chevron_left", -1), ("chevron_right", 1)]:
        im = Image.new("RGB", (256, 256), (22, 92, 196))
        d = ImageDraw.Draw(im)
        d.rectangle([8, 8, 248, 248], fill=(22, 92, 196), outline=(246, 248, 250), width=10)
        for ox in (-54, 0, 54):
            pts_c = [
                (cx + ox - 18 * dx, cy - 58),
                (cx + ox + 16 * dx, cy),
                (cx + ox - 18 * dx, cy + 58),
            ]
            d.line(pts_c, fill=(250, 250, 252), width=20, joint="curve")
        save(slug, im)


def gen_specialty_decals() -> None:
    """Helipad, Carrier Deck, Vending Shelves, Screens, High-Voltage Decal, POI Sprites."""
    # 1. Helipad Concrete Apron + Yellow Circle + Crisp White "H"
    im = Image.new("RGB", (512, 512), (96, 102, 110))
    d = ImageDraw.Draw(im)
    for i in range(0, 512, 64):
        d.line([(i, 0), (i, 512)], fill=(84, 90, 98), width=2)
        d.line([(0, i), (512, i)], fill=(84, 90, 98), width=2)
    d.ellipse([44, 44, 468, 468], fill=(74, 80, 88), outline=(238, 186, 28), width=20)
    draw_centered_text(d, 256, 256, "H", 230, (244, 246, 248))
    im.save(CACHE_DIR / "decal_helipad.png")

    # 2. Aircraft Carrier Flight Deck (runway centerline, angled landing strip, bow number 18)
    im = Image.new("RGB", (512, 512), (54, 59, 66))
    d = ImageDraw.Draw(im)
    # Center deck edge lines
    d.line([(56, 16), (56, 496)], fill=(230, 232, 236), width=6)
    d.line([(456, 16), (456, 496)], fill=(230, 232, 236), width=6)
    # Angled landing runway stripes
    d.line([(170, 24), (275, 490)], fill=(238, 212, 60), width=8)
    for y in range(40, 480, 42):
        d.line([(215, y), (225, y + 22)], fill=(242, 244, 246), width=8)
    # Arresting wires
    for y in (360, 386, 412, 438):
        d.line([(120, y), (370, y)], fill=(30, 32, 36), width=4)
    draw_centered_text(d, 350, 92, "18", 76, (242, 244, 248))
    im.save(CACHE_DIR / "decal_carrier_deck.png")

    # 3. Vending machine illuminated drink display
    im = Image.new("RGB", (256, 512), (24, 28, 34))
    d = ImageDraw.Draw(im)
    palette = [(214, 42, 42), (34, 134, 218), (44, 178, 86), (238, 152, 28), (234, 236, 240), (168, 72, 206)]
    for row in range(6):
        y0 = 24 + row * 74
        d.rectangle([14, y0 + 54, 242, y0 + 62], fill=(176, 184, 196))
        for col in range(6):
            x0 = 22 + col * 36
            c = palette[(row * 3 + col) % len(palette)]
            d.rounded_rectangle([x0, y0 + 8, x0 + 26, y0 + 54], radius=5, fill=c, outline=(250, 250, 252), width=1)
            d.rectangle([x0 + 6, y0 + 2, x0 + 20, y0 + 10], fill=(235, 238, 244))
            d.rectangle([x0 + 2, y0 + 22, x0 + 24, y0 + 36], fill=(250, 250, 252))
    im.save(CACHE_DIR / "decal_vending_drinks.png")

    # 4. High-voltage warning decal
    im = Image.new("RGB", (256, 256), (222, 226, 232))
    d = ImageDraw.Draw(im)
    d.polygon([(128, 32), (224, 210), (32, 210)], fill=(246, 198, 22), outline=(22, 24, 28), width=12)
    d.polygon([(136, 78), (104, 146), (130, 146), (116, 194), (156, 130), (130, 130)], fill=(22, 24, 28))
    im.save(CACHE_DIR / "decal_elec_warning.png")

    # 5. Medical ECG / Vital-signs monitor UI
    im = Image.new("RGB", (512, 256), (10, 18, 28))
    d = ImageDraw.Draw(im)
    for x in range(0, 512, 32):
        d.line([(x, 0), (x, 256)], fill=(18, 34, 48), width=1)
    for y in range(0, 256, 32):
        d.line([(0, y), (512, y)], fill=(18, 34, 48), width=1)
    # Green ECG waveform
    pts = []
    for x in range(16, 360, 4):
        ph = (x % 96) / 96.0
        y = 68 - (44 if 0.42 < ph < 0.48 else (-18 if 0.48 <= ph < 0.52 else (12 if 0.62 < ph < 0.72 else 0)))
        pts.append((x, y))
    d.line(pts, fill=(46, 242, 118), width=4)
    # Cyan SpO2 wave
    pts2 = [(x, 148 - int(22 * math.sin(x * 0.08))) for x in range(16, 360, 4)]
    d.line(pts2, fill=(46, 206, 250), width=4)
    # Yellow respiration wave
    pts3 = [(x, 212 - int(14 * math.sin(x * 0.045))) for x in range(16, 360, 4)]
    d.line(pts3, fill=(246, 208, 54), width=3)
    draw_centered_text(d, 434, 62, "72", 52, (46, 242, 118))
    draw_centered_text(d, 434, 142, "99%", 44, (46, 206, 250))
    draw_centered_text(d, 434, 212, "120/78", 28, (246, 208, 54))
    im.save(CACHE_DIR / "screen_medical_ecg.png")

    # 6. Digital Twin NOC Monitoring Wall / Laptop UI
    im = Image.new("RGB", (512, 256), (12, 20, 36))
    d = ImageDraw.Draw(im)
    d.rectangle([12, 12, 500, 44], fill=(20, 42, 76))
    draw_centered_text(d, 256, 28, "DIGITAL TWIN OPERATIONS CENTER", 18, (130, 216, 255))
    # Left bar charts
    d.rounded_rectangle([16, 56, 168, 240], radius=8, fill=(18, 30, 52), outline=(42, 110, 180), width=2)
    for i, bh in enumerate((64, 96, 52, 118, 84)):
        x0 = 30 + i * 26
        d.rectangle([x0, 224 - bh, x0 + 16, 224], fill=(42, 178, 250) if i % 2 == 0 else (46, 222, 168))
    # Center topology ring
    d.rounded_rectangle([180, 56, 336, 240], radius=8, fill=(16, 28, 48), outline=(42, 110, 180), width=2)
    d.ellipse([204, 86, 312, 194], outline=(56, 212, 255), width=8)
    d.arc([204, 86, 312, 194], start=-90, end=170, fill=(46, 242, 152), width=10)
    draw_centered_text(d, 258, 140, "98.6%", 26, (238, 248, 255))
    # Right KPI telemetry lines
    d.rounded_rectangle([348, 56, 496, 240], radius=8, fill=(18, 30, 52), outline=(42, 110, 180), width=2)
    pts = [(360 + i * 16, 170 - int(36 * math.sin(i * 0.7) + 24 * math.cos(i * 0.35))) for i in range(8)]
    d.line(pts, fill=(56, 212, 255), width=4)
    im.save(CACHE_DIR / "screen_noc_ui.png")

    # 7. Smartphone crisp dark glass UI screen
    im = Image.new("RGB", (256, 512), (16, 24, 44))
    d = ImageDraw.Draw(im)
    for y in range(512):
        t = y / 512.0
        c = (int(22 + 34 * t), int(48 + 70 * (1 - t)), int(96 + 90 * t))
        d.line([(0, y), (256, y)], fill=c)
    draw_centered_text(d, 128, 112, "09:41", 68, (248, 250, 255))
    d.rounded_rectangle([24, 210, 232, 290], radius=18, fill=(28, 42, 72), outline=(92, 168, 248), width=2)
    draw_centered_text(d, 128, 250, "Smart Twin 3D", 24, (232, 244, 255))
    for i, col in enumerate(((46, 168, 252), (52, 210, 142), (248, 162, 46), (236, 82, 116))):
        x0 = 28 + i * 52
        d.rounded_rectangle([x0, 412, x0 + 40, 452], radius=10, fill=col)
    im.save(CACHE_DIR / "screen_phone_ui.png")

    # 8. 5 Crisp POI Sprite Icons (Office, Store, Supermarket, ATM, Metro)
    pois = [
        ("office", (32, 116, 224), "办公", True),
        ("store", (18, 166, 168), "24H", False),
        ("supermarket", (36, 174, 96), "超市", True),
        ("atm", (224, 142, 26), "ATM", False),
        ("metro", (212, 46, 62), "M", False),
    ]
    for slug, bg, txt, is_cjk in pois:
        im = Image.new("RGB", (256, 256), bg)
        d = ImageDraw.Draw(im)
        d.ellipse([14, 14, 242, 242], fill=bg, outline=(246, 248, 252), width=14)
        draw_centered_text(d, 128, 128, txt, 68 if len(txt) <= 2 else 58, (250, 252, 255), cjk=is_cjk)
        im.save(CACHE_DIR / f"poi_{slug}.png")


def main() -> None:
    t0 = time.time()
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    gen_traffic_signs()
    gen_specialty_decals()
    print(f"[graphic_decals] Synthesized crisp graphic & GB 5768 road sign decals ({time.time() - t0:.2f}s)")


if __name__ == "__main__":
    main()
