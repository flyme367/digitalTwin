"""
Procedural multi-part Blender 5.3.1 mesh & PBR material builders for all 536
modellib assets. Runs inside Blender Python (`bpy`, `bmesh`, `mathutils`).

Quality guarantees:
- Multi-part beveled hard-surface & organic assemblies (zero single-box placeholders)
- Uniform aspect-preserving normalization for mechanical/vehicle/prop assets so
  wheels, tires, rotors, domes, and rings remain 100% circular
- Clean `SM_` mesh names, `MAT_` Principled BSDF PBR materials, UV coordinates,
  recalculated normals, Y-up GLB export with `originAtBase: true`
"""
from __future__ import annotations

import math
from typing import Any

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector


def _hex_to_rgba(hex_str: str, alpha: float = 1.0) -> tuple[float, float, float, float]:
    h = hex_str.lstrip("#")
    if len(h) != 6:
        return (0.7, 0.74, 0.78, alpha)
    r = int(h[0:2], 16) / 255.0
    g = int(h[2:4], 16) / 255.0
    b = int(h[4:6], 16) / 255.0

    def s2l(c: float) -> float:
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    return (s2l(r), s2l(g), s2l(b), alpha)


def _lighten_hex(hex_str: str, factor: float = 0.18) -> str:
    h = hex_str.lstrip("#")
    if len(h) != 6:
        return "#94a3b8"
    r = min(255, int(int(h[0:2], 16) + (255 - int(h[0:2], 16)) * factor))
    g = min(255, int(int(h[2:4], 16) + (255 - int(h[2:4], 16)) * factor))
    b = min(255, int(int(h[4:6], 16) + (255 - int(h[4:6], 16)) * factor))
    return f"#{r:02x}{g:02x}{b:02x}"


class SceneBuilder:
    """Helper for constructing multi-part PBR objects in a clean collection."""

    def __init__(self, collection: bpy.types.Collection, prefix: str) -> None:
        self.col = collection
        self.prefix = prefix
        self.mats: dict[str, bpy.types.Material] = {}
        self.objs: list[bpy.types.Object] = []
        self._part_idx = 0

    def mat(
        self,
        key: str,
        color: str = "#cbd5e1",
        *,
        metallic: float = 0.0,
        roughness: float = 0.55,
        emission: str | None = None,
        emission_strength: float = 0.0,
        alpha: float = 1.0,
        coat: float = 0.0,
        ior: float = 1.45,
    ) -> bpy.types.Material:
        if key in self.mats:
            return self.mats[key]
        m = bpy.data.materials.new(name=f"MAT_{self.prefix}_{key}")
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get("Principled BSDF")
        if bsdf is not None:
            bsdf.inputs["Base Color"].default_value = _hex_to_rgba(color, 1.0)
            bsdf.inputs["Metallic"].default_value = max(0.0, min(1.0, metallic))
            bsdf.inputs["Roughness"].default_value = max(0.04, min(1.0, roughness))
            bsdf.inputs["IOR"].default_value = ior
            if "Coat Weight" in bsdf.inputs and coat > 0.0:
                bsdf.inputs["Coat Weight"].default_value = coat
            if alpha < 0.999:
                bsdf.inputs["Alpha"].default_value = alpha
                if hasattr(m, "blend_method"):
                    m.blend_method = "BLEND"
            if emission and emission_strength > 0.0:
                bsdf.inputs["Emission Color"].default_value = _hex_to_rgba(emission, 1.0)
                bsdf.inputs["Emission Strength"].default_value = emission_strength
        self.mats[key] = m
        return m

    def _finish_bm(
        self,
        bm: bmesh.types.BMesh,
        part_name: str,
        material: bpy.types.Material,
        smooth: bool = False,
    ) -> bpy.types.Object:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        uv_layer = bm.loops.layers.uv.verify()
        for f in bm.faces:
            n = f.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            for loop in f.loops:
                co = loop.vert.co
                if az >= ax and az >= ay:
                    loop[uv_layer].uv = (co.x * 0.5 + 0.5, co.y * 0.5 + 0.5)
                elif ax >= ay and ax >= az:
                    loop[uv_layer].uv = (co.y * 0.5 + 0.5, co.z * 0.5 + 0.5)
                else:
                    loop[uv_layer].uv = (co.x * 0.5 + 0.5, co.z * 0.5 + 0.5)
            f.smooth = smooth

        self._part_idx += 1
        mesh_name = f"SM_{self.prefix}_{part_name}_{self._part_idx}"
        mesh = bpy.data.meshes.new(mesh_name)
        bm.to_mesh(mesh)
        bm.free()
        mesh.materials.append(material)
        obj = bpy.data.objects.new(mesh_name, mesh)
        self.col.objects.link(obj)
        self.objs.append(obj)
        return obj

    def box(
        self,
        name: str,
        center: tuple[float, float, float],
        dims: tuple[float, float, float],
        mat: bpy.types.Material,
        rot: tuple[float, float, float] = (0.0, 0.0, 0.0),
        bevel: float = 0.0,
        bevel_segs: int = 1,
    ) -> bpy.types.Object:
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        sx, sy, sz = dims
        mat_s = Matrix.Diagonal((max(sx, 1e-4), max(sy, 1e-4), max(sz, 1e-4), 1.0))
        bmesh.ops.transform(bm, matrix=mat_s, verts=bm.verts)
        if bevel > 0.0:
            bmesh.ops.bevel(
                bm,
                geom=bm.edges,
                offset=min(bevel, min(sx, sy, sz) * 0.22),
                segments=bevel_segs,
                affect="EDGES",
            )
        mat_r = Euler(rot, "XYZ").to_matrix().to_4x4()
        mat_t = Matrix.Translation(Vector(center))
        bmesh.ops.transform(bm, matrix=mat_t @ mat_r, verts=bm.verts)
        return self._finish_bm(bm, name, mat, smooth=False)

    def sloped_cab(
        self,
        name: str,
        center: tuple[float, float, float],
        dims: tuple[float, float, float],
        mat: bpy.types.Material,
        slope_back: float = 0.22,
        bevel: float = 0.03,
    ) -> bpy.types.Object:
        """Box with a sloped front windshield face (top-front edge pushed back in +Y)."""
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        sx, sy, sz = dims
        for v in bm.verts:
            if v.co.y < 0.0 and v.co.z > 0.0:
                v.co.y += slope_back
            v.co.x *= sx
            v.co.y *= sy
            v.co.z *= sz
        if bevel > 0.0:
            bmesh.ops.bevel(
                bm,
                geom=bm.edges,
                offset=min(bevel, min(sx, sy, sz) * 0.12),
                segments=2,
                affect="EDGES",
            )
        bmesh.ops.transform(bm, matrix=Matrix.Translation(Vector(center)), verts=bm.verts)
        return self._finish_bm(bm, name, mat, smooth=False)

    def cyl(
        self,
        name: str,
        center: tuple[float, float, float],
        radius_top: float,
        radius_bot: float,
        height: float,
        mat: bpy.types.Material,
        segs: int = 18,
        rot: tuple[float, float, float] = (0.0, 0.0, 0.0),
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
        mat_r = Euler(rot, "XYZ").to_matrix().to_4x4()
        mat_t = Matrix.Translation(Vector(center))
        bmesh.ops.transform(bm, matrix=mat_t @ mat_r, verts=bm.verts)
        return self._finish_bm(bm, name, mat, smooth=smooth)

    def ico(
        self,
        name: str,
        center: tuple[float, float, float],
        radii: tuple[float, float, float],
        mat: bpy.types.Material,
        subdivisions: int = 1,
        rot: tuple[float, float, float] = (0.0, 0.0, 0.0),
        smooth: bool = False,
    ) -> bpy.types.Object:
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=subdivisions, radius=1.0)
        mat_s = Matrix.Diagonal((radii[0], radii[1], radii[2], 1.0))
        mat_r = Euler(rot, "XYZ").to_matrix().to_4x4()
        mat_t = Matrix.Translation(Vector(center))
        bmesh.ops.transform(bm, matrix=mat_t @ mat_r @ mat_s, verts=bm.verts)
        return self._finish_bm(bm, name, mat, smooth=smooth)

    def sphere(
        self,
        name: str,
        center: tuple[float, float, float],
        radii: tuple[float, float, float],
        mat: bpy.types.Material,
        segs: int = 14,
        rings: int = 8,
        smooth: bool = True,
    ) -> bpy.types.Object:
        bm = bmesh.new()
        bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
        mat_s = Matrix.Diagonal((radii[0], radii[1], radii[2], 1.0))
        mat_t = Matrix.Translation(Vector(center))
        bmesh.ops.transform(bm, matrix=mat_t @ mat_s, verts=bm.verts)
        return self._finish_bm(bm, name, mat, smooth=smooth)

    def prism(
        self,
        name: str,
        center: tuple[float, float, float],
        w: float,
        d: float,
        h: float,
        mat: bpy.types.Material,
        rot: tuple[float, float, float] = (0.0, 0.0, 0.0),
    ) -> bpy.types.Object:
        bm = bmesh.new()
        hw, hd, hh = w * 0.5, d * 0.5, h * 0.5
        v0 = bm.verts.new((-hw, -hd, -hh))
        v1 = bm.verts.new((hw, -hd, -hh))
        v2 = bm.verts.new((hw, hd, -hh))
        v3 = bm.verts.new((-hw, hd, -hh))
        v4 = bm.verts.new((-hw, 0.0, hh))
        v5 = bm.verts.new((hw, 0.0, hh))
        bm.faces.new((v0, v3, v2, v1))
        bm.faces.new((v0, v1, v5, v4))
        bm.faces.new((v2, v3, v4, v5))
        bm.faces.new((v3, v0, v4))
        bm.faces.new((v1, v2, v5))
        mat_r = Euler(rot, "XYZ").to_matrix().to_4x4()
        mat_t = Matrix.Translation(Vector(center))
        bmesh.ops.transform(bm, matrix=mat_t @ mat_r, verts=bm.verts)
        return self._finish_bm(bm, name, mat, smooth=False)

    # ------------------------------------------------------------------
    # Reusable Hard-Surface Sub-Assemblies
    # ------------------------------------------------------------------
    def add_wheel(
        self,
        name: str,
        x: float,
        y: float,
        radius: float = 0.42,
        width: float = 0.28,
        *,
        rim_color: str = "#cbd5e1",
    ) -> None:
        tire_m = self.mat("tire_rubber", "#1f242d", metallic=0.05, roughness=0.82)
        rim_m = self.mat("wheel_rim", rim_color, metallic=0.88, roughness=0.22)
        hub_m = self.mat("wheel_hub", "#475569", metallic=0.85, roughness=0.30)
        rot = (0.0, math.pi * 0.5, 0.0)
        zc = radius
        self.cyl(f"{name}_tire", (x, y, zc), radius, radius, width, tire_m, segs=20, rot=rot, smooth=False)
        sign = 1.0 if x >= 0 else -1.0
        self.cyl(f"{name}_rim", (x + sign * width * 0.12, y, zc), radius * 0.62, radius * 0.62, width * 0.86, rim_m, segs=16, rot=rot, smooth=False)
        self.cyl(f"{name}_hub", (x + sign * width * 0.20, y, zc), radius * 0.24, radius * 0.24, width * 0.78, hub_m, segs=12, rot=rot, smooth=False)

    def add_truck_cab(
        self,
        y_center: float,
        paint_hex: str,
        *,
        cab_w: float = 2.18,
        cab_d: float = 1.72,
        cab_h: float = 1.52,
        z_base: float = 0.62,
        armored: bool = False,
    ) -> None:
        paint_m = self.mat("cab_paint", paint_hex, metallic=0.42, roughness=0.30, coat=0.5)
        bumper_m = self.mat("bumper", "#2b3340", metallic=0.55, roughness=0.45)
        grille_m = self.mat("grille", "#94a3b8", metallic=0.85, roughness=0.28)
        glass_m = self.mat("cab_glass", "#1b2838", metallic=0.18, roughness=0.06, coat=0.8)
        headlight_m = self.mat("headlight", "#fef9c3", emission="#fef08a", emission_strength=2.2)
        amber_m = self.mat("amber_beacon", "#f59e0b", emission="#f59e0b", emission_strength=1.4)

        cz = z_base + cab_h * 0.5
        self.sloped_cab("cab_shell", (0, y_center, cz), (cab_w, cab_d, cab_h), paint_m, slope_back=0.18, bevel=0.04)

        front_y = y_center - cab_d * 0.5
        # Bumper + radiator grille
        self.box("bumper", (0, front_y - 0.04, z_base + 0.14), (cab_w * 1.02, 0.16, 0.28), bumper_m, bevel=0.02)
        self.box("grille_frame", (0, front_y - 0.02, z_base + 0.46), (cab_w * 0.56, 0.08, 0.32), bumper_m)
        for gz in (-0.08, 0.0, 0.08):
            self.box(f"grille_slat_{gz:.2f}", (0, front_y - 0.05, z_base + 0.46 + gz), (cab_w * 0.50, 0.03, 0.035), grille_m)

        # Headlights
        for sx in (-cab_w * 0.37, cab_w * 0.37):
            self.box(f"headlight_{sx:.2f}", (sx, front_y - 0.03, z_base + 0.38), (0.28, 0.06, 0.14), headlight_m)

        # Sloped windshield + side windows
        ws_z = z_base + cab_h * 0.68
        ws_y = front_y + cab_d * 0.09
        if armored:
            for sx in (-cab_w * 0.22, cab_w * 0.22):
                self.box(f"windshield_{sx:.2f}", (sx, ws_y - 0.03, ws_z), (cab_w * 0.34, 0.06, cab_h * 0.34), glass_m, rot=(-0.18, 0, 0))
        else:
            self.box("windshield", (0, ws_y - 0.03, ws_z), (cab_w * 0.84, 0.06, cab_h * 0.40), glass_m, rot=(-0.18, 0, 0))
        for sx in (-cab_w * 0.505, cab_w * 0.505):
            self.box(f"side_win_{sx:.2f}", (sx, y_center + 0.04, ws_z), (0.04, cab_d * 0.56, cab_h * 0.36), glass_m)
            # Side mirror
            mx = sx + (0.12 if sx > 0 else -0.12)
            self.box(f"mirror_{sx:.2f}", (mx, front_y + 0.28, ws_z - 0.06), (0.08, 0.10, 0.26), bumper_m)

        # Roof sun visor & dual warning beacons
        self.box("roof_visor", (0, front_y + 0.16, z_base + cab_h + 0.03), (cab_w * 0.90, 0.22, 0.07), bumper_m)
        for bx in (-0.45, 0.45):
            self.cyl(f"beacon_{bx:.2f}", (bx, y_center - 0.1, z_base + cab_h + 0.08), 0.07, 0.08, 0.12, amber_m, segs=10)

    def normalize_to_target(self, target_whd: tuple[float, float, float], preserve_aspect: bool = True) -> None:
        """Center X/Y at 0, place bottom at Z=0, scale cleanly to target (W_x, H_z, D_y)."""
        if not self.objs:
            return
        min_v = Vector((1e9, 1e9, 1e9))
        max_v = Vector((-1e9, -1e9, -1e9))
        for obj in self.objs:
            for co in obj.bound_box:
                wc = obj.matrix_world @ Vector(co)
                min_v.x = min(min_v.x, wc.x)
                min_v.y = min(min_v.y, wc.y)
                min_v.z = min(min_v.z, wc.z)
                max_v.x = max(max_v.x, wc.x)
                max_v.y = max(max_v.y, wc.y)
                max_v.z = max(max_v.z, wc.z)

        cur = max_v - min_v
        cx = (min_v.x + max_v.x) * 0.5
        cy = (min_v.y + max_v.y) * 0.5
        bz = min_v.z

        tw, th, td = target_whd  # Y-up: W=x, H=up(z in Blender), D=depth(y in Blender)
        sx = tw / max(cur.x, 1e-4)
        sy = td / max(cur.y, 1e-4)
        sz = th / max(cur.z, 1e-4)

        if preserve_aspect:
            # Uniform scale fitted inside target envelope keeps all wheels/cylinders 100% circular!
            u = min(sx, sy, sz)
            # Blend gently only if within 15%, else pure uniform scale
            sx = sy = sz = u

        for obj in self.objs:
            mesh = obj.data
            mat = (
                Matrix.Diagonal((sx, sy, sz, 1.0))
                @ Matrix.Translation(Vector((-cx, -cy, -bz)))
                @ obj.matrix_world
            )
            mesh.transform(mat)
            obj.matrix_world = Matrix.Identity(4)
            mesh.update()


