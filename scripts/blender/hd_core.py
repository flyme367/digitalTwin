"""
Core Blender 5.3.1 HD Geometry, Textured PBR Material, Studio Render & glTF Export Engine.

Follows `/blender-skills` (`blender-director`, `realistic-style`, `materials`,
`hard-surface`, `vehicle-artist`, `vegetation-artist`, `export-pipeline`,
`validation-checklist`):
  - Full glTF 2.0 PBR texture graphs (Albedo + Tangent-Space Normal + ORM, plus
    Alpha-Cutout botanical leaf cards with `alphaMode: MASK`, `doubleSided: true`)
  - Smooth lofting, 2D contour extrusion, 3D tapered spline tubes, lathe/revolution,
    Voronoi/ridged rock sculpting, cupped 3D botanical foliage card clouds, and
    multi-spoke automotive wheel assemblies
  - Clean UV projection, recalculated normals, selective smooth/hard shading,
    Y-up GLB export with `originAtBase: true` and `export_tangents=True`
"""
from __future__ import annotations

import math
import os
import random
from pathlib import Path
from typing import Any

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector, noise

TEX_CACHE = Path(os.environ.get("DT_TEX_CACHE", "/tmp/dt_modellib_tex_cache"))

_LOADED_IMAGES: dict[tuple[str, str], bpy.types.Image] = {}


