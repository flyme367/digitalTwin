"""
Poly Haven CC0 Photogrammetry 3D Model Importer, Web-Ready Optimizer & Botanical Tinter
for Blender 5.3.1 HD ModelLib Remaster.

Turns raw Poly Haven CC0 1K glTF scans (trees, foliage, rocks, furniture, outdoor props,
traffic barriers, cameras, HVAC, electronics) into clean, grounded, scale-accurate,
low-draw-call WebGPU/WebGL2 GLB assets (~300-650 KB) with:
  - Zero `KHR_texture_transform` extension dependencies (pure glTF 2.0 core)
  - True `alphaMode: MASK` + `doubleSided: True` botanical foliage (zero WebGL2 alpha sorting artifacts)
  - Connected-island foliage subsampling + centroid scale-preservation (NEVER shreds leaf cards!)
  - Direct PIL 512px texture optimization + pixel-accurate seasonal leaf tinting (gold ginkgo, sakura, maple)
"""
from __future__ import annotations

import hashlib
import math
import os
from collections import deque
from pathlib import Path
from typing import Any

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

ASSET_CACHE = Path(os.environ.get("DT_ASSET_CACHE", "/tmp/dt_modellib_assets"))
PH_MODELS_DIR = ASSET_CACHE / "polyhaven_models"
PH_OPT_TEX_DIR = ASSET_CACHE / "ph_opt_tex"

_OPT_IMG_CACHE: dict[tuple[str, str], bpy.types.Image] = {}


def polyhaven_model_gltf(ph_id: str) -> Path | None:
    mdir = PH_MODELS_DIR / ph_id
    marker = mdir / ".ready"
    if not marker.exists():
        return None
    main_name = marker.read_text(encoding="utf-8").strip()
    p = mdir / main_name
    return p if p.exists() else None


def _is_leaf_material(mat: bpy.types.Material | None) -> bool:
    if not mat:
        return False
    name_l = mat.name.lower()
    if any(k in name_l for k in ("leaf", "leaves", "foliage", "frond", "needle", "petal", "flower", "grass", "fern", "herb", "moss", "sprig", "twig")):
        return True
    if mat.use_nodes and mat.node_tree:
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is not None:
            alpha_in = bsdf.inputs.get("Alpha")
            if alpha_in is not None and alpha_in.is_linked:
                return True
    return False


def _hex_to_rgb255(hex_str: str) -> tuple[int, int, int]:
    h = hex_str.lstrip("#")
    if len(h) != 6:
        return (160, 180, 120)
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))


