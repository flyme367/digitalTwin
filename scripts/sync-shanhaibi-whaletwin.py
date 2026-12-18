#!/usr/bin/env python3
"""
Sync ShanHaiBi v4.7.14 `3D > 鲸孪生` official preview thumbnails and 3D scene assets
into `backend\u200c/kits/whaletwin/{thumbs,assets}/`:
  1. All 15 official `鲸孪生` card thumbnails (`482x300` WebP) from `static.shanhaibi.com`.
  2. Official unencrypted GLB models, vegetation 5-tuple matrix JSONs, and `.di` textures
     from the `鲸孪生` template packages (`3D GIS底座`, `写实风3D地图`, `科技风3D地图`,
     `建筑底座场景A（性能优先）`, `建筑底座场景B(视觉优先)`).
  3. Real stitched ArcGIS World Imagery aerial orthophoto around `[120.0, 30.28]` for `3D GIS底座`,
     plus clean multi-material binary glTF 2.0 (`.glb`) architectural models matching the exact
     coordinates and footprints of `建筑底座场景A（性能优先）` and `建筑底座场景B(视觉优先)`.
"""
from __future__ import annotations

import concurrent.futures
import io
import json
import math
import struct
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = REPO_ROOT / "backend\u200c"
WHALETWIN_DIR = BACKEND_DIR / "kits" / "whaletwin"
THUMBS_DIR = WHALETWIN_DIR / "thumbs"
ASSETS_DIR = WHALETWIN_DIR / "assets"

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
    "Referer": "https://workspace.shanhaibi.com/",
}

# Official 15 `3D > 鲸孪生` presets from ShanHaiBi `/widget/all-templates`
WHALETWIN_THUMB_ITEMS: list[tuple[str, str, str]] = [
    ("3d-whaletwin", "3D空场景", "https://static.shanhaibi.com/client/widget-template/hA8annyhd6qq1idifixw1Avopl5egme1.jpg"),
    ("3d-whaletwin-gis", "3D GIS底座", "https://static.shanhaibi.com/client/widget-template/j7okivanfiys6dsbcy3uyjcev9ddzay7.jpg"),
    ("3d-whaletwin-realistic-map", "写实风3D地图", "https://static.shanhaibi.com/client/widget-template/jkcAnkofqwgjtseoayfovzbkqikxhbak.jpg"),
    ("3d-whaletwin-tech-map", "科技风3D地图", "https://static.shanhaibi.com/client/widget-template/1relq6fxd4ywhm9t8jfd0amcq0oanrg0.jpg"),
    ("3d-whaletwin-building-a", "建筑底座场景A（性能优先）", "https://static.shanhaibi.com/client/widget-template/w2warb0bln5ab7sritjAtdeyh6llad9m.jpg"),
    ("3d-whaletwin-building-b", "建筑底座场景B(视觉优先)", "https://static.shanhaibi.com/client/widget-template/ofho5cv2nowxapogp8xms3rb8c5mAqlf.jpg"),
    ("3d-whaletwin-product", "产品展示3D场景", "https://static.shanhaibi.com/client/widget-template/qcgjmqvArhrcovjrli0vrwlb9dcua6ca.jpg"),
    ("3d-whaletwin-pipeline", "管道3D场景", "https://static.shanhaibi.com/client/widget-template/qhxjxdtbwrkvhyuebiisabyes2tbjlbc.jpg"),
    ("3d-whaletwin-city", "科技风3D城市", "https://static.shanhaibi.com/client/widget-template/ejAskipzqo5yaair6y5zfuxpgk9num8p.jpg"),
    ("3d-whaletwin-product-demo", "产品展示示例", "https://static.shanhaibi.com/client/widget-template/vilo4njdamhsmacxvzzsinaho0lzwl0w.jpg"),
    ("3d-whaletwin-cesium", "Cesium集成开发", "https://static.shanhaibi.com/client/widget-template/1kibt3je8wytsthp9urinire3k6njhlq.jpg"),
    ("3d-whaletwin-oblique", "倾斜摄影3D场景", "https://static.shanhaibi.com/client/widget-template/y4mtksmykkewiyjfwte4gh1uqls6hai1.jpg"),
    ("3d-whaletwin-reservoir", "水库河道倾斜摄影", "https://static.shanhaibi.com/client/widget-template/gwAitfe1djr9sqjoa5wxvneuxkeypizz.jpg"),
    ("3d-whaletwin-undersea", "海底3D场景", "https://static.shanhaibi.com/client/widget-template/tjztlxrzyakr7xpoid0trk0vrn2uak4l.jpg"),
    ("3d-whaletwin-pointcloud", "点云3D场景", "https://static.shanhaibi.com/client/widget-template/zabi7b0vc4n1f1kpdf8waq4vm4ycue8u.jpg"),
]

PACKAGE_URLS = {
    "realistic_map": "https://static.shanhaibi.com/client/widget-template/ywyc1i0vymgpsmuofyjuzwtggpvay9r0.zip",
    "tech_map": "https://static.shanhaibi.com/client/widget-template/fr9vrnlawsgtpi8mrsie2h00pjhj5dau.zip",
    "building_a": "https://static.shanhaibi.com/client/widget-template/9iijmyhhsAg2t3qxmcxzhy4tvzjtnfgr.zip",
    "building_b": "https://static.shanhaibi.com/client/widget-template/f3v5lowtsjts093j0qbf8ou3mnlyebdv.zip",
}


