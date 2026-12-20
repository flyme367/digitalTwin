"""
HD Botanical Blender 5.3.1 builders for ALL 52 `vegetation` + ALL 19 `crops-kit` assets
(plus reusable potted indoor plant builder for `interior-kit/int-potted-ficus`).

Zero Play-Doh spheres or Minecraft blocks:
  - Tapering gnarled trunks with root flares & multi-level diverging limbs (`tube_path`)
  - Real bark PBR textures (`bark_oak`, `bark_pine`, `bark_birch`, `bark_bamboo`)
  - Layered cupped 3D alpha-cutout botanical leaf-card canopies (`foliage_card_cloud`)
  - Bespoke species morphology for broadleafs, conifers, palms, bamboo, willows, shrubs,
    grasses, aquatics, and ALL 19 distinct crops (corn, rice, watermelon, grape trellis,
    strawberry trough, apple tree, sunflower, cabbage, tomato, chili, eggplant, carrot,
    sugarcane, rapeseed, tea terrace, cotton, soybean, lettuce, wheat).
"""
from __future__ import annotations

import hashlib
import math
import random
from typing import Any

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

from hd_core import HDSceneBuilder
from hd_polyhaven_importer import import_polyhaven_asset

# Real Poly Haven CC0 photogrammetry botanical tree / shrub / grass / flower mapping for `vegetation`!
# Format: item_id -> (ph_id, yaw_deg, aspect_xyz, foliage_tint, tint_strength, max_faces, uniform, pick_mesh_index, fit_height)
# NOTE: Multi-plant scatter packs ALWAYS specify `pick_mesh_index` (incl. `searsia_lucida`, `fir_sapling_medium`, `fir_tree_01`)
# and ALL upright trees enable `fit_height=True` so wide canopies NEVER crush tree height to 0.9–2.8m!
VEG_POLYHAVEN_MAP: dict[str, tuple[str, float, tuple[float, float, float], str | None, float, int, bool, int | None, bool]] = {
    "aerial-arbor": ("tree_small_02", 18.0, (1.0, 1.0, 1.0), None, 0.0, 14000, True, None, True),
    "aerial-round-crown": ("jacaranda_tree", 45.0, (1.0, 1.0, 1.0), "#3f8432", 0.55, 14000, True, None, True),
    "aerial-autumn-tree": ("tree_small_02", 120.0, (1.05, 1.05, 1.0), "#e88424", 0.92, 14000, True, None, True),
    "aerial-tree": ("island_tree_02", 25.0, (1.0, 1.0, 1.0), None, 0.0, 14000, True, None, True),
    "aerial-tree-short": ("island_tree_01", 80.0, (1.1, 1.1, 0.90), None, 0.0, 13000, True, None, True),
    "camphor-tree": ("jacaranda_tree", 12.0, (1.05, 1.05, 1.0), "#2e682a", 0.65, 15000, True, None, True),
    "ginkgo-tree": ("island_tree_01", 142.0, (0.92, 0.92, 1.12), "#f8cf28", 0.95, 15000, True, None, True),
    "golden-ginkgo-stylized": ("island_tree_02", 155.0, (0.95, 0.95, 1.08), "#f7c924", 0.95, 14000, True, None, True),
    "cherry-blossom": ("island_tree_01", 36.0, (1.05, 1.05, 0.95), "#f490b6", 0.95, 15000, True, None, True),
    "pink-sakura-stylized": ("tree_small_02", 215.0, (1.08, 1.08, 0.95), "#f6acc8", 0.95, 14000, True, None, True),
    "plane-tree": ("jacaranda_tree", 130.0, (1.0, 1.0, 1.05), "#4c8b34", 0.55, 14000, True, None, True),
    "sycamore-tree": ("jacaranda_tree", 65.0, (1.12, 1.12, 1.05), "#508a36", 0.50, 14000, True, None, True),
    "red-maple-autumn": ("tree_small_02", 290.0, (1.0, 1.0, 1.0), "#d63022", 0.94, 15000, True, None, True),
    "maple": ("island_tree_01", 190.0, (1.0, 1.0, 1.0), "#dc441e", 0.92, 14000, True, None, True),
    "jacaranda-blue": ("jacaranda_tree", 0.0, (1.0, 1.0, 1.0), "#8572e6", 0.94, 15000, True, None, True),
    "birch-tree": ("tree_small_02", 160.0, (0.82, 0.82, 1.25), "#76b03c", 0.45, 14000, True, None, True),
    "poplar-tree": ("searsia_lucida", 20.0, (0.58, 0.58, 1.85), "#4f8b34", 0.48, 13000, True, 0, True),
    "banyan-tree": ("island_tree_02", 105.0, (1.35, 1.35, 0.92), "#2c642a", 0.58, 15000, True, None, True),
    "osmanthus": ("searsia_lucida", 145.0, (1.05, 1.05, 1.05), "#3c7530", 0.55, 13000, True, 1, True),
    # Single-specimen photogrammetry grasses & planted flowerbed!
    # (Conifers use species-distinct botanical builders below for lush, full evergreen silhouettes!)
    "aerial-bush-cluster": ("shrub_sorrel_01", 15.0, (1.1, 1.1, 1.0), "#3b752c", 0.45, 8000, True, 0, False),
    "wild-grass": ("grass_medium_01", 20.0, (1.0, 1.0, 1.0), None, 0.0, 7000, True, 0, False),
    "grass-tuft": ("grass_medium_01", 110.0, (1.0, 1.0, 0.88), "#4c8030", 0.35, 7000, True, 3, False),
    "foxtail-grass": ("grass_medium_01", 210.0, (0.95, 0.95, 1.25), "#8fa248", 0.45, 7000, True, 6, False),
    "flowerbed": ("planter_box_02", 0.0, (1.0, 1.0, 1.0), None, 0.0, 10000, False, None, False),
}


def _seed_for(item_id: str) -> int:
    return int(hashlib.md5(item_id.encode("utf-8")).hexdigest()[:8], 16)


def _branch_tree_skeleton(
    b: HDSceneBuilder,
    bark_mat: bpy.types.Material,
    height: float,
    crown_r: float,
    trunk_r: float,
    seed: int,
    *,
    lean: float = 0.08,
    bough_count: int = 6,
    banyan_roots: bool = False,
    fork_height_ratio: float = 0.36,
) -> list[tuple[tuple[float, float, float], float]]:
    """Build organic flared trunk + primary/secondary boughs; return canopy anchor points."""
    rng = random.Random(seed)
    anchors: list[tuple[tuple[float, float, float], float]] = []

    # Main trunk spline with root flare and gentle natural curve
    trunk_h = height * (fork_height_ratio + 0.24)
    pts: list[tuple[float, float, float]] = []
    rads: list[float] = []
    segs = 7
    lx = rng.uniform(-lean, lean) * crown_r
    ly = rng.uniform(-lean, lean) * crown_r
    for i in range(segs + 1):
        t = i / segs
        z = t * trunk_h
        wx = lx * (t ** 1.3) + math.sin(t * 4.2 + seed) * trunk_r * 0.45
        wy = ly * (t ** 1.3) + math.cos(t * 3.7 + seed) * trunk_r * 0.45
        flare = 1.65 * ((1.0 - min(t * 4.5, 1.0)) ** 2)
        rad = trunk_r * (1.0 - 0.58 * t) + trunk_r * flare * 0.45
        pts.append((wx, wy, z))
        rads.append(max(rad, trunk_r * 0.22))
    b.tube_path("trunk", pts, rads, bark_mat, segs=12)

    # 3–4 visible surface root buttresses gripping ground
    for ri in range(4):
        ra = (2.0 * math.pi * ri) / 4.0 + rng.uniform(-0.3, 0.3)
        r_pts = [
            (pts[1][0] * 0.5, pts[1][1] * 0.5, height * 0.08),
            (math.cos(ra) * trunk_r * 1.4, math.sin(ra) * trunk_r * 1.4, height * 0.03),
            (math.cos(ra) * trunk_r * 2.3, math.sin(ra) * trunk_r * 2.3, 0.0),
        ]
        b.tube_path(f"root_{ri}", r_pts, [trunk_r * 0.48, trunk_r * 0.34, trunk_r * 0.14], bark_mat, segs=7)

    # Diverging primary boughs & secondary sub-branches
    for bi in range(bough_count):
        ang = (2.0 * math.pi * bi) / bough_count + rng.uniform(-0.28, 0.28)
        t_start = rng.uniform(fork_height_ratio, min(fork_height_ratio + 0.25, 0.65))
        idx_f = t_start * segs
        i0 = min(int(idx_f), segs - 1)
        p0 = Vector(pts[i0])
        reach = crown_r * rng.uniform(0.74, 1.08)
        top_z = height * rng.uniform(0.68, 0.94)
        mid = Vector((
            p0.x + math.cos(ang) * reach * 0.52,
            p0.y + math.sin(ang) * reach * 0.52,
            (p0.z + top_z) * 0.52 + rng.uniform(-0.08, 0.12) * height,
        ))
        tip = Vector((
            p0.x + math.cos(ang) * reach,
            p0.y + math.sin(ang) * reach,
            top_z,
        ))
        r0 = trunk_r * rng.uniform(0.36, 0.48)
        b.tube_path(f"bough_{bi}", [tuple(p0), tuple(mid), tuple(tip)], [r0, r0 * 0.62, r0 * 0.22], bark_mat, segs=8)
        anchors.append((tuple(tip), crown_r * rng.uniform(0.50, 0.68)))
        anchors.append((tuple(mid.lerp(tip, 0.55)), crown_r * rng.uniform(0.44, 0.58)))

        # Secondary forked twig
        ang2 = ang + rng.choice((-0.55, 0.55))
        tip2 = Vector((
            mid.x + math.cos(ang2) * reach * 0.55,
            mid.y + math.sin(ang2) * reach * 0.55,
            top_z + rng.uniform(-0.10, 0.10) * height,
        ))
        b.tube_path(f"twig_{bi}", [tuple(mid), tuple(tip2)], [r0 * 0.52, r0 * 0.16], bark_mat, segs=6)
        anchors.append((tuple(tip2), crown_r * rng.uniform(0.38, 0.52)))

        if banyan_roots and bi % 2 == 0:
            # Hanging aerial prop roots
            drop = Vector((mid.x * 1.1, mid.y * 1.1, mid.z))
            b.tube_path(
                f"aerial_root_{bi}",
                [(drop.x, drop.y, drop.z), (drop.x * 1.05, drop.y * 1.05, drop.z * 0.5), (drop.x * 1.1, drop.y * 1.1, 0.0)],
                [trunk_r * 0.18, trunk_r * 0.15, trunk_r * 0.18],
                bark_mat,
                segs=6,
            )

    # Central apical crown leader
    apical = (pts[-1][0], pts[-1][1], height * 0.90)
    b.tube_path("leader", [pts[-1], apical], [rads[-1] * 0.85, trunk_r * 0.15], bark_mat, segs=7)
    anchors.append((apical, crown_r * 0.52))
    anchors.append(((pts[-1][0], pts[-1][1], height * 0.78), crown_r * 0.48))
    return anchors


