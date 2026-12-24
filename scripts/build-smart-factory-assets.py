#!/usr/bin/env python3
"""Blender 5.3.1 and Cycles Metal builder for the smart factory template.

Visual reference: Bilibili BV1Vo8QzcEW5. Keep v1 assets intact for saved projects.

Pipeline:
  1. Loads watertight Sculta 0.4.6 parametric hard-surface GLBs from scripts/smart_factory/raw/.
  2. Generates crisp high-res procedural textures (roads, parking bays, cyan river, vertical-slat
     golden fence, hyperbolic cooling-tower wireframe grids, tank-farm tech dot grid, smoke puff).
  3. Builds 3 complete scenes matching the video keyframes:
       - factory_dark  (00:01 / 00:09 / 00:16 / 00:21 / 00:26 / 00:34)
       - factory_day   (00:06 architectural white-model theme)
       - tank_farm     (00:11 tank farm drill-down sub-scene)
  4. Packs non-overlapping UV_1 (`UVMap_Bake`) and runs Cycles METAL GPU baking (2K ground GI,
     2K structures GI, plus standalone irradiance lightmaps).
  5. Exports self-contained GLB scenes + standalone animated truck GLBs + Cycles beauty renders +
     `.blend` sources + `scene_manifest.json` (Bevy Y-up coordinates) into backend/kits/smart-factory/v2/.
"""

import json
import math
import os
import sys
import time
import bpy
import bmesh
from mathutils import Euler, Matrix, Vector
import numpy as np

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------
SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(SCRIPT_DIR)
RAW_DIR = os.path.join(SCRIPT_DIR, "smart_factory", "raw")
BACKEND_DIR = os.path.join(REPO_ROOT, "backend\u200c")
sys.path.insert(0, SCRIPT_DIR)
from smart_factory import authoring, lighting, markings

OUT_DIR = os.path.join(BACKEND_DIR, "kits", "smart-factory", "v2")
TEX_DIR = os.path.join(OUT_DIR, "textures")
LM_DIR = os.path.join(OUT_DIR, "lightmaps")
RENDER_DIR = os.path.join(OUT_DIR, "renders")
BLEND_DIR = os.path.join(OUT_DIR, "blend")

for d in (OUT_DIR, TEX_DIR, LM_DIR, RENDER_DIR, BLEND_DIR):
    os.makedirs(d, exist_ok=True)

GROUND_SIZE = 340.0  # meters (-170..+170 in X and Y)
TANK_GROUND_W = 144.0
TANK_GROUND_H = 112.0

SAMPLES_BAKE = int(os.environ.get("SF_BAKE_SAMPLES", "64"))
SAMPLES_RENDER = int(os.environ.get("SF_RENDER_SAMPLES", "36"))
SKIP_RENDERS = os.environ.get("SF_SKIP_RENDERS", "0") == "1"
ONLY_SCENE = os.environ.get("SF_ONLY_SCENE", "").strip()
if ONLY_SCENE not in {"", "dark", "day", "tank", "gate", "trucks"}:
    raise ValueError(f"Unknown SF_ONLY_SCENE {ONLY_SCENE!r}")


def bl_to_bevy(pt):
    """Convert Blender Z-up (x, y, z) to glTF/Bevy Y-up (x, z, -y)."""
    return [round(float(pt[0]), 3), round(float(pt[2]), 3), round(float(-pt[1]), 3)]


def srgb_to_lin(c):
    a = np.asarray(c, dtype=np.float32)
    return np.where(a <= 0.04045, a / 12.92, np.power(np.clip((a + 0.055) / 1.055, 0.0, 10.0), 2.4))


def lin_to_srgb(c):
    a = np.clip(np.asarray(c, dtype=np.float32), 0.0, 1.0)
    return np.where(a <= 0.0031308, a * 12.92, 1.055 * np.power(a, 1.0 / 2.4) - 0.055)


def hex_lin(h, alpha=1.0):
    h = h.lstrip("#")
    r, g, b = (int(h[i:i + 2], 16) / 255.0 for i in (0, 2, 4))
    lr, lg, lb = (float(x) for x in srgb_to_lin([r, g, b]))
    return (lr, lg, lb, float(alpha))


def save_rgba_png(name, arr_srgb_u8, path):
    """Save (H, W, 4) uint8 sRGB image via Blender (flips Y so row 0 = bottom for Blender UV)."""
    h, w, _ = arr_srgb_u8.shape
    flipped = np.flipud(arr_srgb_u8)
    img = bpy.data.images.new(name, width=w, height=h, alpha=True, float_buffer=False)
    img.colorspace_settings.name = "sRGB"
    img.pixels.foreach_set((flipped.astype(np.float32) / 255.0).ravel())
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)
    return path


def load_image(path, colorspace="sRGB"):
    img = bpy.data.images.load(path, check_existing=True)
    img.colorspace_settings.name = colorspace
    try:
        img.pack()
    except Exception:
        pass
    return img


# ---------------------------------------------------------------------------
# Procedural Texture Generators (NumPy, deterministic, fast)
# ---------------------------------------------------------------------------
def value_noise_2d(xx, yy, seed=0):
    """Smooth tileable-friendly 2D value noise."""
    ix = np.floor(xx).astype(np.int64)
    iy = np.floor(yy).astype(np.int64)
    fx = xx - ix
    fy = yy - iy
    ux = fx * fx * (3.0 - 2.0 * fx)
    uy = fy * fy * (3.0 - 2.0 * fy)

    def h(a, b):
        n = (a * 374761393 + b * 668265263 + seed * 1442695041) & 0xFFFFFFFF
        n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
        return ((n ^ (n >> 16)) & 0xFFFFFF) / float(0x1000000)

    n00 = h(ix, iy)
    n10 = h(ix + 1, iy)
    n01 = h(ix, iy + 1)
    n11 = h(ix + 1, iy + 1)
    return (n00 * (1 - ux) + n10 * ux) * (1 - uy) + (n01 * (1 - ux) + n11 * ux) * uy


def fbm_2d(xx, yy, octaves=5, seed=0):
    val = np.zeros_like(xx, dtype=np.float32)
    amp = 0.5
    freq = 1.0
    for o in range(octaves):
        val += amp * value_noise_2d(xx * freq, yy * freq, seed=seed + o * 31)
        freq *= 2.05
        amp *= 0.5
    return val


def sd_rounded_box(px, py, cx, cy, hx, hy, r):
    qx = np.abs(px - cx) - (hx - r)
    qy = np.abs(py - cy) - (hy - r)
    return np.hypot(np.maximum(qx, 0.0), np.maximum(qy, 0.0)) + np.minimum(np.maximum(qx, qy), 0.0) - r


def sd_segment(px, py, ax, ay, bx, by):
    pax = px - ax
    pay = py - ay
    bax = bx - ax
    bay = by - ay
    denom = max(bax * bax + bay * bay, 1e-8)
    h = np.clip((pax * bax + pay * bay) / denom, 0.0, 1.0)
    return np.hypot(pax - bax * h, pay - bay * h)


def river_center_y(x):
    """Winding cyan river sweeping across the upper-back horizon (matches 00:09 & 00:19)."""
    return 155.0 - 1.43 * x + 4.4 * np.sin(x * 0.163 + 0.5) - 1.34 * np.cos(x * 0.39)


def generate_factory_ground_textures():
    """Generate 2048x2048 crisp ground albedo + roughness + emissive (river) for dark & day."""
    res = 2048
    half = GROUND_SIZE * 0.5
    xs = np.linspace(-half, half, res, dtype=np.float32)
    ys = np.linspace(half, -half, res, dtype=np.float32)  # row 0 = top (+Y)
    xx, yy = np.meshgrid(xs, ys)

    # Outer satin terrain & subtle grain
    grain = (fbm_2d(xx * 0.08, yy * 0.08, octaves=4, seed=7) - 0.5) * 0.03

    # --- Road masks ---
    # 1. Inner rounded loop around central compound (compound is [-26..26] x [-24..24])
    d_loop_outer = sd_rounded_box(xx, yy, 2.0, 0.0, 39.5, 37.5, 9.0)
    d_loop_inner = sd_rounded_box(xx, yy, 2.0, 0.0, 30.5, 28.5, 4.0)
    road_loop = (d_loop_outer <= 0.0) & (d_loop_inner >= 0.0)

    # 2. Outer arterial road on left (-X) and front (-Y) extending past frame
    road_front = (np.abs(yy + 44.0) <= 5.5) & (xx >= -48.0) & (xx <= 110.0)
    road_left = (np.abs(xx + 44.0) <= 5.0) & (yy >= -44.0) & (yy <= 28.0)
    # 3. Secondary back-right warehouse loop / apron
    d_wh_outer = sd_rounded_box(xx, yy, 38.0, 26.0, 22.0, 18.0, 7.0)
    d_wh_inner = sd_rounded_box(xx, yy, 38.0, 26.0, 14.5, 11.5, 4.0)
    road_wh = (d_wh_outer <= 0.0) & (d_wh_inner >= 0.0)
    # 4. East arterial road curving toward bottom-right
    road_east = (np.abs(xx - 64.0) <= 4.6) & (yy >= -55.0) & (yy <= 52.0)
    # 5. West spur road toward back-left
    road_west_top = (np.abs(yy - 27.0) <= 4.2) & (xx >= -110.0) & (xx <= -34.0)
    # 6. North road behind compound/tank farm
    road_north = (np.abs(yy - 34.0) <= 4.4) & (xx >= -38.0) & (xx <= 66.0)
    # Service road around the back of the tank yard. Keep the access road
    # clear of the loading platforms, including around its rounded bends.
    service = sd_rounded_box(xx, yy, 4.0, 50.0, 34.0, 17.0, 7.0)
    road_north |= np.abs(service) <= 4.0
    # 7. Driveway into main gate (X=10, Y=-24..-36)
    road_gate = (np.abs(xx - 10.0) <= 4.0) & (yy >= -38.0) & (yy <= -23.5)

    road_mask = (
        road_loop | road_front | road_left | road_wh | road_east
        | road_west_top | road_north | road_gate
    )

    # Central compound pad mask
    compound_mask = (np.abs(xx) <= 26.2) & (np.abs(yy) <= 24.2)
    # External pads
    pad_tank_farm = (xx >= 5.0) & (xx <= 30.0) & (yy >= 39.0) & (yy <= 57.5)
    pad_left_yard = (xx >= -22.5) & (xx <= -3.5) & (yy >= 40.0) & (yy <= 61.0)
    pad_wh_back = (xx >= 48.2) & (xx <= 59.3) & (yy >= -6.0) & (yy <= 29.0)

    # Road center dashed lines & solid edge curbs (full weight for day, crisp anti-aliased hairlines for dark)
    def build_road_lines(hw_scale=1.0, aa_width=0.0):
        buf = np.zeros((res, res), dtype=np.float32)

        def paint_mask(dist, hw, val):
            h = hw * hw_scale
            if aa_width > 0.0:
                return np.clip(1.0 - (dist - h) / aa_width, 0.0, 1.0) * val
            return np.where(dist <= h, val, 0.0).astype(np.float32)

        def draw_dashed_h(y0, x0, x1, period=4.6, duty=0.52, hw=0.14):
            seg = (xx >= x0) & (xx <= x1) & (((xx - x0) % period) < period * duty)
            w = np.where(seg, paint_mask(np.abs(yy - y0), hw, 1.0), 0.0)
            np.maximum(buf, w, out=buf)

        def draw_dashed_v(x0, y0, y1, period=4.6, duty=0.52, hw=0.14):
            seg = (yy >= y0) & (yy <= y1) & (((yy - y0) % period) < period * duty)
            w = np.where(seg, paint_mask(np.abs(xx - x0), hw, 1.0), 0.0)
            np.maximum(buf, w, out=buf)

        def draw_solid_h(y0, x0, x1, hw=0.13):
            seg = (xx >= x0) & (xx <= x1)
            w = np.where(seg, paint_mask(np.abs(yy - y0), hw, 0.85), 0.0)
            np.maximum(buf, w, out=buf)

        def draw_solid_v(x0, y0, y1, hw=0.13):
            seg = (yy >= y0) & (yy <= y1)
            w = np.where(seg, paint_mask(np.abs(xx - x0), hw, 0.85), 0.0)
            np.maximum(buf, w, out=buf)

        def draw_parking_row_h(x0, y0, count, stall_w=2.45, stall_d=5.1, open_neg_y=True):
            """Horizontal row of parking bays along X."""
            for i in range(count + 1):
                draw_solid_v(x0 + i * stall_w, y0, y0 + stall_d, hw=0.12)
            back_y = y0 + stall_d if open_neg_y else y0
            draw_solid_h(back_y, x0, x0 + count * stall_w, hw=0.13)

        def draw_parking_row_v(x0, y0, count, stall_w=2.5, stall_d=5.1, open_neg_x=True):
            for i in range(count + 1):
                draw_solid_h(y0 + i * stall_w, x0, x0 + stall_d, hw=0.12)
            back_x = x0 + stall_d if open_neg_x else x0
            draw_solid_v(back_x, y0, y0 + count * stall_w, hw=0.13)

        # Dashed road centerlines
        draw_dashed_h(-33.0, -30.0, 34.0)
        draw_dashed_h(33.2, -30.0, 62.0)
        draw_dashed_v(-33.0, -26.0, 26.0)
        draw_dashed_v(37.0, -26.0, 28.0)
        draw_dashed_h(-44.0, -40.0, 108.0)
        draw_dashed_v(-44.0, -38.0, 24.0)
        draw_dashed_h(27.0, -108.0, -36.0)
        draw_dashed_v(64.0, -50.0, 48.0)
        draw_dashed_h(67, -23, 31)
        draw_dashed_v(-30, 40, 60)
        draw_dashed_v(38, 40, 60)

        # Subtle outer road edge lines (rounded loop borders)
        d_curb = np.minimum(np.abs(d_loop_outer), np.abs(d_loop_inner))
        np.maximum(buf, paint_mask(d_curb, 0.16, 0.55), out=buf)
        # Front/left arterial curb lines
        draw_solid_h(-38.5, -39.0, 108.0, hw=0.12)
        draw_solid_h(-49.5, -49.0, 108.0, hw=0.12)
        draw_solid_v(-39.0, -39.0, 23.0, hw=0.12)
        draw_solid_v(-49.0, -49.0, 23.0, hw=0.12)

        # Parking bays matching 00:09 & 00:06!
        draw_parking_row_h(-6.5, -29.6, 5, stall_w=2.25, stall_d=4.8, open_neg_y=True)   # front-left of gate
        draw_parking_row_h(16.0, -29.6, 5, stall_w=2.25, stall_d=4.8, open_neg_y=True)   # front-right of gate
        draw_parking_row_h(-20.5, 25.0, 8, stall_w=2.3, stall_d=4.4, open_neg_y=False)   # back-left along north road
        draw_parking_row_v(42.2, 11.3, 7, stall_w=2.34, stall_d=5.4, open_neg_x=False)
        draw_parking_row_v(54.0, -27.0, 8, stall_w=2.34, stall_d=4.7, open_neg_x=True)
        draw_parking_row_h(7, 57.8, 9, stall_w=2.34, stall_d=4.15, open_neg_y=False)

        # Clear lines inside gate driveway and compound
        buf[compound_mask] = 0.0
        buf[(np.abs(xx - 10.0) <= 3.7) & (yy >= -38.0) & (yy <= -24.0)] = 0.0
        return buf

    lines = build_road_lines(hw_scale=1.0, aa_width=0.0)

    # Compound subtle dark tile grid
    cg_x = np.abs(((xx + 26.0) % 4.0) - 2.0) > 1.96
    cg_y = np.abs(((yy + 24.0) % 4.0) - 2.0) > 1.96
    comp_grid = compound_mask & (cg_x | cg_y)

    # Winding river mask (sweeps cleanly across back horizon and fades softly near outer skirt edge)
    ry = river_center_y(xx)
    r_half_w = 4.4 + 1.0 * np.sin(xx * 0.07 + 1.2)
    # Bend the headwater north through the valley rather than clipping
    # a straight, diagonal strip against the foot of the western ridge.
    bend = np.clip((yy - 47.0) / 20.0, 0, 1)
    bend = bend * bend * (3.0 - 2.0 * bend)
    rx = 66 + 10 * np.clip((yy - 70) / 76, 0, 1) + 1.85 * np.sin(yy * 0.16) + 0.5 * np.cos(yy * 0.31)
    d_river = np.abs((yy - ry) * (1 - bend) + (xx - rx) * 1.72 * bend)
    river_edge_fade = np.clip((half - np.abs(yy)) / 20.0, 0, 1) * np.clip((110.0 - xx) / 12.0, 0, 1)
    river_core = np.clip(1.0 - (d_river - r_half_w) / 0.9, 0.0, 1.0) * river_edge_fade
    river_glow = (np.clip(1.0 - d_river / (r_half_w + 4.2), 0.0, 1.0) ** 2.0) * river_edge_fade

    # Smooth radial edge fade so the 340x340 pad melts invisibly into the circular 780m outer skirt
    r_dist = np.hypot(xx, yy)
    pad_edge_blend = np.clip((r_dist - 122.0) / 44.0, 0.0, 1.0)
    pad_edge_blend = pad_edge_blend * pad_edge_blend * (3.0 - 2.0 * pad_edge_blend)

    # --- DARK THEME (continuous silky gunmetal-slate satin ground, delicate non-glowing hairlines) ---
    dark_outer = np.array([0.207, 0.235, 0.286], dtype=np.float32)
    dark_rgb = np.zeros((res, res, 3), dtype=np.float32)
    dark_rgb[:] = dark_outer + grain[..., None] * 0.20
    dark_rgb[road_mask] = np.array([0.256, 0.289, 0.355], dtype=np.float32) + grain[road_mask, None] * 0.14
    dark_rgb[pad_tank_farm | pad_left_yard | pad_wh_back] = np.array([0.13, 0.15, 0.19], dtype=np.float32)
    dark_rgb[compound_mask] = np.array([0.06, 0.07, 0.095], dtype=np.float32)
    dark_rgb[comp_grid] = np.array([0.08, 0.09, 0.12], dtype=np.float32)
    curb = np.minimum(np.abs(d_loop_inner), np.abs(d_loop_outer))
    curb[road_gate] = 12.0
    curb = np.minimum(curb, np.where(yy > 38.5, np.abs(np.abs(service) - 4.0), 100.0))
    dark_rgb *= (1.0 - 0.46 * np.exp(-curb * 2.7))[..., None]
    river_col_d = np.array([0.31, 0.62, 0.87], dtype=np.float32)
    dark_rgb = dark_rgb * (1.0 - river_core[..., None]) + river_col_d * river_core[..., None]
    dark_rgb = dark_rgb * (1.0 - pad_edge_blend[..., None] * (1.0 - river_core[..., None])) + dark_outer * (pad_edge_blend[..., None] * (1.0 - river_core[..., None]))
    rip = 0.90 + 0.10 * np.sin(xx * 0.45 + yy * 0.9)
    dark_em = np.zeros((res, res, 3), dtype=np.float32)
    dark_em += river_col_d * (river_core[..., None] * 0.88 * rip[..., None] + river_glow[..., None] * 0.26)

    dark_rgba = np.dstack([np.clip(dark_rgb * 255, 0, 255), np.full((res, res), 255)]).astype(np.uint8)
    dark_em_rgba = np.dstack([np.clip(dark_em * 255, 0, 255), np.full((res, res), 255)]).astype(np.uint8)

    # Roughness (G channel in glTF metallicRoughness, B = metallic): uniform satin across pad & skirt
    # Keep grazing specular broad when orbiting into the sun. Only the
    # separately modelled roof panels should carry sharp reflections.
    rough_d = np.full((res, res), 0.72, dtype=np.float32) + grain * 0.32
    rough_d[road_mask] = 0.67
    rough_d[compound_mask] = 0.51
    rough_d[river_core > 0.4] = 0.44
    rough_d = rough_d * (1.0 - pad_edge_blend) + 0.72 * pad_edge_blend
    metal_d = np.full((res, res), 0.16, dtype=np.float32)
    metal_d[road_mask] = 0.20
    metal_d[compound_mask] = 0.24
    metal_d = metal_d * (1.0 - pad_edge_blend) + 0.14 * pad_edge_blend
    mr_d = np.dstack([
        np.full((res, res), 255),
        np.clip(rough_d * 255, 0, 255),
        np.clip(metal_d * 255, 0, 255),
        np.full((res, res), 255),
    ]).astype(np.uint8)

    # --- DAY / WHITE-MODEL THEME ---
    day_outer = np.array([0.90, 0.915, 0.935], dtype=np.float32)
    day_rgb = np.zeros((res, res, 3), dtype=np.float32)
    day_rgb[:] = day_outer + grain[..., None] * 0.35
    day_rgb[road_mask] = np.array([0.84, 0.86, 0.89], dtype=np.float32)
    day_rgb[pad_tank_farm | pad_left_yard | pad_wh_back] = np.array([0.87, 0.89, 0.91], dtype=np.float32)
    day_rgb[compound_mask] = np.array([0.92, 0.93, 0.945], dtype=np.float32)
    day_rgb[comp_grid] = np.array([0.86, 0.88, 0.90], dtype=np.float32)
    line_col_l = np.array([0.52, 0.56, 0.62], dtype=np.float32)
    day_rgb = day_rgb * (1.0 - lines[..., None]) + line_col_l * lines[..., None]
    river_col_l = np.array([0.64, 0.77, 0.91], dtype=np.float32)
    day_rgb = day_rgb * (1.0 - river_core[..., None]) + river_col_l * river_core[..., None]
    day_rgb = day_rgb * (1.0 - pad_edge_blend[..., None] * (1.0 - river_core[..., None])) + day_outer * (pad_edge_blend[..., None] * (1.0 - river_core[..., None]))
    day_rgba = np.dstack([np.clip(day_rgb * 255, 0, 255), np.full((res, res), 255)]).astype(np.uint8)

    paths = {
        "dark_albedo": save_rgba_png("ground_dark_albedo", dark_rgba, os.path.join(TEX_DIR, "ground_dark_albedo.png")),
        "dark_emissive": save_rgba_png("ground_dark_emissive", dark_em_rgba, os.path.join(TEX_DIR, "ground_dark_emissive.png")),
        "dark_mr": save_rgba_png("ground_dark_mr", mr_d, os.path.join(TEX_DIR, "ground_dark_mr.png")),
        "day_albedo": save_rgba_png("ground_day_albedo", day_rgba, os.path.join(TEX_DIR, "ground_day_albedo.png")),
    }
    return paths


