#!/usr/bin/env python3
"""
Vectorized NumPy PBR texture synthesizer for DigitalTwin HD ModelLib Remaster.

Runs inside Blender Python (`/Applications/Blender.app/Contents/MacOS/Blender --background
--python scripts/blender/pbr_textures.py`) to synthesize deterministic Power-of-Two
PBR texture triplets (Albedo, Tangent-Space Normal, ORM Occlusion/Roughness/Metallic,
plus Alpha-Cutout botanical foliage cards) into `/tmp/dt_modellib_tex_cache`.
"""
from __future__ import annotations

import math
import os
import struct
import time
import zlib
from pathlib import Path

import numpy as np

CACHE_DIR = Path(os.environ.get("DT_TEX_CACHE", "/tmp/dt_modellib_tex_cache"))


# ---------------------------------------------------------------------------
# Fast zero-dependency PNG encoder (supports RGB & RGBA)
# ---------------------------------------------------------------------------
def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def write_png(path: Path, arr: np.ndarray, compress: int = 5) -> None:
    """Write (H, W, 3) or (H, W, 4) uint8 array to PNG."""
    h, w, c = arr.shape
    assert c in (3, 4) and arr.dtype == np.uint8
    raw = np.empty((h, w * c + 1), dtype=np.uint8)
    raw[:, 0] = 0
    raw[:, 1:] = arr.reshape(h, w * c)
    color_type = 2 if c == 3 else 6
    ihdr = struct.pack(">IIBBBBB", w, h, 8, color_type, 0, 0, 0)
    idat = zlib.compress(raw.tobytes(), level=compress)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(_png_chunk(b"IHDR", ihdr))
        f.write(_png_chunk(b"IDAT", idat))
        f.write(_png_chunk(b"IEND", b""))


def save_jpg_or_png(path_no_ext: Path, rgb_u8: np.ndarray, *, jpg: bool = False) -> Path:
    """Save RGB image (uses Blender JPEG encoder when jpg=True & bpy available, else PNG)."""
    if jpg:
        try:
            import bpy  # type: ignore

            h, w, _ = rgb_u8.shape
            out = path_no_ext.with_suffix(".jpg")
            out.parent.mkdir(parents=True, exist_ok=True)
            img = bpy.data.images.new("_tmp_jpg", width=w, height=h, alpha=False)
            rgba = np.ones((h, w, 4), dtype=np.float32)
            rgba[:, :, :3] = np.flipud(rgb_u8).astype(np.float32) / 255.0
            img.pixels.foreach_set(rgba.ravel())
            img.filepath_raw = str(out)
            img.file_format = "JPEG"
            bpy.context.scene.render.image_settings.quality = 86
            img.save()
            bpy.data.images.remove(img)
            return out
        except Exception:
            pass
    out = path_no_ext.with_suffix(".png")
    write_png(out, rgb_u8)
    return out


# ---------------------------------------------------------------------------
# Tileable procedural noise & normal/ORM helpers
# ---------------------------------------------------------------------------
def _tile_value_noise(size: int, freq: int, seed: int) -> np.ndarray:
    """Seamless periodic 2D value noise in [0, 1] on a (size, size) grid."""
    rng = np.random.default_rng(seed)
    grid = rng.random((freq, freq), dtype=np.float32)
    t = np.linspace(0.0, float(freq), size, endpoint=False, dtype=np.float32)
    i0 = np.floor(t).astype(np.int32) % freq
    i1 = (i0 + 1) % freq
    f = t - np.floor(t)
    u = f * f * (3.0 - 2.0 * f)
    uy = u[:, None]
    ux = u[None, :]
    n00 = grid[i0[:, None], i0[None, :]]
    n10 = grid[i0[:, None], i1[None, :]]
    n01 = grid[i1[:, None], i0[None, :]]
    n11 = grid[i1[:, None], i1[None, :]]
    return (n00 * (1.0 - ux) + n10 * ux) * (1.0 - uy) + (n01 * (1.0 - ux) + n11 * ux) * uy