def _build_conifer(
    b: HDSceneBuilder,
    height: float,
    radius: float,
    seed: int,
    *,
    narrow: bool = False,
    style: str = "cedar",
    leaf_prefix: str = "leaf_pine",
    leaf_tint: str | None = None,
) -> None:
    """Species-distinct botanical conifer builder: spreading Japanese pine, Himalayan deodar cedar, tall spruce, narrow cypress/metasequoia."""
    rng = random.Random(seed)
    bark = b.pbr_mat("bark", "bark_pine", roughness=0.88, metallic=0.0, normal_strength=1.15)
    needles = b.foliage_mat("needles", leaf_prefix, tint=leaf_tint, roughness=0.56)
    trunk_r = radius * (0.11 if narrow else (0.14 if style == "japanese_pine" else 0.13))
    lean_x = radius * (0.16 if style == "japanese_pine" else 0.02)
    b.tube_path(
        "trunk",
        [(0.0, 0.0, 0.0), (lean_x * 0.55, -0.02 * radius, height * 0.45), (lean_x, 0.01 * radius, height * (0.94 if style == "japanese_pine" else 0.96))],
        [trunk_r * 1.40, trunk_r * 0.68, trunk_r * 0.14],
        bark,
        segs=10,
    )
    anchors: list[tuple[tuple[float, float, float], float]] = []
    if style == "japanese_pine":
        # Iconic exposed lower trunk + 5 wide horizontal cloud-pad pine boughs!
        tiers = 5
        for ti in range(tiers):
            frac = ti / max(tiers - 1, 1)
            z_frac = 0.42 + frac * 0.48
            z = height * z_frac
            tx_c = lean_x * (0.55 + 0.45 * max(0.0, (z_frac - 0.45) / 0.49)) if z_frac >= 0.45 else lean_x * 0.55 * (z_frac / 0.45)
            ty_c = (-0.02 + 0.03 * max(0.0, (z_frac - 0.45) / 0.49)) * radius if z_frac >= 0.45 else -0.02 * radius * (z_frac / 0.45)
            tier_r = radius * (1.12 - frac * 0.55)
            n_boughs = max(3, 6 - ti)
            for bi in range(n_boughs):
                ang = (2.0 * math.pi * bi) / n_boughs + ti * 0.85 + rng.uniform(-0.22, 0.22)
                mid = (tx_c + math.cos(ang) * tier_r * 0.55, ty_c + math.sin(ang) * tier_r * 0.55, z + height * 0.03)
                tip = (tx_c + math.cos(ang) * tier_r, ty_c + math.sin(ang) * tier_r, z + height * 0.05)
                b.tube_path(f"jp_{ti}_{bi}", [(tx_c, ty_c, z), mid, tip], [trunk_r * 0.34, trunk_r * 0.20, trunk_r * 0.09], bark, segs=6)
                anchors.append((tip, radius * (0.46 - frac * 0.12)))
                anchors.append((mid, radius * (0.38 - frac * 0.10)))
        anchors.append(((lean_x, 0.02 * radius, height * 0.94), radius * 0.52))
        b.foliage_card_cloud("canopy", anchors, needles, cards_per_anchor=6, seed=seed + 17, flat_bias=0.68)
        return

    tiers = 12 if narrow else (10 if style == "spruce" else 8)
    start_h = 0.22 if style == "deodar" else (0.10 if style == "spruce" else 0.14)
    for ti in range(tiers):
        frac = ti / max(tiers - 1, 1)
        z = height * (start_h + frac * (0.94 - start_h))
        pow_exp = 0.62 if narrow else (1.05 if style == "spruce" else 0.78)
        tier_r = radius * ((1.0 - frac * 0.82) ** pow_exp) * (0.78 if narrow else (1.08 if style == "deodar" else 0.95))
        n_boughs = max(4, int((8 if style == "deodar" else 7) - frac * 3))
        for bi in range(n_boughs):
            ang = (2.0 * math.pi * bi) / n_boughs + ti * 0.55 + rng.uniform(-0.2, 0.2)
            droop_k = 0.26 if style == "deodar" else (-0.22 if narrow else 0.12)
            tip_z = z - tier_r * droop_k
            tip = (math.cos(ang) * tier_r, math.sin(ang) * tier_r, tip_z)
            if ti < tiers - 2 and not narrow:
                b.tube_path(f"b_{ti}_{bi}", [(0.0, 0.0, z), tip], [trunk_r * 0.28 * (1.0 - frac * 0.5), trunk_r * 0.08], bark, segs=5)
            card_r = max(tier_r * (0.92 if narrow else 0.62), radius * (0.42 if narrow else 0.28))
            anchors.append(((tip[0] * 0.72, tip[1] * 0.72, (z + tip_z) * 0.5), card_r))
    anchors.append(((0.0, 0.0, height * 0.96), radius * 0.36))
    b.foliage_card_cloud("canopy", anchors, needles, cards_per_anchor=7 if narrow else 6, seed=seed + 17, flat_bias=0.52 if style == "deodar" else (0.10 if narrow else 0.38))


def _build_palm_or_banana(b: HDSceneBuilder, height: float, radius: float, seed: int, *, is_banana: bool = False) -> None:
    """Realistic curved ringed palm trunk (`ph_palm_tree_bark`) + arched 3D feathered pinnate palm fronds (individual V-folded leaflets — ZERO flat triangles!)."""
    rng = random.Random(seed)
    bark = b.pbr_mat("bark", "ph_palm_tree_bark" if not is_banana else "bark_bamboo", tint="#967a5c" if not is_banana else "#547834", roughness=0.84, metallic=0.0, normal_strength=1.25)
    frond_m = b.pbr_mat("fronds", "detail_leaf_vein", tint="#386e28" if not is_banana else "#46802e", roughness=0.44, metallic=0.0, normal_strength=1.15)
    rachis_m = b.pbr_mat("rachis", "detail_leaf_vein", tint="#6b8434", roughness=0.55, metallic=0.0)
    coconut_mat = b.pbr_mat("coconut", "ph_bark_brown_02", tint="#684324", roughness=0.72, metallic=0.0)

    if is_banana:
        for si in range(3):
            ang = si * 2.1 + 0.3
            ox = math.cos(ang) * radius * 0.16
            oy = math.sin(ang) * radius * 0.16
            sh = height * (0.56 if si == 0 else 0.42)
            b.tube_path(f"stem_{si}", [(ox, oy, 0.0), (ox * 1.25, oy * 1.25, sh)], [radius * 0.12, radius * 0.065], bark, segs=12)
            for fi in range(7):
                fa = ang + (2.0 * math.pi * fi) / 7.0 + rng.uniform(-0.18, 0.18)
                reach = radius * rng.uniform(0.76, 1.06)
                bm = bmesh.new()
                segs_l = 8
                prev_row = None
                dx, dy = math.cos(fa), math.sin(fa)
                px, py = -dy, dx
                for k in range(segs_l + 1):
                    t = k / segs_l
                    r_d = t * reach
                    z_d = sh + math.sin(t * 2.15) * height * 0.34 - (t ** 2.1) * height * 0.22
                    w_d = radius * 0.20 * math.sin(max(0.06, t) * math.pi)
                    row = (
                        bm.verts.new((ox + dx * r_d - px * w_d, oy + dy * r_d - py * w_d, z_d - w_d * 0.16)),
                        bm.verts.new((ox + dx * r_d - px * w_d * 0.45, oy + dy * r_d - py * w_d * 0.45, z_d + w_d * 0.08)),
                        bm.verts.new((ox + dx * r_d, oy + dy * r_d, z_d + w_d * 0.14)),
                        bm.verts.new((ox + dx * r_d + px * w_d * 0.45, oy + dy * r_d + py * w_d * 0.45, z_d + w_d * 0.08)),
                        bm.verts.new((ox + dx * r_d + px * w_d, oy + dy * r_d + py * w_d, z_d - w_d * 0.16)),
                    )
                    if prev_row is not None:
                        for qi in range(4):
                            bm.faces.new((prev_row[qi], prev_row[qi + 1], row[qi + 1], row[qi]))
                    prev_row = row
                b._finish_bm(bm, f"banana_leaf_{si}_{fi}", frond_m, smooth=True, sharp_angle_deg=0.0)
        return

    lean_x = radius * 0.22
    pts, rads = [], []
    for i in range(12):
        t = i / 11.0
        pts.append((lean_x * math.sin(t * 2.1), -lean_x * 0.35 * t, t * height * 0.84))
        ring_bump = 1.0 + 0.05 * math.sin(i * 3.14)
        rads.append(radius * (0.115 * (1.0 - 0.52 * t) + (0.065 if i == 0 else 0.0)) * ring_bump)
    b.tube_path("palm_trunk", pts, rads, bark, segs=14)
    crown_c = Vector(pts[-1])

    for ci in range(6):
        ca = ci * 1.05
        b.sphere(f"nut_{ci}", (crown_c.x + math.cos(ca) * radius * 0.10, crown_c.y + math.sin(ca) * radius * 0.10, crown_c.z - radius * 0.09), (radius * 0.068, radius * 0.068, radius * 0.085), coconut_mat, segs=12, rings=8)

    bm_leaflets = bmesh.new()
    for fi in range(15):
        tier = fi % 3
        fa = (2.0 * math.pi * fi) / 15.0 + rng.uniform(-0.10, 0.10)
        elev = 0.62 if tier == 0 else (0.34 if tier == 1 else 0.06)
        reach = radius * (0.78 if tier == 0 else (0.98 if tier == 1 else 0.92))
        dx, dy = math.cos(fa), math.sin(fa)
        px, py = -dy, dx
        rachis_pts: list[tuple[float, float, float]] = []
        for k in range(8):
            t = k / 7.0
            r_d = t * reach
            z_d = crown_c.z + elev * height * 0.26 * math.sin(t * math.pi * 0.85) - (t ** 2.3) * height * 0.32
            rachis_pts.append((crown_c.x + dx * r_d, crown_c.y + dy * r_d, z_d))
        b.tube_path(f"rachis_{fi}", rachis_pts, [radius * 0.022 * (1.0 - 0.72 * k / 7.0) for k in range(8)], rachis_m, segs=5)
        for li in range(1, 16):
            u = li / 16.0
            r_d = u * reach
            z_d = crown_c.z + elev * height * 0.26 * math.sin(u * math.pi * 0.85) - (u ** 2.3) * height * 0.32
            base = Vector((crown_c.x + dx * r_d, crown_c.y + dy * r_d, z_d))
            lf_len = radius * 0.34 * math.sin(max(0.08, u) * math.pi * 0.94)
            lf_w = radius * 0.024
            for side in (-1.0, 1.0):
                out_dir = Vector((px * side * 0.88 + dx * 0.38, py * side * 0.88 + dy * 0.38, 0.12 - u * 0.22)).normalized()
                mid_p = base + out_dir * (lf_len * 0.55) + Vector((0.0, 0.0, -lf_len * 0.12))
                tip_p = base + out_dir * lf_len + Vector((0.0, 0.0, -lf_len * 0.42))
                w_vec = Vector((dx, dy, 0.0)) * lf_w
                v0 = bm_leaflets.verts.new(base - w_vec * 0.4)
                v1 = bm_leaflets.verts.new(base + w_vec * 0.4)
                v2 = bm_leaflets.verts.new(mid_p + w_vec)
                v3 = bm_leaflets.verts.new(mid_p - w_vec)
                vt = bm_leaflets.verts.new(tip_p)
                bm_leaflets.faces.new((v0, v1, v2, v3))
                bm_leaflets.faces.new((v3, v2, vt))
    b._finish_bm(bm_leaflets, "palm_leaflets", frond_m, smooth=True, sharp_angle_deg=0.0)


