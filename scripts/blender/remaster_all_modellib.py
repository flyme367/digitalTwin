#!/usr/bin/env python3
"""
Unified Blender 5.3.1 HD Realistic ModelLib Remaster Pipeline (ALL 20 Categories, 881 GLBs).

Usage:
  1. Synthesize PBR texture library & GB 5768 road signs (once):
     /Applications/Blender.app/Contents/MacOS/Blender --background --python scripts/blender/pbr_textures.py
     python3 scripts/blender/graphic_decals.py
  2. Visual QA prototype batch (1 hero sample per category -> /tmp/hd_proto_audit.png):
     /Applications/Blender.app/Contents/MacOS/Blender --background --python scripts/blender/remaster_all_modellib.py -- --prototype
  3. Full parallel 8-worker HD remaster across ALL 20 categories + manifest sync:
     /Applications/Blender.app/Contents/MacOS/Blender --background --python scripts/blender/remaster_all_modellib.py -- --workers 8
"""
from __future__ import annotations

import argparse
import datetime
import fcntl
import json
import os
import struct
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
BACKEND_DIR = REPO_ROOT / "backend\u200c"
MODELLIB_DIR = BACKEND_DIR / "kits" / "modellib"
GLB_DIR = MODELLIB_DIR / "glb"
THUMBS_DIR = MODELLIB_DIR / "thumbs"
REF_DIR = MODELLIB_DIR / "reference"

if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

# Preserved gold-standard assets that are ALREADY HD / strictly locked by unit tests
# Note: `vehicles/hatchback-white` keeps its GLB byte-identical, while its studio thumbnail is re-rendered!
SKIP_EXACT_GLBS: set[tuple[str, str]] = {
    ("environment", "mountain-a"),
    ("environment", "mountain-b"),
}
THUMB_ONLY_GLBS: set[tuple[str, str]] = {
    ("vehicles", "hatchback-white"),
}

# 5 reference manifests with live ShanHaiBi v4.7.14 hand-curated layerTree/configSchema/materials
PRESERVED_MANIFEST_SLUGS: set[str] = {
    "equipment",
    "traffic",
    "people-animals",
    "environment",
    "industrial-kit",
}

# Complex organic & fine hard-surface hero categories reserved for live Blender MCP authoring
# (never overwrite with pure-bmesh procedural scripts when `--skip-hero-bmesh` is enabled).
HERO_MCP_SLUGS: set[str] = {
    "people-animals",
    "ai-samples",
    "vehicles",
    "military-kit",
}

ALL_20_SLUGS: list[str] = [
    "ai-samples",
    "vegetation",
    "buildings",
    "vehicles",
    "outdoor",
    "furniture",
    "equipment",
    "traffic",
    "people-animals",
    "environment",
    "samples",
    "sprites",
    "traffic-kit",
    "agri-kit",
    "industrial-kit",
    "interior-kit",
    "datacenter-kit",
    "medical-kit",
    "military-kit",
    "crops-kit",
]

# Prototype showcase (20 diverse hero assets — 1 per category — for immediate visual inspection!)
PROTOTYPE_ITEMS: list[tuple[str, str]] = [
    ("ai-samples", "cat"),
    ("vegetation", "ginkgo-tree"),
    ("buildings", "com-cbd-spire"),
    ("vehicles", "suv-black"),
    ("outdoor", "rooftop-helipad-mark"),
    ("furniture", "office-chair-ergo"),
    ("equipment", "vending-machine-general"),
    ("traffic", "bus-stop"),
    ("people-animals", "operator"),
    ("environment", "rock-5"),
    ("samples", "phone"),
    ("sprites", "metro"),
    ("traffic-kit", "tk-sign-speed-60"),
    ("agri-kit", "agri-tractor"),
    ("industrial-kit", "six-axis-robot-arm"),
    ("interior-kit", "int-potted-ficus"),
    ("datacenter-kit", "dc-chiller-water"),
    ("medical-kit", "med-shadowless-lamp"),
    ("military-kit", "carrier"),
    ("crops-kit", "crop-watermelon"),
]