def _optimize_and_maybe_tint_image(
    img: bpy.types.Image,
    *,
    max_size: int = 512,
    keep_alpha: bool = False,
    tint_hex: str | None = None,
    tint_strength: float = 0.0,
    is_non_color: bool = False,
) -> bpy.types.Image:
    """Downscale Poly Haven 1K/2K textures to web-ready 512px JPEG/PNG & bake seasonal tints via Blender+numpy."""
    import numpy as np

    src_path = Path(bpy.path.abspath(img.filepath)) if img.filepath else None
    if src_path is None or not src_path.is_file():
        return img

    PH_OPT_TEX_DIR.mkdir(parents=True, exist_ok=True)
    eff_max = min(max_size, 384) if is_non_color else max_size
    key_str = f"v3|{src_path.resolve()}|{eff_max}|{int(keep_alpha)}|{tint_hex or ''}|{tint_strength:.2f}|{int(is_non_color)}"
    h = hashlib.md5(key_str.encode("utf-8")).hexdigest()[:12]
    # Check both .jpg and .png cache hits (opaque leaf textures auto-downgrade to compact .jpg!)
    png_path = PH_OPT_TEX_DIR / f"{src_path.stem[:32]}_{h}.png"
    jpg_path = PH_OPT_TEX_DIR / f"{src_path.stem[:32]}_{h}.jpg"
    out_path: Path | None = None
    if is_non_color:
        out_path = png_path
    elif not keep_alpha:
        out_path = jpg_path
    else:
        if png_path.exists() and png_path.stat().st_size > 0:
            out_path = png_path
        elif jpg_path.exists() and jpg_path.stat().st_size > 0:
            out_path = jpg_path

    if out_path is None or not (out_path.exists() and out_path.stat().st_size > 0):
        work = None
        scene_img_set = bpy.context.scene.render.image_settings
        prev_cm = scene_img_set.color_mode
        prev_comp = getattr(scene_img_set, "compression", 15)
        prev_qual = getattr(scene_img_set, "quality", 90)
        try:
            work = img.copy()
            w, h_px = int(work.size[0]), int(work.size[1])
            if w > 0 and h_px > 0 and max(w, h_px) > eff_max:
                ratio = eff_max / float(max(w, h_px))
                nw = max(64, int(round(w * ratio)))
                nh = max(64, int(round(h_px * ratio)))
                work.scale(nw, nh)
                w, h_px = nw, nh

            has_real_alpha = False
            buf = None
            if (keep_alpha or (tint_hex and tint_strength > 0.01 and not is_non_color)) and w > 0 and h_px > 0:
                buf = np.empty(w * h_px * 4, dtype=np.float32)
                work.pixels.foreach_get(buf)
                rgba = buf.reshape((-1, 4))
                if keep_alpha:
                    has_real_alpha = float(rgba[:, 3].min()) < 0.96

                if tint_hex and tint_strength > 0.01 and not is_non_color:
                    tr, tg, tb = _hex_to_rgb255(tint_hex)
                    target = np.array([tr / 255.0, tg / 255.0, tb / 255.0], dtype=np.float32)
                    s = float(max(0.0, min(1.0, tint_strength)))
                    rgb = rgba[:, :3]
                    # Normalize luminance relative to opaque foliage mean with bright shadow floor so
                    # golden ginkgo / pink sakura / crimson maple read vibrantly in WebGPU & WebGL2!
                    lum = np.clip(0.299 * rgb[:, 0] + 0.587 * rgb[:, 1] + 0.114 * rgb[:, 2], 0.0, 1.0)
                    if has_real_alpha:
                        opaque = rgba[:, 3] > 0.35
                        mean_lum = float(np.mean(lum[opaque])) if np.any(opaque) else float(np.mean(lum))
                    else:
                        mean_lum = float(np.mean(lum))
                    mean_lum = max(0.06, min(0.85, mean_lum))
                    lum_norm = np.clip(0.66 + 0.42 * (lum / mean_lum), 0.40, 1.38)[:, None]
                    tinted = np.clip(lum_norm * target[None, :], 0.0, 1.0)
                    rgba[:, :3] = (1.0 - s) * rgb + s * tinted
                    work.pixels.foreach_set(buf)

            use_png = is_non_color or has_real_alpha
            ext = ".png" if use_png else ".jpg"
            out_path = png_path if use_png else jpg_path
            scene_img_set.color_mode = "RGBA" if has_real_alpha else "RGB"
            if use_png and hasattr(scene_img_set, "compression"):
                scene_img_set.compression = 90
            elif not use_png and hasattr(scene_img_set, "quality"):
                scene_img_set.quality = 86

            tmp_out = out_path.with_name(out_path.stem + f".tmp_{os.getpid()}" + ext)
            work.filepath_raw = str(tmp_out)
            work.file_format = "PNG" if use_png else "JPEG"
            work.save()
            if tmp_out.exists() and tmp_out.stat().st_size > 0:
                tmp_out.replace(out_path)
        except Exception as exc:
            print(f"[ph-opt] warn {src_path.name}: {exc}", flush=True)
            return img
        finally:
            try:
                scene_img_set.color_mode = prev_cm
                if hasattr(scene_img_set, "compression"):
                    scene_img_set.compression = prev_comp
                if hasattr(scene_img_set, "quality"):
                    scene_img_set.quality = prev_qual
            except Exception:
                pass
            if work is not None:
                try:
                    bpy.data.images.remove(work)
                except Exception:
                    pass

    if out_path is None or not (out_path.exists() and out_path.stat().st_size > 0):
        return img

    cs = "Non-Color" if is_non_color else "sRGB"
    cache_key = (str(out_path), cs)
    cached = _OPT_IMG_CACHE.get(cache_key)
    if cached is not None:
        try:
            _ = cached.name
            if cached.name in bpy.data.images:
                return cached
        except ReferenceError:
            pass

    new_img = bpy.data.images.load(str(out_path), check_existing=True)
    try:
        new_img.colorspace_settings.name = cs
    except Exception:
        pass
    _OPT_IMG_CACHE[cache_key] = new_img
    return new_img


