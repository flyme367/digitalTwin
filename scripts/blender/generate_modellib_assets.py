#!/usr/bin/env python3
"""
Blender 5.3.1 headless pipeline for M3 (`项目制作 · Blender 3D模型库 & 模板扩充`, R2).

Usage:
  /Applications/Blender.app/Contents/MacOS/Blender --background --python scripts/blender/generate_modellib_assets.py

Generates:
  - 13 migrated /kits/assets/*.glb models into backend‌/kits/modellib/glb/{buildings,vegetation}/
  - 523 new multi-part PBR GLB models across 12 gap categories (Y-up, originAtBase=true, no Draco)
  - 536 studio-lit 180x180 WebP thumbnails (EEVEE)
  - All 20 backend‌/kits/modellib/reference/<slug>/manifest.json files
  - Unified root backend‌/kits/modellib/manifest.json indexing 100% of GLBs on disk
"""
from __future__ import annotations

import argparse
import datetime
import json
import math
import os
import re
import struct
import subprocess
import sys
from pathlib import Path
from typing import Any

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
BACKEND_DIR = REPO_ROOT / "backend\u200c"
MODELLIB_DIR = BACKEND_DIR / "kits" / "modellib"
GLB_DIR = MODELLIB_DIR / "glb"
THUMBS_DIR = MODELLIB_DIR / "thumbs"
REF_DIR = MODELLIB_DIR / "reference"
CATALOG_TS = BACKEND_DIR / "editor" / "src" / "lib" / "twin3dCatalog.ts"

if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from asset_specs import CATEGORY_META, AssetSpec, build_all_generation_specs