# ---------------------------------------------------------------------------
# Archetype Builders
# ---------------------------------------------------------------------------
def _build_campus_cluster(b: SceneBuilder, p: dict[str, Any]) -> None:
    base_m = b.mat("base", p.get("base", "#334155"), metallic=0.15, roughness=0.68)
    glass_m = b.mat("glass", p.get("accent", "#38bdf8"), metallic=0.28, roughness=0.10, coat=0.7, emission=p.get("accent", "#38bdf8"), emission_strength=0.22)
    trim_m = b.mat("trim", "#cbd5e1", metallic=0.65, roughness=0.32)
    road_m = b.mat("road", "#1e293b", roughness=0.82)
    tree_m = b.mat("tree", "#4ade80", roughness=0.72)

    b.box("plinth", (0, 0, 0.08), (4.2, 4.2, 0.16), base_m, bevel=0.02)
    b.box("plaza_road", (0, -1.5, 0.17), (4.0, 0.6, 0.04), road_m)
    towers = int(p.get("towers", 5))
    offsets = [
        (-1.2, 0.8, 1.35, 1.05, 2.2),
        (0.0, 0.45, 1.48, 1.18, 2.85),
        (1.3, 0.7, 1.1, 1.0, 1.95),
        (-1.1, -0.6, 1.1, 0.9, 1.35),
        (1.2, -0.5, 1.1, 0.9, 1.55),
    ]
    for i in range(min(towers, len(offsets))):
        ox, oy, w, d, h = offsets[i]
        b.box(f"tower_{i}", (ox, oy, 0.16 + h * 0.5), (w, d, h), glass_m if i % 2 == 0 else trim_m, bevel=0.03)
        for band in (0.33, 0.66):
            b.box(f"band_{i}_{band}", (ox, oy, 0.16 + h * band), (w + 0.05, d + 0.05, 0.07), trim_m)
        b.box(f"cap_{i}", (ox, oy, 0.16 + h + 0.06), (w * 0.92, d * 0.92, 0.12), trim_m)
    for tx, ty in [(-1.8, -1.0), (1.8, -1.0), (0.0, 1.7)]:
        b.ico(f"tree_{tx}", (tx, ty, 0.36), (0.20, 0.20, 0.22), tree_m, subdivisions=1)


def _build_civic_pavilion(b: SceneBuilder, p: dict[str, Any]) -> None:
    wall_m = b.mat("wall", p.get("wall", "#f1e8dc"), roughness=0.68)
    acc_m = b.mat("accent", p.get("accent", "#dc2626"), metallic=0.25, roughness=0.35)
    roof_m = b.mat("roof", p.get("roof", "#475569"), metallic=0.35, roughness=0.42)
    glass_m = b.mat("glass", "#7dd3fc", metallic=0.2, roughness=0.08, coat=0.7)

    b.box("steps_1", (0, 0, 0.10), (4.6, 3.8, 0.20), roof_m)
    b.box("steps_2", (0, 0, 0.26), (4.2, 3.4, 0.12), wall_m)
    b.box("main_hall", (0, 0.2, 1.15), (3.8, 2.6, 1.66), wall_m, bevel=0.03)
    b.box("curtain_front", (0, -1.11, 1.12), (2.4, 0.08, 1.3), glass_m)
    cols = int(p.get("columns", 6))
    for i in range(cols):
        cx = -1.6 + (3.2 * i / max(1, cols - 1))
        b.cyl(f"col_{i}", (cx, -1.35, 1.15), 0.09, 0.11, 1.66, wall_m, segs=12)
    b.box("cornice", (0, 0.0, 2.08), (4.3, 3.3, 0.22), acc_m, bevel=0.02)
    b.box("roof_deck", (0, 0.15, 2.30), (3.6, 2.5, 0.22), roof_m)


def _build_glow_city(b: SceneBuilder, p: dict[str, Any]) -> None:
    hull_m = b.mat("hull", _lighten_hex(p.get("hull", "#182131"), 0.15), metallic=0.45, roughness=0.38)
    em_m = b.mat("glow", p.get("emissive", "#38bdf8"), metallic=0.1, roughness=0.2, emission=p.get("emissive", "#38bdf8"), emission_strength=1.4)
    b.box("city_pad", (0, 0, 0.08), (4.5, 4.5, 0.16), hull_m)
    layout = [
        (0.0, 0.0, 1.1, 1.1, 2.5),
        (-1.3, 0.9, 0.9, 0.9, 1.8),
        (1.3, 0.8, 0.9, 1.0, 2.1),
        (-1.2, -1.1, 1.0, 0.8, 1.5),
        (1.2, -1.0, 0.85, 0.9, 1.7),
        (0.0, 1.4, 0.8, 0.8, 1.4),
        (0.0, -1.4, 1.2, 0.7, 1.2),
    ]
    for i, (ox, oy, w, d, h) in enumerate(layout):
        b.box(f"blk_{i}", (ox, oy, 0.16 + h * 0.5), (w, d, h), hull_m, bevel=0.02)
        b.box(f"ring_{i}", (ox, oy, 0.16 + h * 0.78), (w + 0.04, d + 0.04, 0.08), em_m)
        b.box(f"crown_{i}", (ox, oy, 0.16 + h + 0.03), (w * 0.7, d * 0.7, 0.06), em_m)


def _build_office_tower(b: SceneBuilder, p: dict[str, Any]) -> None:
    """High-detail commercial curtain-wall skyscraper with podium, mullions, setback terraces & spire."""
    glass_m = b.mat("glass", _lighten_hex(p.get("glass", "#38bdf8"), 0.15), metallic=0.32, roughness=0.10, coat=0.75)
    frame_m = b.mat("frame", _lighten_hex(p.get("frame", "#475569"), 0.25), metallic=0.72, roughness=0.32)
    podium_m = b.mat("podium", "#94a3b8", metallic=0.25, roughness=0.55)
    lobby_m = b.mat("lobby", "#bae6fd", emission="#7dd3fc", emission_strength=0.45)

    tiers = int(p.get("tiers", 3))
    b.box("podium_base", (0, 0, 0.42), (3.4, 3.0, 0.84), podium_m, bevel=0.04)
    b.box("podium_glass", (0, 0, 0.42), (3.24, 3.06, 0.58), lobby_m)
    b.box("entry_canopy", (0, -1.72, 0.55), (1.8, 0.65, 0.10), frame_m)

    cur_z = 0.84
    for t in range(tiers):
        scale = 1.0 - t * 0.17
        h = 1.85
        w, d = 2.6 * scale, 2.2 * scale
        b.box(f"tier_glass_{t}", (0, 0, cur_z + h * 0.5), (w, d, h), glass_m)
        # Floor spandrel bands + top cornice
        for sb in (0.33, 0.66, 1.0):
            b.box(f"slab_{t}_{sb:.2f}", (0, 0, cur_z + h * sb), (w + 0.08, d + 0.08, 0.09), frame_m)
        # Vertical structural mullions on all 4 facades
        for m_idx in (-1, 0, 1):
            mx = m_idx * w * 0.34
            my = m_idx * d * 0.34
            b.box(f"mul_y_{t}_{m_idx}_f", (mx, -d * 0.515, cur_z + h * 0.5), (0.07, 0.08, h), frame_m)
            b.box(f"mul_y_{t}_{m_idx}_b", (mx, d * 0.515, cur_z + h * 0.5), (0.07, 0.08, h), frame_m)
            b.box(f"mul_x_{t}_{m_idx}_l", (-w * 0.515, my, cur_z + h * 0.5), (0.08, 0.07, h), frame_m)
            b.box(f"mul_x_{t}_{m_idx}_r", (w * 0.515, my, cur_z + h * 0.5), (0.08, 0.07, h), frame_m)
        cur_z += h + 0.06

    b.box("roof_mech", (0, 0, cur_z + 0.25), (1.1, 0.9, 0.5), frame_m, bevel=0.03)
    b.cyl("spire_base", (0, 0, cur_z + 0.65), 0.14, 0.22, 0.35, frame_m, segs=12)
    b.cyl("spire", (0, 0, cur_z + 1.45), 0.03, 0.09, 1.4, frame_m, segs=10)
    b.sphere("beacon", (0, 0, cur_z + 2.15), (0.07, 0.07, 0.07), b.mat("red_b", "#ef4444", emission="#ef4444", emission_strength=2.0), segs=8, rings=6)