def _strip_mapping_nodes_and_collect_uv_transforms(mat: bpy.types.Material) -> dict[str, tuple[tuple[float, float], tuple[float, float]]]:
    """Remove ShaderNodeMapping nodes so Blender NEVER emits KHR_texture_transform in extensionsRequired.
    Returns any non-identity (scale_xy, offset_xy) keyed by UV map name so callers can bake into mesh UVs.
    """
    uv_xforms: dict[str, tuple[tuple[float, float], tuple[float, float]]] = {}
    if not mat or not mat.use_nodes or not mat.node_tree:
        return uv_xforms
    nt = mat.node_tree
    mappings = [n for n in list(nt.nodes) if n.type == "MAPPING"]
    for mp in mappings:
        sx = float(mp.inputs["Scale"].default_value[0]) if "Scale" in mp.inputs else 1.0
        sy = float(mp.inputs["Scale"].default_value[1]) if "Scale" in mp.inputs else 1.0
        ox = float(mp.inputs["Location"].default_value[0]) if "Location" in mp.inputs else 0.0
        oy = float(mp.inputs["Location"].default_value[1]) if "Location" in mp.inputs else 0.0
        src_sock = mp.inputs["Vector"].links[0].from_socket if mp.inputs["Vector"].is_linked else None
        uv_name = ""
        if src_sock is not None and src_sock.node.type == "UVMAP":
            uv_name = src_sock.node.uv_map or ""
        if abs(sx - 1.0) > 1e-3 or abs(sy - 1.0) > 1e-3 or abs(ox) > 1e-3 or abs(oy) > 1e-3:
            uv_xforms.setdefault(uv_name, ((sx, sy), (ox, oy)))

        # Rewire all consumers directly to upstream Vector (or leave default UV if none)
        for out_link in list(mp.outputs["Vector"].links):
            to_sock = out_link.to_socket
            nt.links.remove(out_link)
            if src_sock is not None:
                nt.links.new(src_sock, to_sock)
        nt.nodes.remove(mp)
    return uv_xforms


def _ensure_gltf_safe_material(
    mat: bpy.types.Material,
    *,
    foliage_tint: str | None = None,
    tint_strength: float = 0.0,
    albedo_tint: str | None = None,
    albedo_tint_strength: float = 0.0,
    max_tex_size: int = 512,
) -> dict[str, tuple[tuple[float, float], tuple[float, float]]]:
    """Optimize Poly Haven material for clean, compact, pure-core glTF 2.0 export (alphaMode=MASK on foliage)."""
    uv_xforms = _strip_mapping_nodes_and_collect_uv_transforms(mat)
    if not mat or not mat.use_nodes or not mat.node_tree:
        return uv_xforms

    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        return uv_xforms

    is_leaf = _is_leaf_material(mat)
    alpha_in = bsdf.inputs.get("Alpha")
    has_alpha = alpha_in is not None and alpha_in.is_linked

    # Trace baseColor image node
    bc_in = bsdf.inputs.get("Base Color")
    bc_tex_node = None
    if bc_in is not None and bc_in.is_linked:
        src_n = bc_in.links[0].from_node
        if src_n.type == "TEX_IMAGE":
            bc_tex_node = src_n
        elif src_n.type in ("MIX", "MIX_RGB"):
            for inp in src_n.inputs:
                if inp.is_linked and inp.links[0].from_node.type == "TEX_IMAGE":
                    bc_tex_node = inp.links[0].from_node
                    break

    tint_hex = foliage_tint if (foliage_tint and is_leaf) else albedo_tint
    eff_tint_strength = tint_strength if (foliage_tint and is_leaf) else (albedo_tint_strength if albedo_tint else 0.0)

    # Optimize all texture images in the shader graph to 512px (and bake seasonal tint directly into leaf albedo!)
    for node in list(nt.nodes):
        if node.type != "TEX_IMAGE" or node.image is None:
            continue
        is_bc = node == bc_tex_node
        cs_name = getattr(node.image.colorspace_settings, "name", "sRGB")
        is_non_color = (not is_bc) and (cs_name != "sRGB" or any(k in node.image.name.lower() for k in ("nor", "rough", "arm", "orm", "metal", "disp", "ao")))
        keep_alpha = is_bc and (has_alpha or is_leaf)
        node.image = _optimize_and_maybe_tint_image(
            node.image,
            max_size=max_tex_size,
            keep_alpha=keep_alpha,
            tint_hex=tint_hex if is_bc else None,
            tint_strength=eff_tint_strength if is_bc else 0.0,
            is_non_color=is_non_color,
        )

    # Ensure crisp glTF `alphaMode: MASK` (NOT BLEND!) via GREATER_THAN node on ALL botanical leaf materials!
    if (has_alpha or is_leaf) and alpha_in is not None:
        if has_alpha:
            src_sock = alpha_in.links[0].from_socket
        elif bc_tex_node is not None and "Alpha" in bc_tex_node.outputs:
            src_sock = bc_tex_node.outputs["Alpha"]
        else:
            src_sock = None
        if src_sock is not None and not (src_sock.node.type == "MATH" and getattr(src_sock.node, "operation", "") == "GREATER_THAN"):
            for lk in list(alpha_in.links):
                nt.links.remove(lk)
            math_gt = nt.nodes.new("ShaderNodeMath")
            math_gt.operation = "GREATER_THAN"
            math_gt.inputs[1].default_value = 0.24
            nt.links.new(src_sock, math_gt.inputs[0])
            nt.links.new(math_gt.outputs["Value"], alpha_in)
        if hasattr(mat, "blend_method"):
            try:
                mat.blend_method = "CLIP"
            except Exception:
                pass
        if hasattr(mat, "alpha_threshold"):
            try:
                mat.alpha_threshold = 0.24
            except Exception:
                pass
        mat.use_backface_culling = False

    # Prevent glTF exporter from omitting metallicFactor (defaulting to 1.0!) on pure-dielectric
    # Poly Haven scans whose ARM.Blue channel is ~0 (wood, fabric, stone, terracotta, leaves, bark).
    # Keeping Roughness -> ARM.Green and Occlusion -> ARM.Red still preserves 100% of roughness & AO maps!
    met_in = bsdf.inputs.get("Metallic")
    if met_in is not None:
        if met_in.is_linked:
            src_sock = met_in.links[0].from_socket
            src_node = src_sock.node
            img = None
            ch = 0
            if src_node.type == "TEX_IMAGE" and src_node.image is not None:
                img = src_node.image
                ch = 0
            elif src_node.type in ("SEPARATE_COLOR", "SEPRGB", "SEPXYZ"):
                out_name = getattr(src_sock, "name", "")
                ch = 2 if out_name in ("Blue", "B", "Z") else (1 if out_name in ("Green", "G", "Y") else 0)
                for inp in src_node.inputs:
                    if inp.is_linked and inp.links[0].from_node.type == "TEX_IMAGE":
                        img = inp.links[0].from_node.image
                        break
            if img is not None and len(img.pixels) >= 4:
                import numpy as np
                px = np.empty(len(img.pixels), dtype=np.float32)
                img.pixels.foreach_get(px)
                vals = px[ch::4]
                if float(vals.mean()) < 0.03 and float(np.percentile(vals, 95)) < 0.10:
                    for lk in list(met_in.links):
                        nt.links.remove(lk)
                    met_in.default_value = 0.0
        elif is_leaf:
            met_in.default_value = 0.0

    return uv_xforms