def hex_to_linear_rgba(hex_str: str, alpha: float = 1.0) -> tuple[float, float, float, float]:
    h = hex_str.lstrip("#")
    if len(h) != 6:
        return (0.65, 0.68, 0.72, alpha)
    r = int(h[0:2], 16) / 255.0
    g = int(h[2:4], 16) / 255.0
    b = int(h[4:6], 16) / 255.0

    def s2l(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (s2l(r), s2l(g), s2l(b), alpha)


# Guaranteed procedural fallback map when Poly Haven CC0 cache files are absent (e.g. fresh /tmp)
PH_FALLBACK_TEX: dict[str, str] = {
    "ph_metal_plate": "detail_metal",
    "ph_metal_plate_neutral": "detail_metal",
    "ph_metal_plate_02": "detail_metal",
    "ph_metal_plate_02_neutral": "detail_metal",
    "ph_rusty_metal_02": "detail_metal",
    "ph_rusty_metal_02_neutral": "detail_metal",
    "ph_green_metal_rust": "detail_metal",
    "ph_green_metal_rust_neutral": "detail_metal",
    "ph_blue_metal_plate": "detail_metal",
    "ph_blue_metal_plate_neutral": "detail_metal",
    "ph_corrugated_iron_02": "corrugated_steel",
    "ph_corrugated_iron_02_neutral": "corrugated_steel",
    "ph_box_profile_metal_sheet": "corrugated_steel",
    "ph_box_profile_metal_sheet_neutral": "corrugated_steel",
    "ph_factory_wall": "corrugated_steel",
    "ph_factory_wall_neutral": "corrugated_steel",
    "ph_concrete_wall_008": "detail_concrete",
    "ph_concrete_wall_008_neutral": "detail_concrete",
    "ph_concrete_wall_003": "detail_concrete",
    "ph_concrete_wall_003_neutral": "detail_concrete",
    "ph_concrete_floor_worn_001": "detail_concrete",
    "ph_concrete_floor_worn_001_neutral": "detail_concrete",
    "ph_exterior_wall_cladding_03": "arch_stucco",
    "ph_exterior_wall_cladding_03_neutral": "arch_stucco",
    "ph_plaster_brick_pattern": "arch_brick",
    "ph_plaster_brick_pattern_neutral": "arch_brick",
    "ph_red_brick_03": "arch_brick",
    "ph_red_brick_03_neutral": "arch_brick",
    "ph_brick_wall_001": "arch_brick",
    "ph_brick_wall_001_neutral": "arch_brick",
    "ph_beige_wall_001": "arch_stucco",
    "ph_beige_wall_001_neutral": "arch_stucco",
    "ph_plastered_wall": "arch_stucco",
    "ph_plastered_wall_neutral": "arch_stucco",
    "ph_grey_plaster": "arch_stucco",
    "ph_grey_plaster_neutral": "arch_stucco",
    "ph_marble_01": "detail_stone",
    "ph_marble_01_neutral": "detail_stone",
    "ph_granite_tile": "detail_stone",
    "ph_granite_tile_neutral": "detail_stone",
    "ph_clay_roof_tiles_02": "roof_chinese_tile",
    "ph_clay_roof_tiles_02_neutral": "roof_chinese_tile",
    "ph_grey_roof_tiles_02": "roof_chinese_tile",
    "ph_grey_roof_tiles_02_neutral": "roof_chinese_tile",
    "ph_roof_slates_03": "roof_chinese_tile",
    "ph_roof_slates_03_neutral": "roof_chinese_tile",
    "ph_oak_veneer_01": "detail_wood",
    "ph_oak_veneer_01_neutral": "detail_wood",
    "ph_dark_wooden_planks": "detail_wood",
    "ph_dark_wooden_planks_neutral": "detail_wood",
    "ph_wood_table_001": "detail_wood",
    "ph_wood_table_001_neutral": "detail_wood",
    "ph_bark_brown_02": "bark_oak",
    "ph_bark_brown_02_neutral": "bark_oak",
    "ph_pine_bark": "bark_pine",
    "ph_pine_bark_neutral": "bark_pine",
    "ph_palm_tree_bark": "bark_oak",
    "ph_palm_tree_bark_neutral": "bark_oak",
    "ph_sakura_bark": "bark_oak",
    "ph_sakura_bark_neutral": "bark_oak",
    "ph_rubber_tiles": "detail_rubber",
    "ph_rubber_tiles_neutral": "detail_rubber",
    "ph_rock_face_03": "detail_rock",
    "ph_rock_face_03_neutral": "detail_rock",
    "ph_rock_boulder_dry": "detail_rock",
    "ph_rock_boulder_dry_neutral": "detail_rock",
    "ph_brown_mud_03": "soil_mulch",
    "ph_brown_mud_03_neutral": "soil_mulch",
    "ph_farm_furrows": "soil_mulch",
    "ph_farm_furrows_neutral": "soil_mulch",
    "ph_forest_leaves_02": "soil_mulch",
    "ph_forest_leaves_02_neutral": "soil_mulch",
    "ph_denim_fabric": "detail_fabric",
    "ph_denim_fabric_neutral": "detail_fabric",
    "ph_poly_wool_herringbone": "detail_fabric",
    "ph_poly_wool_herringbone_neutral": "detail_fabric",
    "ph_fabric_leather_02": "detail_fabric",
    "ph_fabric_leather_02_neutral": "detail_fabric",
    "ph_brown_leather": "detail_fabric",
    "ph_brown_leather_neutral": "detail_fabric",
    "ph_caban": "detail_fabric",
    "ph_caban_neutral": "detail_fabric",
    "ph_curly_teddy_natural": "detail_fur",
    "ph_curly_teddy_natural_neutral": "detail_fur",
    "ph_asphalt_02": "asphalt",
    "ph_asphalt_02_neutral": "asphalt",
    "ph_clean_asphalt": "asphalt",
    "ph_clean_asphalt_neutral": "asphalt",
}


def load_cached_image(stem_or_file: str, colorspace: str = "sRGB") -> bpy.types.Image | None:
    """Load an image from TEX_CACHE (trying .jpg then .png if no extension given, with ph_* procedural fallback)."""
    def _candidates_for(s: str) -> list[Path]:
        p = TEX_CACHE / s
        if p.suffix:
            return [p]
        return [TEX_CACHE / f"{s}.jpg", TEX_CACHE / f"{s}.png"]

    candidates = _candidates_for(stem_or_file)
    # If a Poly Haven `ph_*` file isn't cached in /tmp, gracefully fall back to its procedural PBR equivalent
    if stem_or_file.startswith("ph_"):
        for suffix in ("_albedo.jpg", "_albedo.png", "_albedo", "_normal.png", "_orm.png"):
            if stem_or_file.endswith(suffix):
                prefix = stem_or_file[: -len(suffix)]
                fb_prefix = PH_FALLBACK_TEX.get(prefix)
                if fb_prefix:
                    candidates.extend(_candidates_for(f"{fb_prefix}{suffix}"))
                break

    target: Path | None = None
    for c in candidates:
        if c.exists():
            target = c
            break
    if target is None:
        return None

    key = (str(target), colorspace)
    cached = _LOADED_IMAGES.get(key)
    if cached is not None:
        try:
            _ = cached.name
            if cached.name in bpy.data.images:
                return cached
        except ReferenceError:
            pass

    img = bpy.data.images.load(str(target), check_existing=True)
    try:
        img.colorspace_settings.name = colorspace
    except Exception:
        pass
    _LOADED_IMAGES[key] = img
    return img


def reset_image_cache() -> None:
    _LOADED_IMAGES.clear()


# Textures with genuine spatially-varying metallic channel in ORM.b (all others use explicit scalar metallic!)
SPATIAL_METALLIC_TEX: set[str] = {
    "facade_curtain_blue",
    "facade_curtain_dark",
    "facade_residential",
    "solar_pv",
    "server_mesh",
}

# Explicit default metallic values for uniform-metallic PBR texture sets (prevents false metallic=1.0 on dielectrics!)
UNIFORM_METALLIC_DEFAULTS: dict[str, float] = {
    "detail_metal": 0.90,
    "detail_galv": 0.85,
    "detail_diamond": 0.86,
    "corrugated_steel": 0.78,
    "detail_painted": 0.12,
    "detail_scales": 0.22,
    "camo_forest": 0.10,
    "camo_desert": 0.08,
    "hazard_yellow": 0.12,
    "hazard_red": 0.10,
    "roof_chinese_tile": 0.04,
    # Poly Haven CC0 scanned photoreal PBR sets
    "ph_metal_plate": 0.80,
    "ph_metal_plate_neutral": 0.78,
    "ph_metal_plate_02": 0.78,
    "ph_metal_plate_02_neutral": 0.76,
    "ph_rusty_metal_02": 0.42,
    "ph_rusty_metal_02_neutral": 0.36,
    "ph_green_metal_rust": 0.38,
    "ph_green_metal_rust_neutral": 0.34,
    "ph_blue_metal_plate": 0.56,
    "ph_blue_metal_plate_neutral": 0.52,
    "ph_corrugated_iron_02": 0.76,
    "ph_corrugated_iron_02_neutral": 0.74,
    "ph_box_profile_metal_sheet": 0.72,
    "ph_box_profile_metal_sheet_neutral": 0.70,
    "ph_factory_wall": 0.62,
    "ph_factory_wall_neutral": 0.58,
    "ph_concrete_wall_008": 0.0,
    "ph_concrete_wall_008_neutral": 0.0,
    "ph_concrete_wall_003": 0.0,
    "ph_concrete_wall_003_neutral": 0.0,
    "ph_concrete_floor_worn_001": 0.0,
    "ph_concrete_floor_worn_001_neutral": 0.0,
    "ph_exterior_wall_cladding_03": 0.0,
    "ph_exterior_wall_cladding_03_neutral": 0.0,
    "ph_plaster_brick_pattern": 0.0,
    "ph_plaster_brick_pattern_neutral": 0.0,
    "ph_red_brick_03": 0.0,
    "ph_red_brick_03_neutral": 0.0,
    "ph_brick_wall_001": 0.0,
    "ph_brick_wall_001_neutral": 0.0,
    "ph_beige_wall_001": 0.0,
    "ph_beige_wall_001_neutral": 0.0,
    "ph_plastered_wall": 0.0,
    "ph_plastered_wall_neutral": 0.0,
    "ph_grey_plaster": 0.0,
    "ph_grey_plaster_neutral": 0.0,
    "ph_marble_01": 0.0,
    "ph_marble_01_neutral": 0.0,
    "ph_granite_tile": 0.0,
    "ph_granite_tile_neutral": 0.0,
    "ph_clay_roof_tiles_02": 0.0,
    "ph_clay_roof_tiles_02_neutral": 0.0,
    "ph_grey_roof_tiles_02": 0.0,
    "ph_grey_roof_tiles_02_neutral": 0.0,
    "ph_roof_slates_03": 0.0,
    "ph_roof_slates_03_neutral": 0.0,
    "ph_oak_veneer_01": 0.0,
    "ph_oak_veneer_01_neutral": 0.0,
    "ph_dark_wooden_planks": 0.0,
    "ph_dark_wooden_planks_neutral": 0.0,
    "ph_wood_table_001": 0.0,
    "ph_wood_table_001_neutral": 0.0,
    "ph_bark_brown_02": 0.0,
    "ph_bark_brown_02_neutral": 0.0,
    "ph_pine_bark": 0.0,
    "ph_pine_bark_neutral": 0.0,
    "ph_palm_tree_bark": 0.0,
    "ph_palm_tree_bark_neutral": 0.0,
    "ph_sakura_bark": 0.0,
    "ph_sakura_bark_neutral": 0.0,
    "ph_rubber_tiles": 0.0,
    "ph_rubber_tiles_neutral": 0.0,
    "ph_rock_face_03": 0.0,
    "ph_rock_face_03_neutral": 0.0,
    "ph_rock_boulder_dry": 0.0,
    "ph_rock_boulder_dry_neutral": 0.0,
    "ph_brown_mud_03": 0.0,
    "ph_brown_mud_03_neutral": 0.0,
    "ph_farm_furrows": 0.0,
    "ph_farm_furrows_neutral": 0.0,
    "ph_forest_leaves_02": 0.0,
    "ph_forest_leaves_02_neutral": 0.0,
    "ph_denim_fabric": 0.0,
    "ph_denim_fabric_neutral": 0.0,
    "ph_poly_wool_herringbone": 0.0,
    "ph_poly_wool_herringbone_neutral": 0.0,
    "ph_fabric_leather_02": 0.0,
    "ph_fabric_leather_02_neutral": 0.0,
    "ph_brown_leather": 0.0,
    "ph_brown_leather_neutral": 0.0,
    "ph_caban": 0.0,
    "ph_caban_neutral": 0.0,
    "ph_curly_teddy_natural": 0.0,
    "ph_curly_teddy_natural_neutral": 0.0,
    "ph_asphalt_02": 0.0,
    "ph_asphalt_02_neutral": 0.0,
    "ph_clean_asphalt": 0.0,
    "ph_clean_asphalt_neutral": 0.0,
}

# Automatic upgrade from synthetic procedural texture keys to genuine Poly Haven CC0 1K
# photogrammetry PBR texture sets whenever cached in TEX_CACHE.
# - Untinted materials receive the authentic photographic albedo + normal + ORM.
# - Tinted materials receive the luminance-normalized `_neutral` photographic set so
#   MULTIPLY tinting preserves full photographic micro-grain/normals & exact color fidelity.
PROCEDURAL_TO_PH_UNTINTED: dict[str, str] = {
    "detail_metal": "ph_metal_plate_02",
    "detail_galv": "ph_metal_plate",
    "corrugated_steel": "ph_corrugated_iron_02",
    "detail_concrete": "ph_concrete_wall_008",
    "detail_stone": "ph_granite_tile",
    "detail_rock": "ph_rock_face_03",
    "detail_wood": "ph_oak_veneer_01",
    "wood_oak": "ph_oak_veneer_01",
    "wood_walnut": "ph_dark_wooden_planks",
    "wood_cedar": "ph_wood_table_001",
    "marble_carrara": "ph_marble_01",
    "arch_brick": "ph_red_brick_03",
    "arch_stucco": "ph_beige_wall_001",
    "roof_terracotta": "ph_clay_roof_tiles_02",
    "roof_chinese_tile": "ph_grey_roof_tiles_02",
    "bark_oak": "ph_bark_brown_02",
    "bark_pine": "ph_pine_bark",
    "asphalt": "ph_asphalt_02",
    "soil_mulch": "ph_brown_mud_03",
    "detail_fabric": "ph_caban",
    "detail_fur": "ph_curly_teddy_natural",
    "detail_rubber": "ph_rubber_tiles",
}

PROCEDURAL_TO_PH_TINTED: dict[str, str] = {
    "detail_metal": "ph_metal_plate_02_neutral",
    "detail_galv": "ph_metal_plate_neutral",
    "corrugated_steel": "ph_corrugated_iron_02_neutral",
    "detail_concrete": "ph_concrete_wall_008_neutral",
    "detail_stone": "ph_granite_tile_neutral",
    "detail_rock": "ph_rock_face_03_neutral",
    "detail_wood": "ph_oak_veneer_01_neutral",
    "wood_oak": "ph_oak_veneer_01_neutral",
    "wood_walnut": "ph_dark_wooden_planks_neutral",
    "wood_cedar": "ph_wood_table_001_neutral",
    "marble_carrara": "ph_marble_01_neutral",
    "arch_brick": "ph_brick_wall_001_neutral",
    "arch_stucco": "ph_plastered_wall_neutral",
    "roof_terracotta": "ph_clay_roof_tiles_02_neutral",
    "roof_chinese_tile": "ph_grey_roof_tiles_02_neutral",
    "bark_oak": "ph_bark_brown_02_neutral",
    "bark_pine": "ph_pine_bark_neutral",
    "asphalt": "ph_asphalt_02_neutral",
    "soil_mulch": "ph_brown_mud_03_neutral",
    "detail_fabric": "ph_caban_neutral",
    "detail_fur": "ph_curly_teddy_natural_neutral",
    "detail_rubber": "ph_rubber_tiles_neutral",
}


def resolve_photoreal_tex_prefix(tex_prefix: str, has_tint: bool) -> str:
    """Upgrade a procedural texture key to a cached Poly Haven CC0 photogrammetry set when available."""
    if tex_prefix.startswith("ph_"):
        return tex_prefix
    cand = (PROCEDURAL_TO_PH_TINTED if has_tint else PROCEDURAL_TO_PH_UNTINTED).get(tex_prefix)
    if cand and (TEX_CACHE / f"{cand}_albedo.jpg").exists():
        return cand
    return tex_prefix


def _attach_orm_and_normal(
    nt: bpy.types.NodeTree,
    bsdf: bpy.types.Node,
    tex_prefix: str,
    *,
    normal_strength: float = 0.85,
    uv_scale: float = 1.0,
    mapping_out: Any = None,
    roughness_override: float | None = None,
    metallic_override: float | None = None,
) -> None:
    """Connect tangent-space normal map and optional ORM map to Principled BSDF.

    Crucially avoids linking ORM.Blue on pure-dielectric / uniform-metallic textures so glTF
    exports exact scalar `metallicFactor` (e.g. `0.0` on wood/bark/concrete/fabric) instead of
    omitting `metallicFactor` (which defaults to `1.0` in glTF spec and displays 100% metal in UI!).
    """
    n_img = load_cached_image(f"{tex_prefix}_normal.png", "Non-Color")
    if n_img is not None:
        tn = nt.nodes.new("ShaderNodeTexImage")
        tn.image = n_img
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = normal_strength
        nt.links.new(tn.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    orm_img = load_cached_image(f"{tex_prefix}_orm.png", "Non-Color")
    use_spatial_metal = metallic_override is None and tex_prefix in SPATIAL_METALLIC_TEX
    use_orm_rough = roughness_override is None and orm_img is not None

    if orm_img is not None and (use_orm_rough or use_spatial_metal):
        to = nt.nodes.new("ShaderNodeTexImage")
        to.image = orm_img
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(to.outputs["Color"], sep.inputs["Color"])
        if use_orm_rough:
            nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        else:
            bsdf.inputs["Roughness"].default_value = max(0.04, min(1.0, float(roughness_override)))
        if use_spatial_metal:
            nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
        else:
            m_val = float(metallic_override) if metallic_override is not None else UNIFORM_METALLIC_DEFAULTS.get(tex_prefix, 0.0)
            bsdf.inputs["Metallic"].default_value = max(0.0, min(1.0, m_val))
    else:
        if roughness_override is not None:
            bsdf.inputs["Roughness"].default_value = max(0.04, min(1.0, float(roughness_override)))
        m_val = float(metallic_override) if metallic_override is not None else UNIFORM_METALLIC_DEFAULTS.get(tex_prefix, 0.0)
        bsdf.inputs["Metallic"].default_value = max(0.0, min(1.0, m_val))


def apply_catmull_clark(obj: bpy.types.Object, levels: int = 1, *, smooth: bool = True) -> None:
    """Apply real Blender Catmull-Clark Subdivision Surface cleanly via evaluated depsgraph (no poll issues)."""
    if levels <= 0 or obj.type != "MESH":
        return
    mod = obj.modifiers.new(name="HDSubsurf", type="SUBSURF")
    mod.levels = levels
    mod.render_levels = levels
    mod.subdivision_type = "CATMULL_CLARK"
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(depsgraph)
    new_mesh = bpy.data.meshes.new_from_object(eval_obj, preserve_all_data_layers=True, depsgraph=depsgraph)
    if smooth:
        new_mesh.polygons.foreach_set("use_smooth", [True] * len(new_mesh.polygons))
    old_mesh = obj.data
    old_name = old_mesh.name if old_mesh is not None else None
    obj.modifiers.remove(mod)
    obj.data = new_mesh
    if old_mesh is not None and old_mesh.users == 0:
        bpy.data.meshes.remove(old_mesh)
    if old_name:
        new_mesh.name = old_name


def make_uv_mapping(nt: bpy.types.NodeTree, uv_scale: float | tuple[float, float] = 1.0) -> Any:
    """Disabled ShaderNodeMapping — never emit KHR_texture_transform in extensionsRequired!
    UV scaling is baked directly onto mesh TEXCOORD_0 in `_finish_bm` for 100% glTF 2.0 core compatibility."""
    return None


class HDSceneBuilder:
    """AAA procedural Blender 5.3.1 multi-part HD geometry & PBR material builder."""

    def __init__(self, collection: bpy.types.Collection, prefix: str) -> None:
        self.col = collection
        self.prefix = prefix
        self.mats: dict[str, bpy.types.Material] = {}
        self.objs: list[bpy.types.Object] = []
        self._part_idx = 0

    def pbr_mat(
        self,
        key: str,
        tex_prefix: str = "detail_painted",
        *,
        tint: str | None = None,
        metallic: float | None = None,
        roughness: float | None = None,
        normal_strength: float = 0.85,
        uv_scale: float | tuple[float, float] = 1.0,
        coat: float = 0.0,
        alpha: float = 1.0,
        ior: float = 1.48,
        emission: str | None = None,
        emission_strength: float = 0.0,
        double_sided: bool = False,
        exact_name: str | None = None,
    ) -> bpy.types.Material:
        """Create a full PBR material backed by cached Albedo + Normal + ORM textures."""
        if key in self.mats:
            return self.mats[key]
        m_name = exact_name or f"MAT_{self.prefix}_{key}"
        m = bpy.data.materials.new(name=m_name)
        m.use_nodes = True
        m.use_backface_culling = not double_sided
        nt = m.node_tree
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")

        eff_prefix = resolve_photoreal_tex_prefix(tex_prefix, tint is not None)
        mp_out = make_uv_mapping(nt, uv_scale)
        alb_img = load_cached_image(f"{eff_prefix}_albedo", "sRGB")
        if alb_img is not None:
            ta = nt.nodes.new("ShaderNodeTexImage")
            ta.image = alb_img
            if mp_out is not None:
                nt.links.new(mp_out, ta.inputs["Vector"])
            if tint is not None:
                mix = nt.nodes.new("ShaderNodeMix")
                mix.data_type = "RGBA"
                mix.blend_type = "MULTIPLY"
                mix.inputs["Factor"].default_value = 1.0
                mix.inputs[7].default_value = hex_to_linear_rgba(tint, 1.0)
                nt.links.new(ta.outputs["Color"], mix.inputs[6])
                nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
            else:
                nt.links.new(ta.outputs["Color"], bsdf.inputs["Base Color"])
        elif tint is not None:
            bsdf.inputs["Base Color"].default_value = hex_to_linear_rgba(tint, 1.0)

        _attach_orm_and_normal(
            nt,
            bsdf,
            eff_prefix,
            normal_strength=normal_strength,
            uv_scale=1.0,
            mapping_out=mp_out,
            roughness_override=roughness,
            metallic_override=metallic,
        )

        bsdf.inputs["IOR"].default_value = ior
        if "Coat Weight" in bsdf.inputs and coat > 0.0:
            bsdf.inputs["Coat Weight"].default_value = coat
            if "Coat Roughness" in bsdf.inputs:
                bsdf.inputs["Coat Roughness"].default_value = 0.08
        if alpha < 0.999:
            bsdf.inputs["Alpha"].default_value = alpha
            if hasattr(m, "blend_method"):
                m.blend_method = "BLEND"
        if emission and emission_strength > 0.0:
            bsdf.inputs["Emission Color"].default_value = hex_to_linear_rgba(emission, 1.0)
            bsdf.inputs["Emission Strength"].default_value = emission_strength

        self.mats[key] = m
        # Store requested UV scale on material custom property so `_finish_bm` bakes it into mesh UVs cleanly
        if isinstance(uv_scale, (int, float)):
            m["_dt_uv_scale_x"] = float(uv_scale)
            m["_dt_uv_scale_y"] = float(uv_scale)
        else:
            m["_dt_uv_scale_x"] = float(uv_scale[0])
            m["_dt_uv_scale_y"] = float(uv_scale[1])
        return m

    def decal_mat(
        self,
        key: str,
        image_file: str,
        *,
        roughness: float = 0.28,
        metallic: float = 0.05,
        emissive_strength: float = 0.0,
        normal_prefix: str | None = None,
        normal_strength: float = 0.4,
        double_sided: bool = True,
        exact_name: str | None = None,
    ) -> bpy.types.Material:
        """Create a graphic decal / screen / traffic-sign PBR material."""
        if key in self.mats:
            return self.mats[key]
        m_name = exact_name or f"MAT_{self.prefix}_{key}"
        m = bpy.data.materials.new(name=m_name)
        m.use_nodes = True
        m.use_backface_culling = not double_sided
        nt = m.node_tree
        bsdf = nt.nodes.get("Principled BSDF")
        img = load_cached_image(image_file, "sRGB")
        if img is not None and bsdf is not None:
            ti = nt.nodes.new("ShaderNodeTexImage")
            ti.image = img
            ti.extension = "EXTEND"
            nt.links.new(ti.outputs["Color"], bsdf.inputs["Base Color"])
            if emissive_strength > 0.0:
                nt.links.new(ti.outputs["Color"], bsdf.inputs["Emission Color"])
                bsdf.inputs["Emission Strength"].default_value = emissive_strength
        if bsdf is not None:
            bsdf.inputs["Roughness"].default_value = max(0.04, min(1.0, roughness))
            bsdf.inputs["Metallic"].default_value = max(0.0, min(1.0, metallic))
            if normal_prefix:
                _attach_orm_and_normal(
                    nt, bsdf, normal_prefix, normal_strength=normal_strength, roughness_override=roughness, metallic_override=metallic
                )
        self.mats[key] = m
        return m

    def foliage_mat(
        self,
        key: str,
        leaf_prefix: str = "leaf_broadleaf",
        *,
        tint: str | None = None,
        roughness: float = 0.56,
        alpha_cutoff: float = 0.45,
        exact_name: str | None = None,
    ) -> bpy.types.Material:
        """Create a double-sided alpha-cutout (`MASK`) botanical leaf-card PBR material."""
        if key in self.mats:
            return self.mats[key]
        m_name = exact_name or f"MAT_{self.prefix}_{key}"
        m = bpy.data.materials.new(name=m_name)
        m.use_nodes = True
        m.use_backface_culling = False
        if hasattr(m, "blend_method"):
            m.blend_method = "CLIP"
        if hasattr(m, "alpha_threshold"):
            m.alpha_threshold = alpha_cutoff
        nt = m.node_tree
        bsdf = nt.nodes.get("Principled BSDF")
        img = load_cached_image(f"{leaf_prefix}_rgba.png", "sRGB")
        if img is not None and bsdf is not None:
            ti = nt.nodes.new("ShaderNodeTexImage")
            ti.image = img
            if tint is not None:
                mix = nt.nodes.new("ShaderNodeMix")
                mix.data_type = "RGBA"
                mix.blend_type = "MULTIPLY"
                mix.inputs["Factor"].default_value = 1.0
                mix.inputs[7].default_value = hex_to_linear_rgba(tint, 1.0)
                nt.links.new(ti.outputs["Color"], mix.inputs[6])
                nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
            else:
                nt.links.new(ti.outputs["Color"], bsdf.inputs["Base Color"])
            # Alpha threshold node ensures glTF exporter sets alphaMode="MASK" cleanly
            math_gt = nt.nodes.new("ShaderNodeMath")
            math_gt.operation = "GREATER_THAN"
            math_gt.inputs[1].default_value = alpha_cutoff
            nt.links.new(ti.outputs["Alpha"], math_gt.inputs[0])
            nt.links.new(math_gt.outputs["Value"], bsdf.inputs["Alpha"])

        if bsdf is not None:
            _attach_orm_and_normal(
                nt, bsdf, leaf_prefix, normal_strength=0.65, roughness_override=roughness, metallic_override=0.0
            )
            if "Subsurface Weight" in bsdf.inputs:
                bsdf.inputs["Subsurface Weight"].default_value = 0.08
        self.mats[key] = m
        return m

    def glass_mat(
        self,
        key: str = "glass",
        color: str = "#1c334a",
        *,
        alpha: float = 0.62,
        roughness: float = 0.07,
        metallic: float = 0.12,
        ior: float = 1.52,
        exact_name: str | None = None,
    ) -> bpy.types.Material:
        if key in self.mats:
            return self.mats[key]
        m = bpy.data.materials.new(name=exact_name or f"MAT_{self.prefix}_{key}")
        m.use_nodes = True
        m.use_backface_culling = False
        bsdf = m.node_tree.nodes.get("Principled BSDF")
        if bsdf is not None:
            bsdf.inputs["Base Color"].default_value = hex_to_linear_rgba(color, 1.0)
            bsdf.inputs["Metallic"].default_value = metallic
            bsdf.inputs["Roughness"].default_value = roughness
            bsdf.inputs["IOR"].default_value = ior
            if "Coat Weight" in bsdf.inputs:
                bsdf.inputs["Coat Weight"].default_value = 0.75
            if alpha < 0.999:
                bsdf.inputs["Alpha"].default_value = alpha
                if hasattr(m, "blend_method"):
                    m.blend_method = "BLEND"
        self.mats[key] = m
        return m

    def emissive_mat(
        self,
        key: str,
        color: str,
        strength: float = 3.0,
        *,
        roughness: float = 0.2,
        exact_name: str | None = None,
    ) -> bpy.types.Material:
        if key in self.mats:
            return self.mats[key]
        m = bpy.data.materials.new(name=exact_name or f"MAT_{self.prefix}_{key}")
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get("Principled BSDF")
        if bsdf is not None:
            rgba = hex_to_linear_rgba(color, 1.0)
            bsdf.inputs["Base Color"].default_value = rgba
            bsdf.inputs["Roughness"].default_value = roughness
            bsdf.inputs["Emission Color"].default_value = rgba
            bsdf.inputs["Emission Strength"].default_value = strength
        self.mats[key] = m
        return m

    # -----------------------------------------------------------------------
    # Finalizer with clean UVs & angle-aware smooth/sharp shading
    # -----------------------------------------------------------------------
    def _finish_bm(
        self,
        bm: bmesh.types.BMesh,
        part_name: str,
        material: bpy.types.Material | list[bpy.types.Material],
        *,
        smooth: bool = True,
        uv_mode: str = "box",
        uv_scale: float = 0.65,
        preserve_uv: bool = False,
        exact_name: str | None = None,
        sharp_angle_deg: float = 38.0,
        subsurf_levels: int = 0,
    ) -> bpy.types.Object:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        uv_layer = bm.loops.layers.uv.verify()

        if not preserve_uv:
            mat0 = material[0] if isinstance(material, list) and material else (material if not isinstance(material, list) else None)
            msx = float(mat0.get("_dt_uv_scale_x", 1.0)) if mat0 is not None else 1.0
            msy = float(mat0.get("_dt_uv_scale_y", 1.0)) if mat0 is not None else 1.0
            if uv_mode == "planar_y":
                xs = [v.co.x for v in bm.verts] or [0.0]
                zs = [v.co.z for v in bm.verts] or [0.0]
                x0, dx = min(xs), max(max(xs) - min(xs), 1e-4)
                z0, dz = min(zs), max(max(zs) - min(zs), 1e-4)
                for f in bm.faces:
                    for lp in f.loops:
                        lp[uv_layer].uv = ((lp.vert.co.x - x0) / dx, (lp.vert.co.z - z0) / dz)
            elif uv_mode == "planar_z":
                xs = [v.co.x for v in bm.verts] or [0.0]
                ys = [v.co.y for v in bm.verts] or [0.0]
                x0, dx = min(xs), max(max(xs) - min(xs), 1e-4)
                y0, dy = min(ys), max(max(ys) - min(ys), 1e-4)
                for f in bm.faces:
                    for lp in f.loops:
                        lp[uv_layer].uv = ((lp.vert.co.x - x0) / dx, (lp.vert.co.y - y0) / dy)
            elif uv_mode == "cyl":
                zs = [v.co.z for v in bm.verts] or [0.0]
                z0, dz = min(zs), max(max(zs) - min(zs), 1e-4)
                cx = sum(v.co.x for v in bm.verts) / max(len(bm.verts), 1)
                cy = sum(v.co.y for v in bm.verts) / max(len(bm.verts), 1)
                for f in bm.faces:
                    for lp in f.loops:
                        ang = math.atan2(lp.vert.co.y - cy, lp.vert.co.x - cx)
                        u = (ang / (2.0 * math.pi) + 0.5) * 2.0 * uv_scale * msx
                        v = ((lp.vert.co.z - z0) / dz) * 2.0 * uv_scale * msy
                        lp[uv_layer].uv = (u, v)
            else:  # tri-planar box UV
                ux = uv_scale * msx
                uy = uv_scale * msy
                for f in bm.faces:
                    n = f.normal
                    ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
                    for lp in f.loops:
                        co = lp.vert.co
                        if az >= ax and az >= ay:
                            lp[uv_layer].uv = (co.x * ux, co.y * uy)
                        elif ax >= ay and ax >= az:
                            lp[uv_layer].uv = (co.y * ux, co.z * uy)
                        else:
                            lp[uv_layer].uv = (co.x * ux, co.z * uy)

        for f in bm.faces:
            f.smooth = smooth

        # Split hard edges above threshold when smooth shading hard-surface meshes
        if smooth and sharp_angle_deg > 0.0 and sharp_angle_deg < 179.0:
            thr = math.radians(sharp_angle_deg)
            sharp_edges = [
                e for e in bm.edges
                if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > thr
            ]
            if sharp_edges:
                bmesh.ops.split_edges(bm, edges=sharp_edges)

        # Triangulate n-gons (>4 verts) so MikkTSpace exports clean glTF TANGENT attributes 100% of the time
        ngons = [f for f in bm.faces if len(f.verts) > 4]
        if ngons:
            bmesh.ops.triangulate(bm, faces=ngons)

        self._part_idx += 1
        mesh_name = exact_name or f"SM_{self.prefix}_{part_name}_{self._part_idx}"
        mesh = bpy.data.meshes.new(mesh_name)
        bm.to_mesh(mesh)
        bm.free()

        if isinstance(material, list):
            for m in material:
                mesh.materials.append(m)
        else:
            mesh.materials.append(material)

        obj = bpy.data.objects.new(mesh_name, mesh)
        self.col.objects.link(obj)
        if subsurf_levels > 0:
            apply_catmull_clark(obj, levels=subsurf_levels, smooth=smooth)
        self.objs.append(obj)
        return obj

    # -----------------------------------------------------------------------
    # High-Definition Geometry Primitives
    # -----------------------------------------------------------------------
    def box(
        self,
        name: str,
        center: tuple[float, float, float],
        dims: tuple[float, float, float],
        mat: bpy.types.Material,
        *,
        rot: tuple[float, float, float] = (0.0, 0.0, 0.0),
        bevel: float = 0.02,
        bevel_segs: int = 2,
        uv_mode: str = "box",
        uv_scale: float = 0.65,
        smooth: bool = True,
    ) -> bpy.types.Object:
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        sx, sy, sz = (max(d, 1e-4) for d in dims)
        bmesh.ops.transform(bm, matrix=Matrix.Diagonal((sx, sy, sz, 1.0)), verts=bm.verts)
        if bevel > 0.0:
            off = min(bevel, min(sx, sy, sz) * 0.24)
            if off > 1e-4:
                bmesh.ops.bevel(bm, geom=bm.edges, offset=off, segments=bevel_segs, affect="EDGES", clamp_overlap=True)
        mat_r = Euler(rot, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(bm, matrix=Matrix.Translation(Vector(center)) @ mat_r, verts=bm.verts)
        return self._finish_bm(bm, name, mat, smooth=smooth, uv_mode=uv_mode, uv_scale=uv_scale)

    def decal_plate(
        self,
        name: str,
        center: tuple[float, float, float],
        width: float,
        height: float,
        thickness: float,
        mat: bpy.types.Material,
        *,
        facing: str = "-Y",
        rot: tuple[float, float, float] = (0.0, 0.0, 0.0),
    ) -> bpy.types.Object:
        """Thin UV-locked plate with exact [0,1]x[0,1] upright graphic UV and guaranteed outward normal."""
        bm = bmesh.new()
        hw, hh, ht = width * 0.5, height * 0.5, max(thickness * 0.5, 0.002)
        if facing == "+Z":
            v0 = bm.verts.new((-hw, -hh, ht))
            v1 = bm.verts.new((hw, -hh, ht))
            v2 = bm.verts.new((hw, hh, ht))
            v3 = bm.verts.new((-hw, hh, ht))
            f = bm.faces.new((v0, v1, v2, v3))
            uv = bm.loops.layers.uv.verify()
            for lp, coord in zip(f.loops, ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))):
                lp[uv].uv = coord
        else:
            v0 = bm.verts.new((-hw, -ht, -hh))
            v1 = bm.verts.new((hw, -ht, -hh))
            v2 = bm.verts.new((hw, -ht, hh))
            v3 = bm.verts.new((-hw, -ht, hh))
            f = bm.faces.new((v0, v1, v2, v3))
            uv = bm.loops.layers.uv.verify()
            for lp, coord in zip(f.loops, ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))):
                lp[uv].uv = coord
        mat_r = Euler(rot, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(bm, matrix=Matrix.Translation(Vector(center)) @ mat_r, verts=bm.verts)
        # Skip recalc_face_normals on open single-quad decals so winding stays strictly facing +Z / -Y
        self._part_idx += 1
        mesh_name = f"SM_{self.prefix}_{name}_{self._part_idx}"
        mesh = bpy.data.meshes.new(mesh_name)
        bm.to_mesh(mesh)
        bm.free()
        mesh.materials.append(mat)
        obj = bpy.data.objects.new(mesh_name, mesh)
        self.col.objects.link(obj)
        self.objs.append(obj)
        return obj

    def cyl(
        self,
        name: str,
        center: tuple[float, float, float],
        radius_top: float,
        radius_bot: float,
        height: float,
        mat: bpy.types.Material,
        *,
        segs: int = 24,
        rot: tuple[float, float, float] = (0.0, 0.0, 0.0),
        bevel_caps: float = 0.0,
        scale_xy: tuple[float, float] = (1.0, 1.0),
        uv_mode: str = "cyl",
        uv_scale: float = 0.65,
        smooth: bool = True,
    ) -> bpy.types.Object:
        bm = bmesh.new()
        bmesh.ops.create_cone(
            bm,
            cap_ends=True,
            cap_tris=False,
            segments=segs,
            radius1=max(radius_bot, 1e-4),
            radius2=max(radius_top, 1e-4),
            depth=max(height, 1e-4),
        )
        if bevel_caps > 0.0:
            cap_edges = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > 0.7]
            if cap_edges:
                bmesh.ops.bevel(bm, geom=cap_edges, offset=min(bevel_caps, min(radius_top, radius_bot, height) * 0.25), segments=2, affect="EDGES", clamp_overlap=True)
        if scale_xy != (1.0, 1.0):
            s_m = Matrix.Diagonal((scale_xy[0], scale_xy[1], 1.0, 1.0))
            bmesh.ops.transform(bm, matrix=s_m, verts=bm.verts)
        mat_r = Euler(rot, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(bm, matrix=Matrix.Translation(Vector(center)) @ mat_r, verts=bm.verts)
        return self._finish_bm(bm, name, mat, smooth=smooth, uv_mode=uv_mode, uv_scale=uv_scale)

    def sphere(
        self,
        name: str,
        center: tuple[float, float, float],
        radii: tuple[float, float, float],
        mat: bpy.types.Material,
        *,
        segs: int = 24,
        rings: int = 14,
        rot: tuple[float, float, float] = (0.0, 0.0, 0.0),
        smooth: bool = True,
        uv_scale: float = 0.8,
    ) -> bpy.types.Object:
        bm = bmesh.new()
        bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
        mat_s = Matrix.Diagonal((max(radii[0], 1e-4), max(radii[1], 1e-4), max(radii[2], 1e-4), 1.0))
        mat_r = Euler(rot, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(bm, matrix=Matrix.Translation(Vector(center)) @ mat_r @ mat_s, verts=bm.verts)
        return self._finish_bm(bm, name, mat, smooth=smooth, uv_mode="box", uv_scale=uv_scale, sharp_angle_deg=0.0)

    def lathe(
        self,
        name: str,
        profile_rz: list[tuple[float, float]],
        center: tuple[float, float, float],
        mat: bpy.types.Material,
        *,
        segs: int = 28,
        rot: tuple[float, float, float] = (0.0, 0.0, 0.0),
        scale_xy: tuple[float, float] = (1.0, 1.0),
        cap_bottom: bool = True,
        cap_top: bool = True,
        smooth: bool = True,
        uv_scale: float = 0.7,
        sharp_angle_deg: float = 42.0,
    ) -> bpy.types.Object:
        """Surface of revolution from [(radius, z), ...] rings around Z."""
        bm = bmesh.new()
        rings: list[list[bmesh.types.BMVert]] = []
        sx, sy = scale_xy
        for r, z in profile_rz:
            rr = max(r, 1e-4)
            ring: list[bmesh.types.BMVert] = []
            for i in range(segs):
                a = (2.0 * math.pi * i) / segs
                ring.append(bm.verts.new((rr * math.cos(a) * sx, rr * math.sin(a) * sy, z)))
            rings.append(ring)
        for ri in range(len(rings) - 1):
            r0, r1 = rings[ri], rings[ri + 1]
            for i in range(segs):
                ni = (i + 1) % segs
                bm.faces.new((r0[i], r0[ni], r1[ni], r1[i]))
        if cap_bottom and len(rings[0]) >= 3:
            bm.faces.new(list(reversed(rings[0])))
        if cap_top and len(rings[-1]) >= 3:
            bm.faces.new(rings[-1])
        mat_r = Euler(rot, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(bm, matrix=Matrix.Translation(Vector(center)) @ mat_r, verts=bm.verts)
        return self._finish_bm(bm, name, mat, smooth=smooth, uv_mode="cyl", uv_scale=uv_scale, sharp_angle_deg=sharp_angle_deg)

    def extrude_profile(
        self,
        name: str,
        pts_2d: list[tuple[float, float]],
        depth: float,
        mat: bpy.types.Material,
        *,
        axis: str = "X",
        center: tuple[float, float, float] = (0.0, 0.0, 0.0),
        bevel: float = 0.025,
        bevel_segs: int = 2,
        taper_ends: float = 1.0,
        rot: tuple[float, float, float] = (0.0, 0.0, 0.0),
        smooth: bool = True,
        uv_scale: float = 0.65,
        sharp_angle_deg: float = 40.0,
    ) -> bpy.types.Object:
        """Extrude an arbitrary 2D silhouette along X (YZ profile), Y (XZ profile), or Z (XY profile)."""
        bm = bmesh.new()
        hd = max(depth * 0.5, 1e-4)

        def to_3d(u: float, v: float, w: float) -> tuple[float, float, float]:
            if axis == "X":
                return (w, u, v)
            if axis == "Y":
                return (u, w, v)
            return (u, v, w)

        # Build 3 rings (neg, mid, pos) if taper_ends != 1.0 for sculpted automotive fenders / hulls
        if abs(taper_ends - 1.0) > 1e-3:
            cu = sum(p[0] for p in pts_2d) / len(pts_2d)
            cv = sum(p[1] for p in pts_2d) / len(pts_2d)
            w_vals = [-hd, -hd * 0.72, hd * 0.72, hd]
            s_vals = [taper_ends, 1.0, 1.0, taper_ends]
        else:
            cu = cv = 0.0
            w_vals = [-hd, hd]
            s_vals = [1.0, 1.0]

        rings: list[list[bmesh.types.BMVert]] = []
        for w, sc in zip(w_vals, s_vals):
            ring = [
                bm.verts.new(to_3d(cu + (u - cu) * sc, cv + (v - cv) * sc, w))
                for u, v in pts_2d
            ]
            rings.append(ring)

        n = len(pts_2d)
        for ri in range(len(rings) - 1):
            r0, r1 = rings[ri], rings[ri + 1]
            for i in range(n):
                ni = (i + 1) % n
                bm.faces.new((r0[i], r0[ni], r1[ni], r1[i]))
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])

        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        if bevel > 0.0:
            sharp = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > 0.55]
            if sharp:
                bmesh.ops.bevel(bm, geom=sharp, offset=min(bevel, depth * 0.22), segments=bevel_segs, affect="EDGES", clamp_overlap=True)

        mat_r = Euler(rot, "XYZ").to_matrix().to_4x4()
        bmesh.ops.transform(bm, matrix=Matrix.Translation(Vector(center)) @ mat_r, verts=bm.verts)
        return self._finish_bm(bm, name, mat, smooth=smooth, uv_mode="box", uv_scale=uv_scale, sharp_angle_deg=sharp_angle_deg)

    def tube_path(
        self,
        name: str,
        pts: list[tuple[float, float, float]],
        radii: float | list[float],
        mat: bpy.types.Material,
        *,
        segs: int = 12,
        cap: bool = True,
        smooth: bool = True,
        uv_scale: float = 0.9,
    ) -> bpy.types.Object:
        """Sweep a smoothly framed circular/tapered tube along a 3D polyline."""
        bm = bmesh.new()
        vecs = [Vector(p) for p in pts]
        if isinstance(radii, (int, float)):
            r_list = [float(radii)] * len(vecs)
        else:
            r_list = [float(r) for r in radii]

        rings: list[list[bmesh.types.BMVert]] = []
        prev_u: Vector | None = None
        for idx, p in enumerate(vecs):
            if idx == 0:
                tang = (vecs[1] - vecs[0]).normalized()
            elif idx == len(vecs) - 1:
                tang = (vecs[-1] - vecs[-2]).normalized()
            else:
                tang = (vecs[idx + 1] - vecs[idx - 1]).normalized()
            if tang.length < 1e-6:
                tang = Vector((0.0, 0.0, 1.0))

            if prev_u is None:
                ref = Vector((1.0, 0.0, 0.0)) if abs(tang.x) < 0.85 else Vector((0.0, 1.0, 0.0))
                u = tang.cross(ref).normalized()
            else:
                u = (prev_u - tang * prev_u.dot(tang))
                if u.length < 1e-5:
                    ref = Vector((1.0, 0.0, 0.0)) if abs(tang.x) < 0.85 else Vector((0.0, 1.0, 0.0))
                    u = tang.cross(ref)
                u.normalize()
            v = tang.cross(u).normalized()
            prev_u = u

            rad = max(r_list[idx], 1e-4)
            ring: list[bmesh.types.BMVert] = []
            for s_i in range(segs):
                a = (2.0 * math.pi * s_i) / segs
                ring.append(bm.verts.new(p + (u * math.cos(a) + v * math.sin(a)) * rad))
            rings.append(ring)

        for ri in range(len(rings) - 1):
            r0, r1 = rings[ri], rings[ri + 1]
            for s_i in range(segs):
                ns = (s_i + 1) % segs
                bm.faces.new((r0[s_i], r0[ns], r1[ns], r1[s_i]))
        if cap and len(rings) >= 2:
            bm.faces.new(list(reversed(rings[0])))
            bm.faces.new(rings[-1])
        return self._finish_bm(bm, name, mat, smooth=smooth, uv_mode="cyl", uv_scale=uv_scale, sharp_angle_deg=55.0)

    def wheel_assembly(
        self,
        name: str,
        center: tuple[float, float, float],
        radius: float,
        width: float,
        tire_mat: bpy.types.Material,
        rim_mat: bpy.types.Material,
        brake_mat: bpy.types.Material | None = None,
        *,
        axis: str = "X",
        spokes: int = 5,
    ) -> None:
        """Realistic automotive wheel: chamfered rubber tire + concave alloy rim + spokes + brake disc."""
        rot = (0.0, math.pi * 0.5, 0.0) if axis == "X" else (math.pi * 0.5, 0.0, 0.0)
        hw = width * 0.5
        rim_r = radius * 0.62
        # Chamfered tire profile (r, z) revolved around Z then rotated onto axle
        tire_prof = [
            (rim_r * 0.96, -hw * 0.86),
            (radius * 0.86, -hw),
            (radius * 0.98, -hw * 0.88),
            (radius, -hw * 0.52),
            (radius, hw * 0.52),
            (radius * 0.98, hw * 0.88),
            (radius * 0.86, hw),
            (rim_r * 0.96, hw * 0.86),
        ]
        self.lathe(f"{name}_tire", tire_prof, center, tire_mat, segs=24, rot=rot, cap_bottom=True, cap_top=True, uv_scale=1.6, sharp_angle_deg=55.0)

        # Concave alloy rim barrel & hub
        rim_prof = [
            (rim_r * 0.28, -hw * 0.90),
            (rim_r * 0.95, -hw * 0.88),
            (rim_r * 0.98, -hw * 0.72),
            (rim_r * 0.98, hw * 0.72),
            (rim_r * 0.95, hw * 0.88),
            (rim_r * 0.28, hw * 0.90),
        ]
        self.lathe(f"{name}_rim", rim_prof, center, rim_mat, segs=20, rot=rot, cap_bottom=True, cap_top=True, sharp_angle_deg=35.0)

        # Sculpted wheel spokes on both outer faces
        bm = bmesh.new()
        mat_r = Euler(rot, "XYZ").to_matrix().to_4x4()
        mat_t = Matrix.Translation(Vector(center)) @ mat_r
        for side in (-1.0, 1.0):
            z_off = side * hw * 0.84
            for si in range(spokes):
                ang = (2.0 * math.pi * si) / spokes
                spoke_bm = bmesh.new()
                bmesh.ops.create_cube(spoke_bm, size=1.0)
                bmesh.ops.transform(
                    spoke_bm,
                    matrix=Matrix.Translation(Vector((math.cos(ang) * rim_r * 0.52, math.sin(ang) * rim_r * 0.52, z_off)))
                    @ Euler((0.0, 0.0, ang), "XYZ").to_matrix().to_4x4()
                    @ Matrix.Diagonal((rim_r * 0.78, rim_r * 0.14, width * 0.09, 1.0)),
                    verts=spoke_bm.verts,
                )
                for f in spoke_bm.faces:
                    verts_new = [bm.verts.new(v.co) for v in f.verts]
                    bm.faces.new(verts_new)
                spoke_bm.free()
        bmesh.ops.transform(bm, matrix=mat_t, verts=bm.verts)
        self._finish_bm(bm, f"{name}_spokes", rim_mat, smooth=False, uv_scale=1.0)

        if brake_mat is not None:
            self.cyl(f"{name}_disc", center, rim_r * 0.68, rim_r * 0.68, width * 0.28, brake_mat, segs=16, rot=rot)

    def foliage_card_cloud(
        self,
        name: str,
        anchors: list[tuple[tuple[float, float, float], float]],
        mat: bpy.types.Material,
        *,
        cards_per_anchor: int = 8,
        seed: int = 42,
        droop: float = 0.0,
        flat_bias: float = 0.0,
    ) -> bpy.types.Object:
        """Build a realistic airy canopy of cupped 3D crossed alpha-cutout botanical leaf cards."""
        rng = random.Random(seed)
        bm = bmesh.new()
        uv_layer = bm.loops.layers.uv.verify()

        def add_cupped_card(pos: Vector, w: float, h: float, rot_m: Matrix) -> None:
            # 2x2 subdivided slightly cupped quad (4 faces) for soft 3D light catch
            hw, hh = w * 0.5, h * 0.5
            cup = min(w, h) * 0.14
            grid_co = [
                [(-hw, 0.0, -hh), (0.0, cup, -hh), (hw, 0.0, -hh)],
                [(-hw, cup * 0.8, 0.0), (0.0, cup * 1.6, 0.0), (hw, cup * 0.8, 0.0)],
                [(-hw, -droop * hh, hh), (0.0, cup * 0.5 - droop * hh, hh), (hw, -droop * hh, hh)],
            ]
            grid_uv = [
                [(0.0, 0.0), (0.5, 0.0), (1.0, 0.0)],
                [(0.0, 0.5), (0.5, 0.5), (1.0, 0.5)],
                [(0.0, 1.0), (0.5, 1.0), (1.0, 1.0)],
            ]
            vgrid: list[list[bmesh.types.BMVert]] = []
            for r in range(3):
                row_v = []
                for c in range(3):
                    wc = pos + (rot_m @ Vector(grid_co[r][c]))
                    row_v.append(bm.verts.new(wc))
                vgrid.append(row_v)
            for r in range(2):
                for c in range(2):
                    f = bm.faces.new((vgrid[r][c], vgrid[r][c + 1], vgrid[r + 1][c + 1], vgrid[r + 1][c]))
                    uvs = (grid_uv[r][c], grid_uv[r][c + 1], grid_uv[r + 1][c + 1], grid_uv[r + 1][c])
                    for lp, uvc in zip(f.loops, uvs):
                        lp[uv_layer].uv = uvc

        for (ax, ay, az), rad in anchors:
            anchor_v = Vector((ax, ay, az))
            for k in range(cards_per_anchor):
                th = (2.0 * math.pi * k) / max(cards_per_anchor, 1) + rng.uniform(-0.45, 0.45)
                el = rng.uniform(-0.35, 0.82)
                dist = rad * rng.uniform(0.18, 0.78)
                offset = Vector((
                    math.cos(th) * math.cos(el) * dist,
                    math.sin(th) * math.cos(el) * dist,
                    math.sin(el) * dist * (0.65 if flat_bias > 0.3 else 0.9),
                ))
                pos = anchor_v + offset
                cw = rad * rng.uniform(0.75, 1.25)
                ch = rad * rng.uniform(0.75, 1.25) * (1.35 if droop > 0.2 else 1.0)
                rx = rng.uniform(-0.7, 0.7) + flat_bias * 0.95
                ry = rng.uniform(-0.6, 0.6)
                rz = th + rng.uniform(-0.8, 0.8)
                rot_m = Euler((rx, ry, rz), "XYZ").to_matrix()
                add_cupped_card(pos, cw, ch, rot_m)
                # Crossed second plane at ~70° for lush volume from all camera angles
                rot_m2 = Euler((rx + rng.uniform(-0.35, 0.35), ry + 0.25, rz + 1.18), "XYZ").to_matrix()
                add_cupped_card(pos, cw * 0.92, ch * 0.92, rot_m2)

        return self._finish_bm(bm, name, mat, smooth=True, preserve_uv=True, sharp_angle_deg=0.0)

    def normalize(
        self,
        target_size: tuple[float, float, float],
        *,
        uniform: bool = True,
    ) -> list[bpy.types.Object]:
        """Center XY on origin, ground min_Z = 0.0 (originAtBase=True), scale cleanly to target_size (X, Y_up, Z_depth)."""
        if not self.objs:
            return self.objs
        tx, ty_up, tz_depth = target_size
        min_v = Vector((1e9, 1e9, 1e9))
        max_v = Vector((-1e9, -1e9, -1e9))
        for obj in self.objs:
            for v in obj.data.vertices:
                co = obj.matrix_world @ v.co
                min_v.x = min(min_v.x, co.x)
                min_v.y = min(min_v.y, co.y)
                min_v.z = min(min_v.z, co.z)
                max_v.x = max(max_v.x, co.x)
                max_v.y = max(max_v.y, co.y)
                max_v.z = max(max_v.z, co.z)

        ext = max_v - min_v
        cx = (min_v.x + max_v.x) * 0.5
        cy = (min_v.y + max_v.y) * 0.5
        min_z = min_v.z

        # In Blender Z-up: X->width (tx), Y->depth (tz_depth), Z->height (ty_up)
        sx = tx / max(ext.x, 1e-4)
        sy = tz_depth / max(ext.y, 1e-4)
        sz = ty_up / max(ext.z, 1e-4)
        if uniform:
            u = min(sx, sy, sz)
            # Keep proportions crisp while fitting the larger hero axis cleanly
            s_vec = Vector((u, u, u))
        else:
            s_vec = Vector((sx, sy, sz))

        for obj in self.objs:
            me = obj.data
            for v in me.vertices:
                p = obj.matrix_world @ v.co
                v.co = Vector(((p.x - cx) * s_vec.x, (p.y - cy) * s_vec.y, (p.z - min_z) * s_vec.z))
            obj.matrix_world = Matrix.Identity(4)
            me.update()
        return self.objs