def load_all_manifest_items() -> list[dict[str, Any]]:
    """Read authoritative root manifest.json indexing all 881 GLBs."""
    root_m = json.loads((MODELLIB_DIR / "manifest.json").read_text(encoding="utf-8"))
    return list(root_m.get("items", []))


def _lin_to_srgb_byte(c: float) -> int:
    v = max(0.0, min(1.0, float(c)))
    s = v * 12.92 if v <= 0.0031308 else 1.055 * (v ** (1.0 / 2.4)) - 0.055
    return max(0, min(255, round(s * 255.0)))


def parse_glb_summary(glb_path: Path) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Read GLTF JSON chunk from a GLB to populate layerTree and per-mesh materials metadata cleanly."""
    data = glb_path.read_bytes()
    if len(data) < 20 or data[:4] != b"glTF":
        return [], []
    json_len = struct.unpack("<I", data[12:16])[0]
    gltf = json.loads(data[20 : 20 + json_len].decode("utf-8"))

    nodes = gltf.get("nodes", [])
    meshes = gltf.get("meshes", [])
    materials = gltf.get("materials", [])

    layer_children: list[dict[str, Any]] = []
    mat_idx_to_mesh_names: dict[int, list[str]] = {}
    for n in nodes:
        if "mesh" in n and n.get("name"):
            n_name = str(n["name"])
            m_idx = n["mesh"]
            prims_list = meshes[m_idx].get("primitives", []) if m_idx < len(meshes) else []
            prim_count = len(prims_list)
            if prim_count > 1:
                prims = [{"name": f"{n_name}_primitive{i}", "type": "内联库高性能模型"} for i in range(prim_count)]
                layer_children.append({"name": n_name, "type": "内联库模型节点", "children": prims})
                for pi, pr in enumerate(prims_list):
                    mat_i = pr.get("material")
                    if isinstance(mat_i, int):
                        lst = mat_idx_to_mesh_names.setdefault(mat_i, [])
                        pname = f"{n_name}_primitive{pi}"
                        if pname not in lst:
                            lst.append(pname)
            else:
                layer_children.append({"name": n_name, "type": "内联库高性能模型"})
                if prim_count == 1:
                    mat_i = prims_list[0].get("material")
                    if isinstance(mat_i, int):
                        lst = mat_idx_to_mesh_names.setdefault(mat_i, [])
                        if n_name not in lst:
                            lst.append(n_name)

    mat_specs: list[dict[str, Any]] = []
    for mat_i, mat in enumerate(materials):
        m_name = mat.get("name") or f"material_{mat_i}"
        pbr = mat.get("pbrMetallicRoughness", {})
        base = pbr.get("baseColorFactor", [1.0, 1.0, 1.0, 1.0])
        r = _lin_to_srgb_byte(base[0])
        g = _lin_to_srgb_byte(base[1])
        b = _lin_to_srgb_byte(base[2])
        has_mr_tex = "metallicRoughnessTexture" in pbr
        # glTF 2.0 spec: omitted metallicFactor / roughnessFactor default to 1.0 when textured
        metallic = float(pbr.get("metallicFactor", 1.0 if has_mr_tex else 0.0))
        roughness = float(pbr.get("roughnessFactor", 1.0 if has_mr_tex else 0.5))
        spec: dict[str, Any] = {
            "name": m_name,
            "gltfMaterialName": m_name,
            "albedoColor": f"#{r:02x}{g:02x}{b:02x}",
            "metallic": round(metallic, 3),
            "roughness": round(roughness, 3),
        }
        em_f = mat.get("emissiveFactor")
        if isinstance(em_f, list) and len(em_f) >= 3 and max(float(em_f[0]), float(em_f[1]), float(em_f[2])) > 1e-4:
            spec["emissiveColor"] = f"#{_lin_to_srgb_byte(em_f[0]):02x}{_lin_to_srgb_byte(em_f[1]):02x}{_lin_to_srgb_byte(em_f[2]):02x}"
            ext = mat.get("extensions", {})
            em_ext = ext.get("KHR_materials_emissive_strength", {}) if isinstance(ext, dict) else {}
            spec["emissiveIntensity"] = round(float(em_ext.get("emissiveStrength", 1.0)), 3)
        ext = mat.get("extensions", {})
        if isinstance(ext, dict) and isinstance(ext.get("KHR_materials_ior"), dict):
            spec["ior"] = round(float(ext["KHR_materials_ior"].get("ior", 1.5)), 3)
        alpha = float(base[3]) if len(base) >= 4 else 1.0
        alpha_mode = mat.get("alphaMode", "OPAQUE")
        if alpha_mode == "MASK":
            spec["transparencyMode"] = "alphaTest"
            spec["alphaCutoff"] = round(float(mat.get("alphaCutoff", 0.5)), 3)
        elif alpha_mode == "BLEND" or alpha < 0.99:
            spec["transparencyMode"] = "alphaBlend"
            spec["alpha"] = round(alpha, 3)
        if mat.get("doubleSided"):
            spec["doubleSided"] = True
        mnames = mat_idx_to_mesh_names.get(mat_i, [])
        if mnames:
            spec["meshNames"] = mnames
        mat_specs.append(spec)
    return layer_children, mat_specs


def _import_glb_to_collection(asset_col: Any, glb_path: Path) -> list[Any]:
    """Import an existing GLB into `asset_col` without modifying the GLB on disk."""
    import bpy

    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(glb_path))
    imported = [o for o in bpy.data.objects if o not in before]
    for o in imported:
        for c in list(o.users_collection):
            c.objects.unlink(o)
        asset_col.objects.link(o)
    return imported


def build_single_asset(
    asset_col: Any,
    slug: str,
    item_id: str,
    size: tuple[float, float, float],
    glb_path: Path,
    *,
    inplace_out_path: Path | None = None,
    thumbs_only: bool = False,
) -> tuple[list[Any], bool]:
    """
    Build or enhance one asset into `asset_col`.
    Returns `(mesh_objs, already_exported)`.
    """
    if thumbs_only or (slug, item_id) in THUMB_ONLY_GLBS:
        return _import_glb_to_collection(asset_col, glb_path), True

    from hd_buildings import build_building_asset
    from hd_interior_medical_dc import (
        build_agri_asset,
        build_datacenter_asset,
        build_interior_or_furniture_asset,
        build_medical_asset,
        build_sample_or_sprite_asset,
    )
    from hd_military import build_military_asset
    from hd_outdoor_traffic import build_outdoor_asset, build_traffic_kit_asset
    from hd_people_animals import build_flagship_hd_cat, build_people_animals_asset
    from hd_preserved_remaster import (
        build_hd_rock_asset,
        enhance_preserved_glb_inplace,
    )
    from hd_vegetation_crops import build_crop_asset, build_vegetation_asset
    from hd_vehicles import build_vehicle_asset

    if slug == "vegetation":
        return build_vegetation_asset(asset_col, item_id, size), False
    if slug == "crops-kit":
        return build_crop_asset(asset_col, item_id, size), False
    if slug == "buildings":
        return build_building_asset(asset_col, item_id, size), False
    if slug == "vehicles":
        return build_vehicle_asset(asset_col, item_id, size), False
    if slug == "outdoor":
        return build_outdoor_asset(asset_col, item_id, size), False
    if slug == "traffic-kit":
        return build_traffic_kit_asset(asset_col, item_id, size), False
    if slug in ("furniture", "interior-kit"):
        return build_interior_or_furniture_asset(asset_col, item_id, size), False
    if slug == "datacenter-kit":
        return build_datacenter_asset(asset_col, item_id, size), False
    if slug == "medical-kit":
        return build_medical_asset(asset_col, item_id, size), False
    if slug == "agri-kit":
        return build_agri_asset(asset_col, item_id, size), False
    if slug in ("samples", "sprites"):
        return build_sample_or_sprite_asset(asset_col, slug, item_id, size), False
    if slug == "military-kit":
        return build_military_asset(asset_col, item_id, size), False
    if slug == "ai-samples":
        if item_id == "cat":
            return build_flagship_hd_cat(asset_col, size), False
        if item_id == "bus":
            return build_vehicle_asset(asset_col, "bus", size), False
        return build_building_asset(asset_col, "villa", size), False
    if slug == "environment":
        # rock-1..rock-12 (mountain-a/b skipped above)
        return build_hd_rock_asset(asset_col, item_id, glb_path, size), False
    if slug == "people-animals":
        return build_people_animals_asset(asset_col, item_id, size), False
    if slug in ("equipment", "traffic", "industrial-kit"):
        target_out = inplace_out_path or glb_path
        if target_out != glb_path:
            target_out.parent.mkdir(parents=True, exist_ok=True)
            target_out.write_bytes(glb_path.read_bytes())
        objs = enhance_preserved_glb_inplace(asset_col, slug, item_id, target_out)
        return objs, True

    raise ValueError(f"Unhandled slug: {slug}/{item_id}")


def run_worker_batch(
    items: list[dict[str, Any]],
    *,
    prototype_dir: Path | None = None,
    thumb_res: int = 180,
    thumbs_only: bool = False,
) -> None:
    import bpy
    from hd_core import clear_asset_collection, export_glb, frame_camera, setup_studio_scene

    scene, rig = setup_studio_scene(res=thumb_res)
    asset_col = rig["asset_col"]
    t0 = time.time()

    for idx, it in enumerate(items, start=1):
        slug = it["slug"]
        item_id = it["id"]
        if (slug, item_id) in SKIP_EXACT_GLBS:
            continue

        sz_raw = it.get("approxSizeMeters", [1.5, 1.5, 1.5])
        size = (float(sz_raw[0]), float(sz_raw[1]), float(sz_raw[2]))
        glb_src = GLB_DIR / slug / f"{item_id}.glb"
        if prototype_dir is not None:
            glb_out = prototype_dir / "glb" / slug / f"{item_id}.glb"
            thumb_out = prototype_dir / "thumbs" / f"{slug}__{item_id}.png"
            scene.render.image_settings.file_format = "PNG"
        else:
            glb_out = glb_src
            rel_thumb = it.get("thumbUrl", f"/kits/modellib/thumbs/{slug}/{item_id}.webp").replace("/kits/modellib/", "")
            thumb_out = MODELLIB_DIR / rel_thumb
            scene.render.image_settings.file_format = "PNG" if thumb_out.suffix.lower() == ".png" else "WEBP"

        if not thumbs_only:
            glb_out.parent.mkdir(parents=True, exist_ok=True)
        thumb_out.parent.mkdir(parents=True, exist_ok=True)

        clear_asset_collection(asset_col, purge_images=thumbs_only)
        objs, already_exported = build_single_asset(
            asset_col,
            slug,
            item_id,
            size,
            glb_src,
            inplace_out_path=glb_out if prototype_dir is not None else None,
            thumbs_only=thumbs_only,
        )
        if not already_exported and not thumbs_only:
            export_glb(objs, glb_out, export_animations=False)

        # Crisp 3/4 studio framing (face-on slight angle for flat traffic signs/screens/sprites; front-3/4 for humans/animals)
        is_flat_front = (
            slug == "sprites"
            or item_id.startswith("tk-sign-")
            or item_id in ("warning-sign", "sign-01", "dc-monitoring-wall", "int-projector-screen", "other-billboard-t", "phone")
        )
        is_slim_lamp = slug == "traffic" and item_id in ("road-lamp", "regular-lamp", "park-lamp")
        if slug == "people-animals" and item_id in ("operator", "cleanroom-suit", "suit-man", "male-student", "female-student"):
            vdir = (0.34, -0.94, 0.14)
        elif slug == "people-animals" and item_id == "eagle":
            vdir = (0.55, -0.68, 0.72)
        elif slug == "people-animals" and item_id == "goldfish":
            vdir = (0.52, -0.82, 0.28)
        elif (slug, item_id) in THUMB_ONLY_GLBS:
            vdir = (0.76, 0.78, 0.36)
        elif is_slim_lamp:
            vdir = (0.52, -0.84, 0.18)
        elif is_flat_front:
            vdir = (0.28, -0.94, 0.22)
        else:
            vdir = (0.68, -0.84, 0.42)

        scene.view_settings.exposure = 1.05 if is_slim_lamp else 0.22
        frame_camera(rig, objs, view_dir_tuple=vdir, light_boost=4.5 if is_slim_lamp else 1.0)
        scene.render.filepath = str(thumb_out)
        bpy.ops.render.render(write_still=True)

        if idx % 20 == 0 or idx == len(items):
            print(f"[hd-remaster] {idx}/{len(items)} ({slug}/{item_id}) elapsed={time.time() - t0:.1f}s", flush=True)


def sync_all_manifests() -> None:
    """Refresh layerTree & materials in the 15 non-preserved category manifests and verify 100% root manifest integrity."""
    root_path = MODELLIB_DIR / "manifest.json"
    root_m = json.loads(root_path.read_text(encoding="utf-8"))

    for cat in root_m["categories"]:
        slug = cat["slug"]
        if slug in PRESERVED_MANIFEST_SLUGS:
            # Keep hand-curated live ShanHaiBi v4.7.14 manifests 100% intact!
            continue
        ref_path = REF_DIR / slug / "manifest.json"
        mdata = json.loads(ref_path.read_text(encoding="utf-8"))
        for it in mdata.get("items", []):
            item_id = it["id"]
            if (slug, item_id) in SKIP_EXACT_GLBS or (slug, item_id) in THUMB_ONLY_GLBS:
                continue
            glb_abs = GLB_DIR / slug / f"{item_id}.glb"
            if glb_abs.exists():
                layers, mats = parse_glb_summary(glb_abs)
                if layers:
                    it["layerTree"] = [{"name": it["name"], "type": "库模型", "children": layers}]
                if mats:
                    it["materials"] = mats
                it["description"] = f"{mdata.get('subGroup', '模型库')} · {mdata.get('category', '')}（{it['name']}，Blender 5.3.1 HD PBR多部件纹理GLB）"
        ref_path.write_text(json.dumps(mdata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Verify 100% disk coverage & zero orphans
    seen_glbs: set[str] = set()
    for it in root_m["items"]:
        rel_glb = it["glbUrl"].replace("/kits/modellib/", "")
        rel_thumb = it["thumbUrl"].replace("/kits/modellib/", "")
        assert (MODELLIB_DIR / rel_glb).exists(), f"Missing GLB: {rel_glb}"
        assert (MODELLIB_DIR / rel_thumb).exists(), f"Missing thumb: {rel_thumb}"
        seen_glbs.add(it["glbUrl"])

    disk_glbs = {f"/kits/modellib/glb/{p.relative_to(GLB_DIR).as_posix()}" for p in GLB_DIR.rglob("*.glb")}
    assert disk_glbs == seen_glbs, f"Manifest/disk mismatch: extra_disk={disk_glbs - seen_glbs}, extra_manifest={seen_glbs - disk_glbs}"

    root_m["generatedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    root_path.write_text(json.dumps(root_m, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[manifest-sync] Verified & synced all {len(root_m['items'])} GLBs across {len(root_m['categories'])} categories!", flush=True)


def _tex_cache_ready(cache_dir: Path) -> bool:
    """Verify synthetic PBR, GB 5768 decals, and Poly Haven CC0 photogrammetry caches are ready."""
    asset_cache = Path(os.environ.get("DT_ASSET_CACHE", "/tmp/dt_modellib_assets"))
    sentinels = (
        cache_dir / "detail_leaf_vein_normal.png",
        cache_dir / "bark_oak_albedo.jpg",
        cache_dir / "leaf_ginkgo_rgba.png",
        cache_dir / "leaf_crop_green_orm.png",  # Final file written by pbr_textures.py
        cache_dir / "sign_roundabout.png",
        cache_dir / "poi_metro.png",  # Final file written by graphic_decals.py
        cache_dir / "ph_oak_veneer_01_albedo.jpg",
        asset_cache / "polyhaven_models" / "fire_hydrant" / ".ready",
        asset_cache / "human_base_meshes" / "human-base-meshes-bundle-v1.4.1" / "human_base_meshes_bundle.blend",
    )
    return all(p.is_file() and p.stat().st_size > 0 for p in sentinels)


def ensure_tex_cache(force: bool = False) -> None:
    """Ensure `/tmp/dt_modellib_tex_cache` & `/tmp/dt_modellib_assets` are completely populated (process-safe)."""
    cache_dir = Path(os.environ.get("DT_TEX_CACHE", "/tmp/dt_modellib_tex_cache"))
    if not force and _tex_cache_ready(cache_dir):
        return

    cache_dir.mkdir(parents=True, exist_ok=True)
    lock_path = cache_dir / ".tex_cache.lock"
    with open(lock_path, "w", encoding="utf-8") as lock_file:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        try:
            if not force and _tex_cache_ready(cache_dir):
                return
            import bpy

            blender_bin = bpy.app.binary_path
            print("[tex-cache] Synthesizing PBR texture library, GB 5768 decals & Poly Haven CC0 assets...", flush=True)
            subprocess.run(
                [blender_bin, "--background", "--python", str(SCRIPT_DIR / "pbr_textures.py")],
                check=True,
            )
            subprocess.run(
                ["python3", str(SCRIPT_DIR / "graphic_decals.py")],
                check=True,
            )
            subprocess.run(
                ["python3", str(SCRIPT_DIR / "fetch_polyhaven_assets.py")],
                check=True,
            )
            if not _tex_cache_ready(cache_dir):
                raise RuntimeError(f"Texture/asset cache incomplete after synthesis in {cache_dir}")
        finally:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


def main() -> None:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--prototype", action="store_true", help="Build 20 hero showcase items into /tmp/hd_proto for visual QA")
    parser.add_argument("--worker", action="store_true")
    parser.add_argument("--slugs", type=str, default="")
    parser.add_argument("--exclude-slugs", type=str, default="", help="Comma-separated slugs to skip")
    parser.add_argument(
        "--skip-hero-bmesh",
        action="store_true",
        help="Skip HERO_MCP_SLUGS (people-animals, ai-samples, vehicles, military-kit) to avoid procedural bmesh overwrite",
    )
    parser.add_argument("--ids", type=str, default="")
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--manifests-only", action="store_true")
    parser.add_argument(
        "--thumbs-only",
        action="store_true",
        help="Re-render studio thumbnails directly from existing on-disk GLBs without modifying any GLB or manifest",
    )
    parser.add_argument("--regen-textures", action="store_true")
    args = parser.parse_args(argv)

    if args.manifests_only:
        sync_all_manifests()
        return

    all_items = load_all_manifest_items()

    excluded_slugs = {s for s in args.exclude_slugs.split(",") if s}
    if args.skip_hero_bmesh:
        excluded_slugs |= HERO_MCP_SLUGS

    # Always ensure texture cache when generating GLBs (even for standalone `--worker` invocations).
    # `--thumbs-only` renders existing embedded-texture GLBs and needs no synthesis cache.
    if not args.thumbs_only:
        ensure_tex_cache(force=args.regen_textures)

    if args.prototype:
        proto_set = set(PROTOTYPE_ITEMS)
        batch = [
            it for it in all_items
            if (it["slug"], it["id"]) in proto_set and it["slug"] not in excluded_slugs
        ]
        # Preserve PROTOTYPE_ITEMS ordering
        order = {k: i for i, k in enumerate(PROTOTYPE_ITEMS)}
        batch.sort(key=lambda it: order[(it["slug"], it["id"])])
        proto_dir = Path("/tmp/hd_proto")
        run_worker_batch(batch, prototype_dir=proto_dir, thumb_res=280, thumbs_only=args.thumbs_only)
        print(f"[prototype] Finished {len(batch)} hero items in {proto_dir}")
        return

    if args.worker:
        slug_filter = {s for s in args.slugs.split(",") if s}
        id_filter = {s for s in args.ids.split(",") if s}
        batch = [
            it for it in all_items
            if it["slug"] not in excluded_slugs
            and (not slug_filter or it["slug"] in slug_filter)
            and (not id_filter or it["id"] in id_filter)
        ]
        run_worker_batch(batch, prototype_dir=None, thumb_res=180, thumbs_only=args.thumbs_only)
        return

    # Orchestrate parallel Blender workers across category buckets
    import bpy

    blender_bin = bpy.app.binary_path
    slug_filter = {s for s in args.slugs.split(",") if s}
    id_filter = {s for s in args.ids.split(",") if s}
    by_slug: dict[str, list[dict[str, Any]]] = {}
    for it in all_items:
        if (it["slug"], it["id"]) in SKIP_EXACT_GLBS:
            continue
        if it["slug"] in excluded_slugs:
            continue
        if slug_filter and it["slug"] not in slug_filter:
            continue
        if id_filter and it["id"] not in id_filter:
            continue
        by_slug.setdefault(it["slug"], []).append(it)

    if not by_slug:
        print("[orchestrator] Nothing matched filter; exiting cleanly.", flush=True)
        return

    n_workers = max(1, min(args.workers, len(by_slug)))
    buckets: list[list[str]] = [[] for _ in range(n_workers)]
    loads = [0] * n_workers
    for slug, items in sorted(by_slug.items(), key=lambda kv: -len(kv[1])):
        idx = min(range(n_workers), key=lambda i: loads[i])
        buckets[idx].append(slug)
        loads[idx] += len(items)

    mode_label = "thumbs-only" if args.thumbs_only else "HD remaster"
    print(f"[orchestrator] Launching {n_workers} Blender 5.3.1 {mode_label} workers across {sum(loads)} assets: {loads}", flush=True)
    t_start = time.time()
    procs: list[subprocess.Popen[bytes]] = []
    for i, slist in enumerate(buckets):
        if not slist:
            continue
        cmd = [
            blender_bin,
            "--background",
            "--python-exit-code",
            "1",
            "--python",
            str(Path(__file__).resolve()),
            "--",
            "--worker",
            "--slugs",
            ",".join(slist),
        ]
        if args.ids:
            cmd.extend(["--ids", args.ids])
        if args.thumbs_only:
            cmd.append("--thumbs-only")
        procs.append(subprocess.Popen(cmd))

    for i, p in enumerate(procs):
        rc = p.wait()
        if rc != 0:
            raise RuntimeError(f"Blender HD worker {i} exited with code {rc}")

    if not args.thumbs_only:
        sync_all_manifests()
    print(f"[orchestrator] COMPLETE ({mode_label}): processed {sum(loads)} assets in {time.time() - t_start:.1f}s!", flush=True)


if __name__ == "__main__":
    main()
