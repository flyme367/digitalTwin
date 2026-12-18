#!/usr/bin/env python3
"""Blender 5.3.1 headless Geometry Nodes + Cycles 4K terrain sculptor & baker.

Runs inside `/Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup
--python scripts/blender_bake_mountains.py -- --spec-json=<specs.json> --out-dir=<tmp> [--only=mountain-a]`.

For each mountain terrain (`山体A` / `山体B`):
  1. Synthesizes the 1024x1024 vectorized NumPy DEM + contour SDF + Jump-Flooding EDT +
     360k-droplet batched hydraulic erosion matching live ShanHaiBi v4.7.14 scale & silhouettes.
  2. Constructs a dense land-only mesh in Blender coords (X_bl = x_gltf, Y_bl = -z_gltf, Z_bl = y_gltf),
     attaches `POINT` float attributes (`coast_dist`, `erosion_flow`, `plain_mask`, `sandy_mask`,
     `road_mask`, `is_rim`), and applies a Blender Geometry Nodes modifier (`CliffSculpt`) using
     `ShaderNodeTexNoise` (`RIDGED_MULTIFRACTAL` / `HETERO_TERRAIN`) and `ShaderNodeTexVoronoi`
     to sculpt 3D crags, ridge crests, and cliff ledges.
  3. Runs Cycles (`CPU` 10-core M4) `4096x4096` two-pass `EMIT` baking on the high-poly mesh:
     - Albedo (`4096x4096` sRGB PNG): multi-scale raytraced `ShaderNodeAmbientOcclusion`,
       Voronoi tree-crown canopy variation, stratified cliff rock (`ShaderNodeTexWave` +
       `RIDGED_MULTIFRACTAL`), Pointiness highlights, winding roads, and coastal plains.
     - High-res Bumped World Normal (`4096x4096` float buffer).
  4. Runs adaptive `DECIMATE` (`COLLAPSE`) to produce a crisp, real-time low/mid-poly mesh
     (`~65k-100k` tris), bakes its smooth geometry normal (`LowPoly`) onto `4096x4096`, projects
     `HighPoly` normal into `LowPoly` glTF tangent space (`tan.w = -1`), splits `山体A` into
     `山_primitive0`/`山_primitive1`, and writes binary buffers + PNGs for `.glb` assembly.
"""

import argparse
import json
import math
import os
import struct
import sys
import time
import zlib

import bpy
import numpy as np

TEX = 4096
SIM = 1024


# ───────────────────────────── minimal PNG encoder ─────────────────────────────


def write_png_rgb(path: str, rgb_u8: np.ndarray) -> None:
    h, w, c = rgb_u8.shape
    assert c == 3 and rgb_u8.dtype == np.uint8
    raw = np.empty((h, w * 3 + 1), dtype=np.uint8)
    raw[:, 0] = 0
    raw[:, 1:] = rgb_u8.reshape(h, w * 3)

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    idat = zlib.compress(raw.tobytes(), level=6)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(chunk(b"IHDR", ihdr))
        f.write(chunk(b"IDAT", idat))
        f.write(chunk(b"IEND", b""))


def linear_to_srgb_u8(lin: np.ndarray) -> np.ndarray:
    c = np.clip(lin, 0.0, 1.0)
    srgb = np.where(c <= 0.0031308, 12.92 * c, 1.055 * np.power(c, 1.0 / 2.4) - 0.055)
    return np.clip(np.rint(srgb * 255.0), 0, 255).astype(np.uint8)


# ───────────────────────────── vectorized noise & DEM ─────────────────────────────


class VecNoise2:
    """Fast vectorized 2D Perlin noise matching NumPy arrays of any shape."""

    GX = np.array([1, -1, 1, -1, 1, -1, 0, 0, 0.7071, -0.7071, 0.7071, -0.7071], dtype=np.float32)
    GY = np.array([1, 1, -1, -1, 0, 0, 1, -1, 0.7071, 0.7071, -0.7071, -0.7071], dtype=np.float32)

    def __init__(self, seed: int):
        rng = np.random.default_rng(seed & 0xFFFFFFFF)
        p = rng.permutation(256).astype(np.int32)
        self.perm = np.concatenate([p, p])

    def __call__(self, x: np.ndarray, y: np.ndarray) -> np.ndarray:
        xi = np.floor(x).astype(np.int32)
        yi = np.floor(y).astype(np.int32)
        xf = (x - xi).astype(np.float32)
        yf = (y - yi).astype(np.float32)
        X = xi & 255
        Y = yi & 255
        perm = self.perm

        def g(hx, hy, dx, dy):
            h = perm[perm[hx] + hy] % 12
            return self.GX[h] * dx + self.GY[h] * dy

        u = xf * xf * xf * (xf * (xf * 6.0 - 15.0) + 10.0)
        v = yf * yf * yf * (yf * (yf * 6.0 - 15.0) + 10.0)
        n00 = g(X, Y, xf, yf)
        n10 = g((X + 1) & 255, Y, xf - 1.0, yf)
        n01 = g(X, (Y + 1) & 255, xf, yf - 1.0)
        n11 = g((X + 1) & 255, (Y + 1) & 255, xf - 1.0, yf - 1.0)
        return ((n00 + (n10 - n00) * u) + ((n01 + (n11 - n01) * u) - (n00 + (n10 - n00) * u)) * v) * 1.42


def fbm2(noise: VecNoise2, x: np.ndarray, y: np.ndarray, octaves: int, lac: float = 2.02, gain: float = 0.5) -> np.ndarray:
    total = np.zeros_like(x, dtype=np.float32)
    amp = 1.0
    norm = 0.0
    fx = x.astype(np.float32)
    fy = y.astype(np.float32)
    for _ in range(octaves):
        total += amp * noise(fx, fy)
        norm += amp
        amp *= gain
        rx = fx * 0.8 - fy * 0.6
        ry = fx * 0.6 + fy * 0.8
        fx = rx * lac + 17.13
        fy = ry * lac - 9.71
    return total / norm


def smooth_ridged2(noise: VecNoise2, x: np.ndarray, y: np.ndarray, octaves: int, lac: float = 2.04, gain: float = 0.48) -> np.ndarray:
    total = np.zeros_like(x, dtype=np.float32)
    amp = 0.5
    weight = np.ones_like(x, dtype=np.float32)
    norm = 0.0
    fx = x.astype(np.float32)
    fy = y.astype(np.float32)
    for _ in range(octaves):
        raw = noise(fx, fy)
        s = np.clip(1.0 - np.sqrt(raw * raw + 0.025), 0.0, 1.0)
        s = s * s * weight
        weight = np.clip(s * 1.35, 0.15, 1.0)
        total += s * amp
        norm += amp
        amp *= gain
        rx = fx * 0.8 - fy * 0.6
        ry = fx * 0.6 + fy * 0.8
        fx = rx * lac + 5.3
        fy = ry * lac + 11.9
    return total / norm


def dist_to_polyline(px: np.ndarray, pz: np.ndarray, pts: np.ndarray) -> np.ndarray:
    best2 = np.full(px.shape, np.inf, dtype=np.float32)
    for i in range(len(pts) - 1):
        ax, az = pts[i]
        bx, bz = pts[i + 1]
        vx, vz = bx - ax, bz - az
        len2 = vx * vx + vz * vz
        if len2 < 1e-12:
            d2 = (px - ax) ** 2 + (pz - az) ** 2
        else:
            t = np.clip(((px - ax) * vx + (pz - az) * vz) / len2, 0.0, 1.0)
            dx = px - (ax + vx * t)
            dz = pz - (az + vz * t)
            d2 = dx * dx + dz * dz
        best2 = np.minimum(best2, d2)
    return np.sqrt(best2)


def polygon_sdf(px: np.ndarray, pz: np.ndarray, poly: np.ndarray) -> np.ndarray:
    min_d2 = np.full(px.shape, np.inf, dtype=np.float32)
    inside = np.zeros(px.shape, dtype=bool)
    n = len(poly)
    for i in range(n):
        j = (i - 1) % n
        ax, az = float(poly[i, 0]), float(poly[i, 1])
        bx, bz = float(poly[j, 0]), float(poly[j, 1])
        if abs(bz - az) > 1e-12:
            cond = ((az > pz) != (bz > pz)) & (px < ((bx - ax) * (pz - az)) / (bz - az) + ax)
            inside ^= cond
        vx, vz = bx - ax, bz - az
        len2 = vx * vx + vz * vz
        t = np.clip(((px - ax) * vx + (pz - az) * vz) / len2, 0.0, 1.0) if len2 > 1e-12 else 0.0
        dx = px - (ax + vx * t)
        dz = pz - (az + vz * t)
        min_d2 = np.minimum(min_d2, dx * dx + dz * dz)
    return np.where(inside, 1.0, -1.0) * np.sqrt(min_d2)