# ---------------------------------------------------------------------------
# AAA Studio EEVEE Scene & Dynamic Hero Framing for Crisp 180x180 Thumbnails
# ---------------------------------------------------------------------------
def setup_studio_scene(res: int = 180) -> tuple[Any, dict[str, Any]]:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    reset_image_cache()
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = 16
    scene.render.resolution_x = res
    scene.render.resolution_y = res
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.quality = 90

    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        scene.view_settings.view_transform = "Standard"
    scene.view_settings.exposure = 0.22

    # Crisp daylight studio IBL + sleek dark charcoal-slate backdrop (#27303d)
    world = bpy.data.worlds.new("HDStudioWorld")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    mix = nt.nodes.new("ShaderNodeMixShader")
    lp = nt.nodes.new("ShaderNodeLightPath")

    bg_cam = nt.nodes.new("ShaderNodeBackground")
    bg_cam.inputs["Color"].default_value = (0.022, 0.031, 0.048, 1.0)
    bg_cam.inputs["Strength"].default_value = 1.0

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    sep_xyz = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.16, 0.19, 0.24, 1.0)
    el_mid = ramp.color_ramp.elements.new(0.45)
    el_mid.color = (0.55, 0.62, 0.72, 1.0)
    ramp.color_ramp.elements[2].position = 0.85
    ramp.color_ramp.elements[2].color = (0.92, 0.96, 1.0, 1.0)
    bg_ibl = nt.nodes.new("ShaderNodeBackground")
    bg_ibl.inputs["Strength"].default_value = 1.85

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

    key_light = add_light("KeyLight", "SUN", 4.5, (1.0, 0.97, 0.92))
    key_light.rotation_euler = (0.65, 0.22, 0.54)
    fill_light = add_light("FillLight", "AREA", 180.0, (0.82, 0.91, 1.0))
    rim_light = add_light("RimLight", "AREA", 240.0, (1.0, 0.97, 0.94))
    top_light = add_light("TopSoftbox", "AREA", 150.0, (0.95, 0.98, 1.0))

    bm_disc = bmesh.new()
    bmesh.ops.create_cone(bm_disc, cap_ends=True, cap_tris=False, segments=48, radius1=1.0, radius2=1.0, depth=0.015)
    disc_mesh = bpy.data.meshes.new("StudioFloor")
    bm_disc.to_mesh(disc_mesh)
    bm_disc.free()
    disc_mat = bpy.data.materials.new("StudioFloorMat")
    disc_mat.use_nodes = True
    disc_bsdf = disc_mat.node_tree.nodes.get("Principled BSDF")
    if disc_bsdf:
        disc_bsdf.inputs["Base Color"].default_value = (0.009, 0.014, 0.024, 1.0)
        disc_bsdf.inputs["Roughness"].default_value = 0.94
    disc_mesh.materials.append(disc_mat)
    studio_disc = bpy.data.objects.new("StudioFloor", disc_mesh)
    rig_col.objects.link(studio_disc)

    cam_data = bpy.data.cameras.new("StudioCam")
    cam_data.lens = 50.0
    cam_data.sensor_width = 36.0
    cam_data.clip_start = 0.02
    cam_data.clip_end = 5000.0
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
    }