def generate_tower_grid_texture(filename, bottom_rgb, mid_rgb, top_rgb, line_rgb, nu=34, nv=18, lw=0.065, alpha_fill=0.88):
    """Crisp cylindrical holographic/architectural grid texture for hyperbolic cooling towers."""
    w, h = (128, 64) if filename.startswith("vessel_") else (1024, 512)
    u = np.linspace(0.0, 1.0, w, endpoint=False, dtype=np.float32)[None, :]
    v = np.linspace(1.0, 0.0, h, dtype=np.float32)[:, None]  # row 0 = top (v=1)
    b = np.array(bottom_rgb, dtype=np.float32)
    m = np.array(mid_rgb, dtype=np.float32)
    t = np.array(top_rgb, dtype=np.float32)
    lc = np.array(line_rgb, dtype=np.float32)

    low_t = np.clip(v / 0.55, 0.0, 1.0)[..., None]
    hi_t = np.clip((v - 0.55) / 0.45, 0.0, 1.0)[..., None]
    base = np.where(v[..., None] <= 0.55, b * (1 - low_t) + m * low_t, m * (1 - hi_t) + t * hi_t)

    du = np.abs(np.mod(u * nu + 0.5, 1.0) - 0.5)
    dv = np.abs(np.mod(v * nv + 0.5, 1.0) - 0.5)
    lu = np.clip(1.0 - (du - lw * 0.5) / (lw * 0.6), 0.0, 1.0)
    lv = np.clip(1.0 - (dv - lw * 0.45) / (lw * 0.55), 0.0, 1.0)
    grid = np.maximum(lu, lv)

    # Colour the shell beneath the mesh. The angular softbox gradients
    # provide volume in shadow while live PBR adds the moving highlights.
    if not filename.endswith("_day.png"):
        base = lighting.shell(base, u, v, filename)
    # Extra bright bottom foot rim & crisp top rim
    foot = np.exp(-v * 10.0) * 0.55
    rim = np.exp(-(1.0 - v) * 26.0) * 0.65
    rgb = base * (1.0 + foot[..., None]) + lc * (grid * 0.72 + rim)[..., None]
    if not filename.endswith("_day.png"):
        rgb = rgb * (1.0 - grid[..., None] * 0.83) + lc * grid[..., None] * 0.88
    if filename.startswith("vessel_"):
        # Smaller vessels occupy only 30–60 pixels in the overview. Their
        # grid needs fewer cells and a smoother edge than the tower wires.
        wire = np.maximum(np.exp(-np.square(du / 0.115)), np.exp(-np.square(dv / 0.101)))
        body = base * (1.0 + foot[..., None]) + lc * rim[..., None]
        rgb = body + (lc - body) * (0.48 * wire[..., None])
    alpha = np.clip(alpha_fill + grid * 0.35 + foot * 0.25 + rim * 0.30, 0.0, 1.0)
    rgba = np.dstack([np.clip(rgb * 255, 0, 255), np.clip(alpha * 255, 0, 255)]).astype(np.uint8)
    return save_rgba_png(filename, rgba, os.path.join(TEX_DIR, filename))


def generate_fence_slat_texture():
    """Golden vertical-slat perimeter fence texture (matches 00:16, 00:21, 00:26 close-ups)."""
    w, h = 512, 256
    u = np.linspace(0.0, 1.0, w, endpoint=False, dtype=np.float32)[None, :]
    v = np.linspace(1.0, 0.0, h, dtype=np.float32)[:, None]  # v=1 top, v=0 bottom
    n_slats = 26
    phase = np.mod(u * n_slats, 1.0)
    slat = np.clip(1.0 - (np.abs(phase - 0.5) - 0.24) / 0.12, 0.0, 1.0)
    # Rich amber-gold bright at thin top rail, tapering deeply into dark bronze toward ground
    grad = 0.14 + 0.86 * np.power(v, 0.86)
    top_bar = np.clip((v - 0.92) / 0.03, 0.0, 1.0)
    bot_bar = np.clip((0.06 - v) / 0.03, 0.0, 1.0)
    dark_gap = np.array([0.06, 0.064, 0.10], dtype=np.float32) + v[..., None] ** 2 * [0.48, 0.32, 0.12]
    gold_bot = np.array([0.56, 0.27, 0.04], dtype=np.float32)
    gold_top = np.array([0.99, 0.79, 0.42], dtype=np.float32)
    slat_col = (gold_bot * (1 - v[..., None]) + gold_top * v[..., None]) * grad[..., None]
    rgb = dark_gap * (1 - slat[..., None]) + slat_col * slat[..., None]
    rgb = rgb * (1 - top_bar[..., None]) + np.array([1.0, 0.80, 0.34]) * top_bar[..., None]
    rgb = rgb * (1 - bot_bar[..., None]) + np.array([0.22, 0.13, 0.03]) * bot_bar[..., None]
    rgba = np.dstack([np.clip(rgb * 255, 0, 255), np.full((h, w), 255)]).astype(np.uint8)
    dark_path = save_rgba_png("fence_gold", rgba, os.path.join(TEX_DIR, "fence_gold.png"))

    # Day white-model subtle vertical louver fence
    w_gap = np.array([0.76, 0.79, 0.83], dtype=np.float32)
    w_slat = np.array([0.95, 0.96, 0.97], dtype=np.float32)
    w_rgb = w_gap * (1 - slat[..., None]) + w_slat * slat[..., None]
    w_rgb = w_rgb * (1 - top_bar[..., None]) + np.array([0.98, 0.98, 0.99]) * top_bar[..., None]
    w_rgba = np.dstack([np.clip(w_rgb * 255, 0, 255), np.full((h, w), 255)]).astype(np.uint8)
    day_path = save_rgba_png("fence_day", w_rgba, os.path.join(TEX_DIR, "fence_day.png"))
    return dark_path, day_path


def generate_gallery_texture(filename, bottom_rgb, mid_rgb, top_rgb, line_rgb):
    """Translucent luminous glass-and-grid corridor bay texture (512x256 RGBA)."""
    w, h = 512, 256
    u = np.linspace(0.0, 1.0, w, endpoint=False, dtype=np.float32)[None, :]
    v = np.linspace(1.0, 0.0, h, dtype=np.float32)[:, None]
    b = np.array(bottom_rgb, dtype=np.float32)
    m = np.array(mid_rgb, dtype=np.float32)
    t = np.array(top_rgb, dtype=np.float32)
    lc = np.array(line_rgb, dtype=np.float32)

    low_t = np.clip(v / 0.5, 0.0, 1.0)[..., None]
    hi_t = np.clip((v - 0.5) / 0.5, 0.0, 1.0)[..., None]
    base = np.where(v[..., None] <= 0.5, b * (1.0 - low_t) + m * low_t, m * (1.0 - hi_t) + t * hi_t)

    # Fine luminous technical glass grid
    du = np.abs(np.mod(u * 8.0 + 0.5, 1.0) - 0.5)
    dv = np.abs(np.mod(v * 5.0 + 0.5, 1.0) - 0.5)
    lu = np.clip(1.0 - (du - 0.025) / 0.035, 0.0, 1.0)
    lv = np.clip(1.0 - (dv - 0.025) / 0.035, 0.0, 1.0)
    grid = np.maximum(lu, lv)

    # Bright translucent edge glow along bay frame + glowing inner horizontal conduit bands
    edge_u = np.exp(-np.minimum(u, 1.0 - u) * 14.0)
    edge_v = np.exp(-np.minimum(v, 1.0 - v) * 10.0)
    conduit = np.exp(-((v - 0.36) / 0.07) ** 2) * 0.45 + np.exp(-((v - 0.64) / 0.06) ** 2) * 0.35
    core = np.exp(-((v - 0.50) / 0.30) ** 2) * np.exp(-((u - 0.51) / 0.25) ** 4)
    rgb = base + lc * (grid * 0.052 + edge_u * 0.045 + edge_v * 0.13 + conduit * 0.28)[..., None]
    if "blue" in filename:
        # Keep the warm tube distinct from the cyan glazing on either side.
        rgb[..., 2] *= 1.0 - 0.74 * core
        rgb += core[..., None] * [0.95, 0.64, 0.0]
    else:
        rgb += core[..., None] * [0.24, 0.67, 0.024]
    alpha = np.clip(0.77 + grid * 0.14 + edge_u * 0.18 + edge_v * 0.14 + conduit * 0.18, 0.0, 0.98)
    rgba = np.dstack([np.clip(rgb * 255, 0, 255), np.clip(alpha * 255, 0, 255)]).astype(np.uint8)
    return save_rgba_png(filename, rgba, os.path.join(TEX_DIR, filename))


def generate_truck_glow_texture(filename, rgb):
    """Road reflection and a short contact shadow that move with the truck."""
    w, h = 256, 512
    xs = np.linspace(-1.0, 1.0, w, dtype=np.float32)
    ys = np.linspace(-1.0, 1.0, h, dtype=np.float32)
    xx, yy = np.meshgrid(xs, ys)
    # Elongated capsule-like falloff centered slightly under the trailer
    r2 = (xx / 0.62) ** 2 + ((yy + 0.04) / 0.68) ** 2
    glow = np.exp(-r2 * 1.3) * np.clip(1.0 - np.hypot(xx, yy), 0.0, 1.0) ** 0.45
    col = np.array(rgb, dtype=np.float32).reshape(1, 1, 3)
    out_rgb = np.clip(col * (0.78 + 0.35 * glow[..., None]) * 255.0, 0, 255)
    contact = np.exp(-((xx / 0.225) ** 4 + ((yy - 0.01) / 0.48) ** 6))
    out_rgb *= 1.0 - 0.982 * contact[..., None]
    out_a = np.maximum(glow * 0.77, contact * 0.95) * 255.0
    return save_rgba_png(filename, np.dstack([out_rgb, out_a]).astype(np.uint8), os.path.join(TEX_DIR, filename))


def generate_ridge_fade(is_dark):
    """Match the ground at the foot of each ridge, fading up to basalt."""
    t = np.clip(np.linspace(1.1, -0.1, 128, dtype=np.float32), 0, 1)
    ramp = (t * t * (3 - 2 * t))[:, None, None]
    rgba = np.full((128, 16, 4), [190, 199, 209, 255], dtype=np.uint8)
    if is_dark:
        # The night terrain writes depth. Match the apron without an alpha seam.
        rgba[..., :3] = (1.0 - ramp) * [53, 60, 73] + ramp * [16, 23, 34]
    else:
        rgba[..., 3] = (ramp[..., 0] * 255)
    name = "ridge_fade" if is_dark else "ridge_fade_day"
    return save_rgba_png(name, rgba, os.path.join(TEX_DIR, name + ".png"))


def horizon_material(name, colour, metallic, roughness, inner):
    """Feather a distant pad into the sky, including in nearly horizontal shots."""
    x = np.linspace(-1, 1, 256, dtype=np.float32)
    r = np.hypot(x, x[:, None])
    t = np.clip((0.96 - r) / (0.96 - inner), 0, 1)
    rgba = np.zeros((256, 256, 4), dtype=np.uint8)
    rgba[..., :3] = np.round(np.array(colour) * 255)
    rgba[..., 3] = np.round(t * t * (3 - 2 * t) * 255)
    path = save_rgba_png(name, rgba, os.path.join(TEX_DIR, name + ".png"))
    return make_mat(name, base_tex=load_image(path), metallic=metallic, roughness=roughness, blend=True)


def generate_cap_texture(cool):
    """Segmented steel roof with a radial wire grid and a polished rim."""
    axes = np.linspace(-1, 1, 128, dtype=np.float32)
    x, y = np.meshgrid(axes, axes)
    r = np.hypot(x, y)
    t = np.arctan2(y, x)
    ring = np.minimum(1, np.abs(np.sin(3 * np.pi * r)) / 0.37)
    sector = np.minimum(1, np.abs(np.sin(8 * t)) * r / 0.15)
    wire = np.maximum(0.45 * (1 - np.minimum(ring, sector)), np.clip((r - 0.88) / 0.075, 0, 1))
    colour = np.array([0.08, 0.30, 0.83] if cool else [0.95, 0.22, 0.12])
    edge = np.array([0.52, 0.91, 1.0] if cool else [1.0, 0.72, 0.54])
    shade = 0.76 + 0.22 * np.exp(-np.square((x + y * 0.4 - 0.16) * 2.75))
    rgb = colour * shade[..., None] * (1 - wire[..., None]) + edge * wire[..., None]
    name = "cap_blue" if cool else "cap_amber"
    rgba = np.dstack([rgb, np.ones_like(r)])
    return save_rgba_png(name, (255 * rgba).astype(np.uint8), os.path.join(TEX_DIR, name + ".png"))


def generate_tank_grid_texture():
    """Dark glossy tech dot-and-line floor grid for Tank Farm sub-scene (00:11) with edge fade."""
    w, h = 2048, 2048
    u = np.linspace(0.0, 1.0, w, endpoint=False, dtype=np.float32)[None, :]
    v = np.linspace(1.0, 0.0, h, dtype=np.float32)[:, None]
    nx, ny = 60, 47
    du = np.abs(np.mod(u * nx + 0.5, 1.0) - 0.5)
    dv = np.abs(np.mod(v * ny + 0.5, 1.0) - 0.5)
    lu = np.clip(1.0 - du / 0.016, 0.0, 1.0)
    lv = np.clip(1.0 - dv / 0.016, 0.0, 1.0)
    line = np.maximum(lu, lv)
    dot = np.exp(-(du * du + dv * dv) / (0.021 * 0.021))
    cross = np.maximum(lu * np.clip((0.076 - dv) * 58, 0, 1),
                       lv * np.clip((0.076 - du) * 58, 0, 1))
    dot = np.maximum(dot, cross)

    # Smooth elliptical edge fade so TankFarm_Ground melts into the circular 520m outer skirt
    rr = np.hypot((u - 0.5) * 2.0, (v - 0.5) * 2.0)
    edge_keep = 1.0 - np.clip((rr - 0.79) / 0.20, 0.0, 1.0)
    edge_keep = edge_keep * edge_keep * (3.0 - 2.0 * edge_keep)

    base = np.array([0.095, 0.115, 0.15], dtype=np.float32)
    lcol = np.array([0.22, 0.32, 0.48], dtype=np.float32)
    dcol = np.array([0.62, 0.78, 0.96], dtype=np.float32)
    rgb = base + (lcol * line[..., None] * 0.22 + dcol * dot[..., None] * 0.36) * edge_keep[..., None]
    em = (lcol * line[..., None] * 0.38 + dcol * dot[..., None] * 1.08) * edge_keep[..., None]
    alb_p = save_rgba_png(
        "tank_grid_albedo",
        np.dstack([np.clip(rgb * 255, 0, 255), np.full((h, w), 255)]).astype(np.uint8),
        os.path.join(TEX_DIR, "tank_grid_albedo.png"),
    )
    em_p = save_rgba_png(
        "tank_grid_emissive",
        np.dstack([np.clip(em * 255, 0, 255), np.full((h, w), 255)]).astype(np.uint8),
        os.path.join(TEX_DIR, "tank_grid_emissive.png"),
    )
    return alb_p, em_p


def generate_smoke_puff_texture():
    """Soft volumetric billowing cloud puff PNG (512x512 RGBA) working in both dark & day modes."""
    res = 512
    xs = np.linspace(-1.0, 1.0, res, dtype=np.float32)
    xx, yy = np.meshgrid(xs, xs)
    n = fbm_2d((xx + 3.1) * 3.6, (yy + 1.7) * 3.6, octaves=6, seed=42)
    r = np.hypot(xx, yy) + (n - 0.5) * 0.58
    # Multi-lobe billowing silhouette with smooth Gaussian core (no sharp polygon center)
    lobes = np.clip((0.80 - r) * 3.6, 0.0, 1.0)
    alpha = lobes * np.clip((n - 0.26) * 1.4, 0, 0.8) * np.clip((1.0 - np.hypot(xx, yy)) * 6.0, 0, 1)
    shade = np.clip(0.97 - 0.18 * yy + 0.32 * (n - 0.5), 0.72, 1.0)
    rgb = np.stack([shade, shade * 0.995, np.clip(shade * 1.01, 0, 1)], axis=-1)
    rgba = np.dstack([np.clip(rgb * 255, 0, 255), np.clip(alpha * 255, 0, 255)]).astype(np.uint8)
    return save_rgba_png("smoke_puff", rgba, os.path.join(TEX_DIR, "smoke_puff.png"))


# ---------------------------------------------------------------------------
# Blender Helpers
# ---------------------------------------------------------------------------
def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    bpy.context.preferences.filepaths.save_version = 0
    scene.cycles.device = "GPU"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"
    prefs.refresh_devices()
    for d in prefs.devices:
        d.use = (d.type == "METAL")
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.018
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 3
    scene.cycles.glossy_bounces = 1
    scene.cycles.transmission_bounces = 1
    scene.cycles.volume_bounces = 0
    scene.cycles.transparent_max_bounces = 6
    scene.cycles.use_denoising = True
    scene.view_settings.view_transform = "AgX" if "AgX" in [i.identifier for i in scene.view_settings.bl_rna.properties["view_transform"].enum_items] else "Filmic"
    scene.view_settings.exposure = 0.0
    return scene


def get_or_create_collection(name):
    if name in bpy.data.collections:
        return bpy.data.collections[name]
    col = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(col)
    return col


def link_obj(obj, col=None):
    target = col or bpy.context.scene.collection
    if obj.name not in target.objects:
        target.objects.link(obj)
    for c in list(obj.users_collection):
        if c != target:
            c.objects.unlink(obj)
    return obj


def make_mat(name, color="#222834", metallic=0.0, roughness=0.5, emissive=None, emissive_strength=0.0,
             alpha=1.0, base_tex=None, em_tex=None, mr_tex=None, blend=False, double_sided=False):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.use_backface_culling = not double_sided
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    if isinstance(color, str):
        bsdf.inputs["Base Color"].default_value = hex_lin(color)
    else:
        bsdf.inputs["Base Color"].default_value = (*srgb_to_lin(color).tolist(), 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Alpha"].default_value = alpha

    if base_tex is not None:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = base_tex
        uv = nt.nodes.new("ShaderNodeUVMap")
        uv.uv_map = "UVMap"
        nt.links.new(uv.outputs["UV"], tex.inputs["Vector"])
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        if blend:
            if alpha < 0.999:
                mul = nt.nodes.new("ShaderNodeMath")
                mul.operation = "MULTIPLY"
                mul.inputs[1].default_value = alpha
                nt.links.new(tex.outputs["Alpha"], mul.inputs[0])
                nt.links.new(mul.outputs["Value"], bsdf.inputs["Alpha"])
            else:
                nt.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])

    if mr_tex is not None:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = mr_tex
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(tex.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    if em_tex is not None:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = em_tex
        uv = nt.nodes.new("ShaderNodeUVMap")
        uv.uv_map = "UVMap"
        nt.links.new(uv.outputs["UV"], tex.inputs["Vector"])
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = emissive_strength if emissive_strength > 0 else 1.0
    elif emissive is not None and emissive_strength > 0.0:
        if isinstance(emissive, str):
            bsdf.inputs["Emission Color"].default_value = hex_lin(emissive)
        else:
            bsdf.inputs["Emission Color"].default_value = (*srgb_to_lin(emissive).tolist(), 1.0)
        bsdf.inputs["Emission Strength"].default_value = emissive_strength

    if hasattr(mat, "blend_method"):
        mat.blend_method = "BLEND" if (blend or alpha < 0.99) else "OPAQUE"
    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "BLENDED" if (blend or alpha < 0.99) else "DITHERED"
    return mat


def studio_metal(name, shape, colour, strength):
    rgb = lighting.metal_texture(shape)
    rgba = np.dstack([rgb, np.ones(rgb.shape[:2], dtype=np.float32)])
    path = save_rgba_png(name, (rgba * 255).astype(np.uint8), os.path.join(TEX_DIR, f"{name}.png"))
    return make_mat(name, colour, metallic=0.68, roughness=0.42, em_tex=load_image(path),
                    emissive_strength=strength)


def set_mat(obj, mat):
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    return obj


def ensure_uv_maps(mesh, need_bake=True):
    if "UVMap" not in mesh.uv_layers:
        if len(mesh.uv_layers) > 0:
            mesh.uv_layers[0].name = "UVMap"
        else:
            mesh.uv_layers.new(name="UVMap")
    if need_bake and "UVMap_Bake" not in mesh.uv_layers:
        mesh.uv_layers.new(name="UVMap_Bake")
    mesh.uv_layers["UVMap"].active = True
    mesh.uv_layers["UVMap"].active_render = True


def assign_cylindrical_uv(obj, z_min=None, z_max=None):
    mesh = obj.data
    ensure_uv_maps(mesh, need_bake=False)
    uv_layer = mesh.uv_layers["UVMap"].data
    zs = [v.co.z for v in mesh.vertices]
    lo = min(zs) if z_min is None else z_min
    hi = max(zs) if z_max is None else z_max
    span = max(hi - lo, 1e-4)
    for poly in mesh.polygons:
        # Unwrap each seam face on the short arc. Interpolating 0.99 to 0.01
        # across a single quad used to stretch an entire grid around one strip.
        anchor = math.atan2(poly.center.y, poly.center.x) / math.tau
        for li in poly.loop_indices:
            co = mesh.vertices[mesh.loops[li].vertex_index].co
            u = math.atan2(co.y, co.x) / math.tau
            u += round(anchor - u)
            v = max(0.0, min(1.0, (co.z - lo) / span))
            uv_layer[li].uv = (u, v)


def assign_box_uv(obj, scale=0.25):
    mesh = obj.data
    ensure_uv_maps(mesh, need_bake=True)
    uv_layer = mesh.uv_layers["UVMap"].data
    for poly in mesh.polygons:
        n = poly.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for li in poly.loop_indices:
            co = mesh.vertices[mesh.loops[li].vertex_index].co
            if az >= ax and az >= ay:
                uv_layer[li].uv = (co.x * scale, co.y * scale)
            elif ax >= ay:
                uv_layer[li].uv = (co.y * scale, co.z * scale)
            else:
                uv_layer[li].uv = (co.x * scale, co.z * scale)


def assign_strip_uv(obj, repeat_len=8.0, z0=0.0, height=2.3, axis="x"):
    mesh = obj.data
    ensure_uv_maps(mesh, need_bake=False)
    uv_layer = mesh.uv_layers["UVMap"].data
    for poly in mesh.polygons:
        for li in poly.loop_indices:
            co = mesh.vertices[mesh.loops[li].vertex_index].co
            u = (co.x if axis == "x" else co.y) / repeat_len
            v = max(0.0, min(1.0, (co.z - z0) / max(height, 1e-4)))
            uv_layer[li].uv = (u, v)


def assign_gallery_uv(obj):
    """Map one bank of lights across eight panes, including the glass roof."""
    mesh = obj.data
    uv = mesh.uv_layers["UVMap"].data
    length, depth, height = obj.dimensions
    for face in mesh.polygons:
        for li in face.loop_indices:
            p = mesh.vertices[mesh.loops[li].vertex_index].co
            u = p.y / depth if abs(face.normal.x) > 0.5 else p.x / length
            v = 0.5 + p.y / depth if abs(face.normal.z) > 0.5 else p.z / height
            uv[li].uv = (0.5 + u, v)


def set_smooth(obj, smooth=True):
    mesh = obj.data
    mesh.polygons.foreach_set("use_smooth", [smooth] * len(mesh.polygons))
    mesh.update()


def add_box(name, size, loc, rot=(0, 0, 0), mat=None, col=None, bevel=0.0, z_is_bottom=True):
    sx, sy, sz = size
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Diagonal((sx, sy, sz, 1.0)))
    if bevel > 0.0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=2, affect="EDGES", clamp_overlap=True)
    if z_is_bottom:
        bmesh.ops.translate(bm, verts=bm.verts, vec=(0, 0, sz * 0.5))
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc
    obj.rotation_euler = Euler(rot, "XYZ")
    link_obj(obj, col)
    assign_box_uv(obj)
    if mat:
        set_mat(obj, mat)
    return obj


