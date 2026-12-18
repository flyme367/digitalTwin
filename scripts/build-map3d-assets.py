#!/usr/bin/env python3
"""
Build real high-resolution 3D Map assets for all 37 unique Chinese regions in
`scripts/sync-shanhaibi-map3d.py`:
  1. Official GeoJSON sub-region boundaries (`backend\u200c/kits/map3d/geo/<adcode>.json`)
     from Alibaba DataV GeoAtlas (real province/city/district polygons, zero Voronoi).
  2. 4096x4096 orthophoto satellite albedo (`backend\u200c/kits/map3d/textures/<adcode>/albedo.webp`)
     stitched from native-zoom Esri World Imagery tiles with subtle DEM cavity AO + clarity.
  3. 2048x2048 tangent-space DEM normal map (`backend\u200c/kits/map3d/textures/<adcode>/normal.webp`)
     and 512x512 16-bit RG-encoded DEM heightmap (`dem.png`) from AWS Mapzen Terrarium DEM.

Usage:
  python3 scripts/build-map3d-assets.py                 # build all 37 regions
  python3 scripts/build-map3d-assets.py 650000 340000   # build specific adcodes
"""
from __future__ import annotations

import concurrent.futures
import ctypes
import http.client
import io
import json
import math
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from PIL import Image, ImageEnhance, ImageFilter

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = REPO_ROOT / "backend\u200c"
MAP3D_DIR = BACKEND_DIR / "kits" / "map3d"
GEO_DIR = MAP3D_DIR / "geo"
TEX_DIR = MAP3D_DIR / "textures"
TILE_CACHE_DIR = Path("/tmp/dt_map3d_tile_cache")

# Target local coordinate span (matches MAP3D_VIEWPORT_SCALE * ~4.4 in twinMap3dAuthoring.ts)
LOCAL_SPAN = 11.5
ALBEDO_SIZE = 4096
NORMAL_SIZE = 2048
DEM_SIZE = 512

EARTH_RADIUS_M = 6_378_137.0
ORIGIN_SHIFT_M = math.pi * EARTH_RADIUS_M

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
}

# Unique regions (adcode -> (region_key, needs_realistic_textures, default_scale_y))
REGIONS: dict[int, tuple[str, bool, float]] = {
    100000: ("中国", True, 2.0),
    110000: ("北京市", True, 8.0),
    120000: ("天津市", True, 8.0),
    130000: ("河北省", True, 8.0),
    140000: ("山西省", True, 8.0),
    150000: ("内蒙古自治区", True, 8.0),
    210000: ("辽宁省", True, 8.0),
    220000: ("吉林省", True, 8.0),
    230000: ("黑龙江省", True, 8.0),
    310000: ("上海市", True, 8.0),
    320000: ("江苏省", True, 8.0),
    330000: ("浙江省", True, 8.0),
    340000: ("安徽省", True, 8.0),
    350000: ("福建省", True, 8.0),
    360000: ("江西省", True, 8.0),
    370000: ("山东省", True, 8.0),
    410000: ("河南省", True, 8.0),
    420000: ("湖北省", True, 8.0),
    430000: ("湖南省", True, 8.0),
    440000: ("广东省", True, 8.0),
    450000: ("广西壮族自治区", True, 8.0),
    460000: ("海南省", True, 8.0),
    500000: ("重庆市", True, 8.0),
    510000: ("四川省", True, 8.0),
    520000: ("贵州省", True, 8.0),
    530000: ("云南省", True, 8.0),
    540000: ("西藏自治区", True, 8.0),
    610000: ("陕西省", True, 8.0),
    620000: ("甘肃省", True, 8.0),
    630000: ("青海省", True, 8.0),
    640000: ("宁夏回族自治区", True, 8.0),
    650000: ("新疆维吾尔自治区", True, 8.0),
    710000: ("台湾省", True, 8.0),
    810000: ("香港特别行政区", False, 1.0),
    820000: ("澳门特别行政区", False, 1.0),
    360483: ("庐山市", False, 1.0),
    360400: ("九江市", False, 1.0),
}