def parse_glb_summary(glb_path: Path) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Read GLTF JSON chunk from a GLB to populate layerTree and materials metadata."""
    data = glb_path.read_bytes()
    if len(data) < 20 or data[:4] != b"glTF":
        return [], []
    json_len = struct.unpack("<I", data[12:16])[0]
    gltf = json.loads(data[20 : 20 + json_len].decode("utf-8"))

    nodes = gltf.get("nodes", [])
    meshes = gltf.get("meshes", [])
    materials = gltf.get("materials", [])

    layer_children: list[dict[str, Any]] = []
    for n in nodes:
        if "mesh" in n and n.get("name"):
            m_idx = n["mesh"]
            prim_count = len(meshes[m_idx].get("primitives", [])) if m_idx < len(meshes) else 0
            if prim_count > 1:
                prims = [{"name": f"{n['name']}_primitive{i}", "type": "内联库高性能模型"} for i in range(prim_count)]
                layer_children.append({"name": n["name"], "type": "内联库模型节点", "children": prims})
            else:
                layer_children.append({"name": n["name"], "type": "内联库高性能模型"})

    mat_specs: list[dict[str, Any]] = []
    for mat in materials:
        m_name = mat.get("name") or "material"
        pbr = mat.get("pbrMetallicRoughness", {})
        base = pbr.get("baseColorFactor", [0.8, 0.82, 0.85, 1.0])
        r = max(0, min(255, round(pow(max(base[0], 0.0), 1 / 2.2) * 255)))
        g = max(0, min(255, round(pow(max(base[1], 0.0), 1 / 2.2) * 255)))
        b = max(0, min(255, round(pow(max(base[2], 0.0), 1 / 2.2) * 255)))
        mat_specs.append({
            "name": m_name,
            "gltfMaterialName": m_name,
            "albedoColor": f"#{r:02x}{g:02x}{b:02x}",
            "metallic": round(float(pbr.get("metallicFactor", 0.0)), 3),
            "roughness": round(float(pbr.get("roughnessFactor", 0.5)), 3),
        })
    return layer_children, mat_specs


def setup_studio_scene() -> tuple[Any, dict[str, Any]]:
    import bmesh
    import bpy
    from mathutils import Vector

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = 12
    scene.render.resolution_x = 180
    scene.render.resolution_y = 180
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.quality = 88

    # Crisp AgX/Standard studio color management
    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        scene.view_settings.view_transform = "Standard"
    scene.view_settings.exposure = 0.25

    # Studio Environment: bright sky-gradient IBL for PBR reflections + clean #2b3442 camera backdrop
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    mix = nt.nodes.new("ShaderNodeMixShader")
    lp = nt.nodes.new("ShaderNodeLightPath")

    bg_cam = nt.nodes.new("ShaderNodeBackground")
    bg_cam.inputs["Color"].default_value = (0.025, 0.036, 0.056, 1.0)  # ~#2c3542 sRGB mid-slate
    bg_cam.inputs["Strength"].default_value = 1.0

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    sep_xyz = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.14, 0.18, 0.24, 1.0)
    ramp.color_ramp.elements[1].position = 0.65
    ramp.color_ramp.elements[1].color = (0.78, 0.86, 0.96, 1.0)
    bg_ibl = nt.nodes.new("ShaderNodeBackground")
    bg_ibl.inputs["Strength"].default_value = 1.75

    nt.links.new(tex_coord.outputs["Generated"], sep_xyz.inputs["Vector"])
    nt.links.new(sep_xyz.outputs["Z"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bg_ibl.inputs["Color"])
    nt.links.new(lp.outputs["Is Camera Ray"], mix.inputs["Fac"])
    nt.links.new(bg_ibl.outputs["Background"], mix.inputs[1])
    nt.links.new(bg_cam.outputs["Background"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])

    rig_col = bpy.data.collections.new("StudioRig")
    scene.collection.children.link(rig_col)

    def add_light(name: str, ltype: str, energy: float, color=(1.0, 1.0, 1.0)):
        ld = bpy.data.lights.new(name, type=ltype)
        ld.energy = energy
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        rig_col.objects.link(lo)
        return lo

    key_light = add_light("KeyLight", "SUN", 4.2, (1.0, 0.98, 0.94))
    key_light.rotation_euler = (0.68, 0.25, 0.58)
    fill_light = add_light("FillLight", "AREA", 180.0, (0.85, 0.92, 1.0))
    rim_light = add_light("RimLight", "AREA", 220.0, (0.98, 0.98, 1.0))
    top_light = add_light("TopSoftbox", "AREA", 160.0, (0.96, 0.98, 1.0))

    # Subtle matte studio pedestal disc for contact shadow grounding
    bm_disc = bmesh.new()
    bmesh.ops.create_cone(bm_disc, cap_ends=True, cap_tris=False, segments=32, radius1=1.0, radius2=1.0, depth=0.02)
    disc_mesh = bpy.data.meshes.new("StudioFloor")
    bm_disc.to_mesh(disc_mesh)
    bm_disc.free()
    disc_mat = bpy.data.materials.new("StudioFloorMat")
    disc_mat.use_nodes = True
    disc_bsdf = disc_mat.node_tree.nodes.get("Principled BSDF")
    if disc_bsdf:
        disc_bsdf.inputs["Base Color"].default_value = (0.020, 0.028, 0.044, 1.0)
        disc_bsdf.inputs["Roughness"].default_value = 0.92
    disc_mesh.materials.append(disc_mat)
    studio_disc = bpy.data.objects.new("StudioFloor", disc_mesh)
    rig_col.objects.link(studio_disc)

    cam_data = bpy.data.cameras.new("StudioCam")
    cam_data.lens = 45.0
    cam_data.sensor_width = 36.0
    cam_data.clip_start = 0.02
    cam_data.clip_end = 500.0
    cam_obj = bpy.data.objects.new("StudioCam", cam_data)
    rig_col.objects.link(cam_obj)
    scene.camera = cam_obj

    asset_col = bpy.data.collections.new("AssetTemp")
    scene.collection.children.link(asset_col)
    return scene, {
        "cam": cam_obj,
        "asset_col": asset_col,
        "key": key_light,
        "fill": fill_light,
        "rim": rim_light,
        "top": top_light,
        "disc": studio_disc,
        "Vector": Vector,
    }


def frame_camera(rig: dict[str, Any], objs: list[Any]) -> None:
    Vector = rig["Vector"]
    cam_obj = rig["cam"]
    fill_light = rig["fill"]
    rim_light = rig["rim"]
    top_light = rig["top"]
    studio_disc = rig["disc"]

    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    corners: list[Any] = []
    for obj in objs:
        for co in obj.bound_box:
            wc = obj.matrix_world @ Vector(co)
            corners.append(wc)
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)

    center = (min_v + max_v) * 0.5
    extent = max_v - min_v
    max_dim = max(extent.x, extent.y, extent.z, 0.25)

    # 3/4 hero isometric viewing direction
    view_dir = Vector((0.76, -0.82, 0.44)).normalized()
    cam_rot = (-view_dir).to_track_quat("-Z", "Y").to_matrix()
    cam_right = cam_rot @ Vector((1.0, 0.0, 0.0))
    cam_up = cam_rot @ Vector((0.0, 1.0, 0.0))

    # Project bounding box onto camera right/up/depth to fill ~78% of the square 180x180 frame
    half_w = max(abs((c - center).dot(cam_right)) for c in corners)
    half_h = max(abs((c - center).dot(cam_up)) for c in corners)
    half_d = max(abs((c - center).dot(view_dir)) for c in corners)
    half_fov = math.atan(cam_obj.data.sensor_width / (2.0 * cam_obj.data.lens))
    fill_ratio = 0.78
    req_dist = max(half_w, half_h) / (math.tan(half_fov) * fill_ratio) + half_d * 0.9

    eye = center + view_dir * req_dist
    cam_obj.location = eye
    cam_obj.rotation_euler = (-view_dir).to_track_quat("-Z", "Y").to_euler()

    # Scale studio pedestal disc & 3-point lights dynamically to match asset size
    disc_r = max(extent.x, extent.y, 0.5) * 1.15
    studio_disc.scale = (disc_r, disc_r, 1.0)
    studio_disc.location = (center.x, center.y, min_v.z - 0.012)

    def place_area(light_obj: Any, offset_dir: Any, energy_scale: float, size_scale: float) -> None:
        pos = center + offset_dir * (req_dist * 1.05)
        light_obj.location = pos
        light_obj.data.size = req_dist * size_scale
        light_obj.data.energy = (req_dist ** 2) * energy_scale
        light_obj.rotation_euler = (center - pos).to_track_quat("-Z", "Y").to_euler()

    place_area(fill_light, Vector((-0.92, -0.78, 0.65)).normalized(), 4.2, 0.95)
    place_area(rim_light, Vector((0.55, 0.98, 0.80)).normalized(), 5.0, 0.85)
    place_area(top_light, Vector((0.10, -0.25, 1.15)).normalized(), 3.2, 1.05)


def clear_asset_collection(asset_col: Any) -> None:
    import bpy

    for obj in list(asset_col.objects):
        mesh = obj.data if obj.type == "MESH" else None
        bpy.data.objects.remove(obj, do_unlink=True)
        if mesh and mesh.users == 0:
            bpy.data.meshes.remove(mesh)
    for mat in list(bpy.data.materials):
        if mat.name.startswith("MAT_") and mat.users == 0:
            bpy.data.materials.remove(mat)


def run_generation_batch(specs: list[AssetSpec]) -> None:
    import bpy
    from mesh_builders import build_asset_in_collection

    scene, rig = setup_studio_scene()
    asset_col = rig["asset_col"]

    for idx, spec in enumerate(specs, start=1):
        clear_asset_collection(asset_col)
        objs = build_asset_in_collection(asset_col, spec)

        glb_out = GLB_DIR / spec.slug / f"{spec.item_id}.glb"
        thumb_out = THUMBS_DIR / spec.slug / f"{spec.item_id}.webp"
        glb_out.parent.mkdir(parents=True, exist_ok=True)
        thumb_out.parent.mkdir(parents=True, exist_ok=True)

        # Select only objects in asset_col for export (never StudioRig!)
        bpy.ops.object.select_all(action="DESELECT")
        for o in objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]

        bpy.ops.export_scene.gltf(
            filepath=str(glb_out),
            export_format="GLB",
            use_selection=True,
            export_yup=True,
            export_apply=True,
            export_materials="EXPORT",
            export_texcoords=True,
            export_normals=True,
            export_draco_mesh_compression_enable=False,
        )

        # Render 180x180 WebP studio thumbnail with dynamic framing & scaled lights
        frame_camera(rig, objs)
        scene.render.filepath = str(thumb_out)
        bpy.ops.render.render(write_still=True)

        if idx % 25 == 0 or idx == len(specs):
            print(f"[blender-gen] {idx}/{len(specs)} ({spec.slug}/{spec.item_id}.glb)")


def _parse_existing_catalog_ts() -> dict[str, list[dict[str, Any]]]:
    """Extract existing non-manifest presets from twin3dCatalog.ts grouped by slug."""
    txt = CATALOG_TS.read_text(encoding="utf-8")
    by_slug: dict[str, list[dict[str, Any]]] = {}

    # 1. AI samples
    for aid, nm, sz, stem in [
        ("3d-ai-cat", "猫咪", [0.8, 0.9, 1.1], "cat"),
        ("3d-ai-bus", "公交车", [2.2, 2.7, 6.4], "bus"),
        ("3d-ai-villa", "别墅", [5.0, 4.7, 4.2], "villa"),
    ]:
        by_slug.setdefault("ai-samples", []).append({
            "id": stem,
            "legacyPresetId": aid,
            "name": nm,
            "tertiaryTag": "",
            "premium": False,
            "thumb": f"thumbs/ai-samples/{stem}.webp",
            "glbUrl": f"glb/ai-samples/{stem}.glb",
            "approxSizeMeters": sz,
            "description": f"AI建模本地样例模型（{nm}，真实 PBR GLB 三维样例模型）",
        })

    # 2. Compact vegetation tuple block: ["3d-lib-veg-...", "name", "tag", "slug", [c], [s]]
    veg_pat = re.compile(
        r'\["([^"]+)",\s*"([^"]+)",\s*"([^"]+)",\s*"([^"]+)",\s*\[[^\]]+\],\s*\[([^\]]+)\]'
    )
    for m in veg_pat.finditer(txt):
        pid, nm, ttag, stem, sz_str = m.groups()
        sz = [float(x.strip()) for x in sz_str.split(",")]
        by_slug.setdefault("vegetation", []).append({
            "id": stem,
            "legacyPresetId": pid,
            "name": nm,
            "tertiaryTag": ttag,
            "premium": True,
            "thumb": f"thumbs/vegetation/{stem}.webp",
            "glbUrl": f"glb/vegetation/{stem}.glb",
            "approxSizeMeters": sz,
            "description": f"模型库 · 植被预置三维构件（{nm}）",
        })

    # 3. Object-literal SYNCED_MODEL_SPECS entries with /kits/modellib/glb/<slug>/<stem>.glb
    obj_pat = re.compile(
        r'\{\s*id:\s*"([^"]+)",\s*name:\s*"([^"]+)",\s*subGroup:\s*"([^"]+)",\s*subCategory:\s*"([^"]+)"'
        r'(?:,\s*tertiaryTag:\s*"([^"]+)")?[^}]*?size:\s*\[([^\]]+)\][^}]*?assetUrl:\s*"(/kits/modellib/glb/([^/]+)/([^"]+)\.glb)"'
        r'(?:,\s*thumbnailUrl:\s*"([^"]+)")?(?:,\s*vipBadge:\s*(true|false))?',
        re.S,
    )
    seen_pairs: set[tuple[str, str]] = set()
    for it_list in by_slug.values():
        for it in it_list:
            seen_pairs.add((it["glbUrl"], it["id"]))

    for m in obj_pat.finditer(txt):
        pid, nm, subgrp, subcat, ttag, sz_str, asset_url, slug, stem, thumb_url, vip_str = m.groups()
        rel_glb = f"glb/{slug}/{stem}.glb"
        if (rel_glb, stem) in seen_pairs:
            continue
        seen_pairs.add((rel_glb, stem))
        sz = [float(x.strip()) for x in sz_str.split(",")]
        rel_thumb = thumb_url.replace("/kits/modellib/", "") if thumb_url else f"thumbs/{slug}/{stem}.webp"
        by_slug.setdefault(slug, []).append({
            "id": stem,
            "legacyPresetId": pid,
            "name": nm,
            "tertiaryTag": ttag or "",
            "premium": vip_str != "false",
            "thumb": rel_thumb,
            "glbUrl": rel_glb,
            "approxSizeMeters": sz,
            "description": f"{subgrp} · {subcat}预置三维构件（{nm}）",
        })

    return by_slug


def build_all_manifests(gen_specs: list[AssetSpec]) -> None:
    """Write all 20 reference/<slug>/manifest.json and root modellib/manifest.json."""
    existing_from_ts = _parse_existing_catalog_ts()

    # Preserve these 5 rich hand-curated reference manifests as-is
    PRESERVED_SLUGS = {"equipment", "traffic", "people-animals", "environment", "industrial-kit"}

    specs_by_slug: dict[str, list[AssetSpec]] = {}
    for sp in gen_specs:
        specs_by_slug.setdefault(sp.slug, []).append(sp)

    root_categories: list[dict[str, Any]] = []
    root_items: list[dict[str, Any]] = []
    seen_glb_urls: set[str] = set()

    for slug, (cat_label, sub_group, tertiary_tags) in CATEGORY_META.items():
        ref_manifest_path = REF_DIR / slug / "manifest.json"
        if slug in PRESERVED_SLUGS:
            data = json.loads(ref_manifest_path.read_text(encoding="utf-8"))
            items = data.get("items", [])
        else:
            # Start from existing manifest (for vehicles: keeps hatchback-white intact!) or empty
            items = []
            seen_ids: set[str] = set()
            if slug == "vehicles" and ref_manifest_path.exists():
                old = json.loads(ref_manifest_path.read_text(encoding="utf-8"))
                for it in old.get("items", []):
                    items.append(it)
                    seen_ids.add(it["id"])

            # Add existing items from twin3dCatalog.ts
            for ex in existing_from_ts.get(slug, []):
                if ex["id"] in seen_ids:
                    continue
                seen_ids.add(ex["id"])
                glb_abs = MODELLIB_DIR / ex["glbUrl"]
                layers, mats = parse_glb_summary(glb_abs) if glb_abs.exists() else ([], [])
                items.append({
                    "id": ex["id"],
                    "name": ex["name"],
                    "tertiaryTag": ex["tertiaryTag"],
                    "premium": ex["premium"],
                    "thumb": ex["thumb"],
                    "glbUrl": ex["glbUrl"],
                    "approxSizeMeters": ex["approxSizeMeters"],
                    "description": ex["description"],
                    "layerTree": [{"name": ex["name"], "type": "库模型", "children": layers}] if layers else [],
                    "materials": mats,
                    "visualEffects": [],
                    "tags": [t for t in [cat_label, ex["tertiaryTag"], ex["name"], ex["id"]] if t],
                })

            # Add migrated + newly generated Blender specs
            for sp in specs_by_slug.get(slug, []):
                if sp.item_id in seen_ids:
                    continue
                seen_ids.add(sp.item_id)
                rel_glb = f"glb/{slug}/{sp.item_id}.glb"
                rel_thumb = f"thumbs/{slug}/{sp.item_id}.webp"
                glb_abs = MODELLIB_DIR / rel_glb
                layers, mats = parse_glb_summary(glb_abs) if glb_abs.exists() else ([], [])
                entry: dict[str, Any] = {
                    "id": sp.item_id,
                    "name": sp.name,
                    "tertiaryTag": sp.tertiary_tag,
                    "premium": sp.premium,
                    "thumb": rel_thumb,
                    "glbUrl": rel_glb,
                    "approxSizeMeters": [round(sp.size[0], 3), round(sp.size[1], 3), round(sp.size[2], 3)],
                    "description": f"{sub_group} · {cat_label}（{sp.name}，Blender 5.3.1 PBR多部件GLB）",
                    "layerTree": [{"name": sp.name, "type": "库模型", "children": layers}] if layers else [],
                    "materials": mats,
                    "visualEffects": [],
                    "tags": [t for t in [sub_group, cat_label, sp.tertiary_tag, sp.name, sp.item_id] if t],
                }
                if sp.legacy_asset_url:
                    entry["referenceGlbUrl"] = sp.legacy_asset_url
                if sp.existing_preset_id:
                    entry["existingPresetId"] = sp.existing_preset_id
                items.append(entry)

            ref_manifest_path.parent.mkdir(parents=True, exist_ok=True)
            manifest_payload = {
                "category": cat_label,
                "subGroup": sub_group,
                "slug": slug,
                "tertiaryTags": tertiary_tags,
                "items": items,
            }
            ref_manifest_path.write_text(
                json.dumps(manifest_payload, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )

        # Normalize for root manifest index
        cat_count = 0
        for it in items:
            raw_glb = it.get("glbUrl") or f"glb/{slug}/{it['id']}.glb"
            if not raw_glb.startswith("glb/"):
                raw_glb = f"glb/{slug}/{raw_glb.lstrip('/')}"
            raw_thumb = it.get("thumb") or f"thumbs/{slug}/{it['id']}.webp"
            if not raw_thumb.startswith("thumbs/"):
                raw_thumb = f"thumbs/{slug}/{raw_thumb.lstrip('/')}"
            glb_url = f"/kits/modellib/{raw_glb}"
            thumb_url = f"/kits/modellib/{raw_thumb}"
            assert (MODELLIB_DIR / raw_glb).exists(), f"Missing GLB on disk: {raw_glb}"
            assert (MODELLIB_DIR / raw_thumb).exists(), f"Missing thumb on disk: {raw_thumb}"
            assert glb_url not in seen_glb_urls, f"Duplicate glbUrl in manifests: {glb_url}"
            seen_glb_urls.add(glb_url)
            cat_count += 1
            root_items.append({
                "id": it["id"],
                "name": it["name"],
                "slug": slug,
                "category": cat_label,
                "subGroup": sub_group,
                "tertiaryTag": it.get("tertiaryTag", ""),
                "premium": bool(it.get("premium", False)),
                "glbUrl": glb_url,
                "thumbUrl": thumb_url,
                "approxSizeMeters": it.get("approxSizeMeters", [1.0, 1.0, 1.0]),
            })

        root_categories.append({
            "slug": slug,
            "category": cat_label,
            "subGroup": sub_group,
            "manifestPath": f"reference/{slug}/manifest.json",
            "itemCount": cat_count,
        })

    # Verify 100% disk GLB coverage (0 orphaned GLBs!)
    disk_glbs = {
        f"/kits/modellib/glb/{p.relative_to(GLB_DIR).as_posix()}"
        for p in GLB_DIR.rglob("*.glb")
    }
    missing_from_manifest = disk_glbs - seen_glb_urls
    extra_in_manifest = seen_glb_urls - disk_glbs
    assert not missing_from_manifest, f"Orphaned GLBs on disk: {sorted(missing_from_manifest)[:10]}"
    assert not extra_in_manifest, f"Missing GLBs referenced in manifest: {sorted(extra_in_manifest)[:10]}"

    root_manifest = {
        "version": "4.7.14",
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "totalGlbs": len(root_items),
        "totalCategories": len(root_categories),
        "categories": root_categories,
        "items": root_items,
    }
    (MODELLIB_DIR / "manifest.json").write_text(
        json.dumps(root_manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"[manifest] Root manifest.json written: {len(root_items)} GLBs across {len(root_categories)} categories (100% disk match)")


def main() -> None:
    # Blender passes script args after '--'
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--worker", action="store_true")
    parser.add_argument("--slugs", type=str, default="")
    parser.add_argument("--single-process", action="store_true")
    parser.add_argument("--manifests-only", action="store_true")
    parser.add_argument("--workers", type=int, default=6)
    args = parser.parse_args(argv)

    all_specs = build_all_generation_specs()

    if args.manifests_only:
        build_all_manifests(all_specs)
        return

    if args.worker:
        slug_filter = set(s for s in args.slugs.split(",") if s)
        batch = [s for s in all_specs if not slug_filter or s.slug in slug_filter]
        run_generation_batch(batch)
        return

    if args.single_process:
        run_generation_batch(all_specs)
        build_all_manifests(all_specs)
        return

    # Orchestrate parallel Blender workers across category buckets
    import bpy
    blender_bin = bpy.app.binary_path
    by_slug: dict[str, list[AssetSpec]] = {}
    for s in all_specs:
        by_slug.setdefault(s.slug, []).append(s)

    # Greedy load balancing across workers
    n_workers = max(1, min(args.workers, len(by_slug)))
    buckets: list[list[str]] = [[] for _ in range(n_workers)]
    bucket_loads = [0] * n_workers
    for slug, items in sorted(by_slug.items(), key=lambda kv: -len(kv[1])):
        idx = min(range(n_workers), key=lambda i: bucket_loads[i])
        buckets[idx].append(slug)
        bucket_loads[idx] += len(items)

    print(f"[orchestrator] Launching {n_workers} Blender workers for {len(all_specs)} assets: {bucket_loads}")
    procs: list[subprocess.Popen[bytes]] = []
    for i, slug_list in enumerate(buckets):
        if not slug_list:
            continue
        cmd = [
            blender_bin,
            "--background",
            "--python",
            str(Path(__file__).resolve()),
            "--",
            "--worker",
            "--slugs",
            ",".join(slug_list),
        ]
        procs.append(subprocess.Popen(cmd))

    for i, proc in enumerate(procs):
        rc = proc.wait()
        if rc != 0:
            raise RuntimeError(f"Blender worker {i} failed with exit code {rc}")

    build_all_manifests(all_specs)


if __name__ == "__main__":
    main()