def _classify_botanical_material(mat: bpy.types.Material | None, has_branch_mat: bool) -> str:
    """Classify a material slot into 'leaf', 'branch', or 'solid' (trunk / general prop)."""
    if _is_leaf_material(mat):
        return "leaf"
    if mat and has_branch_mat:
        nl = mat.name.lower()
        if any(k in nl for k in ("branch", "twig")):
            return "branch"
    return "solid"


def _split_mesh_by_material_class(obj: bpy.types.Object) -> list[tuple[bpy.types.Object, str]]:
    """Split multi-material objects into ('solid'/trunk, 'branch'/twigs, 'leaf'/foliage) so thick trunks
    are NEVER shredded by millions of tiny twigs during decimation and leaf cards are NEVER shredded!"""
    me = obj.data
    if not me or len(me.materials) <= 1:
        cls = "leaf" if (me and me.materials and _is_leaf_material(me.materials[0])) else "solid"
        return [(obj, cls)]

    mat_names_l = [(m.name.lower() if m else "") for m in me.materials]
    has_leaf = any(_is_leaf_material(m) for m in me.materials)
    has_branch = has_leaf and any(
        (not _is_leaf_material(m)) and any(k in nl for k in ("branch", "twig"))
        for m, nl in zip(me.materials, mat_names_l)
    )
    mat_cls = [_classify_botanical_material(m, has_branch) for m in me.materials]
    distinct = set(mat_cls)
    if len(distinct) <= 1:
        return [(obj, mat_cls[0])]

    col = obj.users_collection[0] if obj.users_collection else bpy.context.scene.collection
    results: list[tuple[bpy.types.Object, str]] = []
    for want_cls in ("solid", "branch", "leaf"):
        if want_cls not in distinct:
            continue
        bm = bmesh.new()
        bm.from_mesh(me)
        drop = [f for f in bm.faces if (0 <= f.material_index < len(mat_cls) and mat_cls[f.material_index] != want_cls)]
        if drop:
            bmesh.ops.delete(bm, geom=drop, context="FACES")
        orphan_v = [v for v in bm.verts if not v.link_faces]
        if orphan_v:
            bmesh.ops.delete(bm, geom=orphan_v, context="VERTS")
        if len(bm.faces) > 0:
            nme = bpy.data.meshes.new(f"{me.name}_{want_cls}")
            bm.to_mesh(nme)
            for m in me.materials:
                nme.materials.append(m)
            used_slots = {p.material_index for p in nme.polygons}
            if len(used_slots) < len(nme.materials):
                old_to_new: dict[int, int] = {}
                kept_mats = []
                for idx in sorted(used_slots):
                    if 0 <= idx < len(nme.materials):
                        old_to_new[idx] = len(kept_mats)
                        kept_mats.append(nme.materials[idx])
                for p in nme.polygons:
                    p.material_index = old_to_new.get(p.material_index, 0)
                nme.materials.clear()
                for km in kept_mats:
                    nme.materials.append(km)
            nme.update()
            no = bpy.data.objects.new(f"{obj.name}_{want_cls}", nme)
            col.objects.link(no)
            results.append((no, want_cls))
        bm.free()

    old_me = obj.data
    bpy.data.objects.remove(obj, do_unlink=True)
    if old_me and old_me.users == 0:
        bpy.data.meshes.remove(old_me)
    return results