C_HELPER_SRC = r"""
#include <math.h>
#include <stdint.h>
#include <stdlib.h>

static inline float clampf(float v, float lo, float hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

static void box_blur_h(const float *src, float *dst, int w, int h, int r) {
    float inv = 1.0f / (float)(2 * r + 1);
    for (int y = 0; y < h; ++y) {
        const float *row = src + y * w;
        float *out = dst + y * w;
        float acc = 0.0f;
        for (int dx = -r; dx <= r; ++dx) {
            int sx = dx < 0 ? 0 : (dx >= w ? w - 1 : dx);
            acc += row[sx];
        }
        out[0] = acc * inv;
        for (int x = 1; x < w; ++x) {
            int rem = x - r - 1;
            int add = x + r;
            if (rem < 0) rem = 0;
            if (add >= w) add = w - 1;
            acc += row[add] - row[rem];
            out[x] = acc * inv;
        }
    }
}

static void box_blur_v(const float *src, float *dst, int w, int h, int r) {
    float inv = 1.0f / (float)(2 * r + 1);
    for (int x = 0; x < w; ++x) {
        float acc = 0.0f;
        for (int dy = -r; dy <= r; ++dy) {
            int sy = dy < 0 ? 0 : (dy >= h ? h - 1 : dy);
            acc += src[sy * w + x];
        }
        dst[x] = acc * inv;
        for (int y = 1; y < h; ++y) {
            int rem = y - r - 1;
            int add = y + r;
            if (rem < 0) rem = 0;
            if (add >= h) add = h - 1;
            acc += src[add * w + x] - src[rem * w + x];
            dst[y * w + x] = acc * inv;
        }
    }
}

static void approx_gaussian(const float *src, float *dst, float *tmp, int w, int h, int r) {
    box_blur_h(src, tmp, w, h, r);
    box_blur_v(tmp, dst, w, h, r);
    box_blur_h(dst, tmp, w, h, r);
    box_blur_v(tmp, dst, w, h, r);
}

/*
 * Decode AWS Terrarium RGB (w x h) to normalized height, bake:
 *  - dem_rgba (dem_w x dem_h): R=hi16, G=lo16, B=ao8, A=255
 *  - normal_rgb (w x h): tangent-space high-frequency + micro-ridge normal map
 *  - ao_full (w x h): subtle valley/ridge shading multiplier (0.72..1.12)
 */
void process_dem(
    const uint8_t *terrarium_rgb,
    int w,
    int h,
    float span_x_m,
    float span_y_m,
    float min_elev,
    float max_elev,
    float world_relief_m,
    float world_span_x,
    float world_span_z,
    int dem_w,
    int dem_h,
    uint8_t *dem_rgba,
    uint8_t *normal_rgb,
    uint8_t *ao_u8_out
) {
    int n = w * h;
    float *elev = (float *)malloc((size_t)n * sizeof(float));
    float *macro = (float *)malloc((size_t)n * sizeof(float));
    float *tmp = (float *)malloc((size_t)n * sizeof(float));
    if (!elev || !macro || !tmp) {
        free(elev); free(macro); free(tmp);
        return;
    }

    float range = max_elev - min_elev;
    if (range < 10.0f) range = 10.0f;
    float inv_range = 1.0f / range;

    for (int i = 0; i < n; ++i) {
        float r = (float)terrarium_rgb[i * 3 + 0];
        float g = (float)terrarium_rgb[i * 3 + 1];
        float b = (float)terrarium_rgb[i * 3 + 2];
        float m = (r * 256.0f + g + b / 256.0f) - 32768.0f;
        elev[i] = clampf((m - min_elev) * inv_range, 0.0f, 1.0f);
    }

    /* Macro low-pass matches ~160x160 terrain mesh so normal map adds sharp micro-ridges without double-tilting */
    int blur_r = w / 256;
    if (blur_r < 4) blur_r = 4;
    approx_gaussian(elev, macro, tmp, w, h, blur_r);

    /* Normal scaling in world units (Bevy tangent-space: +R = +u East, +G = +v South, +B = +Up) */
    float du_world = world_span_x / (float)w;
    float dv_world = world_span_z / (float)h;
    float detail_gain = 1.35f;

    /* Sun direction for subtle micro-hillshade / cavity AO baked into albedo (NW-W high sun matching Shanhaibi) */
    const float lx = -0.58f, ly = -0.48f, lz = 0.658f;

    for (int y = 0; y < h; ++y) {
        int ym = y > 0 ? y - 1 : 0;
        int yp = y + 1 < h ? y + 1 : h - 1;
        for (int x = 0; x < w; ++x) {
            int xm = x > 0 ? x - 1 : 0;
            int xp = x + 1 < w ? x + 1 : w - 1;
            int idx = y * w + x;

            /* Blend 100% high-freq detail + 40% macro slope so mountain silhouettes and gullies both read crisply */
            float h_xm = (elev[y * w + xm] - 0.60f * macro[y * w + xm]) * world_relief_m;
            float h_xp = (elev[y * w + xp] - 0.60f * macro[y * w + xp]) * world_relief_m;
            float h_ym = (elev[ym * w + x] - 0.60f * macro[ym * w + x]) * world_relief_m;
            float h_yp = (elev[yp * w + x] - 0.60f * macro[yp * w + x]) * world_relief_m;

            float dh_dx = ((h_xp - h_xm) / (2.0f * du_world)) * detail_gain;
            float dh_dy = ((h_yp - h_ym) / (2.0f * dv_world)) * detail_gain;

            float nx = -dh_dx;
            float ny = -dh_dy;
            float nz = 1.0f;
            float inv_len = 1.0f / sqrtf(nx * nx + ny * ny + nz * nz);
            nx *= inv_len;
            ny *= inv_len;
            nz *= inv_len;

            normal_rgb[idx * 3 + 0] = (uint8_t)clampf((nx * 0.5f + 0.5f) * 255.0f + 0.5f, 0.0f, 255.0f);
            normal_rgb[idx * 3 + 1] = (uint8_t)clampf((ny * 0.5f + 0.5f) * 255.0f + 0.5f, 0.0f, 255.0f);
            normal_rgb[idx * 3 + 2] = (uint8_t)clampf((nz * 0.5f + 0.5f) * 255.0f + 0.5f, 0.0f, 255.0f);

            /* Full-slope hillshade + cavity AO for crisp mountain ridge contrast */
            float fxm = elev[y * w + xm] * world_relief_m;
            float fxp = elev[y * w + xp] * world_relief_m;
            float fym = elev[ym * w + x] * world_relief_m;
            float fyp = elev[yp * w + x] * world_relief_m;
            float fdx = ((fxp - fxm) / (2.0f * du_world)) * 1.65f;
            float fdy = ((fyp - fym) / (2.0f * dv_world)) * 1.65f;
            float fl = 1.0f / sqrtf(fdx * fdx + fdy * fdy + 1.0f);
            float fnx = -fdx * fl, fny = -fdy * fl, fnz = fl;
            float ndotl = clampf(fnx * lx + fny * ly + fnz * lz, 0.0f, 1.0f);
            float cavity = clampf((elev[idx] - macro[idx]) * 4.5f, -0.20f, 0.14f);
            float shade = clampf(0.76f + 0.36f * ndotl + cavity, 0.56f, 1.12f);
            /* Encode shade [0.5..1.2] -> [0..255] */
            ao_u8_out[idx] = (uint8_t)clampf(((shade - 0.5f) / 0.7f) * 255.0f + 0.5f, 0.0f, 255.0f);
        }
    }

    /* Downsample normalized 16-bit DEM + AO into dem_w x dem_h RGBA */
    for (int dy = 0; dy < dem_h; ++dy) {
        float sy = ((float)dy + 0.5f) * ((float)h / (float)dem_h) - 0.5f;
        int y0 = (int)floorf(sy);
        float fy = sy - (float)y0;
        int y1 = y0 + 1;
        if (y0 < 0) y0 = 0;
        if (y1 >= h) y1 = h - 1;
        for (int dx = 0; dx < dem_w; ++dx) {
            float sx = ((float)dx + 0.5f) * ((float)w / (float)dem_w) - 0.5f;
            int x0 = (int)floorf(sx);
            float fx = sx - (float)x0;
            int x1 = x0 + 1;
            if (x0 < 0) x0 = 0;
            if (x1 >= w) x1 = w - 1;

            float h00 = elev[y0 * w + x0];
            float h10 = elev[y0 * w + x1];
            float h01 = elev[y1 * w + x0];
            float h11 = elev[y1 * w + x1];
            float hv = (h00 * (1.0f - fx) + h10 * fx) * (1.0f - fy)
                     + (h01 * (1.0f - fx) + h11 * fx) * fy;
            int h16 = (int)clampf(hv * 65535.0f + 0.5f, 0.0f, 65535.0f);
            uint8_t ao_b = ao_u8_out[y0 * w + x0];
            int out_i = (dy * dem_w + dx) * 4;
            dem_rgba[out_i + 0] = (uint8_t)((h16 >> 8) & 0xFF);
            dem_rgba[out_i + 1] = (uint8_t)(h16 & 0xFF);
            dem_rgba[out_i + 2] = ao_b;
            dem_rgba[out_i + 3] = 255;
        }
    }

    free(elev);
    free(macro);
    free(tmp);
}

void modulate_albedo_with_shade(
    uint8_t *albedo_rgb,
    int aw,
    int ah,
    const uint8_t *ao_u8,
    int sw,
    int sh
) {
    float sx_ratio = (float)sw / (float)aw;
    float sy_ratio = (float)sh / (float)ah;
    for (int y = 0; y < ah; ++y) {
        float sy = ((float)y + 0.5f) * sy_ratio - 0.5f;
        int y0 = (int)floorf(sy);
        float fy = sy - (float)y0;
        int y1 = y0 + 1;
        if (y0 < 0) y0 = 0;
        if (y1 >= sh) y1 = sh - 1;
        for (int x = 0; x < aw; ++x) {
            float sx = ((float)x + 0.5f) * sx_ratio - 0.5f;
            int x0 = (int)floorf(sx);
            float fx = sx - (float)x0;
            int x1 = x0 + 1;
            if (x0 < 0) x0 = 0;
            if (x1 >= sw) x1 = sw - 1;

            float a00 = (float)ao_u8[y0 * sw + x0];
            float a10 = (float)ao_u8[y0 * sw + x1];
            float a01 = (float)ao_u8[y1 * sw + x0];
            float a11 = (float)ao_u8[y1 * sw + x1];
            float av = (a00 * (1.0f - fx) + a10 * fx) * (1.0f - fy)
                     + (a01 * (1.0f - fx) + a11 * fx) * fy;
            float shade = 0.5f + (av / 255.0f) * 0.7f;
            /* Gentle 48% blend of DEM hillshade+cavity into satellite orthophoto so valleys have deep relief */
            float gain = 1.0f + (shade - 1.0f) * 0.58f;
            int idx = (y * aw + x) * 3;
            albedo_rgb[idx + 0] = (uint8_t)clampf((float)albedo_rgb[idx + 0] * gain, 0.0f, 255.0f);
            albedo_rgb[idx + 1] = (uint8_t)clampf((float)albedo_rgb[idx + 1] * gain, 0.0f, 255.0f);
            albedo_rgb[idx + 2] = (uint8_t)clampf((float)albedo_rgb[idx + 2] * gain, 0.0f, 255.0f);
        }
    }
}
"""