def add_cyl(name, r, h, loc, segs=32, mat=None, col=None, z_is_bottom=True, smooth=True, cyl_uv=False):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r, radius2=r, depth=h)
    if z_is_bottom:
        bmesh.ops.translate(bm, verts=bm.verts, vec=(0, 0, h * 0.5))
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc
    link_obj(obj, col)
    for polygon in mesh.polygons:
        polygon.use_smooth = smooth and len(polygon.vertices) == 4
    if cyl_uv:
        assign_cylindrical_uv(obj, 0.0 if z_is_bottom else -h * 0.5, h if z_is_bottom else h * 0.5)
    else:
        assign_box_uv(obj)
    if mat:
        set_mat(obj, mat)
    return obj


def vessel_cap(name, radius, loc, material, collection):
    cap = add_cyl(name, radius, 0.135, loc, segs=48, mat=material, col=collection)
    uv = cap.data.uv_layers["UVMap"].data
    for loop in cap.data.loops:
        point = cap.data.vertices[loop.vertex_index].co
        uv[loop.index].uv = (0.5 + point.x / (2 * radius), 0.5 + point.y / (2 * radius))


def cap_material(tex_paths, cool):
    key = "cap_blue" if cool else "cap_amber"
    texture = load_image(tex_paths[key], "sRGB")
    return make_mat(key, base_tex=texture, em_tex=texture, metallic=0.25,
                    roughness=0.32, emissive_strength=1.32)


def vessel_material(tex_paths, cool):
    key = "vessel_blue" if cool else "vessel_orange"
    texture = load_image(tex_paths[key])
    return make_mat("HoloVessel_Blue" if cool else "HoloVessel_Orange",
                    base_tex=texture, em_tex=texture, roughness=0.23,
                    emissive_strength=1.35 if cool else 1.40)


def add_plane(name, w, h, loc, mat=None, col=None, flip_v=False):
    bm = bmesh.new()
    v0 = bm.verts.new((-w * 0.5, -h * 0.5, 0.0))
    v1 = bm.verts.new((w * 0.5, -h * 0.5, 0.0))
    v2 = bm.verts.new((w * 0.5, h * 0.5, 0.0))
    v3 = bm.verts.new((-w * 0.5, h * 0.5, 0.0))
    f = bm.faces.new((v0, v1, v2, v3))
    uv_lay = bm.loops.layers.uv.new("UVMap")
    uvs = [(0, 1), (1, 1), (1, 0), (0, 0)] if flip_v else [(0, 0), (1, 0), (1, 1), (0, 1)]
    for loop, uv in zip(f.loops, uvs):
        loop[uv_lay].uv = uv
    bm.loops.layers.uv.new("UVMap_Bake")
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc
    link_obj(obj, col)
    # Copy UVMap -> UVMap_Bake
    src = mesh.uv_layers["UVMap"].data
    dst = mesh.uv_layers["UVMap_Bake"].data
    for i in range(len(src)):
        dst[i].uv = src[i].uv
    if mat:
        set_mat(obj, mat)
    return obj


def add_disc(name, radius, loc, segs=64, mat=None, col=None):
    """Large circular horizon skirt plane so distant fogged terrain never exhibits square corners."""
    bm = bmesh.new()
    center = bm.verts.new((0.0, 0.0, 0.0))
    ring = [
        bm.verts.new((radius * math.cos(math.tau * i / segs), radius * math.sin(math.tau * i / segs), 0.0))
        for i in range(segs)
    ]
    uv_lay = bm.loops.layers.uv.new("UVMap")
    for i in range(segs):
        v1 = ring[i]
        v2 = ring[(i + 1) % segs]
        f = bm.faces.new((center, v1, v2))
        for loop in f.loops:
            co = loop.vert.co
            loop[uv_lay].uv = (0.5 + co.x / (2.0 * radius), 0.5 + co.y / (2.0 * radius))
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = loc
    link_obj(obj, col)
    if mat:
        set_mat(obj, mat)
    return obj


def add_barrel_warehouse(name, sx, sy, wall_h, arch_h, loc, mat_wall, mat_roof, mat_win, col_wall, col_roof, col_win):
    """Arched barrel-vault warehouse aligned along Y (matches 00:09 & 00:06 right hangars)."""
    add_box(f"{name}_wall", (sx, sy, wall_h), loc, mat=mat_wall, col=col_wall, bevel=0.08)
    # Barrel-vault roof extruded along Y
    segs = 22
    bm = bmesh.new()
    rx = sx * 0.52
    front_verts = []
    back_verts = []
    for i in range(segs + 1):
        ang = math.pi * (i / segs)
        x = -rx * math.cos(ang)
        z = arch_h * math.sin(ang)
        front_verts.append(bm.verts.new((x, -sy * 0.51, z)))
        back_verts.append(bm.verts.new((x, sy * 0.51, z)))
    for i in range(segs):
        bm.faces.new((front_verts[i], front_verts[i + 1], back_verts[i + 1], back_verts[i]))
    bm.faces.new(list(reversed(front_verts)))
    bm.faces.new(back_verts)
    mesh = bpy.data.meshes.new(f"{name}_roof")
    bm.to_mesh(mesh)
    bm.free()
    roof = bpy.data.objects.new(f"{name}_roof", mesh)
    roof.location = (loc[0], loc[1], loc[2] + wall_h - 0.05)
    link_obj(roof, col_roof)
    for polygon in roof.data.polygons:
        polygon.use_smooth = len(polygon.vertices) == 4
    assign_box_uv(roof)
    set_mat(roof, mat_roof)

    # Two rows of crisp tiny windows along -X (visible side) and +X and -Y end
    n_cols = max(5, int(sy / 1.45))
    for side in (-1, 1):
        wx = loc[0] + side * (sx * 0.5 + 0.04)
        for row, wz in enumerate((0.95, 2.05)):
            for c in range(n_cols):
                if (c + row) % 7 == 5:
                    continue
                wy = loc[1] - sy * 0.42 + c * (sy * 0.84 / max(n_cols - 1, 1))
                add_box(f"{name}_w_{side}_{row}_{c}", (0.08, 0.36, 0.34), (wx, wy, loc[2] + wz),
                        mat=mat_win, col=col_win)
    # End wall windows (-Y and +Y)
    n_end = max(3, int(sx / 1.7))
    for end_s in (-1, 1):
        ey = loc[1] + end_s * (sy * 0.5 + 0.04)
        for row, wz in enumerate((0.95, 2.05)):
            for c in range(n_end):
                ex = loc[0] - sx * 0.34 + c * (sx * 0.68 / max(n_end - 1, 1))
                add_box(f"{name}_we_{end_s}_{row}_{c}", (0.40, 0.08, 0.34), (ex, ey, loc[2] + wz),
                        mat=mat_win, col=col_win)


def add_twin_building(name, sx, sy, h, loc, mat_wall, mat_roof, mat_win, col_wall, col_roof, col_win):
    """Square flat-roof factory building with parapet & ultra-glossy mirror roof (00:26)."""
    add_box(f"{name}_body", (sx, sy, h), loc, mat=mat_wall, col=col_wall, bevel=0.08)
    # Raised parapet walls around perimeter
    pt = 0.24
    ph = 0.42
    add_box(f"{name}_pn", (sx, pt, ph), (loc[0], loc[1] + sy * 0.5 - pt * 0.5, loc[2] + h), mat=mat_wall, col=col_wall)
    add_box(f"{name}_ps", (sx, pt, ph), (loc[0], loc[1] - sy * 0.5 + pt * 0.5, loc[2] + h), mat=mat_wall, col=col_wall)
    add_box(f"{name}_pe", (pt, sy - 2 * pt, ph), (loc[0] + sx * 0.5 - pt * 0.5, loc[1], loc[2] + h), mat=mat_wall, col=col_wall)
    add_box(f"{name}_pw", (pt, sy - 2 * pt, ph), (loc[0] - sx * 0.5 + pt * 0.5, loc[1], loc[2] + h), mat=mat_wall, col=col_wall)
    # Glossy recessed roof sheet (blue in day, mirror dark glass in night)
    add_plane(f"{name}_roof", sx - 2 * pt + 0.04, sy - 2 * pt + 0.04,
              (loc[0], loc[1], loc[2] + h + 0.16), mat=mat_roof, col=col_roof)
    # A continuous clerestory with a few lower windows.
    nx = 8
    ny = 7
    for sy_s in (-1, 1):
        wy = loc[1] + sy_s * (sy * 0.5 + 0.04)
        for r, wz in enumerate((1.12, 2.62)):
            for i in range(nx):
                if r == 0 and (sy_s < 0 or i not in (1, 4)):
                    continue
                wx = loc[0] - sx * 0.37 + i * (sx * 0.74 / (nx - 1))
                add_box(f"{name}_wx_{sy_s}_{r}_{i}", (0.33, 0.08, 0.35), (wx, wy, loc[2] + wz),
                        mat=mat_win, col=col_win)
    for sx_s in (-1, 1):
        wx = loc[0] + sx_s * (sx * 0.5 + 0.04)
        for r, wz in enumerate((1.12, 2.62)):
            for i in range(ny):
                if r == 0 and (sx_s < 0 or i != 2):
                    continue
                wy = loc[1] - sy * 0.34 + i * (sy * 0.68 / (ny - 1))
                add_box(f"{name}_wy_{sx_s}_{r}_{i}", (0.08, 0.33, 0.35), (wx, wy, loc[2] + wz),
                        mat=mat_win, col=col_win)


def add_tube_polyline(name, pts, radius, mat, col, segs=16):
    curve = bpy.data.curves.new(name, type="CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = radius
    curve.bevel_resolution = max(2, segs // 4)
    curve.use_fill_caps = True
    sp = curve.splines.new("POLY")
    sp.points.add(len(pts) - 1)
    for i, p in enumerate(pts):
        sp.points[i].co = (p[0], p[1], p[2], 1.0)
    obj = bpy.data.objects.new(name, curve)
    link_obj(obj, col)
    deps = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(deps)
    mesh = bpy.data.meshes.new_from_object(eval_obj)
    bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.curves.remove(curve)
    mobj = bpy.data.objects.new(name, mesh)
    link_obj(mobj, col)
    set_smooth(mobj, True)
    assign_box_uv(mobj, scale=0.4)
    set_mat(mobj, mat)
    return mobj


def add_road_markings(col):
    for batch, name, colour, strength in zip(
            markings.road_paint(), ("road_paint", "road_kerbs", "survey_points"),
            ("#acbfe8", "#3c4964", "#477ed2"), (0.90, 0.21, 0.90)):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(batch.vertices, [], batch.faces)
        obj = bpy.data.objects.new(name, mesh)
        link_obj(obj, col)
        obj.visible_shadow = False
        set_mat(obj, make_mat(name, colour, roughness=0.46, emissive=colour, emissive_strength=strength))


def add_mountain_ridge(name, cx, cy, rx, ry, peak_h, seed, mat, col, nx=48, ny=32, atlas=None):
    """Sculpted jagged rocky horizon ridge matching 00:09 & 00:19."""
    bm = bmesh.new()
    xs = np.linspace(-rx, rx, nx)
    ys = np.linspace(-ry, ry, ny)
    xx, yy = np.meshgrid(xs, ys)
    dist = np.hypot(xx / rx, yy / ry)
    falloff = np.clip(1.0 - dist, 0.0, 1.0) ** 2.07
    # Ridged multifractal for crisp jagged rock crests
    n1 = 1.0 - np.abs(fbm_2d((xx + 40) * 0.09, (yy + 40) * 0.09, octaves=5, seed=seed) * 2.0 - 1.0)
    n2 = fbm_2d((xx + 12) * 0.22, (yy + 12) * 0.22, octaves=3, seed=seed + 19)
    zz = peak_h * falloff * (0.13 + 1.15 * (n1 ** 1.65) + 0.24 * n2) + falloff * 0.34
    verts = [[bm.verts.new((float(xx[j, i]), float(yy[j, i]), float(zz[j, i]) - 0.15))
              for i in range(nx)] for j in range(ny)]
    for j in range(ny - 1):
        for i in range(nx - 1):
            bm.faces.new((verts[j][i], verts[j][i + 1], verts[j + 1][i + 1], verts[j + 1][i]))
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = (cx, cy, 0.0)
    link_obj(obj, col)
    set_smooth(obj)
    ensure_uv_maps(mesh)
    height_uv = mesh.uv_layers["UVMap"].data
    for loop in mesh.loops:
        co = mesh.vertices[loop.vertex_index].co
        height_uv[loop.index].uv = (0.5 + 0.48 * co.x / rx, min(0.96, max(0.04, co.z / 2.1)))
    if atlas is not None:
        # Planar UVs are exact for a height field. Leave a gutter around each tile.
        u0 = (len(atlas) % 3 + 0.025) / 3
        v0 = (len(atlas) // 3 + 0.025) / 2
        du, dv = 0.95 / 3, 0.95 / 2
        atlas.append(((u0, v0, u0 + du, v0 + dv), (cx, cy, rx, ry), zz - 0.15))
        uv = mesh.uv_layers["UVMap_Bake"].data
        for loop in mesh.loops:
            co = mesh.vertices[loop.vertex_index].co
            uv[loop.index].uv = (u0 + (0.5 + co.x / (2 * rx)) * du, v0 + (0.5 + co.y / (2 * ry)) * dv)
    set_mat(obj, mat)
    return obj


def import_sculta_part(glb_name):
    """Import a Sculta-generated GLB and return a dict of {mesh_base_name: bpy.types.Mesh} (Z-up)."""
    path = os.path.join(RAW_DIR, glb_name)
    before = set(bpy.data.objects.keys())
    bpy.ops.import_scene.gltf(filepath=path)
    new_objs = [bpy.data.objects[k] for k in bpy.data.objects.keys() if k not in before]
    bpy.context.view_layer.update()
    meshes = {}
    for o in new_objs:
        if o.type == "MESH":
            # Bake world transform into mesh so origin & Z-up coordinates match Sculta verbatim
            me = o.data.copy()
            me.transform(o.matrix_world)
            base_key = o.name.split(".")[0]
            meshes[base_key] = me
    for o in new_objs:
        bpy.data.objects.remove(o, do_unlink=True)
    return meshes


def spawn_mesh_copy(name, mesh, loc=(0, 0, 0), rot=(0, 0, 0), scale=(1, 1, 1), mat=None, col=None, cyl_uv=False):
    me = mesh.copy()
    me.name = f"{name}_mesh"
    obj = bpy.data.objects.new(name, me)
    obj.location = loc
    obj.rotation_euler = Euler(rot, "XYZ")
    obj.scale = scale
    link_obj(obj, col)
    if cyl_uv:
        assign_cylindrical_uv(obj)
    else:
        assign_box_uv(obj)
    if mat:
        set_mat(obj, mat)
    return obj


def add_vessel_lining(vessel, label, material, collection):
    """Give the transparent level display an opaque pressure vessel behind it.

    The viewer's fog reads opaque depth. With only a blended surface it would
    instead read the distant floor or sky through the upper part of the tank.
    Inset the exact profile around its own centre, not the ground-level origin.
    """
    mesh = vessel.data.copy()
    mesh.name = f"lining_{label}_mesh"
    centre = sum((Vector(point) for point in vessel.bound_box), Vector()) / 8
    # The cylinder's foot narrows by 14 cm over a 10 cm bevel. A uniform
    # shrink pushes its inner bevel through the shell near the bottom.
    scale = ((0.997,) * 3 if label == "sphere" else (0.992, 0.992, 0.998))
    mesh.transform(Matrix.Translation(centre) @ Matrix.Diagonal((*scale, 1.0)) @ Matrix.Translation(-centre))
    lining = bpy.data.objects.new(f"lining_{label}", mesh)
    # In the viewer, named material overrides cascade to child meshes. Export
    # the lining as a sibling so it cannot inherit the translucent liquid.
    lining.matrix_world = vessel.matrix_world.copy()
    set_mat(lining, material)
    return link_obj(lining, collection)


def add_area_light(name, loc, rot_deg, energy, color, size=4.0, size_y=None, col=None):
    ld = bpy.data.lights.new(name, type="AREA")
    ld.energy = energy
    ld.color = hex_lin(color)[:3] if isinstance(color, str) else color
    ld.size = size
    if size_y is not None:
        ld.shape = "RECTANGLE"
        ld.size_y = size_y
    lo = bpy.data.objects.new(name, ld)
    lo.location = loc
    lo.rotation_euler = Euler([math.radians(a) for a in rot_deg], "XYZ")
    link_obj(lo, col)
    return lo


def add_point_light(name, loc, energy, color, radius=1.5, col=None, use_shadow=True):
    ld = bpy.data.lights.new(name, type="POINT")
    ld.energy = energy
    ld.color = hex_lin(color)[:3] if isinstance(color, str) else color
    ld.shadow_soft_size = radius
    ld.use_shadow = use_shadow
    lo = bpy.data.objects.new(name, ld)
    lo.location = loc
    link_obj(lo, col)
    return lo


def add_sun_light(name, rot_deg, energy, color, angle_deg=8.0, col=None):
    ld = bpy.data.lights.new(name, type="SUN")
    ld.energy = energy
    ld.color = hex_lin(color)[:3] if isinstance(color, str) else color
    ld.angle = math.radians(angle_deg)
    lo = bpy.data.objects.new(name, ld)
    lo.rotation_euler = Euler([math.radians(a) for a in rot_deg], "XYZ")
    link_obj(lo, col)
    return lo


def set_world_color(scene, top_hex, bot_hex=None, strength=1.0):
    world = bpy.data.worlds.new("World")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = strength
    if bot_hex is None:
        bg.inputs["Color"].default_value = hex_lin(top_hex)
    else:
        tc = nt.nodes.new("ShaderNodeTexCoord")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].position = 0.0
        ramp.color_ramp.elements[0].color = hex_lin(bot_hex)
        ramp.color_ramp.elements[1].position = 0.42
        ramp.color_ramp.elements[1].color = hex_lin(top_hex)
        nt.links.new(tc.outputs["Generated"], sep.inputs["Vector"])
        nt.links.new(sep.outputs["Z"], ramp.inputs["Fac"])
        nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def make_camera(name, loc, target, lens=38.0):
    cd = bpy.data.cameras.new(name)
    cd.lens = lens
    cd.clip_start = 0.2
    cd.clip_end = 800.0
    co = bpy.data.objects.new(name, cd)
    co.location = Vector(loc)
    direction = Vector(target) - Vector(loc)
    co.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(co)
    return co


def camera_rig(presets):
    """Drive Blender's 16:9 cameras and the viewer manifest from one set of poses."""
    cameras, manifest = {}, {}
    for key, name, loc, target, fov_y in presets:
        # The browser specifies vertical FoV. Blender uses a 36 mm horizontal sensor.
        lens = (36 * 9 / 16) / (2 * math.tan(math.radians(fov_y) / 2))
        cameras[key] = make_camera(name, loc, target, lens=lens)
        manifest[key] = {"pos": bl_to_bevy(loc), "target": bl_to_bevy(target), "fov": fov_y}
    return cameras, manifest


def render_camera(scene, cam, out_path, res_x=1280, res_y=720, samples=36):
    scene.camera = cam
    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = out_path
    scene.cycles.samples = samples
    t0 = time.time()
    bpy.ops.render.render(write_still=True)
    print(f"  [render] {os.path.basename(out_path)} ({res_x}x{res_y}, {samples} spp) in {time.time() - t0:.1f}s", flush=True)


def join_collection_objects(col, target_name):
    objs = [o for o in col.objects if o.type == "MESH"]
    if not objs:
        return None
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    if len(objs) > 1:
        bpy.ops.object.join()
    joined = bpy.context.view_layer.objects.active
    joined.name = target_name
    ensure_uv_maps(joined.data, need_bake=True)
    return joined


def pack_uv1_smart(obj, island_margin=0.006, angle_deg=66.0):
    mesh = obj.data
    ensure_uv_maps(mesh, need_bake=True)
    mesh.uv_layers["UVMap_Bake"].active = True
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(angle_deg), island_margin=island_margin, area_weight=0.0)
    bpy.ops.object.mode_set(mode="OBJECT")
    mesh.uv_layers["UVMap"].active_render = True
    mesh.uv_layers["UVMap"].active = True


def smooth_baked_array_and_tonemap(img, gain=1.0, soft_cap=0.88, blur_passes=1):
    """Read linear float bake buffer, lightly smooth tiny Cycles fireflies, soft-clamp to prevent
    false bloom on matte GI surfaces, and return sRGB uint8 + packed Blender image."""
    w, h = img.size
    buf = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    arr = buf.reshape((h, w, 4))
    rgb = np.clip(arr[..., :3], 0.0, 20.0) * gain
    for _ in range(blur_passes):
        p = np.pad(rgb, ((1, 1), (1, 1), (0, 0)), mode="edge")
        rgb = (
            p[1:-1, 1:-1] * 4.0
            + (p[:-2, 1:-1] + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:]) * 2.0
            + (p[:-2, :-2] + p[:-2, 2:] + p[2:, :-2] + p[2:, 2:]) * 1.0
        ) / 16.0
    # Smooth knee soft-clip so GI bounce stays rich and never triggers false HDR bloom
    rgb = np.where(rgb <= soft_cap * 0.75, rgb,
                   soft_cap * 0.75 + (soft_cap * 0.25) * np.tanh((rgb - soft_cap * 0.75) / max(soft_cap * 0.5, 1e-4)))
    srgb = lin_to_srgb(rgb)
    out = np.dstack([np.clip(srgb, 0.0, 1.0), np.ones((h, w, 1), dtype=np.float32)])
    return out