def jfa_edt(seed_mask: np.ndarray) -> np.ndarray:
    """Fast vectorized Jump-Flooding Euclidean Distance Transform (sub-texel exact)."""
    h, w = seed_mask.shape
    INF = 1 << 28
    yy, xx = np.mgrid[0:h, 0:w].astype(np.int32)
    sy = np.where(seed_mask, yy, -INF).astype(np.int32)
    sx = np.where(seed_mask, xx, -INF).astype(np.int32)

    best_d2 = np.where(seed_mask, 0.0, 1e20).astype(np.float32)
    steps = []
    k = max(w, h) // 2
    while k >= 1:
        steps.append(k)
        k //= 2
    steps.extend([2, 1, 1])

    for step in steps:
        new_sy = sy.copy()
        new_sx = sx.copy()
        for dy in (-step, 0, step):
            y0 = max(0, -dy)
            y1 = min(h, h - dy)
            ys_src = slice(y0 + dy, y1 + dy)
            ys_dst = slice(y0, y1)
            for dx in (-step, 0, step):
                if dx == 0 and dy == 0:
                    continue
                x0 = max(0, -dx)
                x1 = min(w, w - dx)
                xs_src = slice(x0 + dx, x1 + dx)
                xs_dst = slice(x0, x1)
                cy = sy[ys_src, xs_src]
                cx = sx[ys_src, xs_src]
                dy_v = (yy[ys_dst, xs_dst] - cy).astype(np.float32)
                dx_v = (xx[ys_dst, xs_dst] - cx).astype(np.float32)
                d2 = np.where(cy > -INF // 2, dy_v * dy_v + dx_v * dx_v, 1e20)
                better = d2 < best_d2[ys_dst, xs_dst]
                best_d2[ys_dst, xs_dst] = np.where(better, d2, best_d2[ys_dst, xs_dst])
                new_sy[ys_dst, xs_dst] = np.where(better, cy, new_sy[ys_dst, xs_dst])
                new_sx[ys_dst, xs_dst] = np.where(better, cx, new_sx[ys_dst, xs_dst])
        sy, sx = new_sy, new_sx

    return np.sqrt(best_d2)


def box_blur_2d(src: np.ndarray, radius: int) -> np.ndarray:
    if radius <= 0:
        return src.copy()
    k = 2 * radius + 1
    pad_x = np.pad(src, ((0, 0), (radius, radius)), mode="edge")
    cs_x = np.pad(np.cumsum(pad_x, axis=1, dtype=np.float64), ((0, 0), (1, 0)), mode="constant")
    bx = ((cs_x[:, k:] - cs_x[:, :-k]) / k).astype(np.float32)
    pad_y = np.pad(bx, ((radius, radius), (0, 0)), mode="edge")
    cs_y = np.pad(np.cumsum(pad_y, axis=0, dtype=np.float64), ((1, 0), (0, 0)), mode="constant")
    return ((cs_y[k:, :] - cs_y[:-k, :]) / k).astype(np.float32)


def densify_spline(ctrl, samples_per_seg: int = 10) -> np.ndarray:
    out = []
    n = len(ctrl)
    for i in range(n - 1):
        p0 = ctrl[max(0, i - 1)]
        p1 = ctrl[i]
        p2 = ctrl[i + 1]
        p3 = ctrl[min(n - 1, i + 2)]
        for s in range(samples_per_seg):
            t = s / samples_per_seg
            t2 = t * t
            t3 = t2 * t
            x = 0.5 * (
                2 * p1[0]
                + (-p0[0] + p2[0]) * t
                + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2
                + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3
            )
            z = 0.5 * (
                2 * p1[1]
                + (-p0[1] + p2[1]) * t
                + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2
                + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3
            )
            out.append([x, z])
    out.append(list(ctrl[-1]))
    return np.array(out, dtype=np.float32)


def batched_hydraulic_erosion(height: np.ndarray, land: np.ndarray, seed: int, total_droplets: int = 360_000):
    """Vectorized NumPy particle hydraulic erosion (~0.9s for 360k droplets on 1024x1024)."""
    res = height.shape[0]
    rng = np.random.default_rng(seed)
    h_flat = height.ravel().astype(np.float32)
    land_flat = land.ravel()
    eroded = np.zeros_like(h_flat)
    flow = np.zeros_like(h_flat)

    radius = 3
    offsets = []
    weights = []
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            d = math.hypot(dx, dy)
            if d < radius:
                offsets.append((dx, dy))
                weights.append(1.0 - d / radius)
    weights = np.array(weights, dtype=np.float32)
    weights /= weights.sum()

    batch = 8192
    batches = max(1, (total_droplets + batch - 1) // batch)
    for _ in range(batches):
        px = rng.uniform(3.0, res - 4.0, batch).astype(np.float32)
        py = rng.uniform(3.0, res - 4.0, batch).astype(np.float32)
        gx0 = np.floor(px).astype(np.int32)
        gy0 = np.floor(py).astype(np.int32)
        active = land[gy0, gx0].copy()
        dir_x = np.zeros(batch, dtype=np.float32)
        dir_y = np.zeros(batch, dtype=np.float32)
        speed = np.ones(batch, dtype=np.float32)
        water = np.ones(batch, dtype=np.float32)
        sediment = np.zeros(batch, dtype=np.float32)

        for _step in range(56):
            if not np.any(active):
                break
            idx_act = np.flatnonzero(active)
            apx = px[idx_act]
            apy = py[idx_act]
            nx0 = np.floor(apx).astype(np.int32)
            ny0 = np.floor(apy).astype(np.int32)
            u = apx - nx0
            v = apy - ny0
            ci = ny0 * res + nx0
            h00 = h_flat[ci]
            h10 = h_flat[ci + 1]
            h01 = h_flat[ci + res]
            h11 = h_flat[ci + res + 1]
            gx = (h10 - h00) * (1.0 - v) + (h11 - h01) * v
            gy = (h01 - h00) * (1.0 - u) + (h11 - h10) * u
            h_old = h00 * (1.0 - u) * (1.0 - v) + h10 * u * (1.0 - v) + h01 * (1.0 - u) * v + h11 * u * v

            dx_n = dir_x[idx_act] * 0.08 - gx * 0.92
            dy_n = dir_y[idx_act] * 0.08 - gy * 0.92
            ln = np.hypot(dx_n, dy_n)
            keep = ln > 1e-7
            dx_n = np.where(keep, dx_n / np.maximum(ln, 1e-7), 0.0)
            dy_n = np.where(keep, dy_n / np.maximum(ln, 1e-7), 0.0)
            npx = apx + dx_n
            npy = apy + dy_n
            in_bounds = keep & (npx >= 3.0) & (npx < res - 4.0) & (npy >= 3.0) & (npy < res - 4.0)
            n_gx = np.clip(np.floor(npx).astype(np.int32), 0, res - 2)
            n_gy = np.clip(np.floor(npy).astype(np.int32), 0, res - 2)
            in_land = in_bounds & land[n_gy, n_gx]

            nu = npx - n_gx
            nv = npy - n_gy
            nci = n_gy * res + n_gx
            h_new = (
                h_flat[nci] * (1.0 - nu) * (1.0 - nv)
                + h_flat[nci + 1] * nu * (1.0 - nv)
                + h_flat[nci + res] * (1.0 - nu) * nv
                + h_flat[nci + res + 1] * nu * nv
            )
            dh = h_new - h_old
            np.add.at(flow, ci[in_land], water[idx_act][in_land] * speed[idx_act][in_land])

            cap = np.maximum(-dh * speed[idx_act] * water[idx_act] * 4.5, 0.005)
            sed = sediment[idx_act]
            is_dep = in_land & ((sed > cap) | (dh > 0.0))
            if np.any(is_dep):
                dep_amt = np.where(dh[is_dep] > 0.0, np.minimum(dh[is_dep], sed[is_dep]), (sed[is_dep] - cap[is_dep]) * 0.25)
                sed[is_dep] -= dep_amt
                ci_d = ci[is_dep]
                ud, vd = u[is_dep], v[is_dep]
                np.add.at(h_flat, ci_d, dep_amt * (1.0 - ud) * (1.0 - vd))
                np.add.at(h_flat, ci_d + 1, dep_amt * ud * (1.0 - vd))
                np.add.at(h_flat, ci_d + res, dep_amt * (1.0 - ud) * vd)
                np.add.at(h_flat, ci_d + res + 1, dep_amt * ud * vd)
                np.add.at(eroded, ci_d, -dep_amt)

            is_ero = in_land & (~is_dep)
            if np.any(is_ero):
                ero_amt = np.minimum((cap[is_ero] - sed[is_ero]) * 0.24, -dh[is_ero])
                ero_amt = np.maximum(ero_amt, 0.0)
                bx_base = nx0[is_ero]
                by_base = ny0[is_ero]
                total_taken = np.zeros_like(ero_amt)
                for (odx, ody), ow in zip(offsets, weights):
                    bi = np.clip(by_base + ody, 0, res - 1) * res + np.clip(bx_base + odx, 0, res - 1)
                    valid = land_flat[bi]
                    take = np.where(valid, np.minimum(h_flat[bi], ero_amt * float(ow)), 0.0)
                    np.add.at(h_flat, bi, -take)
                    np.add.at(eroded, bi, take)
                    total_taken += take
                sed[is_ero] += total_taken

            sediment[idx_act] = sed
            dir_x[idx_act] = dx_n
            dir_y[idx_act] = dy_n
            px[idx_act] = npx
            py[idx_act] = npy
            speed[idx_act] = np.minimum(np.sqrt(np.maximum(0.0, speed[idx_act] ** 2 - dh * 5.0)), 6.0)
            water[idx_act] *= 0.98
            active[idx_act] = in_land

    return h_flat.reshape(res, res), eroded.reshape(res, res), flow.reshape(res, res)


def sample_bilinear_vec(buf: np.ndarray, fx: np.ndarray, fy: np.ndarray) -> np.ndarray:
    h, w = buf.shape
    x = np.clip(fx, 0.0, w - 1.0001)
    y = np.clip(fy, 0.0, h - 1.0001)
    x0 = np.floor(x).astype(np.int32)
    y0 = np.floor(y).astype(np.int32)
    tx = (x - x0).astype(np.float32)
    ty = (y - y0).astype(np.float32)
    a0 = buf[y0, x0] + (buf[y0, x0 + 1] - buf[y0, x0]) * tx
    a1 = buf[y0 + 1, x0] + (buf[y0 + 1, x0 + 1] - buf[y0 + 1, x0]) * tx
    return a0 + (a1 - a0) * ty


def build_land_sdf(spec: dict, res: int) -> np.ndarray:
    b = spec["bounds"]
    xMin, xMax, zMin, zMax = float(b["xMin"]), float(b["xMax"]), float(b["zMin"]), float(b["zMax"])
    poly = np.array(spec["contourNorm"], dtype=np.float32)
    zs = np.linspace(zMin + (zMax - zMin) / (2 * res), zMax - (zMax - zMin) / (2 * res), res, dtype=np.float32)
    xs = np.linspace(xMin + (xMax - xMin) / (2 * res), xMax - (xMax - xMin) / (2 * res), res, dtype=np.float32)
    X, Z = np.meshgrid(xs, zs)

    quant = float(spec.get("coastQuantStep", 24))
    if quant > 0:
        sx = X + (np.round(X / quant) * quant - X) * 0.38
        sz = Z + (np.round(Z / quant) * quant - Z) * 0.38
    else:
        sx, sz = X, Z

    n1 = VecNoise2(int(spec["seed"]))
    n2 = VecNoise2(int(spec["seed"]) + 101)
    warp = float(spec["coastWarp"])
    wx = sx + warp * fbm2(n1, sx * 0.0011, sz * 0.0011, 4)
    wz = sz + warp * fbm2(n2, sx * 0.0011 + 19.3, sz * 0.0011 - 7.1, 4)
    base_sdf = polygon_sdf(wx, wz, poly)
    micro = float(spec["coastNoise"]) * fbm2(n1, sx * 0.0038 + 4.7, sz * 0.0038 - 2.3, 4, 2.05, 0.52)
    shape = base_sdf + micro
    edge = np.minimum(np.minimum(X - xMin, xMax - X), np.minimum(Z - zMin, zMax - Z)) - 45.0
    clipped = int(np.sum((shape > 0) & (edge <= 0)))
    if clipped > 0:
        raise RuntimeError(f"[{spec['id']}] coastline exceeds bounds ({clipped} texels)")
    return np.minimum(shape, edge)


def synthesize_dem(spec: dict):
    t0 = time.time()
    b = spec["bounds"]
    xMin, xMax, zMin, zMax = float(b["xMin"]), float(b["xMax"]), float(b["zMin"]), float(b["zMax"])
    W = xMax - xMin
    D = zMax - zMin
    meters_per_texel = W / SIM
    half_x = float(spec["targetSizeMeters"][0]) * 0.5
    half_z = float(spec["targetSizeMeters"][2]) * 0.5

    field_sim = build_land_sdf(spec, SIM)
    land_sim = field_sim > 0.0
    dist_in_px = jfa_edt(~land_sim)
    dist_in_m = dist_in_px * meters_per_texel

    zs = np.linspace(zMin + D / (2 * SIM), zMax - D / (2 * SIM), SIM, dtype=np.float32)
    xs = np.linspace(xMin + W / (2 * SIM), xMax - W / (2 * SIM), SIM, dtype=np.float32)
    X, Z = np.meshgrid(xs, zs)

    coast_env = 1.0 - np.exp(-dist_in_m / (float(spec["reliefScaleM"]) * 0.85))
    coast_steep = np.clip(dist_in_m / 12.0, 0.0, 1.0)
    coast_steep = coast_steep * coast_steep * (3.0 - 2.0 * coast_steep)

    spine = np.full_like(X, 0.08, dtype=np.float32)
    for r in spec["ridgesNorm"]:
        pts = densify_spline([[p[0] * half_x, p[1] * half_z] for p in r["pts"]], 8)
        d = dist_to_polyline(X, Z, pts)
        contrib = float(r["w"]) * np.exp(-(d * d) / (float(r["r"]) ** 2))
        spine = np.maximum(spine, spine * 0.35 + contrib)

    flatten = np.zeros_like(X, dtype=np.float32)
    sandy = np.zeros_like(X, dtype=np.float32)
    for p in spec["coastalPlainsNorm"]:
        dx = (X - p["cx"] * half_x) / (p["rx"] * half_x)
        dz = (Z - p["cz"] * half_z) / (p["rz"] * half_z)
        g = np.exp(-(dx * dx + dz * dz))
        flatten = np.maximum(flatten, float(p["s"]) * g)
        if p.get("sandy"):
            sandy = np.maximum(sandy, g)

    seed = int(spec["seed"])
    nR, nH, nD = VecNoise2(seed + 13), VecNoise2(seed + 17), VecNoise2(seed + 23)
    wx = X + 170.0 * fbm2(nD, X * 0.0014, Z * 0.0014, 3)
    wz = Z + 170.0 * fbm2(nD, X * 0.0014 + 7.1, Z * 0.0014 - 4.9, 3)
    r_main = smooth_ridged2(nR, wx * 0.0015 + 2.1, wz * 0.0015 - 3.4, 5, 2.08, 0.50)
    r_sub = smooth_ridged2(nH, wx * 0.0038 - 5.2, wz * 0.0038 + 8.7, 4, 2.12, 0.48)
    macro_roll = 0.5 + 0.5 * fbm2(nH, wx * 0.0011, wz * 0.0011, 4)
    fine_knolls = 0.5 + 0.5 * fbm2(nD, X * 0.0065, Z * 0.0065, 3)

    h = (
        coast_steep
        * (0.10 + 0.90 * np.power(np.maximum(coast_env, 0.0), 0.68))
        * (0.14 + 0.86 * spine)
        * (0.32 + 0.40 * r_main + 0.16 * r_sub + 0.12 * macro_roll)
    )
    h += 0.045 * fine_knolls * coast_env * (1.0 - 0.65 * flatten)
    h *= 1.0 - 0.84 * flatten
    h = np.where(land_sim, np.maximum(0.0, h), 0.0)

    max_h = float(h.max()) or 1.0
    norm = np.where(land_sim, (h / max_h) * 16.0, 0.0).astype(np.float32)
    norm, eroded, flow = batched_hydraulic_erosion(norm, land_sim, seed + 3, 360_000)
    relaxed = box_blur_2d(norm, 1)
    norm = np.where(land_sim, norm + (relaxed - norm) * 0.24, 0.0)
    max_n = float(norm[land_sim].max()) or 1.0
    peak_h = float(spec["peakHeight"])
    height_m = np.where(land_sim, np.maximum(0.0, (norm / max_n) * peak_h), 0.0).astype(np.float32)

    # Roads mask in SIM resolution (interpolated onto vertices cleanly)
    nW = VecNoise2(seed + 77)
    rwx = X + 38.0 * fbm2(nW, X * 0.005, Z * 0.005, 3)
    rwz = Z + 38.0 * fbm2(nW, X * 0.005 + 13.7, Z * 0.005 - 5.2, 3)
    min_rd = np.full_like(X, np.inf, dtype=np.float32)
    for ctrl in spec["roadsNorm"]:
        pts = densify_spline([[c[0] * half_x, c[1] * half_z] for c in ctrl], 14)
        min_rd = np.minimum(min_rd, dist_to_polyline(rwx, rwz, pts))
    t_rd = np.clip((13.0 - min_rd) / (13.0 - 3.5), 0.0, 1.0)
    road_mask = (t_rd * t_rd * (3.0 - 2.0 * t_rd)).astype(np.float32)

    flow_blur = box_blur_2d(np.log1p(np.maximum(0.0, flow)), 1)
    ero_blur = box_blur_2d(np.maximum(0.0, eroded), 1)
    ero_flow = np.clip(0.55 * (flow_blur / (float(flow_blur.max()) or 1.0)) + 0.45 * (ero_blur / ((float(ero_blur.max()) or 1.0) * 0.55)), 0.0, 1.0).astype(np.float32)
    plain_blur = np.clip(box_blur_2d(flatten, 4), 0.0, 1.0)
    sandy_blur = np.clip(box_blur_2d(sandy, 4), 0.0, 1.0)

    print(f"  [{spec['id']}] NumPy DEM + 360k erosion in {time.time() - t0:.2f}s")
    return {
        "height_m": height_m,
        "field_sim": field_sim,
        "coast_dist": dist_in_m.astype(np.float32),
        "erosion_flow": ero_flow,
        "plain_mask": plain_blur,
        "sandy_mask": sandy_blur,
        "road_mask": road_mask,
    }


# ───────────────────────────── Blender Geometry Nodes ─────────────────────────────


def build_and_apply_geonodes_sculpt(obj: bpy.types.Object, seed: int) -> None:
    """Applies a 3D Geometry Nodes rocky ridge & cliff sculpting modifier cleanly."""
    mod = obj.modifiers.new(name="CliffSculpt", type="NODES")
    ng = bpy.data.node_groups.new(f"CliffSculptGN_{seed}", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    mod.node_group = ng

    n_in = ng.nodes.new("NodeGroupInput")
    n_out = ng.nodes.new("NodeGroupOutput")
    n_set = ng.nodes.new("GeometryNodeSetPosition")
    n_pos = ng.nodes.new("GeometryNodeInputPosition")
    n_nor = ng.nodes.new("GeometryNodeInputNormal")

    # Attributes
    a_coast = ng.nodes.new("GeometryNodeInputNamedAttribute")
    a_coast.data_type = "FLOAT"
    a_coast.inputs["Name"].default_value = "coast_dist"

    a_rim = ng.nodes.new("GeometryNodeInputNamedAttribute")
    a_rim.data_type = "FLOAT"
    a_rim.inputs["Name"].default_value = "is_rim"

    a_plain = ng.nodes.new("GeometryNodeInputNamedAttribute")
    a_plain.data_type = "FLOAT"
    a_plain.inputs["Name"].default_value = "plain_mask"

    # Separate Normal -> Z to compute Slope = 1 - N.Z
    sep_n = ng.nodes.new("ShaderNodeSeparateXYZ")
    ng.links.new(n_nor.outputs["Normal"], sep_n.inputs["Vector"])

    m_slope = ng.nodes.new("ShaderNodeMath")
    m_slope.operation = "SUBTRACT"
    m_slope.inputs[0].default_value = 1.0
    ng.links.new(sep_n.outputs["Z"], m_slope.inputs[1])

    # InlandMask = clamp((coast_dist - 25) / 75, 0, 1) * (1 - is_rim) * (1 - 0.8 * plain_mask)
    mr_inland = ng.nodes.new("ShaderNodeMapRange")
    mr_inland.interpolation_type = "SMOOTHSTEP"
    mr_inland.clamp = True
    mr_inland.inputs["From Min"].default_value = 25.0
    mr_inland.inputs["From Max"].default_value = 110.0
    ng.links.new(a_coast.outputs["Attribute"], mr_inland.inputs["Value"])

    m_not_rim = ng.nodes.new("ShaderNodeMath")
    m_not_rim.operation = "SUBTRACT"
    m_not_rim.inputs[0].default_value = 1.0
    ng.links.new(a_rim.outputs["Attribute"], m_not_rim.inputs[1])

    m_not_plain = ng.nodes.new("ShaderNodeMapRange")
    m_not_plain.clamp = True
    m_not_plain.inputs["From Min"].default_value = 0.0
    m_not_plain.inputs["From Max"].default_value = 1.0
    m_not_plain.inputs["To Min"].default_value = 1.0
    m_not_plain.inputs["To Max"].default_value = 0.15
    ng.links.new(a_plain.outputs["Attribute"], m_not_plain.inputs["Value"])

    m_inland_1 = ng.nodes.new("ShaderNodeMath")
    m_inland_1.operation = "MULTIPLY"
    ng.links.new(mr_inland.outputs["Result"], m_inland_1.inputs[0])
    ng.links.new(m_not_rim.outputs["Value"], m_inland_1.inputs[1])

    m_inland = ng.nodes.new("ShaderNodeMath")
    m_inland.operation = "MULTIPLY"
    ng.links.new(m_inland_1.outputs["Value"], m_inland.inputs[0])
    ng.links.new(m_not_plain.outputs["Result"], m_inland.inputs[1])

    # CliffMask = clamp((Slope - 0.08) / 0.34, 0, 1) * InlandMask
    mr_cliff = ng.nodes.new("ShaderNodeMapRange")
    mr_cliff.interpolation_type = "SMOOTHSTEP"
    mr_cliff.clamp = True
    mr_cliff.inputs["From Min"].default_value = 0.06
    mr_cliff.inputs["From Max"].default_value = 0.38
    ng.links.new(m_slope.outputs["Value"], mr_cliff.inputs["Value"])

    m_cliff = ng.nodes.new("ShaderNodeMath")
    m_cliff.operation = "MULTIPLY"
    ng.links.new(mr_cliff.outputs["Result"], m_cliff.inputs[0])
    ng.links.new(m_inland.outputs["Value"], m_cliff.inputs[1])

    # Procedural 3D noise + Voronoi ledges anchored to seed offset
    vm_seed = ng.nodes.new("ShaderNodeVectorMath")
    vm_seed.operation = "ADD"
    vm_seed.inputs[1].default_value = (float((seed * 17) % 997), float((seed * 31) % 997), 0.0)
    ng.links.new(n_pos.outputs["Position"], vm_seed.inputs[0])

    tex_ridge = ng.nodes.new("ShaderNodeTexNoise")
    tex_ridge.noise_type = "RIDGED_MULTIFRACTAL"
    tex_ridge.inputs["Scale"].default_value = 0.0038
    tex_ridge.inputs["Detail"].default_value = 5.0
    tex_ridge.inputs["Roughness"].default_value = 0.55
    ng.links.new(vm_seed.outputs["Vector"], tex_ridge.inputs["Vector"])

    tex_hetero = ng.nodes.new("ShaderNodeTexNoise")
    tex_hetero.noise_type = "HETERO_TERRAIN"
    tex_hetero.inputs["Scale"].default_value = 0.011
    tex_hetero.inputs["Detail"].default_value = 4.0
    ng.links.new(vm_seed.outputs["Vector"], tex_hetero.inputs["Vector"])

    # Stratified rock Voronoi: compress Z to make horizontal crag ledges
    vm_strata = ng.nodes.new("ShaderNodeVectorMath")
    vm_strata.operation = "MULTIPLY"
    vm_strata.inputs[1].default_value = (1.0, 1.0, 2.8)
    ng.links.new(vm_seed.outputs["Vector"], vm_strata.inputs[0])

    tex_vor = ng.nodes.new("ShaderNodeTexVoronoi")
    tex_vor.feature = "F1"
    tex_vor.inputs["Scale"].default_value = 0.024
    ng.links.new(vm_strata.outputs["Vector"], tex_vor.inputs["Vector"])

    # Combine scalar displacement amplitudes
    # RidgeAmp = (tex_ridge - 0.35) * 14.0 * InlandMask
    m_r_sub = ng.nodes.new("ShaderNodeMath")
    m_r_sub.operation = "SUBTRACT"
    m_r_sub.inputs[1].default_value = 0.35
    ng.links.new(tex_ridge.outputs["Factor"], m_r_sub.inputs[0])

    m_r_mul = ng.nodes.new("ShaderNodeMath")
    m_r_mul.operation = "MULTIPLY"
    m_r_mul.inputs[1].default_value = 14.0
    ng.links.new(m_r_sub.outputs["Value"], m_r_mul.inputs[0])

    m_h_sub = ng.nodes.new("ShaderNodeMath")
    m_h_sub.operation = "SUBTRACT"
    m_h_sub.inputs[1].default_value = 0.45
    ng.links.new(tex_hetero.outputs["Factor"], m_h_sub.inputs[0])

    m_h_mul = ng.nodes.new("ShaderNodeMath")
    m_h_mul.operation = "MULTIPLY"
    m_h_mul.inputs[1].default_value = 7.5
    ng.links.new(m_h_sub.outputs["Value"], m_h_mul.inputs[0])

    m_macro = ng.nodes.new("ShaderNodeMath")
    m_macro.operation = "ADD"
    ng.links.new(m_r_mul.outputs["Value"], m_macro.inputs[0])
    ng.links.new(m_h_mul.outputs["Value"], m_macro.inputs[1])

    m_macro_masked = ng.nodes.new("ShaderNodeMath")
    m_macro_masked.operation = "MULTIPLY"
    ng.links.new(m_macro.outputs["Value"], m_macro_masked.inputs[0])
    ng.links.new(m_inland.outputs["Value"], m_macro_masked.inputs[1])

    # CliffLedgeAmp = (0.5 - tex_vor.Distance) * 11.0 * CliffMask
    m_v_sub = ng.nodes.new("ShaderNodeMath")
    m_v_sub.operation = "SUBTRACT"
    m_v_sub.inputs[0].default_value = 0.5
    ng.links.new(tex_vor.outputs["Distance"], m_v_sub.inputs[1])

    m_v_mul = ng.nodes.new("ShaderNodeMath")
    m_v_mul.operation = "MULTIPLY"
    m_v_mul.inputs[1].default_value = 11.0
    ng.links.new(m_v_sub.outputs["Value"], m_v_mul.inputs[0])

    m_cliff_masked = ng.nodes.new("ShaderNodeMath")
    m_cliff_masked.operation = "MULTIPLY"
    ng.links.new(m_v_mul.outputs["Value"], m_cliff_masked.inputs[0])
    ng.links.new(m_cliff.outputs["Value"], m_cliff_masked.inputs[1])

    m_total_amp = ng.nodes.new("ShaderNodeMath")
    m_total_amp.operation = "ADD"
    ng.links.new(m_macro_masked.outputs["Value"], m_total_amp.inputs[0])
    ng.links.new(m_cliff_masked.outputs["Value"], m_total_amp.inputs[1])

    # Directed push axis: mostly upward + slight outward normal so overhangs never fold inside out
    vm_dir = ng.nodes.new("ShaderNodeVectorMath")
    vm_dir.operation = "MULTIPLY"
    vm_dir.inputs[1].default_value = (0.45, 0.45, 0.90)
    ng.links.new(n_nor.outputs["Normal"], vm_dir.inputs[0])

    vm_norm_dir = ng.nodes.new("ShaderNodeVectorMath")
    vm_norm_dir.operation = "NORMALIZE"
    ng.links.new(vm_dir.outputs["Vector"], vm_norm_dir.inputs[0])

    vm_offset = ng.nodes.new("ShaderNodeVectorMath")
    vm_offset.operation = "SCALE"
    ng.links.new(vm_norm_dir.outputs["Vector"], vm_offset.inputs[0])
    ng.links.new(m_total_amp.outputs["Value"], vm_offset.inputs["Scale"])

    ng.links.new(n_in.outputs["Geometry"], n_set.inputs["Geometry"])
    ng.links.new(vm_offset.outputs["Vector"], n_set.inputs["Offset"])
    ng.links.new(n_set.outputs["Geometry"], n_out.inputs["Geometry"])

    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.modifier_apply(modifier=mod.name)


# ───────────────────────────── Cycles 4K shader + baking ─────────────────────────────


def srgb_hex(r: int, g: int, b: int):
    def c(v):
        x = v / 255.0
        return x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4

    return (c(r), c(g), c(b), 1.0)


def mix_rgba(nt, fac_sock, col_a, col_b):
    m = nt.nodes.new("ShaderNodeMix")
    m.data_type = "RGBA"
    m.clamp_factor = True
    m.clamp_result = True
    if fac_sock is not None:
        nt.links.new(fac_sock, m.inputs[0])
    if isinstance(col_a, tuple):
        m.inputs[6].default_value = col_a
    else:
        nt.links.new(col_a, m.inputs[6])
    if isinstance(col_b, tuple):
        m.inputs[7].default_value = col_b
    else:
        nt.links.new(col_b, m.inputs[7])
    return m.outputs[2]


def mix_float(nt, fac_sock, a, b):
    m = nt.nodes.new("ShaderNodeMix")
    m.data_type = "FLOAT"
    m.clamp_factor = True
    if fac_sock is not None:
        nt.links.new(fac_sock, m.inputs[0])
    if isinstance(a, (int, float)):
        m.inputs[2].default_value = float(a)
    else:
        nt.links.new(a, m.inputs[2])
    if isinstance(b, (int, float)):
        m.inputs[3].default_value = float(b)
    else:
        nt.links.new(b, m.inputs[3])
    return m.outputs[0]


def math_node(nt, op: str, a, b=None, clamp_out: bool = False):
    m = nt.nodes.new("ShaderNodeMath")
    m.operation = op
    m.use_clamp = clamp_out
    if isinstance(a, (int, float)):
        m.inputs[0].default_value = float(a)
    else:
        nt.links.new(a, m.inputs[0])
    if b is not None:
        if isinstance(b, (int, float)):
            m.inputs[1].default_value = float(b)
        else:
            nt.links.new(b, m.inputs[1])
    return m.outputs[0]


def map_range(nt, val_sock, fmin, fmax, tmin=0.0, tmax=1.0, smooth=True):
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.interpolation_type = "SMOOTHSTEP" if smooth else "LINEAR"
    mr.clamp = True
    mr.inputs["From Min"].default_value = float(fmin)
    mr.inputs["From Max"].default_value = float(fmax)
    mr.inputs["To Min"].default_value = float(tmin)
    mr.inputs["To Max"].default_value = float(tmax)
    nt.links.new(val_sock, mr.inputs["Value"])
    return mr.outputs["Result"]


def build_terrain_bake_shader(obj: bpy.types.Object, spec: dict, bake_img_albedo, bake_img_normal):
    """Creates full Blender 5.3 Cycles shader with BumpNormal, dual AO, Voronoi tree crowns & stratified rock cliffs."""
    mat = bpy.data.materials.new(f"BakeTerrain_{spec['id']}")
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    nt = mat.node_tree
    nt.nodes.clear()
    seed_off = float((int(spec["seed"]) * 13) % 991)
    peak_h = float(spec["peakHeight"])

    geom = nt.nodes.new("ShaderNodeNewGeometry")
    sep_pos = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geom.outputs["Position"], sep_pos.inputs["Vector"])
    sep_nor = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geom.outputs["Normal"], sep_nor.inputs["Vector"])

    # Anchored object/world coords
    vm_p = nt.nodes.new("ShaderNodeVectorMath")
    vm_p.operation = "ADD"
    vm_p.inputs[1].default_value = (seed_off, seed_off * 0.7, 0.0)
    nt.links.new(geom.outputs["Position"], vm_p.inputs[0])

    # Attributes
    def attr_fac(name: str):
        a = nt.nodes.new("ShaderNodeAttribute")
        a.attribute_name = name
        return a.outputs["Fac"]

    a_coast = attr_fac("coast_dist")
    a_ero = attr_fac("erosion_flow")
    a_plain = attr_fac("plain_mask")
    a_sandy = attr_fac("sandy_mask")
    a_road = attr_fac("road_mask")

    hn = map_range(nt, sep_pos.outputs["Z"], 0.0, peak_h, 0.0, 1.0, smooth=False)
    slope = math_node(nt, "SUBTRACT", 1.0, sep_nor.outputs["Z"], clamp_out=True)
    inland = map_range(nt, a_coast, 28.0, 110.0)
    plain_low = math_node(nt, "MULTIPLY", a_plain, math_node(nt, "SUBTRACT", 1.0, map_range(nt, hn, 0.05, 0.22)))

    # ── Micro Bump 1: Multi-scale Tree Canopy Crowns ──
    vor_crown_l = nt.nodes.new("ShaderNodeTexVoronoi")
    vor_crown_l.inputs["Scale"].default_value = 0.085  # ~12m large tree clusters
    vor_crown_l.inputs["Randomness"].default_value = 0.92
    nt.links.new(vm_p.outputs["Vector"], vor_crown_l.inputs["Vector"])

    vor_crown_s = nt.nodes.new("ShaderNodeTexVoronoi")
    vor_crown_s.inputs["Scale"].default_value = 0.21  # ~4.8m individual tree crowns
    vor_crown_s.inputs["Randomness"].default_value = 0.96
    nt.links.new(vm_p.outputs["Vector"], vor_crown_s.inputs["Vector"])

    n_foliage = nt.nodes.new("ShaderNodeTexNoise")
    n_foliage.noise_type = "FBM"
    n_foliage.inputs["Scale"].default_value = 0.55
    n_foliage.inputs["Detail"].default_value = 6.0
    n_foliage.inputs["Roughness"].default_value = 0.65
    nt.links.new(vm_p.outputs["Vector"], n_foliage.inputs["Vector"])

    # Dome shape per Voronoi cell = (1 - Distance) * (0.7 + 0.3 * n_foliage)
    crown_dome_l = math_node(nt, "SUBTRACT", 1.0, vor_crown_l.outputs["Distance"], clamp_out=True)
    crown_dome_s = math_node(nt, "SUBTRACT", 1.0, vor_crown_s.outputs["Distance"], clamp_out=True)
    canopy_bump_h = math_node(
        nt,
        "ADD",
        math_node(nt, "MULTIPLY", crown_dome_l, 0.52),
        math_node(nt, "ADD", math_node(nt, "MULTIPLY", crown_dome_s, 0.34), math_node(nt, "MULTIPLY", n_foliage.outputs["Factor"], 0.14)),
    )
    veg_mask = math_node(nt, "MULTIPLY", math_node(nt, "SUBTRACT", 1.0, map_range(nt, slope, 0.20, 0.44)), math_node(nt, "SUBTRACT", 1.0, a_plain))
    canopy_bump_strength = math_node(nt, "MULTIPLY", veg_mask, 0.52, clamp_out=True)

    bump_canopy = nt.nodes.new("ShaderNodeBump")
    bump_canopy.inputs["Distance"].default_value = 3.2
    nt.links.new(canopy_bump_strength, bump_canopy.inputs["Strength"])
    nt.links.new(canopy_bump_h, bump_canopy.inputs["Height"])

    # ── Micro Bump 2: Stratified Rock Cliffs & Scree Chutes ──
    vm_rock_z = nt.nodes.new("ShaderNodeVectorMath")
    vm_rock_z.operation = "MULTIPLY"
    vm_rock_z.inputs[1].default_value = (1.0, 1.0, 4.2)  # compressed Z -> bedding planes
    nt.links.new(vm_p.outputs["Vector"], vm_rock_z.inputs[0])

    n_rock_ridge = nt.nodes.new("ShaderNodeTexNoise")
    n_rock_ridge.noise_type = "RIDGED_MULTIFRACTAL"
    n_rock_ridge.inputs["Scale"].default_value = 0.048
    n_rock_ridge.inputs["Detail"].default_value = 8.0
    n_rock_ridge.inputs["Roughness"].default_value = 0.62
    nt.links.new(vm_rock_z.outputs["Vector"], n_rock_ridge.inputs["Vector"])

    vor_rock_block = nt.nodes.new("ShaderNodeTexVoronoi")
    vor_rock_block.feature = "DISTANCE_TO_EDGE"
    vor_rock_block.inputs["Scale"].default_value = 0.075
    nt.links.new(vm_rock_z.outputs["Vector"], vor_rock_block.inputs["Vector"])

    wave_strata = nt.nodes.new("ShaderNodeTexWave")
    wave_strata.wave_type = "BANDS"
    wave_strata.bands_direction = "Z"
    wave_strata.inputs["Scale"].default_value = 0.14
    wave_strata.inputs["Distortion"].default_value = 7.5
    wave_strata.inputs["Detail"].default_value = 5.0
    nt.links.new(vm_p.outputs["Vector"], wave_strata.inputs["Vector"])

    rock_h = math_node(
        nt,
        "ADD",
        math_node(nt, "MULTIPLY", n_rock_ridge.outputs["Factor"], 0.48),
        math_node(
            nt,
            "ADD",
            math_node(nt, "MULTIPLY", vor_rock_block.outputs["Distance"], 0.30),
            math_node(nt, "MULTIPLY", wave_strata.outputs["Factor"], 0.22),
        ),
    )
    rock_slope_mask = math_node(nt, "MULTIPLY", inland, map_range(nt, slope, 0.14, 0.36))
    rock_ero_mask = math_node(nt, "MULTIPLY", inland, math_node(nt, "MULTIPLY", map_range(nt, a_ero, 0.35, 0.85), map_range(nt, slope, 0.05, 0.22)))
    rock_expose = math_node(nt, "MAXIMUM", rock_slope_mask, rock_ero_mask, clamp_out=True)
    rock_bump_strength = math_node(nt, "MULTIPLY", rock_expose, 0.86, clamp_out=True)

    bump_rock = nt.nodes.new("ShaderNodeBump")
    bump_rock.inputs["Distance"].default_value = 5.8
    nt.links.new(rock_bump_strength, bump_rock.inputs["Strength"])
    nt.links.new(rock_h, bump_rock.inputs["Height"])
    nt.links.new(bump_canopy.outputs["Normal"], bump_rock.inputs["Normal"])
    bump_final_norm = bump_rock.outputs["Normal"]

    # ── Raytraced Multi-Scale Cycles Ambient Occlusion ──
    ao_macro = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao_macro.samples = 6
    ao_macro.only_local = False
    ao_macro.inputs["Distance"].default_value = 260.0
    nt.links.new(bump_final_norm, ao_macro.inputs["Normal"])

    ao_local = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao_local.samples = 4
    ao_local.only_local = True
    ao_local.inputs["Distance"].default_value = 26.0
    nt.links.new(bump_final_norm, ao_local.inputs["Normal"])

    ao_comb = math_node(
        nt,
        "ADD",
        math_node(nt, "MULTIPLY", ao_macro.outputs["AO"], 0.62),
        math_node(nt, "MULTIPLY", ao_local.outputs["AO"], 0.38),
    )

    # ── Rich Satellite Orthophoto Colors ──
    n_biome = nt.nodes.new("ShaderNodeTexNoise")
    n_biome.noise_type = "FBM"
    n_biome.inputs["Scale"].default_value = 0.0028
    n_biome.inputs["Detail"].default_value = 4.0
    nt.links.new(vm_p.outputs["Vector"], n_biome.inputs["Vector"])

    n_patch = nt.nodes.new("ShaderNodeTexNoise")
    n_patch.noise_type = "FBM"
    n_patch.inputs["Scale"].default_value = 0.015
    n_patch.inputs["Detail"].default_value = 5.0
    nt.links.new(vm_p.outputs["Vector"], n_patch.inputs["Vector"])

    # Sep Voronoi Color.R for random per-tree-crown hue shift
    sep_vor_col = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(vor_crown_s.outputs["Color"], sep_vor_col.inputs["Color"])

    c_deep = srgb_hex(24, 54, 48)
    c_mid = srgb_hex(40, 82, 60)
    c_olive = srgb_hex(62, 108, 66)
    c_crown_sun = srgb_hex(102, 144, 76)
    c_meadow = srgb_hex(126, 162, 86)
    c_talus = srgb_hex(128, 110, 88)
    c_cliff_dark = srgb_hex(88, 92, 88)
    c_cliff_light = srgb_hex(152, 146, 132)
    c_plain_field = srgb_hex(122, 136, 98)
    c_plain_town = srgb_hex(176, 168, 146)
    c_sandy = srgb_hex(214, 200, 170)
    c_road = srgb_hex(208, 186, 152)
    c_shore = srgb_hex(42, 60, 58)

    col_veg = mix_rgba(nt, map_range(nt, n_patch.outputs["Factor"], 0.25, 0.75), c_mid, c_deep)
    col_veg = mix_rgba(nt, math_node(nt, "MULTIPLY", map_range(nt, n_biome.outputs["Factor"], 0.35, 0.78), 0.62), col_veg, c_olive)
    # Individual tree crown dome lightness & sunlit crown highlights
    crown_sun_fac = math_node(nt, "MULTIPLY", crown_dome_s, math_node(nt, "MULTIPLY", sep_vor_col.outputs["Red"], 0.55))
    col_veg = mix_rgba(nt, crown_sun_fac, col_veg, c_crown_sun)
    # Pointiness (>0.505 = convex ridges) highlights ridge crests
    pt_ridge = map_range(nt, geom.outputs["Pointiness"], 0.502, 0.535)
    ridge_meadow = math_node(nt, "MULTIPLY", pt_ridge, map_range(nt, hn, 0.16, 0.55))
    col_veg = mix_rgba(nt, math_node(nt, "MULTIPLY", ridge_meadow, 0.68), col_veg, c_meadow)

    # Eroded talus & exposed cliff bands on steep slopes
    col_rock = mix_rgba(nt, map_range(nt, wave_strata.outputs["Factor"], 0.25, 0.80), c_cliff_dark, c_cliff_light)
    col_talus_blend = mix_rgba(nt, rock_slope_mask, c_talus, col_rock)
    col_cur = mix_rgba(nt, math_node(nt, "MULTIPLY", rock_expose, 0.90), col_veg, col_talus_blend)

    # Coastal agricultural/town bench & sandy harbor cove (山体B east side)
    vor_urban = nt.nodes.new("ShaderNodeTexVoronoi")
    vor_urban.feature = "DISTANCE_TO_EDGE"
    vor_urban.inputs["Scale"].default_value = 0.024
    nt.links.new(vm_p.outputs["Vector"], vor_urban.inputs["Vector"])
    col_urban = mix_rgba(nt, map_range(nt, vor_urban.outputs["Distance"], 0.05, 0.45), c_plain_town, c_plain_field)
    col_cur = mix_rgba(nt, math_node(nt, "MULTIPLY", plain_low, 0.86), col_cur, col_urban)

    cove_mix = math_node(nt, "MULTIPLY", map_range(nt, a_sandy, 0.30, 0.72), math_node(nt, "SUBTRACT", 1.0, map_range(nt, hn, 0.015, 0.07)))
    col_cur = mix_rgba(nt, math_node(nt, "MULTIPLY", cove_mix, 0.90), col_cur, c_sandy)

    # Winding tree-dappled dirt trails
    road_dapple = math_node(nt, "MULTIPLY", inland, math_node(nt, "MULTIPLY", map_range(nt, n_patch.outputs["Factor"], 0.22, 0.68), a_road))
    col_cur = mix_rgba(nt, math_node(nt, "MULTIPLY", road_dapple, 0.72), col_cur, c_road)

    # Dark rocky coastal rim (NO fake blue water ring!)
    shore_rim = math_node(nt, "SUBTRACT", 1.0, map_range(nt, a_coast, 2.0, 26.0))
    col_cur = mix_rgba(nt, math_node(nt, "MULTIPLY", shore_rim, 0.46), col_cur, c_shore)

    # Balanced ortho directional relief + Cycles raytraced AO shading
    # (N.B. engine also lights mesh + 4K normal map live, so keep contrast crisp but not crushed!)
    vm_sun = nt.nodes.new("ShaderNodeVectorMath")
    vm_sun.operation = "DOT_PRODUCT"
    sl = math.hypot(-0.55, 0.48, 0.68)  # Blender coords (NW up)
    vm_sun.inputs[1].default_value = (-0.55 / sl, 0.48 / sl, 0.68 / sl)
    nt.links.new(bump_final_norm, vm_sun.inputs[0])

    ndl = math_node(nt, "MAXIMUM", vm_sun.outputs["Value"], 0.0, clamp_out=True)
    sun_term = math_node(nt, "ADD", 0.74, math_node(nt, "MULTIPLY", ndl, 0.46))
    ao_term = mix_float(nt, ao_comb, 0.56, 1.12)
    shade_s = math_node(nt, "MULTIPLY", sun_term, ao_term, clamp_out=True)

    # Scale RGB smoothly by shade scalar (in linear space)
    mix_lit = nt.nodes.new("ShaderNodeMix")
    mix_lit.data_type = "RGBA"
    mix_lit.blend_type = "MULTIPLY"
    mix_lit.inputs[0].default_value = 1.0
    nt.links.new(col_cur, mix_lit.inputs[6])
    comb_shade = nt.nodes.new("ShaderNodeCombineColor")
    nt.links.new(shade_s, comb_shade.inputs["Red"])
    nt.links.new(shade_s, comb_shade.inputs["Green"])
    nt.links.new(shade_s, comb_shade.inputs["Blue"])
    nt.links.new(comb_shade.outputs["Color"], mix_lit.inputs[7])

    # Output + Emit + Active Bake Target Image
    out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    emit_node = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(mix_lit.outputs[2], emit_node.inputs["Color"])
    nt.links.new(emit_node.outputs["Emission"], out_node.inputs["Surface"])

    tex_node = nt.nodes.new("ShaderNodeTexImage")
    tex_node.image = bake_img_albedo
    nt.nodes.active = tex_node

    return nt, emit_node, bump_final_norm, tex_node


def fill_margin_rgb(img_rgb: np.ndarray, mask: np.ndarray, bg_val: np.ndarray) -> np.ndarray:
    """Blends exterior black regions cleanly to shore tone / neutral value."""
    m = mask[..., None]
    return np.where(m, img_rgb, bg_val[None, None, :])


def run_mountain(spec: dict, out_dir: str) -> dict:
    t0 = time.time()
    mid = spec["id"]
    print(f"[blender-mtn] Building {mid}...")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = 6
    scene.cycles.use_adaptive_sampling = True
    scene.render.bake.margin = 16
    scene.render.bake.use_clear = True

    dem = synthesize_dem(spec)
    b = spec["bounds"]
    xMin, xMax, zMin, zMax = float(b["xMin"]), float(b["xMax"]), float(b["zMin"]), float(b["zMax"])
    W, D = xMax - xMin, zMax - zMin
    GW = int(spec["highGridW"])
    GH = int(round(((GW - 1) * D) / W)) + 1

    # Grid coords in glTF (X, Z) -> Blender (X_bl = x, Y_bl = -z)
    gx_vals = np.linspace(xMin, xMax, GW, dtype=np.float32)
    gz_vals = np.linspace(zMin, zMax, GH, dtype=np.float32)
    gX, gZ = np.meshgrid(gx_vals, gz_vals)
    fx = ((gX - xMin) / W) * SIM - 0.5
    fz = ((gZ - zMin) / D) * SIM - 0.5

    g_sdf = sample_bilinear_vec(dem["field_sim"], fx, fz)
    g_h = np.maximum(0.05, sample_bilinear_vec(dem["height_m"], fx, fz))
    g_coast = sample_bilinear_vec(dem["coast_dist"], fx, fz)
    g_ero = sample_bilinear_vec(dem["erosion_flow"], fx, fz)
    g_plain = sample_bilinear_vec(dem["plain_mask"], fx, fz)
    g_sandy = sample_bilinear_vec(dem["sandy_mask"], fx, fz)
    g_road = sample_bilinear_vec(dem["road_mask"], fx, fz)

    inside = g_sdf > 0.0
    g_h = np.where(inside, g_h, 0.05).astype(np.float32)

    # Land quads: keep triangle if any corner inside coast
    idx = np.arange(GH * GW, dtype=np.int32).reshape(GH, GW)
    a = idx[:-1, :-1].ravel()
    b_v = idx[:-1, 1:].ravel()
    c = idx[1:, :-1].ravel()
    d = idx[1:, 1:].ravel()
    gi_q, gj_q = np.meshgrid(np.arange(GW - 1), np.arange(GH - 1))
    odd = ((gi_q + gj_q) & 1).ravel().astype(bool)

    t0_tri = np.where(odd[:, None], np.column_stack([a, c, b_v]), np.column_stack([a, c, d]))
    t1_tri = np.where(odd[:, None], np.column_stack([b_v, c, d]), np.column_stack([a, d, b_v]))
    all_tris = np.vstack([t0_tri, t1_tri])
    ins_flat = inside.ravel()
    keep_tri = ins_flat[all_tris[:, 0]] | ins_flat[all_tris[:, 1]] | ins_flat[all_tris[:, 2]]
    land_tris = all_tris[keep_tri]

    used_v = np.unique(land_tris.ravel())
    rim_grid_verts = used_v[~ins_flat[used_v]]

    # Snap outer rim vertices onto zero shoreline iso-contour (<= 1.15 * cell)
    gX_f = gX.ravel().copy()
    gZ_f = gZ.ravel().copy()
    gH_f = g_h.ravel().copy()
    cell = W / (GW - 1)
    if len(rim_grid_verts) > 0:
        rx = gX_f[rim_grid_verts]
        rz = gZ_f[rim_grid_verts]
        eps = cell * 0.25
        rfx = ((rx - xMin) / W) * SIM - 0.5
        rfz = ((rz - zMin) / D) * SIM - 0.5
        a0 = sample_bilinear_vec(dem["field_sim"], rfx, rfz)
        axp = sample_bilinear_vec(dem["field_sim"], ((rx + eps - xMin) / W) * SIM - 0.5, rfz)
        axm = sample_bilinear_vec(dem["field_sim"], ((rx - eps - xMin) / W) * SIM - 0.5, rfz)
        azp = sample_bilinear_vec(dem["field_sim"], rfx, ((rz + eps - zMin) / D) * SIM - 0.5)
        azm = sample_bilinear_vec(dem["field_sim"], rfx, ((rz - eps - zMin) / D) * SIM - 0.5)
        gx_d = (axp - axm) / (2.0 * eps)
        gz_d = (azp - azm) / (2.0 * eps)
        g2 = gx_d * gx_d + gz_d * gz_d
        valid_g = g2 > 1e-6
        sx = np.where(valid_g, (-a0 * gx_d) / np.maximum(g2, 1e-6), 0.0)
        sz = np.where(valid_g, (-a0 * gz_d) / np.maximum(g2, 1e-6), 0.0)
        slen = np.hypot(sx, sz)
        lim = cell * 1.15
        scale_c = np.where(slen > lim, lim / np.maximum(slen, 1e-6), 1.0)
        gX_f[rim_grid_verts] += sx * scale_c
        gZ_f[rim_grid_verts] += sz * scale_c
        gH_f[rim_grid_verts] = 0.05

    # Compact used vertices -> HighPoly Blender mesh
    remap = np.full(GH * GW, -1, dtype=np.int32)
    remap[used_v] = np.arange(len(used_v), dtype=np.int32)
    comp_tris = remap[land_tris]
    vx = gX_f[used_v]
    vz = gZ_f[used_v]
    vy_up = gH_f[used_v]
    is_rim_v = (~ins_flat[used_v]).astype(np.float32)

    # Note glTF winding vs Blender Z-up (`(X, -Z, Y)` preserves determinant +1 = outward +Y/+Z normal!)
    # Check normal sign: glTF (+X, +Y, +Z) rotated -90° around X -> (X, -Z, Y): +Y -> +Z (up!)
    # In earlier script, triangles were `[a, c, b]` -> `a=(0,0), c=(0,+z), b=(+x,0)`.
    # In glTF `(X,Y,Z)`: `(c-a)x(b-a) = (0,0,+z) x (+x,0,0) = (0,+xz,0)` = `+Y` UP!
    # Under Blender transform `(x, -z, y)`: `(c-a)x(b-a) = (0,-z,0) x (x,0,0) = (0,0,+xz)` = `+Z_bl` UP! Identical CCW winding!
    verts_bl = np.column_stack([vx, -vz, vy_up]).astype(np.float32)
    mesh = bpy.data.meshes.new(f"{mid}_Hi")
    mesh.vertices.add(len(verts_bl))
    mesh.vertices.foreach_set("co", verts_bl.ravel())
    mesh.loops.add(len(comp_tris) * 3)
    mesh.loops.foreach_set("vertex_index", comp_tris.ravel().astype(np.int32))
    mesh.polygons.add(len(comp_tris))
    mesh.polygons.foreach_set("loop_start", np.arange(0, len(comp_tris) * 3, 3, dtype=np.int32))
    mesh.polygons.foreach_set("loop_total", np.full(len(comp_tris), 3, dtype=np.int32))
    mesh.polygons.foreach_set("use_smooth", np.ones(len(comp_tris), dtype=bool))

    # Ortho UVMap: v_bl = 1 - (z - zMin) / D so flipping baked image vertically maps to glTF TEXCOORD_0 (z - zMin)/D
    uv_layer = mesh.uv_layers.new(name="UVMap")
    loop_vi = comp_tris.ravel()
    uvs_bl = np.column_stack([
        np.clip((vx[loop_vi] - xMin) / W, 0.001, 0.999),
        np.clip(1.0 - (vz[loop_vi] - zMin) / D, 0.001, 0.999),
    ]).astype(np.float32)
    uv_layer.data.foreach_set("uv", uvs_bl.ravel())

    def add_point_attr(name: str, vals: np.ndarray):
        at = mesh.attributes.new(name=name, type="FLOAT", domain="POINT")
        at.data.foreach_set("value", vals.astype(np.float32))

    add_point_attr("coast_dist", g_coast.ravel()[used_v])
    add_point_attr("erosion_flow", g_ero.ravel()[used_v])
    add_point_attr("plain_mask", g_plain.ravel()[used_v])
    add_point_attr("sandy_mask", g_sandy.ravel()[used_v])
    add_point_attr("road_mask", g_road.ravel()[used_v])
    add_point_attr("is_rim", is_rim_v)
    mesh.update()

    hi_obj = bpy.data.objects.new(f"{mid}_HiObj", mesh)
    scene.collection.objects.link(hi_obj)
    print(f"  [{mid}] HighPoly mesh: {len(verts_bl)} verts, {len(comp_tris)} tris")

    # Geometry Nodes 3D rocky cliff & ridge sculpting
    t_gn = time.time()
    build_and_apply_geonodes_sculpt(hi_obj, int(spec["seed"]))
    # Pin perimeter rim vertices back to 0.05m and clamp interior above 0.05m
    n_hi_v = len(hi_obj.data.vertices)
    co_hi = np.empty(n_hi_v * 3, dtype=np.float32)
    hi_obj.data.vertices.foreach_get("co", co_hi)
    co_hi = co_hi.reshape(-1, 3)
    rim_after = np.empty(n_hi_v, dtype=np.float32)
    hi_obj.data.attributes["is_rim"].data.foreach_get("value", rim_after)
    co_hi[:, 2] = np.where(rim_after > 0.5, 0.05, np.maximum(0.05, co_hi[:, 2]))
    hi_obj.data.vertices.foreach_set("co", co_hi.ravel())
    hi_obj.data.update()
    print(f"  [{mid}] GeoNodes applied in {time.time() - t_gn:.2f}s")

    # Decimate a clean copy -> LowPoly BEFORE baking N_lo vs N_hi
    lo_mesh = hi_obj.data.copy()
    lo_obj = bpy.data.objects.new(f"{mid}_LoObj", lo_mesh)
    scene.collection.objects.link(lo_obj)
    lo_obj.hide_render = True
    bpy.context.view_layer.objects.active = lo_obj
    hi_obj.select_set(False)
    lo_obj.select_set(True)
    dec = lo_obj.modifiers.new(name="AdaptiveDec", type="DECIMATE")
    dec.decimate_type = "COLLAPSE"
    dec.ratio = float(spec["decimateRatio"])
    bpy.ops.object.modifier_apply(modifier=dec.name)
    # Triangulate any non-tri polygons created by decimate cleanly
    bm_tris_needed = any(len(p.vertices) != 3 for p in lo_obj.data.polygons)
    if bm_tris_needed:
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.mesh.quads_convert_to_tris()
        bpy.ops.object.mode_set(mode="OBJECT")
    print(f"  [{mid}] Decimated LowPoly: {len(lo_obj.data.vertices)} verts, {len(lo_obj.data.polygons)} tris")

    # ── Cycles 4096x4096 Bake on HighPoly ──
    t_bake = time.time()
    albedo_img = bpy.data.images.new(f"{mid}_albedo_4k", width=TEX, height=TEX, alpha=False, float_buffer=True)
    hi_norm_img = bpy.data.images.new(f"{mid}_hinorm_4k", width=TEX, height=TEX, alpha=False, float_buffer=True)
    nt, emit_node, bump_final_norm, tex_node = build_terrain_bake_shader(hi_obj, spec, albedo_img, hi_norm_img)

    # Pass 1: Albedo
    lo_obj.hide_render = True
    hi_obj.hide_render = False
    lo_obj.select_set(False)
    hi_obj.select_set(True)
    bpy.context.view_layer.objects.active = hi_obj
    bpy.ops.object.bake(type="EMIT")

    px_alb = np.empty(TEX * TEX * 4, dtype=np.float32)
    albedo_img.pixels.foreach_get(px_alb)
    px_alb = px_alb.reshape(TEX, TEX, 4)[::-1]  # flip to top-left glTF UV origin
    valid_mask = (px_alb[..., 0] + px_alb[..., 1] + px_alb[..., 2]) > 0.002
    alb_srgb = linear_to_srgb_u8(px_alb[..., :3])
    alb_srgb = fill_margin_rgb(alb_srgb, valid_mask, np.array([38, 54, 52], dtype=np.uint8))
    albedo_png = os.path.join(out_dir, f"{mid}-albedo.png")
    write_png_rgb(albedo_png, alb_srgb)
    print(f"  [{mid}] Baked 4K Albedo in {time.time() - t_bake:.2f}s")

    # Pass 2: HighPoly Bumped Normal (world space)
    t_n1 = time.time()
    vm_scale = nt.nodes.new("ShaderNodeVectorMath")
    vm_scale.operation = "MULTIPLY_ADD"
    vm_scale.inputs[1].default_value = (0.5, 0.5, 0.5)
    vm_scale.inputs[2].default_value = (0.5, 0.5, 0.5)
    nt.links.new(bump_final_norm, vm_scale.inputs[0])
    nt.links.new(vm_scale.outputs["Vector"], emit_node.inputs["Color"])
    tex_node.image = hi_norm_img
    bpy.ops.object.bake(type="EMIT")

    px_nhi = np.empty(TEX * TEX * 4, dtype=np.float32)
    hi_norm_img.pixels.foreach_get(px_nhi)
    px_nhi = px_nhi.reshape(TEX, TEX, 4)[::-1, :, :3]
    nhi_bl = px_nhi * 2.0 - 1.0
    # Convert Blender normal -> glTF Y-up: (nx_bl, nz_bl, -ny_bl)
    nhi_gltf = np.stack([nhi_bl[..., 0], nhi_bl[..., 2], -nhi_bl[..., 1]], axis=-1)
    nhi_len = np.maximum(np.linalg.norm(nhi_gltf, axis=-1, keepdims=True), 1e-6)
    nhi_gltf = nhi_gltf / nhi_len
    print(f"  [{mid}] Baked 4K HiNormal in {time.time() - t_n1:.2f}s")

    # Pass 3: LowPoly smooth geometry normal (1-sample EMIT) for exact tangent-space projection
    t_n2 = time.time()
    scene.cycles.samples = 1
    lo_norm_img = bpy.data.images.new(f"{mid}_lonorm_4k", width=TEX, height=TEX, alpha=False, float_buffer=True)
    lo_mat = bpy.data.materials.new(f"{mid}_LoNormMat")
    lo_obj.data.materials.clear()
    lo_obj.data.materials.append(lo_mat)
    lnt = lo_mat.node_tree
    lnt.nodes.clear()
    lo_out = lnt.nodes.new("ShaderNodeOutputMaterial")
    lo_em = lnt.nodes.new("ShaderNodeEmission")
    lo_geom = lnt.nodes.new("ShaderNodeNewGeometry")
    lo_madd = lnt.nodes.new("ShaderNodeVectorMath")
    lo_madd.operation = "MULTIPLY_ADD"
    lo_madd.inputs[1].default_value = (0.5, 0.5, 0.5)
    lo_madd.inputs[2].default_value = (0.5, 0.5, 0.5)
    lo_tex = lnt.nodes.new("ShaderNodeTexImage")
    lo_tex.image = lo_norm_img
    lnt.nodes.active = lo_tex
    lnt.links.new(lo_geom.outputs["Normal"], lo_madd.inputs[0])
    lnt.links.new(lo_madd.outputs["Vector"], lo_em.inputs["Color"])
    lnt.links.new(lo_em.outputs["Emission"], lo_out.inputs["Surface"])

    hi_obj.hide_render = True
    lo_obj.hide_render = False
    hi_obj.select_set(False)
    lo_obj.select_set(True)
    bpy.context.view_layer.objects.active = lo_obj
    bpy.ops.object.bake(type="EMIT")

    px_nlo = np.empty(TEX * TEX * 4, dtype=np.float32)
    lo_norm_img.pixels.foreach_get(px_nlo)
    px_nlo = px_nlo.reshape(TEX, TEX, 4)[::-1, :, :3]
    lo_valid = (np.linalg.norm(px_nlo, axis=-1) > 0.1) & valid_mask
    nlo_bl = px_nlo * 2.0 - 1.0
    nlo_gltf = np.stack([nlo_bl[..., 0], np.maximum(0.08, nlo_bl[..., 2]), -nlo_bl[..., 1]], axis=-1)
    nlo_gltf /= np.maximum(np.linalg.norm(nlo_gltf, axis=-1, keepdims=True), 1e-6)

    # Tangent basis matching our glTF tangents (`tan.w = -1`, B = cross(T, N))
    tx = 1.0 - nlo_gltf[..., 0] ** 2
    ty = -nlo_gltf[..., 0] * nlo_gltf[..., 1]
    tz = -nlo_gltf[..., 0] * nlo_gltf[..., 2]
    T_lo = np.stack([tx, ty, tz], axis=-1)
    T_lo /= np.maximum(np.linalg.norm(T_lo, axis=-1, keepdims=True), 1e-6)
    B_lo = np.cross(T_lo, nlo_gltf)

    dot_t = np.sum(nhi_gltf * T_lo, axis=-1)
    dot_b = np.sum(nhi_gltf * B_lo, axis=-1)
    dot_n = np.maximum(0.15, np.sum(nhi_gltf * nlo_gltf, axis=-1))
    ntan = np.stack([dot_t, dot_b, dot_n], axis=-1)
    ntan /= np.maximum(np.linalg.norm(ntan, axis=-1, keepdims=True), 1e-6)
    norm_u8 = np.clip(np.rint((ntan * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
    norm_u8 = fill_margin_rgb(norm_u8, lo_valid, np.array([128, 128, 255], dtype=np.uint8))
    normal_png = os.path.join(out_dir, f"{mid}-normal.png")
    write_png_rgb(normal_png, norm_u8)
    print(f"  [{mid}] Projected 4K Tangent Normal in {time.time() - t_n2:.2f}s")

    # ── Export LowPoly glTF Y-up geometry buffers ──
    lo_d = lo_obj.data
    n_lo_v = len(lo_d.vertices)
    n_lo_p = len(lo_d.polygons)
    co_lo = np.empty(n_lo_v * 3, dtype=np.float32)
    lo_d.vertices.foreach_get("co", co_lo)
    co_lo = co_lo.reshape(-1, 3)

    # Convert Blender (X, Y, Z) -> glTF Y-up (X, Z, -Y)
    px_g = co_lo[:, 0].copy()
    py_g = np.maximum(0.05, co_lo[:, 2])
    pz_g = -co_lo[:, 1]

    # Compute UVs BEFORE centering X/Z bbox so UV aligns 1:1 with baked 4K textures
    uv_g = np.column_stack([
        np.clip((px_g - xMin) / W, 0.0, 1.0),
        np.clip((pz_g - zMin) / D, 0.0, 1.0),
    ]).astype(np.float32)

    poly_vi = np.empty(n_lo_p * 3, dtype=np.int32)
    lo_d.polygons.foreach_get("vertices", poly_vi)
    tris_g = poly_vi.reshape(-1, 3)

    used_lo = np.unique(tris_g.ravel())
    cx_shift = float(0.5 * (px_g[used_lo].min() + px_g[used_lo].max()))
    cz_shift = float(0.5 * (pz_g[used_lo].min() + pz_g[used_lo].max()))
    cy_shift = float(py_g[used_lo].min()) - 0.05
    px_g -= cx_shift
    pz_g -= cz_shift
    py_g = np.maximum(0.05, py_g - cy_shift)

    # Area-weighted smooth vertex normals across whole mesh, clamping ny >= 0.08
    p0 = np.column_stack([px_g[tris_g[:, 0]], py_g[tris_g[:, 0]], pz_g[tris_g[:, 0]]])
    p1 = np.column_stack([px_g[tris_g[:, 1]], py_g[tris_g[:, 1]], pz_g[tris_g[:, 1]]])
    p2 = np.column_stack([px_g[tris_g[:, 2]], py_g[tris_g[:, 2]], pz_g[tris_g[:, 2]]])
    fn = np.cross(p1 - p0, p2 - p0)
    # Ensure upward orientation
    flip_tri = fn[:, 1] < 0
    if np.any(flip_tri):
        tris_g[flip_tri] = tris_g[flip_tri][:, [0, 2, 1]]
        fn[flip_tri] = -fn[flip_tri]

    vn = np.zeros((n_lo_v, 3), dtype=np.float32)
    np.add.at(vn[:, 0], tris_g[:, 0], fn[:, 0])
    np.add.at(vn[:, 1], tris_g[:, 0], fn[:, 1])
    np.add.at(vn[:, 2], tris_g[:, 0], fn[:, 2])
    np.add.at(vn[:, 0], tris_g[:, 1], fn[:, 0])
    np.add.at(vn[:, 1], tris_g[:, 1], fn[:, 1])
    np.add.at(vn[:, 2], tris_g[:, 1], fn[:, 2])
    np.add.at(vn[:, 0], tris_g[:, 2], fn[:, 0])
    np.add.at(vn[:, 1], tris_g[:, 2], fn[:, 1])
    np.add.at(vn[:, 2], tris_g[:, 2], fn[:, 2])
    vn[:, 1] = np.maximum(0.08, vn[:, 1])
    vn /= np.maximum(np.linalg.norm(vn, axis=-1, keepdims=True), 1e-6)

    # Split mountain-a along diagonal seam sharing exact vertices & normals
    if spec["nodeTree"]["mode"] == "split-mesh":
        cx_tri = ((px_g[tris_g[:, 0]] + cx_shift) + (px_g[tris_g[:, 1]] + cx_shift) + (px_g[tris_g[:, 2]] + cx_shift)) / 3.0
        cz_tri = ((pz_g[tris_g[:, 0]] + cz_shift) + (pz_g[tris_g[:, 1]] + cz_shift) + (pz_g[tris_g[:, 2]] + cz_shift)) / 3.0
        mask1 = (cz_tri - 0.14 * cx_tri + 90.0) >= 0.0
        buckets = [tris_g[~mask1], tris_g[mask1]]
    else:
        buckets = [tris_g]

    pos_all = np.column_stack([px_g, py_g, pz_g]).astype(np.float32)
    prim_meta = []
    for p_idx, b_tris in enumerate(buckets):
        u_verts, inv_idx = np.unique(b_tris.ravel(), return_inverse=True)
        loc_indices = inv_idx.astype(np.uint32)
        p_pos = pos_all[u_verts].astype(np.float32)
        p_nor = vn[u_verts].astype(np.float32)
        # Compute orthonormal tangent matching B = cross(T, N), w = -1
        nxv, nyv, nzv = p_nor[:, 0], p_nor[:, 1], p_nor[:, 2]
        t_xyz = np.column_stack([1.0 - nxv * nxv, -nxv * nyv, -nxv * nzv]).astype(np.float32)
        t_xyz /= np.maximum(np.linalg.norm(t_xyz, axis=-1, keepdims=True), 1e-6)
        p_tan = np.column_stack([t_xyz, np.full(len(u_verts), -1.0, dtype=np.float32)]).astype(np.float32)
        p_uv = uv_g[u_verts].astype(np.float32)

        prefix = os.path.join(out_dir, f"{mid}-prim{p_idx}")
        p_pos.tofile(prefix + ".pos.bin")
        p_nor.tofile(prefix + ".nor.bin")
        p_tan.tofile(prefix + ".tan.bin")
        p_uv.tofile(prefix + ".uv.bin")
        loc_indices.tofile(prefix + ".idx.bin")
        prim_meta.append({
            "vertexCount": int(len(u_verts)),
            "triCount": int(len(b_tris)),
            "min": [float(p_pos[:, 0].min()), float(p_pos[:, 1].min()), float(p_pos[:, 2].min())],
            "max": [float(p_pos[:, 0].max()), float(p_pos[:, 1].max()), float(p_pos[:, 2].max())],
            "prefix": prefix,
        })

    # Fast vectorized oblique raymarch preview using the actual 4K Cycles baked albedo
    preview_png = os.path.join(out_dir, f"{mid}-preview.png")
    render_preview_from_bake(spec, dem["height_m"], dem["field_sim"] > 0.0, alb_srgb, preview_png, size=640)

    out_meta = {
        "id": mid,
        "albedoPng": albedo_png,
        "normalPng": normal_png,
        "previewPng": preview_png,
        "primitives": prim_meta,
    }
    with open(os.path.join(out_dir, f"{mid}-meta.json"), "w", encoding="utf-8") as f:
        json.dump(out_meta, f, indent=2)
    print(f"  [{mid}] Finished in {time.time() - t0:.2f}s -> tris={[m['triCount'] for m in prim_meta]}")
    return out_meta


def render_preview_from_bake(
    spec: dict,
    height_m: np.ndarray,
    land_mask: np.ndarray,
    alb_srgb: np.ndarray,
    out_path: str,
    size: int = 640,
) -> None:
    b = spec["bounds"]
    xMin, xMax, zMin, zMax = float(b["xMin"]), float(b["xMax"]), float(b["zMin"]), float(b["zMax"])
    W, D = xMax - xMin, zMax - zMin
    target = np.array([0.0, float(spec["peakHeight"]) * 0.14, 0.0], dtype=np.float32)
    yaw = math.radians(float(spec.get("previewYaw", -18)))
    pitch = math.radians(float(spec.get("previewPitch", 28)))
    dist = max(W, D) * 1.18
    cam = np.array([
        target[0] + math.sin(yaw) * math.cos(pitch) * dist,
        target[1] + math.sin(pitch) * dist,
        target[2] + math.cos(yaw) * math.cos(pitch) * dist,
    ], dtype=np.float32)
    fwd = target - cam
    fwd /= np.linalg.norm(fwd)
    right = np.array([fwd[2], 0.0, -fwd[0]], dtype=np.float32)
    right = -right / np.linalg.norm(right)
    up = np.cross(right, fwd)
    fov = math.tan(0.5)

    xs_ndc = ((np.arange(size, dtype=np.float32) + 0.5) / size) * 2.0 - 1.0
    ys_ndc = 1.0 - ((np.arange(size, dtype=np.float32) + 0.5) / size) * 2.0
    sx, sy = np.meshgrid(xs_ndc, ys_ndc)
    dx = fwd[0] + (right[0] * sx + up[0] * sy) * fov
    dy = fwd[1] + (right[1] * sx + up[1] * sy) * fov
    dz = fwd[2] + (right[2] * sx + up[2] * sy) * fov
    dl = np.sqrt(dx * dx + dy * dy + dz * dz)
    dx /= dl
    dy /= dl
    dz /= dl

    img = np.full((size, size, 3), [25, 34, 45], dtype=np.uint8)
    hit = np.zeros((size, size), dtype=bool)
    t = np.full((size, size), dist * 0.25, dtype=np.float32)
    t_max = dist * 2.0
    while True:
        active = (~hit) & (t < t_max)
        if not np.any(active):
            break
        px = cam[0] + dx * t
        py = cam[1] + dy * t
        pz = cam[2] + dz * t
        active &= py >= -5.0
        if not np.any(active):
            break
        fx = ((px - xMin) / W) * SIM - 0.5
        fz = ((pz - zMin) / D) * SIM - 0.5
        in_box = active & (fx >= 0.0) & (fz >= 0.0) & (fx <= SIM - 1.0) & (fz <= SIM - 1.0)
        ix = np.clip(np.rint(fx).astype(np.int32), 0, SIM - 1)
        iz = np.clip(np.rint(fz).astype(np.int32), 0, SIM - 1)
        on_land = in_box & land_mask[iz, ix]
        h_val = sample_bilinear_vec(height_m, fx, fz)
        newly_hit = on_land & (py <= h_val)
        if np.any(newly_hit):
            ax = np.clip(np.rint(((px - xMin) / W) * (TEX - 1)).astype(np.int32), 0, TEX - 1)
            az = np.clip(np.rint(((pz - zMin) / D) * (TEX - 1)).astype(np.int32), 0, TEX - 1)
            img[newly_hit] = alb_srgb[az[newly_hit], ax[newly_hit]]
            hit |= newly_hit
        t += np.where(active, 10.0 + t * 0.0028, t_max)
    write_png_rgb(out_path, img)


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--spec-json", required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--only", default="")
    args = ap.parse_args(argv)

    os.makedirs(args.out_dir, exist_ok=True)
    with open(args.spec_json, "r", encoding="utf-8") as f:
        specs = json.load(f)
    if args.only:
        specs = [s for s in specs if s["id"] == args.only]
    if not specs:
        raise SystemExit(f"No specs matched --only={args.only}")
    for spec in specs:
        run_mountain(spec, args.out_dir)


if __name__ == "__main__":
    main()
