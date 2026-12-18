#!/usr/bin/env python3
"""Generate crisp 2x-retina transparent HUD chart & icon PNGs matching BV1Vo8QzcEW5.

Uses pure Python + NumPy (via Blender's bundled Python or system Python with NumPy)
so it requires zero external image dependencies and writes deterministic RGBA PNGs
into `backend\u200c/kits/smart-factory/textures/`.
"""

import math
import os
import struct
import zlib
import numpy as np

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(REPO_ROOT, "backend\u200c", "kits", "smart-factory", "textures")


def write_png_rgba(path: str, rgba: np.ndarray) -> None:
    """Write float32 [0,1] (H, W, 4) RGBA array to a compact compressed PNG."""
    h, w, _ = rgba.shape
    u8 = np.clip(np.rint(rgba * 255.0), 0, 255).astype(np.uint8)
    raw = b"".join(b"\x00" + u8[y].tobytes() for y in range(h))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b"")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(png)


def hex_rgb(s: str) -> tuple[float, float, float]:
    s = s.lstrip("#")
    return (int(s[0:2], 16) / 255.0, int(s[2:4], 16) / 255.0, int(s[4:6], 16) / 255.0)


def over(dst: np.ndarray, rgb: tuple[float, float, float], cov: np.ndarray) -> None:
    """Porter-Duff source-over composite of a constant straight RGB with alpha mask cov."""
    sa = np.clip(cov, 0.0, 1.0)[..., None]
    da = dst[..., 3:4]
    out_a = sa + da * (1.0 - sa)
    safe_a = np.maximum(out_a, 1e-6)
    col = np.array(rgb, dtype=np.float32).reshape(1, 1, 3)
    dst[..., :3] = (col * sa + dst[..., :3] * da * (1.0 - sa)) / safe_a
    dst[..., 3:4] = out_a


