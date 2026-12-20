#!/usr/bin/env python3
"""
Download & prepare real CC0 photogrammetry PBR textures & 3D models from Poly Haven
plus official Blender Studio CC0 Human Base Meshes v1.4.1.

Caches reproducibly into:
  - Textures: `/tmp/dt_modellib_tex_cache/ph_<id>_{albedo.jpg,normal.png,orm.png}`
              (and neutral-albedo tintable variants `ph_<id>_neutral_*`)
  - 3D Models: `/tmp/dt_modellib_assets/polyhaven_models/<id>/<id>_1k.gltf` (+ bin & textures)
  - Human Base Meshes: `/tmp/dt_modellib_assets/human_base_meshes/human-base-meshes-bundle-v1.4.1/human_base_meshes_bundle.blend`
"""
from __future__ import annotations

import concurrent.futures
import json
import os
import time
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps, ImageStat

TEX_CACHE = Path(os.environ.get("DT_TEX_CACHE", "/tmp/dt_modellib_tex_cache"))
ASSET_CACHE = Path(os.environ.get("DT_ASSET_CACHE", "/tmp/dt_modellib_assets"))
PH_MODELS_DIR = ASSET_CACHE / "polyhaven_models"
HUMAN_MESH_DIR = ASSET_CACHE / "human_base_meshes"

UA = {"User-Agent": "digitalTwin-modellib-remaster/2.0"}

# 36 curated real photogrammetry CC0 PBR texture sets covering every material family!
POLYHAVEN_TEXTURES: list[str] = [
    # Metals / Industrial / Vehicles / Military
    "metal_plate",
    "metal_plate_02",
    "rusty_metal_02",
    "green_metal_rust",
    "blue_metal_plate",
    "corrugated_iron_02",
    "box_profile_metal_sheet",
    "factory_wall",
    # Architecture: Concrete, Brick, Plaster, Stone, Marble, Roofs
    "concrete_wall_008",
    "concrete_wall_003",
    "concrete_floor_worn_001",
    "exterior_wall_cladding_03",
    "plaster_brick_pattern",
    "red_brick_03",
    "brick_wall_001",
    "beige_wall_001",
    "plastered_wall",
    "grey_plaster",
    "marble_01",
    "granite_tile",
    "clay_roof_tiles_02",
    "grey_roof_tiles_02",
    "roof_slates_03",
    # Wood & Tree Bark
    "oak_veneer_01",
    "dark_wooden_planks",
    "wood_table_001",
    "bark_brown_02",
    "pine_bark",
    "palm_tree_bark",
    "sakura_bark",
    # Roads, Rubber, Rocks, Soil, Foliage
    "asphalt_02",
    "clean_asphalt",
    "rubber_tiles",
    "rock_face_03",
    "rock_boulder_dry",
    "brown_mud_03",
    "farm_furrows",
    "forest_leaves_02",
    # Fabrics, Wool, Leather, Fur
    "denim_fabric",
    "poly_wool_herringbone",
    "fabric_leather_02",
    "brown_leather",
    "caban",
    "curly_teddy_natural",
    "fabric_pattern_07",
]

# 58 curated real photogrammetry CC0 3D models across Nature, Rocks, Furniture, Office, Lighting, Outdoor, Traffic, Industrial!
POLYHAVEN_MODELS: list[str] = [
    # Nature: Real Botanical Trees (11)
    "tree_small_02",
    "jacaranda_tree",
    "island_tree_01",
    "island_tree_02",
    "island_tree_03",
    "pine_tree_01",
    "fir_tree_01",
    "fir_sapling_medium",
    "pine_sapling_medium",
    "quiver_tree_01",
    "searsia_lucida",
    # Nature: Shrubs, Ferns, Grass, Flowers, Potted Plants (12)
    "fern_02",
    "grass_medium_01",
    "grass_medium_02",
    "grass_bermuda_01",
    "shrub_01",
    "shrub_sorrel_01",
    "celandine_01",
    "flower_gazania",
    "anthurium_botany_01",
    "calathea_orbifolia_01",
    "potted_plant_01",
    "potted_plant_02",
    "potted_plant_04",
    "planter_box_01",
    "planter_box_02",
    # Rocks & Boulders (12 -> 1:1 for environment/rock-1..rock-12!)
    "boulder_01",
    "coast_land_rocks_02",
    "coast_land_rocks_03",
    "coast_land_rocks_04",
    "coast_rocks_01",
    "coast_rocks_02",
    "coast_rocks_03",
    "coast_rocks_05",
    "namaqualand_boulder_02",
    "namaqualand_boulder_03",
    "namaqualand_boulder_04",
    "namaqualand_boulder_05",
    # Furniture & Interior (22)
    "sofa_02",
    "sofa_03",
    "Sofa_01",
    "modern_arm_chair_01",
    "ArmChair_01",
    "wooden_table_02",
    "dining_table",
    "round_wooden_table_01",
    "CoffeeTable_01",
    "modern_coffee_table_01",
    "SchoolDesk_01",
    "SchoolChair_01",
    "metal_office_desk",
    "dining_chair_02",
    "bar_chair_round_01",
    "ClassicNightstand_01",
    "ClassicConsole_01",
    "GothicBed_01",
    "Shelf_01",
    "wooden_bookshelf_worn",
    "steel_frame_shelves_01",
    "chinese_cabinet",
    "modern_wooden_cabinet",
    "projector_screen",
    "desk_lamp_arm_01",
    "modern_ceiling_lamp_01",
    "painted_wooden_bench",
    "modular_street_seating",
    # Outdoor, Traffic, Industrial, Electronics, Samples (15)
    "fire_hydrant",
    "concrete_road_barrier",
    "concrete_road_barrier_02",
    "security_camera_01",
    "security_camera_02",
    "exterior_aircon_unit",
    "portable_generator",
    "utility_box_01",
    "power_box_01",
    "street_lamp_01",
    "flood_lights",
    "classic_laptop",
    "garden_sprinkler_01",
    "Barrel_01",
    "metal_trash_can",
]