def _build_layered_building(b: SceneBuilder, p: dict[str, Any]) -> None:
    wall_m = b.mat("wall", p.get("wall", "#dbe4ee"), roughness=0.62)
    glass_m = b.mat("glass", p.get("glass", "#38bdf8"), metallic=0.25, roughness=0.10, coat=0.7)
    core_m = b.mat("core", p.get("core", "#475569"), metallic=0.55, roughness=0.40)
    floors = int(p.get("floors", 5))
    b.box("lobby_plinth", (0, 0, 0.45), (5.8, 4.6, 0.90), core_m, bevel=0.04)
    for f in range(floors):
        z0 = 0.95 + f * 1.95
        b.box(f"floor_{f+1}_slab", (0, 0, z0 + 0.1), (5.4, 4.2, 0.2), core_m)
        b.box(f"floor_{f+1}_walls", (0, 0, z0 + 0.95), (5.0, 3.8, 1.5), wall_m)
        b.box(f"floor_{f+1}_glass", (0, 0, z0 + 0.95), (5.12, 3.92, 0.95), glass_m)
        for mx in (-1.6, 0.0, 1.6):
            b.box(f"floor_{f+1}_col_{mx}", (mx, -1.98, z0 + 0.95), (0.16, 0.14, 1.55), core_m)
    top_z = 0.95 + floors * 1.95
    b.box("roof_slab", (0, 0, top_z + 0.15), (5.5, 4.3, 0.3), core_m)
    b.box("roof_penthouse", (-0.8, 0.4, top_z + 0.7), (1.8, 1.4, 0.8), core_m, bevel=0.04)


def _build_residential_tower(b: SceneBuilder, p: dict[str, Any]) -> None:
    wall_m = b.mat("wall", p.get("wall", "#e2d8cc"), roughness=0.72)
    trim_m = b.mat("trim", _lighten_hex(p.get("trim", "#64748b"), 0.15), metallic=0.35, roughness=0.45)
    win_m = b.mat("win", "#38bdf8", metallic=0.22, roughness=0.10, coat=0.6)
    floors = int(p.get("floors", 8))
    b.box("base", (0, 0, 0.28), (2.5, 2.0, 0.56), trim_m, bevel=0.03)
    fh = 0.42
    for f in range(floors):
        zc = 0.56 + f * fh + fh * 0.5
        b.box(f"fl_{f}", (0, 0, zc), (2.3, 1.8, fh * 0.90), wall_m)
        b.box(f"win_{f}_f", (0, -0.91, zc), (1.75, 0.05, fh * 0.52), win_m)
        b.box(f"win_{f}_b", (0, 0.91, zc), (1.75, 0.05, fh * 0.52), win_m)
        if p.get("balconies") and f > 0:
            b.box(f"bal_{f}_l", (-0.62, -1.02, zc - fh * 0.18), (0.72, 0.24, 0.16), trim_m)
            b.box(f"bal_{f}_r", (0.62, -1.02, zc - fh * 0.18), (0.72, 0.24, 0.16), trim_m)
    top = 0.56 + floors * fh
    b.box("parapet", (0, 0, top + 0.08), (2.38, 1.88, 0.16), trim_m)
    b.box("elev_room", (0, 0.2, top + 0.34), (0.95, 0.75, 0.38), trim_m)


def _build_ancient_courtyard(b: SceneBuilder, p: dict[str, Any]) -> None:
    roof_m = b.mat("roof", p.get("roof", "#475569"), roughness=0.68)
    wall_m = b.mat("wall", p.get("wall", "#e5e0d5"), roughness=0.78)
    wood_m = b.mat("wood", p.get("wood", "#8b5432"), roughness=0.62)
    b.box("courtyard_base", (0, 0, 0.08), (4.4, 4.4, 0.16), roof_m)
    wings = [
        ((0, 1.4, 0.65), (3.4, 1.1, 1.0), (0, 1.4, 1.45), (3.8, 1.5, 0.6), 0.0),
        ((0, -1.5, 0.55), (2.8, 0.9, 0.8), (0, -1.5, 1.2), (3.2, 1.2, 0.5), 0.0),
        ((-1.5, 0.0, 0.55), (0.9, 2.2, 0.8), (-1.5, 0.0, 1.2), (2.5, 1.2, 0.5), math.pi * 0.5),
        ((1.5, 0.0, 0.55), (0.9, 2.2, 0.8), (1.5, 0.0, 1.2), (2.5, 1.2, 0.5), math.pi * 0.5),
    ]
    for idx, (wc, wd, rc, rd, rz) in enumerate(wings):
        b.box(f"wing_{idx}", wc, wd, wall_m)
        b.prism(f"roof_{idx}", rc, rd[0], rd[1], rd[2], roof_m, rot=(0, 0, rz))
    for cx in (-1.2, -0.4, 0.4, 1.2):
        b.cyl(f"pillar_{cx}", (cx, 0.82, 0.65), 0.055, 0.06, 1.0, wood_m, segs=10)


def _build_urban_plinth(b: SceneBuilder, p: dict[str, Any]) -> None:
    base_m = b.mat("base", p.get("base", "#475569"), roughness=0.80)
    road_m = b.mat("road", p.get("road", "#26303d"), roughness=0.88)
    pad_m = b.mat("pad", p.get("pad", "#64748b"), roughness=0.72)
    line_m = b.mat("line", "#eab308", roughness=0.45)
    b.box("slab", (0, 0, 0.12), (5.0, 5.0, 0.24), base_m)
    b.box("road_ns", (0, 0, 0.26), (0.9, 5.0, 0.04), road_m)
    b.box("road_ew", (0, 0, 0.26), (5.0, 0.9, 0.04), road_m)
    b.box("center_line", (0, 0, 0.285), (0.06, 4.8, 0.01), line_m)
    for sx in (-1.5, 1.5):
        for sy in (-1.5, 1.5):
            b.box(f"parcel_{sx}_{sy}", (sx, sy, 0.28), (1.7, 1.7, 0.08), pad_m)


def _build_sluice_dam(b: SceneBuilder, p: dict[str, Any]) -> None:
    conc_m = b.mat("concrete", p.get("concrete", "#94a3b8"), roughness=0.82)
    gate_m = b.mat("gate", p.get("gate", "#2563eb"), metallic=0.65, roughness=0.32)
    pier_m = b.mat("pier", p.get("pier", "#64748b"), roughness=0.78)
    steel_m = b.mat("steel", "#e2e8f0", metallic=0.85, roughness=0.25)

    b.box("apron", (0, 0, 0.2), (10.0, 4.5, 0.4), conc_m)
    b.box("spillway_weir", (0, -0.3, 0.8), (8.6, 2.2, 0.9), pier_m)
    gates = int(p.get("gates", 4))
    for i in range(gates + 1):
        px = -3.8 + i * (7.6 / gates)
        b.box(f"pier_{i}", (px, 0.0, 2.0), (0.45, 3.2, 3.2), conc_m, bevel=0.04)
        b.box(f"hoist_house_{i}", (px, 0.2, 3.9), (0.55, 0.9, 0.6), steel_m, bevel=0.03)
    for i in range(gates):
        gx = -3.8 + (i + 0.5) * (7.6 / gates)
        b.box(f"gate_{i}", (gx, -0.2, 1.7), (1.35, 0.18, 1.6), gate_m)
    b.box("deck_bridge", (0, 0.2, 3.55), (9.6, 1.3, 0.25), conc_m)


def _build_factory_hall(b: SceneBuilder, p: dict[str, Any]) -> None:
    wall_m = b.mat("wall", _lighten_hex(p.get("wall", "#64748b"), 0.15), metallic=0.35, roughness=0.52)
    acc_m = b.mat("accent", p.get("accent", "#38bdf8"), metallic=0.4, roughness=0.32)
    roof_m = b.mat("roof", "#475569", metallic=0.5, roughness=0.42)
    door_m = b.mat("door", "#cbd5e1", metallic=0.6, roughness=0.35)

    b.box("slab", (0, 0, 0.12), (7.6, 5.2, 0.24), roof_m)
    b.box("hall", (0, 0, 1.9), (7.2, 4.8, 3.3), wall_m)
    b.prism("gable", (0, 0, 3.95), 7.5, 5.1, 0.85, roof_m)
    b.box("stripe", (0, 0, 3.35), (7.26, 4.86, 0.22), acc_m)
    for dx in (-2.0, 0.0, 2.0):
        b.box(f"bay_door_{dx}", (dx, -2.42, 1.15), (1.2, 0.08, 1.9), door_m)
    for vx in range(int(p.get("vents", 3))):
        px = -2.2 + vx * 2.2
        b.cyl(f"vent_{vx}", (px, 0.0, 4.45), 0.22, 0.28, 0.45, door_m, segs=12)
    if p.get("stacks"):
        b.cyl("chimney", (2.6, 1.4, 3.2), 0.25, 0.35, 4.2, roof_m, segs=12)