def _prune_tiny_branch_twigs(obj: bpy.types.Object, target_faces: int) -> None:
    """For 300k–1.2M-face branch/twig meshes, keep the largest connected structural limbs & drop
    microscopic sub-millimeter twigs BEFORE decimating so branches stay continuous (zero floating shards!)."""
    me = obj.data
    cur_faces = len(me.polygons)
    if cur_faces <= target_faces or cur_faces < 400:
        return

    bm = bmesh.new()
    bm.from_mesh(me)
    bm.faces.ensure_lookup_table()
    visited = [False] * len(bm.faces)
    comps: list[tuple[float, list[bmesh.types.BMFace]]] = []

    for f in bm.faces:
        if visited[f.index]:
            continue
        comp: list[bmesh.types.BMFace] = []
        q = deque([f])
        visited[f.index] = True
        area_sum = 0.0
        while q:
            cf = q.popleft()
            comp.append(cf)
            area_sum += cf.calc_area()
            for e in cf.edges:
                for nf in e.link_faces:
                    if not visited[nf.index]:
                        visited[nf.index] = True
                        q.append(nf)
        comps.append((area_sum, comp))

    # If branches are many disconnected islands, keep the largest limbs by surface area up to ~6x target_faces,
    # then smoothly collapse those major limbs cleanly down to target_faces!
    if len(comps) >= 12:
        comps.sort(key=lambda pair: -pair[0])
        keep_limit = max(target_faces * 5, 12000)
        kept_f = 0
        drop_faces: list[bmesh.types.BMFace] = []
        for idx, (_area, comp) in enumerate(comps):
            if idx == 0 or kept_f < keep_limit:
                kept_f += len(comp)
            else:
                drop_faces.extend(comp)
        if drop_faces:
            bmesh.ops.delete(bm, geom=drop_faces, context="FACES")
            orphan_v = [v for v in bm.verts if not v.link_faces]
            if orphan_v:
                bmesh.ops.delete(bm, geom=orphan_v, context="VERTS")
            bm.to_mesh(me)
            me.update()
    bm.free()

    if len(obj.data.polygons) > target_faces:
        _decimate_mesh_preserve_uvs(obj, target_faces)