def _fetch_bytes(url: str, timeout: int = 35) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def _fetch_json(url: str) -> dict[str, Any]:
    return json.loads(_fetch_bytes(url, timeout=20).decode("utf-8"))


def _download_file(url: str, dst: Path) -> None:
    if dst.exists() and dst.stat().st_size > 0:
        return
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(dst.suffix + ".tmp")
    tmp.write_bytes(_fetch_bytes(url, timeout=45))
    tmp.replace(dst)


def ensure_human_base_meshes() -> Path:
    blend = HUMAN_MESH_DIR / "human-base-meshes-bundle-v1.4.1" / "human_base_meshes_bundle.blend"
    if blend.exists() and blend.stat().st_size > 10_000_000:
        return blend
    HUMAN_MESH_DIR.mkdir(parents=True, exist_ok=True)
    zpath = ASSET_CACHE / "human-base-meshes-bundle-v1.4.1.zip"
    if not zpath.exists():
        print("[assets] Downloading Blender Studio CC0 Human Base Meshes v1.4.1...", flush=True)
        _download_file(
            "https://download.blender.org/demo/asset-bundles/human-base-meshes/human-base-meshes-bundle-v1.4.1.zip",
            zpath,
        )
    with zipfile.ZipFile(zpath) as zf:
        zf.extractall(HUMAN_MESH_DIR)
    return blend


def _pick_tex_url(entry: dict[str, Any], prefer_res: tuple[str, ...] = ("1k", "2k")) -> str | None:
    for res in prefer_res:
        rdict = entry.get(res)
        if not isinstance(rdict, dict):
            continue
        for fmt in ("jpg", "png"):
            fdict = rdict.get(fmt)
            if isinstance(fdict, dict) and fdict.get("url"):
                return str(fdict["url"])
    return None


def download_and_pack_texture(tex_id: str, size: int = 512) -> tuple[str, bool, str]:
    """Download 1K Poly Haven CC0 texture maps and pack into glTF-ready albedo/normal/orm (+ neutral tintable)."""
    alb_out = TEX_CACHE / f"ph_{tex_id}_albedo.jpg"
    nrm_out = TEX_CACHE / f"ph_{tex_id}_normal.png"
    orm_out = TEX_CACHE / f"ph_{tex_id}_orm.png"
    nalb_out = TEX_CACHE / f"ph_{tex_id}_neutral_albedo.jpg"
    nnrm_out = TEX_CACHE / f"ph_{tex_id}_neutral_normal.png"
    norm_out = TEX_CACHE / f"ph_{tex_id}_neutral_orm.png"

    if all(p.exists() and p.stat().st_size > 0 for p in (alb_out, nrm_out, orm_out, nalb_out, nnrm_out, norm_out)):
        return tex_id, True, "cached"

    try:
        files = _fetch_json(f"https://api.polyhaven.com/files/{tex_id}")
        diff_url = _pick_tex_url(files.get("Diffuse") or files.get("col") or {})
        nor_url = _pick_tex_url(files.get("nor_gl") or files.get("Nor") or {})
        arm_url = _pick_tex_url(files.get("arm") or {})
        rough_url = _pick_tex_url(files.get("Rough") or {})
        ao_url = _pick_tex_url(files.get("AO") or {})
        metal_url = _pick_tex_url(files.get("Metal") or {})

        if not diff_url:
            return tex_id, False, "no diffuse url"

        def load_img(url: str, mode: str) -> Image.Image:
            import io
            raw = _fetch_bytes(url, timeout=30)
            im = Image.open(io.BytesIO(raw)).convert(mode)
            if im.size != (size, size):
                im = im.resize((size, size), Image.Resampling.LANCZOS)
            return im

        alb_im = load_img(diff_url, "RGB")
        alb_im.save(alb_out, "JPEG", quality=88)

        # Neutral-luminance variant (mean ~0.84) so multiplying by any tint preserves full photographic micro-detail!
        gray = ImageOps.grayscale(alb_im)
        st = ImageStat.Stat(gray)
        mean_l = max(float(st.mean[0]) / 255.0, 0.12)
        std_l = max(float(st.stddev[0]) / 255.0, 0.08)
        scale = (0.42 / std_l) * 0.28
        lut = [max(90, min(255, int((0.84 + (i / 255.0 - mean_l) * scale) * 255.0))) for i in range(256)]
        n_gray = gray.point(lut)
        Image.merge("RGB", (n_gray, n_gray, n_gray)).save(nalb_out, "JPEG", quality=88)

        nrm_size = min(size, 256)
        if nor_url:
            nrm_im = load_img(nor_url, "RGB")
            if nrm_im.size != (nrm_size, nrm_size):
                nrm_im = nrm_im.resize((nrm_size, nrm_size), Image.Resampling.LANCZOS)
        else:
            nrm_im = Image.new("RGB", (nrm_size, nrm_size), (128, 128, 255))
        nrm_im.save(nrm_out, "PNG", optimize=True, compress_level=9)
        nrm_im.save(nnrm_out, "PNG", optimize=True, compress_level=9)

        if arm_url:
            orm_im = load_img(arm_url, "RGB")
            if orm_im.size != (nrm_size, nrm_size):
                orm_im = orm_im.resize((nrm_size, nrm_size), Image.Resampling.LANCZOS)
        else:
            r_im = load_img(ao_url, "L") if ao_url else Image.new("L", (nrm_size, nrm_size), 235)
            g_im = load_img(rough_url, "L") if rough_url else Image.new("L", (nrm_size, nrm_size), 180)
            b_im = load_img(metal_url, "L") if metal_url else Image.new("L", (nrm_size, nrm_size), 0)
            if r_im.size != (nrm_size, nrm_size):
                r_im = r_im.resize((nrm_size, nrm_size), Image.Resampling.LANCZOS)
            if g_im.size != (nrm_size, nrm_size):
                g_im = g_im.resize((nrm_size, nrm_size), Image.Resampling.LANCZOS)
            if b_im.size != (nrm_size, nrm_size):
                b_im = b_im.resize((nrm_size, nrm_size), Image.Resampling.LANCZOS)
            orm_im = Image.merge("RGB", (r_im, g_im, b_im))
        orm_im.save(orm_out, "PNG", optimize=True, compress_level=9)
        orm_im.save(norm_out, "PNG", optimize=True, compress_level=9)
        return tex_id, True, "downloaded"
    except Exception as exc:
        return tex_id, False, str(exc)