def compile_c_helper() -> ctypes.CDLL:
    so_path = TILE_CACHE_DIR / "map3d_dem_helper.so"
    src_path = TILE_CACHE_DIR / "map3d_dem_helper.c"
    TILE_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    need_build = True
    if so_path.exists() and src_path.exists() and src_path.read_text(encoding="utf-8") == C_HELPER_SRC:
        need_build = False
    if need_build:
        src_path.write_text(C_HELPER_SRC, encoding="utf-8")
        subprocess.run(
            ["cc", "-O3", "-shared", "-fPIC", "-lm", str(src_path), "-o", str(so_path)],
            check=True,
        )
    lib = ctypes.CDLL(str(so_path))
    lib.process_dem.argtypes = [
        ctypes.c_char_p, ctypes.c_int, ctypes.c_int,
        ctypes.c_float, ctypes.c_float, ctypes.c_float, ctypes.c_float,
        ctypes.c_float, ctypes.c_float, ctypes.c_float,
        ctypes.c_int, ctypes.c_int,
        ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p,
    ]
    lib.modulate_albedo_with_shade.argtypes = [
        ctypes.c_char_p, ctypes.c_int, ctypes.c_int,
        ctypes.c_char_p, ctypes.c_int, ctypes.c_int,
    ]
    return lib