def frame_camera(
    rig: dict[str, Any],
    objs: list[Any],
    *,
    view_dir_tuple: tuple[float, float, float] = (0.68, -0.84, 0.42),
    light_boost: float = 1.0,
) -> None:
    cam_obj = rig["cam"]
    fill_light = rig["fill"]
    rim_light = rig["rim"]
    top_light = rig["top"]
    studio_disc = rig["disc"]

    bpy.context.view_layer.update()
    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    corners: list[Vector] = []
    for obj in objs:
        if obj.type != "MESH":
            continue
        for co in obj.bound_box:
            wc = obj.matrix_world @ Vector(co)
            corners.append(wc)
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)

    if not corners:
        return
    center = (min_v + max_v) * 0.5
    extent = max_v - min_v
    view_dir = Vector(view_dir_tuple).normalized()
    cam_rot = (-view_dir).to_track_quat("-Z", "Y").to_matrix()
    cam_right = cam_rot @ Vector((1.0, 0.0, 0.0))
    cam_up = cam_rot @ Vector((0.0, 1.0, 0.0))

    half_w = max(abs((c - center).dot(cam_right)) for c in corners)
    half_h = max(abs((c - center).dot(cam_up)) for c in corners)
    half_d = max(abs((c - center).dot(view_dir)) for c in corners)
    half_fov = math.atan(cam_obj.data.sensor_width / (2.0 * cam_obj.data.lens))
    req_dist = max(half_w, half_h, 0.08) / (math.tan(half_fov) * 0.80) + half_d * 0.92

    cam_obj.location = center + view_dir * req_dist
    cam_obj.rotation_euler = (-view_dir).to_track_quat("-Z", "Y").to_euler()
    cam_obj.data.clip_start = max(0.01, req_dist * 0.01)
    cam_obj.data.clip_end = max(500.0, req_dist * 12.0)

    disc_r = max(extent.x, extent.y, 0.4) * 1.15
    studio_disc.scale = (disc_r, disc_r, 1.0)
    studio_disc.location = (center.x, center.y, min_v.z - max(0.008, extent.z * 0.004))

    def place_area(light_obj: Any, offset_dir: Vector, energy_scale: float, size_scale: float) -> None:
        pos = center + offset_dir * (req_dist * 1.08)
        light_obj.location = pos
        light_obj.data.size = req_dist * size_scale
        light_obj.data.energy = (req_dist ** 2) * energy_scale * light_boost
        light_obj.rotation_euler = (center - pos).to_track_quat("-Z", "Y").to_euler()

    place_area(fill_light, Vector((-0.90, -0.75, 0.65)).normalized(), 4.2, 0.95)
    place_area(rim_light, Vector((0.52, 0.98, 0.78)).normalized(), 5.2, 0.85)
    place_area(top_light, Vector((0.08, -0.22, 1.15)).normalized(), 3.0, 1.05)