def download_polyhaven_model(model_id: str) -> tuple[str, bool, str]:
    """Download a 1K Poly Haven CC0 glTF model (with .bin & texture files) into PH_MODELS_DIR/<id>/."""
    mdir = PH_MODELS_DIR / model_id
    marker = mdir / ".ready"
    if marker.exists():
        return model_id, True, "cached"

    try:
        files = _fetch_json(f"https://api.polyhaven.com/files/{model_id}")
        gltf_sec = files.get("gltf", {})
        res_key = "1k" if "1k" in gltf_sec else ("2k" if "2k" in gltf_sec else next(iter(gltf_sec.keys()), None))
        if not res_key or "gltf" not in gltf_sec[res_key]:
            return model_id, False, "no gltf"
        entry = gltf_sec[res_key]["gltf"]
        main_url = entry["url"]
        main_name = Path(main_url.split("?")[0]).name
        mdir.mkdir(parents=True, exist_ok=True)
        _download_file(main_url, mdir / main_name)
        includes = entry.get("include", {}) or {}
        for rel_path, finfo in includes.items():
            f_url = finfo.get("url")
            if f_url:
                _download_file(f_url, mdir / rel_path)
        marker.write_text(main_name, encoding="utf-8")
        return model_id, True, f"downloaded({len(includes)+1} files)"
    except Exception as exc:
        return model_id, False, str(exc)


def main() -> None:
    t0 = time.time()
    TEX_CACHE.mkdir(parents=True, exist_ok=True)
    PH_MODELS_DIR.mkdir(parents=True, exist_ok=True)

    ensure_human_base_meshes()

    print(f"[fetch] Syncing {len(POLYHAVEN_TEXTURES)} Poly Haven CC0 PBR texture sets...", flush=True)
    tex_ok = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        for tid, ok, msg in ex.map(download_and_pack_texture, POLYHAVEN_TEXTURES):
            if ok:
                tex_ok += 1
            else:
                print(f"  [WARN tex] {tid}: {msg}", flush=True)
    print(f"[fetch] Textures ready: {tex_ok}/{len(POLYHAVEN_TEXTURES)} ({time.time() - t0:.1f}s)", flush=True)

    t1 = time.time()
    print(f"[fetch] Syncing {len(POLYHAVEN_MODELS)} Poly Haven CC0 1K glTF photogrammetry models...", flush=True)
    mod_ok = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        for mid, ok, msg in ex.map(download_polyhaven_model, POLYHAVEN_MODELS):
            if ok:
                mod_ok += 1
            else:
                print(f"  [WARN model] {mid}: {msg}", flush=True)
    print(f"[fetch] Models ready: {mod_ok}/{len(POLYHAVEN_MODELS)} ({time.time() - t1:.1f}s), total={time.time() - t0:.1f}s", flush=True)


if __name__ == "__main__":
    main()