def lonlat_to_mercator(lon: float, lat: float) -> tuple[float, float]:
    clamped_lat = max(-85.05112878, min(85.05112878, lat))
    mx = lon * ORIGIN_SHIFT_M / 180.0
    my = math.log(math.tan((90.0 + clamped_lat) * math.pi / 360.0)) * EARTH_RADIUS_M
    return mx, my


def mercator_to_tile_xy(mx: float, my: float, z: int) -> tuple[float, float]:
    n = 1 << z
    tx = (mx + ORIGIN_SHIFT_M) / (2.0 * ORIGIN_SHIFT_M) * n
    ty = (ORIGIN_SHIFT_M - my) / (2.0 * ORIGIN_SHIFT_M) * n
    return tx, ty


_TLS_CONNS = threading.local()


def _get_https_conn(host: str, timeout: int) -> http.client.HTTPSConnection:
    conns: dict[str, http.client.HTTPSConnection] = getattr(_TLS_CONNS, "conns", None)
    if conns is None:
        conns = {}
        _TLS_CONNS.conns = conns
    conn = conns.get(host)
    if conn is None:
        conn = http.client.HTTPSConnection(host, timeout=timeout)
        conns[host] = conn
    return conn


def _reset_https_conn(host: str) -> None:
    conns: dict[str, http.client.HTTPSConnection] | None = getattr(_TLS_CONNS, "conns", None)
    if conns and host in conns:
        try:
            conns[host].close()
        except Exception:  # noqa: BLE001
            pass
        del conns[host]


def fetch_cached(url: str, cache_path: Path, retries: int = 7, timeout: int = 25) -> bytes:
    if cache_path.exists() and cache_path.stat().st_size > 0:
        return cache_path.read_bytes()
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    parsed = urllib.parse.urlsplit(url)
    host = parsed.netloc
    path_q = parsed.path + (f"?{parsed.query}" if parsed.query else "")
    req_headers = {**HEADERS, "Connection": "keep-alive"}
    last_err: Exception | None = None
    for attempt in range(retries):
        try:
            if parsed.scheme == "https" and attempt < 3:
                conn = _get_https_conn(host, timeout)
                conn.request("GET", path_q, headers=req_headers)
                resp = conn.getresponse()
                data = resp.read()
                if resp.status == 404:
                    raise urllib.error.HTTPError(url, 404, "Not Found", resp.headers, None)
                if resp.status >= 300:
                    _reset_https_conn(host)
                    raise RuntimeError(f"HTTP {resp.status} for {url}")
            else:
                req = urllib.request.Request(url, headers=HEADERS)
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    data = resp.read()
            tmp = cache_path.with_suffix(cache_path.suffix + ".tmp")
            tmp.write_bytes(data)
            tmp.replace(cache_path)
            return data
        except urllib.error.HTTPError as err:
            if err.code == 404:
                raise
            _reset_https_conn(host)
            last_err = err
            time.sleep(0.5 * (attempt + 1))
        except Exception as err:  # noqa: BLE001
            _reset_https_conn(host)
            last_err = err
            time.sleep(0.5 * (attempt + 1))
    raise RuntimeError(f"Failed fetching {url}: {last_err}")