class HttpRangeFile(io.RawIOBase):
    def __init__(self, url: str, size: int) -> None:
        self.url = url
        self.size = size
        self.pos = 0

    def seekable(self) -> bool:
        return True

    def readable(self) -> bool:
        return True

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        if whence == io.SEEK_SET:
            self.pos = offset
        elif whence == io.SEEK_CUR:
            self.pos += offset
        elif whence == io.SEEK_END:
            self.pos = self.size + offset
        return self.pos

    def tell(self) -> int:
        return self.pos

    def readinto(self, b: bytearray | memoryview) -> int:
        if self.pos >= self.size or len(b) == 0:
            return 0
        end = min(self.size - 1, self.pos + len(b) - 1)
        req = urllib.request.Request(
            self.url,
            headers={**HEADERS, "Range": f"bytes={self.pos}-{end}"},
        )
        data = urllib.request.urlopen(req, timeout=30).read()
        n = len(data)
        b[:n] = data
        self.pos += n
        return n


def open_remote_zip(url: str) -> zipfile.ZipFile:
    req = urllib.request.Request(url, method="HEAD", headers=HEADERS)
    size = int(urllib.request.urlopen(req, timeout=15).headers["Content-Length"])
    return zipfile.ZipFile(io.BufferedReader(HttpRangeFile(url, size), buffer_size=131072))


def sync_thumbnails() -> None:
    THUMBS_DIR.mkdir(parents=True, exist_ok=True)

    def fetch_one(item: tuple[str, str, str]) -> str:
        preset_id, label, url = item
        out_path = THUMBS_DIR / f"{preset_id}.webp"
        req = urllib.request.Request(url, headers=HEADERS)
        raw = urllib.request.urlopen(req, timeout=20).read()
        img = Image.open(io.BytesIO(raw)).convert("RGB")
        img.save(out_path, format="WEBP", quality=92, method=6)
        return f"{preset_id}.webp ({img.width}x{img.height}, {label})"

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        for msg in pool.map(fetch_one, WHALETWIN_THUMB_ITEMS):
            print("  [thumb]", msg)