def _build_bamboo(b: HDSceneBuilder, height: float, radius: float, seed: int, *, dense: bool = False) -> None:
    rng = random.Random(seed)
    culm_mat = b.pbr_mat("culm", "bark_bamboo", roughness=0.40, metallic=0.0, normal_strength=1.1)
    leaf_mat = b.foliage_mat("leaf", "leaf_bamboo", roughness=0.48)
    count = 13 if dense else 7
    anchors: list[tuple[tuple[float, float, float], float]] = []
    for ci in range(count):
        ang = (2.0 * math.pi * ci) / count + rng.uniform(-0.35, 0.35)
        dist = radius * (0.08 if ci == 0 else rng.uniform(0.16, 0.55))
        bx, by = math.cos(ang) * dist, math.sin(ang) * dist
        ch = height * rng.uniform(0.72, 1.0)
        lean_x = math.cos(ang) * radius * rng.uniform(0.12, 0.34)
        lean_y = math.sin(ang) * radius * rng.uniform(0.12, 0.34)
        pts = [(bx + lean_x * (t ** 1.8), by + lean_y * (t ** 1.8), ch * t) for t in (0.0, 0.25, 0.52, 0.78, 1.0)]
        cr = radius * rng.uniform(0.032, 0.048)
        b.tube_path(f"culm_{ci}", pts, [cr, cr * 0.92, cr * 0.80, cr * 0.62, cr * 0.32], culm_mat, segs=8)
        for p in pts[2:]:
            anchors.append((p, radius * rng.uniform(0.32, 0.48)))
    b.foliage_card_cloud("bamboo_leaves", anchors, leaf_mat, cards_per_anchor=4, seed=seed + 31, droop=0.18)


def _build_shrub_or_hedge(
    b: HDSceneBuilder,
    size: tuple[float, float, float],
    seed: int,
    *,
    leaf_prefix: str = "leaf_broadleaf",
    tint: str | None = None,
    formal_hedge: bool = False,
    sphere_topiary: bool = False,
) -> None:
    tx, ty, tz = size
    bark = b.pbr_mat("stem", "bark_oak", roughness=0.88)
    leaf = b.foliage_mat("leaf", leaf_prefix, tint=tint, roughness=0.56)
    rng = random.Random(seed)

    # Interior woody branch core (subtle dark stems peeking between leaves)
    n_stems = 5 if not formal_hedge else 7
    anchors: list[tuple[tuple[float, float, float], float]] = []
    if formal_hedge:
        for i in range(n_stems):
            x = -tx * 0.40 + (tx * 0.80 * i) / max(n_stems - 1, 1)
            b.tube_path(f"stem_{i}", [(x, 0.0, 0.0), (x, 0.0, ty * 0.72)], [0.04, 0.02], bark, segs=6)
            for z_l in (0.28, 0.56, 0.82):
                for y_o in (-tz * 0.24, 0.0, tz * 0.24):
                    anchors.append(((x, y_o, ty * z_l), min(ty, tz) * 0.48))
    elif sphere_topiary:
        b.tube_path("stem", [(0.0, 0.0, 0.0), (0.0, 0.0, ty * 0.52)], [tx * 0.08, tx * 0.04], bark, segs=8)
        r = tx * 0.46
        cz = ty * 0.56
        for k in range(14):
            phi = math.acos(1.0 - 2.0 * (k + 0.5) / 14.0)
            th = math.pi * (1.0 + 5.0 ** 0.5) * k
            anchors.append(((math.sin(phi) * math.cos(th) * r * 0.55, math.sin(phi) * math.sin(th) * r * 0.55, cz + math.cos(phi) * r * 0.52), r * 0.62))
    else:
        for i in range(n_stems):
            a = (2.0 * math.pi * i) / n_stems + rng.uniform(-0.3, 0.3)
            rx = math.cos(a) * tx * 0.30
            ry = math.sin(a) * tz * 0.30
            b.tube_path(f"stem_{i}", [(0.0, 0.0, 0.0), (rx * 0.6, ry * 0.6, ty * 0.35), (rx, ry, ty * 0.68)], [0.045, 0.03, 0.015], bark, segs=6)
            anchors.append(((rx, ry, ty * 0.62), min(tx, tz) * 0.44))
            anchors.append(((rx * 0.45, ry * 0.45, ty * 0.42), min(tx, tz) * 0.42))
        anchors.append(((0.0, 0.0, ty * 0.72), min(tx, tz) * 0.48))

    b.foliage_card_cloud("shrub_foliage", anchors, leaf, cards_per_anchor=5, seed=seed + 13)


def _build_grass_or_aquatic(b: HDSceneBuilder, item_id: str, size: tuple[float, float, float], seed: int) -> None:
    tx, ty, tz = size
    rng = random.Random(seed)

    if item_id == "lotus-lily":
        pad_mat = b.pbr_mat("pad", "detail_fabric", tint="#2d6e32", roughness=0.42, metallic=0.0, normal_strength=0.45)
        petal_mat = b.pbr_mat("petal", "detail_fabric", tint="#f5a8c4", roughness=0.40, metallic=0.0, normal_strength=0.3)
        center_mat = b.pbr_mat("center", "detail_painted", tint="#f2c94c", roughness=0.65)
        stem_mat = b.pbr_mat("stem", "bark_bamboo", roughness=0.55)
        # 7 floating notched lily pads
        for i in range(7):
            a = i * 0.92 + 0.2
            dist = (0.0 if i == 0 else rng.uniform(0.22, 0.44)) * tx
            px, py = math.cos(a) * dist, math.sin(a) * dist
            pr = rng.uniform(0.16, 0.26) * tx
            bm = bmesh.new()
            c_v = bm.verts.new((px, py, 0.02))
            ring = []
            for k in range(18):
                ang = a + 0.25 + (2.0 * math.pi - 0.5) * (k / 17.0)
                ring.append(bm.verts.new((px + math.cos(ang) * pr, py + math.sin(ang) * pr, 0.028 + 0.01 * math.sin(ang * 3.0))))
            for k in range(len(ring) - 1):
                bm.faces.new((c_v, ring[k], ring[k + 1]))
            b._finish_bm(bm, f"lilypad_{i}", pad_mat, smooth=True, sharp_angle_deg=0.0)
        # 3 multi-petal lotus blossoms on slender stems
        for bi in range(3):
            ba = bi * 2.1 + 0.5
            bx, by = math.cos(ba) * tx * 0.22, math.sin(ba) * tz * 0.22
            bh = ty * rng.uniform(0.62, 0.95)
            b.tube_path(f"lstem_{bi}", [(bx, by, 0.0), (bx * 1.1, by * 1.1, bh)], [0.018, 0.012], stem_mat, segs=6)
            b.sphere(f"lcore_{bi}", (bx * 1.1, by * 1.1, bh + 0.02), (0.04, 0.04, 0.028), center_mat, segs=10, rings=6)
            for ring_idx, (n_p, tilt, plen) in enumerate(((8, 0.95, 0.12), (6, 0.55, 0.095))):
                for pi in range(n_p):
                    pa = (2.0 * math.pi * pi) / n_p + ring_idx * 0.4
                    b.sphere(
                        f"lpet_{bi}_{ring_idx}_{pi}",
                        (bx * 1.1 + math.cos(pa) * plen * 0.65, by * 1.1 + math.sin(pa) * plen * 0.65, bh + 0.04 + (1.0 - tilt) * 0.04),
                        (plen * 0.48, plen * 0.24, plen * 0.12),
                        petal_mat,
                        segs=8,
                        rings=6,
                        rot=(0.0, -tilt, pa),
                    )
        return

    if item_id in ("cattail-reed", "water-rush", "reed", "foxtail-grass"):
        stalk_mat = b.pbr_mat("stalk", "bark_bamboo", tint="#4b7b34" if item_id != "reed" else "#8a8f52", roughness=0.58)
        head_mat = b.pbr_mat(
            "head",
            "detail_fur",
            tint="#4a2b16" if item_id == "cattail-reed" else ("#d9cca4" if item_id == "reed" else "#b8c76b"),
            roughness=0.88,
        )
        n_stalks = 18
        for si in range(n_stalks):
            a = rng.uniform(0, 2 * math.pi)
            d = rng.uniform(0.03, 0.36) * tx
            sx, sy = math.cos(a) * d, math.sin(a) * d
            sh = ty * rng.uniform(0.65, 1.0)
            bend = tx * rng.uniform(0.14, 0.35)
            pts = [
                (sx, sy, 0.0),
                (sx + math.cos(a) * bend * 0.35, sy + math.sin(a) * bend * 0.35, sh * 0.55),
                (sx + math.cos(a) * bend, sy + math.sin(a) * bend, sh),
            ]
            b.tube_path(f"stalk_{si}", pts, [0.016, 0.012, 0.006], stalk_mat, segs=6)
            if si % 2 == 0:
                p_top = Vector(pts[2])
                p_mid = Vector(pts[1]).lerp(p_top, 0.72)
                b.tube_path(f"head_{si}", [tuple(p_mid), tuple(p_top)], [0.028 if item_id == "cattail-reed" else 0.022, 0.018], head_mat, segs=8)
        return

    if item_id == "flowerbed":
        stone = b.pbr_mat("curb", "detail_concrete", tint="#9da4ae", roughness=0.84)
        soil = b.pbr_mat("soil", "soil_mulch", roughness=0.92)
        leaf = b.foliage_mat("flowers", "leaf_azalea", roughness=0.55)
        # Beveled granite planter curb + raised soil bed + lush flowering bushes
        b.box("curb_n", (0.0, tz * 0.45, ty * 0.22), (tx, tz * 0.10, ty * 0.44), stone, bevel=0.02)
        b.box("curb_s", (0.0, -tz * 0.45, ty * 0.22), (tx, tz * 0.10, ty * 0.44), stone, bevel=0.02)
        b.box("curb_e", (tx * 0.45, 0.0, ty * 0.22), (tx * 0.10, tz * 0.80, ty * 0.44), stone, bevel=0.02)
        b.box("curb_w", (-tx * 0.45, 0.0, ty * 0.22), (tx * 0.10, tz * 0.80, ty * 0.44), stone, bevel=0.02)
        b.box("soil_bed", (0.0, 0.0, ty * 0.18), (tx * 0.82, tz * 0.82, ty * 0.34), soil, bevel=0.01)
        anchors = [((-tx * 0.28 + tx * 0.28 * i, rng.uniform(-tz * 0.18, tz * 0.18), ty * 0.56), tz * 0.36) for i in range(3)]
        b.foliage_card_cloud("blooms", anchors, leaf, cards_per_anchor=6, seed=seed)
        return

    # Grass tufts, lavender, sun-herb: lush multi-segment curving grass blades + flower spikes
    blade_mat = b.pbr_mat("blade", "bark_bamboo", tint="#3b7a2c" if item_id != "lavender-clump" else "#4f7256", metallic=0.0, roughness=0.56)
    bm = bmesh.new()
    for bi in range(72):
        a = rng.uniform(0, 2 * math.pi)
        d = rng.uniform(0.02, 0.38) * tx
        bx, by = math.cos(a) * d, math.sin(a) * d
        bh = ty * rng.uniform(0.45, 1.0)
        reach = tx * rng.uniform(0.22, 0.50)
        bw = tx * rng.uniform(0.026, 0.042)
        dx, dy = math.cos(a), math.sin(a)
        px, py = -dy, dx
        p0l = bm.verts.new((bx - px * bw, by - py * bw, 0.0))
        p0r = bm.verts.new((bx + px * bw, by + py * bw, 0.0))
        p1l = bm.verts.new((bx + dx * reach * 0.35 - px * bw * 0.85, by + dy * reach * 0.35 - py * bw * 0.85, bh * 0.48))
        p1r = bm.verts.new((bx + dx * reach * 0.35 + px * bw * 0.85, by + dy * reach * 0.35 + py * bw * 0.85, bh * 0.48))
        p2l = bm.verts.new((bx + dx * reach * 0.72 - px * bw * 0.45, by + dy * reach * 0.72 - py * bw * 0.45, bh * 0.84))
        p2r = bm.verts.new((bx + dx * reach * 0.72 + px * bw * 0.45, by + dy * reach * 0.72 + py * bw * 0.45, bh * 0.84))
        tip = bm.verts.new((bx + dx * reach, by + dy * reach, bh * 0.78))
        bm.faces.new((p0l, p0r, p1r, p1l))
        bm.faces.new((p1l, p1r, p2r, p2l))
        bm.faces.new((p2l, p2r, tip))
    b._finish_bm(bm, "grass_blades", blade_mat, smooth=True, sharp_angle_deg=0.0)

    if item_id in ("lavender-clump", "sun-herb"):
        fl_leaf = b.foliage_mat("flower_heads", "leaf_lavender" if item_id == "lavender-clump" else "leaf_rapeseed", roughness=0.52)
        anchors = [((rng.uniform(-tx * 0.28, tx * 0.28), rng.uniform(-tz * 0.28, tz * 0.28), ty * 0.72), tx * 0.36) for _ in range(6)]
        b.foliage_card_cloud("flower_spikes", anchors, fl_leaf, cards_per_anchor=5, seed=seed + 9)