def bake_diffuse_to_image(scene, obj, img_name, res, pass_color=True, samples=48, margin=8,
                          out_path=None, gain=1.0, soft_cap=0.88, blur_passes=1):
    """Bake Cycles DIFFUSE (direct+indirect) onto `obj`'s UVMap_Bake."""
    bake_img = bpy.data.images.new(img_name, width=res, height=res, alpha=False, float_buffer=True)
    bake_img.colorspace_settings.name = "Linear Rec.709" if "Linear Rec.709" in [
        i.identifier for i in bake_img.colorspace_settings.bl_rna.properties["name"].enum_items
    ] else "Non-Color"

    mesh = obj.data
    ensure_uv_maps(mesh, need_bake=True)
    mesh.uv_layers["UVMap_Bake"].active = True

    temp_nodes = []
    for mat in mesh.materials:
        if mat is None or not mat.use_nodes:
            continue
        nt = mat.node_tree
        for n in nt.nodes:
            n.select = False
        tn = nt.nodes.new("ShaderNodeTexImage")
        tn.image = bake_img
        uv = nt.nodes.new("ShaderNodeUVMap")
        uv.uv_map = "UVMap_Bake"
        nt.links.new(uv.outputs["UV"], tn.inputs["Vector"])
        tn.select = True
        nt.nodes.active = tn
        temp_nodes.append((nt, tn, uv))

    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

    scene.cycles.samples = samples
    scene.render.bake.use_pass_direct = True
    scene.render.bake.use_pass_indirect = True
    scene.render.bake.use_pass_color = pass_color
    scene.render.bake.margin = margin
    scene.render.bake.use_clear = True
    t0 = time.time()
    bpy.ops.object.bake(type="DIFFUSE")
    print(f"  [bake] {img_name} ({res}x{res}, color={pass_color}, {samples} spp) in {time.time() - t0:.1f}s", flush=True)

    for nt, tn, uv in temp_nodes:
        nt.nodes.remove(tn)
        nt.nodes.remove(uv)

    mesh.uv_layers["UVMap"].active = True
    mesh.uv_layers["UVMap"].active_render = True

    srgb_f = smooth_baked_array_and_tonemap(bake_img, gain=gain, soft_cap=soft_cap, blur_passes=blur_passes)
    bpy.data.images.remove(bake_img)

    out_img = bpy.data.images.new(img_name + "_srgb", width=res, height=res, alpha=False, float_buffer=False)
    out_img.colorspace_settings.name = "sRGB"
    out_img.pixels.foreach_set(srgb_f.ravel())
    if out_path:
        out_img.filepath_raw = out_path
        out_img.file_format = "PNG"
        out_img.save()
        # A packed datablock retains the first PNG bytes during glTF export.
        # Composite passes with out_path=None must be packed only after grading.
        out_img.pack()
    return out_img


def finish_lightmap(img, path, grade):
    """Apply a linear-light pass and pack the final image once for GLB and .blend."""
    buf = np.empty(len(img.pixels), dtype=np.float32)
    img.pixels.foreach_get(buf)
    pixels = buf.reshape((img.size[1], img.size[0], 4))
    pixels[..., :3] = lin_to_srgb(grade(srgb_to_lin(pixels[..., :3])))
    img.pixels.foreach_set(buf)
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    img.pack()


def attach_baked_gi_emissive(obj, baked_img, uv_name="UVMap_Bake", base_scale=1.0, emissive_strength=1.0,
                             add_extra_emissive_img=None, extra_em_strength=0.0):
    """Wire a baked GI PNG onto UV_1 (`texCoord: 1`) emissive socket of all materials on `obj`,
    preserving each material's crisp UV_0 baseColor/roughness/metallic for live SSR & specular."""
    for index, mat in enumerate(obj.data.materials):
        if mat is None or not mat.use_nodes:
            continue
        # An atlas is valid only for the mesh whose UVs were packed into it.
        # Details sharing a wall finish must keep the original unbaked material.
        if mat.users > 1:
            mat = mat.copy()
            obj.data.materials[index] = mat
        nt = mat.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            continue
        # Optionally dim baseColor slightly if we want baked emissive to carry primary diffuse GI
        if base_scale < 0.999 and not bsdf.inputs["Base Color"].is_linked:
            c = bsdf.inputs["Base Color"].default_value
            bsdf.inputs["Base Color"].default_value = (c[0] * base_scale, c[1] * base_scale, c[2] * base_scale, c[3])

        # Clear old emission link so glTF exports our clean UV_1 emissive texture
        for lnk in list(bsdf.inputs["Emission Color"].links):
            nt.links.remove(lnk)

        uv = nt.nodes.new("ShaderNodeUVMap")
        uv.uv_map = uv_name
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = baked_img
        nt.links.new(uv.outputs["UV"], tex.inputs["Vector"])

        if add_extra_emissive_img is not None and extra_em_strength > 0.0:
            # Blend baked GI + procedural river/line emissive into one combined image (glTF supports 1 emissiveTexture)
            w, h = baked_img.size
            b1 = np.empty(w * h * 4, dtype=np.float32)
            baked_img.pixels.foreach_get(b1)
            a1 = srgb_to_lin(b1.reshape((h, w, 4))[..., :3]) * emissive_strength
            b2 = np.empty(add_extra_emissive_img.size[0] * add_extra_emissive_img.size[1] * 4, dtype=np.float32)
            add_extra_emissive_img.pixels.foreach_get(b2)
            a2 = srgb_to_lin(b2.reshape((add_extra_emissive_img.size[1], add_extra_emissive_img.size[0], 4))[..., :3]) * extra_em_strength
            if a2.shape != a1.shape:
                sy = a2.shape[0] // a1.shape[0]
                sx = a2.shape[1] // a1.shape[1]
                a2 = a2[::max(sy, 1), ::max(sx, 1)][:a1.shape[0], :a1.shape[1]]
            # Normalize by peak so KHR_materials_emissive_strength stays accurate
            comb = a1 + a2
            peak = float(max(np.max(comb), 1.0))
            peak = min(peak, 3.6)
            comb_srgb = lin_to_srgb(comb / peak)
            merged = np.dstack([comb_srgb, np.ones((h, w, 1), dtype=np.float32)])
            m_img = bpy.data.images.new(baked_img.name + "_merged", width=w, height=h, alpha=False, float_buffer=False)
            m_img.colorspace_settings.name = "sRGB"
            m_img.pixels.foreach_set(merged.ravel())
            m_img.pack()
            tex.image = m_img
            nt.links.new(tex.outputs["Color"], bsdf.inputs["Emission Color"])
            bsdf.inputs["Emission Strength"].default_value = peak
        else:
            nt.links.new(tex.outputs["Color"], bsdf.inputs["Emission Color"])
            bsdf.inputs["Emission Strength"].default_value = emissive_strength


def make_truck_instance(name, sculta_truck, loc, yaw_deg, mats, col, scale=0.56):
    """Spawn a multi-part semi-trailer truck instance."""
    rot = (0.0, 0.0, math.radians(yaw_deg))
    sc = (scale, scale, scale)
    for key, mat_key in [
        ("truck_cab", "cab"),
        ("truck_glass", "glass"),
        ("truck_chassis", "chassis"),
        ("truck_hubs", "hubs"),
        ("truck_trailer", "trailer"),
    ]:
        if key in sculta_truck:
            spawn_mesh_copy(f"{name}_{key}", sculta_truck[key], loc=loc, rot=rot, scale=sc, mat=mats[mat_key], col=col)
    if "sill" in mats:
        # The same assemblies are instanced all around the site. Batch the
        # grille, mirrors, light strips and trailer ribs by material.
        trims = {}

        def trim(x, y, z, length, width, height, material):
            if material not in trims:
                trims[material] = bmesh.new()
            matrix = Matrix.Translation((x, y, z + height * 0.5)) @ Matrix.Diagonal((length, width, height, 1))
            bmesh.ops.create_cube(trims[material], size=1.0, matrix=matrix)

        for i in range(4):
            trim(5.122, 0, 1.01 + i * 0.13, 0.048, 0.85, 0.036, "hubs")
        trim(5.19, 0, 0.48, 0.046, 1.88, 0.069, "hubs")
        trim(5.19, 0, 0.60, 0.05, 0.42, 0.125, "glass")
        trim(5.149, 0, 1.24, 0.032, 0.18, 0.106, "hubs")
        trim(5.065, 0, 2.51, 0.14, 1.68, 0.082, "chassis")
        for side in (-1, 1):
            trim(-1.15, side * 1.044, 0.89, 7.52, 0.04, 0.31, "sill")
            trim(-1.15, side * 1.044, 2.83, 7.52, 0.04, 0.105, "cab")
            trim(5.12, side * 0.68, 0.86, 0.095, 0.39, 0.18, "sill")
            trim(4.2, side * 1.02, 1.8, 1.28, 0.06, 0.69, "glass")
            trim(4.77, side * 1.136, 2.29, 0.083, 0.36, 0.055, "hubs")
            trim(4.77, side * 1.27, 1.93, 0.132, 0.14, 0.44, "cab")
            trim(3.68, side * 1.03, 1.56, 0.19, 0.04, 0.046, "hubs")
            trim(-4.945, side * 0.63, 0.92, 0.052, 0.048, 1.91, "rib")
            trim(-4.945, side * 0.82, 0.75, 0.045, 0.34, 0.12, "tail" if "tail" in mats else "sill")
            if "tail" in mats:
                trim(-4.95, side * 0.87, 2.72, 0.055, 0.18, 0.085, "tail")
                trim(-4.96, side * 0.18, 0.98, 0.045, 0.038, 1.78, "hubs")
                trim(-4.98, side * 0.245, 1.27, 0.055, 0.16, 0.045, "hubs")
                trim(-4.95, side * 0.495, 0.89, 0.048, 0.97, 0.052, "rib")
            for j in range(11):
                trim(-4.59 + j * 0.69, side * 1.047, 1.27, 0.072, 0.04, 1.56, "rib")
        for key, bm in trims.items():
            mesh = bpy.data.meshes.new(f"{name}_trim_{key}")
            bm.to_mesh(mesh)
            bm.free()
            obj = bpy.data.objects.new(mesh.name, mesh)
            obj.location, obj.rotation_euler, obj.scale = loc, rot, sc
            link_obj(obj, col)
            set_mat(obj, mats[key])


GATE_CLIP = {"position": [9.3, 0, 24], "clip": "GateCycle", "duration": 12, "loop": False}
GATE_FPS = 24


def gate_entry_poses():
    """Root motion in hinge-local metres. The truck faces +Y and parks facing -X."""
    def ease(t):
        t = min(1.0, max(0.0, t))
        return t * t * (3 - 2 * t)

    def height(y):
        return 0.395 * min(1.0, max(0.0, (y + 3.6) / 3.6))

    # Follow the rear axle, so the cab swings into the turn while the trailer
    # clears the booth. Integrate the heading over distance to avoid side slip.
    rear, front = 1.28, 1.58
    turn_length = 5.60
    arc = np.linspace(0.0, turn_length, 257)
    u = arc / turn_length
    heading = (math.pi / 2) * u * u * (3 - 2 * u)
    mid = (heading[1:] + heading[:-1]) / 2
    ax = 2.17 - np.r_[0.0, np.cumsum(np.sin(mid) * np.diff(arc))]
    ay = 0.42 + np.r_[0.0, np.cumsum(np.cos(mid) * np.diff(arc))]
    approach = 3.36 + rear + ay[0]
    travel = approach + turn_length + 2.35
    for frame in range(GATE_CLIP["duration"] * GATE_FPS + 1):
        t = frame / GATE_FPS
        # A single admission. Keep the arm up beyond the last axle, then
        # leave it closed and hold the truck in the bay beside the lobby.
        lift = ease((t - 1.0) / 1.15) - ease((t - 6.48) / 1.15)
        s = travel * ease((t - 2.4) / 8.5) - approach
        yaw = np.interp(s, arc, heading)
        x = np.interp(s, arc, ax) - max(0, s - turn_length)
        y = np.interp(s, arc, ay) + min(0, s)
        z0, z1 = height(y), height(y + (front + rear) * math.cos(yaw))
        pitch = math.atan2(z1 - z0, front + rear)
        position = (x - rear * math.sin(yaw), y + rear * math.cos(yaw),
                    0.012 + z0 + rear * math.tan(pitch))
        yield frame, -math.radians(36) * lift, position, (pitch, 0, yaw)


def export_gate(tex_paths, is_dark):
    """One animation clip keeps the barrier, the vehicle and its light pool in phase."""
    scene = clear_scene()
    scene.name = GATE_CLIP["clip"]
    scene.render.fps = GATE_FPS
    scene.frame_start, scene.frame_end = 0, GATE_CLIP["duration"] * GATE_FPS
    col = get_or_create_collection("Gate")
    parts = import_sculta_part("semi_truck.glb")
    boom = make_mat("barrier", "#438bff", metallic=0.28, roughness=0.35,
                    emissive="#4b9fff", emissive_strength=1.36 if is_dark else 0.15)
    rubber = make_mat("chassis", "#191e2d", metallic=0.37, roughness=0.5)
    steel = make_mat("steel", "#8b92a1", metallic=0.76, roughness=0.29)
    cab = make_mat("cab", "#35394c" if is_dark else "#f4f7fa", metallic=0.32, roughness=0.37)
    glass = make_mat("glass", "#263e67", metallic=0.59, roughness=0.20,
                     emissive="#203653", emissive_strength=0.32 if is_dark else 0.02)
    cargo = make_mat("cargo", "#193fce", metallic=0.35, roughness=0.39,
                     emissive="#1b43d8", emissive_strength=0.94 if is_dark else 0.04)
    led = make_mat("light_strip", "#abdcff", emissive="#78caff", emissive_strength=3.7 if is_dark else 0.25)
    rib = make_mat("rib", "#314889", metallic=0.58, roughness=0.41, emissive="#173094",
                   emissive_strength=0.68 if is_dark else 0.03)
    # Gate local origin is at the booth hinge, on the ground plane.
    pivot = bpy.data.objects.new("gate_hinge", None)
    link_obj(pivot, col)
    pivot.location = (0, 0, 1.31)
    add_box("pedestal", (0.32, 0.40, 1.38), (0, 0, 0.38), mat=rubber, col=col, bevel=0.06)
    add_box("pivot_axle", (0.30, 0.47, 0.27), (0, 0, 1.16), mat=steel, col=col, bevel=0.08)
    arm = add_box("gate_arm", (3.74, 0.11, 0.105), (1.83, -0.255, 0), mat=boom, col=col,
                  bevel=0.023, z_is_bottom=False)
    arm.parent = pivot
    truck = bpy.data.objects.new("gate_truck", None)
    link_obj(truck, col)
    truck_parts = get_or_create_collection("GateTruck")
    mats = dict(cab=cab, glass=glass, chassis=rubber, hubs=steel, trailer=cargo, sill=led, rib=rib)
    mats["tail"] = make_mat("rear_markers", "#bb1631", emissive="#ff1928",
                            emissive_strength=3.2 if is_dark else 0.55)
    make_truck_instance("shuttle", parts, (0, 0, 0), 90, mats, truck_parts, scale=0.37)
    if is_dark:
        img = load_image(tex_paths["truck_glow_blue"], "sRGB")
        mat = make_mat("shuttle_pool", base_tex=img, em_tex=img, emissive_strength=2.8, blend=True)
        add_plane("moving_pool", 3.4, 5.0, (0, -0.24, 0.035), mat=mat, col=truck_parts)
    for obj in truck_parts.objects:
        obj.parent = truck
    for frame, angle, position, rotation in gate_entry_poses():
        pivot.rotation_euler.y = angle
        pivot.keyframe_insert(data_path="rotation_euler", frame=frame)
        truck.location = position
        truck.rotation_euler = rotation
        truck.keyframe_insert(data_path="location", frame=frame)
        truck.keyframe_insert(data_path="rotation_euler", frame=frame)
    for obj in (pivot, truck):
        anim = obj.animation_data
        action = anim.action
        action.name = "AN_GateEntry_" + obj.name
        strip = anim.nla_tracks.new().strips.new(action.name, 0, action)
        strip.repeat = 1.0
        anim.action = None
    scene.frame_set(0)
    mode = "dark" if is_dark else "day"
    path = os.path.join(OUT_DIR, f"gate_{mode}.glb")
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", export_animation_mode="SCENE",
        export_anim_scene_split_object=False, export_frame_range=True,
        export_frame_step=1, export_optimize_animation_size=True,
    )
    gate_camera = make_camera("Cam_Gate", (4.4, -12, 2.7), (1.9, 0, 1.24), lens=49)
    # Studio lighting for the isolated animation source. Keep lights out
    # of the clip, since the live viewer has its own environment.
    set_world_color(scene, "#152242" if is_dark else "#dfe8f2", strength=0.76)
    studio = get_or_create_collection("PreviewLights")
    add_area_light("Gate_Key", (-1.0, -4.2, 5), (30, 0, -30), 760, "#d1e0ff", size=5, col=studio)
    add_area_light("Gate_Rim", (4.5, 3.5, 4), (-40, 0, -30), 540, "#90c1ff", size=3, col=studio)
    scene.cycles.samples = SAMPLES_RENDER
    authoring.save_scene(os.path.join(BLEND_DIR, f"gate_{mode}.blend"), gate_camera, frame=112)


def warning_marker(col, position=(0, 0, 0)):
    """A folded, double-sided pointer with a thin specular edge above tank 4."""
    points = [(-1.10, 0, 1.16), (0, 0.12, 0.68), (1.10, 0, 1.16), (0, -0.39, -1.28)]
    mesh = bpy.data.meshes.new("warning_pin")
    mesh.from_pydata(points, [], [(0, 3, 1), (1, 3, 2)])
    obj = bpy.data.objects.new(mesh.name, mesh)
    obj.location = position
    link_obj(obj, col)
    for name, colour, intensity in [("tf_warn_pin", "#ff6fb1", 2.28), ("tf_warn_fold", "#fa246e", 1.40)]:
        mesh.materials.append(make_mat(name, colour, emissive=colour, emissive_strength=intensity,
                                       double_sided=True))
    mesh.polygons[1].material_index = 1
    edge = make_mat("tf_warn_rim", "#ffd1ed", emissive="#ffc1df", emissive_strength=1.95)
    rim = add_tube_polyline("warning_rim", points[:3], 0.036, edge, col, segs=8)
    rim.location = position


def export_standalone_trucks(tex_paths):
    """Export 3 standalone animated truck GLBs (with soft dark-mode road glow pools),
    plus standalone clickable `accent_tank_orange_{dark,day}.glb` and bobbing `warning_pin.glb`."""
    for variant in ("amber", "blue", "day"):
        scene = clear_scene()
        col = get_or_create_collection("Truck")
        parts = import_sculta_part("semi_truck.glb")
        if variant == "day":
            mats = {
                "cab": make_mat("cab_day", "#f3f5f8", metallic=0.1, roughness=0.45),
                "glass": make_mat("glass_day", "#2b3544", metallic=0.6, roughness=0.18),
                "chassis": make_mat("chassis_day", "#3b434f", metallic=0.35, roughness=0.65),
                "hubs": make_mat("hubs_day", "#c8d0dc", metallic=0.7, roughness=0.3),
                "trailer": make_mat("trailer_day", "#2052e8", metallic=0.12, roughness=0.35),
            }
        elif variant == "amber":
            mats = {
                "cab": make_mat("cab_dark", "#242a36", metallic=0.58, roughness=0.28),
                "glass": make_mat("glass_dark", "#0b1018", metallic=0.85, roughness=0.12),
                "chassis": make_mat("chassis_dark", "#10141c", metallic=0.45, roughness=0.55),
                "hubs": make_mat("hubs_dark", "#687282", metallic=0.85, roughness=0.25),
                "trailer": make_mat("trailer_amber", "#ff8408", metallic=0.05, roughness=0.22,
                                    emissive="#fd9222", emissive_strength=1.23),
            }
        else:
            mats = {
                "cab": make_mat("cab_dark", "#242a36", metallic=0.58, roughness=0.28),
                "glass": make_mat("glass_dark", "#0b1018", metallic=0.85, roughness=0.12),
                "chassis": make_mat("chassis_dark", "#10141c", metallic=0.45, roughness=0.55),
                "hubs": make_mat("hubs_dark", "#687282", metallic=0.85, roughness=0.25),
                "trailer": make_mat("trailer_blue", "#1444e8", metallic=0.05, roughness=0.22,
                                    emissive="#183cb8", emissive_strength=1.15),
            }
        if variant == "day":
            mats["sill"] = make_mat("light_strip_day", "#d9eeff", metallic=0.24, roughness=0.29)
            mats["rib"] = make_mat("ribs_day", "#1745be", metallic=0.21, roughness=0.46)
        else:
            warm = variant == "amber"
            colour = "#ffdb70" if warm else "#69caff"
            mats["sill"] = make_mat("light_strip", colour, emissive=colour, emissive_strength=3.1)
            mats["rib"] = make_mat("ribs", "#805527" if warm else "#132f83", metallic=0.38,
                                   emissive="#fa9c37" if warm else "#2746c6", emissive_strength=0.50)
        # Sculta truck faces +X; rotate +90 deg around Z so it faces +Y (Bevy -Z forward)
        make_truck_instance(f"truck_{variant}", parts, (0, 0, 0), 90.0, mats, col)
        if variant in ("amber", "blue"):
            glow_img = load_image(tex_paths[f"truck_glow_{variant}"], "sRGB")
            mat_glow = make_mat(
                f"truck_glow_{variant}", color="#000000", roughness=1.0, metallic=0.0,
                base_tex=glow_img, em_tex=glow_img, emissive_strength=3.15, blend=True,
            )
            glow_plane = add_plane(f"truck_{variant}_glow", 5.8, 11.4, (0.0, -0.35, 0.045), mat=mat_glow, col=col)
            glow_plane.visible_shadow = False
        bpy.ops.object.select_all(action="SELECT")
        out_glb = os.path.join(OUT_DIR, f"truck_{variant}.glb")
        bpy.ops.export_scene.gltf(
            filepath=out_glb,
            export_format="GLB",
            export_yup=True,
            export_texcoords=True,
            export_normals=True,
            export_materials="EXPORT",
            export_image_format="AUTO",
        )
        print(f"  [export] {os.path.basename(out_glb)} ({os.path.getsize(out_glb) // 1024} KB)", flush=True)

    # Standalone clickable orange accent tank (dark & day) for 00:09 -> 00:11 drill-down
    for mode in ("dark", "day"):
        clear_scene()
        col = get_or_create_collection("AccentTank")
        if mode == "dark":
            mat_ves = vessel_material(tex_paths, False)
            mat_trim = cap_material(tex_paths, False)
        else:
            mat_ves = make_mat("HoloVessel_Orange", color="#eb2c1a", roughness=0.38)
            mat_trim = make_mat("trim_red_d", "#f03824", roughness=0.35)
        add_cyl("accent_tank_orange", 1.48, 3.35, (0.0, 0.0, 0.0), segs=32, mat=mat_ves, col=col, cyl_uv=True)
        vessel_cap("accent_tank_orange_cap", 1.54, (0, 0, 3.30), mat_trim, col)
        bpy.ops.object.select_all(action="SELECT")
        out_glb = os.path.join(OUT_DIR, f"accent_tank_orange_{mode}.glb")
        bpy.ops.export_scene.gltf(
            filepath=out_glb, export_format="GLB", export_yup=True,
            export_texcoords=True, export_normals=True, export_materials="EXPORT", export_image_format="AUTO",
        )
        print(f"  [export] {os.path.basename(out_glb)} ({os.path.getsize(out_glb) // 1024} KB)", flush=True)

    # Standalone animated inverted magenta warning pin for Tank Farm bobbing marker
    clear_scene()
    col = get_or_create_collection("WarningPin")
    warning_marker(col)
    bpy.ops.object.select_all(action="SELECT")
    out_glb = os.path.join(OUT_DIR, "warning_pin.glb")
    bpy.ops.export_scene.gltf(
        filepath=out_glb, export_format="GLB", export_yup=True,
        export_texcoords=True, export_normals=True, export_materials="EXPORT", export_image_format="AUTO",
    )
    print(f"  [export] {os.path.basename(out_glb)} ({os.path.getsize(out_glb) // 1024} KB)", flush=True)