def clear_asset_collection(asset_col: bpy.types.Collection, *, purge_images: bool = False) -> None:
    for obj in list(asset_col.objects):
        data = obj.data
        obj_type = obj.type
        bpy.data.objects.remove(obj, do_unlink=True)
        if data is not None and data.users == 0:
            if obj_type == "MESH":
                bpy.data.meshes.remove(data)
            elif obj_type == "ARMATURE":
                bpy.data.armatures.remove(data)
            elif obj_type == "CURVE":
                bpy.data.curves.remove(data)
            elif obj_type == "LIGHT":
                bpy.data.lights.remove(data)
            elif obj_type == "CAMERA":
                bpy.data.cameras.remove(data)
    for mat in list(bpy.data.materials):
        if mat.name != "StudioFloorMat" and mat.users == 0:
            bpy.data.materials.remove(mat)
    for act in list(bpy.data.actions):
        if act.users == 0:
            bpy.data.actions.remove(act)
    if purge_images:
        for img in list(bpy.data.images):
            if img.users == 0:
                bpy.data.images.remove(img)
        _LOADED_IMAGES.clear()


def export_glb(objs: list[bpy.types.Object], glb_path: Path, *, export_animations: bool = False) -> None:
    glb_path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    mesh_objs = [o for o in objs if o.name in bpy.data.objects]
    for o in mesh_objs:
        o.select_set(True)
    if mesh_objs:
        bpy.context.view_layer.objects.active = mesh_objs[0]

    bpy.ops.export_scene.gltf(
        filepath=str(glb_path),
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=not export_animations,
        export_materials="EXPORT",
        export_texcoords=True,
        export_normals=True,
        export_tangents=True,
        export_animations=export_animations,
        export_draco_mesh_compression_enable=False,
    )