def build_vegetation_asset(col: bpy.types.Collection, item_id: str, size: tuple[float, float, float]) -> list[bpy.types.Object]:
    """Dispatch all 52 vegetation items: genuine Poly Haven CC0 photogrammetry trees/shrubs/grasses/flowers + bespoke curved palms/bamboo/aquatics."""
    ph_spec = VEG_POLYHAVEN_MAP.get(item_id)
    if ph_spec is not None:
        ph_id, yaw, aspect, ftint, fstr, mfaces, uni, pick_idx, fheight = ph_spec
        objs = import_polyhaven_asset(
            col,
            ph_id,
            size,
            max_total_faces=mfaces,
            yaw_deg=yaw,
            scale_aspect=aspect,
            uniform=uni,
            fit_height=fheight,
            pick_mesh_index=pick_idx,
            foliage_tint=ftint,
            foliage_tint_strength=fstr,
            name_prefix=item_id,
        )
        if objs:
            return objs

    b = HDSceneBuilder(col, f"veg_{item_id}")
    seed = _seed_for(item_id)
    tx, ty, tz = size
    crown_r = max(tx, tz) * 0.48

    if item_id in ("cedar-tree", "stylized-cedar", "pine", "aerial-pine", "lowpoly-pine", "metasequoia"):
        c_style = (
            "japanese_pine" if item_id in ("pine", "aerial-pine")
            else ("deodar" if item_id == "cedar-tree"
                  else ("spruce" if item_id == "lowpoly-pine" else "cedar"))
        )
        c_tint = (
            "#9c5a2c" if item_id == "metasequoia"
            else ("#2a5c32" if item_id == "cedar-tree"
                  else ("#3d7636" if item_id == "pine" else ("#2c6438" if item_id == "lowpoly-pine" else None)))
        )
        _build_conifer(b, ty, crown_r, seed, narrow=(item_id == "metasequoia"), style=c_style, leaf_tint=c_tint)
    elif item_id in ("cypress-tree", "juniper-tree"):
        _build_conifer(b, ty, crown_r, seed, narrow=True, leaf_tint="#2e5c34")
    elif item_id in ("coconut-palm", "palm-tree"):
        _build_palm_or_banana(b, ty, crown_r, seed, is_banana=False)
    elif item_id == "banana-plant":
        _build_palm_or_banana(b, ty, crown_r, seed, is_banana=True)
    elif item_id in ("bamboo", "bamboo-dense"):
        _build_bamboo(b, ty, crown_r, seed, dense=(item_id == "bamboo-dense"))
    elif item_id in ("willow", "weeping-willow"):
        bark = b.pbr_mat("bark", "bark_oak", roughness=0.88)
        leaf = b.foliage_mat("leaf", "leaf_willow", roughness=0.50)
        anchors = _branch_tree_skeleton(b, bark, ty, crown_r * 1.10, crown_r * 0.14, seed, bough_count=8, fork_height_ratio=0.36)
        # Multi-tier cascading weeping willow drapes descending gracefully from outer boughs toward ground!
        drape_anchors: list[tuple[tuple[float, float, float], float]] = []
        for pos, rad in anchors:
            drape_anchors.append((pos, rad * 1.10))
            drape_anchors.append(((pos[0] * 1.08, pos[1] * 1.08, max(ty * 0.28, pos[2] - ty * 0.22)), rad * 0.96))
            if item_id == "weeping-willow":
                drape_anchors.append(((pos[0] * 1.12, pos[1] * 1.12, max(ty * 0.16, pos[2] - ty * 0.42)), rad * 0.84))
        b.foliage_card_cloud("willow_drapes", drape_anchors, leaf, cards_per_anchor=6, seed=seed + 5, droop=0.72)
    elif item_id in ("shrub-long", "evergreen-hedge", "rose-hedge"):
        lp = "leaf_azalea" if item_id == "rose-hedge" else "leaf_dark_green"
        _build_shrub_or_hedge(b, size, seed, leaf_prefix=lp, formal_hedge=True)
    elif item_id == "boxwood-sphere":
        _build_shrub_or_hedge(b, size, seed, leaf_prefix="leaf_dark_green", sphere_topiary=True)
    elif item_id in ("photinia-red", "azalea-bush", "shrub-short", "aerial-bush-cluster"):
        lp = "leaf_maple_red" if item_id == "photinia-red" else ("leaf_azalea" if item_id == "azalea-bush" else "leaf_broadleaf")
        _build_shrub_or_hedge(b, size, seed, leaf_prefix=lp)
    elif item_id in ("wild-grass", "foxtail-grass", "lavender-clump", "sun-herb", "lotus-lily", "cattail-reed", "water-rush", "grass-tuft", "reed", "flowerbed"):
        _build_grass_or_aquatic(b, item_id, size, seed)
    else:
        # Hero broadleaf trees (camphor, ginkgo, cherry-blossom, plane, red-maple, jacaranda, birch, poplar, sycamore, banyan, osmanthus, aerial-*)
        bark_tex = "bark_birch" if item_id == "birch-tree" else "bark_oak"
        bark = b.pbr_mat("bark", bark_tex, roughness=0.86 if bark_tex == "bark_oak" else 0.72)
        leaf_map = {
            "ginkgo-tree": "leaf_ginkgo",
            "golden-ginkgo-stylized": "leaf_ginkgo",
            "cherry-blossom": "leaf_sakura",
            "pink-sakura-stylized": "leaf_sakura",
            "red-maple-autumn": "leaf_maple_red",
            "maple": "leaf_maple_red",
            "aerial-autumn-tree": "leaf_autumn_mix",
            "jacaranda-blue": "leaf_jacaranda",
            "camphor-tree": "leaf_dark_green",
            "banyan-tree": "leaf_dark_green",
            "osmanthus": "leaf_dark_green",
        }
        lp = leaf_map.get(item_id, "leaf_broadleaf")
        leaf = b.foliage_mat("leaf", lp, roughness=0.54)
        is_poplar = item_id == "poplar-tree"
        is_banyan = item_id == "banyan-tree"
        anchors = _branch_tree_skeleton(
            b,
            bark,
            ty,
            crown_r * (0.72 if is_poplar else 1.0),
            crown_r * (0.11 if item_id in ("birch-tree", "poplar-tree") else 0.16),
            seed,
            bough_count=8 if is_banyan else 6,
            banyan_roots=is_banyan,
            fork_height_ratio=0.28 if is_banyan else 0.36,
        )
        b.foliage_card_cloud("canopy", anchors, leaf, cards_per_anchor=6, seed=seed + 23)

    if item_id in ("willow", "weeping-willow"):
        return b.normalize((size[0] * 1.65, size[1], size[2] * 1.65), uniform=True)
    return b.normalize(size, uniform=False if item_id in ("shrub-long", "evergreen-hedge", "rose-hedge", "flowerbed") else True)


def _organic_soil_mound(
    b: HDSceneBuilder,
    name: str,
    rx: float,
    ry: float,
    height: float,
    soil_mat: bpy.types.Material,
    seed: int,
    *,
    ridges: int = 1,
) -> None:
    """Build a watertight closed 3D organic plowed earth mound / multi-ridge furrow (GUARANTEED +Z outward normals!)."""
    rng = random.Random(seed)
    bm = bmesh.new()
    nx, ny = 18, 14
    top_grid: list[list[Any]] = []
    bot_grid: list[list[Any]] = []
    for iy in range(ny + 1):
        v = iy / ny
        ny_c = v * 2.0 - 1.0
        trow, brow = [], []
        for ix in range(nx + 1):
            u = ix / nx
            nx_c = u * 2.0 - 1.0
            # Elliptical Shirley disk mapping so outer perimeter is a natural organic oval (ZERO square corners!)
            dx = nx_c * math.sqrt(max(0.0, 1.0 - 0.5 * ny_c * ny_c))
            dy = ny_c * math.sqrt(max(0.0, 1.0 - 0.5 * nx_c * nx_c))
            ang = math.atan2(dy, dx)
            edge_var = 0.90 + 0.09 * math.sin(ang * 3.0 + seed) + 0.05 * math.cos(ang * 5.0 - seed * 0.7)
            x = dx * rx * edge_var
            y = dy * ry * edge_var
            r_eff = math.sqrt(dx * dx + dy * dy)
            env = max(0.0, 1.0 - r_eff * r_eff) ** 0.65
            if ridges > 1:
                ridge_wave = 0.55 + 0.45 * math.cos(dy * ridges * math.pi)
                z = height * env * ridge_wave
            else:
                z = height * env
            if env > 0.04:
                clod = (
                    math.sin(x * 13.0 + seed) * math.cos(y * 11.0 - seed) * 0.10
                    + rng.uniform(-0.07, 0.07)
                ) * height * env
                z = max(0.012, z + clod)
            else:
                z = 0.010
            trow.append(bm.verts.new((x, y, z)))
            brow.append(bm.verts.new((x, y, 0.0)))
        top_grid.append(trow)
        bot_grid.append(brow)

    # Top sculpted earth surface (+Z) & flat underside (-Z)
    for iy in range(ny):
        for ix in range(nx):
            bm.faces.new((top_grid[iy][ix], top_grid[iy][ix + 1], top_grid[iy + 1][ix + 1], top_grid[iy + 1][ix]))
            bm.faces.new((bot_grid[iy][ix], bot_grid[iy + 1][ix], bot_grid[iy + 1][ix + 1], bot_grid[iy][ix + 1]))
    # Stitch all 4 perimeter skirts so mesh is 100% closed manifold (recalc_face_normals ALWAYS faces outward +Z!)
    for ix in range(nx):
        bm.faces.new((bot_grid[0][ix], bot_grid[0][ix + 1], top_grid[0][ix + 1], top_grid[0][ix]))
        bm.faces.new((top_grid[ny][ix], top_grid[ny][ix + 1], bot_grid[ny][ix + 1], bot_grid[ny][ix]))
    for iy in range(ny):
        bm.faces.new((top_grid[iy][0], top_grid[iy + 1][0], bot_grid[iy + 1][0], bot_grid[iy][0]))
        bm.faces.new((bot_grid[iy][nx], bot_grid[iy + 1][nx], top_grid[iy + 1][nx], top_grid[iy][nx]))

    b._finish_bm(bm, name, soil_mat, smooth=True, sharp_angle_deg=0.0)