def fetch_datav_geojson(adcode: int) -> dict[str, Any]:
    for suffix in ("_full.json", ".json"):
        cache_p = TILE_CACHE_DIR / "geojson" / f"{adcode}{suffix}"
        url = f"https://geo.datav.aliyun.com/areas_v3/bound/{adcode}{suffix}"
        try:
            raw = fetch_cached(url, cache_p, retries=2, timeout=15)
            return json.loads(raw.decode("utf-8"))
        except Exception:  # noqa: BLE001
            if suffix == ".json":
                raise
    raise RuntimeError(f"Unable to fetch GeoJSON for {adcode}")


def rdp_simplify(pts: list[tuple[float, float]], eps: float) -> list[tuple[float, float]]:
    if len(pts) <= 3:
        return pts
    # Iterative stack-based RDP to avoid recursion limit on detailed coastline rings
    keep = [False] * len(pts)
    keep[0] = True
    keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        if b - a <= 1:
            continue
        x1, y1 = pts[a]
        x2, y2 = pts[b]
        dx = x2 - x1
        dy = y2 - y1
        denom = math.hypot(dx, dy)
        best_d = -1.0
        best_i = a
        for i in range(a + 1, b):
            px, py = pts[i]
            if denom < 1e-12:
                d = math.hypot(px - x1, py - y1)
            else:
                d = abs(dy * px - dx * py + x2 * y1 - y2 * x1) / denom
            if d > best_d:
                best_d = d
                best_i = i
        if best_d > eps:
            keep[best_i] = True
            stack.append((a, best_i))
            stack.append((best_i, b))
    return [pts[i] for i in range(len(pts)) if keep[i]]


def ring_area_abs(ring: list[tuple[float, float]]) -> float:
    if len(ring) < 3:
        return 0.0
    acc = 0.0
    n = len(ring)
    for i in range(n):
        x0, y0 = ring[i]
        x1, y1 = ring[(i + 1) % n]
        acc += x0 * y1 - x1 * y0
    return abs(acc) * 0.5