def smoothstep(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def make_grid(w: int, h: int) -> tuple[np.ndarray, np.ndarray]:
    xs = np.arange(w, dtype=np.float32) + 0.5
    ys = np.arange(h, dtype=np.float32) + 0.5
    return np.meshgrid(xs, ys)


def draw_segment(
    dst: np.ndarray,
    X: np.ndarray,
    Y: np.ndarray,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    width: float,
    rgb: tuple[float, float, float],
    alpha: float = 1.0,
) -> None:
    dx, dy = x1 - x0, y1 - y0
    l2 = dx * dx + dy * dy + 1e-6
    t = np.clip(((X - x0) * dx + (Y - y0) * dy) / l2, 0.0, 1.0)
    px, py = x0 + t * dx, y0 + t * dy
    d = np.hypot(X - px, Y - py)
    hw = width * 0.5
    cov = (1.0 - smoothstep(hw - 0.7, hw + 0.7, d)) * alpha
    over(dst, rgb, cov)


def draw_rect_aa(
    dst: np.ndarray,
    X: np.ndarray,
    Y: np.ndarray,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    rgb: tuple[float, float, float],
    alpha: float = 1.0,
) -> None:
    cx = np.clip(X - x0 + 0.5, 0.0, 1.0) * np.clip(x1 - X + 0.5, 0.0, 1.0)
    cy = np.clip(Y - y0 + 0.5, 0.0, 1.0) * np.clip(y1 - Y + 0.5, 0.0, 1.0)
    over(dst, rgb, cx * cy * alpha)


def draw_circle(
    dst: np.ndarray,
    X: np.ndarray,
    Y: np.ndarray,
    cx: float,
    cy: float,
    r: float,
    rgb: tuple[float, float, float],
    alpha: float = 1.0,
    glow: float = 0.0,
) -> None:
    d = np.hypot(X - cx, Y - cy)
    if glow > 0.0:
        g = np.exp(-((d / glow) ** 2)) * alpha * 0.55
        over(dst, rgb, g)
    cov = (1.0 - smoothstep(r - 0.7, r + 0.7, d)) * alpha
    over(dst, rgb, cov)


def draw_dashed_hline(
    dst: np.ndarray,
    X: np.ndarray,
    Y: np.ndarray,
    y: float,
    x0: float,
    x1: float,
    rgb: tuple[float, float, float],
    alpha: float,
    dash: float = 6.0,
    gap: float = 6.0,
    width: float = 1.2,
) -> None:
    cy = 1.0 - smoothstep(width * 0.5 - 0.5, width * 0.5 + 0.5, np.abs(Y - y))
    cx = ((X >= x0) & (X <= x1)).astype(np.float32)
    phase = np.mod(X - x0, dash + gap)
    dm = (phase < dash).astype(np.float32)
    over(dst, rgb, cy * cx * dm * alpha)


def build_logo(is_dark: bool) -> np.ndarray:
    """Hexagonal interlocking node icon matching the top-left SMART emblem."""
    s = 96
    img = np.zeros((s, s, 4), dtype=np.float32)
    X, Y = make_grid(s, s)
    cx = cy = s * 0.5
    c_main = hex_rgb("#38c8ff") if is_dark else hex_rgb("#1c84e8")
    c_hi = hex_rgb("#9ce8ff") if is_dark else hex_rgb("#48b8ff")
    r_out, r_in = 36.0, 20.0
    pts_out = [(cx + r_out * math.cos(math.radians(60 * i - 30)), cy + r_out * math.sin(math.radians(60 * i - 30))) for i in range(6)]
    pts_in = [(cx + r_in * math.cos(math.radians(60 * i - 30)), cy + r_in * math.sin(math.radians(60 * i - 30))) for i in range(6)]
    for i in range(6):
        x0, y0 = pts_out[i]
        x1, y1 = pts_out[(i + 1) % 6]
        draw_segment(img, X, Y, x0, y0, x1, y1, 4.2, c_main, 0.92)
        ix0, iy0 = pts_in[i]
        ix1, iy1 = pts_in[(i + 1) % 6]
        draw_segment(img, X, Y, ix0, iy0, ix1, iy1, 3.0, c_hi, 0.85)
        draw_segment(img, X, Y, x0, y0, ix0, iy0, 2.8, c_main, 0.78)
        draw_circle(img, X, Y, x0, y0, 4.4, c_hi, 0.98, glow=9.0 if is_dark else 0.0)
    draw_circle(img, X, Y, cx, cy, 5.5, c_hi, 0.98, glow=11.0 if is_dark else 0.0)
    return img


def build_area_wave(is_dark: bool, phase: float = 0.0) -> np.ndarray:
    """Mirrored diverging vertical-bar waveform histogram (bottom-left panel 1)."""
    w, h = 656, 360
    img = np.zeros((h, w, 4), dtype=np.float32)
    X, Y = make_grid(w, h)
    grid_col = hex_rgb("#9ec5f0") if is_dark else hex_rgb("#52647c")
    axis_col = hex_rgb("#d0e4ff") if is_dark else hex_rgb("#34445a")
    up_bot = np.array(hex_rgb("#1c6ef2" if is_dark else "#2060e8"), dtype=np.float32)
    up_top = np.array(hex_rgb("#48d0ff" if is_dark else "#4a92ff"), dtype=np.float32)
    dn_col = hex_rgb("#7d92ad" if is_dark else "#5a6678")

    pad_l, pad_r, pad_t, pad_b = 18.0, 18.0, 24.0, 24.0
    mid_y = h * 0.54
    for frac in (-0.82, -0.42, 0.42, 0.82):
        gy = mid_y + frac * (h * 0.40)
        draw_dashed_hline(img, X, Y, gy, pad_l, w - pad_r, grid_col, 0.24 if is_dark else 0.26, 5.0, 6.0, 1.3)

    n = 68
    span = w - pad_l - pad_r
    step = span / n
    bw = step * 0.62
    t = np.linspace(0.0, 1.0, n)
    up_vals = (
        0.34
        + 0.26 * np.sin(t * 2.0 * math.pi * 1.45 + 0.35 + phase)
        + 0.14 * np.cos(t * 2.0 * math.pi * 3.1 - 0.8 - phase * 0.7)
        + 0.12 * np.exp(-((t - ((0.12 + phase * 0.15) % 0.85)) / 0.10) ** 2)
        + 0.22 * np.exp(-((t - ((0.78 - phase * 0.12) % 0.88)) / 0.14) ** 2)
        + 0.04 * np.sin(t * 47.0 + phase * 3.0)
    )
    up_vals = np.clip(up_vals, 0.08, 0.96)
    dn_vals = (
        0.22
        + 0.28 * np.exp(-((t - ((0.52 + phase * 0.11) % 0.86)) / 0.18) ** 2)
        + 0.14 * np.exp(-((t - ((0.84 - phase * 0.18) % 0.88)) / 0.12) ** 2)
        + 0.06 * np.cos(t * 29.0 + 0.5 + phase)
    )
    dn_vals = np.clip(dn_vals, 0.06, 0.82)

    max_up = mid_y - pad_t
    max_dn = h - pad_b - mid_y
    for i in range(n):
        x0 = pad_l + i * step + (step - bw) * 0.5
        x1 = x0 + bw
        uh = float(up_vals[i]) * max_up
        dh = float(dn_vals[i]) * max_dn
        c_bar = tuple((up_bot * (1.0 - up_vals[i]) + up_top * up_vals[i]).tolist())
        draw_rect_aa(img, X, Y, x0, mid_y - uh, x1, mid_y - 1.5, c_bar, 0.86 if is_dark else 0.88)
        # Bright cap pixel on top of each bar
        draw_rect_aa(img, X, Y, x0, mid_y - uh, x1, mid_y - uh + 3.0, tuple(up_top.tolist()), 0.98)
        draw_rect_aa(img, X, Y, x0, mid_y + 1.5, x1, mid_y + dh, dn_col, 0.48 if is_dark else 0.56)

    draw_segment(img, X, Y, pad_l, mid_y, w - pad_r, mid_y, 2.0, axis_col, 0.58 if is_dark else 0.62)
    return img


def build_step_bar(is_dark: bool, seed: int = 42, split: float = 0.55) -> np.ndarray:
    """Dual-series stepped skyline histogram (bottom-left panel 2)."""
    w, h = 656, 300
    img = np.zeros((h, w, 4), dtype=np.float32)
    X, Y = make_grid(w, h)
    grid_col = hex_rgb("#9ec5f0") if is_dark else hex_rgb("#52647c")
    c_warm = hex_rgb("#f59b2a" if is_dark else "#ef3c36")
    c_warm_hi = hex_rgb("#ffd278" if is_dark else "#ff7a74")
    c_cool = hex_rgb("#5b7391" if is_dark else "#7f8da0")

    pad_l, pad_r, pad_t, pad_b = 18.0, 18.0, 22.0, 22.0
    base_y = h - pad_b
    usable = base_y - pad_t
    for frac in (0.25, 0.50, 0.75, 1.0):
        draw_dashed_hline(img, X, Y, base_y - frac * usable, pad_l, w - pad_r, grid_col, 0.22, 5.0, 6.0, 1.2)

    n = 48
    step = (w - pad_l - pad_r) / n
    t = np.linspace(0.0, 1.0, n)
    rng = np.random.default_rng(seed)
    warm = np.clip(0.32 + 0.34 * np.exp(-((t - 0.16) / 0.14) ** 2) + 0.18 * rng.random(n), 0.14, 0.88)
    cool = np.clip(0.28 + 0.30 * np.exp(-((t - 0.72) / 0.22) ** 2) + 0.20 * rng.random(n), 0.12, 0.78)
    if is_dark:
        warm = np.where(t < split, warm * 0.95, warm * 0.45)
        cool = np.where(t >= split - 0.10, cool * 0.96, cool * 0.55)
    else:
        # Coral-red peak block on far left (0..0.24), cool grey histogram across right
        warm = np.where(t < 0.22, 0.58 + 0.26 * rng.random(n), 0.08 + 0.10 * rng.random(n))
        cool = np.where(t >= 0.18, 0.36 + 0.34 * rng.random(n), 0.12 + 0.08 * rng.random(n))

    for i in range(n):
        x0 = pad_l + i * step
        x1 = x0 + step - 1.4
        ch = float(cool[i]) * usable
        wh = float(warm[i]) * usable
        draw_rect_aa(img, X, Y, x0, base_y - ch, x1, base_y, c_cool, 0.52 if is_dark else 0.58)
        draw_rect_aa(img, X, Y, x0, base_y - wh, x1, base_y, c_warm, 0.68 if is_dark else 0.76)
        draw_rect_aa(img, X, Y, x0, base_y - wh, x1, base_y - wh + 3.0, c_warm_hi, 0.96)

    draw_segment(img, X, Y, pad_l, base_y, w - pad_r, base_y, 2.0, grid_col, 0.55)
    return img


def build_trend_line(
    is_dark: bool,
    pts_a: list[float] | None = None,
    pts_b: list[float] | None = None,
    pts_c: list[float] | None = None,
) -> np.ndarray:
    """Multi-series fine trend polyline chart over subtle grid (mid-right panel)."""
    w, h = 656, 360
    img = np.zeros((h, w, 4), dtype=np.float32)
    X, Y = make_grid(w, h)
    grid_col = hex_rgb("#9ec5f0") if is_dark else hex_rgb("#52647c")
    c_a = hex_rgb("#48c6ff" if is_dark else "#2064e8")
    c_b = hex_rgb("#8ca8c8" if is_dark else "#5a687c")
    c_c = hex_rgb("#f5a638" if is_dark else "#e6463a")

    pad_l, pad_r, pad_t, pad_b = 20.0, 20.0, 22.0, 24.0
    bw, bh = w - pad_l - pad_r, h - pad_t - pad_b
    for k in range(5):
        gy = pad_t + bh * (k / 4.0)
        draw_dashed_hline(img, X, Y, gy, pad_l, w - pad_r, grid_col, 0.24, 1.0, 0.0, 1.2)
    for k in range(6):
        gx = pad_l + bw * (k / 5.0)
        draw_segment(img, X, Y, gx, pad_t, gx, h - pad_b, 1.1, grid_col, 0.16)

    # Shaded mid-band
    draw_rect_aa(img, X, Y, pad_l, pad_t + bh * 0.56, w - pad_r, h - pad_b, c_a, 0.08 if is_dark else 0.09)

    pts_a = pts_a or [0.28, 0.36, 0.31, 0.44, 0.39, 0.52, 0.46, 0.61, 0.55, 0.68, 0.64, 0.74, 0.69, 0.78, 0.82]
    pts_b = pts_b or [0.18, 0.24, 0.29, 0.25, 0.34, 0.31, 0.38, 0.35, 0.43, 0.40, 0.48, 0.44, 0.51, 0.49, 0.54]
    pts_c = pts_c or [0.46, 0.42, 0.48, 0.51, 0.45, 0.49, 0.54, 0.50, 0.58, 0.52, 0.56, 0.61, 0.57, 0.62, 0.60]

    def plot_series(vals: list[float], col: tuple[float, float, float], lw: float, alpha: float, fill_a: float) -> None:
        xs = [pad_l + bw * (i / (len(vals) - 1)) for i in range(len(vals))]
        ys = [pad_t + bh * (1.0 - v) for v in vals]
        if fill_a > 0.0:
            curve_y = np.interp(X, xs, ys)
            mask = (X >= pad_l) & (X <= w - pad_r) & (Y >= curve_y) & (Y <= h - pad_b)
            grad = np.clip(1.0 - (Y - curve_y) / (bh * 0.65), 0.0, 1.0)
            over(img, col, mask.astype(np.float32) * grad * fill_a)
        for i in range(len(vals) - 1):
            draw_segment(img, X, Y, xs[i], ys[i], xs[i + 1], ys[i + 1], lw, col, alpha)
        for i in (0, 4, 9, len(vals) - 1):
            draw_circle(img, X, Y, xs[i], ys[i], 3.8, col, 0.96, glow=8.0 if is_dark else 0.0)

    plot_series(pts_b, c_b, 2.0, 0.72, 0.0)
    plot_series(pts_c, c_c, 2.0, 0.78, 0.0)
    plot_series(pts_a, c_a, 3.0, 0.96, 0.24 if is_dark else 0.20)
    return img


def draw_arc_gauge(
    dst: np.ndarray,
    X: np.ndarray,
    Y: np.ndarray,
    cx: float,
    cy: float,
    r: float,
    thick: float,
    frac: float,
    col_fg: tuple[float, float, float],
    col_bg: tuple[float, float, float],
    is_dark: bool,
) -> None:
    dx, dy = X - cx, Y - cy
    d = np.hypot(dx, dy)
    # Sweep 240 deg starting at 150 deg (bottom-left) clockwise to 390 deg (bottom-right)
    ang = np.mod(np.degrees(np.arctan2(dy, dx)) - 150.0, 360.0)
    ring = 1.0 - smoothstep(thick * 0.5 - 0.8, thick * 0.5 + 0.8, np.abs(d - r))
    in_track = (ang <= 240.0).astype(np.float32)
    over(dst, col_bg, ring * in_track * (0.28 if is_dark else 0.32))
    sweep = 240.0 * frac
    in_fg = (ang <= sweep).astype(np.float32)
    if is_dark:
        glow_ring = np.exp(-(((d - r) / (thick * 0.95)) ** 2)) * in_fg * 0.40
        over(dst, col_fg, glow_ring)
    over(dst, col_fg, ring * in_fg * 0.96)
    # End cap dot
    ea = math.radians(150.0 + sweep)
    draw_circle(dst, X, Y, cx + r * math.cos(ea), cy + r * math.sin(ea), thick * 0.58, col_fg, 1.0, glow=8.0 if is_dark else 0.0)
    # Tick marks outside arc
    for k in range(13):
        ta = math.radians(150.0 + k * 20.0)
        tlen = 8.0 if k % 3 == 0 else 4.5
        draw_segment(
            dst, X, Y,
            cx + (r + thick * 0.72) * math.cos(ta), cy + (r + thick * 0.72) * math.sin(ta),
            cx + (r + thick * 0.72 + tlen) * math.cos(ta), cy + (r + thick * 0.72 + tlen) * math.sin(ta),
            1.8, col_bg, 0.55,
        )


def build_gauges(
    is_dark: bool,
    frac_a: float = 0.74,
    frac_b: float = 0.61,
    bar_vals: tuple[float, float, float] = (0.82, 0.64, 0.91),
) -> np.ndarray:
    """Twin circular arc gauges + 3 sleek telemetry progress bars (bottom-right panel)."""
    w, h = 656, 250
    img = np.zeros((h, w, 4), dtype=np.float32)
    X, Y = make_grid(w, h)
    c_cyan = hex_rgb("#38c4ff" if is_dark else "#2064e8")
    c_warm = hex_rgb("#f5a030" if is_dark else "#e84038")
    c_trk = hex_rgb("#9ec2ea" if is_dark else "#4c5c72")

    draw_arc_gauge(img, X, Y, 118.0, 128.0, 72.0, 12.0, frac_a, c_cyan, c_trk, is_dark)
    draw_arc_gauge(img, X, Y, 304.0, 128.0, 72.0, 12.0, frac_b, c_warm, c_trk, is_dark)

    bx0, bx1 = 418.0, 636.0
    bw = bx1 - bx0
    for idx, (val, col) in enumerate(((bar_vals[0], c_cyan), (bar_vals[1], c_warm), (bar_vals[2], c_cyan))):
        by = 68.0 + idx * 58.0
        draw_rect_aa(img, X, Y, bx0, by - 5.0, bx1, by + 5.0, c_trk, 0.25 if is_dark else 0.28)
        fx = bx0 + bw * val
        draw_rect_aa(img, X, Y, bx0, by - 5.0, fx, by + 5.0, col, 0.90)
        draw_circle(img, X, Y, fx, by, 7.5, col, 1.0, glow=10.0 if is_dark else 0.0)
    return img


def build_eq_strip(is_dark: bool) -> np.ndarray:
    """Mini telemetry equalizer strip between the two left KPI values (427 |||| 639)."""
    w, h = 240, 56
    img = np.zeros((h, w, 4), dtype=np.float32)
    X, Y = make_grid(w, h)
    c_cyan = hex_rgb("#48d0ff" if is_dark else "#2064e8")
    c_dim = hex_rgb("#7892b2" if is_dark else "#64748b")
    heights = [0.42, 0.84, 0.60, 0.95, 0.48, 0.72, 0.90, 0.36, 0.78, 0.66, 0.50, 0.86, 0.44]
    cy = h * 0.5
    step = (w - 20.0) / len(heights)
    for i, hv in enumerate(heights):
        x0 = 10.0 + i * step + 2.0
        x1 = x0 + step - 6.0
        hh = hv * (h * 0.42)
        draw_rect_aa(img, X, Y, x0, cy - hh, x1, cy + hh, c_cyan if i % 3 != 0 else c_dim, 0.88)
    return img


def build_day_table_bg(row_count: int = 6) -> np.ndarray:
    """Airy frosted-white horizontal rule backdrop sized exactly to `row_count` rows."""
    w = 656
    hdr_h = 68.0
    row_h = 68.5
    h = int(round(hdr_h + row_count * row_h))
    img = np.zeros((h, w, 4), dtype=np.float32)
    X, Y = make_grid(w, h)
    draw_rect_aa(img, X, Y, 0, 0, w, h, hex_rgb("#ffffff"), 0.78)
    draw_rect_aa(img, X, Y, 0, 0, w, hdr_h, hex_rgb("#e4edf8"), 0.92)
    draw_rect_aa(img, X, Y, 0, 0, w, 4, hex_rgb("#2460e6"), 0.85)
    for r in range(row_count):
        y0 = hdr_h + r * row_h
        if r % 2 == 1:
            draw_rect_aa(img, X, Y, 0, y0, w, y0 + row_h, hex_rgb("#eef4fb"), 0.62)
        draw_segment(img, X, Y, 0, y0 + row_h, w, y0 + row_h, 1.3, hex_rgb("#b8c6d8"), 0.48)
    return img


def draw_rounded_box(
    dst: np.ndarray,
    X: np.ndarray,
    Y: np.ndarray,
    cx: float,
    cy: float,
    hx: float,
    hy: float,
    r: float,
    fill_rgb: tuple[float, float, float],
    fill_a: float,
    border_rgb: tuple[float, float, float],
    border_a: float,
    border_w: float = 2.0,
) -> None:
    qx = np.abs(X - cx) - (hx - r)
    qy = np.abs(Y - cy) - (hy - r)
    d = np.hypot(np.maximum(qx, 0.0), np.maximum(qy, 0.0)) + np.minimum(np.maximum(qx, qy), 0.0) - r
    fill = (1.0 - smoothstep(-0.8, 0.8, d)) * fill_a
    over(dst, fill_rgb, fill)
    ring = (1.0 - smoothstep(border_w * 0.5 - 0.7, border_w * 0.5 + 0.7, np.abs(d + border_w * 0.5))) * border_a
    over(dst, border_rgb, ring)


def build_toolbar_icon(kind: str, is_dark: bool, active: bool = False) -> np.ndarray:
    """Crisp 96x96 (2x retina) floating vertical toolbar icon button matching BV1Vo8QzcEW5."""
    s = 96
    img = np.zeros((s, s, 4), dtype=np.float32)
    X, Y = make_grid(s, s)
    cx = cy = s * 0.5
    if is_dark:
        bg = hex_rgb("#0b1a2e") if not active else hex_rgb("#112c4d")
        bd = hex_rgb("#48c8ff") if active else hex_rgb("#7ab8f0")
        fg = hex_rgb("#e8f6ff") if active else hex_rgb("#b8d8f8")
        draw_rounded_box(img, X, Y, cx, cy, 42.0, 42.0, 14.0, bg, 0.82, bd, 0.86 if active else 0.44, 2.6 if active else 1.8)
    else:
        bg = hex_rgb("#ffffff") if not active else hex_rgb("#e6f0ff")
        bd = hex_rgb("#2060e8") if active else hex_rgb("#8aa0bc")
        fg = hex_rgb("#1a4fd0") if active else hex_rgb("#2c3c52")
        draw_rounded_box(img, X, Y, cx, cy, 42.0, 42.0, 14.0, bg, 0.88, bd, 0.84 if active else 0.52, 2.4 if active else 1.8)

    if kind == "sun":
        d = np.hypot(X - cx, Y - cy)
        ring = 1.0 - smoothstep(1.2, 2.8, np.abs(d - 10.5))
        over(img, fg, ring * 0.96)
        for k in range(8):
            a = k * (math.pi / 4.0)
            draw_segment(img, X, Y, cx + 16.5 * math.cos(a), cy + 16.5 * math.sin(a),
                         cx + 22.5 * math.cos(a), cy + 22.5 * math.sin(a), 3.2, fg, 0.95)
    elif kind == "moon":
        d1 = np.hypot(X - (cx - 1.0), Y - cy)
        d2 = np.hypot(X - (cx + 8.5), Y - (cy - 7.0))
        mask = (1.0 - smoothstep(15.5, 17.5, d1)) * smoothstep(12.5, 14.5, d2)
        over(img, fg, mask * 0.96)
    elif kind == "tour":
        # Play triangle inside subtle orbit ring
        d = np.hypot(X - cx, Y - cy)
        ring = (1.0 - smoothstep(1.0, 2.5, np.abs(d - 22.0))) * 0.45
        over(img, fg, ring)
        p0, p1, p2 = (cx - 7.0, cy - 12.0), (cx - 7.0, cy + 12.0), (cx + 13.0, cy)
        def edge(a, b):
            return (X - a[0]) * (b[1] - a[1]) - (Y - a[1]) * (b[0] - a[0])
        tri = ((edge(p0, p1) >= -0.6) & (edge(p1, p2) >= -0.6) & (edge(p2, p0) >= -0.6)).astype(np.float32)
        over(img, fg, tri * 0.94)
        for a, b in ((p0, p1), (p1, p2), (p2, p0)):
            draw_segment(img, X, Y, a[0], a[1], b[0], b[1], 2.2, fg, 0.96)
    elif kind == "home":
        # Clean minimalist house/overview roof + frame
        draw_segment(img, X, Y, cx - 19.0, cy - 1.0, cx, cy - 18.0, 3.6, fg, 0.96)
        draw_segment(img, X, Y, cx, cy - 18.0, cx + 19.0, cy - 1.0, 3.6, fg, 0.96)
        draw_segment(img, X, Y, cx - 13.0, cy - 4.0, cx - 13.0, cy + 17.0, 3.4, fg, 0.95)
        draw_segment(img, X, Y, cx + 13.0, cy - 4.0, cx + 13.0, cy + 17.0, 3.4, fg, 0.95)
        draw_segment(img, X, Y, cx - 13.0, cy + 17.0, cx + 13.0, cy + 17.0, 3.4, fg, 0.95)
    elif kind in ("hud_on", "hud_off"):
        # Eye outline + pupil (slashed when HUD hidden)
        dx = (X - cx) / 22.0
        dy = (Y - cy) / 13.0
        curve_top = np.clip(1.0 - dx * dx, 0.0, 1.0)
        d_eye = np.abs(np.abs(dy) - curve_top) * 13.0
        in_x = (np.abs(dx) <= 1.02).astype(np.float32)
        over(img, fg, (1.0 - smoothstep(1.2, 2.8, d_eye)) * in_x * 0.95)
        draw_circle(img, X, Y, cx, cy, 5.8, fg, 0.96)
        if kind == "hud_off":
            draw_segment(img, X, Y, cx - 18.0, cy + 16.0, cx + 18.0, cy - 16.0, 3.8, fg, 0.96)
    return img


def main() -> None:
    # Dark panorama (night shift)
    write_png_rgba(os.path.join(OUT_DIR, "hud_logo_dark.png"), build_logo(True))
    write_png_rgba(os.path.join(OUT_DIR, "hud_dark_area.png"), build_area_wave(True, phase=0.0))
    write_png_rgba(os.path.join(OUT_DIR, "hud_dark_bar.png"), build_step_bar(True, seed=42, split=0.55))
    write_png_rgba(os.path.join(OUT_DIR, "hud_dark_line.png"), build_trend_line(True))
    write_png_rgba(os.path.join(OUT_DIR, "hud_dark_gauge.png"), build_gauges(True, 0.74, 0.61, (0.82, 0.64, 0.91)))
    write_png_rgba(os.path.join(OUT_DIR, "hud_eq_dark.png"), build_eq_strip(True))

    # Day white-model panorama (day shift — distinct telemetry curves & 81% / 68% gauges)
    write_png_rgba(os.path.join(OUT_DIR, "hud_logo_day.png"), build_logo(False))
    write_png_rgba(os.path.join(OUT_DIR, "hud_day_area.png"), build_area_wave(False, phase=1.4))
    write_png_rgba(os.path.join(OUT_DIR, "hud_day_bar.png"), build_step_bar(False, seed=108, split=0.22))
    write_png_rgba(
        os.path.join(OUT_DIR, "hud_day_line.png"),
        build_trend_line(
            False,
            pts_a=[0.38, 0.45, 0.51, 0.48, 0.59, 0.66, 0.62, 0.71, 0.76, 0.73, 0.81, 0.85, 0.82, 0.88, 0.91],
            pts_b=[0.24, 0.28, 0.33, 0.30, 0.37, 0.41, 0.39, 0.46, 0.49, 0.47, 0.53, 0.56, 0.54, 0.59, 0.62],
            pts_c=[0.52, 0.49, 0.55, 0.58, 0.54, 0.60, 0.64, 0.61, 0.67, 0.63, 0.69, 0.72, 0.70, 0.74, 0.73],
        ),
    )
    write_png_rgba(os.path.join(OUT_DIR, "hud_day_gauge.png"), build_gauges(False, 0.81, 0.68, (0.88, 0.72, 0.94)))
    write_png_rgba(os.path.join(OUT_DIR, "hud_eq_day.png"), build_eq_strip(False))
    write_png_rgba(os.path.join(OUT_DIR, "hud_day_table_bg.png"), build_day_table_bg(6))
    write_png_rgba(os.path.join(OUT_DIR, "hud_day_table_bg_6.png"), build_day_table_bg(6))
    write_png_rgba(os.path.join(OUT_DIR, "hud_day_table_bg_4.png"), build_day_table_bg(4))

    # Tank farm drill-down (distinct telemetry curves & 65% / 54% gauges matching live liquid levels)
    write_png_rgba(os.path.join(OUT_DIR, "hud_tf_area.png"), build_area_wave(True, phase=2.6))
    write_png_rgba(os.path.join(OUT_DIR, "hud_tf_bar.png"), build_step_bar(True, seed=217, split=0.38))
    write_png_rgba(
        os.path.join(OUT_DIR, "hud_tf_line.png"),
        build_trend_line(
            True,
            pts_a=[0.62, 0.60, 0.64, 0.63, 0.66, 0.65, 0.67, 0.64, 0.65, 0.66, 0.64, 0.65, 0.66, 0.65, 0.65],
            pts_b=[0.36, 0.39, 0.41, 0.43, 0.42, 0.44, 0.45, 0.44, 0.43, 0.45, 0.44, 0.44, 0.43, 0.44, 0.44],
            pts_c=[0.50, 0.52, 0.54, 0.53, 0.56, 0.55, 0.53, 0.55, 0.54, 0.53, 0.55, 0.54, 0.54, 0.55, 0.54],
        ),
    )
    write_png_rgba(os.path.join(OUT_DIR, "hud_tf_gauge.png"), build_gauges(True, 0.65, 0.54, (0.44, 0.78, 0.86)))

    # Bottom-right 4-icon floating vertical toolbar (dark + day + clean)
    write_png_rgba(os.path.join(OUT_DIR, "hud_tb_theme_dark.png"), build_toolbar_icon("sun", True, False))
    write_png_rgba(os.path.join(OUT_DIR, "hud_tb_theme_day.png"), build_toolbar_icon("moon", False, False))
    write_png_rgba(os.path.join(OUT_DIR, "hud_tb_tour_dark.png"), build_toolbar_icon("tour", True, False))
    write_png_rgba(os.path.join(OUT_DIR, "hud_tb_tour_day.png"), build_toolbar_icon("tour", False, False))
    write_png_rgba(os.path.join(OUT_DIR, "hud_tb_home_dark.png"), build_toolbar_icon("home", True, False))
    write_png_rgba(os.path.join(OUT_DIR, "hud_tb_home_day.png"), build_toolbar_icon("home", False, False))
    write_png_rgba(os.path.join(OUT_DIR, "hud_tb_hud_on_dark.png"), build_toolbar_icon("hud_on", True, True))
    write_png_rgba(os.path.join(OUT_DIR, "hud_tb_hud_off_dark.png"), build_toolbar_icon("hud_off", True, False))
    write_png_rgba(os.path.join(OUT_DIR, "hud_tb_hud_on_day.png"), build_toolbar_icon("hud_on", False, True))
    write_png_rgba(os.path.join(OUT_DIR, "hud_tb_hud_off_day.png"), build_toolbar_icon("hud_off", False, False))
    print(f"Generated HD HUD PNGs & toolbar icons in {OUT_DIR}")


if __name__ == "__main__":
    main()