def _sculpted_leaf_sheet(
    bm: bmesh.types.BMesh,
    base: tuple[float, float, float],
    angle: float,
    pitch_start: float,
    pitch_end: float,
    length: float,
    width: float,
    cup_depth: float,
    ruffle_amp: float,
    ruffle_freq: float,
    phase: float,
    nu: int = 8,
    nv: int = 7,
) -> None:
    """Append a thick-looking cupped, midribbed, ruffled botanical leaf blade to `bm`."""
    ca, sa = math.cos(angle), math.sin(angle)
    px, py = -sa, ca
    bx, by, bz = base
    rows_v = []
    # Integrate leaf spine curve from base outward/upward
    spine_r = [0.0]
    spine_z = [0.0]
    for iv in range(1, nv + 1):
        t = (iv - 0.5) / nv
        pitch = pitch_start + (pitch_end - pitch_start) * (t ** 1.15)
        ds = length / nv
        spine_r.append(spine_r[-1] + math.cos(pitch) * ds)
        spine_z.append(spine_z[-1] + math.sin(pitch) * ds)

    for iv in range(nv + 1):
        v = iv / nv
        # Broad obovate leaf silhouette (wider toward upper 2/3, rounded tip)
        w_half = width * 0.5 * (0.18 + 0.88 * math.sin((v ** 0.78) * math.pi * 0.94))
        rc = spine_r[iv]
        zc = spine_z[iv]
        # Tangent normal along spine for cupping perpendicular to blade
        t_p = pitch_start + (pitch_end - pitch_start) * (v ** 1.15)
        nr = -math.sin(t_p)
        nz = math.cos(t_p)
        row_v = []
        for iu in range(nu + 1):
            u = (iu / nu) * 2.0 - 1.0  # -1..+1 across leaf width
            # Deep inward cupping + central raised midrib keel + ruffled wavy leaf margin
            cup = -(u * u) * cup_depth * math.sin(max(0.05, v) * math.pi * 0.92)
            midrib = math.exp(-((u * 4.5) ** 2)) * 0.018 * (1.0 - v * 0.72)
            edge_factor = (abs(u) ** 1.4) * (v ** 1.35)
            ruf = (
                math.sin(u * ruffle_freq + phase) * 0.7
                + math.cos(v * 7.5 + phase * 1.3) * 0.3
            ) * ruffle_amp * edge_factor
            d_perp = cup - midrib + ruf
            wx = bx + ca * (rc + nr * d_perp) + px * (u * w_half)
            wy = by + sa * (rc + nr * d_perp) + py * (u * w_half)
            wz = bz + zc + nz * d_perp
            row_v.append(bm.verts.new((wx, wy, wz)))
        rows_v.append(row_v)
    for iv in range(nv):
        for iu in range(nu):
            bm.faces.new((rows_v[iv][iu], rows_v[iv][iu + 1], rows_v[iv + 1][iu + 1], rows_v[iv + 1][iu]))