def extract_geojson_features(
    adcode: int, region_key: str, gj: dict[str, Any]
) -> tuple[list[dict[str, Any]], tuple[float, float, float, float], tuple[float, float, float, float]]:
    raw_features: list[tuple[str, list[list[tuple[float, float]]]]] = []
    for feat in gj.get("features", []):
        props = feat.get("properties") or {}
        name = str(props.get("name") or "").strip()
        if not name:
            # Skip unnamed ten-dash line / auxiliary geometry on China map
            continue
        geom = feat.get("geometry") or {}
        gtype = geom.get("type")
        coords = geom.get("coordinates") or []
        rings_ll: list[list[tuple[float, float]]] = []
        if gtype == "Polygon" and coords:
            outer = coords[0]
            pts = [(float(c[0]), float(c[1])) for c in outer if len(c) >= 2]
            if len(pts) >= 3:
                rings_ll.append(pts)
        elif gtype == "MultiPolygon":
            for poly in coords:
                if not poly or not poly[0]:
                    continue
                pts = [(float(c[0]), float(c[1])) for c in poly[0] if len(c) >= 2]
                if len(pts) >= 3:
                    rings_ll.append(pts)
        if rings_ll:
            raw_features.append((name, rings_ll))

    if not raw_features:
        raise RuntimeError(f"No valid polygon features in GeoJSON for {adcode}")

    # Compute exact Web Mercator & LonLat bounds
    min_lon = min_lat = min_mx = min_my = float("inf")
    max_lon = max_lat = max_mx = max_my = float("-inf")
    merc_features: list[tuple[str, list[list[tuple[float, float]]]]] = []
    for name, rings_ll in raw_features:
        m_rings: list[list[tuple[float, float]]] = []
        for ring in rings_ll:
            # For China map (100000), keep mainland + Hainan + Taiwan tight without stretching to 3°N
            m_ring: list[tuple[float, float]] = []
            for lon, lat in ring:
                mx, my = lonlat_to_mercator(lon, lat)
                m_ring.append((mx, my))
                if adcode == 100000 and lat < 17.5:
                    continue
                if lon < min_lon:
                    min_lon = lon
                if lon > max_lon:
                    max_lon = lon
                if lat < min_lat:
                    min_lat = lat
                if lat > max_lat:
                    max_lat = lat
                if mx < min_mx:
                    min_mx = mx
                if mx > max_mx:
                    max_mx = mx
                if my < min_my:
                    min_my = my
                if my > max_my:
                    max_my = my
            if len(m_ring) >= 3:
                m_rings.append(m_ring)
        merc_features.append((name, m_rings))

    # Add tiny 1.5% margin around Mercator bbox so border stroke & DEM never clip edge pixels
    pad_x = (max_mx - min_mx) * 0.015
    pad_y = (max_my - min_my) * 0.015
    min_mx -= pad_x
    max_mx += pad_x
    min_my -= pad_y
    max_my += pad_y

    span_mx = max(1.0, max_mx - min_mx)
    span_my = max(1.0, max_my - min_my)
    center_mx = (min_mx + max_mx) * 0.5
    center_my = (min_my + max_my) * 0.5
    scale = LOCAL_SPAN / max(span_mx, span_my)
    bbox_local_area = (span_mx * scale) * (span_my * scale)

    # Simplify rings cleanly in local space: 0.008m preserves sharp real mountain borders (~1.5px on 4K)
    rdp_eps = 0.0075 if adcode != 100000 else 0.0095
    min_island_area = bbox_local_area * 0.00018

    out_features: list[dict[str, Any]] = []
    for name, m_rings in merc_features:
        local_rings_with_area: list[tuple[float, list[list[float]]]] = []
        for m_ring in m_rings:
            # Skip tiny distant South China Sea reefs outside China mainland bbox
            if adcode == 100000 and all(my < min_my for _, my in m_ring):
                continue
            pts = [(-(mx - center_mx) * scale, -(my - center_my) * scale) for mx, my in m_ring]
            # Remove duplicate closing vertex before RDP
            if len(pts) > 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 1e-5:
                pts = pts[:-1]
            if len(pts) < 3:
                continue
            area = ring_area_abs(pts)
            # Split closed ring at farthest vertex from pts[0] so RDP preserves full closed silhouette
            far_i = max(range(1, len(pts)), key=lambda i: (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2)
            part1 = rdp_simplify(pts[: far_i + 1], rdp_eps)
            part2 = rdp_simplify(pts[far_i:] + [pts[0]], rdp_eps)
            simp = part1[:-1] + part2[:-1]
            # Deduplicate consecutive points
            cleaned: list[list[float]] = []
            for x, z in simp:
                rx = round(x, 4)
                rz = round(z, 4)
                if not cleaned or math.hypot(rx - cleaned[-1][0], rz - cleaned[-1][1]) > 1e-4:
                    cleaned.append([rx, rz])
            if len(cleaned) > 2 and math.hypot(cleaned[0][0] - cleaned[-1][0], cleaned[0][1] - cleaned[-1][1]) <= 1e-4:
                cleaned.pop()
            if len(cleaned) >= 3:
                local_rings_with_area.append((area, cleaned))

        if not local_rings_with_area:
            continue
        local_rings_with_area.sort(key=lambda item: item[0], reverse=True)
        # Always keep the primary ring plus significant islands/exclaves (up to 8 rings per city)
        kept = [local_rings_with_area[0][1]]
        for area, ring in local_rings_with_area[1:8]:
            if area >= min_island_area:
                kept.append(ring)
        out_features.append({"name": name, "polygons": kept})

    return out_features, (min_mx, min_my, max_mx, max_my), (min_lon, min_lat, max_lon, max_lat)


def choose_tile_zoom(
    bbox_merc: tuple[float, float, float, float],
    target_px: int,
    min_z: int,
    max_z: int,
    max_tiles: int,
) -> int:
    min_mx, min_my, max_mx, max_my = bbox_merc
    chosen = min_z
    for z in range(min_z, max_z + 1):
        tx0, ty0 = mercator_to_tile_xy(min_mx, max_my, z)
        tx1, ty1 = mercator_to_tile_xy(max_mx, min_my, z)
        ix0, ix1 = math.floor(tx0), math.floor(tx1)
        iy0, iy1 = math.floor(ty0), math.floor(ty1)
        nx = max(1, ix1 - ix0 + 1)
        ny = max(1, iy1 - iy0 + 1)
        if nx * ny > max_tiles:
            break
        chosen = z
        span_px = max((tx1 - tx0) * 256.0, (ty1 - ty0) * 256.0)
        if span_px >= target_px:
            break
    return chosen


def stitch_tiles(
    bbox_merc: tuple[float, float, float, float],
    z: int,
    out_size: int,
    source: str,
) -> Image.Image:
    min_mx, min_my, max_mx, max_my = bbox_merc
    n_tiles = 1 << z
    tx0, ty0 = mercator_to_tile_xy(min_mx, max_my, z)
    tx1, ty1 = mercator_to_tile_xy(max_mx, min_my, z)
    ix0 = max(0, min(n_tiles - 1, math.floor(tx0)))
    ix1 = max(0, min(n_tiles - 1, math.floor(tx1)))
    iy0 = max(0, min(n_tiles - 1, math.floor(ty0)))
    iy1 = max(0, min(n_tiles - 1, math.floor(ty1)))

    coords = [(x, y) for y in range(iy0, iy1 + 1) for x in range(ix0, ix1 + 1)]

    def download_one(xy: tuple[int, int]) -> tuple[int, int, bytes]:
        x, y = xy
        if source == "esri":
            url = f"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            cache_p = TILE_CACHE_DIR / "esri" / str(z) / str(x) / f"{y}.jpg"
        elif source == "terrarium":
            url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
            cache_p = TILE_CACHE_DIR / "terrarium" / str(z) / str(x) / f"{y}.png"
        else:
            raise ValueError(source)
        return x, y, fetch_cached(url, cache_p)

    mosaic_w = (ix1 - ix0 + 1) * 256
    mosaic_h = (iy1 - iy0 + 1) * 256
    mosaic = Image.new("RGB", (mosaic_w, mosaic_h))

    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        futs = [pool.submit(download_one, xy) for xy in coords]
        for fut in concurrent.futures.as_completed(futs):
            x, y, raw = fut.result()
            tile_img = Image.open(io.BytesIO(raw)).convert("RGB")
            mosaic.paste(tile_img, ((x - ix0) * 256, (y - iy0) * 256))

    crop_x0 = (tx0 - ix0) * 256.0
    crop_y0 = (ty0 - iy0) * 256.0
    crop_x1 = (tx1 - ix0) * 256.0
    crop_y1 = (ty1 - iy0) * 256.0
    cropped = mosaic.crop((
        max(0, int(round(crop_x0))),
        max(0, int(round(crop_y0))),
        min(mosaic_w, max(1, int(round(crop_x1)))),
        min(mosaic_h, max(1, int(round(crop_y1)))),
    ))
    resample = Image.Resampling.BILINEAR if source == "terrarium" else Image.Resampling.LANCZOS
    return cropped.resize((out_size, out_size), resample)


def estimate_elevation_percentiles(terrarium_img: Image.Image) -> tuple[float, float]:
    small = terrarium_img.resize((256, 256), Image.Resampling.BILINEAR)
    raw = small.tobytes()
    vals: list[float] = []
    for i in range(0, len(raw), 3):
        m = (raw[i] * 256.0 + raw[i + 1] + raw[i + 2] / 256.0) - 32768.0
        if -500.0 <= m <= 9000.0:
            vals.append(m)
    if not vals:
        return 0.0, 1000.0
    vals.sort()
    n = len(vals)
    lo = vals[int(n * 0.005)]
    hi = vals[min(n - 1, int(n * 0.997))]
    if hi - lo < 40.0:
        hi = lo + 40.0
    return float(lo), float(hi)


def build_region(adcode: int, lib: ctypes.CDLL, force: bool = False) -> None:
    region_key, needs_textures, default_scale_y = REGIONS[adcode]
    t0 = time.time()
    geo_path = GEO_DIR / f"{adcode}.json"
    tex_dir = TEX_DIR / str(adcode)
    albedo_path = tex_dir / "albedo.webp"
    normal_path = tex_dir / "normal.webp"
    dem_path = tex_dir / "dem.png"

    if (
        not force
        and geo_path.exists()
        and (not needs_textures or (albedo_path.exists() and normal_path.exists() and dem_path.exists()))
    ):
        print(f"[skip] {adcode} {region_key} already built")
        return

    gj = fetch_datav_geojson(adcode)
    features, bbox_merc, bbox_ll = extract_geojson_features(adcode, region_key, gj)
    min_mx, min_my, max_mx, max_my = bbox_merc
    span_mx = max(1.0, max_mx - min_mx)
    span_my = max(1.0, max_my - min_my)
    scale = LOCAL_SPAN / max(span_mx, span_my)
    half_lx = (span_mx * scale) * 0.5
    half_lz = (span_my * scale) * 0.5

    # Exact province-wide UV bounds mapping West(maxLx)->u=0, East(-half_lx)->u=1, North(-half_lz)->v=0, South(+half_lz)->v=1
    map_uv_bounds = [
        round(half_lx, 4),
        round(-half_lz, 4),
        round(-half_lx, 4),
        round(half_lz, 4),
        0.0,
        0.0,
        1.0,
        1.0,
    ]

    min_elev_m = 0.0
    max_elev_m = 500.0
    recommended_relief = 0.025

    if needs_textures:
        tex_dir.mkdir(parents=True, exist_ok=True)
        # 1. Stitch high-res AWS Terrarium DEM
        dem_z = choose_tile_zoom(bbox_merc, target_px=1800, min_z=6, max_z=11, max_tiles=225)
        terrarium_img = stitch_tiles(bbox_merc, dem_z, NORMAL_SIZE, source="terrarium")
        min_elev_m, max_elev_m = estimate_elevation_percentiles(terrarium_img)
        elev_span_m = max(40.0, max_elev_m - min_elev_m)

        # Calibrate physical 3D relief height in world meters to match Shanhaibi visual proportions:
        # High alpine provinces (Xinjiang/Tibet/Sichuan/Qinghai/Yunnan/China ~4500-6500m) -> ~0.68..0.82m world height
        # Mid mountain provinces (Anhui/Zhejiang/Hubei/Fujian/Shaanxi ~1500-3000m) -> ~0.34..0.55m world height
        # Flat plains/deltas (Shanghai/Tianjin/Jiangsu ~50-400m) -> ~0.10..0.18m world height
        world_relief_m = 0.09 + 0.74 * min(1.0, (elev_span_m / 4800.0) ** 0.72)
        recommended_relief = round(world_relief_m / max(1.0, default_scale_y), 5)

        terr_bytes = terrarium_img.tobytes()
        dem_rgba = ctypes.create_string_buffer(DEM_SIZE * DEM_SIZE * 4)
        normal_rgb = ctypes.create_string_buffer(NORMAL_SIZE * NORMAL_SIZE * 3)
        ao_u8 = ctypes.create_string_buffer(NORMAL_SIZE * NORMAL_SIZE)

        lib.process_dem(
            terr_bytes,
            NORMAL_SIZE,
            NORMAL_SIZE,
            float(span_mx),
            float(span_my),
            float(min_elev_m),
            float(max_elev_m),
            float(world_relief_m),
            float(half_lx * 2.0),
            float(half_lz * 2.0),
            DEM_SIZE,
            DEM_SIZE,
            dem_rgba,
            normal_rgb,
            ao_u8,
        )

        # Save 512x512 lossless 16-bit RG-encoded DEM PNG (no ICC profile, A=255)
        dem_img = Image.frombytes("RGBA", (DEM_SIZE, DEM_SIZE), dem_rgba.raw)
        dem_img.save(dem_path, format="PNG", optimize=True)

        # Save 2048x2048 tangent-space normal map WebP (balanced quality & fast browser decode)
        norm_img = Image.frombytes("RGB", (NORMAL_SIZE, NORMAL_SIZE), normal_rgb.raw)
        norm_img.save(normal_path, format="WEBP", quality=84, method=4)

        # 2. Stitch native 4K Esri World Imagery orthophoto
        sat_z = choose_tile_zoom(bbox_merc, target_px=3800, min_z=6, max_z=13, max_tiles=700)
        sat_img = stitch_tiles(bbox_merc, sat_z, ALBEDO_SIZE, source="esri")

        # Crisp micro-clarity + subtle Shanhaibi contrast/saturation grading + DEM valley AO/hillshade
        sat_img = sat_img.filter(ImageFilter.UnsharpMask(radius=1.1, percent=65, threshold=3))
        sat_img = ImageEnhance.Contrast(sat_img).enhance(1.07)
        sat_img = ImageEnhance.Color(sat_img).enhance(1.10)

        albedo_buf = ctypes.create_string_buffer(sat_img.tobytes(), ALBEDO_SIZE * ALBEDO_SIZE * 3)
        lib.modulate_albedo_with_shade(
            albedo_buf, ALBEDO_SIZE, ALBEDO_SIZE, ao_u8, NORMAL_SIZE, NORMAL_SIZE
        )
        final_albedo = Image.frombytes("RGB", (ALBEDO_SIZE, ALBEDO_SIZE), albedo_buf.raw)
        final_albedo.save(albedo_path, format="WEBP", quality=83, method=4)

        albedo_kb = albedo_path.stat().st_size // 1024
        normal_kb = normal_path.stat().st_size // 1024
        dem_kb = dem_path.stat().st_size // 1024
    else:
        albedo_kb = normal_kb = dem_kb = 0
        sat_z = dem_z = 0

    GEO_DIR.mkdir(parents=True, exist_ok=True)
    geo_payload: dict[str, Any] = {
        "adcode": adcode,
        "regionKey": region_key,
        "bboxLonLat": [round(v, 6) for v in bbox_ll],
        "bboxMercator": [round(v, 2) for v in bbox_merc],
        "localBounds": [round(-half_lx, 4), round(-half_lz, 4), round(half_lx, 4), round(half_lz, 4)],
        "mapUvBounds": map_uv_bounds,
        "minElevM": round(min_elev_m, 1),
        "maxElevM": round(max_elev_m, 1),
        "recommendedRelief": recommended_relief,
        "features": features,
    }
    if needs_textures:
        geo_payload["albedoTextureUrl"] = f"/kits/map3d/textures/{adcode}/albedo.webp"
        geo_payload["normalTextureUrl"] = f"/kits/map3d/textures/{adcode}/normal.webp"
        geo_payload["demTextureUrl"] = f"/kits/map3d/textures/{adcode}/dem.png"

    geo_path.write_text(
        json.dumps(geo_payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    total_pts = sum(len(r) for f in features for r in f["polygons"])
    dt = time.time() - t0
    print(
        f"[ok] {adcode} {region_key}: feats={len(features)} pts={total_pts} "
        f"elev=[{min_elev_m:.0f},{max_elev_m:.0f}]m relief={recommended_relief} "
        f"sat_z={sat_z} dem_z={dem_z} albedo={albedo_kb}KB normal={normal_kb}KB dem={dem_kb}KB ({dt:.1f}s)"
    )


def main() -> None:
    force = "--force" in sys.argv
    args = [a for a in sys.argv[1:] if a != "--force"]
    targets = [int(a) for a in args] if args else list(REGIONS.keys())
    lib = compile_c_helper()
    for code in targets:
        if code not in REGIONS:
            print(f"[warn] unknown adcode {code}", file=sys.stderr)
            continue
        build_region(code, lib, force=force)


if __name__ == "__main__":
    main()