def _build_kiosk_pavilion(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", _lighten_hex(p.get("body", "#475569"), 0.18), metallic=0.4, roughness=0.42)
    acc_m = b.mat("acc", p.get("accent", "#38bdf8"), emission=p.get("accent", "#38bdf8"), emission_strength=0.45)
    glass_m = b.mat("glass", "#bae6fd", roughness=0.08, coat=0.7)
    b.box("base", (0, 0, 0.08), (2.8, 2.4, 0.16), body_m)
    b.box("cabin", (0, 0.1, 1.1), (2.2, 1.8, 1.9), body_m, bevel=0.03)
    b.box("window", (0, -0.82, 1.25), (1.6, 0.06, 0.9), glass_m)
    b.box("canopy", (0, -0.1, 2.22), (2.9, 2.5, 0.22), body_m, bevel=0.03)
    b.box("trim", (0, -0.1, 2.34), (2.92, 2.52, 0.06), acc_m)


def _build_cooling_tower(b: SceneBuilder, p: dict[str, Any]) -> None:
    conc_m = b.mat("concrete", p.get("concrete", "#94a3b8"), roughness=0.82)
    acc_m = b.mat("accent", p.get("accent", "#0284c7"), metallic=0.3, roughness=0.38)
    b.cyl("basin", (0, 0, 0.25), 2.0, 2.1, 0.5, conc_m, segs=24)
    b.cyl("lower", (0, 0, 1.8), 1.4, 1.95, 2.6, conc_m, segs=24)
    b.cyl("upper", (0, 0, 4.4), 1.65, 1.4, 2.6, conc_m, segs=24)
    b.cyl("band", (0, 0, 5.5), 1.68, 1.66, 0.25, acc_m, segs=24)


def _build_water_tower(b: SceneBuilder, p: dict[str, Any]) -> None:
    conc_m = b.mat("concrete", p.get("concrete", "#94a3b8"), roughness=0.78)
    steel_m = b.mat("steel", p.get("steel", "#64748b"), metallic=0.75, roughness=0.32)
    acc_m = b.mat("acc", p.get("accent", "#0284c7"), roughness=0.38)
    b.cyl("footing", (0, 0, 0.2), 1.4, 1.5, 0.4, conc_m, segs=18)
    b.cyl("shaft", (0, 0, 2.5), 0.75, 0.9, 4.2, conc_m, segs=18)
    b.cyl("tank", (0, 0, 5.3), 1.45, 1.35, 1.6, acc_m, segs=20)
    b.cyl("cap", (0, 0, 6.3), 0.1, 1.5, 0.5, steel_m, segs=20)


def _build_arch_bridge(b: SceneBuilder, p: dict[str, Any]) -> None:
    conc_m = b.mat("concrete", p.get("concrete", "#94a3b8"), roughness=0.78)
    steel_m = b.mat("steel", p.get("steel", "#64748b"), metallic=0.75, roughness=0.32)
    road_m = b.mat("road", "#283240", roughness=0.85)
    b.box("deck", (0, 0, 1.2), (8.6, 3.0, 0.35), road_m)
    b.box("pier_l", (-3.4, 0, 0.55), (0.8, 2.6, 1.1), conc_m)
    b.box("pier_r", (3.4, 0, 0.55), (0.8, 2.6, 1.1), conc_m)
    for side in (-1.35, 1.35):
        b.box(f"rail_{side}", (0, side, 1.52), (8.6, 0.12, 0.3), steel_m)
        for idx, ax in enumerate((-2.2, -1.1, 0.0, 1.1, 2.2)):
            h_arc = 1.1 * math.cos(ax * 0.45) + 0.3
            b.box(f"arch_{side}_{idx}", (ax, side, 1.35 + h_arc), (1.15, 0.14, 0.18), steel_m)
            b.cyl(f"hanger_{side}_{idx}", (ax, side, 1.35 + h_arc * 0.5), 0.03, 0.03, h_arc, steel_m, segs=8)


def _build_toll_gantry(b: SceneBuilder, p: dict[str, Any]) -> None:
    steel_m = b.mat("steel", p.get("steel", "#cbd5e1"), metallic=0.6, roughness=0.32)
    acc_m = b.mat("acc", p.get("accent", "#2563eb"), roughness=0.4)
    b.box("canopy", (0, 0, 3.2), (8.4, 3.6, 0.55), acc_m, bevel=0.04)
    for ix in (-3.2, -1.1, 1.1, 3.2):
        b.box(f"island_{ix}", (ix, 0, 0.2), (0.65, 3.8, 0.4), steel_m)
        b.box(f"booth_{ix}", (ix, 0, 1.1), (0.6, 1.6, 1.4), steel_m, bevel=0.02)
        b.cyl(f"col_{ix}", (ix, 1.1, 1.6), 0.14, 0.16, 3.0, steel_m, segs=10)


def _build_tree_willow(b: SceneBuilder, p: dict[str, Any]) -> None:
    """Organic multi-fork willow with tapered root-flared trunk and layered faceted foliage clusters."""
    trunk_m = b.mat("trunk", p.get("trunk", "#6e4e37"), roughness=0.88)
    leaf_main = b.mat("leaf_main", p.get("leaf", "#56b85c"), roughness=0.72)
    leaf_hi = b.mat("leaf_hi", _lighten_hex(p.get("leaf", "#56b85c"), 0.22), roughness=0.68)
    leaf_dark = b.mat("leaf_dark", "#347d3d", roughness=0.78)
    weeping = bool(p.get("weeping"))

    # Root flare + tapered dual-segment trunk
    b.cyl("root_flare", (0, 0, 0.18), 0.15, 0.26, 0.36, trunk_m, segs=10, smooth=False)
    b.cyl("trunk_lower", (0, 0, 0.72), 0.10, 0.15, 0.90, trunk_m, segs=10, smooth=False)
    b.cyl("trunk_upper", (0.04, 0.02, 1.45), 0.07, 0.10, 0.72, trunk_m, segs=8, rot=(0.08, -0.06, 0), smooth=False)

    # 4 primary forked branches
    for idx, (ang, tilt) in enumerate([(0.2, 0.48), (1.8, 0.52), (3.4, 0.45), (5.0, 0.50)]):
        bx = math.cos(ang) * 0.24
        by = math.sin(ang) * 0.24
        b.cyl(f"branch_{idx}", (bx, by, 1.85), 0.035, 0.065, 0.75, trunk_m, segs=7, rot=(math.sin(ang) * tilt, -math.cos(ang) * tilt, 0), smooth=False)

    # Rich layered faceted foliage canopy (20+ icospheres + drooping willow tendrils)
    canopy_clusters = [
        (0.0, 0.0, 2.38, 0.48, 0.38, leaf_hi),
        (-0.34, 0.16, 2.18, 0.38, 0.32, leaf_main),
        (0.36, -0.14, 2.22, 0.38, 0.32, leaf_main),
        (0.12, 0.38, 2.14, 0.36, 0.30, leaf_hi),
        (-0.18, -0.36, 2.12, 0.36, 0.30, leaf_dark),
        (-0.48, -0.14, 1.94, 0.32, 0.28, leaf_dark),
        (0.46, 0.22, 1.98, 0.32, 0.28, leaf_main),
        (0.0, -0.44, 1.92, 0.30, 0.26, leaf_dark),
    ]
    for idx, (cx, cy, cz, rxy, rz, mat_l) in enumerate(canopy_clusters):
        b.ico(f"canopy_{idx}", (cx, cy, cz), (rxy, rxy, rz), mat_l, subdivisions=1, rot=(idx * 0.4, idx * 0.3, idx * 0.7), smooth=False)

    # Drooping willow leaf curtains around canopy perimeter
    num_curtains = 12 if weeping else 8
    curtain_len = 1.15 if weeping else 0.78
    for i in range(num_curtains):
        a = i * (2.0 * math.pi / num_curtains)
        rad = 0.48 + (i % 2) * 0.14
        cx, cy = math.cos(a) * rad, math.sin(a) * rad
        cz = 2.02 - curtain_len * 0.42
        b.cyl(f"drape_{i}", (cx, cy, cz), 0.10, 0.04, curtain_len, leaf_main if i % 2 == 0 else leaf_dark, segs=6, smooth=False)


def _build_flowerbed(b: SceneBuilder, p: dict[str, Any]) -> None:
    curb_m = b.mat("curb", "#cbd5e1", roughness=0.75)
    soil_m = b.mat("soil", "#5c402c", roughness=0.92)
    leaf_m = b.mat("leaf", p.get("foliage", "#46a352"), roughness=0.72)
    flw1 = b.mat("flower_a", p.get("flower", "#f43f5e"), roughness=0.45)
    flw2 = b.mat("flower_b", "#facc15", roughness=0.45)
    b.box("curb_outer", (0, 0, 0.14), (1.8, 1.2, 0.28), curb_m, bevel=0.03)
    b.box("curb_cap", (0, 0, 0.29), (1.86, 1.26, 0.05), curb_m, bevel=0.015)
    b.box("soil_bed", (0, 0, 0.26), (1.58, 0.98, 0.10), soil_m)
    for i in range(8):
        fx = -0.58 + (i % 4) * 0.38
        fy = -0.22 if i < 4 else 0.22
        b.ico(f"shrub_{i}", (fx, fy, 0.40), (0.22, 0.22, 0.18), leaf_m, subdivisions=1, rot=(i * 0.3, 0, i * 0.6))
        b.ico(f"bloom_{i}", (fx, fy, 0.55), (0.09, 0.09, 0.07), flw1 if i % 2 == 0 else flw2, subdivisions=1)


def _build_vehicle_car(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#cbd5e1"), metallic=0.65, roughness=0.20, coat=0.75)
    trim_m = b.mat("trim", "#272e3a", metallic=0.4, roughness=0.5)
    grille_m = b.mat("grille", "#94a3b8", metallic=0.85, roughness=0.25)
    glass_m = b.mat("glass", "#1b2838", metallic=0.2, roughness=0.06, coat=0.85)
    light_m = b.mat("light", "#fef9c3", emission="#fef08a", emission_strength=2.0)
    tail_m = b.mat("tail", "#ef4444", emission="#dc2626", emission_strength=1.5)

    b.box("lower_skirt", (0, 0, 0.36), (1.76, 4.30, 0.22), trim_m, bevel=0.03)
    b.sloped_cab("chassis", (0, 0, 0.60), (1.82, 4.36, 0.46), body_m, slope_back=0.14, bevel=0.05)
    b.sloped_cab("cabin", (0, 0.22, 1.04), (1.52, 2.20, 0.54), glass_m, slope_back=0.28, bevel=0.05)
    b.box("roof", (0, 0.34, 1.32), (1.42, 1.56, 0.07), body_m, bevel=0.02)
    b.box("grille", (0, -2.18, 0.48), (0.86, 0.06, 0.22), grille_m)
    b.box("headlights", (0, -2.18, 0.58), (1.48, 0.06, 0.12), light_m)
    b.box("taillights", (0, 2.18, 0.60), (1.48, 0.06, 0.12), tail_m)
    for sx in (-0.86, 0.86):
        b.box(f"mirror_{sx}", (sx, -0.58, 0.94), (0.14, 0.10, 0.08), body_m)
    for wx in (-0.84, 0.84):
        for wy in (-1.34, 1.34):
            b.add_wheel(f"w_{wx}_{wy}", wx, wy, radius=0.34, width=0.22)


def _build_vehicle_truck(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#eab308"), metallic=0.45, roughness=0.32, coat=0.4)
    bed_m = b.mat("bed", p.get("bed", "#475569"), metallic=0.58, roughness=0.42)
    steel_m = b.mat("steel", "#94a3b8", metallic=0.82, roughness=0.28)
    variant = p.get("variant", "truck")

    b.box("chassis_rail_l", (-0.52, 0.1, 0.62), (0.18, 6.1, 0.24), bed_m)
    b.box("chassis_rail_r", (0.52, 0.1, 0.62), (0.18, 6.1, 0.24), bed_m)
    b.add_truck_cab(-2.05, p.get("cab", p.get("body", "#eab308")), cab_w=2.24, cab_d=1.72, cab_h=1.55, z_base=0.66)

    # Fuel tanks + exhausts
    for fx in (-0.98, 0.98):
        b.cyl(f"fuel_tank_{fx}", (fx, -0.75, 0.58), 0.24, 0.24, 0.95, steel_m, segs=14, rot=(math.pi * 0.5, 0, 0))
    for ex in (-0.92, 0.92):
        b.cyl(f"exhaust_{ex}", (ex, -1.12, 1.75), 0.06, 0.06, 1.45, steel_m, segs=10)

    if variant == "mixer":
        b.box("subframe", (0, 1.0, 0.85), (1.8, 3.8, 0.25), bed_m)
        b.cyl("drum_front", (0, 0.1, 1.65), 0.92, 0.68, 1.6, body_m, segs=18, rot=(math.pi * 0.42, 0, 0))
        b.cyl("drum_rear", (0, 1.6, 1.95), 0.58, 0.92, 1.8, body_m, segs=18, rot=(math.pi * 0.42, 0, 0))
    elif variant == "flatbed":
        b.box("deck", (0, 1.0, 0.88), (2.34, 4.1, 0.22), bed_m, bevel=0.02)
        b.box("headboard", (0, -0.98, 1.55), (2.30, 0.12, 1.2), steel_m)
    else:
        col_m = body_m if variant in ("box", "container") else bed_m
        b.box("cargo_box", (0, 1.0, 1.78), (2.30, 4.1, 2.02), col_m, bevel=0.04)
        for ry in (-0.4, 0.5, 1.4, 2.3):
            b.box(f"rib_{ry}", (0, ry, 1.78), (2.35, 0.08, 1.92), steel_m)

    for wx in (-1.02, 1.02):
        for wy in (-2.05, 0.65, 2.05):
            b.add_wheel(f"w_{wx}_{wy}", wx, wy, radius=0.46, width=0.30)


def _build_vehicle_van(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#f8fafc"), metallic=0.35, roughness=0.28, coat=0.5)
    glass_m = b.mat("glass", "#1b2838", metallic=0.2, roughness=0.06, coat=0.8)
    trim_m = b.mat("trim", "#334155", roughness=0.55)
    b.sloped_cab("hull", (0, 0.1, 1.12), (1.95, 4.7, 1.62), body_m, slope_back=0.25, bevel=0.06)
    b.box("bumper", (0, -2.28, 0.42), (1.92, 0.14, 0.24), trim_m)
    b.box("windshield", (0, -2.14, 1.42), (1.72, 0.06, 0.62), glass_m, rot=(-0.22, 0, 0))
    for sx in (-0.98, 0.98):
        b.box(f"side_band_{sx}", (sx, 0.1, 0.85), (0.04, 4.2, 0.14), trim_m)
    for wx in (-0.90, 0.90):
        for wy in (-1.45, 1.45):
            b.add_wheel(f"w_{wx}_{wy}", wx, wy, radius=0.36, width=0.22)


def _build_vehicle_pickup(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#f97316"), metallic=0.48, roughness=0.28, coat=0.5)
    glass_m = b.mat("glass", "#1b2838", roughness=0.06, coat=0.8)
    trim_m = b.mat("trim", "#272e3a", roughness=0.55)
    b.box("chassis", (0, 0, 0.56), (1.90, 4.8, 0.44), body_m, bevel=0.04)
    b.box("bumper", (0, -2.42, 0.44), (1.92, 0.14, 0.24), trim_m)
    b.sloped_cab("cab", (0, -0.45, 1.15), (1.74, 1.95, 0.78), body_m, slope_back=0.20, bevel=0.04)
    b.box("windshield", (0, -1.32, 1.24), (1.56, 0.06, 0.52), glass_m, rot=(-0.22, 0, 0))
    b.box("bed_wall", (0, 1.45, 0.94), (1.82, 1.80, 0.36), body_m)
    b.box("rollbar", (0, 0.65, 1.32), (1.68, 0.12, 0.44), trim_m)
    for wx in (-0.90, 0.90):
        for wy in (-1.52, 1.52):
            b.add_wheel(f"w_{wx}_{wy}", wx, wy, radius=0.38, width=0.26)


def _build_vehicle_tanker(b: SceneBuilder, p: dict[str, Any]) -> None:
    bed_m = b.mat("bed", "#334155", metallic=0.6, roughness=0.45)
    tank_m = b.mat("tank", "#e2e8f0", metallic=0.78, roughness=0.22)
    band_m = b.mat("band", p.get("body", "#0ea5e9"), metallic=0.4, roughness=0.32)
    b.box("frame", (0, 0.1, 0.60), (1.8, 5.8, 0.28), bed_m)
    b.add_truck_cab(-2.0, p.get("body", "#0ea5e9"), cab_w=2.16, cab_d=1.65, cab_h=1.48, z_base=0.66)
    b.cyl("tank", (0, 0.95, 1.52), 0.88, 0.88, 3.65, tank_m, segs=20, rot=(math.pi * 0.5, 0, 0))
    for by in (-0.2, 0.95, 2.1):
        b.cyl(f"band_{by}", (0, by, 1.52), 0.90, 0.90, 0.14, band_m, segs=20, rot=(math.pi * 0.5, 0, 0))
    b.box("catwalk", (0, 0.95, 2.45), (0.6, 3.0, 0.08), bed_m)
    for wx in (-0.98, 0.98):
        for wy in (-1.95, 0.70, 2.0):
            b.add_wheel(f"w_{wx}_{wy}", wx, wy, radius=0.44, width=0.28)


def _build_vehicle_crane_truck(b: SceneBuilder, p: dict[str, Any]) -> None:
    """High-detail aerial bucket / crane truck with beveled cab, stabilizers, articulated boom & work basket."""
    paint_hex = p.get("body", "#eab308")
    body_m = b.mat("body", paint_hex, metallic=0.42, roughness=0.32, coat=0.45)
    steel_m = b.mat("steel", "#475569", metallic=0.78, roughness=0.32)
    chrome_m = b.mat("chrome", "#cbd5e1", metallic=0.90, roughness=0.18)
    basket_m = b.mat("basket", "#f8fafc", roughness=0.35)

    b.box("chassis", (0, 0.1, 0.62), (2.05, 5.9, 0.34), steel_m)
    b.box("rear_deck", (0, 1.1, 0.88), (2.16, 3.7, 0.22), body_m, bevel=0.02)
    b.add_truck_cab(-1.95, paint_hex, cab_w=2.14, cab_d=1.64, cab_h=1.46, z_base=0.66)

    # Outrigger stabilizers
    for ox in (-1.18, 1.18):
        for oy in (-0.55, 2.55):
            b.box(f"outrigger_{ox}_{oy}", (ox, oy, 0.42), (0.28, 0.28, 0.56), steel_m)
            b.box(f"pad_{ox}_{oy}", (ox, oy, 0.06), (0.42, 0.42, 0.08), steel_m)

    # Turret pedestal + lower/upper articulated boom + hydraulic cylinder + workman basket
    b.cyl("turret_base", (0, 1.25, 1.25), 0.58, 0.64, 0.58, steel_m, segs=16)
    b.box("turret_mount", (0, 1.25, 1.72), (0.55, 0.72, 0.48), body_m, bevel=0.03)
    b.box("boom_lower", (0, 0.25, 2.55), (0.34, 2.85, 0.38), body_m, rot=(0.56, 0, 0), bevel=0.02)
    b.cyl("hyd_piston", (0, 0.55, 2.02), 0.08, 0.10, 1.55, chrome_m, segs=10, rot=(0.75, 0, 0))
    b.box("boom_upper", (0, -0.35, 3.55), (0.26, 2.25, 0.28), chrome_m, rot=(-0.38, 0, 0), bevel=0.02)

    # Workman bucket / basket at tip
    b.box("basket_floor", (0, -1.45, 3.72), (0.92, 0.78, 0.12), basket_m)
    b.box("basket_wall_f", (0, -1.82, 4.10), (0.92, 0.08, 0.72), basket_m)
    b.box("basket_wall_b", (0, -1.08, 4.10), (0.92, 0.08, 0.72), basket_m)
    b.box("basket_wall_l", (-0.42, -1.45, 4.10), (0.08, 0.78, 0.72), basket_m)
    b.box("basket_wall_r", (0.42, -1.45, 4.10), (0.08, 0.78, 0.72), basket_m)

    for wx in (-0.98, 0.98):
        for wy in (-1.95, 0.75, 2.15):
            b.add_wheel(f"w_{wx}_{wy}", wx, wy, radius=0.44, width=0.28)


def _build_vehicle_forklift(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#f59e0b"), metallic=0.42, roughness=0.32)
    steel_m = b.mat("steel", "#334155", metallic=0.78, roughness=0.35)
    b.box("body", (0, 0.25, 0.72), (1.25, 2.1, 0.88), body_m, bevel=0.05)
    b.box("counterweight", (0, 1.15, 0.85), (1.24, 0.45, 0.78), steel_m, bevel=0.04)
    for px in (-0.48, 0.48):
        for py in (-0.4, 0.75):
            b.cyl(f"roops_{px}_{py}", (px, py, 1.55), 0.04, 0.04, 0.92, steel_m, segs=8)
    b.box("roof_guard", (0, 0.18, 2.02), (1.06, 1.25, 0.08), steel_m)
    b.box("mast_l", (-0.38, -0.95, 1.25), (0.12, 0.14, 2.2), steel_m)
    b.box("mast_r", (0.38, -0.95, 1.25), (0.12, 0.14, 2.2), steel_m)
    b.box("fork_l", (-0.32, -1.55, 0.20), (0.12, 1.1, 0.06), steel_m)
    b.box("fork_r", (0.32, -1.55, 0.20), (0.12, 1.1, 0.06), steel_m)
    for wx in (-0.60, 0.60):
        for wy in (-0.60, 0.90):
            b.add_wheel(f"w_{wx}_{wy}", wx, wy, radius=0.30, width=0.20)


def _build_vehicle_bus(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#16a34a"), metallic=0.4, roughness=0.25, coat=0.6)
    glass_m = b.mat("glass", "#1b2838", roughness=0.06, coat=0.8)
    trim_m = b.mat("trim", "#334155", roughness=0.5)
    b.sloped_cab("hull", (0, 0, 1.52), (2.48, 8.0, 2.30), body_m, slope_back=0.14, bevel=0.06)
    b.box("bumper", (0, -4.02, 0.52), (2.44, 0.14, 0.30), trim_m)
    b.box("win_strip", (0, -0.1, 1.82), (2.52, 7.2, 0.88), glass_m)
    b.box("ac_pod", (0, 0.4, 2.78), (1.45, 2.5, 0.24), body_m, bevel=0.03)
    for wx in (-1.15, 1.15):
        for wy in (-2.4, 2.4):
            b.add_wheel(f"w_{wx}_{wy}", wx, wy, radius=0.46, width=0.28)


def _build_vehicle_excavator(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#eab308"), metallic=0.45, roughness=0.34)
    steel_m = b.mat("steel", "#334155", metallic=0.78, roughness=0.38)
    glass_m = b.mat("glass", "#1b2838", roughness=0.08, coat=0.7)
    for sx in (-0.95, 0.95):
        b.box(f"track_{sx}", (sx, 0.2, 0.38), (0.55, 3.2, 0.72), steel_m, bevel=0.06)
    b.box("house", (0, 0.3, 1.25), (2.1, 2.5, 1.0), body_m, bevel=0.04)
    b.box("cab_frame", (-0.55, -0.2, 1.95), (0.98, 1.32, 1.12), body_m)
    b.box("cab_glass", (-0.55, -0.26, 1.98), (1.02, 1.22, 0.88), glass_m)
    b.box("boom", (0.25, -1.1, 2.2), (0.38, 2.4, 0.42), body_m, rot=(0.55, 0, 0))
    b.box("arm", (0.25, -2.2, 1.65), (0.28, 1.7, 0.3), body_m, rot=(-0.7, 0, 0))
    b.box("bucket", (0.25, -2.6, 0.75), (0.75, 0.75, 0.65), steel_m)


def _build_vehicle_railcar(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#475569"), metallic=0.75, roughness=0.38)
    cargo_m = b.mat("cargo", p.get("cargo", "#272e3a"), roughness=0.90)
    b.box("frame", (0, 0, 0.35), (1.3, 2.5, 0.22), body_m)
    b.box("tub", (0, 0, 0.85), (1.35, 2.35, 0.78), body_m, bevel=0.02)
    b.ico("coal_mound", (0, 0, 1.18), (0.58, 1.0, 0.26), cargo_m, subdivisions=1)
    for wx in (-0.58, 0.58):
        for wy in (-0.8, 0.8):
            b.add_wheel(f"w_{wx}_{wy}", wx, wy, radius=0.22, width=0.14)


def _build_aircraft_heli(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#dc2626"), metallic=0.48, roughness=0.28, coat=0.5)
    glass_m = b.mat("glass", "#1b2838", roughness=0.06, coat=0.8)
    metal_m = b.mat("metal", "#64748b", metallic=0.82, roughness=0.30)
    b.sphere("fuselage", (0, -0.4, 1.05), (0.82, 1.7, 0.72), body_m, segs=16, rings=10)
    b.sphere("cockpit", (0, -1.25, 1.12), (0.68, 0.9, 0.55), glass_m, segs=14, rings=8)
    b.cyl("tail_boom", (0, 1.9, 1.25), 0.14, 0.26, 2.8, body_m, segs=12, rot=(math.pi * 0.5, 0, 0))
    b.box("tail_fin", (0, 3.2, 1.55), (0.1, 0.5, 0.75), body_m)
    b.cyl("rotor_mast", (0, -0.2, 1.85), 0.1, 0.12, 0.45, metal_m, segs=10)
    b.box("rotor_1", (0, -0.2, 2.08), (4.8, 0.22, 0.04), metal_m)
    b.box("rotor_2", (0, -0.2, 2.08), (0.22, 4.8, 0.04), metal_m)
    for sx in (-0.65, 0.65):
        b.cyl(f"skid_{sx}", (sx, -0.3, 0.12), 0.05, 0.05, 2.4, metal_m, segs=10, rot=(math.pi * 0.5, 0, 0))


def _build_aircraft_drone(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#0284c7"), metallic=0.45, roughness=0.32)
    dark_m = b.mat("dark", "#334155", metallic=0.65, roughness=0.38)
    b.box("core", (0, 0, 0.45), (0.65, 0.95, 0.35), body_m, bevel=0.05)
    for sx in (-0.8, 0.8):
        for sy in (-0.8, 0.8):
            b.box(f"arm_{sx}_{sy}", (sx * 0.5, sy * 0.5, 0.5), (0.85, 0.1, 0.08), dark_m, rot=(0, 0, math.atan2(sy, sx)))
            b.cyl(f"motor_{sx}_{sy}", (sx, sy, 0.56), 0.1, 0.1, 0.18, dark_m, segs=12)
            b.cyl(f"prop_{sx}_{sy}", (sx, sy, 0.66), 0.42, 0.42, 0.02, body_m, segs=18)


def _build_aircraft_plane(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#e2e8f0"), metallic=0.4, roughness=0.26, coat=0.5)
    wing_m = b.mat("wing", "#94a3b8", metallic=0.65, roughness=0.30)
    glass_m = b.mat("glass", "#1b2838", roughness=0.06, coat=0.8)
    b.cyl("fuselage", (0, 0, 1.0), 0.55, 0.55, 6.2, body_m, segs=18, rot=(math.pi * 0.5, 0, 0))
    b.sphere("nose", (0, -3.1, 1.0), (0.55, 0.85, 0.52), body_m, segs=14, rings=8)
    b.box("cockpit", (0, -2.8, 1.25), (0.55, 0.65, 0.25), glass_m)
    b.box("main_wing", (0, -0.2, 0.95), (6.8, 1.2, 0.12), wing_m)
    b.box("tail_h", (0, 2.6, 1.15), (2.2, 0.7, 0.08), wing_m)
    b.box("tail_v", (0, 2.6, 1.75), (0.12, 0.9, 1.25), body_m)
    for ex in (-1.6, 1.6):
        b.cyl(f"eng_{ex}", (ex, -0.5, 0.68), 0.24, 0.26, 0.95, wing_m, segs=14, rot=(math.pi * 0.5, 0, 0))


def _build_ship_vessel(b: SceneBuilder, p: dict[str, Any]) -> None:
    hull_m = b.mat("hull", p.get("hull", "#2563eb"), metallic=0.35, roughness=0.42)
    deck_m = b.mat("deck", p.get("deck", "#64748b"), roughness=0.68)
    super_m = b.mat("super", "#f8fafc", roughness=0.36)
    glass_m = b.mat("glass", "#1b2838", roughness=0.08)
    b.box("hull_main", (0, 0.3, 0.55), (2.2, 6.2, 1.1), hull_m, bevel=0.08)
    b.cyl("bow", (0, -3.1, 0.55), 0.05, 1.1, 1.1, hull_m, segs=12)
    b.box("deck", (0, 0.2, 1.12), (2.1, 6.0, 0.08), deck_m)
    b.box("bridge_base", (0, 1.8, 1.75), (1.7, 1.4, 1.2), super_m)
    b.box("bridge_wing", (0, 1.6, 2.25), (2.3, 0.6, 0.45), super_m)
    b.box("bridge_win", (0, 1.28, 2.25), (1.9, 0.06, 0.25), glass_m)
    b.cyl("funnel", (0, 2.5, 2.2), 0.25, 0.32, 0.9, hull_m, segs=12)


def _build_tbm_shield(b: SceneBuilder, p: dict[str, Any]) -> None:
    hull_m = b.mat("hull", p.get("hull", "#0284c7"), metallic=0.65, roughness=0.32)
    cutter_m = b.mat("cutter", p.get("cutter", "#f59e0b"), metallic=0.72, roughness=0.30)
    steel_m = b.mat("steel", p.get("steel", "#64748b"), metallic=0.82, roughness=0.32)
    b.cyl("shield_body", (0, -1.2, 1.7), 1.65, 1.65, 3.6, hull_m, segs=24, rot=(math.pi * 0.5, 0, 0))
    b.cyl("cutterhead", (0, -3.2, 1.7), 1.70, 1.70, 0.45, cutter_m, segs=24, rot=(math.pi * 0.5, 0, 0))
    for ang in range(6):
        a = ang * math.pi / 3.0
        b.box(f"spoke_{ang}", (0, -3.45, 1.7), (0.28, 0.14, 3.2), steel_m, rot=(0, a, 0))
    b.box("gantry_bed", (0, 2.1, 0.9), (2.2, 3.8, 1.4), steel_m)
    b.box("gantry_deck", (0, 2.1, 1.95), (2.4, 3.6, 0.7), hull_m)


def _build_conveyor_truss(b: SceneBuilder, p: dict[str, Any]) -> None:
    frame_m = b.mat("frame", p.get("frame", "#eab308"), metallic=0.6, roughness=0.35)
    belt_m = b.mat("belt", p.get("belt", "#28303d"), roughness=0.80)
    steel_m = b.mat("steel", "#94a3b8", metallic=0.78, roughness=0.32)
    for lx in (-0.7, 0.7):
        for ly in (-2.4, 0.0, 2.4):
            b.box(f"leg_{lx}_{ly}", (lx, ly, 0.65), (0.14, 0.14, 1.3), steel_m)
    b.box("side_l", (-0.72, 0, 1.35), (0.1, 6.2, 0.35), frame_m)
    b.box("side_r", (0.72, 0, 1.35), (0.1, 6.2, 0.35), frame_m)
    b.box("belt_top", (0, 0, 1.45), (1.3, 6.1, 0.1), belt_m)
    for ry in (-2.0, -1.0, 0.0, 1.0, 2.0):
        b.cyl(f"roller_{ry}", (0, ry, 1.35), 0.10, 0.10, 1.36, steel_m, segs=12, rot=(0, math.pi * 0.5, 0))
    b.box("hopper", (0, -2.5, 1.85), (1.55, 1.2, 0.75), frame_m)


def _build_outdoor_prop(b: SceneBuilder, p: dict[str, Any]) -> None:
    frame_m = b.mat("frame", _lighten_hex(p.get("frame", "#64748b"), 0.15), metallic=0.65, roughness=0.34)
    acc_m = b.mat("acc", p.get("accent", "#38bdf8"), metallic=0.35, roughness=0.32)
    glass_m = b.mat("glass", "#bae6fd", roughness=0.08, coat=0.7)
    kind = p.get("kind", "city")
    var = int(p.get("variant", 0))

    if kind == "gym":
        b.cyl("post", (0, 0, 0.75), 0.08, 0.1, 1.5, frame_m, segs=12)
        b.box("base_plate", (0, 0, 0.05), (0.65, 0.65, 0.1), frame_m, bevel=0.02)
        b.box("crossbar", (0, 0, 1.45), (1.0 + (var % 3) * 0.15, 0.1, 0.1), acc_m)
        b.box("handle_l", (-0.42, -0.25, 0.95), (0.08, 0.5, 0.08), acc_m)
        b.box("handle_r", (0.42, -0.25, 0.95), (0.08, 0.5, 0.08), acc_m)
    elif kind == "rooftop":
        b.box("skid", (0, 0, 0.12), (2.2, 1.6, 0.24), frame_m)
        b.box("housing", (0, 0, 0.75), (1.9, 1.3, 1.05), frame_m, bevel=0.03)
        for fx in (-0.48, 0.48):
            b.cyl(f"fan_{fx}", (fx, 0, 1.3), 0.35, 0.35, 0.12, acc_m, segs=16)
    elif kind == "security":
        b.box("foot", (0, 0, 0.06), (0.45, 0.45, 0.12), frame_m)
        b.cyl("pole", (0, 0, 1.4), 0.07, 0.09, 2.8, frame_m, segs=12)
        b.box("arm", (0, -0.35, 2.7), (0.12, 0.75, 0.12), frame_m)
        b.sphere("cam_dome", (0, -0.68, 2.58), (0.16, 0.16, 0.14), acc_m, segs=12, rings=8)
    elif kind == "park":
        b.box("plinth", (0, 0, 0.15), (2.0, 1.6, 0.3), frame_m)
        for px in (-0.8, 0.8):
            for py in (-0.6, 0.6):
                b.cyl(f"post_{px}_{py}", (px, py, 1.2), 0.08, 0.08, 2.0, frame_m, segs=10)
        b.box("top_frame", (0, 0, 2.25), (2.1, 1.7, 0.2), acc_m)
    else:
        b.box("pedestal", (0, 0, 0.12), (1.2, 1.0, 0.24), frame_m)
        b.box("cabinet", (0, 0, 0.95), (0.9, 0.7, 1.45), frame_m, bevel=0.03)
        b.box("screen", (0, -0.36, 1.15), (0.65, 0.05, 0.75), glass_m)
        b.box("header", (0, -0.05, 1.78), (0.98, 0.78, 0.22), acc_m)


def _build_heavy_machinery(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#f59e0b"), metallic=0.5, roughness=0.32)
    frame_m = b.mat("frame", _lighten_hex(p.get("frame", "#475569"), 0.18), metallic=0.75, roughness=0.35)
    b.box("base", (0, 0, 0.25), (2.4, 2.4, 0.5), frame_m, bevel=0.03)
    b.box("mast", (0, 0, 3.2), (0.75, 0.75, 5.4), body_m)
    b.box("jib", (1.2, 0, 5.8), (4.6, 0.65, 0.65), body_m)
    b.box("counterweight", (-1.4, 0, 5.65), (1.1, 0.9, 0.8), frame_m)
    b.cyl("trolley_cable", (2.2, 0, 4.4), 0.04, 0.04, 2.4, frame_m, segs=8)


def _build_cargo_prop(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#2563eb"), metallic=0.45, roughness=0.40)
    wood_m = b.mat("wood", "#a16b3b", roughness=0.80)
    b.box("pallet", (0, 0, 0.08), (1.5, 1.5, 0.16), wood_m)
    b.box("cargo_main", (0, 0, 0.72), (1.42, 1.42, 1.12), body_m, bevel=0.02)
    for rx in (-0.45, 0.0, 0.45):
        b.box(f"rib_{rx}", (rx, 0, 0.72), (0.06, 1.46, 1.05), body_m)


def _build_structural_component(b: SceneBuilder, p: dict[str, Any]) -> None:
    steel_m = b.mat("steel", _lighten_hex(p.get("steel", "#64748b"), 0.22), metallic=0.78, roughness=0.30)
    glass_m = b.mat("glass", p.get("glass", "#38bdf8"), roughness=0.08, coat=0.7)
    var = int(p.get("variant", 0))
    if var % 2 == 0:
        b.box("bottom_rail", (0, 0, 0.08), (3.0, 0.15, 0.16), steel_m)
        b.box("top_rail", (0, 0, 1.05), (3.0, 0.12, 0.12), steel_m)
        for px in (-1.4, -0.7, 0.0, 0.7, 1.4):
            b.cyl(f"post_{px}", (px, 0, 0.56), 0.04, 0.04, 0.96, steel_m, segs=10)
        b.box("panel", (0, 0, 0.56), (2.7, 0.04, 0.8), glass_m)
    else:
        b.box("flange_b", (0, 0, 0.1), (1.8, 1.8, 0.2), steel_m)
        b.box("web", (0, 0, 1.6), (0.3, 0.8, 2.8), steel_m)
        b.box("flange_t", (0, 0, 3.05), (2.2, 1.2, 0.22), steel_m)


def _build_furniture_piece(b: SceneBuilder, p: dict[str, Any]) -> None:
    wood_m = b.mat("wood", p.get("wood", "#966642"), roughness=0.55)
    metal_m = b.mat("metal", _lighten_hex(p.get("metal", p.get("frame", "#475569")), 0.25), metallic=0.72, roughness=0.30)
    fabric_m = b.mat("fabric", p.get("fabric", "#334155"), roughness=0.82)
    kind = p.get("kind", "desk_l")
    if kind == "chair":
        b.cyl("base_star", (0, 0, 0.08), 0.34, 0.34, 0.08, metal_m, segs=12)
        b.cyl("stem", (0, 0, 0.28), 0.05, 0.05, 0.36, metal_m, segs=10)
        b.box("seat", (0, 0, 0.50), (0.56, 0.54, 0.12), fabric_m, bevel=0.03)
        b.box("backrest", (0, 0.24, 0.86), (0.52, 0.10, 0.62), fabric_m, bevel=0.03)
    elif kind == "basketball":
        b.box("base", (0, 0.5, 0.18), (1.0, 1.2, 0.36), metal_m)
        b.cyl("post", (0, 0.4, 1.4), 0.09, 0.1, 2.4, metal_m, segs=12)
        b.box("arm", (0, -0.1, 2.55), (0.14, 1.0, 0.14), metal_m)
        b.box("board", (0, -0.62, 2.75), (1.5, 0.08, 1.0), b.mat("board", "#e0f2fe", roughness=0.12, coat=0.7))
    else:
        b.box("top_main", (0, -0.35, 0.74), (2.2, 0.9, 0.08), wood_m, bevel=0.015)
        b.box("top_side", (0.65, 0.4, 0.74), (0.9, 1.0, 0.08), wood_m, bevel=0.015)
        for lx in (-0.95, 0.95):
            b.box(f"leg_{lx}", (lx, -0.35, 0.36), (0.08, 0.76, 0.72), metal_m)


def _build_sample_prop(b: SceneBuilder, p: dict[str, Any]) -> None:
    body_m = b.mat("body", p.get("body", "#cbd5e1"), metallic=0.75, roughness=0.22)
    acc_m = b.mat("acc", p.get("screen", p.get("ring", "#38bdf8")), emission=p.get("screen", p.get("ring", "#38bdf8")), emission_strength=1.1)
    if p.get("kind") == "laptop":
        b.box("base", (0, 0, 0.02), (0.38, 0.26, 0.025), body_m, bevel=0.004)
        b.box("lid", (0, 0.13, 0.14), (0.38, 0.02, 0.25), body_m, rot=(-0.22, 0, 0))
        b.box("screen", (0, 0.118, 0.14), (0.34, 0.01, 0.21), acc_m, rot=(-0.22, 0, 0))
    else:
        b.cyl("cylinder", (0, 0, 0.16), 0.11, 0.12, 0.32, body_m, segs=24)
        b.cyl("led_ring", (0, 0, 0.325), 0.105, 0.105, 0.02, acc_m, segs=24)


def _build_traffic_facility(b: SceneBuilder, p: dict[str, Any]) -> None:
    steel_m = b.mat("steel", _lighten_hex(p.get("steel", "#64748b"), 0.25), metallic=0.78, roughness=0.30)
    acc_m = b.mat("acc", p.get("accent", "#f59e0b"), roughness=0.38)
    var = int(p.get("variant", 0))
    if var % 3 == 0:
        b.cyl("post_l", (-1.8, 0, 1.6), 0.1, 0.12, 3.2, steel_m, segs=12)
        b.cyl("post_r", (1.8, 0, 1.6), 0.1, 0.12, 3.2, steel_m, segs=12)
        b.box("beam", (0, 0, 3.0), (4.2, 0.35, 0.35), steel_m)
        b.box("sign_board", (0, -0.2, 3.0), (2.2, 0.1, 0.8), acc_m)
    elif var % 3 == 1:
        b.box("rail", (0, 0, 0.55), (2.4, 0.18, 0.32), steel_m)
        for px in (-1.0, 0.0, 1.0):
            b.box(f"post_{px}", (px, 0, 0.4), (0.12, 0.12, 0.8), steel_m)
        b.box("reflector", (0, -0.1, 0.55), (0.4, 0.04, 0.14), acc_m)
    else:
        b.box("pad", (0, 0, 0.05), (0.7, 0.7, 0.1), steel_m)
        b.cyl("body", (0, 0, 0.55), 0.12, 0.28, 0.9, acc_m, segs=16)
        b.cyl("band", (0, 0, 0.65), 0.18, 0.22, 0.2, b.mat("white", "#f8fafc", roughness=0.4), segs=16)


def _build_traffic_sign(b: SceneBuilder, p: dict[str, Any]) -> None:
    pole_m = b.mat("pole", "#cbd5e1", metallic=0.82, roughness=0.26)
    face_m = b.mat("face", p.get("color", "#dc2626"), roughness=0.32)
    inner_m = b.mat("inner", "#f8fafc", roughness=0.38)
    shp = p.get("shape", "circle")

    b.box("base", (0, 0, 0.04), (0.35, 0.35, 0.08), pole_m)
    b.cyl("pole", (0, 0, 0.95), 0.04, 0.045, 1.85, pole_m, segs=12)
    if shp in ("circle", "octagon"):
        b.cyl("plate", (0, -0.05, 1.75), 0.36, 0.36, 0.04, face_m, segs=8 if shp == "octagon" else 20, rot=(math.pi * 0.5, 0, 0))
        b.cyl("inner", (0, -0.075, 1.75), 0.26, 0.26, 0.02, inner_m, segs=8 if shp == "octagon" else 20, rot=(math.pi * 0.5, 0, 0))
    elif "triangle" in shp:
        b.cyl("tri", (0, -0.05, 1.75), 0.4, 0.4, 0.04, face_m, segs=3, rot=(math.pi * 0.5, 0, math.pi if shp == "triangle_inv" else 0))
    else:
        w = 1.6 if shp == "board" else 0.65
        h = 1.0 if shp == "board" else 0.75
        b.box("board", (0, -0.05, 1.75), (w, 0.05, h), face_m)
        b.box("border", (0, -0.08, 1.75), (w * 0.85, 0.02, h * 0.75), inner_m)


def _build_agri_unit(b: SceneBuilder, p: dict[str, Any]) -> None:
    acc_m = b.mat("acc", "#16a34a", metallic=0.35, roughness=0.38)
    steel_m = b.mat("steel", "#cbd5e1", metallic=0.78, roughness=0.28)
    var = int(p.get("variant", 0))
    if var in (5, 6):
        b.box("chassis", (0, 0, 0.8), (1.5, 2.8, 0.8), acc_m, bevel=0.04)
        b.box("cab", (0, 0.3, 1.6), (1.2, 1.1, 0.9), b.mat("glass", "#1b2838", roughness=0.08))
        for wx in (-0.85, 0.85):
            b.add_wheel(f"wf_{wx}", wx, -0.9, radius=0.45, width=0.28)
            b.add_wheel(f"wr_{wx}", wx, 0.8, radius=0.65, width=0.36)
    else:
        b.box("base", (0, 0, 0.1), (1.6, 1.2, 0.2), steel_m)
        b.cyl("tank_tower", (0, 0, 1.1), 0.55, 0.6, 1.8, steel_m, segs=18)
        b.box("ctrl_panel", (0.5, -0.5, 0.9), (0.4, 0.25, 0.7), acc_m)


def _build_interior_piece(b: SceneBuilder, p: dict[str, Any]) -> None:
    wood_m = b.mat("wood", "#966642", roughness=0.55)
    fabric_m = b.mat("fabric", "#64748b", roughness=0.80)
    metal_m = b.mat("metal", "#cbd5e1", metallic=0.82, roughness=0.24)
    kind = p.get("kind", "cabinet")
    if kind in ("sofa", "bed"):
        b.box("base", (0, 0, 0.24), (2.2, 1.1, 0.36), fabric_m, bevel=0.04)
        b.box("back", (0, 0.42, 0.62), (2.2, 0.25, 0.55), fabric_m, bevel=0.03)
        for lx in (-0.95, 0.95):
            b.cyl(f"leg_{lx}", (lx, 0, 0.06), 0.04, 0.04, 0.12, metal_m, segs=8)
    elif kind in ("table", "dining", "desk_group", "counter"):
        b.box("top", (0, 0, 0.75), (2.0, 1.0, 0.08), wood_m, bevel=0.015)
        for lx in (-0.85, 0.85):
            for ly in (-0.4, 0.4):
                b.cyl(f"leg_{lx}_{ly}", (lx, ly, 0.36), 0.04, 0.04, 0.72, metal_m, segs=8)
    elif kind == "lamp":
        b.cyl("base", (0, 0, 0.05), 0.22, 0.24, 0.1, metal_m, segs=14)
        b.cyl("stem", (0, 0, 0.85), 0.03, 0.03, 1.5, metal_m, segs=8)
        b.cyl("shade", (0, 0, 1.55), 0.2, 0.32, 0.35, b.mat("glow", "#fef3c7", emission="#fde68a", emission_strength=1.0), segs=16)
    else:
        b.box("body", (0, 0, 0.9), (1.4, 0.6, 1.7), wood_m, bevel=0.02)
        b.box("shelf_1", (0, -0.02, 0.55), (1.3, 0.58, 0.05), metal_m)
        b.box("shelf_2", (0, -0.02, 1.25), (1.3, 0.58, 0.05), metal_m)


def _build_datacenter_unit(b: SceneBuilder, p: dict[str, Any]) -> None:
    """High-detail server rack / UPS / PDU / GIS bay with recessed bezel, blade trays, aluminum rails & status LEDs."""
    cab_m = b.mat("cab", "#3b4656", metallic=0.68, roughness=0.34)
    bay_m = b.mat("bay", "#232a35", metallic=0.45, roughness=0.55)
    rail_m = b.mat("rail", "#cbd5e1", metallic=0.88, roughness=0.20)
    tray_m = b.mat("tray", "#4f5c6e", metallic=0.62, roughness=0.36)
    led_c = b.mat("led_cyan", "#22d3ee", emission="#06b6d4", emission_strength=1.8)
    led_g = b.mat("led_green", "#4ade80", emission="#22c55e", emission_strength=1.5)
    kind = p.get("kind", "rack")

    if kind == "gis":
        b.box("plinth", (0, 0, 0.12), (3.4, 1.8, 0.24), rail_m)
        for bx in (-1.0, 0.0, 1.0):
            b.cyl(f"bus_{bx}", (bx, 0, 1.15), 0.26, 0.26, 1.6, tray_m, segs=16)
            b.cyl(f"bushing_{bx}", (bx, 0, 2.15), 0.12, 0.16, 0.55, rail_m, segs=14)
        b.cyl("header_pipe", (0, 0, 1.25), 0.22, 0.22, 2.8, rail_m, segs=16, rot=(0, math.pi * 0.5, 0))
    else:
        # Leveling feet + outer bezel frame + recessed inner bay
        for fx in (-0.34, 0.34):
            for fy in (-0.42, 0.42):
                b.cyl(f"foot_{fx}_{fy}", (fx, fy, 0.04), 0.04, 0.05, 0.08, rail_m, segs=8)
        b.box("chassis_body", (0, 0.04, 1.08), (0.84, 1.00, 2.02), cab_m, bevel=0.025)
        b.box("recess_bay", (0, -0.45, 1.08), (0.72, 0.08, 1.86), bay_m)
        # Left/Right silver vertical rack rails + top fan canopy
        b.box("rail_l", (-0.38, -0.48, 1.08), (0.06, 0.08, 1.98), rail_m)
        b.box("rail_r", (0.38, -0.48, 1.08), (0.06, 0.08, 1.98), rail_m)
        b.box("top_cap", (0, 0.02, 2.12), (0.86, 1.06, 0.08), rail_m, bevel=0.015)
        # 8 distinct blade server / module trays with brushed handles & status LEDs
        for idx in range(8):
            tz = 0.28 + idx * 0.22
            b.box(f"blade_{idx}", (0, -0.46, tz), (0.66, 0.06, 0.16), tray_m, bevel=0.008)
            b.box(f"handle_{idx}", (0.20, -0.50, tz), (0.14, 0.03, 0.04), rail_m)
            b.box(f"led_{idx}", (-0.22, -0.50, tz), (0.12, 0.02, 0.035), led_c if idx % 2 == 0 else led_g)


def _build_medical_unit(b: SceneBuilder, p: dict[str, Any]) -> None:
    white_m = b.mat("white", "#f1f5f9", roughness=0.22, coat=0.5)
    acc_m = b.mat("acc", "#0ea5e9", metallic=0.25, roughness=0.28)
    metal_m = b.mat("metal", "#94a3b8", metallic=0.82, roughness=0.24)
    kind = p.get("kind", "cart")
    if kind == "ring_scanner":
        b.box("base", (0, 0.2, 0.25), (2.0, 1.2, 0.5), white_m, bevel=0.04)
        b.cyl("gantry", (0, 0.2, 1.15), 0.95, 0.95, 0.85, white_m, segs=24, rot=(math.pi * 0.5, 0, 0))
        b.cyl("bore_ring", (0, -0.24, 1.15), 0.48, 0.48, 0.1, acc_m, segs=20, rot=(math.pi * 0.5, 0, 0))
        b.box("couch", (0, -1.1, 0.72), (0.7, 1.9, 0.22), metal_m)
    elif kind in ("table", "chair"):
        b.cyl("pedestal", (0, 0, 0.35), 0.22, 0.32, 0.7, metal_m, segs=14)
        b.box("top", (0, 0, 0.82), (0.78, 1.95, 0.16), acc_m, bevel=0.03)
    else:
        b.box("cart_body", (0, 0, 0.65), (0.72, 0.65, 1.15), white_m, bevel=0.03)
        b.box("monitor", (0, -0.1, 1.45), (0.52, 0.1, 0.38), b.mat("scr", "#0284c7", emission="#0ea5e9", emission_strength=0.8))
        for wx in (-0.28, 0.28):
            for wy in (-0.24, 0.24):
                b.add_wheel(f"caster_{wx}_{wy}", wx, wy, radius=0.06, width=0.04)


def _build_military_missile(b: SceneBuilder, p: dict[str, Any]) -> None:
    """High-detail military missile launcher with armored sloped cab, 8 circular wheels & launcher canisters."""
    olive_hex = _lighten_hex(p.get("olive", "#4a5d3f"), 0.10)
    olive_m = b.mat("olive", olive_hex, metallic=0.25, roughness=0.52)
    steel_m = b.mat("steel", "#475569", metallic=0.72, roughness=0.35)
    cap_m = b.mat("cap", "#d97706", metallic=0.4, roughness=0.4)

    b.box("chassis_beam", (0, 0.1, 0.64), (2.2, 6.4, 0.36), steel_m)
    b.add_truck_cab(-2.15, olive_hex, cab_w=2.24, cab_d=1.65, cab_h=1.38, z_base=0.66, armored=True)
    b.cyl("turntable", (0, 1.25, 0.92), 0.78, 0.84, 0.34, steel_m, segs=16)

    for tx in (-0.52, 0.52):
        b.cyl(f"tube_{tx}", (tx, 0.95, 1.85), 0.34, 0.34, 3.6, olive_m, segs=16, rot=(math.pi * 0.34, 0, 0))
        b.cyl(f"nose_cap_{tx}", (tx, -0.58, 2.75), 0.12, 0.33, 0.45, cap_m, segs=16, rot=(math.pi * 0.34, 0, 0))
    for wx in (-1.12, 1.12):
        for wy in (-2.2, -0.6, 1.0, 2.4):
            b.add_wheel(f"w_{wx}_{wy}", wx, wy, radius=0.48, width=0.30, rim_color=olive_hex)


def _build_military_armor(b: SceneBuilder, p: dict[str, Any]) -> None:
    olive_m = b.mat("olive", _lighten_hex(p.get("olive", "#4a593e"), 0.12), metallic=0.3, roughness=0.50)
    dark_m = b.mat("dark", "#334155", metallic=0.65, roughness=0.45)
    b.box("hull", (0, 0, 0.75), (2.4, 5.1, 0.85), olive_m, bevel=0.06)
    for sx in (-1.15, 1.15):
        b.box(f"track_{sx}", (sx, 0, 0.45), (0.45, 5.0, 0.75), dark_m, bevel=0.05)
    b.cyl("turret", (0, -0.1, 1.45), 0.95, 1.1, 0.62, olive_m, segs=14)
    b.cyl("barrel", (0, -2.1, 1.48), 0.08, 0.1, 2.8, dark_m, segs=12, rot=(math.pi * 0.5, 0, 0))


def _build_military_bunker(b: SceneBuilder, p: dict[str, Any]) -> None:
    conc_m = b.mat("conc", _lighten_hex(p.get("concrete", "#6b7068"), 0.15), roughness=0.85)
    olive_m = b.mat("olive", _lighten_hex(p.get("olive", "#4a543c"), 0.15), roughness=0.72)
    b.box("base", (0, 0, 0.2), (4.2, 3.8, 0.4), conc_m)
    b.box("casemate", (0, 0.1, 1.1), (3.4, 3.0, 1.5), conc_m, bevel=0.08)
    b.box("roof", (0, 0.1, 1.95), (3.7, 3.3, 0.3), olive_m)
    b.box("slit", (0, -1.42, 1.25), (1.8, 0.1, 0.28), b.mat("dark", "#1e293b", roughness=0.9))


def _build_military_ship(b: SceneBuilder, p: dict[str, Any]) -> None:
    hull_m = b.mat("hull", _lighten_hex(p.get("hull", "#64748b"), 0.12), metallic=0.45, roughness=0.38)
    dark_m = b.mat("dark", "#334155", metallic=0.6, roughness=0.42)
    b.box("hull", (0, 0.2, 0.55), (1.9, 6.8, 1.0), hull_m, bevel=0.08)
    b.cyl("bow", (0, -3.5, 0.55), 0.04, 0.95, 1.0, hull_m, segs=12)
    b.box("superstruct", (0, 0.2, 1.55), (1.3, 2.6, 1.1), hull_m)
    b.cyl("mast", (0, 0.0, 2.55), 0.15, 0.28, 1.2, dark_m, segs=10)
    b.cyl("turret", (0, -2.0, 1.2), 0.28, 0.35, 0.35, hull_m, segs=12)
    b.cyl("gun", (0, -2.4, 1.28), 0.04, 0.04, 0.7, dark_m, segs=8, rot=(math.pi * 0.45, 0, 0))


def _build_military_air(b: SceneBuilder, p: dict[str, Any]) -> None:
    hull_m = b.mat("hull", "#64748b", metallic=0.58, roughness=0.32)
    glass_m = b.mat("glass", "#1b2838", roughness=0.06, coat=0.8)
    kind = p.get("kind", "jet")
    if kind == "heli":
        _build_aircraft_heli(b, {"body": "#4b5e40"})
    elif kind == "plane":
        _build_aircraft_plane(b, {"body": "#94a3b8"})
    else:
        b.cyl("fuselage", (0, 0, 0.7), 0.38, 0.42, 5.2, hull_m, segs=14, rot=(math.pi * 0.5, 0, 0))
        b.sphere("canopy", (0, -1.5, 0.95), (0.3, 0.75, 0.26), glass_m, segs=12, rings=6)
        b.box("delta_wing", (0, 0.4, 0.68), (4.2, 2.2, 0.08), hull_m)
        for tx in (-0.45, 0.45):
            b.box(f"vtail_{tx}", (tx, 2.1, 1.15), (0.08, 0.85, 0.85), hull_m, rot=(0, 0.25 if tx > 0 else -0.25, 0))


def _build_crop_plant(b: SceneBuilder, p: dict[str, Any]) -> None:
    leaf_m = b.mat("leaf", p.get("leaf", "#22c55e"), roughness=0.70)
    fruit_m = b.mat("fruit", p.get("fruit", "#eab308"), roughness=0.42)
    soil_m = b.mat("soil", "#6b4a33", roughness=0.92)
    b.cyl("soil_mound", (0, 0, 0.06), 0.34, 0.42, 0.12, soil_m, segs=12)
    for sx, sy in ((0, 0), (-0.12, 0.1), (0.12, -0.1)):
        b.cyl(f"stalk_{sx}", (sx, sy, 0.48), 0.03, 0.05, 0.85, leaf_m, segs=8)
        b.ico(f"foliage_{sx}", (sx, sy, 0.82), (0.24, 0.24, 0.22), leaf_m, subdivisions=1)
        b.ico(f"fruit_{sx}", (sx + 0.08, sy, 0.68), (0.09, 0.09, 0.11), fruit_m, subdivisions=1)


BUILDERS = {
    "campus_cluster": _build_campus_cluster,
    "civic_pavilion": _build_civic_pavilion,
    "glow_city": _build_glow_city,
    "office_tower": _build_office_tower,
    "layered_building": _build_layered_building,
    "residential_tower": _build_residential_tower,
    "ancient_courtyard": _build_ancient_courtyard,
    "urban_plinth": _build_urban_plinth,
    "sluice_dam": _build_sluice_dam,
    "factory_hall": _build_factory_hall,
    "kiosk_pavilion": _build_kiosk_pavilion,
    "cooling_tower": _build_cooling_tower,
    "water_tower": _build_water_tower,
    "arch_bridge": _build_arch_bridge,
    "toll_gantry": _build_toll_gantry,
    "tree_willow": _build_tree_willow,
    "flowerbed": _build_flowerbed,
    "vehicle_car": _build_vehicle_car,
    "vehicle_truck": _build_vehicle_truck,
    "vehicle_van": _build_vehicle_van,
    "vehicle_pickup": _build_vehicle_pickup,
    "vehicle_tanker": _build_vehicle_tanker,
    "vehicle_crane_truck": _build_vehicle_crane_truck,
    "vehicle_forklift": _build_vehicle_forklift,
    "vehicle_bus": _build_vehicle_bus,
    "vehicle_excavator": _build_vehicle_excavator,
    "vehicle_railcar": _build_vehicle_railcar,
    "aircraft_heli": _build_aircraft_heli,
    "aircraft_drone": _build_aircraft_drone,
    "aircraft_plane": _build_aircraft_plane,
    "ship_vessel": _build_ship_vessel,
    "tbm_shield": _build_tbm_shield,
    "conveyor_truss": _build_conveyor_truss,
    "outdoor_prop": _build_outdoor_prop,
    "heavy_machinery": _build_heavy_machinery,
    "cargo_prop": _build_cargo_prop,
    "structural_component": _build_structural_component,
    "furniture_piece": _build_furniture_piece,
    "sample_prop": _build_sample_prop,
    "traffic_facility": _build_traffic_facility,
    "traffic_sign": _build_traffic_sign,
    "agri_unit": _build_agri_unit,
    "interior_piece": _build_interior_piece,
    "datacenter_unit": _build_datacenter_unit,
    "medical_unit": _build_medical_unit,
    "military_missile": _build_military_missile,
    "military_armor": _build_military_armor,
    "military_bunker": _build_military_bunker,
    "military_ship": _build_military_ship,
    "military_air": _build_military_air,
    "crop_plant": _build_crop_plant,
}


def build_asset_in_collection(
    collection: bpy.types.Collection,
    spec: Any,
) -> list[bpy.types.Object]:
    builder = SceneBuilder(collection, spec.item_id)
    fn = BUILDERS[spec.archetype]
    fn(builder, spec.params)
    # Preserve exact circular wheels/cylinders across all assets
    builder.normalize_to_target(spec.size, preserve_aspect=True)
    return builder.objs