# ---------------------------------------------------------------------------
# ALL 19 `crops-kit` Bespoke Botanical Builders (ZERO Minecraft trees / hockey pucks!)
# ---------------------------------------------------------------------------
def build_crop_asset(col: bpy.types.Collection, item_id: str, size: tuple[float, float, float]) -> list[bpy.types.Object]:
    b = HDSceneBuilder(col, f"crop_{item_id}")
    seed = _seed_for(item_id)
    rng = random.Random(seed)

    soil_mat = b.pbr_mat("soil", "ph_farm_furrows", tint="#7a5b40", metallic=0.0, roughness=0.88, normal_strength=1.35, uv_scale=1.6)
    stem_mat = b.pbr_mat("stem", "bark_bamboo", tint="#4b7b30", metallic=0.0, roughness=0.58)
    wood_mat = b.pbr_mat("wood", "wood_cedar", metallic=0.0, roughness=0.78)
    bamboo_mat = b.pbr_mat("bamboo", "bark_bamboo", tint="#9c8a54", metallic=0.0, roughness=0.62)
    leaf_mat = b.foliage_mat("leaf", "leaf_crop_green", roughness=0.52)

    if item_id == "cabbage":
        # Plump multi-layered botanical green cabbage head with overlapping cupped veined leaves on organic earth mound!
        m_heart = b.pbr_mat("heart", "detail_leaf_vein", tint="#b6dc74", metallic=0.0, roughness=0.40, normal_strength=1.1, uv_scale=2.2)
        m_mid = b.pbr_mat("mid_leaf", "detail_leaf_vein", tint="#6ab544", metallic=0.0, roughness=0.44, normal_strength=1.25, uv_scale=2.0)
        m_outer = b.pbr_mat("outer_leaf", "detail_leaf_vein", tint="#2f782b", metallic=0.0, roughness=0.48, normal_strength=1.35, uv_scale=1.8)
        m_rib = b.pbr_mat("midrib", "detail_leaf_vein", tint="#d8ecc0", metallic=0.0, roughness=0.46, normal_strength=0.6)

        _organic_soil_mound(b, "soil_mound", 0.56, 0.54, 0.085, soil_mat, seed)

        # Plump sculpted central cabbage bulb (wrapped tightly by 3 concentric hugging leaf shells)
        b.sphere("core_bulb", (0.0, 0.0, 0.25), (0.15, 0.15, 0.145), m_heart, segs=22, rings=14)
        # Layer 1: tight inner overlapping cupped leaves wrapping closely over the dome
        bm_in = bmesh.new()
        for i in range(5):
            a = (2.0 * math.pi * i) / 5.0 + 0.15
            _sculpted_leaf_sheet(
                bm_in, (math.cos(a) * 0.04, math.sin(a) * 0.04, 0.10), a,
                pitch_start=1.32, pitch_end=2.28, length=0.33, width=0.30,
                cup_depth=0.085, ruffle_amp=0.012, ruffle_freq=7.0, phase=i * 1.4,
            )
        b._finish_bm(bm_in, "cabbage_inner", m_heart, smooth=True, sharp_angle_deg=0.0)

        # Layer 2: full cupped globe wrapper leaves
        bm_mid = bmesh.new()
        for i in range(6):
            a = (2.0 * math.pi * i) / 6.0 + 0.55
            _sculpted_leaf_sheet(
                bm_mid, (math.cos(a) * 0.07, math.sin(a) * 0.07, 0.09), a,
                pitch_start=1.10, pitch_end=1.92, length=0.42, width=0.38,
                cup_depth=0.095, ruffle_amp=0.022, ruffle_freq=8.5, phase=i * 1.9 + 0.8,
            )
        b._finish_bm(bm_mid, "cabbage_mid", m_mid, smooth=True, sharp_angle_deg=0.0)

        # Layer 3: outer broad slightly splayed wrapper leaves + crisp pale midribs
        bm_out = bmesh.new()
        for i in range(7):
            a = (2.0 * math.pi * i) / 7.0 + 0.28
            _sculpted_leaf_sheet(
                bm_out, (math.cos(a) * 0.10, math.sin(a) * 0.10, 0.075), a,
                pitch_start=0.68, pitch_end=1.18, length=0.46, width=0.40,
                cup_depth=0.075, ruffle_amp=0.030, ruffle_freq=9.0, phase=i * 2.1,
            )
            # Prominent pale cabbage midrib stem along back of outer leaves
            r_pts = [
                (math.cos(a) * 0.10, math.sin(a) * 0.10, 0.08),
                (math.cos(a) * 0.26, math.sin(a) * 0.26, 0.20),
                (math.cos(a) * 0.36, math.sin(a) * 0.36, 0.34),
            ]
            b.tube_path(f"rib_{i}", r_pts, [0.016, 0.011, 0.004], m_rib, segs=6)
        b._finish_bm(bm_out, "cabbage_outer", m_outer, smooth=True, sharp_angle_deg=0.0)
        return b.normalize(size, uniform=True)

    if item_id == "crop-lettuce":
        # Crisp upright airy romaine/loose-leaf ruffled lettuce rosette on organic soil mound!
        m_heart = b.pbr_mat("l_heart", "detail_leaf_vein", tint="#a6e25d", metallic=0.0, roughness=0.38, normal_strength=1.1, uv_scale=2.4)
        m_mid = b.pbr_mat("l_mid", "detail_leaf_vein", tint="#5ec43c", metallic=0.0, roughness=0.42, normal_strength=1.25, uv_scale=2.2)
        m_outer = b.pbr_mat("l_outer", "detail_leaf_vein", tint="#389428", metallic=0.0, roughness=0.46, normal_strength=1.3, uv_scale=2.0)

        _organic_soil_mound(b, "soil_mound", 0.48, 0.46, 0.075, soil_mat, seed)
        # 3 ascending whorls of crisp deeply ruffled elongated lettuce leaves (upright crown, NOT flat puck!)
        for tier_i, (cnt, r0, p0, p1, ln, wd, ruf, mat_l) in enumerate((
            (5, 0.025, 1.38, 1.48, 0.34, 0.16, 0.026, m_heart),
            (7, 0.055, 1.08, 1.15, 0.42, 0.23, 0.038, m_mid),
            (9, 0.085, 0.76, 0.62, 0.45, 0.26, 0.044, m_outer),
        )):
            bm_t = bmesh.new()
            for i in range(cnt):
                a = (2.0 * math.pi * i) / cnt + tier_i * 0.48
                _sculpted_leaf_sheet(
                    bm_t, (math.cos(a) * r0, math.sin(a) * r0, 0.065), a,
                    pitch_start=p0, pitch_end=p1, length=ln, width=wd,
                    cup_depth=0.048, ruffle_amp=ruf, ruffle_freq=13.5, phase=i * 1.7 + tier_i * 2.1,
                    nu=10, nv=8,
                )
            b._finish_bm(bm_t, f"lettuce_tier_{tier_i}", mat_l, smooth=True, sharp_angle_deg=0.0)
        return b.normalize(size, uniform=True)

    if item_id in ("wheat", "crop-rice"):
        is_wheat = item_id == "wheat"
        stalk_m = b.pbr_mat("stalk", "bark_bamboo", tint="#b89844" if is_wheat else "#4b7c2e", metallic=0.0, roughness=0.64)
        ear_m = b.pbr_mat("ear", "ph_caban_neutral", tint="#deb64c" if is_wheat else "#d6b446", metallic=0.0, roughness=0.74, normal_strength=1.2)
        leaf_blade_m = b.pbr_mat("wleaf", "detail_leaf_vein", tint="#a89042" if is_wheat else "#3e742a", metallic=0.0, roughness=0.56)
        _organic_soil_mound(b, "soil_mound", 0.36, 0.34, 0.065, soil_mat, seed)
        bm_blades = bmesh.new()
        bm_grains = bmesh.new()
        n_st = 34 if is_wheat else 30
        for i in range(n_st):
            a = (2.0 * math.pi * i) / n_st + rng.uniform(-0.18, 0.18)
            d = rng.uniform(0.02, 0.24)
            sx, sy = math.cos(a) * d, math.sin(a) * d
            dx, dy = math.cos(a), math.sin(a)
            px, py = -dy, dx
            h = rng.uniform(0.68, 1.04)
            droop_r = rng.uniform(0.16, 0.34)
            p0 = (sx, sy, 0.04)
            p1 = (sx + dx * droop_r * 0.38, sy + dy * droop_r * 0.38, h * 0.54)
            p2 = (sx + dx * droop_r * 0.85, sy + dy * droop_r * 0.85, h * 0.88)
            p3 = (sx + dx * droop_r * 1.28, sy + dy * droop_r * 1.28, h * (0.82 if is_wheat else 0.68))
            b.tube_path(f"stalk_{i}", [p0, p1, p2, p3], [0.0085, 0.0065, 0.0055, 0.0040], stalk_m, segs=5)
            if i % 2 == 0:
                la = a + rng.uniform(-0.6, 0.6)
                p_bl = tuple(Vector(p0).lerp(Vector(p1), 0.72))
                _sculpted_leaf_sheet(bm_blades, p_bl, la, pitch_start=1.05, pitch_end=-0.25, length=0.34, width=0.026, cup_depth=0.006, ruffle_amp=0.005, ruffle_freq=4.0, phase=i, nu=3, nv=5)
            v_start, v_end = Vector(p2), Vector(p3)
            for ki in range(6):
                kt = ki / 5.0
                kc = v_start.lerp(v_end, kt) + Vector((0.0, 0.0, math.sin(kt * math.pi) * 0.012))
                k_rad = (0.015 if is_wheat else 0.013) * math.sin(max(0.18, min(0.92, kt)) * math.pi)
                for side in (-1.0, 1.0):
                    kp = kc + Vector((px * side * k_rad * 0.45, py * side * k_rad * 0.45, 0.0))
                    tmp = bmesh.new()
                    bmesh.ops.create_icosphere(tmp, subdivisions=1, radius=1.0)
                    bmesh.ops.transform(tmp, matrix=Matrix.Translation(kp) @ Matrix.Diagonal((k_rad * 0.9, k_rad * 1.45, k_rad * 0.9, 1.0)), verts=tmp.verts)
                    vm = [bm_grains.verts.new(v.co) for v in tmp.verts]
                    for f in tmp.faces:
                        bm_grains.faces.new([vm[v.index] for v in f.verts])
                    tmp.free()
        b._finish_bm(bm_blades, "grain_blades", leaf_blade_m, smooth=True, sharp_angle_deg=0.0)
        b._finish_bm(bm_grains, "grain_ears", ear_m, smooth=True, sharp_angle_deg=0.0)
        return b.normalize(size, uniform=True)

    if item_id == "sunflower":
        petal_m = b.pbr_mat("petal", "detail_fabric", tint="#f6bd16", metallic=0.0, roughness=0.45)
        disc_m = b.pbr_mat("disc", "soil_mulch", tint="#422612", metallic=0.0, roughness=0.88, normal_strength=1.4)
        _organic_soil_mound(b, "soil_mound", 0.30, 0.28, 0.065, soil_mat, seed)
        b.tube_path("stem", [(0.0, 0.0, 0.04), (0.03, 0.0, 0.85), (0.0, -0.05, 1.55)], [0.036, 0.028, 0.020], stem_mat, segs=10)
        for li, lz in enumerate((0.42, 0.72, 1.02, 1.24)):
            la = li * 1.85 + 0.3
            b.sphere(f"leaf_{li}", (math.cos(la) * 0.16, math.sin(la) * 0.16, lz), (0.16, 0.12, 0.02), stem_mat, segs=10, rings=6, rot=(0.35, 0.0, la))
        head_c = (0.0, -0.08, 1.58)
        b.cyl("disc", head_c, 0.17, 0.14, 0.06, disc_m, segs=24, rot=(1.22, 0.0, 0.0))
        m_head = Matrix.Translation(head_c) @ Euler((1.22, 0.0, 0.0), "XYZ").to_matrix().to_4x4()
        bm_pet = bmesh.new()
        for pi in range(22):
            pa = (2.0 * math.pi * pi) / 22.0
            tmp = bmesh.new()
            bmesh.ops.create_uvsphere(tmp, u_segments=8, v_segments=5, radius=1.0)
            m_loc = (
                m_head
                @ Euler((0.0, 0.0, pa), "XYZ").to_matrix().to_4x4()
                @ Matrix.Translation((0.18, 0.0, 0.0))
                @ Matrix.Diagonal((0.10, 0.036, 0.014, 1.0))
            )
            bmesh.ops.transform(tmp, matrix=m_loc, verts=tmp.verts)
            vm = [bm_pet.verts.new(v.co) for v in tmp.verts]
            for f in tmp.faces:
                bm_pet.faces.new([vm[v.index] for v in f.verts])
            tmp.free()
        b._finish_bm(bm_pet, "petals", petal_m, smooth=True, sharp_angle_deg=0.0)
        return b.normalize(size, uniform=True)

    if item_id == "tomato":
        # Distinct 4-pole crossed bamboo A-frame trellis over twin plowed soil ridges + climbing vines + red tomato clusters!
        tom_red = b.pbr_mat("tom_r", "detail_painted", tint="#d92626", metallic=0.0, roughness=0.18, coat=0.65)
        tom_org = b.pbr_mat("tom_o", "detail_painted", tint="#ea580c", metallic=0.0, roughness=0.24, coat=0.50)
        _organic_soil_mound(b, "plowed_ridges", 0.78, 0.62, 0.13, soil_mat, seed, ridges=2)
        # 4 leaned bamboo poles meeting in an A-frame ridge + 2 horizontal tie-bars
        for sx in (-0.52, 0.52):
            b.tube_path(f"pole_f_{sx:+.2f}", [(sx, -0.34, 0.06), (sx * 0.85, -0.02, 1.38)], [0.024, 0.018], bamboo_mat, segs=8)
            b.tube_path(f"pole_b_{sx:+.2f}", [(sx, 0.34, 0.06), (sx * 0.85, 0.02, 1.38)], [0.024, 0.018], bamboo_mat, segs=8)
        b.tube_path("ridge_bar", [(-0.56, 0.0, 1.32), (0.56, 0.0, 1.32)], [0.018, 0.018], bamboo_mat, segs=8)
        for tz, ty_o in ((0.55, 0.22), (0.94, 0.12)):
            for sy in (-ty_o, ty_o):
                b.tube_path(f"tie_{tz:.2f}_{sy:+.2f}", [(-0.54, sy, tz), (0.54, sy, tz)], [0.013, 0.013], bamboo_mat, segs=6)
        anchors = []
        vine_list = []
        for pi, (px, py) in enumerate(((-0.36, -0.22), (0.0, -0.22), (0.36, -0.22), (-0.28, 0.22), (0.28, 0.22))):
            vine_pts = [
                (px, py, 0.02),
                (px + rng.uniform(-0.06, 0.06), py * 0.65, 0.56),
                (px * 0.88, py * 0.25, 1.05),
                (px * 0.80, 0.0, 1.32),
            ]
            b.tube_path(f"vine_{pi}", vine_pts, [0.018, 0.014, 0.011, 0.007], stem_mat, segs=6)
            vine_list.append(vine_pts)
            anchors.append((vine_pts[1], 0.26))
            anchors.append((vine_pts[2], 0.28))
            anchors.append((vine_pts[3], 0.24))
        b.foliage_card_cloud("tom_leaves", anchors, leaf_mat, cards_per_anchor=4, seed=seed)
        # Hanging vine-ripened tomato clusters with green pedicel stems attached directly to the climbing vines!
        for fi in range(16):
            vpts = vine_list[fi % len(vine_list)]
            seg_i = (fi // len(vine_list)) % 2
            u = rng.uniform(0.25, 0.88)
            p_att = Vector(vpts[seg_i]).lerp(Vector(vpts[seg_i + 1]), u)
            out_y = -0.075 if vpts[0][1] < 0 else 0.075
            fx = p_att.x + rng.uniform(-0.05, 0.05)
            fy = p_att.y + out_y
            fz = p_att.z - 0.065
            rad = rng.uniform(0.044, 0.062)
            fmat = tom_red if fi % 4 != 0 else tom_org
            b.tube_path(f"tped_{fi}", [tuple(p_att), (fx, fy, fz + rad * 0.72)], 0.007, stem_mat, segs=5)
            b.sphere(f"tom_{fi}", (fx, fy, fz), (rad, rad, rad * 0.88), fmat, segs=14, rings=10)
            b.cyl(f"calyx_{fi}", (fx, fy, fz + rad * 0.80), 0.012, 0.022, 0.018, stem_mat, segs=6)
        return b.normalize(size, uniform=True)

    if item_id == "crop-chili":
        # Natural plowed earth ridge with 3 branching bushy pepper plants & hanging curved red/green chili pods!
        red_ch = b.pbr_mat("ch_r", "detail_painted", tint="#dc2626", metallic=0.0, roughness=0.20, coat=0.60)
        grn_ch = b.pbr_mat("ch_g", "detail_painted", tint="#2f9e34", metallic=0.0, roughness=0.24, coat=0.45)
        _organic_soil_mound(b, "chili_ridge", 0.82, 0.46, 0.14, soil_mat, seed, ridges=1)
        anchors = []
        pod_idx = 0
        for px in (-0.42, 0.0, 0.42):
            b.tube_path(f"trunk_{px:+.2f}", [(px, 0.0, 0.02), (px, 0.0, 0.34)], [0.020, 0.015], stem_mat, segs=7)
            for bi in range(4):
                a = (2.0 * math.pi * bi) / 4.0 + px * 1.4
                p_base = Vector((px, 0.0, 0.30))
                tip = (px + math.cos(a) * 0.22, math.sin(a) * 0.22, rng.uniform(0.56, 0.78))
                b.tube_path(f"br_{px:+.2f}_{bi}", [tuple(p_base), tip], [0.012, 0.006], stem_mat, segs=6)
                anchors.append((tip, 0.24))
                # 2 curved tapered chili peppers hanging directly from each branch
                for ci in range(2):
                    u = 0.45 + ci * 0.38
                    p_att = p_base.lerp(Vector(tip), u)
                    ca = a + ci * 0.65
                    p_pts = [
                        tuple(p_att),
                        (p_att.x + math.cos(ca) * 0.025, p_att.y + math.sin(ca) * 0.025, p_att.z - 0.055),
                        (p_att.x + math.cos(ca) * 0.055, p_att.y + math.sin(ca) * 0.055, p_att.z - 0.105),
                    ]
                    b.tube_path(f"chili_{pod_idx}", p_pts, [0.018, 0.014, 0.003], red_ch if pod_idx % 3 != 0 else grn_ch, segs=8)
                    pod_idx += 1
        b.foliage_card_cloud("chili_leaves", anchors, leaf_mat, cards_per_anchor=4, seed=seed + 11)
        return b.normalize(size, uniform=True)

    if item_id == "crop-eggplant":
        # Mulched dark agricultural ridge + sturdy branching aubergine bushes + broad leaves + glossy teardrop eggplants!
        egg_m = b.pbr_mat("egg", "detail_painted", tint="#3d125e", metallic=0.0, roughness=0.14, coat=0.78)
        blos_m = b.pbr_mat("eblos", "detail_fabric", tint="#a855f7", metallic=0.0, roughness=0.48)
        broad_leaf = b.pbr_mat("el_leaf", "detail_leaf_vein", tint="#306b2c", metallic=0.0, roughness=0.54, normal_strength=1.2)
        _organic_soil_mound(b, "egg_ridge", 0.78, 0.56, 0.14, soil_mat, seed, ridges=1)
        anchors = []
        eg_idx = 0
        bm_bl = bmesh.new()
        for px in (-0.32, 0.32):
            b.tube_path(f"stem_{px:+.2f}", [(px, 0.0, 0.02), (px, 0.0, 0.42)], [0.026, 0.018], stem_mat, segs=8)
            for bi in range(4):
                a = (2.0 * math.pi * bi) / 4.0 + (0.4 if px > 0 else 0.0)
                p_base = Vector((px, 0.0, 0.38))
                tip = (px + math.cos(a) * 0.26, math.sin(a) * 0.26, rng.uniform(0.62, 0.84))
                b.tube_path(f"br_{px:+.2f}_{bi}", [tuple(p_base), tip], [0.015, 0.008], stem_mat, segs=6)
                anchors.append((tip, 0.26))
                p_lf = p_base.lerp(Vector(tip), 0.52)
                _sculpted_leaf_sheet(
                    bm_bl, tuple(p_lf), a,
                    pitch_start=0.55, pitch_end=-0.10, length=0.28, width=0.20,
                    cup_depth=0.03, ruffle_amp=0.016, ruffle_freq=6.0, phase=bi * 1.5, nu=6, nv=5,
                )
                # Teardrop lathed glossy purple eggplant hanging from branch via green pedicel stem
                p_eg = p_base.lerp(Vector(tip), 0.68)
                ex, ey = p_eg.x, p_eg.y
                ez = p_eg.z - 0.25
                b.tube_path(f"estem_{eg_idx}", [tuple(p_eg), (ex, ey, ez + 0.21)], 0.009, stem_mat, segs=5)
                b.lathe(
                    f"eggplant_{eg_idx}",
                    [(0.004, 0.0), (0.044, 0.03), (0.056, 0.08), (0.048, 0.14), (0.032, 0.19), (0.016, 0.22)],
                    (ex, ey, ez), egg_m, segs=16,
                )
                b.cyl(f"ecap_{eg_idx}", (ex, ey, ez + 0.22), 0.012, 0.028, 0.036, stem_mat, segs=8)
                if bi % 2 == 0:
                    b.sphere(f"blos_{eg_idx}", (tip[0], tip[1], tip[2] + 0.01), (0.028, 0.028, 0.016), blos_m, segs=8, rings=5)
                eg_idx += 1
        b._finish_bm(bm_bl, "egg_broad_leaves", broad_leaf, smooth=True, sharp_angle_deg=0.0)
        b.foliage_card_cloud("egg_foliage", anchors, leaf_mat, cards_per_anchor=4, seed=seed + 5)
        return b.normalize(size, uniform=True)

    if item_id in ("crop-corn", "crop-sugarcane"):
        is_corn = item_id == "crop-corn"
        cane_m = b.pbr_mat("cane", "bark_bamboo", tint="#4e8a32" if is_corn else "#6e5a7c", metallic=0.0, roughness=0.45)
        cob_m = b.pbr_mat("cob", "detail_fur", tint="#f2c43d", metallic=0.0, roughness=0.45, normal_strength=1.2)
        _organic_soil_mound(b, "soil_mound", 0.44 if is_corn else 0.52, 0.44 if is_corn else 0.52, 0.08, soil_mat, seed)
        n_stalks = 4 if is_corn else 7
        for si in range(n_stalks):
            a = (2.0 * math.pi * si) / n_stalks
            r = 0.14 if is_corn else 0.22
            sx, sy = math.cos(a) * r, math.sin(a) * r
            sh = (1.75 if is_corn else 2.25) * rng.uniform(0.86, 1.0)
            b.tube_path(f"stalk_{si}", [(sx, sy, 0.02), (sx * 1.15, sy * 1.15, sh)], [0.028, 0.015], cane_m, segs=8)
            for li in range(6):
                lf_f = 0.25 + li * 0.12
                lz = sh * lf_f
                bx_s = sx * (1.0 + 0.15 * lf_f)
                by_s = sy * (1.0 + 0.15 * lf_f)
                la = a + li * 1.9
                b.sphere(f"ribbon_{si}_{li}", (bx_s + math.cos(la) * 0.18, by_s + math.sin(la) * 0.18, lz), (0.24, 0.048, 0.014), stem_mat, segs=8, rings=5, rot=(0.0, 0.42, la))
            if is_corn:
                for ci in range(2):
                    cf = 0.48 + ci * 0.14
                    ca = a + ci * 2.4 + 0.5
                    b.cyl(f"cob_{si}_{ci}", (sx * (1.0 + 0.15 * cf) + math.cos(ca) * 0.06, sy * (1.0 + 0.15 * cf) + math.sin(ca) * 0.06, sh * cf), 0.030, 0.040, 0.22, cob_m, segs=12, rot=(0.45, 0.0, ca))
        return b.normalize(size, uniform=True)

    if item_id == "crop-watermelon":
        melon_mat = b.pbr_mat("melon", "watermelon_rind", roughness=0.34, metallic=0.0, coat=0.35)
        _organic_soil_mound(b, "soil_bed", 0.84, 0.78, 0.11, soil_mat, seed)
        anchors = []
        for vi in range(5):
            a = vi * 1.25 + 0.2
            pts = [(0.0, 0.0, 0.11), (math.cos(a) * 0.34, math.sin(a) * 0.34, 0.11), (math.cos(a + 0.2) * 0.62, math.sin(a + 0.2) * 0.62, 0.08)]
            b.tube_path(f"vine_{vi}", pts, [0.016, 0.013, 0.008], stem_mat, segs=6)
            anchors.append((pts[1], 0.24))
            anchors.append((pts[2], 0.22))
        b.foliage_card_cloud("vine_leaves", anchors, leaf_mat, cards_per_anchor=4, seed=seed, flat_bias=0.75)
        for mi, (mx, my, mr, rotz) in enumerate(((-0.22, -0.14, 0.18, 0.4), (0.24, -0.06, 0.16, -0.6), (0.02, 0.26, 0.15, 1.1))):
            b.sphere(f"melon_{mi}", (mx, my, 0.09 + mr * 0.82), (mr * 1.28, mr * 0.96, mr * 0.94), melon_mat, segs=24, rings=16, rot=(0.0, 0.0, rotz))
        return b.normalize(size, uniform=True)

    if item_id == "crop-strawberry":
        steel = b.pbr_mat("steel", "detail_galv", tint="#cfd6df", roughness=0.36, metallic=0.85)
        berry_m = b.pbr_mat("berry", "detail_painted", tint="#d91e2a", metallic=0.0, roughness=0.28, coat=0.45)
        b.box("trough", (0.0, 0.0, 0.42), (1.50, 0.42, 0.16), steel, bevel=0.015)
        b.box("substrate", (0.0, 0.0, 0.48), (1.42, 0.36, 0.06), soil_mat, bevel=0.008)
        for lx in (-0.64, 0.0, 0.64):
            for ly in (-0.18, 0.18):
                b.cyl(f"leg_{lx:.1f}_{ly:.1f}", (lx, ly, 0.20), 0.022, 0.022, 0.40, steel, segs=8)
        anchors = [((-0.56 + 0.28 * i, 0.0, 0.58), 0.22) for i in range(5)]
        b.foliage_card_cloud("leaves", anchors, leaf_mat, cards_per_anchor=5, seed=seed, flat_bias=0.45)
        for bi in range(12):
            bx = -0.60 + bi * 0.11
            by = 0.22 if bi % 2 == 0 else -0.22
            b.cyl(f"berry_{bi}", (bx, by, 0.48), 0.024, 0.008, 0.048, berry_m, segs=10)
        return b.normalize(size, uniform=True)

    if item_id == "crop-grape-trellis":
        grape_m = b.pbr_mat("grape", "detail_painted", tint="#4c1d6e", metallic=0.0, roughness=0.26, coat=0.5)
        bark = b.pbr_mat("bark", "bark_oak", metallic=0.0, roughness=0.88)
        for px in (-0.95, 0.95):
            for py in (-0.65, 0.65):
                b.box(f"post_{px:.1f}_{py:.1f}", (px, py, 0.95), (0.09, 0.09, 1.90), wood_mat, bevel=0.01)
        for py in (-0.65, 0.65):
            b.box(f"beam_{py:.1f}", (0.0, py, 1.88), (2.10, 0.08, 0.10), wood_mat, bevel=0.01)
        for rx in (-0.80, -0.40, 0.0, 0.40, 0.80):
            b.box(f"rafter_{rx:.1f}", (rx, 0.0, 1.93), (0.06, 1.50, 0.07), wood_mat, bevel=0.006)
        b.tube_path("vine_trunk", [(-0.88, -0.58, 0.0), (-0.82, -0.52, 1.2), (-0.4, 0.0, 1.94), (0.6, 0.1, 1.96)], [0.045, 0.032, 0.024, 0.016], bark, segs=8)
        for vy in (-0.25, 0.25):
            b.tube_path(f"vcane_{vy:+.2f}", [(-0.82, vy, 1.94), (0.82, vy, 1.94)], 0.018, bark, segs=6)
        anchors = [((-0.7 + 0.35 * i, -0.35 + 0.35 * j, 2.02), 0.36) for i in range(5) for j in range(3)]
        b.foliage_card_cloud("canopy", anchors, leaf_mat, cards_per_anchor=3, seed=seed, flat_bias=0.75)
        for gi in range(8):
            gx = -0.65 + (gi % 4) * 0.42
            gy = -0.25 if gi < 4 else 0.25
            b.tube_path(f"gstem_{gi}", [(gx, gy, 1.94), (gx, gy, 1.70)], [0.012, 0.008], stem_mat, segs=6)
            for bi in range(5):
                b.sphere(f"grape_{gi}_{bi}", (gx + rng.uniform(-0.022, 0.022), gy + rng.uniform(-0.022, 0.022), 1.84 - bi * 0.030), (0.038, 0.038, 0.040), grape_m, segs=8, rings=6)
        return b.normalize(size, uniform=True)

    if item_id == "crop-apple-tree":
        objs = import_polyhaven_asset(col, "tree_small_02", size, max_total_faces=16000, yaw_deg=35.0, uniform=True, name_prefix="crop_apple_tree")
        if objs:
            apple_m = b.pbr_mat("apple", "detail_painted", tint="#c81e24", metallic=0.0, roughness=0.22, coat=0.60)
            zs = [v.co.z for o in objs for v in o.data.vertices]
            xs = [v.co.x for o in objs for v in o.data.vertices]
            ys = [v.co.y for o in objs for v in o.data.vertices]
            h_t = max(zs) if zs else size[1]
            r_x = max(abs(min(xs)), abs(max(xs))) * 0.55 if xs else size[0] * 0.3
            r_y = max(abs(min(ys)), abs(max(ys))) * 0.55 if ys else size[2] * 0.3
            for ai in range(18):
                ang = ai * 2.39996
                rad = 0.35 + 0.60 * ((ai % 5) / 4.0)
                ap_r = max(0.04, h_t * 0.024)
                b.sphere(f"apple_{ai}", (math.cos(ang) * r_x * rad, math.sin(ang) * r_y * rad, h_t * (0.50 + 0.34 * ((ai * 7) % 11) / 10.0)), (ap_r, ap_r, ap_r * 0.94), apple_m, segs=10, rings=7)
            return objs + b.objs
        bark = b.pbr_mat("bark", "ph_bark_brown_02", metallic=0.0, roughness=0.88)
        apple_m = b.pbr_mat("apple", "detail_painted", tint="#cf232b", metallic=0.0, roughness=0.24, coat=0.5)
        anchors = _branch_tree_skeleton(b, bark, 2.35, 0.85, 0.11, seed, bough_count=6, fork_height_ratio=0.34)
        b.foliage_card_cloud("canopy", anchors, leaf_mat, cards_per_anchor=6, seed=seed + 7)
        for ai, (apos, ar) in enumerate(anchors):
            for k in range(2):
                a = ai * 1.7 + k * 2.9
                b.sphere(f"apple_{ai}_{k}", (apos[0] + math.cos(a) * ar * 0.55, apos[1] + math.sin(a) * ar * 0.55, apos[2] - ar * 0.15), (0.055, 0.055, 0.052), apple_m, segs=10, rings=8)
        return b.normalize(size, uniform=True)

    if item_id == "crop-tea-bush":
        # Two parallel undulating contoured hillside terraced tea rows on organic sloped red-brown soil (ZERO boxy planter!)
        red_soil = b.pbr_mat("tea_soil", "ph_brown_mud_03", tint="#926a48", metallic=0.0, roughness=0.88, normal_strength=1.35, uv_scale=1.6)
        bark = b.pbr_mat("tea_bark", "bark_oak", metallic=0.0, roughness=0.88)
        tea_deep = b.foliage_mat("tea_deep", "leaf_dark_green", roughness=0.48)
        tea_buds = b.foliage_mat("tea_buds", "leaf_crop_green", tint="#92e354", roughness=0.44)
        _organic_soil_mound(b, "tea_terrace", 1.10, 0.84, 0.22, red_soil, seed, ridges=2)
        deep_anchors = []
        bud_anchors = []
        for row_i, (ry, z_step) in enumerate(((-0.34, 0.0), (0.34, 0.14))):
            for si in range(6):
                sx = -0.78 + si * 0.31
                curve_y = ry + math.sin(sx * 2.2) * 0.08
                base_z = 0.10 + z_step
                # Gnarled woody tea bush stems rooted solidly into sloped terraced soil
                b.tube_path(f"tstem_{row_i}_{si}", [(sx, curve_y, 0.01), (sx + 0.03, curve_y, base_z + 0.30)], [0.024, 0.014], bark, segs=6)
                for dy in (-0.12, 0.12):
                    deep_anchors.append(((sx, curve_y + dy, base_z + 0.36), 0.26))
                bud_anchors.append(((sx, curve_y, base_z + 0.50 + math.cos(sx * 2.5) * 0.04), 0.24))
        b.foliage_card_cloud("tea_base", deep_anchors, tea_deep, cards_per_anchor=4, seed=seed, flat_bias=0.50)
        b.foliage_card_cloud("tea_flushes", bud_anchors, tea_buds, cards_per_anchor=5, seed=seed + 19, flat_bias=0.68)
        return b.normalize(size, uniform=True)

    if item_id == "crop-carrot":
        # Twin plowed dark-earth furrows + realistic nested carrot crowns (top 25% shoulder peeking from soil ridge) + dense feathery frond rosettes!
        carrot_m = b.pbr_mat("carrot", "detail_painted", tint="#d95314", metallic=0.0, roughness=0.48)
        frond_m = b.pbr_mat("frond", "detail_leaf_vein", tint="#388a28", metallic=0.0, roughness=0.52)
        _organic_soil_mound(b, "carrot_furrows", 0.74, 0.60, 0.24, soil_mat, seed, ridges=2)
        anchors = []
        bm_fr = bmesh.new()
        for ci in range(8):
            cx = -0.40 + (ci % 4) * 0.27 + rng.uniform(-0.02, 0.02)
            cy = -0.22 if ci < 4 else 0.22
            # Small soil collar hilled up around each carrot shoulder so root is 100% embedded in rich earth!
            b.sphere(f"hill_{ci}", (cx, cy, 0.12), (0.095, 0.095, 0.075), soil_mat, segs=12, rings=8)
            # Only the plump top carrot shoulder emerges cleanly ~3cm above soil crest!
            b.lathe(
                f"root_{ci}",
                [(0.014, 0.0), (0.030, 0.05), (0.036, 0.085), (0.028, 0.105), (0.010, 0.112)],
                (cx, cy, 0.115), carrot_m, segs=14,
            )
            # Lush radiating feathery upright carrot fronds sprouting right from the carrot crown
            for fi in range(6):
                fa = (2.0 * math.pi * fi) / 6.0 + ci * 0.7
                _sculpted_leaf_sheet(
                    bm_fr, (cx, cy, 0.215), fa,
                    pitch_start=1.22, pitch_end=0.38, length=0.28, width=0.078,
                    cup_depth=0.014, ruffle_amp=0.022, ruffle_freq=18.0, phase=ci + fi, nu=6, nv=5,
                )
            anchors.append(((cx, cy, 0.36), 0.17))
        b._finish_bm(bm_fr, "carrot_fronds", frond_m, smooth=True, sharp_angle_deg=0.0)
        b.foliage_card_cloud("tops", anchors, leaf_mat, cards_per_anchor=4, seed=seed)
        return b.normalize(size, uniform=True)

    if item_id == "crop-rapeseed":
        _organic_soil_mound(b, "rape_field", 0.88, 0.82, 0.12, soil_mat, seed, ridges=2)
        rape_leaf = b.foliage_mat("rape", "leaf_rapeseed", roughness=0.50)
        anchors = []
        for i in range(3):
            for j in range(3):
                rx = -0.44 + 0.44 * i + rng.uniform(-0.06, 0.06)
                ry = -0.42 + 0.42 * j + rng.uniform(-0.06, 0.06)
                sh = 0.68 + rng.uniform(-0.08, 0.14)
                b.tube_path(f"rstem_{i}_{j}", [(rx, ry, 0.01), (rx * 1.05, ry * 1.05, sh)], [0.016, 0.008], stem_mat, segs=6)
                anchors.append(((rx, ry, sh), 0.36))
        b.foliage_card_cloud("blossoms", anchors, rape_leaf, cards_per_anchor=5, seed=seed)
        return b.normalize(size, uniform=True)

    if item_id == "crop-cotton":
        # Distinct cotton field ridge: woody multi-branch cotton bushes + sculpted 4-lobe fluffy white cotton bolls in brown bracts!
        fluff_m = b.pbr_mat("cotton_fluff", "detail_fur", tint="#f8fafc", metallic=0.0, roughness=0.90, normal_strength=1.2)
        bract_m = b.pbr_mat("bract", "bark_oak", tint="#6b4e31", metallic=0.0, roughness=0.86)
        _organic_soil_mound(b, "cotton_ridge", 0.72, 0.50, 0.13, soil_mat, seed, ridges=1)
        anchors = []
        b_idx = 0
        for px in (-0.34, 0.34):
            b.tube_path(f"cmain_{px:+.2f}", [(px, 0.0, 0.08), (px, 0.0, 0.68)], [0.024, 0.012], bract_m, segs=8)
            for bi in range(5):
                a = (2.0 * math.pi * bi) / 5.0 + (0.3 if px > 0 else 0.0)
                tip = (px + math.cos(a) * 0.24, math.sin(a) * 0.24, 0.36 + bi * 0.11)
                b.tube_path(f"cbr_{px:+.2f}_{bi}", [(px, 0.0, 0.22 + bi * 0.09), tip], [0.014, 0.007], bract_m, segs=6)
                anchors.append((tip, 0.22))
                # 4-lobe fluffy white cotton boll + brown calyx cup
                b.cyl(f"cup_{b_idx}", (tip[0], tip[1], tip[2] - 0.015), 0.032, 0.012, 0.028, bract_m, segs=6)
                for li in range(4):
                    la = a + li * (math.pi * 0.5)
                    b.sphere(
                        f"boll_{b_idx}_{li}",
                        (tip[0] + math.cos(la) * 0.024, tip[1] + math.sin(la) * 0.024, tip[2] + 0.022),
                        (0.034, 0.034, 0.032), fluff_m, segs=10, rings=7,
                    )
                b_idx += 1
        b.foliage_card_cloud("cotton_leaves", anchors, leaf_mat, cards_per_anchor=4, seed=seed)
        return b.normalize(size, uniform=True)

    # crop-soybean: distinct twin rows of bushy trifoliate soybean plants with hanging clusters of fuzzy green edamame pods!
    pod_m = b.pbr_mat("soy_pod", "detail_leaf_vein", tint="#7bc043", metallic=0.0, roughness=0.58, normal_strength=0.9)
    _organic_soil_mound(b, "soy_furrows", 0.78, 0.58, 0.13, soil_mat, seed, ridges=2)
    anchors = []
    p_idx = 0
    for py in (-0.22, 0.22):
        for px in (-0.36, 0.0, 0.36):
            b.tube_path(f"sstem_{px:+.2f}_{py:+.2f}", [(px, py, 0.01), (px, py, 0.52)], [0.016, 0.008], stem_mat, segs=6)
            for bi in range(3):
                a = bi * 2.1 + px * 2.0 + py
                p_b = Vector((px, py, 0.24 + bi * 0.08))
                tip = (px + math.cos(a) * 0.18, py + math.sin(a) * 0.18, 0.38 + bi * 0.08)
                b.tube_path(f"sbr_{p_idx}", [tuple(p_b), tip], [0.010, 0.005], stem_mat, segs=5)
                anchors.append((tip, 0.20))
                # Hanging 3-bean curved soybean pod cluster attached directly to branch
                for k in range(2):
                    p_att = p_b.lerp(Vector(tip), 0.42 + k * 0.34)
                    ka = a + k * 0.9
                    b.sphere(
                        f"spod_{p_idx}_{k}",
                        (p_att.x, p_att.y, p_att.z - 0.018),
                        (0.018, 0.046, 0.016), pod_m, segs=10, rings=6, rot=(0.55, 0.2, ka),
                    )
                p_idx += 1
    b.foliage_card_cloud("soy_leaves", anchors, leaf_mat, cards_per_anchor=4, seed=seed + 3)
    return b.normalize(size, uniform=True)