def tile_fbm(size: int, base_freq: int = 4, octaves: int = 5, seed: int = 1, gain: float = 0.5) -> np.ndarray:
    acc = np.zeros((size, size), dtype=np.float32)
    amp = 1.0
    norm = 0.0
    freq = max(2, base_freq)
    for o in range(octaves):
        acc += amp * _tile_value_noise(size, min(freq, size // 2), seed + o * 97)
        norm += amp
        amp *= gain
        freq *= 2
    return acc / max(norm, 1e-6)


def tile_ridged(size: int, base_freq: int = 4, octaves: int = 4, seed: int = 11) -> np.ndarray:
    acc = np.zeros((size, size), dtype=np.float32)
    amp = 1.0
    norm = 0.0
    freq = max(2, base_freq)
    for o in range(octaves):
        n = _tile_value_noise(size, min(freq, size // 2), seed + o * 131)
        r = 1.0 - np.abs(n * 2.0 - 1.0)
        acc += amp * (r * r)
        norm += amp
        amp *= 0.5
        freq *= 2
    return acc / max(norm, 1e-6)


def tile_voronoi(size: int, cells: int = 6, seed: int = 7) -> tuple[np.ndarray, np.ndarray]:
    """Seamless periodic Voronoi F1 distance and F2-F1 edge distance."""
    rng = np.random.default_rng(seed)
    pts_y = rng.random((cells, cells), dtype=np.float32)
    pts_x = rng.random((cells, cells), dtype=np.float32)
    lin = np.linspace(0.0, float(cells), size, endpoint=False, dtype=np.float32)
    yy, xx = np.meshgrid(lin, lin, indexing="ij")
    cy = np.floor(yy).astype(np.int32)
    cx = np.floor(xx).astype(np.int32)
    fy = yy - cy
    fx = xx - cx
    f1 = np.full((size, size), 1e9, dtype=np.float32)
    f2 = np.full((size, size), 1e9, dtype=np.float32)
    for dy in (-1, 0, 1):
        ny = (cy + dy) % cells
        for dx in (-1, 0, 1):
            nx = (cx + dx) % cells
            py = dy + pts_y[ny, nx] - fy
            px = dx + pts_x[ny, nx] - fx
            d = np.sqrt(px * px + py * py)
            mask = d < f1
            f2 = np.where(mask, f1, np.minimum(f2, d))
            f1 = np.where(mask, d, f1)
    return np.clip(f1, 0.0, 1.4), np.clip(f2 - f1, 0.0, 1.4)


def height_to_normal(h: np.ndarray, strength: float = 2.0) -> np.ndarray:
    """Convert periodic 2D heightmap [0,1] into glTF OpenGL tangent-space Normal RGB uint8."""
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * 0.5 * strength
    dy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * 0.5 * strength
    nx = -dx
    ny = dy  # OpenGL +Y up
    nz = np.ones_like(h)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    rgb = np.stack([nx * inv_len * 0.5 + 0.5, ny * inv_len * 0.5 + 0.5, nz * inv_len * 0.5 + 0.5], axis=-1)
    return np.clip(np.rint(rgb * 255.0), 0, 255).astype(np.uint8)


def pack_orm(ao: np.ndarray, rough: np.ndarray, metal: np.ndarray) -> np.ndarray:
    """Pack R=AO, G=Roughness, B=Metallic into uint8 RGB."""
    rgb = np.stack([np.clip(ao, 0.0, 1.0), np.clip(rough, 0.0, 1.0), np.clip(metal, 0.0, 1.0)], axis=-1)
    return np.clip(np.rint(rgb * 255.0), 0, 255).astype(np.uint8)


def color_lerp(c0: tuple[float, float, float], c1: tuple[float, float, float], t: np.ndarray) -> np.ndarray:
    tt = np.clip(t, 0.0, 1.0)[..., None]
    a = np.array(c0, dtype=np.float32)[None, None, :]
    b = np.array(c1, dtype=np.float32)[None, None, :]
    return a * (1.0 - tt) + b * tt


def to_u8(rgb_f: np.ndarray) -> np.ndarray:
    return np.clip(np.rint(np.clip(rgb_f, 0.0, 1.0) * 255.0), 0, 255).astype(np.uint8)


def save_pbr_set(
    name: str,
    albedo_u8: np.ndarray,
    height: np.ndarray,
    rough: np.ndarray,
    metal: np.ndarray | float = 0.0,
    *,
    normal_strength: float = 2.2,
    ao: np.ndarray | None = None,
    use_jpg: bool = True,
) -> None:
    sz = albedo_u8.shape[0]
    if isinstance(metal, (int, float)):
        metal_arr = np.full((sz, sz), float(metal), dtype=np.float32)
    else:
        metal_arr = metal
    if isinstance(rough, (int, float)):
        rough_arr = np.full((sz, sz), float(rough), dtype=np.float32)
    else:
        rough_arr = rough
    ao_arr = ao if ao is not None else np.clip(0.65 + 0.35 * height, 0.25, 1.0)
    save_jpg_or_png(CACHE_DIR / f"{name}_albedo", albedo_u8, jpg=use_jpg)
    write_png(CACHE_DIR / f"{name}_normal.png", height_to_normal(height, normal_strength))
    write_png(CACHE_DIR / f"{name}_orm.png", pack_orm(ao_arr, rough_arr, metal_arr))


def dilate_alpha_rgb(rgba: np.ndarray, iters: int = 8) -> np.ndarray:
    """Bleed foreground leaf RGB into transparent pixels to prevent dark mip-fringe halos."""
    rgb = rgba[:, :, :3].astype(np.float32)
    a = rgba[:, :, 3]
    valid = a > 20
    for _ in range(iters):
        if valid.all():
            break
        acc = np.zeros_like(rgb)
        cnt = np.zeros(valid.shape, dtype=np.float32)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            sv = np.roll(np.roll(valid, dy, axis=0), dx, axis=1)
            sr = np.roll(np.roll(rgb, dy, axis=0), dx, axis=1)
            acc += sr * sv[..., None]
            cnt += sv.astype(np.float32)
        fill = (~valid) & (cnt > 0)
        rgb[fill] = acc[fill] / cnt[fill, None]
        valid = valid | fill
    out = rgba.copy()
    out[:, :, :3] = np.clip(np.rint(rgb), 0, 255).astype(np.uint8)
    return out


# ---------------------------------------------------------------------------
# 1. Neutral-mean micro-detail surfaces (preserve any baseColorFactor!)
# ---------------------------------------------------------------------------
def gen_neutral_detail_sets() -> None:
    s = 256
    yy, xx = np.mgrid[0:s, 0:s].astype(np.float32) / s

    # 1. Brushed stainless / industrial metal (fine high-freq directional grain — NO lumpy waves!)
    streak = tile_fbm(s, 24, 4, seed=101)
    aniso = np.mean(np.stack([np.roll(streak, k, axis=1) for k in range(-9, 10)], axis=0), axis=0)
    fine = tile_fbm(s, 64, 2, seed=102)
    h = np.clip(aniso * 0.78 + fine * 0.22, 0.0, 1.0)
    val = np.clip(0.91 + 0.09 * h, 0.86, 1.0)
    alb = to_u8(np.stack([val, val, val], axis=-1))
    save_pbr_set("detail_metal", alb, h, 0.24 + 0.12 * (1.0 - h), 0.92, normal_strength=0.42)

    # 2. Automotive / industrial powder-coated painted metal (ultra-fine micro orange-peel — smooth in Bevy!)
    n1 = tile_fbm(s, 32, 3, seed=105)
    n2 = tile_fbm(s, 64, 2, seed=106)
    h = np.clip(n1 * 0.45 + n2 * 0.55, 0.0, 1.0)
    val = np.clip(0.94 + 0.06 * h, 0.90, 1.0)
    alb = to_u8(np.stack([val, val, val], axis=-1))
    save_pbr_set("detail_painted", alb, h, 0.30 + 0.10 * (1.0 - h), 0.12, normal_strength=0.22)

    # 3. Galvanized spangled zinc steel (crisp subtle spangle)
    f1, edge = tile_voronoi(s, 18, seed=109)
    n = tile_fbm(s, 32, 3, seed=110)
    spangle = np.clip(0.5 + 0.5 * np.sin(f1 * 18.0 + n * 4.0), 0.0, 1.0)
    h = np.clip(spangle * 0.5 + n * 0.5, 0.0, 1.0)
    val = np.clip(0.88 + 0.12 * h, 0.82, 1.0)
    alb = to_u8(np.stack([val, val, val], axis=-1))
    save_pbr_set("detail_galv", alb, h, 0.30 + 0.16 * (1.0 - spangle), 0.85, normal_strength=0.68)

    # 4. Architectural / weathered rock detail (neutral mean so rock baseColorFactor shines!)
    f1, edge = tile_voronoi(s, 7, seed=113)
    rid = tile_ridged(s, 6, 5, seed=114)
    strata = 0.5 + 0.5 * np.sin((yy * 14.0 + tile_fbm(s, 4, 4, seed=115) * 2.4) * math.pi)
    crevice = np.clip(edge * 2.5, 0.0, 1.0)
    h = np.clip(rid * 0.45 + strata * 0.30 + crevice * 0.25, 0.0, 1.0)
    val = np.clip(0.72 + 0.28 * h, 0.54, 1.0)
    warm = np.clip(val * (0.98 + 0.04 * strata), 0.0, 1.0)
    cool = np.clip(val * (0.95 + 0.05 * (1.0 - strata)), 0.0, 1.0)
    alb = to_u8(np.stack([warm, val, cool], axis=-1))
    save_pbr_set("detail_rock", alb, h, 0.72 + 0.22 * (1.0 - h), 0.0, normal_strength=4.6, ao=np.clip(0.45 + 0.55 * crevice, 0.2, 1.0))

    # 5. Neutral architectural concrete (bright neutral mean, subtle clean board-form seams)
    c1 = tile_fbm(s, 10, 4, seed=120)
    c2 = tile_fbm(s, 40, 3, seed=121)
    seam_y = np.minimum(np.abs((yy * 4.0) % 1.0 - 0.5), 0.5)
    seam_x = np.minimum(np.abs((xx * 2.0) % 1.0 - 0.5), 0.5)
    seam = np.where((seam_y > 0.49) | (seam_x > 0.493), 0.65, 1.0)
    h = np.clip((c1 * 0.45 + c2 * 0.55) * seam, 0.0, 1.0)
    val = np.clip(0.86 + 0.14 * h, 0.76, 1.0)
    alb = to_u8(np.stack([val, val, val], axis=-1))
    save_pbr_set("detail_concrete", alb, h, 0.76 + 0.14 * (1.0 - h), 0.0, normal_strength=1.25)

    # 5b. Clean architectural stucco / plaster (for villas & bright modern facades)
    st1 = tile_fbm(s, 20, 4, seed=122)
    st2 = tile_fbm(s, 56, 2, seed=123)
    h_st = np.clip(st1 * 0.45 + st2 * 0.55, 0.0, 1.0)
    val_st = np.clip(0.92 + 0.08 * h_st, 0.86, 1.0)
    alb_st = to_u8(np.stack([val_st, val_st, val_st], axis=-1))
    save_pbr_set("arch_stucco", alb_st, h_st, 0.74 + 0.12 * (1.0 - h_st), 0.0, normal_strength=0.45)

    # 5c. Neutral-mean rubber micro-grain (for preserved GLBs — prevents double-darkening dark baseColorFactor!)
    r1 = tile_fbm(s, 36, 3, seed=141)
    r_rib = np.abs(((yy * 14.0 + np.abs(xx - 0.5) * 3.0) % 1.0) - 0.5)
    h_r = np.clip(np.where(r_rib < 0.10, 0.25, 0.85) * 0.55 + r1 * 0.45, 0.0, 1.0)
    val_r = np.clip(0.84 + 0.16 * h_r, 0.76, 1.0)
    alb_r = to_u8(np.stack([val_r, val_r, val_r], axis=-1))
    save_pbr_set("detail_rubber", alb_r, h_r, 0.78 + 0.14 * (1.0 - h_r), 0.0, normal_strength=2.0)

    # 6. Neutral fabric weave (for clothing, upholstery, tents)
    wx = np.sin(xx * 96.0 * math.pi)
    wy = np.sin(yy * 96.0 * math.pi)
    weave = 0.5 + 0.25 * (wx * wy) + 0.25 * tile_fbm(s, 12, 4, seed=125)
    h = np.clip(weave, 0.0, 1.0)
    val = np.clip(0.84 + 0.16 * h, 0.75, 1.0)
    alb = to_u8(np.stack([val, val, val], axis=-1))
    save_pbr_set("detail_fabric", alb, h, 0.82 + 0.14 * (1.0 - h), 0.0, normal_strength=2.2)

    # 7. Neutral fur / feather micro-strands (for animals & birds)
    n = tile_fbm(s, 12, 5, seed=130)
    strands = np.mean(np.stack([np.roll(n, k, axis=0) for k in range(-4, 5)], axis=0), axis=0)
    tuft = tile_fbm(s, 28, 3, seed=131)
    h = np.clip(strands * 0.65 + tuft * 0.35, 0.0, 1.0)
    val = np.clip(0.76 + 0.24 * h, 0.62, 1.0)
    alb = to_u8(np.stack([val, val, val], axis=-1))
    save_pbr_set("detail_fur", alb, h, 0.76 + 0.18 * (1.0 - h), 0.0, normal_strength=3.0)

    # 8. Fish scales / iridescent aquatic pattern (neutral)
    sx = (xx * 18.0) % 1.0
    sy = (yy * 18.0 + 0.5 * (np.floor(xx * 18.0) % 2.0)) % 1.0
    d = np.sqrt((sx - 0.5) ** 2 + (sy - 0.5) ** 2)
    scale_h = np.clip(1.0 - d * 1.65, 0.0, 1.0)
    h = np.clip(scale_h * 0.85 + tile_fbm(s, 16, 3, seed=134) * 0.15, 0.0, 1.0)
    val = np.clip(0.82 + 0.18 * h, 0.70, 1.0)
    alb = to_u8(np.stack([val, val, val], axis=-1))
    save_pbr_set("detail_scales", alb, h, 0.22 + 0.18 * (1.0 - h), 0.22, normal_strength=2.8)

    # 9. Diamond anti-slip checker plate
    gx = (xx * 16.0) % 1.0 - 0.5
    gy = (yy * 16.0) % 1.0 - 0.5
    parity = (np.floor(xx * 16.0) + np.floor(yy * 16.0)) % 2.0
    rx = np.where(parity < 0.5, (gx + gy) * 0.707, (gx - gy) * 0.707)
    ry = np.where(parity < 0.5, (-gx + gy) * 0.707, (gx + gy) * 0.707)
    lug = np.clip(1.0 - np.sqrt((rx * 2.6) ** 2 + (ry * 6.5) ** 2), 0.0, 1.0)
    h = np.clip(0.25 + 0.75 * lug, 0.0, 1.0)
    val = np.clip(0.80 + 0.20 * h, 0.72, 1.0)
    alb = to_u8(np.stack([val, val, val], axis=-1))
    save_pbr_set("detail_diamond", alb, h, 0.30 + 0.22 * (1.0 - lug), 0.88, normal_strength=3.6)

    # 10. Rubber tire tread (deep diagonal V grooves)
    rib = np.abs(((yy * 14.0 + np.abs(xx - 0.5) * 4.0) % 1.0) - 0.5)
    center_groove = (np.abs(xx - 0.5) < 0.04) | (np.abs(xx - 0.25) < 0.03) | (np.abs(xx - 0.75) < 0.03)
    tread = np.where(center_groove | (rib < 0.11), 0.15, 0.90)
    grain = tile_fbm(s, 32, 3, seed=140)
    h = np.clip(tread * 0.8 + grain * 0.2, 0.0, 1.0)
    alb = to_u8(color_lerp((0.08, 0.085, 0.092), (0.17, 0.175, 0.185), h))
    save_pbr_set("rubber_tire", alb, h, 0.78 + 0.16 * (1.0 - h), 0.0, normal_strength=4.5)

    # 11. Realistic human skin micro-pore surface (neutral-mean so skin tint shines cleanly)
    pore1 = tile_fbm(s, 48, 3, seed=151)
    pore2 = tile_fbm(s, 16, 3, seed=152)
    h_sk = np.clip(pore1 * 0.65 + pore2 * 0.35, 0.0, 1.0)
    val_sk = np.clip(0.92 + 0.08 * h_sk, 0.88, 1.0)
    alb_sk = to_u8(np.stack([np.clip(val_sk * 1.02, 0.0, 1.0), val_sk * 0.98, val_sk * 0.96], axis=-1))
    save_pbr_set("detail_skin", alb_sk, h_sk, 0.44 + 0.14 * (1.0 - h_sk), 0.0, normal_strength=0.45)

    # 12. Overlapping bird plumage / feather barbules (neutral-mean directional vanes)
    fx = (xx * 10.0) % 1.0
    fy = (yy * 14.0 + 0.5 * (np.floor(xx * 10.0) % 2.0)) % 1.0
    vane = np.clip(1.0 - np.sqrt(((fx - 0.5) * 1.65) ** 2 + ((fy - 0.45) * 1.15) ** 2), 0.0, 1.0)
    barb = 0.5 + 0.5 * np.sin((np.abs(fx - 0.5) * 28.0 + fy * 16.0) * math.pi)
    quill = np.exp(-((fx - 0.5) * 14.0) ** 2) * 0.35
    f_n = tile_fbm(s, 24, 3, seed=155)
    h_fe = np.clip(vane * (0.65 + 0.25 * barb) + quill + f_n * 0.15, 0.0, 1.0)
    val_fe = np.clip(0.74 + 0.26 * h_fe, 0.58, 1.0)
    alb_fe = to_u8(np.stack([val_fe, val_fe, val_fe], axis=-1))
    save_pbr_set("detail_feather", alb_fe, h_fe, 0.62 + 0.22 * (1.0 - h_fe), 0.0, normal_strength=3.4)

    # 13. Realistic striped mackerel tabby cat fur (warm ginger/amber with dark brown tabby stripes)
    fn_cat = tile_fbm(s, 14, 5, seed=161)
    cat_strands = np.mean(np.stack([np.roll(fn_cat, k, axis=0) for k in range(-5, 6)], axis=0), axis=0)
    stripe_wave = 0.5 + 0.5 * np.sin((xx * 6.0 + tile_fbm(s, 5, 4, seed=162) * 1.35) * 2.0 * math.pi)
    stripe_mask = np.clip((stripe_wave - 0.42) * 2.4, 0.0, 1.0)
    base_fur = color_lerp((0.72, 0.46, 0.23), (0.86, 0.62, 0.34), cat_strands)
    dark_stripe = color_lerp((0.24, 0.14, 0.08), (0.36, 0.21, 0.11), cat_strands)
    tabby_rgb = base_fur * (1.0 - stripe_mask[..., None] * 0.72) + dark_stripe * (stripe_mask[..., None] * 0.72)
    h_tab = np.clip(cat_strands * 0.72 + tile_fbm(s, 36, 3, seed=163) * 0.28, 0.0, 1.0)
    save_pbr_set("detail_tabby_fur", to_u8(tabby_rgb), h_tab, 0.74 + 0.18 * (1.0 - h_tab), 0.0, normal_strength=3.2)

    # 14. Tailored diagonal twill cloth / denim / suiting fabric (neutral-mean)
    twill = 0.5 + 0.5 * np.sin(((xx + yy * 0.85) * 72.0) * math.pi)
    slub = tile_fbm(s, 20, 4, seed=167)
    h_dn = np.clip(twill * 0.55 + slub * 0.45, 0.0, 1.0)
    val_dn = np.clip(0.84 + 0.16 * h_dn, 0.74, 1.0)
    alb_dn = to_u8(np.stack([val_dn, val_dn, val_dn], axis=-1))
    save_pbr_set("detail_denim", alb_dn, h_dn, 0.76 + 0.16 * (1.0 - h_dn), 0.0, normal_strength=2.0)

    # 15. Short mottled cattle / capybara animal hide coat (neutral-mean directional hair grain)
    hn1 = tile_fbm(s, 10, 4, seed=171)
    hn2 = tile_fbm(s, 32, 3, seed=172)
    coat_dir = np.mean(np.stack([np.roll(hn2, k, axis=0) for k in range(-3, 4)], axis=0), axis=0)
    mottle = np.clip(0.76 + 0.24 * hn1, 0.65, 1.0)
    h_hd = np.clip(coat_dir * 0.7 + hn1 * 0.3, 0.0, 1.0)
    val_hd = np.clip(mottle * (0.86 + 0.14 * coat_dir), 0.62, 1.0)
    alb_hd = to_u8(np.stack([val_hd, val_hd * 0.98, val_hd * 0.95], axis=-1))
    save_pbr_set("detail_cattle_hide", alb_hd, h_hd, 0.70 + 0.20 * (1.0 - h_hd), 0.0, normal_strength=2.8)

    # 16. Crinkled botanical cabbage/lettuce leaf veining (neutral-mean with pale central midrib & branching veins)
    midrib = np.exp(-((xx - 0.5) * 14.0) ** 2)
    side_vein = np.exp(-((np.abs(((yy * 7.0 - np.abs(xx - 0.5) * 3.8) % 1.0) - 0.5)) * 18.0) ** 2) * np.clip(1.0 - np.abs(xx - 0.5) * 1.4, 0.0, 1.0)
    crinkle = tile_fbm(s, 16, 4, seed=177)
    h_lv = np.clip(midrib * 0.45 + side_vein * 0.28 + crinkle * 0.45, 0.0, 1.0)
    val_lv = np.clip(0.76 + 0.24 * h_lv, 0.64, 1.0)
    vein_boost = np.clip(midrib * 0.16 + side_vein * 0.08, 0.0, 0.20)
    alb_lv = to_u8(np.stack([np.clip(val_lv + vein_boost, 0.0, 1.0), np.clip(val_lv + vein_boost * 1.1, 0.0, 1.0), np.clip(val_lv * 0.94 + vein_boost * 0.7, 0.0, 1.0)], axis=-1))
    save_pbr_set("detail_leaf_vein", alb_lv, h_lv, 0.42 + 0.20 * (1.0 - h_lv), 0.0, normal_strength=3.6)


# ---------------------------------------------------------------------------
# 2. Architectural, Industrial, Wood, Stone, Camo & Specialty PBR sets
# ---------------------------------------------------------------------------
def gen_arch_and_material_sets() -> None:
    # 1. Modern glass curtain wall facade (512x512 — crisp mullions, subtle interior floors & glow)
    s = 512
    yy, xx = np.mgrid[0:s, 0:s].astype(np.float32) / s
    cols, rows = 8, 6
    gx = (xx * cols) % 1.0
    gy = (yy * rows) % 1.0
    ix = np.floor(xx * cols).astype(np.int32)
    iy = np.floor(yy * rows).astype(np.int32)
    mullion = (gx < 0.065) | (gx > 0.935) | (gy < 0.12) | (gy > 0.94)
    spandrel = gy < 0.28
    cell_hash = (((ix * 73856093) ^ (iy * 19349663)) & 255) / 255.0
    sky_grad = np.clip(1.0 - gy * 0.65, 0.0, 1.0)
    cloud = tile_fbm(s, 4, 4, seed=201)
    blinds = 0.5 + 0.5 * np.sin(gy * 45.0)
    lit = (cell_hash > 0.68).astype(np.float32) * (1.0 - spandrel.astype(np.float32))
    glass_col = color_lerp((0.12, 0.22, 0.34), (0.34, 0.50, 0.66), sky_grad * 0.65 + cloud * 0.35)
    warm_room = np.array([0.84, 0.74, 0.56], dtype=np.float32)[None, None, :]
    glass_col = glass_col * (1.0 - 0.38 * lit[..., None]) + warm_room * (0.38 * lit[..., None])
    glass_col *= (0.90 + 0.10 * blinds[..., None])
    spandrel_col = color_lerp((0.14, 0.18, 0.24), (0.20, 0.25, 0.31), cloud)
    frame_col = np.array([0.26, 0.30, 0.35], dtype=np.float32)[None, None, :]
    rgb = np.where(spandrel[..., None], spandrel_col, glass_col)
    rgb = np.where(mullion[..., None], frame_col, rgb)
    h = np.where(mullion, 0.92, np.where(spandrel, 0.45, 0.22)).astype(np.float32)
    rough = np.where(mullion, 0.36, np.where(spandrel, 0.22, 0.08)).astype(np.float32)
    metal = np.where(mullion, 0.82, np.where(spandrel, 0.35, 0.15)).astype(np.float32)
    save_pbr_set("facade_curtain_blue", to_u8(rgb), h, rough, metal, normal_strength=3.4)

    # Dark graphite glass curtain wall variant
    rgb_dark = np.where(
        mullion[..., None],
        np.array([0.16, 0.18, 0.22], dtype=np.float32)[None, None, :],
        rgb * np.array([0.62, 0.66, 0.72], dtype=np.float32)[None, None, :],
    )
    save_pbr_set("facade_curtain_dark", to_u8(rgb_dark), h, rough, metal, normal_strength=3.4)

    # 2. Residential apartment facade (warm stone/stucco + framed balcony windows)
    cols, rows = 4, 5
    gx = (xx * cols) % 1.0
    gy = (yy * rows) % 1.0
    win = (gx > 0.16) & (gx < 0.84) & (gy > 0.22) & (gy < 0.82)
    frame = ((gx > 0.13) & (gx < 0.87) & (gy > 0.19) & (gy < 0.85)) & (~win)
    slab = gy < 0.11
    stucco = tile_fbm(s, 14, 4, seed=210)
    wall_c = color_lerp((0.76, 0.72, 0.66), (0.86, 0.83, 0.78), stucco)
    slab_c = color_lerp((0.52, 0.54, 0.57), (0.60, 0.62, 0.65), stucco)
    win_c = color_lerp((0.14, 0.20, 0.28), (0.32, 0.42, 0.52), np.clip(1.0 - gy, 0.0, 1.0) * 0.7 + tile_fbm(s, 6, 3, seed=211) * 0.3)
    ix = np.floor(xx * cols).astype(np.int32)
    iy = np.floor(yy * rows).astype(np.int32)
    warm = (((ix * 19 + iy * 37) % 5) == 0).astype(np.float32)
    win_c = win_c * (1.0 - 0.35 * warm[..., None]) + np.array([0.85, 0.76, 0.58])[None, None, :] * (0.35 * warm[..., None])
    rgb = np.where(win[..., None], win_c, np.where(frame[..., None], np.array([0.24, 0.26, 0.29])[None, None, :], np.where(slab[..., None], slab_c, wall_c)))
    h = np.where(win, 0.15, np.where(frame, 0.72, np.where(slab, 0.90, 0.65 + 0.08 * stucco))).astype(np.float32)
    rough = np.where(win, 0.09, np.where(frame, 0.38, 0.82)).astype(np.float32)
    metal = np.where(frame, 0.65, np.where(win, 0.1, 0.0)).astype(np.float32)
    save_pbr_set("facade_residential", to_u8(rgb), h, rough, metal, normal_strength=3.6)

    # 3. Running-bond clay brick (256x256)
    s2 = 256
    yy2, xx2 = np.mgrid[0:s2, 0:s2].astype(np.float32) / s2
    br_rows, br_cols = 12, 6
    row_i = np.floor(yy2 * br_rows).astype(np.int32)
    bx = (xx2 * br_cols + 0.5 * (row_i % 2)) % 1.0
    by = (yy2 * br_rows) % 1.0
    mortar = (bx < 0.06) | (by < 0.12)
    ci = np.floor(xx2 * br_cols + 0.5 * (row_i % 2)).astype(np.int32)
    bvar = (((ci * 31 + row_i * 73) & 31) / 31.0)
    grain = tile_fbm(s2, 16, 4, seed=215)
    brick_c = color_lerp((0.46, 0.21, 0.15), (0.66, 0.34, 0.24), np.clip(bvar * 0.6 + grain * 0.4, 0.0, 1.0))
    mortar_c = color_lerp((0.62, 0.60, 0.56), (0.72, 0.70, 0.66), grain)
    rgb = np.where(mortar[..., None], mortar_c, brick_c)
    h = np.where(mortar, 0.20, 0.75 + 0.25 * grain).astype(np.float32)
    save_pbr_set("arch_brick", to_u8(rgb), h, np.where(mortar, 0.92, 0.82), 0.0, normal_strength=3.8)

    # 4. Corrugated industrial steel cladding (neutral light grey so tintable, crisp vertical ribs)
    rib = 0.5 + 0.5 * np.cos(xx2 * 24.0 * 2.0 * math.pi)
    n = tile_fbm(s2, 10, 4, seed=220)
    h = np.clip(rib * 0.85 + n * 0.15, 0.0, 1.0)
    val = np.clip(0.76 + 0.22 * rib + 0.05 * (n - 0.5), 0.0, 1.0)
    alb = to_u8(np.stack([val * 0.96, val * 0.98, val], axis=-1))
    save_pbr_set("corrugated_steel", alb, h, 0.34 + 0.18 * (1.0 - rib), 0.78, normal_strength=4.2)

    # 5. Traditional Chinese barrel roof tiles
    tx = 0.5 + 0.5 * np.cos(xx2 * 14.0 * 2.0 * math.pi)
    ty = (yy2 * 10.0) % 1.0
    step = np.clip(1.0 - ty * 0.75, 0.0, 1.0)
    n = tile_fbm(s2, 12, 4, seed=225)
    h = np.clip(tx * 0.65 + step * 0.28 + n * 0.07, 0.0, 1.0)
    rgb = color_lerp((0.15, 0.17, 0.20), (0.31, 0.34, 0.39), h)
    save_pbr_set("roof_chinese_tile", to_u8(rgb), h, 0.68 + 0.18 * (1.0 - h), 0.05, normal_strength=4.8)

    # Terracotta Mediterranean / Villa roof tiles
    rgb_terra = color_lerp((0.46, 0.20, 0.12), (0.72, 0.36, 0.22), h)
    save_pbr_set("roof_terracotta", to_u8(rgb_terra), h, 0.66 + 0.18 * (1.0 - h), 0.0, normal_strength=4.8)

    # 6. Asphalt & stone pavement
    n_asph = tile_fbm(s2, 24, 5, seed=230)
    speck = tile_fbm(s2, 64, 2, seed=231)
    h = np.clip(n_asph * 0.6 + speck * 0.4, 0.0, 1.0)
    rgb = color_lerp((0.14, 0.15, 0.16), (0.27, 0.28, 0.30), h)
    save_pbr_set("asphalt", to_u8(rgb), h, 0.86 + 0.10 * (1.0 - h), 0.0, normal_strength=3.0)

    # 7. Wood grains (Walnut & Warm Oak & Crate planks)
    for wname, c_dark, c_light, seed_w in [
        ("wood_walnut", (0.20, 0.12, 0.07), (0.44, 0.28, 0.17), 240),
        ("wood_oak", (0.48, 0.34, 0.20), (0.74, 0.58, 0.38), 245),
        ("wood_cedar", (0.42, 0.24, 0.13), (0.65, 0.41, 0.24), 250),
    ]:
        warp = tile_fbm(s2, 4, 4, seed=seed_w)
        rings = 0.5 + 0.5 * np.sin((xx2 * 14.0 + warp * 3.8) * math.pi)
        plank_seam = np.where(((xx2 * 4.0) % 1.0) < 0.025, 0.15, 1.0)
        fine = tile_fbm(s2, 32, 3, seed=seed_w + 1)
        h = np.clip((rings * 0.72 + fine * 0.28) * plank_seam, 0.0, 1.0)
        rgb = color_lerp(c_dark, c_light, h)
        save_pbr_set(wname, to_u8(rgb), h, 0.46 + 0.26 * (1.0 - h), 0.0, normal_strength=2.2)

    # 8. Polished Carrara white marble
    mw = tile_fbm(s2, 4, 5, seed=260)
    vein = np.abs(np.sin((xx2 * 3.0 + yy2 * 2.0 + mw * 4.5) * math.pi))
    vein = np.power(vein, 0.28)
    rgb = color_lerp((0.52, 0.55, 0.59), (0.94, 0.94, 0.93), vein)
    save_pbr_set("marble_carrara", to_u8(rgb), vein, 0.12 + 0.10 * (1.0 - vein), 0.0, normal_strength=0.6)

    # 9. Monocrystalline solar PV panel grid
    s_pv = 256
    yy_p, xx_p = np.mgrid[0:s_pv, 0:s_pv].astype(np.float32) / s_pv
    cx = (xx_p * 6.0) % 1.0
    cy = (yy_p * 10.0) % 1.0
    busbar = (cx < 0.05) | (cx > 0.95) | (cy < 0.06) | (cy > 0.94)
    finger = ((yy_p * 60.0) % 1.0) < 0.10
    diamond = (np.abs(cx - 0.5) + np.abs(cy - 0.5)) > 0.90
    cell_var = tile_fbm(s_pv, 8, 3, seed=270)
    silicon = color_lerp((0.05, 0.11, 0.26), (0.10, 0.20, 0.42), cell_var)
    silver = np.array([0.82, 0.86, 0.90], dtype=np.float32)[None, None, :]
    rgb = np.where((busbar | diamond)[..., None], silver, np.where(finger[..., None], silicon * 0.7 + silver * 0.3, silicon))
    h = np.where(busbar, 0.85, 0.35).astype(np.float32)
    rough = np.where(busbar, 0.25, 0.09).astype(np.float32)
    metal = np.where(busbar, 0.9, 0.35).astype(np.float32)
    save_pbr_set("solar_pv", to_u8(rgb), h, rough, metal, normal_strength=2.2)

    # 10. Server rack perforated hex mesh + crisp rack LED indicators
    s_sr = 256
    yy_r, xx_r = np.mgrid[0:s_sr, 0:s_sr].astype(np.float32) / s_sr
    hx = (xx_r * 36.0) % 1.0 - 0.5
    hy = (yy_r * 36.0 + 0.5 * (np.floor(xx_r * 36.0) % 2.0)) % 1.0 - 0.5
    hole = (hx * hx + hy * hy) < 0.13
    u_band = ((yy_r * 16.0) % 1.0) < 0.09
    # Tiny glowing green/cyan status LEDs along the right side of each rack unit
    led_g = (xx_r > 0.80) & (xx_r < 0.84) & (((yy_r * 16.0) % 1.0) > 0.38) & (((yy_r * 16.0) % 1.0) < 0.54)
    led_b = (xx_r > 0.86) & (xx_r < 0.90) & (((yy_r * 16.0) % 1.0) > 0.38) & (((yy_r * 16.0) % 1.0) < 0.54) & ((np.floor(yy_r * 16.0) % 3) == 0)
    base = np.where(hole[..., None], np.array([0.04, 0.045, 0.055]), np.where(u_band[..., None], np.array([0.16, 0.18, 0.22]), np.array([0.10, 0.115, 0.14])))
    base = np.where(led_g[..., None], np.array([0.15, 0.95, 0.45]), base)
    base = np.where(led_b[..., None], np.array([0.20, 0.72, 1.0]), base)
    h = np.where(hole, 0.10, np.where(u_band, 0.90, 0.65)).astype(np.float32)
    save_pbr_set("server_mesh", to_u8(base), h, np.where(hole, 0.9, 0.35), 0.72, normal_strength=3.4)

    # 11. Military camouflage (Forest Woodland & Desert Tan)
    n_c1 = tile_fbm(s2, 5, 4, seed=280)
    n_c2 = tile_fbm(s2, 7, 4, seed=281)
    fine_c = tile_fbm(s2, 24, 3, seed=282)
    forest = np.where(
        (n_c1 < 0.40)[..., None],
        np.array([0.14, 0.19, 0.12]),
        np.where((n_c2 > 0.58)[..., None], np.array([0.26, 0.23, 0.16]), np.array([0.22, 0.29, 0.18])),
    ) * (0.88 + 0.20 * fine_c[..., None])
    save_pbr_set("camo_forest", to_u8(forest), fine_c, 0.72 + 0.15 * (1.0 - fine_c), 0.12, normal_strength=1.8)

    desert = np.where(
        (n_c1 < 0.42)[..., None],
        np.array([0.62, 0.54, 0.40]),
        np.where((n_c2 > 0.58)[..., None], np.array([0.46, 0.38, 0.27]), np.array([0.74, 0.67, 0.52])),
    ) * (0.90 + 0.16 * fine_c[..., None])
    save_pbr_set("camo_desert", to_u8(desert), fine_c, 0.74 + 0.14 * (1.0 - fine_c), 0.10, normal_strength=1.8)

    # 12. Hazard warning chevron stripes (Yellow/Black & Red/White)
    diag = ((xx2 * 6.0 + yy2 * 6.0) % 1.0) < 0.5
    wear = tile_fbm(s2, 16, 4, seed=290)
    yb = np.where(diag[..., None], np.array([0.92, 0.72, 0.08]), np.array([0.09, 0.10, 0.11])) * (0.88 + 0.14 * wear[..., None])
    save_pbr_set("hazard_yellow", to_u8(yb), wear, 0.42 + 0.18 * (1.0 - wear), 0.15, normal_strength=1.4)
    rw = np.where(diag[..., None], np.array([0.82, 0.14, 0.12]), np.array([0.92, 0.93, 0.94])) * (0.90 + 0.12 * wear[..., None])
    save_pbr_set("hazard_red", to_u8(rw), wear, 0.38 + 0.16 * (1.0 - wear), 0.10, normal_strength=1.4)

    # 13. Kraft cardboard & soil mulch
    kb = tile_fbm(s2, 16, 4, seed=295)
    tape = np.abs(xx2 - 0.5) < 0.06
    kcol = color_lerp((0.55, 0.41, 0.26), (0.72, 0.56, 0.38), kb)
    kcol = np.where(tape[..., None], np.array([0.78, 0.68, 0.50]), kcol)
    save_pbr_set("cardboard", to_u8(kcol), kb, np.where(tape, 0.32, 0.84), 0.0, normal_strength=1.6)

    soil_f = tile_fbm(s2, 18, 5, seed=298)
    soil_v, _ = tile_voronoi(s2, 22, seed=299)
    sh = np.clip(soil_f * 0.65 + (1.0 - soil_v) * 0.35, 0.0, 1.0)
    scol = color_lerp((0.16, 0.11, 0.07), (0.34, 0.24, 0.16), sh)
    save_pbr_set("soil_mulch", to_u8(scol), sh, 0.90 + 0.08 * (1.0 - sh), 0.0, normal_strength=4.0)

    # 14. Tree bark sets (Oak fissured, Pine scaly, Birch papery white, Bamboo culm, Palm rings)
    # Oak / Broadleaf bark
    n_b = tile_fbm(s2, 8, 5, seed=301)
    ridge = np.abs(np.sin((xx2 * 10.0 + n_b * 2.2) * math.pi))
    bark_h = np.clip(ridge * 0.68 + tile_ridged(s2, 10, 4, seed=302) * 0.32, 0.0, 1.0)
    oak_c = color_lerp((0.16, 0.11, 0.08), (0.38, 0.29, 0.21), bark_h)
    save_pbr_set("bark_oak", to_u8(oak_c), bark_h, 0.84 + 0.12 * (1.0 - bark_h), 0.0, normal_strength=5.0)

    # Pine reddish scaly bark
    f1, ed = tile_voronoi(s2, 10, seed=305)
    pine_h = np.clip(np.clip(ed * 3.0, 0.0, 1.0) * 0.7 + n_b * 0.3, 0.0, 1.0)
    pine_c = color_lerp((0.18, 0.10, 0.07), (0.44, 0.26, 0.17), pine_h)
    save_pbr_set("bark_pine", to_u8(pine_c), pine_h, 0.86, 0.0, normal_strength=4.6)

    # Birch papery white with dark horizontal lenticels
    nb = tile_fbm(s2, 6, 4, seed=310)
    lent = (np.sin(yy2 * 34.0 * math.pi + nb * 5.0) > 0.84) & (tile_fbm(s2, 12, 3, seed=311) > 0.45)
    birch_h = np.where(lent, 0.25, 0.78 + 0.15 * nb).astype(np.float32)
    birch_c = np.where(lent[..., None], np.array([0.14, 0.12, 0.10]), color_lerp((0.78, 0.76, 0.72), (0.94, 0.92, 0.89), nb))
    save_pbr_set("bark_birch", to_u8(birch_c), birch_h, 0.74, 0.0, normal_strength=3.2)

    # Bamboo segmented green culm
    node_ring = np.exp(-(((yy2 * 4.0) % 1.0 - 0.5) / 0.045) ** 2)
    fiber = tile_fbm(s2, 16, 3, seed=315)
    bam_h = np.clip(0.45 + 0.45 * node_ring + 0.10 * fiber, 0.0, 1.0)
    bam_c = color_lerp((0.26, 0.44, 0.16), (0.46, 0.62, 0.26), np.clip(0.5 + 0.4 * fiber - 0.25 * node_ring, 0.0, 1.0))
    save_pbr_set("bark_bamboo", to_u8(bam_c), bam_h, 0.36 + 0.20 * node_ring, 0.0, normal_strength=3.4)

    # Watermelon dark/light jagged striped rind
    w_warp = tile_fbm(s2, 8, 4, seed=320)
    stripe = np.sin((xx2 * 10.0 + w_warp * 1.15) * 2.0 * math.pi) > -0.15
    w_c = np.where(stripe[..., None], color_lerp((0.07, 0.22, 0.08), (0.12, 0.30, 0.12), w_warp), color_lerp((0.32, 0.58, 0.22), (0.48, 0.68, 0.30), w_warp))
    save_pbr_set("watermelon_rind", to_u8(w_c), w_warp, 0.32 + 0.12 * w_warp, 0.0, normal_strength=1.2)

    # Basketball pebbled orange leather with black seam channels
    pb = tile_fbm(s2, 48, 2, seed=325)
    seam_b = (np.abs(xx2 - 0.5) < 0.015) | (np.abs(yy2 - 0.5) < 0.015) | (np.abs(np.sin(xx2 * 2.0 * math.pi) * 0.22 + 0.5 - yy2) < 0.014)
    bball_c = np.where(seam_b[..., None], np.array([0.08, 0.08, 0.08]), color_lerp((0.76, 0.30, 0.08), (0.88, 0.40, 0.12), pb))
    save_pbr_set("ball_basketball", to_u8(bball_c), np.where(seam_b, 0.15, 0.65 + 0.35 * pb), np.where(seam_b, 0.85, 0.62), 0.0, normal_strength=3.4)

    # Football / Soccer stitched white-black panels
    f1, ed = tile_voronoi(s2, 5, seed=328)
    stitch = ed < 0.04
    black_panel = f1 < 0.22
    fb_c = np.where(stitch[..., None], np.array([0.35, 0.36, 0.38]), np.where(black_panel[..., None], np.array([0.09, 0.10, 0.12]), np.array([0.93, 0.93, 0.91])))
    save_pbr_set("ball_football", to_u8(fb_c), np.where(stitch, 0.15, 0.75 + 0.2 * f1), 0.38, 0.0, normal_strength=2.8)


# ---------------------------------------------------------------------------
# 3. Botanical Alpha-Cutout Leaf Cluster Cards (512x512 RGBA + Normal + ORM)
# ---------------------------------------------------------------------------
def _render_leaf_card(
    name: str,
    leaf_count: int,
    shape: str,
    c_dark: tuple[float, float, float],
    c_mid: tuple[float, float, float],
    c_tip: tuple[float, float, float],
    seed: int,
    *,
    stem_color: tuple[float, float, float] = (0.28, 0.22, 0.14),
    blossom_accent: tuple[float, float, float] | None = None,
) -> None:
    """Synthesize a crisp 512x512 RGBA botanical foliage cluster card + normal + ORM."""
    sz = 512
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:sz, 0:sz].astype(np.float32) / sz
    # Coordinate centered in [-1, 1], with stem entering from bottom (y=1 in image -> -1 in UV)
    px = (xx - 0.5) * 2.0
    py = (0.5 - yy) * 2.0  # +1 top, -1 bottom

    rgb = np.zeros((sz, sz, 3), dtype=np.float32)
    alpha = np.zeros((sz, sz), dtype=np.float32)
    height = np.zeros((sz, sz), dtype=np.float32)

    # Central woody twig branching upward
    twig_x = 0.04 * np.sin(py * 3.2)
    twig_d = np.abs(px - twig_x)
    twig_mask = (py > -0.95) & (py < 0.72) & (twig_d < (0.024 * (1.0 - (py + 1.0) * 0.35)))
    rgb[twig_mask] = np.array(stem_color, dtype=np.float32)
    alpha[twig_mask] = 1.0
    height[twig_mask] = 0.4

    # Draw layered organic leaves from back to front
    for i in range(leaf_count):
        t = i / max(1, leaf_count - 1)
        if shape == "willow":
            cx = rng.uniform(-0.72, 0.72)
            cy = rng.uniform(-0.78, 0.78)
            ang = math.pi * 0.5 + rng.uniform(-0.22, 0.22)
            l_len = rng.uniform(0.32, 0.58)
            l_wid = rng.uniform(0.032, 0.052)
        elif shape == "pine":
            cx = rng.uniform(-0.62, 0.62)
            cy = rng.uniform(-0.68, 0.68)
            ang = math.atan2(cy + 0.5, cx) + rng.uniform(-0.65, 0.65)
            l_len = rng.uniform(0.24, 0.42)
            l_wid = rng.uniform(0.022, 0.036)
        elif shape == "palm":
            side = -1.0 if (i % 2 == 0) else 1.0
            cy = -0.78 + t * 1.56
            cx = side * (0.05 + 0.36 * (1.0 - abs(cy) * 0.55))
            ang = side * (0.28 + 0.35 * (1.0 - t))
            l_len = 0.56 * (1.0 - 0.42 * abs(cy))
            l_wid = 0.048
        elif shape == "bamboo":
            cx = rng.uniform(-0.62, 0.62)
            cy = rng.uniform(-0.62, 0.68)
            ang = rng.uniform(-0.9, 0.9) - 0.35
            l_len = rng.uniform(0.26, 0.44)
            l_wid = rng.uniform(0.042, 0.065)
        elif shape == "ginkgo":
            rad = rng.uniform(0.08, 0.66)
            th = rng.uniform(0, 2 * math.pi)
            cx = rad * math.cos(th)
            cy = rad * math.sin(th)
            ang = th + rng.uniform(-0.4, 0.4)
            l_len = rng.uniform(0.20, 0.30)
            l_wid = rng.uniform(0.22, 0.32)
        elif shape == "maple":
            rad = rng.uniform(0.06, 0.62)
            th = rng.uniform(0, 2 * math.pi)
            cx = rad * math.cos(th)
            cy = rad * math.sin(th)
            ang = th + rng.uniform(-0.5, 0.5)
            l_len = rng.uniform(0.22, 0.34)
            l_wid = l_len * 0.95
        else:  # broadleaf / blossom / shrub / vine
            rad = rng.uniform(0.04, 0.68)
            th = rng.uniform(0, 2 * math.pi)
            cx = rad * math.cos(th)
            cy = rad * math.sin(th) * 0.95
            ang = th + rng.uniform(-0.6, 0.6)
            l_len = rng.uniform(0.18, 0.32)
            l_wid = rng.uniform(0.095, 0.165)

        ca, sa = math.cos(ang), math.sin(ang)
        dx = px - cx
        dy = py - cy
        u = (dx * ca + dy * sa) / max(l_len, 1e-4)  # along leaf length [-1, 1]
        v = (-dx * sa + dy * ca) / max(l_wid, 1e-4)  # across leaf width [-1, 1]

        if shape == "ginkgo":
            # Fan-shaped notched ginkgo leaf
            r_loc = np.sqrt((u + 0.65) ** 2 + v * v)
            phi = np.arctan2(v, u + 0.65)
            notch = 1.0 - 0.16 * np.exp(-((phi / 0.14) ** 2))
            inside = (r_loc < 1.35 * notch) & (np.abs(phi) < 0.88) & (u > -0.65)
            vein = np.abs(np.sin(phi * 14.0)) * 0.25 + 0.55
        elif shape == "maple":
            # 5-lobed palmate maple leaf
            r_loc = np.sqrt(u * u + v * v)
            phi = np.arctan2(v, u)
            lobe = 0.62 + 0.38 * np.maximum(0.0, np.cos(phi * 2.5)) + 0.10 * np.sin(phi * 15.0)
            inside = r_loc < lobe
            vein = np.clip(0.8 - r_loc * 0.5, 0.2, 0.9)
        else:
            # Pointed elliptic botanical leaf with slight serration & midrib
            profile = np.maximum(0.0, 1.0 - u * u) * (1.0 - 0.22 * u)
            serr = 1.0 + 0.06 * np.sin(u * 26.0)
            inside = (np.abs(u) < 1.0) & (np.abs(v) < profile * serr)
            midrib = np.exp(-((v / 0.11) ** 2)) * 0.35
            side_vein = np.exp(-(((np.abs(v) - np.abs((u * 4.0) % 1.0 - 0.5)) / 0.14) ** 2)) * 0.15
            vein = np.clip(0.45 + midrib + side_vein - 0.15 * np.abs(v), 0.15, 1.0)

        if not np.any(inside):
            continue

        # Leaf shading variation (sunlit tips, darker underside/inner crown)
        hue_j = rng.uniform(-0.04, 0.04)
        shade = 0.55 + 0.45 * t
        grad = np.clip((u[inside] + 1.0) * 0.5, 0.0, 1.0)
        if blossom_accent is not None and rng.random() < 0.28:
            c0 = np.array(blossom_accent, dtype=np.float32) * 0.85
            c1 = np.array(blossom_accent, dtype=np.float32) * 1.08
        else:
            c0 = np.array(c_dark, dtype=np.float32) * shade + np.array(c_mid, dtype=np.float32) * (1.0 - shade * 0.5)
            c1 = np.array(c_tip, dtype=np.float32) * (0.85 + 0.25 * shade)
        lcol = c0[None, :] * (1.0 - grad[:, None]) + c1[None, :] * grad[:, None]
        lcol = np.clip(lcol + hue_j, 0.02, 0.98)
        lcol *= (0.86 + 0.24 * vein[inside, None])

        rgb[inside] = lcol
        alpha[inside] = 1.0
        height[inside] = np.clip(0.35 + 0.45 * t + 0.20 * vein[inside], 0.0, 1.0)

    rgba_u8 = np.zeros((sz, sz, 4), dtype=np.uint8)
    rgba_u8[:, :, :3] = to_u8(rgb)
    rgba_u8[:, :, 3] = np.clip(np.rint(alpha * 255.0), 0, 255).astype(np.uint8)
    rgba_u8 = dilate_alpha_rgb(rgba_u8, iters=10)
    write_png(CACHE_DIR / f"{name}_rgba.png", rgba_u8)
    write_png(CACHE_DIR / f"{name}_normal.png", height_to_normal(height, 2.4))
    write_png(CACHE_DIR / f"{name}_orm.png", pack_orm(np.clip(0.55 + 0.45 * height, 0.3, 1.0), np.full((sz, sz), 0.56, dtype=np.float32), np.zeros((sz, sz), dtype=np.float32)))


def gen_botanical_cards() -> None:
    _render_leaf_card("leaf_broadleaf", 58, "broadleaf", (0.09, 0.22, 0.07), (0.18, 0.38, 0.12), (0.34, 0.54, 0.18), 401)
    _render_leaf_card("leaf_dark_green", 62, "broadleaf", (0.05, 0.16, 0.06), (0.11, 0.27, 0.10), (0.21, 0.40, 0.15), 402)
    _render_leaf_card("leaf_ginkgo", 52, "ginkgo", (0.58, 0.42, 0.06), (0.84, 0.66, 0.10), (0.96, 0.82, 0.22), 403)
    _render_leaf_card("leaf_maple_red", 48, "maple", (0.38, 0.07, 0.05), (0.68, 0.14, 0.08), (0.88, 0.30, 0.10), 404)
    _render_leaf_card("leaf_autumn_mix", 56, "broadleaf", (0.42, 0.18, 0.06), (0.72, 0.38, 0.10), (0.90, 0.62, 0.16), 405)
    _render_leaf_card("leaf_sakura", 64, "broadleaf", (0.70, 0.44, 0.54), (0.88, 0.66, 0.74), (0.98, 0.86, 0.90), 406, blossom_accent=(0.99, 0.92, 0.95))
    _render_leaf_card("leaf_jacaranda", 64, "broadleaf", (0.28, 0.22, 0.56), (0.46, 0.38, 0.78), (0.66, 0.58, 0.92), 407, blossom_accent=(0.76, 0.70, 0.96))
    _render_leaf_card("leaf_pine", 96, "pine", (0.06, 0.15, 0.07), (0.12, 0.26, 0.12), (0.22, 0.38, 0.18), 408)
    _render_leaf_card("leaf_willow", 54, "willow", (0.16, 0.32, 0.10), (0.28, 0.48, 0.16), (0.46, 0.64, 0.24), 409)
    _render_leaf_card("leaf_palm", 38, "palm", (0.10, 0.26, 0.08), (0.18, 0.40, 0.12), (0.34, 0.56, 0.18), 410)
    _render_leaf_card("leaf_bamboo", 56, "bamboo", (0.14, 0.32, 0.10), (0.26, 0.48, 0.16), (0.42, 0.62, 0.24), 411)
    _render_leaf_card("leaf_azalea", 60, "broadleaf", (0.08, 0.20, 0.07), (0.16, 0.34, 0.12), (0.26, 0.46, 0.16), 412, blossom_accent=(0.90, 0.24, 0.44))
    _render_leaf_card("leaf_lavender", 60, "willow", (0.14, 0.26, 0.14), (0.38, 0.28, 0.64), (0.60, 0.44, 0.86), 413, blossom_accent=(0.68, 0.52, 0.94))
    _render_leaf_card("leaf_rapeseed", 64, "broadleaf", (0.14, 0.32, 0.09), (0.78, 0.68, 0.10), (0.96, 0.86, 0.18), 414, blossom_accent=(0.98, 0.88, 0.16))
    _render_leaf_card("leaf_crop_green", 52, "broadleaf", (0.12, 0.30, 0.08), (0.24, 0.48, 0.14), (0.38, 0.62, 0.20), 415)


def main() -> None:
    t0 = time.time()
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    gen_neutral_detail_sets()
    gen_arch_and_material_sets()
    gen_botanical_cards()
    count = len(list(CACHE_DIR.glob("*")))
    print(f"[pbr_textures] Synthesized {count} PBR texture files in {CACHE_DIR} ({time.time() - t0:.2f}s)")


if __name__ == "__main__":
    main()