def _subsample_foliage_islands(obj: bpy.types.Object, target_faces: int) -> None:
    """Reduce leaf-card canopy polycount by keeping whole connected leaf cards & gently scaling them up so the crown stays 100% lush!"""
    me = obj.data
    cur_faces = len(me.polygons)
    if cur_faces <= target_faces or cur_faces < 200:
        return

    bm = bmesh.new()
    bm.from_mesh(me)
    bm.faces.ensure_lookup_table()
    visited = [False] * len(bm.faces)
    islands: list[list[bmesh.types.BMFace]] = []

    for f in bm.faces:
        if visited[f.index]:
            continue
        comp: list[bmesh.types.BMFace] = []
        q = deque([f])
        visited[f.index] = True
        while q:
            cf = q.popleft()
            comp.append(cf)
            for e in cf.edges:
                for nf in e.link_faces:
                    if not visited[nf.index]:
                        visited[nf.index] = True
                        q.append(nf)
        islands.append(comp)

    # If the foliage is actually 1 giant connected mesh (not cards), fall back to gentle COLLAPSE
    if len(islands) < 16:
        bm.free()
        _decimate_mesh_preserve_uvs(obj, target_faces)
        return

    keep_ratio = max(0.002, min(1.0, float(target_faces) / float(cur_faces)))
    avg_f = float(cur_faces) / max(len(islands), 1)
    # Keep proportionally more whole leaves on sculpted multi-face Poly Haven leaf clusters (>8 faces/leaf)
    # and gently collapse each leaf to ~5-6 faces + enlarge around centroid so EVERY tree has a full, lush crown!
    post_decimate = avg_f > 8.0
    boost_factor = max(2.2, min(10.0, avg_f / 5.5)) if post_decimate else 1.0
    eff_keep = min(1.0, keep_ratio * boost_factor)

    # Deterministic spatial-spread selection using golden ratio sequence so kept cards cover the entire crown evenly!
    phi = 0.6180339887498949
    drop_faces: list[bmesh.types.BMFace] = []
    kept_islands: list[list[bmesh.types.BMFace]] = []
    for idx, comp in enumerate(islands):
        if ((idx * phi) % 1.0) < eff_keep:
            kept_islands.append(comp)
        else:
            drop_faces.extend(comp)

    # Enlarge each kept leaf cluster around its centroid proportionally to 1/sqrt(eff_keep) -> FULL lush crown!
    scale_boost = min(3.4, max(1.0, (1.0 / math.sqrt(eff_keep)) * 0.90))
    if scale_boost > 1.03:
        for comp in kept_islands:
            vs = list({v for f in comp for v in f.verts})
            if not vs:
                continue
            ctr = sum((v.co for v in vs), Vector((0.0, 0.0, 0.0))) / len(vs)
            for v in vs:
                v.co = ctr + (v.co - ctr) * scale_boost

    if drop_faces:
        bmesh.ops.delete(bm, geom=drop_faces, context="FACES")
        orphan_v = [v for v in bm.verts if not v.link_faces]
        if orphan_v:
            bmesh.ops.delete(bm, geom=orphan_v, context="VERTS")

    bm.to_mesh(me)
    bm.free()
    me.update()

    if post_decimate and len(me.polygons) > target_faces:
        _decimate_mesh_preserve_uvs(obj, target_faces)


def _decimate_mesh_preserve_uvs(obj: bpy.types.Object, target_faces: int) -> None:
    """Reduce solid photogrammetry scans cleanly to web-ready face budget (welding split glTF seams first so COLLAPSE never tears holes!)."""
    if obj.type != "MESH" or obj.data is None:
        return
    if len(obj.data.polygons) > target_faces and len(obj.data.polygons) >= 200:
        # Weld unwelded per-UV-island / split-normal vertices (e.g. Poly Haven `boulder_01` has 114,778 boundary edges!)
        # BMLoop UVs remain 100% intact across `remove_doubles`, preventing COLLAPSE from ripping solid scans into Swiss cheese!
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
        bm.to_mesh(obj.data)
        bm.free()
        obj.data.update()
    for _pass in range(3):
        cur_faces = len(obj.data.polygons)
        if cur_faces <= target_faces or cur_faces < 200:
            return
        needed = float(target_faces) / float(cur_faces)
        # Step down smoothly (max ~15x per pass) so 2M-face jacaranda trunks reach exact 4.5k-face budget cleanly!
        ratio = max(0.06, min(0.95, needed)) if needed < 0.06 else max(0.005, min(0.95, needed))
        mod = obj.modifiers.new("PH_Decimate", "DECIMATE")
        mod.decimate_type = "COLLAPSE"
        mod.ratio = ratio
        mod.use_collapse_triangulate = False
        bpy.context.view_layer.update()
        deps = bpy.context.evaluated_depsgraph_get()
        me = bpy.data.meshes.new_from_object(obj.evaluated_get(deps), preserve_all_data_layers=True, depsgraph=deps)
        obj.modifiers.clear()
        old = obj.data
        obj.data = me
        if old.users == 0:
            bpy.data.meshes.remove(old)
        if len(obj.data.polygons) >= cur_faces * 0.96:
            break