# ---------------------------------------------------------------------------
# Main Factory Scene Builder (Dark & Day Themes)
# ---------------------------------------------------------------------------
def build_factory_scene(mode, tex_paths):
    is_dark = (mode == "dark")
    print(f"\n=== Building factory_{mode} ===", flush=True)
    scene = clear_scene()

    col_ground = get_or_create_collection("Ground")
    col_static = get_or_create_collection("StaticBaked")
    col_detail = get_or_create_collection("DetailPBR")
    col_glow = get_or_create_collection("EmissiveHolo")
    col_lights = get_or_create_collection("BakeLights")

    # Import all watertight Sculta assemblies
    sc_cooling = import_sculta_part("cooling_tower.glb")
    sc_stack = import_sculta_part("smokestack.glb")
    sc_sphere = import_sculta_part("hortonsphere.glb")
    sc_lattice = import_sculta_part("lattice_tower.glb")
    sc_truck = import_sculta_part("semi_truck.glb")
    sc_turbine = import_sculta_part("wind_turbine.glb")
    sc_lamp = import_sculta_part("street_lamp.glb")
    sc_elbow = import_sculta_part("elbow_pipe.glb")

    # Load procedural textures
    img_g_alb = load_image(tex_paths["dark_albedo" if is_dark else "day_albedo"], "sRGB")
    img_g_em = load_image(tex_paths["dark_emissive"], "sRGB") if is_dark else None
    img_g_mr = load_image(tex_paths["dark_mr"], "Non-Color") if is_dark else None
    img_tower_blue = load_image(tex_paths["tower_blue_dark" if is_dark else "tower_blue_day"], "sRGB")
    img_tower_orange = load_image(tex_paths["tower_orange_dark" if is_dark else "tower_red_day"], "sRGB")
    img_fence = load_image(tex_paths["fence_gold" if is_dark else "fence_day"], "sRGB")
    img_gal_b = load_image(tex_paths["gallery_blue_dark"], "sRGB") if is_dark else None
    img_gal_o = load_image(tex_paths["gallery_orange_dark"], "sRGB") if is_dark else None
    img_trk_glow_b = load_image(tex_paths["truck_glow_blue"], "sRGB") if is_dark else None

    # --- Materials ---
    if is_dark:
        set_world_color(scene, "#181e28", "#384254", strength=1.05)
        mat_ground = make_mat("ground_mat", base_tex=img_g_alb, mr_tex=img_g_mr, em_tex=img_g_em, emissive_strength=1.45)
        mat_skirt = horizon_material("ground_skirt_dark", (0.207, 0.235, 0.286), 0.14, 0.72, 0.34)
        mat_wall = make_mat("wall_dark", "#242231", metallic=0.30, roughness=0.43)
        mat_wall_mid = make_mat("wall_mid", "#313449", metallic=0.28, roughness=0.36)
        mat_deck = make_mat("deck_dark", "#1a1e2b", metallic=0.42, roughness=0.58)
        # Zero roughness selects the stable, non-stochastic reflection path in
        # ssr_override.wesl. Restrict it to the polished pads and roof panels.
        mat_pad = make_mat("pad_steel", "#2c333f", metallic=0.5, roughness=0.0)
        mat_roof_mirror = make_mat("roof_mirror", "#687590", metallic=0.82, roughness=0.0,
                                   emissive="#4f6078", emissive_strength=0.83)
        mat_roof_wh = make_mat("roof_wh_dark", "#333040", metallic=0.48, roughness=0.46)
        mat_win_yel = make_mat("win_yellow", "#ffd838", emissive="#ffc818", emissive_strength=1.95)
        mat_win_amb = make_mat("win_amber", "#46517a", emissive="#758ace", emissive_strength=0.58)
        mat_win_blue = make_mat("win_blue", "#233691", metallic=0.48, roughness=0.20,
                                emissive="#485baa", emissive_strength=0.86)
        mat_lobby_blue = make_mat("lobby_blue", "#7cb4f4", metallic=0.30, roughness=0.16,
                                  emissive="#5c9ce8", emissive_strength=1.45)
        mat_steel = make_mat("steel_dark", "#373744", metallic=0.62, roughness=0.4,
                             emissive="#1a2031", emissive_strength=0.82)
        mat_sphere = studio_metal("sphere_dark", "sphere", "#363343", 0.96)
        mat_stack = studio_metal("stack_dark", "pipe", "#211e2d", 0.74)
        mat_tank_dark = studio_metal("tank_dark", "pipe", "#23202a", 0.64)
        # The baked foothill gradient handles the join. Opaque slopes ensure
        # distance fog sees the mountain instead of the horizon behind it.
        mat_mtn = make_mat("mountain_dark", base_tex=load_image(generate_ridge_fade(True)),
                           metallic=0.16, roughness=0.72)
        mat_fence = make_mat("fence_gold", base_tex=img_fence, em_tex=img_fence, emissive_strength=1.25)
        mat_fence_cap = make_mat("fence_cap", "#e8aa3a", emissive="#d88e1c", emissive_strength=1.65)
        mat_tb = make_mat("CoolingTower_Blue", base_tex=img_tower_blue, em_tex=img_tower_blue,
                          emissive_strength=1.35, roughness=0.2, double_sided=True)
        mat_to = make_mat("CoolingTower_Orange", base_tex=img_tower_orange, em_tex=img_tower_orange,
                          emissive_strength=1.40, roughness=0.2, double_sided=True)
        mat_trim_b = make_mat("trim_blue", "#48b8ff", emissive="#8adfff", emissive_strength=2.15)
        mat_trim_o = make_mat("trim_orange", "#ffaa48", emissive="#ffc2ab", emissive_strength=2.15)
        mat_gal_b = make_mat("gallery_blue", base_tex=img_gal_b, em_tex=img_gal_b,
                             emissive_strength=1.94, roughness=0.18, blend=True, alpha=0.95, double_sided=True)
        mat_gal_o = make_mat("gallery_orange", base_tex=img_gal_o, em_tex=img_gal_o,
                             emissive_strength=2.14, roughness=0.18, blend=True, alpha=0.95, double_sided=True)
        mat_pipe_b = make_mat("pipe_blue", "#2098ff", emissive="#0c78f0", emissive_strength=1.65)
        mat_pipe_o = make_mat("pipe_orange", "#ff4e14", emissive="#f03006", emissive_strength=1.65)
        mat_elbow_b = make_mat("elbow_blue", base_tex=img_tower_blue, em_tex=img_tower_blue,
                               emissive_strength=1.35, roughness=0.18)
        mat_elbow_o = make_mat("elbow_orange", base_tex=img_tower_orange, em_tex=img_tower_orange,
                               emissive_strength=1.35, roughness=0.18)
        mat_ves_b = vessel_material(tex_paths, True)
        mat_ves_o = vessel_material(tex_paths, False)
        mat_turb = make_mat("turbine_dark", "#303a48", metallic=0.35, roughness=0.36,
                            emissive="#101824", emissive_strength=0.22)
        mat_lamp_p = make_mat("lamp_pole", "#7281a6", metallic=0.45, roughness=0.35,
                              emissive="#718ab6", emissive_strength=0.81)
        mat_lamp_b = make_mat("lamp_bulb", "#b8d6f4", emissive="#84b4e8", emissive_strength=1.45)
        truck_blue_mats = {
            "cab": make_mat("tcab", "#242a36", metallic=0.58, roughness=0.28),
            "glass": make_mat("tglass", "#0b1018", metallic=0.85, roughness=0.12),
            "chassis": make_mat("tchas", "#10141c", metallic=0.45, roughness=0.55),
            "hubs": make_mat("thub", "#687282", metallic=0.85, roughness=0.25),
            "trailer": make_mat("ttrl_b", "#1444e8", emissive="#183cb8", emissive_strength=1.15),
            "sill": make_mat("parked_strip", "#9cdbff", emissive="#49bfff", emissive_strength=2.6),
            "rib": make_mat("parked_rib", "#1f367e", metallic=0.25, roughness=0.45),
        }
        truck_amb_mats = dict(truck_blue_mats)
        truck_amb_mats["trailer"] = make_mat("ttrl_a", "#ff8408", emissive="#fd9222", emissive_strength=1.23)
    else:
        # Bright architectural clay white-model theme (00:06)
        set_world_color(scene, "#eef2f7", "#dfe6ef", strength=1.55)
        mat_ground = make_mat("ground_day", base_tex=img_g_alb, metallic=0.0, roughness=0.84)
        mat_skirt = make_mat("ground_skirt_day", (0.90, 0.915, 0.935), metallic=0.0, roughness=0.86)
        mat_wall = make_mat("wall_day", "#f4f6f9", metallic=0.0, roughness=0.72)
        mat_wall_mid = make_mat("wall_mid_day", "#eef1f5", metallic=0.0, roughness=0.72)
        mat_deck = make_mat("deck_day", "#f1f3f6", metallic=0.0, roughness=0.80)
        mat_pad = mat_deck
        mat_roof_mirror = make_mat("roof_blue_day", "#2558eb", metallic=0.08, roughness=0.42)
        mat_roof_wh = make_mat("roof_wh_day", "#1e4de0", metallic=0.08, roughness=0.40)
        mat_win_yel = make_mat("win_day", "#434f62", metallic=0.2, roughness=0.35)
        mat_win_amb = mat_win_yel
        mat_win_blue = make_mat("win_blue_day", "#2558eb", metallic=0.1, roughness=0.38)
        mat_lobby_blue = make_mat("lobby_day", "#dce6f5", metallic=0.15, roughness=0.32)
        mat_steel = make_mat("steel_day", "#eceff4", metallic=0.08, roughness=0.65)
        mat_sphere = make_mat("sphere_day", "#f5f7fa", metallic=0.10, roughness=0.48)
        mat_stack = make_mat("stack_day", "#f4f6f9", metallic=0.04, roughness=0.65)
        mat_tank_dark = make_mat("tank_day", "#edf0f5", metallic=0.06, roughness=0.58)
        mat_mtn = make_mat("mountain_day", base_tex=load_image(generate_ridge_fade(False)),
                           metallic=0.0, roughness=0.88, blend=True)
        mat_fence = make_mat("fence_day", base_tex=img_fence, metallic=0.0, roughness=0.78)
        mat_fence_cap = make_mat("fence_cap_day", "#f6f8fa", metallic=0.0, roughness=0.68)
        mat_tb = make_mat("CoolingTower_Blue", base_tex=img_tower_blue, em_tex=img_tower_blue,
                          emissive_strength=0.35, roughness=0.45, double_sided=True)
        mat_to = make_mat("CoolingTower_Orange", base_tex=img_tower_orange, em_tex=img_tower_orange,
                          emissive_strength=0.35, roughness=0.45, double_sided=True)
        mat_trim_b = make_mat("trim_blue_d", "#3668ff", roughness=0.35)
        mat_trim_o = make_mat("trim_red_d", "#f03824", roughness=0.35)
        mat_gal_b = make_mat("gallery_blue_d", "#d9e4f7", roughness=0.48)
        mat_gal_o = make_mat("gallery_red_d", "#f7dada", roughness=0.48)
        mat_pipe_b = make_mat("pipe_blue_d", "#2454e8", roughness=0.42)
        mat_pipe_o = make_mat("pipe_red_d", "#e43422", roughness=0.42)
        mat_elbow_b = make_mat("elbow_blue_d", "#e4ebf5", roughness=0.52)
        mat_elbow_o = make_mat("elbow_red_d", "#f2e4e4", roughness=0.52)
        mat_ves_b = make_mat("HoloVessel_Blue", color="#2052eb", roughness=0.38)
        mat_ves_o = make_mat("HoloVessel_Orange", color="#eb2c1a", roughness=0.38)
        mat_turb = make_mat("turbine_day", "#f2f4f8", roughness=0.62)
        mat_lamp_p = make_mat("lamp_pole_d", "#cfd6e0", roughness=0.65)
        mat_lamp_b = make_mat("lamp_bulb_d", "#ffffff", roughness=0.4)
        truck_blue_mats = {
            "cab": make_mat("tcab_d", "#f4f6f9", roughness=0.48),
            "glass": make_mat("tglass_d", "#333e4f", roughness=0.25),
            "chassis": make_mat("tchas_d", "#454f5e", roughness=0.65),
            "hubs": make_mat("thub_d", "#cfd6e0", roughness=0.35),
            "trailer": make_mat("ttrl_bd", "#2052e8", roughness=0.38),
        }
        truck_amb_mats = truck_blue_mats

    cap_b = cap_material(tex_paths, True) if is_dark else mat_trim_b
    cap_o = cap_material(tex_paths, False) if is_dark else mat_trim_o

    # 1. Ground plane + large circular horizon skirt (eliminates square corner seams)
    ground = add_plane("Factory_Ground", GROUND_SIZE, GROUND_SIZE, (0, 0, 0), mat=mat_ground, col=col_ground)
    ground_skirt = add_disc("Factory_GroundSkirt", 780.0, (0, 0, -0.06), segs=64, mat=mat_skirt, col=col_ground)

    if is_dark:
        add_road_markings(col_detail)

    # 2. Central compound raised platform (z = 0..0.38) — keep curb slab out of col_static so its
    # huge 52x48 top/bottom faces do not starve building walls of UV_1 texels; `compound_deck_top`
    # receives its own dedicated 1K GI bake.
    DECK_Z = 0.38
    add_box("compound_deck_curb", (52.4, 48.4, DECK_Z), (0, 0, 0), mat=mat_deck, col=col_detail, bevel=0.06)
    compound_deck_top = add_plane("Factory_CompoundDeck", 52.0, 48.0, (0, 0, DECK_Z + 0.015), mat=mat_deck, col=col_ground)

    # Shallow steel ramp from the gate to the raised factory slab.
    ramp_mat = mat_deck
    if is_dark:
        x, y = np.meshgrid(np.linspace(6, 14, 256), np.linspace(-24, -27.6, 128))
        shade = np.exp(-((x - 8.4) / 1.28)**2 - ((y + 24.5) / 3.4)**2)
        beam = np.exp(-((x - 11.3) / 1.65)**2 - ((y + 26.8) / 3.2)**2)
        fill = np.array([0.278, 0.327, 0.42]) * (1 - shade * 0.68)[..., None]
        fill += np.array([0.018, 0.068, 0.254]) * beam[..., None]
        rgba = np.dstack([fill, np.ones_like(x)])
        path = save_rgba_png("apron", (255 * rgba).astype(np.uint8), os.path.join(TEX_DIR, "apron.png"))
        ramp_mat = make_mat("apron", "#303340", metallic=0.3, roughness=0.43,
                            em_tex=load_image(path), emissive_strength=1.06)
    ramp = add_plane("gate_ramp", 8.02, 3.65, (10, -25.8, 0.2), mat=ramp_mat, col=col_detail)
    ramp.rotation_euler.x = math.atan(0.395 / 3.6)

    # 3. Golden vertical-slat perimeter fence (X in [-26, 26], Y in [-24, 24], gate gap X in [6, 14] on Y=-24)
    FH = 1.92
    FT = 0.24
    fence_segs = [
        ("fence_n", 52.2, FT, (0.0, 24.0, DECK_Z), "x"),
        ("fence_w", FT, 48.2, (-26.0, 0.0, DECK_Z), "y"),
        ("fence_e", FT, 48.2, (26.0, 0.0, DECK_Z), "y"),
        ("fence_sw", 32.0, FT, (-10.0, -24.0, DECK_Z), "x"),
        ("fence_se", 12.0, FT, (20.0, -24.0, DECK_Z), "x"),
    ]
    for fn, sx, sy, loc, axis in fence_segs:
        fo = add_box(fn, (sx, sy, FH), loc, mat=mat_fence, col=col_glow if is_dark else col_static)
        assign_strip_uv(fo, repeat_len=6.8, z0=0.0, height=FH, axis=axis)
        # Continuous glowing top cap rail
        cap_w = sx + (0.08 if axis == "y" else 0.14)
        cap_d = sy + (0.08 if axis == "x" else 0.14)
        add_box(f"{fn}_cap", (cap_w, cap_d, 0.13), (loc[0], loc[1], DECK_Z + FH - 0.01),
                mat=mat_fence_cap, col=col_glow if is_dark else col_static)

    # Corner dark/trim posts
    for cx, cy in [(-26, -24), (-26, 24), (26, -24), (26, 24), (6, -24), (14, -24)]:
        add_box(f"fpost_{cx}_{cy}", (0.48, 0.48, FH + 0.22), (cx, cy, DECK_Z), mat=mat_wall, col=col_static)

    # 4. Modern arched main gate (X=10, Y=-24)
    add_box("gate_pier_l", (1.25, 1.5, 4.1), (5.9, -24.0, 0.0), mat=mat_wall, col=col_static, bevel=0.1)
    add_box("gate_pier_r", (1.25, 1.5, 4.1), (14.1, -24.0, 0.0), mat=mat_wall, col=col_static, bevel=0.1)
    add_box("gate_beam", (10.2, 1.75, 1.05), (10.0, -24.0, 3.65), mat=mat_wall, col=col_static, bevel=0.18)
    add_box("gate_booth", (1.6, 1.4, 2.7), (8.4, -24.0, 0.0), mat=mat_wall_mid, col=col_static, bevel=0.06)
    add_box("gate_booth_win", (1.1, 1.48, 0.95), (8.4, -24.0, 1.25), mat=mat_win_blue, col=col_glow if is_dark else col_static)
    add_box("gate_strip", (7.8, 0.14, 0.10), (10.0, -24.9, 3.85), mat=mat_win_blue, col=col_glow if is_dark else col_static)
    # The arm, its post and the moving vehicle live together in gate_{mode}.glb.
    for mx in (6.62, 13.36):
        add_box(f"ramp_guide_{mx}", (0.048, 3.58, 0.012), (mx, -25.8, 0.21),
                rot=(0.106, 0, 0), mat=mat_lamp_b, col=col_detail)
    for mx in (5.9, 14.1):
        add_box(f"pier_trim_{mx}", (0.7, 0.055, 3.0), (mx, -24.764, 0.37),
                mat=mat_steel, col=col_detail, bevel=0.022)
        add_box(f"pier_lamp_{mx}", (0.4, 0.068, 0.10), (mx, -24.794, 3.22),
                mat=mat_lamp_b, col=col_glow)
    add_box("booth_awning", (1.86, 1.72, 0.17), (8.4, -24.0, 2.68), mat=mat_steel,
            col=col_detail, bevel=0.05)
    add_box("booth_sill", (1.27, 0.22, 0.11), (8.4, -24.78, 1.16), mat=mat_steel, col=col_detail)
    add_box("booth_mullion", (0.055, 0.12, 1.02), (8.4, -24.76, 1.23), mat=mat_wall, col=col_detail)

    # 5. Twin front square glossy-roof factory buildings (00:26!)
    add_twin_building("front_bldg_a", 10.0, 8.75, 3.45, (-15.1, -17.36, DECK_Z),
                      mat_wall, mat_roof_mirror, mat_win_yel, col_static, col_detail, col_glow if is_dark else col_static)
    add_twin_building("front_bldg_b", 10.0, 8.75, 3.45, (-3.9, -17.36, DECK_Z),
                      mat_wall, mat_roof_mirror, mat_win_yel, col_static, col_detail, col_glow if is_dark else col_static)

    # 6. Left-front boxy yellow-window building (00:16!)
    add_box("left_bldg", (8.8, 6.8, 5.1), (-19.2, 3.8, DECK_Z), mat=mat_wall, col=col_static, bevel=0.08)
    add_box("left_bldg_rim", (9.0, 7.0, 0.28), (-19.2, 3.8, DECK_Z + 5.05), mat=mat_wall_mid, col=col_static)
    add_box("left_bldg_roof", (8.58, 6.58, 0.06), (-19.2, 3.8, DECK_Z + 5.32),
            mat=mat_roof_mirror, col=col_detail)
    # 4 bright rectangular yellow windows on -Y face (2x2) + 2 on -X face
    for wx in (-21.0, -17.4):
        for wz in (1.25, 3.25):
            add_box(f"lb_wy_{wx}_{wz}", (1.85, 0.10, 1.25), (wx, 0.36, DECK_Z + wz),
                    mat=mat_win_yel, col=col_glow if is_dark else col_static)
    for wy in (2.1, 5.3):
        add_box(f"lb_wx_{wy}", (0.10, 1.45, 1.25), (-23.64, wy, DECK_Z + 3.25),
                mat=mat_win_yel, col=col_glow if is_dark else col_static)
    add_box("lb_wx_low", (0.10, 1.45, 1.25), (-23.64, 2.1, DECK_Z + 1.25),
            mat=mat_win_yel, col=col_glow if is_dark else col_static)

    # 7. Long low dark central divider halls (shortened slightly on -X to keep twin accent tanks unobstructed)
    for side, x, y, width, depth in [("left", -7.65, -10.15, 12.8, 1.82),
                                     ("right", 10.1, -10.05, 15.0, 1.72)]:
        add_box(f"hall_{side}", (width, depth, 4.30), (x, y, DECK_Z),
                mat=mat_wall, col=col_static, bevel=0.08)
        add_box(f"hall_{side}_roof", (width - 0.25, depth - 0.22, 0.06), (x, y, DECK_Z + 4.28),
                mat=mat_steel, col=col_detail)
        for sign in (-1, 1):
            add_box(f"hall_{side}_rim_{sign}", (width, 0.14, 0.19),
                    (x, y + sign * (depth * 0.5 - 0.07), DECK_Z + 4.29), mat=mat_wall, col=col_static)
    add_box("hall_mid_box", (3.6, 3.2, 2.8), (1.0, -8.8, DECK_Z), mat=mat_wall_mid, col=col_static, bevel=0.06)
    add_box("hall_mid_win", (1.6, 0.10, 0.85), (1.0, -10.44, DECK_Z + 1.15),
            mat=mat_win_amb, col=col_glow if is_dark else col_static)

    # 8. Right-front modern stepped office/control complex (behind main gate, 00:09 & 00:19!)
    # Lower glazed blue-lit lobby annex
    add_box("office_lobby", (6.8, 4.8, 3.85), (10.8, -14.8, DECK_Z), mat=mat_wall, col=col_static, bevel=0.08)
    add_box("office_lobby_glass", (5.8, 4.92, 2.75), (10.8, -14.8, DECK_Z + 0.55),
            mat=mat_lobby_blue, col=col_glow if is_dark else col_static)
    add_box("office_lobby_glass_x", (6.92, 3.8, 2.75), (10.8, -14.8, DECK_Z + 0.55),
            mat=mat_lobby_blue, col=col_glow if is_dark else col_static)
    for mx in (-1.4, 0.0, 1.4):
        add_box(f"lobby_mul_{mx}", (0.20, 5.0, 3.6), (10.8 + mx, -14.8, DECK_Z), mat=mat_wall, col=col_static)
    # Taller multi-story office block with 4 horizontal glowing blue ribbon strips
    add_box("office_main", (8.8, 7.6, 7.2), (19.6, -15.2, DECK_Z), mat=mat_wall, col=col_static, bevel=0.22)
    add_box("office_pent", (4.8, 4.2, 1.3), (20.4, -14.6, DECK_Z + 7.2), mat=mat_wall_mid, col=col_static, bevel=0.12)
    for fl in range(4):
        fz = DECK_Z + 0.85 + fl * 1.55
        add_box(f"office_strip_{fl}", (9.02, 7.82, 0.68), (19.6, -15.2, fz),
                mat=mat_win_blue, col=col_glow if is_dark else col_static, bevel=0.08)

    # Recessed facade mullions and downlights on the control-room entrance.
    if is_dark:
        mat_neon = make_mat("lobby_led", "#d4deff", emissive="#9fb8ff", emissive_strength=3.2)
        mat_glass = make_mat("lobby_smoked_glass", "#121831", metallic=0.55, roughness=0.1,
                             emissive="#1b2c71", emissive_strength=0.72)
        for i in range(13):
            mx = 7.93 + i * 0.48
            add_box(f"lobby_slat_{i}", (0.068, 0.11, 3.27), (mx, -17.31, DECK_Z + 0.3),
                    mat=mat_steel, col=col_detail)
        for mx in (7.91, 9.35, 12.23, 13.67):
            add_box(f"lobby_led_{mx}", (0.062, 0.09, 2.82), (mx, -17.39, DECK_Z + 0.34),
                    mat=mat_neon, col=col_glow)
        for z in (0.16, 1.67, 3.30):
            add_box(f"lobby_beam_{z}", (7.08, 5.14, 0.115), (10.8, -14.8, DECK_Z + z),
                    mat=mat_steel if z > 0.2 else mat_neon, col=col_detail)
        add_box("lobby_door", (2.5, 0.16, 1.5), (10.8, -17.42, DECK_Z + 0.18),
                mat=mat_glass, col=col_detail)
        add_box("lobby_canopy", (3.2, 0.84, 0.13), (10.8, -17.75, DECK_Z + 1.72),
                mat=mat_steel, col=col_detail, bevel=0.035)
        for mx in (5.9, 8.4, 14.1):
            add_box(f"gate_plinth_{mx}", (2.08, 2.45, 0.52), (mx, -24.0, 0.0),
                    mat=mat_steel, col=col_detail, bevel=0.075)

    # Narrow mullions on the side glazing catch light as the camera moves.
    for k in range(7):
        add_box(f"lobby_fin_{k}", (0.12, 0.08, 2.86), (7.33, -16.63 + k * 0.61, DECK_Z + 0.50),
                mat=mat_steel, col=col_detail)
    # 9. Tall open steel lattice distillation tower.
    spawn_mesh_copy("lattice_frame", sc_lattice["lattice_frame"], loc=(-14.2, 10.0, DECK_Z), scale=(0.81, 0.81, 0.88), mat=mat_steel, col=col_detail)
    spawn_mesh_copy("lattice_column", sc_lattice["lattice_column"], loc=(-14.2, 10.0, DECK_Z), scale=(0.81, 0.81, 0.88), mat=mat_tank_dark, col=col_detail, cyl_uv=True)

    for i in range(6):
        z = DECK_Z + (2.80 + 2.95 * i) * 0.88
        for x in (-16.68, -11.72):
            add_tube_polyline(f"lattice_brace_{i}_{x}", [(x, 7.53, z), (x, 12.47, z + 2.59)],
                              0.075, mat_steel, col_detail, segs=8)
    # Alternating flights and landings on the front of the fractionation column.
    for level in range(7):
        z = DECK_Z + (2.80 + 2.95 * level) * 0.88
        add_box(f"landing_{level}", (2.74, 1.35, 0.18), (-14.2, 6.84, z),
                mat=mat_steel, col=col_detail)
        if level < 6:
            sign = 1 if level % 2 == 0 else -1
            for step in range(1, 11):
                add_box(f"step_{level}_{step}", (0.24, 0.88, 0.105),
                        (-14.2 + sign * (step - 5.5) * 0.205, 6.84, z + step * 0.236),
                        mat=mat_steel, col=col_detail)
    for side in (-1, 1):
        add_box(f"stair_post_{side}", (0.148, 0.148, 18.36),
                (-14.2 + side * 1.30, 6.24, DECK_Z), mat=mat_steel, col=col_detail)
    # 10. Two dark cylindrical storage tanks behind lattice tower
    add_cyl("rear_tank_1", 2.9, 6.2, (-7.5, 13.0, DECK_Z), segs=36, mat=mat_tank_dark, col=col_detail, cyl_uv=True)
    add_cyl("rear_tank_2", 2.5, 5.2, (-3.5, 17.9, DECK_Z), segs=36, mat=mat_tank_dark, col=col_detail, cyl_uv=True)
    add_cyl("rear_tank_3", 1.8, 4.0, (22.4, 2.0, DECK_Z), segs=28, mat=mat_tank_dark, col=col_detail, cyl_uv=True)

    for i, (cx, cy, radius, height) in enumerate([(-7.5, 13, 2.9, 6.2), (-3.5, 17.9, 2.5, 5.2),
                                                   (22.4, 2, 1.8, 4)]):
        add_cyl(f"hatch_{i}", radius * 1.02, 0.126, (cx, cy, DECK_Z + height),
                mat=mat_wall_mid, col=col_detail)
        add_cyl(f"vent_{i}", 0.14, 0.48, (cx, cy, DECK_Z + height), segs=16,
                mat=mat_steel, col=col_detail)

    # 11. Twin iconic hyperbolic cooling towers (Sculta!)
    BLUE_TOWER_POS = (5.3, 9.8, DECK_Z)
    ORANGE_TOWER_POS = (17.5, 9.8, DECK_Z)
    spawn_mesh_copy("CoolingTower_Blue", sc_cooling["cooling_shell"], loc=BLUE_TOWER_POS,
                    scale=(1.02, 1.02, 0.90), mat=mat_tb, col=col_glow, cyl_uv=True)
    spawn_mesh_copy("CoolingTower_Blue_Rim", sc_cooling["cooling_top_rim"], loc=BLUE_TOWER_POS,
                    scale=(1.02, 1.02, 0.90), mat=mat_trim_b, col=col_glow)
    spawn_mesh_copy("CoolingTower_Blue_Base", sc_cooling["cooling_base_ring"], loc=BLUE_TOWER_POS,
                    scale=(1.02, 1.02, 0.90), mat=mat_steel, col=col_detail)

    spawn_mesh_copy("CoolingTower_Orange", sc_cooling["cooling_shell"], loc=ORANGE_TOWER_POS,
                    scale=(1.06, 1.06, 0.95), mat=mat_to, col=col_glow, cyl_uv=True)
    spawn_mesh_copy("CoolingTower_Orange_Rim", sc_cooling["cooling_top_rim"], loc=ORANGE_TOWER_POS,
                    scale=(1.06, 1.06, 0.95), mat=mat_trim_o, col=col_glow)
    spawn_mesh_copy("CoolingTower_Orange_Base", sc_cooling["cooling_base_ring"], loc=ORANGE_TOWER_POS,
                    scale=(1.06, 1.06, 0.95), mat=mat_steel, col=col_detail)

    # 12. Tall slender tapered smokestack (Sculta, between & slightly in front of cooling towers)
    STACK_POS = (-0.6, -2.0, DECK_Z)
    spawn_mesh_copy("smokestack_body", sc_stack["smokestack_body"], loc=STACK_POS, scale=(0.89, 0.89, 1.0), mat=mat_stack, col=col_detail, cyl_uv=True)
    spawn_mesh_copy("smokestack_rings", sc_stack["smokestack_rings"], loc=STACK_POS, scale=(0.89, 0.89, 1.0), mat=mat_steel, col=col_detail)
    spawn_mesh_copy("smokestack_base_glow", sc_stack["smokestack_base_glow"], loc=STACK_POS, scale=(0.89, 0.89, 1.0),
                    mat=mat_trim_b if is_dark else mat_steel, col=col_glow if is_dark else col_detail)

    # 13. Left (BLUE) & Right (ORANGE) elevated glowing pipe galleries + elbow ducts + process vessels
    def build_gallery(tag, cx, cy, length, mat_glow, mat_elbow, mat_ves, vessel_xs, rear_dark_elbow_x=None):
        gz = DECK_Z + 2.45
        gh = 2.65
        gw = 3.1
        # Dark lower plinth & translucent luminous glass/grid corridor core with inner conduits
        add_box(f"{tag}_plinth", (length, gw, 2.45), (cx, cy, DECK_Z), mat=mat_wall, col=col_static)
        core = add_box(f"{tag}_glow_core", (length - 0.3, gw - 0.25, gh - 0.22), (cx, cy, gz + 0.10),
                       mat=mat_glow, col=col_glow if is_dark else col_static)
        n_bays = 8
        if is_dark:
            assign_gallery_uv(core)
            core.visible_shadow = False
            inner_pipe_mat = mat_pipe_b if tag == "gal_left" else mat_pipe_o
            add_tube_polyline(f"{tag}_inner_p0", [
                (cx - length * 0.48, cy, gz + 0.95), (cx + length * 0.48, cy, gz + 0.95),
            ], 0.28, inner_pipe_mat, col_glow)
            add_tube_polyline(f"{tag}_inner_p1", [
                (cx - length * 0.48, cy + 0.45, gz + 1.65), (cx + length * 0.48, cy + 0.45, gz + 1.65),
            ], 0.24, mat_steel, col_detail)
        # Expose the glowing glass canopy between the steel ribs.
        for side in (-1, 1):
            add_box(f"{tag}_beam_t_{side}", (length + 0.2, 0.16, 0.155),
                    (cx, cy + side * gw * 0.5, gz + gh - 0.10), mat=mat_steel, col=col_detail)
        add_box(f"{tag}_beam_b", (length + 0.2, gw + 0.2, 0.20), (cx, cy, gz), mat=mat_steel, col=col_detail)
        for i in range(n_bays + 1):
            mx = cx - length * 0.5 + i * (length / n_bays)
            add_box(f"{tag}_cross_{i}", (0.107, gw + 0.12, 0.15), (mx, cy, gz + gh - 0.10),
                    mat=mat_steel, col=col_detail)
            for sy_s in (-1, 1):
                add_box(f"{tag}_mul_{i}_{sy_s}", (0.118, 0.14, gh + 0.1),
                        (mx, cy + sy_s * (gw * 0.5 + 0.02), gz), mat=mat_steel, col=col_detail)
        # Curved glowing elbow ducts descending into glowing cylindrical vessels
        for idx, vx in enumerate(vessel_xs):
            spawn_mesh_copy(f"{tag}_elbow_{idx}", sc_elbow["elbow_duct"],
                            loc=(vx, cy - gw * 0.45, DECK_Z), mat=mat_elbow, col=col_glow, cyl_uv=True)
            add_cyl(f"{tag}_vessel_{idx}", 1.48, 2.65, (vx, cy - gw * 0.45 - 3.15, DECK_Z),
                    segs=32, mat=mat_ves, col=col_glow, cyl_uv=True)
            vessel_cap(f"{tag}_vring_{idx}", 1.56, (vx, cy - gw * 0.45 - 3.15, DECK_Z + 2.55),
                       cap_b if tag == "gal_left" else cap_o, col_glow)
        if rear_dark_elbow_x is not None:
            add_tube_polyline(f"{tag}_rear_pipe", [
                (rear_dark_elbow_x, cy, gz + 1.3),
                (rear_dark_elbow_x, cy + 2.8, gz + 1.3),
                (rear_dark_elbow_x, cy + 4.4, gz + 0.4),
                (rear_dark_elbow_x, cy + 4.8, DECK_Z + 0.8),
            ], 0.68, mat_steel, col_detail)

    build_gallery("gal_left", -8.2, -0.6, 12.2, mat_gal_b, mat_elbow_b, mat_ves_b, [-12.2, -4.0], rear_dark_elbow_x=-3.2)
    build_gallery("gal_right", 10.6, -0.6, 12.8, mat_gal_o, mat_elbow_o, mat_ves_o, [5.8, 14.8], rear_dark_elbow_x=4.0)

    # Curved steam return between the common stack and each gallery.
    for sign, endpoint in [(-1, -3.0), (1, 4.65)]:
        bend = endpoint - sign * 1.15
        elbow = [(-0.6, -1.85, DECK_Z + 1.2), (bend, -1.85, DECK_Z + 1.2)]
        for step in range(9):
            angle = step * math.pi / 16
            elbow.append((bend + sign * 1.15 * math.sin(angle), -1.85,
                          DECK_Z + 2.35 - 1.15 * math.cos(angle)))
        elbow.extend([(endpoint, -1.85, DECK_Z + 3.10), (endpoint, -1.5, DECK_Z + 3.8),
                      (endpoint, -0.4, DECK_Z + 3.8)])
        add_tube_polyline(f"steam_return_{sign}", elbow[0:1] + elbow[2:], 0.48, mat_stack, col_detail)

    # 14. Twin small accent holographic tanks in the open front-left courtyard (unoccluded from hero!).
    # `accent_tank_orange` is placed in `col_render_only` (exported as standalone clickable GLB
    # `accent_tank_orange_{mode}.glb` and spawned as `node-accent-tank-orange` for 00:09 -> 00:11 drill-down).
    col_render_only = get_or_create_collection("RenderOnlyTrucks")
    add_cyl("accent_tank_blue", 1.45, 3.25, (-22.6, -2.85, DECK_Z), segs=32, mat=mat_ves_b, col=col_glow, cyl_uv=True)
    vessel_cap("accent_tank_blue_cap", 1.52, (-22.6, -2.85, DECK_Z + 3.20), cap_b, col_glow)
    add_cyl("accent_tank_orange", 1.48, 3.35, (-20.08, -5.50, DECK_Z), segs=32, mat=mat_ves_o, col=col_render_only, cyl_uv=True)
    vessel_cap("accent_tank_orange_cap", 1.54, (-20.08, -5.50, DECK_Z + 3.30), cap_o, col_render_only)

    add_tube_polyline("pipe_line_b1", [
        (-19.2, 0.43, DECK_Z + 0.14), (-19.2, -1.16, DECK_Z + 0.14), (-22.6, -1.16, DECK_Z + 0.14),
        (-22.6, -2.85, DECK_Z + 0.14),
    ], 0.14, mat_pipe_b, col_glow)
    add_tube_polyline("pipe_line_o1", [
        (-20.08, -6.87, DECK_Z + 0.22), (-20.08, -8.1, DECK_Z + 0.22), (-13.2, -8.1, DECK_Z + 0.22),
        (-13.2, -5.2, DECK_Z + 0.22),
    ], 0.095, mat_pipe_o, col_glow)
    add_tube_polyline("pipe_line_o2", [
        (-20.70, -6.72, DECK_Z + 0.22), (-20.70, -8.64, DECK_Z + 0.22),
        (-12.52, -8.64, DECK_Z + 0.22), (-12.52, -5.42, DECK_Z + 0.22),
    ], 0.085, mat_pipe_o, col_glow)

    # 15. Back-left external tank farm (4 Hortonspheres in 2x2 on raised pad, Sculta!)
    add_box("ext_tank_pad", (23.0, 17.5, 0.30), (17.5, 48.0, 0.0), mat=mat_pad, col=col_detail)
    exterior = [(12.3, 43.8), (22.3, 43.8), (12.3, 52.2), (22.3, 52.2)]
    for idx, (sx, sy) in enumerate(exterior):
        spawn_mesh_copy(f"ext_sphere_{idx}", sc_sphere["sphere_vessel"], loc=(sx, sy, 0.30),
                        scale=(1.02, 1.02, 1.02), mat=mat_sphere, col=col_detail, cyl_uv=True)
        spawn_mesh_copy(f"ext_sframe_{idx}", sc_sphere["sphere_frame"], loc=(sx, sy, 0.30),
                        scale=(1.02, 1.02, 1.02), mat=mat_steel, col=col_detail)

    for index, (a, b) in enumerate([(0, 1), (2, 3), (0, 2), (1, 3)]):
        (x1, y1), (x2, y2) = exterior[a], exterior[b]
        add_tube_polyline(f"ext_header_{index}", [(x1, y1, 9.05), (x1, y1, 9.82),
                          (x2, y2, 9.82), (x2, y2, 9.05)], 0.112, mat_steel, col_detail)
    for x in (6.08, 28.92):
        add_box(f"ext_kerb_{x}", (0.16, 17.48, 0.43), (x, 48, 0.30), mat=mat_steel, col=col_detail)
    for y in (39.33, 56.67):
        add_box(f"ext_kerb_{y}", (23, 0.16, 0.43), (17.5, y, 0.30), mat=mat_steel, col=col_detail)

    # 16. Right-side external arched barrel-vault warehouses (3 hangars)
    add_barrel_warehouse("wh_back_1", 9.2, 16.5, 3.0, 2.9, (54.0, 20.6, 0.0),
                         mat_wall, mat_roof_wh, mat_win_amb, col_static, col_static, col_glow if is_dark else col_static)
    add_barrel_warehouse("wh_back_2", 9.2, 16.5, 3.0, 2.9, (54.0, 2.6, 0.0),
                         mat_wall, mat_roof_wh, mat_win_amb, col_static, col_static, col_glow if is_dark else col_static)
    add_barrel_warehouse("wh_mid", 7.8, 12.6, 2.6, 2.4, (46.55, -14.4, 0.0),
                         mat_wall, mat_roof_wh, mat_win_blue if is_dark else mat_win_amb,
                         col_static, col_static, col_glow if is_dark else col_static)

    # 17. Transformer yard, behind the northern loop on the left.
    add_box("left_yard_pad", (19.0, 21.0, 0.25), (-13.0, 50.5, 0.0), mat=mat_pad, col=col_detail)
    for y in (40, 61):
        add_box(f"yard_wall_{y}", (19, 0.3, 1.4), (-13, y, 0), mat=mat_wall, col=col_static)
    add_box("yard_wall_w", (0.3, 21, 1.4), (-22.5, 50.5, 0), mat=mat_wall, col=col_static)
    for i in range(4):
        cx = -14.3 + i * 2.6
        add_box(f"yard_rack_{i}", (1.52, 4.9, 1.06), (cx, 51.0, 0.25),
                mat=mat_gal_b, col=col_glow if is_dark else col_static)
        for y in (48.5, 53.5):
            add_box(f"yard_end_{i}_{y}", (1.68, 0.20, 1.20), (cx, y, 0.25), mat=mat_steel, col=col_detail)
    for i in range(3):
        for j in range(2):
            add_box(f"yard_ctrl_{i}_{j}", (2.6, 2.9, 1.72), (-19 + i * 3.0, 42.5 + j * 14.8, 0.25),
                    mat=mat_wall, col=col_static, bevel=0.06)

    # 18. Smooth, layered mountain ridges in the distance.
    col_mtn = get_or_create_collection("Mountains")
    terrain = []
    if is_dark:
        for index, (x, y, rx, ry, height, seed) in enumerate([
            (-46, 112, 23, 18, 8.4, 11), (-12, 99, 23, 17, 9.6, 23),
            (32, 106, 23, 16, 8.25, 37), (99, 77, 27, 16, 8.9, 53),
            (127, 71, 36, 20, 11.8, 71), (141, 37, 29, 24, 12.0, 73),
        ]):
            add_mountain_ridge(f"ridge_{index}", x, y, rx, ry, height, seed, mat_mtn, col_mtn, nx=108, ny=62, atlas=terrain)
    else:
        add_mountain_ridge("mtn_far_left", -58.0, 112.0, 32.0, 17.0, 13.0, seed=11, mat=mat_mtn, col=col_mtn)
        add_mountain_ridge("mtn_mid_left", -8.0, 118.0, 30.0, 16.0, 14.5, seed=23, mat=mat_mtn, col=col_mtn)
        add_mountain_ridge("mtn_mid_right", 48.0, 108.0, 34.0, 16.0, 12.8, seed=37, mat=mat_mtn, col=col_mtn)
        add_mountain_ridge("mtn_far_right", 104.0, 88.0, 36.0, 18.0, 15.6, seed=53, mat=mat_mtn, col=col_mtn)
        add_mountain_ridge("mtn_east", 146.0, 56.0, 30.0, 16.0, 13.5, seed=71, mat=mat_mtn, col=col_mtn)

    # 19. Distant wind turbines behind the cyan river (scaled down to read gracefully on the horizon)
    turb_sc = (0.58, 0.58, 0.58)
    for idx, (tx, ty) in enumerate([(-14.0, 78.0), (2.5, 78.0), (20.5, 81.0)]):
        spawn_mesh_copy(f"turbine_t_{idx}", sc_turbine["turbine_tower"], loc=(tx, ty, 0.0),
                        rot=(0, 0, math.radians(-35)), scale=turb_sc, mat=mat_turb, col=col_detail)
        spawn_mesh_copy(f"turbine_r_{idx}", sc_turbine["turbine_rotor"], loc=(tx, ty, 0.0),
                        rot=(0, 0, math.radians(-35)), scale=turb_sc, mat=mat_turb, col=col_detail)

    # 20. Road street lamp posts placed strictly on medians/outer curbs (never inside driving lanes)
    lamp_specs = []
    for y in (-28, -16, -4, 8, 20):
        lamp_specs.append((-38.25, y, 0.0))   # median between inner loop (-37.5) and arterial (-39.0)
        lamp_specs.append((42.4, y, 180.0))   # outside east inner loop curb (+41.5)
    for x in (-28, -16, -4, 20, 32):
        lamp_specs.append((x, -38.0, 90.0))   # median between inner loop (-37.5) and arterial (-38.5)
    for x in (-24, -10, 8, 24):
        lamp_specs.append((x, 38.9, -90.0))   # outside north road curb (+38.4)
    for x in (-22, -9, 4, 17, 30):
        lamp_specs.append((x, 71.2, -90.0))
    for idx, (lx, ly, yaw) in enumerate(lamp_specs):
        r = (0, 0, math.radians(yaw))
        spawn_mesh_copy(f"lamp_p_{idx}", sc_lamp["lamp_pole"], loc=(lx, ly, 0.0), rot=r, mat=mat_lamp_p, col=col_detail)
        spawn_mesh_copy(f"lamp_b_{idx}", sc_lamp["lamp_bulb"], loc=(lx, ly, 0.0), rot=r,
                        mat=mat_lamp_b, col=col_glow if is_dark else col_detail)

    # Also place parked trucks with soft under-truck road glow pools in dark mode
    parked_specs = [
        ("parked_truck_1", (21.5, -27.2, 0.0), 90.0),
        ("parked_truck_3", (44.9, 24.1, 0.0), 0.0),
    ]
    mat_parked_glow = None
    if is_dark and img_trk_glow_b is not None:
        mat_parked_glow = make_mat(
            "parked_truck_glow_b", color="#000000", roughness=1.0, metallic=0.0,
            base_tex=img_trk_glow_b, em_tex=img_trk_glow_b, emissive_strength=1.85, blend=True,
        )
    for pname, ploc, pyaw in parked_specs:
        make_truck_instance(pname, sc_truck, ploc, pyaw, truck_blue_mats, col_detail, scale=0.42 if is_dark else 0.52)
        if mat_parked_glow is not None:
            gp = add_plane(f"{pname}_glow", 4.2, 8.6, (ploc[0], ploc[1], ploc[2] + 0.045),
                           mat=mat_parked_glow, col=col_detail)
            gp.rotation_euler = Euler((0.0, 0.0, math.radians(pyaw - 90.0)), "XYZ")
            gp.visible_shadow = False

    # Suppress grazing-angle diffuse bounce from tiny protruding window boxes during Cycles GI bake
    # so adjacent matte dark walls stay clean & blotch-free while windows remain bright in beauty/GLB.
    if is_dark:
        for obj in col_glow.objects:
            if any(tok in obj.name for tok in ("_wx_", "_wy_", "lb_w", "_w_", "_we_")):
                obj.visible_diffuse = False

    # Temporary hero moving trucks ONLY for Cycles reference renders (removed before exporting static GLB
    # because live Bevy animates standalone truck_amber.glb / truck_blue.glb / truck_day.glb via PathAnimation!)
    make_truck_instance("ref_trk_1", sc_truck, (16.5, -30.75, 0.0), 0.0, truck_amb_mats, col_render_only)
    make_truck_instance("ref_trk_2", sc_truck, (-35.25, -4.0, 0.0), -90.0, truck_amb_mats, col_render_only)
    make_truck_instance("ref_trk_3", sc_truck, (-41.5, 18.0, 0.0), 90.0, truck_blue_mats, col_render_only)
    make_truck_instance("ref_trk_4", sc_truck, (34.75, -14.0, 0.0), 90.0, truck_blue_mats, col_render_only)
    make_truck_instance("ref_trk_5", sc_truck, (-2.0, -46.75, 0.0), 180.0, truck_amb_mats, col_render_only)

    # --- Lighting (for rich Cycles GI bounce & reference beauty render) ---
    if is_dark:
        add_sun_light("moon_key", (46, 12, -32), energy=1.65, color="#dce4f0", angle_deg=10.0, col=col_lights)
        add_sun_light("cool_rim", (58, -18, 138), energy=0.55, color="#9ab0cc", angle_deg=24.0, col=col_lights)
        # Strong colored GI bounce area/point lights matching the glowing elements.
        # Disable shadows on lights placed inside watertight Sculta emissive shells so bounce spills onto the deck.
        add_point_light("gi_blue_tower", (5.3, 8.2, 8.0), energy=11000, color="#1888ff", radius=4.5, col=col_lights, use_shadow=False)
        add_point_light("gi_blue_gal", (-8.2, -2.6, 3.8), energy=6000, color="#1882ff", radius=3.0, col=col_lights)
        add_point_light("gi_orange_tower", (17.5, 8.2, 8.4), energy=12000, color="#ff6614", radius=4.8, col=col_lights, use_shadow=False)
        add_point_light("gi_orange_gal", (10.6, -2.6, 3.8), energy=6800, color="#ff5812", radius=3.0, col=col_lights)
        add_point_light("gi_accent_b", (-22.6, -2.85, 2.4), energy=2200, color="#1c8eff", radius=1.9, col=col_lights, use_shadow=False)
        add_point_light("gi_accent_o", (-20.08, -5.50, 2.4), energy=2500, color="#ff5412", radius=1.9, col=col_lights, use_shadow=False)
        add_point_light("gi_lobby_b", (11.0, -17.5, 2.8), energy=2400, color="#3c82ff", radius=2.4, col=col_lights)
        # Warm golden area strip lights along perimeter fence edges for rich amber ground halo!
        add_area_light("gi_fence_s", (-4.0, -24.4, 2.6), (0, 0, 0), energy=1850, color="#ffa224", size=48.0, size_y=2.0, col=col_lights)
        add_area_light("gi_fence_w", (-26.4, 0.0, 2.6), (0, 0, 0), energy=1470, color="#ffa224", size=2.0, size_y=46.0, col=col_lights)
        add_area_light("gi_fence_e", (26.4, 0.0, 2.6), (0, 0, 0), energy=1320, color="#ffa224", size=2.0, size_y=46.0, col=col_lights)
        add_area_light("gi_fence_n", (0.0, 24.4, 2.6), (0, 0, 0), energy=1320, color="#ffa224", size=48.0, size_y=2.0, col=col_lights)
    else:
        add_sun_light("day_key", (48, 16, -38), energy=3.2, color="#fffcf7", angle_deg=18.0, col=col_lights)
        add_sun_light("day_fill", (62, -20, 145), energy=0.9, color="#dbe8fa", angle_deg=35.0, col=col_lights)
        add_point_light("gi_day_b", (5.3, 8.2, 6.5), energy=1400, color="#3a6eff", radius=4.5, col=col_lights)
        add_point_light("gi_day_r", (17.5, 8.2, 6.5), energy=1600, color="#ff3a28", radius=4.5, col=col_lights)

    # --- Render Cycles beauty reference BEFORE hiding render-only trucks ---
    cameras, camera_manifest = camera_rig([
        ("hero", "Cam_Hero", (-105, -146, 79.5), (0, 0, 8.0), 16.05),
        ("tour_low", "Cam_TourLow", (-52, -60, 17.8), (0, 0, 7.4), 32.0),
        ("closeup_gallery", "Cam_Gallery", (-30, -35, 20.8), (1, 0, 6.6), 36.0),
        ("closeup_roofs", "Cam_Roofs", (-30, -34, 11.5), (-1.5, 2, 4.8), 35.0),
        ("closeup_gate", "Cam_Gate", (12.8, -36, 1.78), (9.2, -22, 1.22), 30.0),
    ])
    cam_hero, cam_close = cameras["hero"], cameras["closeup_roofs"]

    print(f"  [stage] geometry built ({len(bpy.data.objects)} objs), starting renders/bakes...", flush=True)
    if not SKIP_RENDERS:
        render_camera(scene, cam_hero, os.path.join(RENDER_DIR, f"cycles_factory_{mode}_hero.png"),
                      res_x=1280, res_y=720, samples=SAMPLES_RENDER)
        if is_dark:
            render_camera(scene, cam_close, os.path.join(RENDER_DIR, "cycles_factory_dark_closeup.png"),
                          res_x=1280, res_y=720, samples=SAMPLES_RENDER)

    # Remove render-only trucks before baking so animated trucks don't leave baked shadows on roads!
    for o in list(col_render_only.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    bpy.data.collections.remove(col_render_only)

    # --- Join static buildings & pack non-overlapping UV_1 ---
    print("  [stage] joining static meshes & packing UV_1...", flush=True)
    static_parts = authoring.BakeParts(col_static)
    static_joined = join_collection_objects(col_static, f"Factory_{mode}_StaticBaked")
    if static_joined is not None:
        pack_uv1_smart(static_joined, island_margin=0.008, angle_deg=66.0)
        static_parts.remember(static_joined)
        print(f"  [stage] UV_1 packed ({len(static_joined.data.polygons)} polys)", flush=True)

    mountain_parts = authoring.BakeParts(col_mtn)
    mtn_joined = join_collection_objects(col_mtn, f"Factory_{mode}_Mountains")
    if mtn_joined is not None and not terrain:
        pack_uv1_smart(mtn_joined, island_margin=0.008, angle_deg=66.0)
    if mtn_joined is not None:
        mountain_parts.remember(mtn_joined)

    # --- Bake Cycles METAL GPU Lightmaps (2K Ground + 2K Static Structures) ---
    g_gi_path = os.path.join(LM_DIR, f"factory_{mode}_ground_gi.png")
    g_lm_path = os.path.join(LM_DIR, f"factory_{mode}_ground_lm.png")
    s_gi_path = os.path.join(LM_DIR, f"factory_{mode}_static_gi.png")
    s_lm_path = os.path.join(LM_DIR, f"factory_{mode}_static_lm.png")

    g_gi_img = bake_diffuse_to_image(
        scene, ground, f"factory_{mode}_ground_gi", 2048, pass_color=True,
        samples=SAMPLES_BAKE, margin=4, out_path=None if is_dark else g_gi_path,
        gain=1.02 if is_dark else 0.96, soft_cap=0.88 if is_dark else 0.94, blur_passes=2,
    )
    if is_dark:
        finish_lightmap(g_gi_img, g_gi_path, lambda pixels: lighting.approach(pixels, GROUND_SIZE))
    # Also save pure irradiance lightmap for standalone Bevy Lightmap use
    g_lm_img = bake_diffuse_to_image(
        scene, ground, f"factory_{mode}_ground_lm", 1024, pass_color=False,
        samples=max(24, SAMPLES_BAKE // 2), margin=4, out_path=g_lm_path,
        gain=1.0, soft_cap=0.95, blur_passes=2,
    )
    bpy.data.images.remove(g_lm_img)

    # The compound surface has a separate atlas from all other raised platforms.
    if is_dark:
        mat_deck_top = make_mat("deck_top_dark", "#353d4d", metallic=0.64, roughness=0.0)
    else:
        mat_deck_top = mat_deck.copy()
        mat_deck_top.name = "deck_top_day"
    set_mat(compound_deck_top, mat_deck_top)

    if static_joined is not None:
        s_gi_img = bake_diffuse_to_image(
            scene, static_joined, f"factory_{mode}_static_gi", 2048, pass_color=True,
            samples=SAMPLES_BAKE, margin=10, out_path=s_gi_path,
            gain=0.90, soft_cap=0.86 if is_dark else 0.88, blur_passes=2,
        )
        s_lm_img = bake_diffuse_to_image(
            scene, static_joined, f"factory_{mode}_static_lm", 1024, pass_color=False,
            samples=max(24, SAMPLES_BAKE // 2), margin=6, out_path=s_lm_path,
            gain=1.0, soft_cap=0.95, blur_passes=1,
        )
        bpy.data.images.remove(s_lm_img)
        attach_baked_gi_emissive(static_joined, s_gi_img, uv_name="UVMap_Bake",
                                 base_scale=0.48,
                                 emissive_strength=0.80 if is_dark else 0.78)

    if mtn_joined is not None:
        m_gi_path = os.path.join(LM_DIR, f"factory_{mode}_mtn_gi.png")
        m_gi_img = bake_diffuse_to_image(
            scene, mtn_joined, f"factory_{mode}_mtn_gi", 1024, pass_color=True,
            samples=max(32, SAMPLES_BAKE // 2), margin=6, out_path=None if terrain else m_gi_path,
            gain=1.05 if is_dark else 0.92, soft_cap=0.86 if is_dark else 0.90, blur_passes=1,
        )
        if terrain:
            raw = np.empty(len(g_gi_img.pixels), dtype=np.float32)
            g_gi_img.pixels.foreach_get(raw)
            floor = srgb_to_lin(raw.reshape((g_gi_img.size[1], g_gi_img.size[0], 4))[..., :3])
            finish_lightmap(m_gi_img, m_gi_path,
                            lambda pixels: lighting.foothills(pixels, terrain, floor, GROUND_SIZE))
            del raw, floor
        attach_baked_gi_emissive(mtn_joined, m_gi_img, uv_name="UVMap_Bake",
                                 base_scale=0.42 if is_dark else 0.45,
                                 emissive_strength=0.95 if is_dark else 0.78)

    # Dedicated 1024x1024 GI bake for the central compound deck so colored puddles are razor sharp
    d_gi_path = os.path.join(LM_DIR, f"factory_{mode}_deck_gi.png")
    d_gi_img = bake_diffuse_to_image(
        scene, compound_deck_top, f"factory_{mode}_deck_gi", 1024, pass_color=True,
        samples=SAMPLES_BAKE, margin=4, out_path=None,
        gain=1.08 if is_dark else 0.90, soft_cap=0.90 if is_dark else 0.88, blur_passes=2,
    )
    finish_lightmap(d_gi_img, d_gi_path, lambda pixels: lighting.deck(pixels, daylight=not is_dark))
    attach_baked_gi_emissive(
        compound_deck_top, d_gi_img, uv_name="UVMap_Bake",
        base_scale=1.0 if is_dark else 0.48,
        emissive_strength=0.82 if is_dark else 0.78,
    )

    attach_baked_gi_emissive(
        ground, g_gi_img, uv_name="UVMap_Bake",
        base_scale=0.85 if is_dark else 0.46,
        emissive_strength=0.95 if is_dark else 0.78,
        add_extra_emissive_img=img_g_em if is_dark else None,
        extra_em_strength=1.50 if is_dark else 0.0,
    )

    # Match outer circular skirt emission & base scale to the exact baked border of `Factory_Ground`
    # so the 340x340 pad meets the 780m circular skirt with zero visible seam.
    gw, gh = g_gi_img.size
    g_px = np.empty(gw * gh * 4, dtype=np.float32)
    g_gi_img.pixels.foreach_get(g_px)
    g_px = g_px.reshape((gh, gw, 4))[..., :3]
    border_srgb = np.median(g_px[8:24, 8:gw - 8], axis=(0, 1))
    border_lin = srgb_to_lin(border_srgb)
    sk_bsdf = next(n for n in mat_skirt.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    # `attach_baked_gi_emissive` keeps textured `Base Color` unscaled, so leave `mat_skirt` Base Color at 1.0.
    sk_bsdf.inputs["Emission Color"].default_value = (float(border_lin[0]), float(border_lin[1]), float(border_lin[2]), 1.0)
    sk_bsdf.inputs["Emission Strength"].default_value = 0.95 if is_dark else 0.78

    authoring.export_meshes(os.path.join(OUT_DIR, f"factory_{mode}.glb"), (col_detail, col_glow))
    # Keep the Blender source complete without double-spawning runtime assets.
    if static_joined is not None:
        static_parts.restore()
    if mtn_joined is not None:
        mountain_parts.restore()
    scene.render.fps = GATE_FPS
    scene.frame_start, scene.frame_end = 0, GATE_CLIP["duration"] * GATE_FPS
    authoring.place_asset(os.path.join(OUT_DIR, f"accent_tank_orange_{mode}.glb"),
                          (-20.08, -5.5, DECK_Z))
    authoring.place_asset(os.path.join(OUT_DIR, f"gate_{mode}.glb"), (9.30, -24.0, 0.0))
    truck_asset = "truck_amber.glb" if is_dark else "truck_day.glb"
    authoring.place_asset(os.path.join(OUT_DIR, truck_asset), (-13.5, -30.75, 0),
                          scale=0.66 if is_dark else 0.85, yaw=math.pi / 2)
    authoring.save_scene(os.path.join(BLEND_DIR, f"factory_{mode}.blend"), cam_hero, frame=112)

    return {
        "cameras": camera_manifest,
        "gate": GATE_CLIP,
        "orange_tank": bl_to_bevy((-20.08, -5.50, DECK_Z)),
        "smoke_emitters": {
            "smokestack": bl_to_bevy((-0.6, -2.0, DECK_Z + 21.5)),
            "orange_tower": bl_to_bevy((17.5, 9.8, DECK_Z + 16.6 * 0.95)),
        },
        "truck_paths": {
            "inner_cw": [
                [22.0, 0.0, 30.75], [-24.0, 0.0, 30.75], [-28.5, 0.0, 29.0],
                [-30.75, 0.0, 24.5], [-30.75, 0.0, -24.5], [-28.5, 0.0, -29.0],
                [-24.0, 0.0, -30.8], [28.5, 0.0, -30.8], [33.0, 0.0, -29.0],
                [34.75, 0.0, -24.5], [34.75, 0.0, 24.5], [33.0, 0.0, 29.0],
                [28.5, 0.0, 30.75],
            ],
            "arterial_ccw": [
                [-46.5, 0.0, -18.0], [-46.5, 0.0, 39.5], [-43.5, 0.0, 44.5],
                [-38.5, 0.0, 46.75], [58.5, 0.0, 46.75], [64.0, 0.0, 44.0],
                [66.3, 0.0, 38.5], [66.3, 0.0, -29.5], [63.5, 0.0, -34.2],
                [58.0, 0.0, -36.2], [-32.0, 0.0, -36.2], [-40.5, 0.0, -33.5],
                [-45.0, 0.0, -27.5],
            ],
            "outer_ccw": [
                [-35.25, 0.0, -4.0], [-35.25, 0.0, 25.0], [-32.5, 0.0, 32.0],
                [-25.5, 0.0, 35.25], [29.0, 0.0, 35.25], [36.0, 0.0, 32.0],
                [39.25, 0.0, 25.0], [39.25, 0.0, -25.0], [36.0, 0.0, -32.0],
                [29.0, 0.0, -35.3], [-25.5, 0.0, -35.3], [-32.5, 0.0, -32.0],
                [-35.25, 0.0, -25.0],
            ],
        },
    }


# ---------------------------------------------------------------------------
# Tank Farm Sub-Scene Builder (00:11 step_19_media_0.jpg)
# ---------------------------------------------------------------------------
def build_tank_farm_scene(tex_paths):
    print("\n=== Building tank_farm ===", flush=True)
    scene = clear_scene()

    col_ground = get_or_create_collection("Ground")
    col_detail = get_or_create_collection("DetailPBR")
    col_glow = get_or_create_collection("EmissiveHolo")
    col_lights = get_or_create_collection("BakeLights")

    sc_sphere = import_sculta_part("hortonsphere.glb")
    sc_cyl = import_sculta_part("cyl_tank.glb")
    sc_bullet = import_sculta_part("bullet_tank.glb")
    sc_dome = import_sculta_part("dome_tank.glb")
    sc_silo = import_sculta_part("hopper_silo.glb")
    sc_truck = import_sculta_part("semi_truck.glb")

    img_grid_alb = load_image(tex_paths["tank_grid_albedo"], "sRGB")
    img_grid_em = load_image(tex_paths["tank_grid_emissive"], "sRGB")
    img_wire_dark = load_image(tex_paths["tank_wire_dark"], "sRGB")
    img_wire_blue = load_image(tex_paths["tank_wire_blue"], "sRGB")
    img_wire_orange = load_image(tex_paths["tank_wire_orange"], "sRGB")
    img_sphere_orange = load_image(tex_paths["sphere_orange"], "sRGB")

    set_world_color(scene, "#101a28", "#2d3f58", strength=1.25)

    mat_ground = make_mat("tf_ground", base_tex=img_grid_alb, em_tex=img_grid_em,
                          emissive_strength=0.65, metallic=0.22, roughness=0.56)
    mat_tf_skirt = horizon_material("tf_ground_skirt", (0.095, 0.115, 0.15), 0.22, 0.56, 0.20)
    mat_steel = make_mat("tf_steel", "#333744", metallic=0.52, roughness=0.44,
                         emissive="#111222", emissive_strength=0.65)
    mat_flange = make_mat("tf_flange", "#59647c", metallic=0.64, roughness=0.39,
                          emissive="#232e45", emissive_strength=0.48)
    mat_shell = studio_metal("tf_sphere_softbox", "sphere", "#373443", 1.04)
    mat_sphere_d = make_mat("tf_sphere_dark", "#393547", metallic=0.59, roughness=0.42,
                            emissive="#252030", emissive_strength=0.53)
    mat_sphere_o = make_mat("tf_sphere_orange", base_tex=img_sphere_orange, em_tex=img_sphere_orange,
                            emissive_strength=1.85, roughness=0.18, double_sided=True)
    mat_cyl_d = make_mat("tf_cyl_dark", base_tex=img_wire_dark, em_tex=img_wire_dark,
                         emissive_strength=0.55, roughness=0.26, double_sided=True)
    mat_cyl_b = make_mat("tf_cyl_blue", base_tex=img_wire_blue, em_tex=img_wire_blue,
                         emissive_strength=1.75, roughness=0.18, double_sided=True)
    mat_cyl_o = make_mat("tf_cyl_orange", base_tex=img_wire_orange, em_tex=img_wire_orange,
                         emissive_strength=1.80, roughness=0.18, double_sided=True)
    mat_dome_b = make_mat("tf_dome_blue", base_tex=img_wire_blue, em_tex=img_wire_blue,
                          emissive_strength=1.65, roughness=0.27)
    mat_pipe_b = make_mat("tf_pipe_b", "#48c2ff", emissive="#20a2ff", emissive_strength=3.4)
    mat_pipe_o = make_mat("tf_pipe_o", "#ff7432", emissive="#ff521c", emissive_strength=3.4)
    mat_box = make_mat("tf_box", "#2b3244", metallic=0.40, roughness=0.40)
    mat_cover = make_mat("tf_cover", "#556077", metallic=0.32, roughness=0.32)

    truck_blue_mats = {
        "cab": make_mat("tf_tcab", "#414e64", metallic=0.55, roughness=0.30),
        "glass": make_mat("tf_tglass", "#0d131d", metallic=0.85, roughness=0.12),
        "chassis": make_mat("tf_tchas", "#141a22", metallic=0.45, roughness=0.55),
        "hubs": make_mat("tf_thub", "#788496", metallic=0.85, roughness=0.25),
        "trailer": make_mat("tf_ttrl", "#3b7cff", emissive="#2d6eff", emissive_strength=2.8),
    }

    ground = add_plane("TankFarm_Ground", TANK_GROUND_W, TANK_GROUND_H, (0, 0, 0), mat=mat_ground, col=col_ground)
    skirt = add_disc("TankFarm_GroundSkirt", 520.0, (0, 0, -0.05), segs=64, mat=mat_tf_skirt, col=col_ground)
    col_tf_render_only = get_or_create_collection("TfRenderOnly")

    # Front row: 5 cylindrical wireframe/holographic tanks (Y = -16.8)
    cyl_xs = [-15.5, -8.4, -1.3, 5.8, 12.9]
    cyl_mats = [mat_cyl_d, mat_cyl_b, mat_cyl_d, mat_cyl_o, mat_cyl_d]
    for i, (cx, cm) in enumerate(zip(cyl_xs, cyl_mats)):
        spawn_mesh_copy(f"front_cyl_{i}", sc_cyl["cyl_tank_body"], loc=(cx, -16.8, 0.0),
                        mat=cm, col=col_glow, cyl_uv=True)

    warning_marker(col_tf_render_only, (5.8, -16.8, 8.3))

    # Middle row: 6 Hortonspheres in 3 pairs (Y = +13.5)
    sphere_xs = [-22.0, -14.0, -3.5, 4.5, 14.5, 22.5]
    for i, sx in enumerate(sphere_xs):
        is_hot = (i == 2)
        spawn_mesh_copy(f"mid_sphere_{i}", sc_sphere["sphere_vessel"], loc=(sx, 13.5, 0.0),
                        mat=mat_sphere_o if is_hot else mat_shell,
                        col=col_glow if is_hot else col_detail, cyl_uv=True)
        spawn_mesh_copy(f"mid_sframe_{i}", sc_sphere["sphere_frame"], loc=(sx, 13.5, 0.0),
                        mat=mat_steel, col=col_detail)
        # Connect the model's open discharge at y=11.1 to the buried line.
        sweep = [(sx, 11.13, 0.45)]
        for step in range(9):
            a = step * math.pi / 16
            sweep.append((sx, 11.08 - 0.34 * math.sin(a), 0.11 + 0.34 * math.cos(a)))
        sweep.append((sx, 10.74, 0.0))
        add_tube_polyline(f"drain_bend_{i}", sweep, 0.18, mat_steel, col_detail)
        add_cyl(f"drain_socket_{i}", 0.29, 0.14, (sx, 10.74, 0), mat=mat_flange, col=col_detail)
        for ring in range(2):
            flange = add_cyl(f"flange_{i}_{ring}", 0.245, 0.07, (sx, 11.38 + 0.09 * ring, 0.45),
                             segs=20, mat=mat_flange, col=col_detail, z_is_bottom=False)
            flange.rotation_euler.x = math.pi / 2

    # Maintenance headers and braces link each pair of vessels.
    for i, (a, b) in enumerate(zip(sphere_xs[::2], sphere_xs[1::2])):
        add_tube_polyline(f"header_{i}", [(a, 13.5, 8.62), (a, 13.5, 9.15),
                          (b, 13.5, 9.15), (b, 13.5, 8.62)], 0.105, mat_steel, col_detail)
        add_tube_polyline(f"return_{i}", [(a, 13.5, 1.0), (b, 13.5, 1.0)], 0.13, mat_steel, col_detail)
        for cx in (a, b):
            for sign in (-1, 1):
                add_tube_polyline(f"brace_{cx}_{sign}", [
                    (cx - 1.54 * sign, 10.75, 0.25), (cx + 1.54 * sign, 10.75, 3.17),
                ], 0.044, mat_steel, col_detail, segs=8)

    # Recess the pipe runs only under the service lanes. Use the same
    # centre lines for the mesh, its baked light spill and the manifest.
    pipe_paths = [
        [
            (-5.85, -16.8, 0.58), (-4.8, -16.8, 0.58), (-4.8, -16.0, 0.37),
            (-4.8, -8.7, 0.35), (11.8, -8.7, 0.35), (11.8, -5.1, 0.35),
            (11.8, -4.58, -0.052), (11.8, -2.1, -0.052), (11.8, -1.5, 0.35),
            (11.8, 3.3, 0.35), (11.8, 3.9, -0.052), (11.8, 6.7, -0.052),
            (11.8, 7.3, 0.35), (11.8, 13.5, 0.35), (4.5, 13.5, 0.35),
        ],
        [
            (-3.5, 13.5, 0.145), (-3.5, 7.3, 0.145), (-3.5, 6.7, -0.032),
            (-3.5, 3.9, -0.032), (-3.5, 3.3, 0.145), (-3.5, 0.55, 0.145),
            (20.4, 0.55, 0.145),
        ],
        [
            (5.8, -14.2, 0.145), (5.8, -12.55, 0.145), (20.4, -12.55, 0.145),
            (20.4, -5.1, 0.145), (20.4, -4.58, -0.032), (20.4, -2.1, -0.032),
            (20.4, -1.5, 0.145), (20.4, 3.3, 0.145), (20.4, 3.9, -0.032),
            (20.4, 6.7, -0.032), (20.4, 7.3, 0.145), (20.4, 13.5, 0.145),
            (14.5, 13.5, 0.145),
        ],
    ]
    for i, points in enumerate(pipe_paths):
        add_tube_polyline(f"tf_conduit_{i}", points, 0.092 if i == 0 else 0.055,
                          mat_pipe_b if i == 0 else mat_pipe_o, col_glow)

    # Back row: 8 horizontal bullet tanks (left)
    for i in range(8):
        bx = -20.5 + i * 2.45
        spawn_mesh_copy(f"bullet_{i}", sc_bullet["bullet_tank"], loc=(bx, 34.0, 0.0), mat=mat_sphere_d, col=col_detail)
        spawn_mesh_copy(f"bullet_s_{i}", sc_bullet["bullet_saddles"], loc=(bx, 34.0, 0.0), mat=mat_steel, col=col_detail)

    # Back center: 2 glowing blue dome tanks + 2 dark dome tanks
    for i, dx in enumerate((1.5, 4.2)):
        spawn_mesh_copy(f"dome_b_{i}", sc_dome["dome_vessel"], loc=(dx, 34.0, 0.0), mat=mat_dome_b, col=col_glow, cyl_uv=True)
        spawn_mesh_copy(f"dome_bl_{i}", sc_dome["dome_legs"], loc=(dx, 34.0, 0.0), mat=mat_steel, col=col_detail)
    add_tube_polyline("dome_b_bridge", [(1.5, 34.0, 4.7), (1.5, 34.0, 5.4), (4.2, 34.0, 5.4), (4.2, 34.0, 4.7)],
                      0.14, mat_pipe_b, col_glow)
    for i, dx in enumerate((7.8, 10.5)):
        spawn_mesh_copy(f"dome_d_{i}", sc_dome["dome_vessel"], loc=(dx, 34.0, 0.0), mat=mat_sphere_d, col=col_detail)
        spawn_mesh_copy(f"dome_dl_{i}", sc_dome["dome_legs"], loc=(dx, 34.0, 0.0), mat=mat_steel, col=col_detail)
    add_tube_polyline("dome_o_bridge", [(7.8, 34.0, 4.7), (7.8, 34.0, 5.4), (10.5, 34.0, 5.4), (10.5, 34.0, 4.7)],
                      0.065, mat_pipe_o, col_glow)

    for i, x in enumerate([2.85, 9.15]):
        add_box(f"skid_{i}", (5.65, 3.5, 0.3), (x, 34.0, 0.0),
                mat=mat_steel, col=col_detail, bevel=0.06)
    add_tube_polyline("return_feed", [(9.15, 33, 0.35), (9.15, 29, 0.35),
                      (14.5, 29, 0.35), (14.5, 13.5, 0.35)], 0.074, mat_pipe_o, col_glow)

    # Back right: 3 dark cuboid transformer boxes
    for i in range(3):
        add_box(f"tf_trans_{i}", (3.6, 4.8, 3.2), (14.8 + i * 4.2, 34.0, 0.0), mat=mat_box, col=col_detail, bevel=0.08)

        add_box(f"tf_trans_cover_{i}", (3.7, 4.9, 0.14), (14.8 + i * 4.2, 34.0, 3.2),
                mat=mat_cover, col=col_detail, bevel=0.045)

        for y in (33.0, 35.0):
            add_box(f"tf_trans_web_{i}_{y}", (3.8, 0.12, 3.45), (14.8 + i * 4.2, y, 0.0),
                    mat=mat_steel, col=col_detail)

    # Far-left & far-right small horizontal tank clusters
    for side in (-1, 1):
        for r in range(4):
            for c in range(2):
                spawn_mesh_copy(
                    f"mini_b_{side}_{r}_{c}", sc_bullet["bullet_tank"],
                    loc=(side * (28.6 + c * 3.95), 25.5 + r * 3.0, 0.0),
                    rot=(0, 0, math.radians(90)), scale=(0.55, 0.55, 0.55),
                    mat=mat_sphere_d, col=col_detail,
                )

    # Bottom-right: 4 vertical hopper silos
    for i, (sx, sy) in enumerate([(22.7, -12.1), (27.1, -12.1), (22.7, -16.5), (27.1, -16.5)]):
        spawn_mesh_copy(f"silo_b_{i}", sc_silo["silo_body"], loc=(sx, sy, 0.0), mat=mat_sphere_d, col=col_detail)
        spawn_mesh_copy(f"silo_l_{i}", sc_silo["silo_legs"], loc=(sx, sy, 0.0), mat=mat_steel, col=col_detail)

    # Bottom-left dark cabinet + temporary parked blue semi-truck (removed before bake/export so live
    # Bevy animates moving semi-trucks with glowing under-truck halos along clear aisles)
    add_box("tf_ctrl_cab", (5.5, 3.2, 3.8), (-23.0, -16.8, 0.0), mat=mat_box, col=col_detail, bevel=0.08)
    make_truck_instance("tf_truck", sc_truck, (-15.0, -1.2, 0.0), 0.0, truck_blue_mats, col_tf_render_only, scale=0.72)

    # Lighting — strong emissive bounce fill lights seated inside watertight Sculta tank hulls so
    # soft cyan/orange glow pools illuminate the surrounding floor during diffuse GI baking.
    add_sun_light("tf_moon", (42, 8, -22), energy=1.7, color="#c8dcf2", angle_deg=18.0, col=col_lights)
    add_point_light("tf_gi_s_orange", (-3.5, 12.7, 4.2), energy=4600, color="#ff8420", radius=4.2, col=col_lights, use_shadow=False)
    add_point_light("tf_gi_c_blue", (-8.4, -16.8, 3.0), energy=4400, color="#1c9eff", radius=3.8, col=col_lights, use_shadow=False)
    add_point_light("tf_gi_c_orange", (5.8, -16.8, 3.0), energy=4600, color="#ff6818", radius=3.8, col=col_lights, use_shadow=False)
    add_point_light("tf_gi_pin_pink", (5.8, -19.8, 4.2), energy=480, color="#ff4498", radius=3.2, col=col_lights, use_shadow=False)
    add_point_light("tf_gi_dome_b", (2.8, 33.0, 3.0), energy=2600, color="#209eff", radius=3.0, col=col_lights, use_shadow=False)

    cameras, camera_manifest = camera_rig([
        ("hero", "Cam_TankFarm", (0, -88, 56), (0, 1.5, 1.3), 23.4),
        ("closeup_hot_sphere", "Cam_Sphere", (-14, -6.5, 9), (-3.5, 13.5, 4.8), 35.0),
        ("front_row", "Cam_FrontRow", (-27.3, -36.8, 11), (2.7, -14.8, 3.2), 36.0),
    ])
    cam = cameras["hero"]
    print(f"  [stage] geometry built ({len(bpy.data.objects)} objs), starting renders/bakes...", flush=True)
    if not SKIP_RENDERS:
        render_camera(scene, cam, os.path.join(RENDER_DIR, "cycles_tank_farm.png"),
                      res_x=1280, res_y=720, samples=SAMPLES_RENDER)

    # Remove render-only static truck & warning pin before baking/exporting
    for o in list(col_tf_render_only.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    bpy.data.collections.remove(col_tf_render_only)

    # Bake ground GI + composite soft analytical glossy reflection pools under active tanks & pipes
    # so WebGPU and WebGL2 both display luminous Cycles-like floor pools without rough SSR noise.
    g_gi_path = os.path.join(LM_DIR, "tank_farm_ground_gi.png")
    g_gi_img = bake_diffuse_to_image(
        scene, ground, "tank_farm_ground_gi", 2048, pass_color=True,
        samples=SAMPLES_BAKE, margin=4, out_path=None,
        gain=1.45, soft_cap=0.92, blur_passes=3,
    )
    gw, gh = g_gi_img.size
    gbuf = np.empty(gw * gh * 4, dtype=np.float32)
    g_gi_img.pixels.foreach_get(gbuf)
    g_arr = gbuf.reshape((gh, gw, 4))
    g_lin = srgb_to_lin(g_arr[..., :3])
    g_lin = lighting.tank_floor(g_lin, TANK_GROUND_W, TANK_GROUND_H, sphere_xs, cyl_xs)
    gxx, gyy = lighting.coordinates(g_lin, TANK_GROUND_W, TANK_GROUND_H)
    for i, points in enumerate(pipe_paths):
        colour = (0.04, 0.36, 1.0) if i == 0 else (1.0, 0.17, 0.03)
        distance = np.full((gh, gw), np.inf, dtype=np.float32)
        for (ax, ay, _), (bx, by, _) in zip(points, points[1:]):
            distance = np.minimum(distance, sd_segment(gxx, gyy, ax, ay, bx, by))
        lighting.add_light(g_lin, np.exp(-(distance / 0.54) ** 2) * 0.062, colour)
    g_arr[..., :3] = lin_to_srgb(np.clip(g_lin, 0.0, 1.0))
    g_gi_img.pixels.foreach_set(g_arr.ravel())
    g_gi_img.filepath_raw = g_gi_path
    g_gi_img.file_format = "PNG"
    g_gi_img.save()
    g_gi_img.pack()

    attach_baked_gi_emissive(
        ground, g_gi_img, uv_name="UVMap_Bake", base_scale=0.55,
        emissive_strength=1.25, add_extra_emissive_img=img_grid_em, extra_em_strength=0.83,
    )
    # Extend the illuminated edge in world coordinates. Using the *front*
    # border colour everywhere produced a dark band in the low camera.
    ensure_uv_maps(skirt.data)
    uv = skirt.data.uv_layers["UVMap_Bake"].data
    for loop in skirt.data.loops:
        co = skirt.data.vertices[loop.vertex_index].co
        uv[loop.index].uv = (0.002, 0.5 + co.y / TANK_GROUND_H)
    nt = mat_tf_skirt.node_tree
    shader = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    edge = nt.nodes.new("ShaderNodeTexImage")
    edge.image = g_gi_img
    edge.extension = "EXTEND"
    edge_uv = nt.nodes.new("ShaderNodeUVMap")
    edge_uv.uv_map = "UVMap_Bake"
    nt.links.new(edge_uv.outputs["UV"], edge.inputs["Vector"])
    nt.links.new(edge.outputs["Color"], shader.inputs["Emission Color"])
    shader.inputs["Emission Strength"].default_value = 1.25

    # The three named outer surfaces retain their individual liquid bindings.
    # Interior walls do not contribute to floor lighting, so add them after baking.
    lining = make_mat("tf_pressure_wall", "#30293b", metallic=0.18, roughness=0.55)
    walls = []
    for shell, label in [("mid_sphere_2", "sphere"), ("front_cyl_1", "blue"), ("front_cyl_3", "amber")]:
        vessel = scene.objects[shell]
        walls.append((vessel, add_vessel_lining(vessel, label, lining, col_detail)))
    authoring.export_meshes(os.path.join(OUT_DIR, "tank_farm.glb"), (col_detail,))
    # The artist should be able to move the vessel and lining together.
    for vessel, wall in walls:
        wall.parent = vessel
        wall.matrix_basis = Matrix.Identity(4)
    authoring.place_asset(os.path.join(OUT_DIR, "warning_pin.glb"), (5.8, -16.8, 8.3))
    for variant, x, y in [("blue", -16.0, 5.3), ("amber", -19.0, -3.35), ("blue", -6.0, -22.4)]:
        authoring.place_asset(os.path.join(OUT_DIR, f"truck_{variant}.glb"),
                              (x, y, 0), scale=0.88, yaw=-math.pi / 2 if y > -20 else math.pi / 2)
    authoring.save_scene(os.path.join(BLEND_DIR, "tank_farm.blend"), cam)
    return {
        "cameras": camera_manifest,
        "pipes": [[bl_to_bevy(pt) for pt in pts] for pts in pipe_paths],
        "warning_pin": bl_to_bevy((5.8, -16.8, 8.3)),
    }


def main():
    t_start = time.time()
    print("=== Generating procedural HD textures ===", flush=True)
    clear_scene()
    tex_paths = generate_factory_ground_textures()
    tex_paths["tower_blue_dark"] = generate_tower_grid_texture(
        "tower_blue_dark.png", (0.0, 0.72, 1.0), (0.018, 0.30, 0.98), (0.05, 0.39, 0.96),
        (0.63, 0.91, 1.0), nu=32, nv=18, lw=0.039, alpha_fill=0.86,
    )
    tex_paths["tower_orange_dark"] = generate_tower_grid_texture(
        "tower_orange_dark.png", (1.0, 0.74, 0.025), (1.0, 0.38, 0.07), (0.99, 0.20, 0.235),
        (1.0, 0.865, 0.83), nu=32, nv=18, lw=0.039, alpha_fill=0.86,
    )
    tex_paths["tower_blue_day"] = generate_tower_grid_texture(
        "tower_blue_day.png", (0.10, 0.28, 0.92), (0.12, 0.34, 0.96), (0.18, 0.42, 0.98),
        (0.45, 0.65, 1.0), nu=30, nv=16, lw=0.055, alpha_fill=1.0,
    )
    tex_paths["tower_red_day"] = generate_tower_grid_texture(
        "tower_red_day.png", (0.86, 0.14, 0.08), (0.94, 0.18, 0.10), (0.98, 0.26, 0.16),
        (1.0, 0.56, 0.46), nu=30, nv=16, lw=0.055, alpha_fill=1.0,
    )
    tex_paths["cap_blue"] = generate_cap_texture(True)
    tex_paths["cap_amber"] = generate_cap_texture(False)
    tex_paths["vessel_blue"] = generate_tower_grid_texture(
        "vessel_blue.png", (0.0, 0.67, 1.0), (0.0, 0.23, 0.9), (0.04, 0.20, 0.76),
        (0.47, 0.84, 1.0), nu=18, nv=7, alpha_fill=1.0,
    )
    tex_paths["vessel_orange"] = generate_tower_grid_texture(
        "vessel_orange.png", (1.0, 0.57, 0.01), (0.99, 0.11, 0.024), (0.80, 0.06, 0.15),
        (1.0, 0.64, 0.55), nu=18, nv=7, alpha_fill=1.0,
    )
    tex_paths["fence_gold"], tex_paths["fence_day"] = generate_fence_slat_texture()
    tex_paths["gallery_blue_dark"] = generate_gallery_texture(
        "gallery_blue_dark.png", (0.0, 0.58, 0.99), (0.0, 0.27, 0.91), (0.0, 0.61, 0.99), (0.25, 0.91, 1.0),
    )
    tex_paths["gallery_orange_dark"] = generate_gallery_texture(
        "gallery_orange_dark.png", (0.99, 0.15, 0.02), (0.96, 0.25, 0.0), (1.0, 0.21, 0.03), (1.0, 0.59, 0.2),
    )
    tex_paths["truck_glow_amber"] = generate_truck_glow_texture("truck_glow_amber.png", (1.0, 0.44, 0.04))
    tex_paths["truck_glow_blue"] = generate_truck_glow_texture("truck_glow_blue.png", (0.08, 0.34, 1.0))
    tex_paths["tank_grid_albedo"], tex_paths["tank_grid_emissive"] = generate_tank_grid_texture()
    tex_paths["tank_wire_dark"] = generate_tower_grid_texture(
        "tank_wire_dark.png", (0.027, 0.06, 0.145), (0.077, 0.103, 0.18), (0.19, 0.24, 0.39),
        (0.41, 0.52, 0.87), nu=24, nv=11, lw=0.033, alpha_fill=0.95,
    )
    tex_paths["tank_wire_blue"] = generate_tower_grid_texture(
        "tank_wire_blue.png", (0.01, 0.60, 0.99), (0.03, 0.23, 0.72), (0.12, 0.38, 0.79),
        (0.56, 0.90, 1.0), nu=24, nv=11, lw=0.034, alpha_fill=0.92,
    )
    tex_paths["tank_wire_orange"] = generate_tower_grid_texture(
        "tank_wire_orange.png", (1.0, 0.75, 0.06), (0.88, 0.18, 0.025), (0.74, 0.13, 0.12),
        (1.0, 0.78, 0.42), nu=24, nv=11, lw=0.034, alpha_fill=0.92,
    )
    tex_paths["sphere_orange"] = generate_tower_grid_texture(
        "sphere_orange.png", (1.0, 0.74, 0.055), (0.80, 0.15, 0.035), (0.96, 0.36, 0.08),
        (1.0, 0.76, 0.38), nu=28, nv=14, lw=0.035, alpha_fill=0.92,
    )
    tex_paths["smoke_puff"] = generate_smoke_puff_texture()

    manifest = {}
    if ONLY_SCENE in ("", "gate", "dark", "day"):
        export_gate(tex_paths, True)
        export_gate(tex_paths, False)
    if ONLY_SCENE != "gate":
        export_standalone_trucks(tex_paths)
    if not ONLY_SCENE or ONLY_SCENE == "dark":
        manifest["factory_dark"] = build_factory_scene("dark", tex_paths)
    if not ONLY_SCENE or ONLY_SCENE == "day":
        manifest["factory_day"] = build_factory_scene("day", tex_paths)
    if not ONLY_SCENE or ONLY_SCENE == "tank":
        manifest["tank_farm"] = build_tank_farm_scene(tex_paths)

    manifest_path = os.path.join(OUT_DIR, "scene_manifest.json")
    if os.path.exists(manifest_path) and ONLY_SCENE:
        with open(manifest_path, "r", encoding="utf-8") as f:
            old = json.load(f)
        old.update(manifest)
        manifest = old
        if ONLY_SCENE == "gate":
            for key in ("factory_dark", "factory_day"):
                if key in manifest:
                    manifest[key]["gate"] = GATE_CLIP
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)
    print(f"\nDONE in {time.time() - t_start:.1f}s -> {OUT_DIR}", flush=True)


if __name__ == "__main__":
    main()