def sync_package_assets() -> None:
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Tech 3D Map (`科技风3D地图`) assets
    print("Syncing 科技风3D地图 unencrypted assets...")
    with open_remote_zip(PACKAGE_URLS["tech_map"]) as zf:
        for zip_member, out_name in [
            ("resources/b0409acf6139ee108e13ee66d8d74ae0/resources/拾取坐标11.glb", "map-tech-pin-11.glb"),
            ("resources/b0409acf6139ee108e13ee66d8d74ae0/resources/拾取坐标12.glb", "map-tech-pin-12.glb"),
            ("resources/基础标记组-v1/resources/mark.glb", "mark-base-v1.glb"),
        ]:
            (ASSETS_DIR / out_name).write_bytes(zf.read(zip_member))
            print(f"  [glb] {out_name}")

        (ASSETS_DIR / "map-tech-hud.webm").write_bytes(zf.read("resources/1(1).w.dv"))
        print("  [webm] map-tech-hud.webm")

        # Build mip-energy-preserving 512x512 lossless `map-tech-grid.webp`:
        # `地面网格.p.di` has a 1-texel line `(47,52,61)` on `(16,22,32)` that gets diluted 16:1 at 40x40 tiling (Mip 4);
        # adding a soft 2-texel Gaussian shoulder preserves continuous 1px screen-space perspective grid lines.
        grid_img = Image.open(io.BytesIO(zf.read("resources/地面网格.p.di"))).convert("RGBA")
        if grid_img.size != (512, 512):
            grid_img = grid_img.resize((512, 512), Image.Resampling.LANCZOS)
        gw, gh = grid_img.size
        g_src = grid_img.load()
        grid_out = grid_img.copy()
        g_dst = grid_out.load()
        base_px = g_src[gw // 2, gh // 2]
        line_xs = [x for x in range(gw) if g_src[x, gh // 2][2] > base_px[2] + 8]
        line_ys = [y for y in range(gh) if g_src[gw // 2, y][2] > base_px[2] + 8]
        for lx in line_xs:
            for y in range(gh):
                c = g_src[lx, y]
                g_dst[lx, y] = (min(255, int(c[0] * 1.35)), min(255, int(c[1] * 1.38)), min(255, int(c[2] * 1.45)), 255)
                for off, wgt in [(-2, 0.28), (-1, 0.62), (1, 0.62), (2, 0.28)]:
                    nx = (lx + off) % gw
                    cur = g_dst[nx, y]
                    nr = max(cur[0], int(round(base_px[0] + (64 - base_px[0]) * wgt)))
                    ng = max(cur[1], int(round(base_px[1] + (74 - base_px[1]) * wgt)))
                    nb = max(cur[2], int(round(base_px[2] + (92 - base_px[2]) * wgt)))
                    g_dst[nx, y] = (nr, ng, nb, 255)
        for ly in line_ys:
            for x in range(gw):
                c = g_dst[x, ly]
                orig = g_src[x, ly]
                g_dst[x, ly] = (
                    max(c[0], min(255, int(orig[0] * 1.35))),
                    max(c[1], min(255, int(orig[1] * 1.38))),
                    max(c[2], min(255, int(orig[2] * 1.45))),
                    255,
                )
                for off, wgt in [(-2, 0.28), (-1, 0.62), (1, 0.62), (2, 0.28)]:
                    ny = (ly + off) % gh
                    cur = g_dst[x, ny]
                    nr = max(cur[0], int(round(base_px[0] + (64 - base_px[0]) * wgt)))
                    ng = max(cur[1], int(round(base_px[1] + (74 - base_px[1]) * wgt)))
                    nb = max(cur[2], int(round(base_px[2] + (92 - base_px[2]) * wgt)))
                    g_dst[x, ny] = (nr, ng, nb, 255)
        grid_out.save(ASSETS_DIR / "map-tech-grid.webp", format="WEBP", lossless=True, method=6)
        print(f"  [tex] map-tech-grid.webp ({grid_out.width}x{grid_out.height}, mip-preserved lossless)")

        # Bake Shanhaibi's `material-alpha: 0.7` premultiplied edge spotlight depth into opaque 512x512
        # `map-tech-surface.webp` so internal extruded city walls stay occluded with zero depth bleed.
        surf_img = Image.open(io.BytesIO(zf.read("resources/表面贴图.di"))).convert("RGBA")
        surf_img = surf_img.resize((512, 512), Image.Resampling.BICUBIC)
        s_raw = bytearray(surf_img.tobytes())
        for y in range(512):
            dy = (y - 255.5) / 255.5
            for x in range(512):
                dx = (x - 255.5) / 255.5
                r_norm = min(1.0, (dx * dx + dy * dy) ** 0.5)
                # Center boost (1.04) tapering smoothly to 0.66 at province periphery (`alpha: 0.7` spotlight)
                atten = 1.04 - 0.38 * (r_norm ** 1.35)
                idx = (y * 512 + x) * 4
                s_raw[idx] = max(0, min(255, int(round(s_raw[idx] * atten * 1.05))))
                s_raw[idx + 1] = max(0, min(255, int(round(s_raw[idx + 1] * atten * 1.04))))
                s_raw[idx + 2] = max(0, min(255, int(round(s_raw[idx + 2] * atten * 0.96))))
                s_raw[idx + 3] = 255
        surf_final = Image.frombytes("RGBA", (512, 512), bytes(s_raw))
        surf_final.save(ASSETS_DIR / "map-tech-surface.webp", format="WEBP", lossless=True, method=6)
        print(f"  [tex] map-tech-surface.webp ({surf_final.width}x{surf_final.height}, spotlight lossless)")

        # Compact 256x256 power-of-two lossless normal map tiled 3x3 on GPU via `normalUvScale: [3, 3]`
        # (~65 KB vs 810 KB pre-tiled 1024x1024, reducing download & VRAM by >90%).
        norm_src = Image.open(io.BytesIO(zf.read("resources/表面法线贴图.di"))).convert("RGBA")
        norm_pot = norm_src.resize((256, 256), Image.Resampling.BICUBIC)
        raw_norm = bytearray(norm_pot.tobytes())
        for i in range(0, len(raw_norm), 4):
            nx = raw_norm[i] / 255.0 * 2.0 - 1.0
            ny = raw_norm[i + 1] / 255.0 * 2.0 - 1.0
            nz = max(0.05, raw_norm[i + 2] / 255.0 * 2.0 - 1.0)
            inv = 1.0 / ((nx * nx + ny * ny + nz * nz) ** 0.5)
            raw_norm[i] = max(0, min(255, int(round((nx * inv * 0.5 + 0.5) * 255.0))))
            raw_norm[i + 1] = max(0, min(255, int(round((ny * inv * 0.5 + 0.5) * 255.0))))
            raw_norm[i + 2] = max(0, min(255, int(round((nz * inv * 0.5 + 0.5) * 255.0))))
            raw_norm[i + 3] = 255
        norm_final = Image.frombytes("RGBA", (256, 256), bytes(raw_norm))
        norm_final.save(ASSETS_DIR / "map-tech-normal.webp", format="WEBP", lossless=True, method=6)
        print(f"  [tex] map-tech-normal.webp ({norm_final.width}x{norm_final.height}, compact 256 lossless)")

        rings_img = Image.open(
            io.BytesIO(zf.read("resources/科技实风通用地面.p_1699578634476.di"))
        ).convert("RGBA")
        rings_img = rings_img.resize((1024, 1024), Image.Resampling.LANCZOS)
        rings_img.save(ASSETS_DIR / "map-tech-rings.webp", format="WEBP", quality=95, method=6)
        print(f"  [tex] map-tech-rings.webp ({rings_img.width}x{rings_img.height})")

    # 2. Building Base A (`建筑底座场景A（性能优先）`) assets
    print("Syncing 建筑底座场景A（性能优先） unencrypted assets...")
    with open_remote_zip(PACKAGE_URLS["building_a"]) as zf:
        (ASSETS_DIR / "tree-aerial-v7.glb").write_bytes(zf.read("resources/library-model/鸟瞰树-v7.glb"))
        (ASSETS_DIR / "building-a-trees.json").write_bytes(
            zf.read("resources/thinInstanceData/pqp5gez2vdxg-4dpr1sm1uzoy-鸟瞰树-Matrix-1706-843.json")
        )
        print("  [glb+json] tree-aerial-v7.glb + building-a-trees.json")

    # 3. Building Base B (`建筑底座场景B(视觉优先)`) assets
    print("Syncing 建筑底座场景B(视觉优先) unencrypted assets...")
    with open_remote_zip(PACKAGE_URLS["building_b"]) as zf:
        (ASSETS_DIR / "tree-aerial-v8.glb").write_bytes(zf.read("resources/library-model/鸟瞰树-v8.glb"))
        (ASSETS_DIR / "park-bench-large-v1.glb").write_bytes(zf.read("resources/library-model/公园椅（大）-v1.glb"))
        (ASSETS_DIR / "building-b-trees.json").write_bytes(
            zf.read("resources/thinInstanceData/pqp5gez2vdxg-hx2hsy4lam1a-鸟瞰树-Matrix-1706-843.json")
        )
        print("  [glb+json] tree-aerial-v8.glb + park-bench-large-v1.glb + building-b-trees.json")


def build_realistic_map_radar_ground() -> None:
    """Syncs official `写实风通用地面.p_1699530097235.di` (2048x2048 RGBA WebP) and `1(1).w.dv` HUD video from `realistic_map` package."""
    print("Syncing 写实风3D地图 unencrypted ground & HUD ring assets...")
    with open_remote_zip(PACKAGE_URLS["realistic_map"]) as zf:
        dv_bytes = zf.read("resources/1(1).w.dv")
        out_webm = ASSETS_DIR / "map-realistic-hud.webm"
        out_webm.write_bytes(dv_bytes)
        print(f"  [vid] {out_webm.name} ({len(dv_bytes)} bytes)")

        di_bytes = zf.read("resources/写实风通用地面.p_1699530097235.di")
        Image.MAX_IMAGE_PIXELS = None
        img = Image.open(io.BytesIO(di_bytes)).convert("RGBA").resize(
            (2048, 2048), Image.Resampling.LANCZOS
        )
        out = ASSETS_DIR / "map-realistic-ground.webp"
        img.save(out, format="WEBP", quality=90, method=6)
        print(f"  [tex] {out.name} ({img.width}x{img.height})")


def stitch_gis_base_arcgis_imagery() -> None:
    """Stitches an 8x8 grid (2048x2048) of real ArcGIS World Imagery tiles around [120.0, 30.28] (Hangzhou)."""
    out = ASSETS_DIR / "gis-base-arcgis-120-30.webp"
    zoom = 15
    lon, lat = 120.005, 30.282
    n = 1 << zoom
    xtile_center = int((lon + 180.0) / 360.0 * n)
    lat_rad = math.radians(lat)
    ytile_center = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)

    grid = 8
    half = grid // 2
    canvas = Image.new("RGB", (grid * 256, grid * 256), (62, 76, 58))

    coords = [
        (dx, dy, xtile_center - half + dx, ytile_center - half + dy)
        for dy in range(grid)
        for dx in range(grid)
    ]

    def fetch_tile(item: tuple[int, int, int, int]) -> tuple[int, int, Image.Image | None]:
        dx, dy, tx, ty = item
        url = f"https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{zoom}/{ty}/{tx}"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": HEADERS["User-Agent"]})
            raw = urllib.request.urlopen(req, timeout=15).read()
            return dx, dy, Image.open(io.BytesIO(raw)).convert("RGB")
        except Exception:
            return dx, dy, None

    ok_tiles = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        for dx, dy, tile_img in pool.map(fetch_tile, coords):
            if tile_img is not None:
                canvas.paste(tile_img, (dx * 256, dy * 256))
                ok_tiles += 1

    canvas.save(out, format="WEBP", quality=88, method=6)
    print(f"  [gis] {out.name} ({canvas.width}x{canvas.height}, tiles={ok_tiles}/{len(coords)})")


# ------------------------------------------------------------------------------
# Minimal deterministic multi-material glTF 2.0 (.glb) architectural mesh builder
# ------------------------------------------------------------------------------
class GlbBuilder:
    def __init__(self) -> None:
        self.materials: list[dict[str, Any]] = []
        self.prim_data: list[tuple[int, list[float], list[float], list[int]]] = []

    def add_material(
        self,
        name: str,
        rgba: tuple[float, float, float, float],
        roughness: float = 0.65,
        metallic: float = 0.05,
        emissive: tuple[float, float, float] | None = None,
    ) -> int:
        idx = len(self.materials)
        mat: dict[str, Any] = {
            "name": name,
            "pbrMetallicRoughness": {
                "baseColorFactor": [round(c, 4) for c in rgba],
                "roughnessFactor": round(roughness, 4),
                "metallicFactor": round(metallic, 4),
            },
            "doubleSided": False,
        }
        if rgba[3] < 0.999:
            mat["alphaMode"] = "BLEND"
        if emissive is not None:
            mat["emissiveFactor"] = [round(c, 4) for c in emissive]
        self.materials.append(mat)
        self.prim_data.append((idx, [], [], []))
        return idx

    def add_box(
        self,
        mat_idx: int,
        cx: float,
        cy: float,
        cz: float,
        sx: float,
        sy: float,
        sz: float,
    ) -> None:
        hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
        faces = [
            # +Y top
            ((0.0, 1.0, 0.0), [(-hx, hy, -hz), (-hx, hy, hz), (hx, hy, hz), (hx, hy, -hz)]),
            # -Y bottom
            ((0.0, -1.0, 0.0), [(-hx, -hy, hz), (-hx, -hy, -hz), (hx, -hy, -hz), (hx, -hy, hz)]),
            # +Z front
            ((0.0, 0.0, 1.0), [(-hx, -hy, hz), (hx, -hy, hz), (hx, hy, hz), (-hx, hy, hz)]),
            # -Z back
            ((0.0, 0.0, -1.0), [(hx, -hy, -hz), (-hx, -hy, -hz), (-hx, hy, -hz), (hx, hy, -hz)]),
            # +X right
            ((1.0, 0.0, 0.0), [(hx, -hy, hz), (hx, -hy, -hz), (hx, hy, -hz), (hx, hy, hz)]),
            # -X left
            ((-1.0, 0.0, 0.0), [(-hx, -hy, -hz), (-hx, -hy, hz), (-hx, hy, hz), (-hx, hy, -hz)]),
        ]
        _, pos, nrm, ind = self.prim_data[mat_idx]
        for (nx, ny, nz), verts in faces:
            base = len(pos) // 3
            for vx, vy, vz in verts:
                pos.extend((cx + vx, cy + vy, cz + vz))
                nrm.extend((nx, ny, nz))
            ind.extend((base, base + 1, base + 2, base, base + 2, base + 3))

    def add_cylinder_y(
        self,
        mat_idx: int,
        cx: float,
        y0: float,
        cz: float,
        r_bottom: float,
        r_top: float,
        height: float,
        segments: int = 12,
    ) -> None:
        _, pos, nrm, ind = self.prim_data[mat_idx]
        y1 = y0 + height
        for i in range(segments):
            a0 = (i / segments) * math.tau
            a1 = ((i + 1) / segments) * math.tau
            c0, s0 = math.cos(a0), math.sin(a0)
            c1, s1 = math.cos(a1), math.sin(a1)
            base = len(pos) // 3
            pos.extend((
                cx + r_bottom * c0, y0, cz + r_bottom * s0,
                cx + r_bottom * c1, y0, cz + r_bottom * s1,
                cx + r_top * c1, y1, cz + r_top * s1,
                cx + r_top * c0, y1, cz + r_top * s0,
            ))
            nrm.extend((c0, 0.2, s0, c1, 0.2, s1, c1, 0.2, s1, c0, 0.2, s0))
            ind.extend((base, base + 2, base + 1, base, base + 3, base + 2))
        # Top cap
        if r_top > 1e-3:
            center_idx = len(pos) // 3
            pos.extend((cx, y1, cz))
            nrm.extend((0.0, 1.0, 0.0))
            for i in range(segments):
                a = (i / segments) * math.tau
                pos.extend((cx + r_top * math.cos(a), y1, cz + r_top * math.sin(a)))
                nrm.extend((0.0, 1.0, 0.0))
            for i in range(segments):
                ind.extend((center_idx, center_idx + 1 + ((i + 1) % segments), center_idx + 1 + i))

    def write_glb(self, path: Path, mesh_name: str) -> None:
        bin_buf = bytearray()
        buffer_views: list[dict[str, Any]] = []
        accessors: list[dict[str, Any]] = []
        primitives: list[dict[str, Any]] = []

        def pad4() -> None:
            while len(bin_buf) % 4 != 0:
                bin_buf.append(0)

        for mat_idx, pos, nrm, ind in self.prim_data:
            if not ind:
                continue
            vcount = len(pos) // 3
            xs = pos[0::3]
            ys = pos[1::3]
            zs = pos[2::3]

            pad4()
            pos_off = len(bin_buf)
            bin_buf.extend(struct.pack(f"<{len(pos)}f", *pos))
            pos_bv = len(buffer_views)
            buffer_views.append({"buffer": 0, "byteOffset": pos_off, "byteLength": len(pos) * 4, "target": 34962})
            pos_acc = len(accessors)
            accessors.append({
                "bufferView": pos_bv,
                "componentType": 5126,
                "count": vcount,
                "type": "VEC3",
                "min": [min(xs), min(ys), min(zs)],
                "max": [max(xs), max(ys), max(zs)],
            })

            pad4()
            nrm_off = len(bin_buf)
            bin_buf.extend(struct.pack(f"<{len(nrm)}f", *nrm))
            nrm_bv = len(buffer_views)
            buffer_views.append({"buffer": 0, "byteOffset": nrm_off, "byteLength": len(nrm) * 4, "target": 34962})
            nrm_acc = len(accessors)
            accessors.append({
                "bufferView": nrm_bv,
                "componentType": 5126,
                "count": vcount,
                "type": "VEC3",
            })

            pad4()
            ind_off = len(bin_buf)
            bin_buf.extend(struct.pack(f"<{len(ind)}I", *ind))
            ind_bv = len(buffer_views)
            buffer_views.append({"buffer": 0, "byteOffset": ind_off, "byteLength": len(ind) * 4, "target": 34963})
            ind_acc = len(accessors)
            accessors.append({
                "bufferView": ind_bv,
                "componentType": 5125,
                "count": len(ind),
                "type": "SCALAR",
            })

            primitives.append({
                "attributes": {"POSITION": pos_acc, "NORMAL": nrm_acc},
                "indices": ind_acc,
                "material": mat_idx,
            })

        pad4()
        gltf = {
            "asset": {"version": "2.0", "generator": "digitalTwin-whaletwin-sync"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [{"name": mesh_name, "mesh": 0}],
            "meshes": [{"name": mesh_name, "primitives": primitives}],
            "materials": self.materials,
            "bufferViews": buffer_views,
            "accessors": accessors,
            "buffers": [{"byteLength": len(bin_buf)}],
        }
        json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
        while len(json_bytes) % 4 != 0:
            json_bytes += b" "

        total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_buf)
        with open(path, "wb") as f:
            f.write(struct.pack("<4sII", b"glTF", 2, total_len))
            f.write(struct.pack("<I4s", len(json_bytes), b"JSON"))
            f.write(json_bytes)
            f.write(struct.pack("<I4s", len(bin_buf), b"BIN\x00"))
            f.write(bin_buf)
        print(f"  [arch-glb] {path.name} ({total_len / 1024:.1f} KB, prims={len(primitives)})")


def build_architectural_glbs() -> None:
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    # 1. `建筑底座场景A（性能优先）` Campus Base (`模板`: x in [-160, 205], z in [-140, 155])
    b = GlbBuilder()
    m_lawn = b.add_material("草坪", (0.25, 0.36, 0.16, 1.0), roughness=0.92, metallic=0.0)
    m_lawn_dark = b.add_material("深绿绿化带", (0.18, 0.28, 0.12, 1.0), roughness=0.9, metallic=0.0)
    m_road = b.add_material("沥青道路", (0.14, 0.16, 0.19, 1.0), roughness=0.78, metallic=0.04)
    m_curb = b.add_material("路缘石", (0.56, 0.57, 0.58, 1.0), roughness=0.7, metallic=0.05)
    m_plaza = b.add_material("广场铺装", (0.44, 0.45, 0.46, 1.0), roughness=0.68, metallic=0.05)
    m_river = b.add_material("河道水面", (0.09, 0.14, 0.21, 0.94), roughness=0.14, metallic=0.12)
    m_earth = b.add_material("底座土层", (0.20, 0.19, 0.17, 1.0), roughness=0.95, metallic=0.0)

    # Campus foundation slab & main green lawn
    b.add_box(m_earth, 22.0, -1.8, 7.5, 370.0, 3.2, 300.0)
    b.add_box(m_lawn, 44.0, -0.1, 7.5, 326.0, 0.25, 296.0)
    # West/right river channel (`小河-v5` along x in [-155, -116])
    b.add_box(m_curb, -117.0, 0.02, 7.5, 4.0, 0.3, 296.0)
    b.add_box(m_river, -137.0, -0.25, 7.5, 36.0, 0.2, 296.0)
    b.add_box(m_lawn_dark, -158.0, -0.05, 7.5, 8.0, 0.3, 296.0)
    # Campus asphalt road grid (framing the central courtyard & dormitory clusters)
    for cx, cz, sx, sz in [
        (-102.0, 7.5, 11.0, 286.0),
        (-22.0, 7.5, 9.0, 270.0),
        (76.0, 7.5, 9.0, 270.0),
        (194.0, 7.5, 8.0, 286.0),
        (46.0, 32.0, 296.0, 9.0),
        (46.0, -52.0, 296.0, 9.0),
        (46.0, -132.0, 296.0, 8.0),
        (46.0, 146.0, 296.0, 8.0),
    ]:
        b.add_box(m_road, cx, 0.04, cz, sx, 0.08, sz)
    # Central plaza pavement & garden beds under `医药厂房` (`x=[-12, 64], z=[-41, 22]`)
    b.add_box(m_plaza, 26.0, 0.05, -9.5, 76.0, 0.09, 64.0)
    for gx, gz in [(-2.0, 12.0), (54.0, 12.0), (-2.0, -31.0), (54.0, -31.0)]:
        b.add_box(m_lawn_dark, gx, 0.12, gz, 14.0, 0.16, 12.0)
    # Sports / landscaped lawn quads in foreground (`z in [44, 136]`)
    for lx, lz in [(-62.0, 90.0), (26.0, 90.0), (134.0, 90.0)]:
        b.add_box(m_lawn_dark, lx, 0.07, lz, 64.0, 0.08, 76.0)
        b.add_box(m_plaza, lx, 0.08, lz, 26.0, 0.09, 28.0)
    b.write_glb(ASSETS_DIR / "building-a-campus-base.glb", "模板")

    # 2. `宿舍楼` (Cream/warm-beige 6-story campus dormitory with dark roof & window strips)
    b = GlbBuilder()
    m_wall = b.add_material("外墙米白", (0.86, 0.81, 0.73, 1.0), roughness=0.68, metallic=0.02)
    m_trim = b.add_material("深棕腰线", (0.28, 0.25, 0.23, 1.0), roughness=0.58, metallic=0.08)
    m_roof = b.add_material("深灰屋顶", (0.20, 0.22, 0.25, 1.0), roughness=0.62, metallic=0.1)
    m_glass = b.add_material("窗户玻璃", (0.16, 0.24, 0.32, 1.0), roughness=0.18, metallic=0.35)
    W, H, D = 32.0, 19.5, 13.5
    b.add_box(m_trim, 0.0, 0.45, 0.0, W + 0.8, 0.9, D + 0.8)
    b.add_box(m_wall, 0.0, H * 0.5 + 0.4, 0.0, W, H, D)
    for floor_i in range(5):
        fy = 2.8 + floor_i * 3.4
        b.add_box(m_glass, 0.0, fy, 0.0, W + 0.18, 1.45, D - 2.4)
        b.add_box(m_glass, 0.0, fy, 0.0, W - 3.0, 1.45, D + 0.18)
        b.add_box(m_trim, 0.0, fy - 0.95, 0.0, W + 0.35, 0.25, D + 0.35)
    b.add_box(m_roof, 0.0, H + 0.75, 0.0, W + 1.1, 0.8, D + 1.1)
    b.add_box(m_wall, 0.0, H + 1.8, 0.0, 7.5, 1.6, 5.5)
    b.write_glb(ASSETS_DIR / "building-a-dormitory.glb", "宿舍楼")

    # 3. `医药厂房` / Central Courtyard Hall (Matches central white-wall + dark-roof courtyard building in Fig 1 card 5)
    b = GlbBuilder()
    m_wall = b.add_material("主场馆白墙", (0.90, 0.88, 0.84, 1.0), roughness=0.55, metallic=0.04)
    m_roof = b.add_material("主场馆深色屋面", (0.17, 0.19, 0.22, 1.0), roughness=0.52, metallic=0.12)
    m_glass = b.add_material("中庭玻璃幕墙", (0.18, 0.30, 0.40, 1.0), roughness=0.14, metallic=0.45)
    m_court = b.add_material("内院绿植", (0.24, 0.40, 0.20, 1.0), roughness=0.88, metallic=0.0)
    # 4 wings forming a crisp square courtyard (scaled by 0.7 in scene -> ~52m x 44m)
    b.add_box(m_wall, 0.0, 6.5, -22.0, 68.0, 13.0, 14.0)
    b.add_box(m_wall, 0.0, 6.5, 22.0, 68.0, 13.0, 14.0)
    b.add_box(m_wall, -27.0, 6.5, 0.0, 14.0, 13.0, 32.0)
    b.add_box(m_wall, 27.0, 6.5, 0.0, 14.0, 13.0, 32.0)
    b.add_box(m_glass, 0.0, 6.2, -22.0, 68.3, 7.5, 14.3)
    b.add_box(m_glass, 0.0, 6.2, 22.0, 68.3, 7.5, 14.3)
    b.add_box(m_roof, 0.0, 13.4, -22.0, 70.0, 1.0, 15.6)
    b.add_box(m_roof, 0.0, 13.4, 22.0, 70.0, 1.0, 15.6)
    b.add_box(m_roof, -27.0, 13.4, 0.0, 15.6, 1.0, 34.0)
    b.add_box(m_roof, 27.0, 13.4, 0.0, 15.6, 1.0, 34.0)
    b.add_box(m_court, 0.0, 0.3, 0.0, 36.0, 0.5, 26.0)
    b.write_glb(ASSETS_DIR / "building-a-pharma.glb", "医药厂房")

    # 4. `建筑底座场景B(视觉优先)` Urban Island Base (`建筑底座B`: x in [-235, 235], z in [-225, 185], deck y=1.45)
    b = GlbBuilder()
    m_outer_road = b.add_material("外环浅灰道路", (0.68, 0.71, 0.75, 1.0), roughness=0.62, metallic=0.04)
    m_inner_road = b.add_material("街区道路", (0.34, 0.37, 0.41, 1.0), roughness=0.68, metallic=0.04)
    m_stripe = b.add_material("斑马线标线", (0.92, 0.94, 0.96, 1.0), roughness=0.5, metallic=0.02)
    m_sidewalk = b.add_material("人行道台地", (0.76, 0.78, 0.80, 1.0), roughness=0.65, metallic=0.03)
    m_grass = b.add_material("生态草坪", (0.28, 0.41, 0.21, 1.0), roughness=0.88, metallic=0.0)
    m_plaza_b = b.add_material("景观石材广场", (0.58, 0.60, 0.63, 1.0), roughness=0.55, metallic=0.06)
    m_water = b.add_material("景观水池", (0.14, 0.34, 0.48, 0.95), roughness=0.08, metallic=0.18)

    # Outer perimeter road base (y = 0)
    b.add_box(m_outer_road, 0.0, -0.4, -20.0, 476.0, 0.9, 420.0)
    # Elevated urban island sidewalk deck (y = 0..1.42)
    b.add_box(m_sidewalk, 0.0, 0.71, -20.0, 434.0, 1.42, 378.0)
    # Green park blocks across the island (y = 1.45)
    for gx, gz, gsx, gsz in [
        (-130.0, -138.0, 150.0, 120.0),
        (55.0, -138.0, 195.0, 120.0),
        (-130.0, 5.0, 150.0, 136.0),
        (45.0, 5.0, 175.0, 136.0),
        (-65.0, 122.0, 280.0, 74.0),
        (162.0, 52.0, 82.0, 220.0),
    ]:
        b.add_box(m_grass, gx, 1.44, gz, gsx, 0.08, gsz)
    # Internal avenues & plazas on the 1.45m deck
    for rx, rz, rsx, rsz in [
        (-46.0, -20.0, 14.0, 372.0),
        (120.0, -20.0, 14.0, 372.0),
        (0.0, -72.0, 428.0, 14.0),
        (0.0, 78.0, 428.0, 14.0),
    ]:
        b.add_box(m_inner_road, rx, 1.45, rz, rsx, 0.08, rsz)
    # Plazas under office towers & central pool (`水池二` at [-96.6, -41.2] and [-81.0, 70.9])
    b.add_box(m_plaza_b, 0.0, 1.46, 120.0, 110.0, 0.08, 60.0)
    b.add_box(m_plaza_b, -118.0, 1.46, 118.0, 54.0, 0.08, 62.0)
    b.add_box(m_plaza_b, -92.0, 1.46, -26.0, 82.0, 0.08, 64.0)
    b.add_box(m_water, -96.6, 1.50, -41.2, 34.0, 0.10, 22.0)
    b.add_box(m_water, -81.0, 1.50, 52.0, 44.0, 0.10, 26.0)
    # White crosswalk markings on perimeter boulevard
    for i in range(-5, 6):
        b.add_box(m_stripe, i * 3.0, 0.08, 178.0, 1.4, 0.04, 10.0)
        b.add_box(m_stripe, i * 3.0, 0.08, -218.0, 1.4, 0.04, 10.0)
    b.write_glb(ASSETS_DIR / "building-b-island-base.glb", "建筑底座B")

    # 5. `办公楼C` (High-rise twin curtain-wall office tower, 68m tall — prominent twin towers in Fig 1 card 6!)
    b = GlbBuilder()
    m_frame = b.add_material("铝板幕墙框", (0.82, 0.85, 0.89, 1.0), roughness=0.42, metallic=0.28)
    m_glass = b.add_material("蓝灰高反幕墙玻璃", (0.24, 0.38, 0.52, 1.0), roughness=0.12, metallic=0.58)
    m_core = b.add_material("深色核心筒", (0.26, 0.29, 0.34, 1.0), roughness=0.5, metallic=0.18)
    b.add_box(m_frame, 0.0, 2.5, 0.0, 34.0, 5.0, 26.0)  # podium
    b.add_box(m_glass, 0.0, 35.0, 0.0, 26.0, 62.0, 20.0)  # main glass tower
    for fl in range(14):
        fy = 7.0 + fl * 4.3
        b.add_box(m_frame, 0.0, fy, 0.0, 26.5, 0.55, 20.5)
    for vx in (-12.8, -6.4, 0.0, 6.4, 12.8):
        b.add_box(m_frame, vx, 35.0, 0.0, 0.65, 62.2, 20.6)
    b.add_box(m_core, 0.0, 67.8, 0.0, 22.0, 3.6, 16.0)
    b.write_glb(ASSETS_DIR / "building-b-office-c.glb", "办公楼C")

    # 6. `办公楼a` (Modern stepped corporate office building, 42m tall)
    b = GlbBuilder()
    m_stone = b.add_material("暖白石材幕墙", (0.86, 0.85, 0.82, 1.0), roughness=0.48, metallic=0.12)
    m_glass = b.add_material("幕墙玻璃", (0.20, 0.33, 0.45, 1.0), roughness=0.14, metallic=0.5)
    b.add_box(m_stone, 0.0, 20.0, 0.0, 22.0, 40.0, 18.0)
    for fl in range(9):
        b.add_box(m_glass, 0.0, 4.0 + fl * 4.1, 0.0, 22.3, 2.3, 18.3)
    b.add_box(m_stone, 0.0, 41.2, 0.0, 17.0, 2.4, 13.0)
    b.write_glb(ASSETS_DIR / "building-b-office-a.glb", "办公楼a")

    # 7. `酒店` & `公寓A` (Mid/high-rise courtyard hotel & apartment blocks)
    b = GlbBuilder()
    m_facade = b.add_material("酒店暖灰立面", (0.78, 0.75, 0.71, 1.0), roughness=0.52, metallic=0.1)
    m_accent = b.add_material("古铜金属线条", (0.42, 0.34, 0.28, 1.0), roughness=0.38, metallic=0.42)
    m_glass = b.add_material("酒店茶色玻璃", (0.22, 0.28, 0.35, 1.0), roughness=0.16, metallic=0.45)
    b.add_box(m_facade, 0.0, 17.0, 0.0, 38.0, 34.0, 18.0)
    b.add_box(m_facade, 12.0, 11.0, 14.0, 14.0, 22.0, 16.0)
    for fl in range(8):
        b.add_box(m_glass, 0.0, 3.6 + fl * 3.9, 0.0, 38.3, 2.0, 18.3)
    b.add_box(m_accent, 0.0, 34.6, 0.0, 39.0, 1.2, 19.0)
    b.write_glb(ASSETS_DIR / "building-b-hotel.glb", "酒店")

    b = GlbBuilder()
    m_apt = b.add_material("公寓浅米外墙", (0.84, 0.82, 0.78, 1.0), roughness=0.58, metallic=0.05)
    m_roof = b.add_material("公寓深灰屋顶", (0.25, 0.28, 0.32, 1.0), roughness=0.55, metallic=0.12)
    m_win = b.add_material("公寓窗玻璃", (0.19, 0.29, 0.38, 1.0), roughness=0.18, metallic=0.4)
    b.add_box(m_apt, 0.0, 14.0, 0.0, 34.0, 28.0, 15.0)
    for fl in range(7):
        b.add_box(m_win, 0.0, 3.2 + fl * 3.7, 0.0, 34.3, 1.8, 15.3)
    b.add_box(m_roof, 0.0, 28.6, 0.0, 35.0, 1.2, 16.0)
    b.write_glb(ASSETS_DIR / "building-b-apartment-a.glb", "公寓A")

    # 8. `矮房子A`, `公共卫生间`, `户外太阳伞`
    b = GlbBuilder()
    m_v = b.add_material("低层建筑白墙", (0.88, 0.87, 0.84, 1.0), roughness=0.6, metallic=0.04)
    m_vr = b.add_material("低层深灰斜顶", (0.24, 0.27, 0.31, 1.0), roughness=0.56, metallic=0.08)
    b.add_box(m_v, 0.0, 4.5, 0.0, 7.2, 9.0, 11.0)
    b.add_box(m_vr, 0.0, 9.5, 0.0, 7.8, 1.0, 11.6)
    b.write_glb(ASSETS_DIR / "building-b-lowrise.glb", "矮房子A")

    b = GlbBuilder()
    m_p = b.add_material("驿站木纹立面", (0.62, 0.48, 0.34, 1.0), roughness=0.68, metallic=0.04)
    m_pr = b.add_material("驿站灰顶", (0.26, 0.28, 0.30, 1.0), roughness=0.55, metallic=0.1)
    b.add_box(m_p, 0.0, 1.6, 0.0, 3.4, 3.2, 2.6)
    b.add_box(m_pr, 0.0, 3.4, 0.0, 4.0, 0.4, 3.2)
    b.write_glb(ASSETS_DIR / "building-b-restroom.glb", "公共卫生间")

    b = GlbBuilder()
    m_pole = b.add_material("金属伞杆", (0.72, 0.74, 0.78, 1.0), roughness=0.35, metallic=0.65)
    m_canopy = b.add_material("米白阳伞布", (0.95, 0.93, 0.88, 1.0), roughness=0.82, metallic=0.0)
    b.add_cylinder_y(m_pole, 0.0, 0.0, 0.0, 0.06, 0.06, 2.4, segments=8)
    b.add_cylinder_y(m_canopy, 0.0, 2.1, 0.0, 1.6, 0.12, 0.55, segments=10)
    b.write_glb(ASSETS_DIR / "building-b-parasol.glb", "户外太阳伞")


def main() -> None:
    print("==> 1/4 Syncing 15 official 鲸孪生 thumbnails...")
    sync_thumbnails()
    print("==> 2/4 Syncing unencrypted GLBs, tree matrices & textures from official packages...")
    sync_package_assets()
    print("==> 3/4 Building realistic map radar ground & stitching real ArcGIS orthophoto...")
    build_realistic_map_radar_ground()
    stitch_gis_base_arcgis_imagery()
    print("==> 4/4 Building multi-material architectural GLBs for 建筑底座场景A/B...")
    build_architectural_glbs()
    print("==> Done! All Whale Twin assets synced to", WHALETWIN_DIR)


if __name__ == "__main__":
    main()