def import_polyhaven_asset(
    asset_col: bpy.types.Collection,
    ph_id: str,
    target_size: tuple[float, float, float],
    *,
    max_total_faces: int = 12000,
    yaw_deg: float = 0.0,
    scale_aspect: tuple[float, float, float] = (1.0, 1.0, 1.0),
    uniform: bool = True,
    fit_height: bool = False,
    exclude_name_tokens: tuple[str, ...] = ("_aged", "_lod1", "_lod2", "_lod3", "collider", "shadow"),
    pick_mesh_index: int | None = None,
    foliage_tint: str | None = None,
    foliage_tint_strength: float = 0.0,
    albedo_tint: str | None = None,
    albedo_tint_strength: float = 0.0,
    name_prefix: str | None = None,
    max_tex_size: int = 512,
) -> list[bpy.types.Object]:
    """
    Import a cached Poly Haven CC0 glTF scan into `asset_col`, filter duplicate variants,
    optimize polycount & textures for fast WebGPU/WebGL2 (~350-650 KB), ground at Z=0,
    center XY=0, and scale cleanly.
    """
    gltf_path = polyhaven_model_gltf(ph_id)
    if gltf_path is None:
        return []

    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(gltf_path))
    imported = [o for o in bpy.data.objects if o not in before]
    bpy.context.view_layer.update()

    raw_meshes = [o for o in imported if o.type == "MESH" and o.data is not None and len(o.data.polygons) > 0]
    empties = [o for o in imported if o not in raw_meshes]

    filtered = [
        o for o in raw_meshes
        if not any(tok in o.name.lower() for tok in exclude_name_tokens)
    ]
    if filtered:
        for o in raw_meshes:
            if o not in filtered:
                bpy.data.objects.remove(o, do_unlink=True)
        raw_meshes = filtered

    if pick_mesh_index is not None and len(raw_meshes) > 1:
        raw_meshes.sort(key=lambda o: o.name)
        chosen = raw_meshes[pick_mesh_index % len(raw_meshes)]
        for o in raw_meshes:
            if o != chosen:
                bpy.data.objects.remove(o, do_unlink=True)
        raw_meshes = [chosen]

    if not raw_meshes:
        for e in empties:
            if e.name in bpy.data.objects:
                bpy.data.objects.remove(e, do_unlink=True)
        return []

    # Bake world matrices using fast C++ `me.transform(mw)` & split multi-material trunk / branches / foliage cleanly!
    typed_objs: list[tuple[bpy.types.Object, str]] = []
    deps = bpy.context.evaluated_depsgraph_get()
    for idx, o in enumerate(raw_meshes):
        mw = o.matrix_world.copy()
        me = bpy.data.meshes.new_from_object(o.evaluated_get(deps), preserve_all_data_layers=True, depsgraph=deps)
        me.transform(mw)
        me.update()
        clean_name = f"SM_{name_prefix or ph_id}_{idx}" if len(raw_meshes) > 1 else f"SM_{name_prefix or ph_id}"
        no = bpy.data.objects.new(clean_name, me)
        asset_col.objects.link(no)
        bpy.data.objects.remove(o, do_unlink=True)
        typed_objs.extend(_split_mesh_by_material_class(no))

    for e in empties:
        if e.name in bpy.data.objects:
            bpy.data.objects.remove(e, do_unlink=True)

    # Smart 3-class polycount optimization:
    # - 'solid' (main trunk / rocks / furniture): dedicated smooth budget so thick trunks NEVER shred!
    # - 'branch' (twigs & limbs): prune microscopic twigs by surface area first, then gently decimate major boughs!
    # - 'leaf' (canopy foliage): golden-ratio island subsampling + centroid enlargement -> lush full crown!
    solid_objs = [o for o, cls in typed_objs if cls == "solid"]
    branch_objs = [o for o, cls in typed_objs if cls == "branch"]
    leaf_objs = [o for o, cls in typed_objs if cls == "leaf"]

    if leaf_objs and (solid_objs or branch_objs):
        if solid_objs and branch_objs:
            solid_budget = max(2400, int(max_total_faces * 0.22))
            branch_budget = max(1800, int(max_total_faces * 0.16))
        elif solid_objs:
            solid_budget = max(2800, int(max_total_faces * 0.34))
            branch_budget = 0
        else:
            solid_budget = 0
            branch_budget = max(2800, int(max_total_faces * 0.34))
        leaf_budget = max(3000, max_total_faces - solid_budget - branch_budget)
    else:
        solid_budget = max_total_faces
        branch_budget = max_total_faces
        leaf_budget = max_total_faces

    tot_solid = sum(len(o.data.polygons) for o in solid_objs)
    if tot_solid > solid_budget and tot_solid > 0:
        for o in solid_objs:
            share = max(1800 if leaf_objs else 350, int(solid_budget * (len(o.data.polygons) / tot_solid)))
            _decimate_mesh_preserve_uvs(o, share)

    tot_branch = sum(len(o.data.polygons) for o in branch_objs)
    if tot_branch > branch_budget and tot_branch > 0:
        for o in branch_objs:
            share = max(800, int(branch_budget * (len(o.data.polygons) / tot_branch)))
            _prune_tiny_branch_twigs(o, share)

    tot_leaf = sum(len(o.data.polygons) for o in leaf_objs)
    if tot_leaf > leaf_budget and tot_leaf > 0:
        for o in leaf_objs:
            share = max(400, int(leaf_budget * (len(o.data.polygons) / tot_leaf)))
            _subsample_foliage_islands(o, share)

    baked_objs = [o for o, _ in typed_objs]

    # Optional yaw rotation + aspect shaping (C++ transform)
    if yaw_deg != 0.0 or scale_aspect != (1.0, 1.0, 1.0):
        rot_m = Euler((0.0, 0.0, math.radians(yaw_deg)), "XYZ").to_matrix().to_4x4()
        asp_m = Matrix.Diagonal((scale_aspect[0], scale_aspect[1], scale_aspect[2], 1.0))
        pre_m = asp_m @ rot_m
        for o in baked_objs:
            o.data.transform(pre_m)
            o.data.update()

    # Fast bounding box using object `bound_box` (8 corners per mesh, instantaneous!)
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    for o in baked_objs:
        for corner in o.bound_box:
            min_v.x = min(min_v.x, corner[0])
            min_v.y = min(min_v.y, corner[1])
            min_v.z = min(min_v.z, corner[2])
            max_v.x = max(max_v.x, corner[0])
            max_v.y = max(max_v.y, corner[1])
            max_v.z = max(max_v.z, corner[2])

    ext = max_v - min_v
    cx = 0.5 * (min_v.x + max_v.x)
    cy = 0.5 * (min_v.y + max_v.y)
    min_z = min_v.z

    tx, ty_up, tz_depth = target_size
    sx = tx / max(ext.x, 1e-4)
    sy = tz_depth / max(ext.y, 1e-4)
    sz = ty_up / max(ext.z, 1e-4)
    if fit_height:
        # Preserve exact architectural height (ty_up) for trees/potted plants/tables; only gently rein in
        # extreme horizontal overhang (>1.55x target width/depth) so wide canopies never crush tree height!
        ux = min(sz, sx * 1.55)
        uy = min(sz, sy * 1.55)
        u_xy = min(ux, uy)
        s_vec = Vector((u_xy, u_xy, sz))
    elif uniform:
        u = min(sx, sy, sz)
        if u < sz * 0.55:
            u = min(sz, max(sx, sy))
        s_vec = Vector((u, u, u))
    else:
        s_vec = Vector((sx, sy, sz))

    norm_m = Matrix.Diagonal((s_vec.x, s_vec.y, s_vec.z, 1.0)) @ Matrix.Translation((-cx, -cy, -min_z))

    seen_mats: set[str] = set()
    uv_xforms_by_mat: dict[str, dict[str, tuple[tuple[float, float], tuple[float, float]]]] = {}

    for o in baked_objs:
        o.data.transform(norm_m)
        o.data.polygons.foreach_set("use_smooth", [True] * len(o.data.polygons))
        for mat in o.data.materials:
            if mat and mat.name not in seen_mats:
                seen_mats.add(mat.name)
                uv_xforms_by_mat[mat.name] = _ensure_gltf_safe_material(
                    mat,
                    foliage_tint=foliage_tint,
                    tint_strength=foliage_tint_strength,
                    albedo_tint=albedo_tint,
                    albedo_tint_strength=albedo_tint_strength,
                    max_tex_size=max_tex_size,
                )
        # Bake any removed ShaderNodeMapping UV scale/offset directly onto mesh UVs!
        for mat in o.data.materials:
            if not mat:
                continue
            xmap = uv_xforms_by_mat.get(mat.name)
            if not xmap:
                continue
            for uv_name, ((ux, uy), (ox, oy)) in xmap.items():
                uv_layer = o.data.uv_layers.get(uv_name) if uv_name else o.data.uv_layers.active
                if uv_layer is not None:
                    for lp in uv_layer.data:
                        lp.uv.x = lp.uv.x * ux + ox
                        lp.uv.y = lp.uv.y * uy + oy
        o.data.update()

    return baked_objs
