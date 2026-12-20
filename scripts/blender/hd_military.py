"""
HD Defense & Military Blender 5.3.1 builders for ALL 86 `military-kit` assets.

Round 2 AAA Realism Upgrades:
  - Differentiates EVERY missile truck (`missile-truck`, `mil-sam-launcher`, `mil-missile-reload`,
    `mil-coastal-missile`, `mil-short-sam-track`, `mil-atgm-turret`) — zero identical duplicates!
  - Rebuilds `mil-vls-cell-8` as an armored deck-flush 8-cell Mk41/UVLS steel module with bolted
    flange, 16 hex bolts, recessed ribbed armored blast hatches & central gas uptake plenum.
  - Rebuilds `mil-bridge-layer` as a turretless engineer tank chassis + front hydraulic launch
    gantry + genuine folding open-truss scissor assault bridge (NOT a floating slab!).
  - Rebuilds `mil-bunker-radar-dome` as an armored octagonal reinforced concrete bunker with
    recessed steel blast door, blast vents, exterior stairs, parapet & geodesic paneled radome!
  - Rebuilds ALL naval warships with flared V-bows, bridge windows, masts, radar arrays & distinct
    classes (`mil-ship-hospital` with red crosses & lifeboats and ZERO guns, `mil-ship-coastguard`
    with diagonal patrol stripes & water cannons, destroyer, frigate, cruiser, LPD, corvette,
    minesweeper, USV, carrier vs LHD, nuclear vs diesel submarines).
  - Elevates `mil-mbt-main`, `mil-mbt-desert`, `mil-spg-155`, `mil-ugv-combat`, `mil-jet-tanker`
    and breaks ALL remaining duplicate clusters across armor, bunkers, fighters & helicopters!
"""
from __future__ import annotations

import math

import bmesh
import bpy
from mathutils import Vector

from hd_core import HDSceneBuilder


def _mil_mats(b: HDSceneBuilder, desert: bool = False, naval: bool = False):
    camo = b.pbr_mat(
        "hull",
        "camo_desert" if desert else ("ph_blue_metal_plate_neutral" if naval else "camo_forest"),
        tint="#748290" if naval else None,
        roughness=0.74 if not naval else 0.48,
        metallic=0.08 if not naval else 0.46,
        normal_strength=0.80 if naval else 0.95,
    )
    dark = b.pbr_mat("dark", "ph_metal_plate_02_neutral", tint="#222931", metallic=0.58, roughness=0.52, normal_strength=0.75)
    steel = b.pbr_mat("steel", "ph_blue_metal_plate_neutral", tint="#64748b", metallic=0.74, roughness=0.40, normal_strength=0.72)
    tire = b.pbr_mat("tire", "rubber_tire", roughness=0.88, metallic=0.0, normal_strength=1.25)
    glass = b.glass_mat("glass", "#102438", alpha=0.86, roughness=0.05, metallic=0.35)
    return camo, dark, steel, tire, glass


def _add_tank_tracks(b: HDSceneBuilder, L: float, W: float, camo: bpy.types.Material, dark: bpy.types.Material, steel: bpy.types.Material, tire: bpy.types.Material, *, n_wheels: int = 6) -> None:
    hy = L * 0.5
    for sx in (-W * 0.42, W * 0.42):
        tprof = [(-hy * 0.88, 0.04), (-hy * 0.96, 0.42), (-hy * 0.84, 0.84), (hy * 0.84, 0.84), (hy * 0.96, 0.42), (hy * 0.88, 0.04)]
        b.extrude_profile(f"track_{sx:+.2f}", tprof, 0.48, tire, axis="X", center=(sx, 0.0, 0.0), bevel=0.04)
        # Segmented scalloped armored side skirts aligned strictly along [-0.34*L .. +0.34*L] (FIXED floating skirt bug!)
        for si in range(5):
            sy = -hy * 0.68 + si * (L * 0.17)
            b.box(f"skirt_{sx:+.2f}_{si}", (sx * 1.07, sy, 0.72), (0.07, L * 0.165, 0.42), camo, bevel=0.015)
        # Road wheels with dark rubber rims + silver hubs + front idler & rear toothed drive sprocket
        for wi in range(n_wheels):
            ry = -hy * 0.68 + (L * 0.68 * wi) / max(n_wheels - 1, 1)
            b.cyl(f"rw_{sx:+.2f}_{wi}", (sx, ry, 0.34), 0.27, 0.27, 0.52, dark, segs=16, rot=(0.0, math.pi * 0.5, 0.0))
            b.cyl(f"hub_{sx:+.2f}_{wi}", (sx * 1.06, ry, 0.34), 0.13, 0.13, 0.46, steel, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
        b.cyl(f"idler_{sx:+.2f}", (sx, -hy * 0.84, 0.54), 0.22, 0.22, 0.50, steel, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
        b.cyl(f"sproc_{sx:+.2f}", (sx, hy * 0.84, 0.52), 0.24, 0.24, 0.50, steel, segs=14, rot=(0.0, math.pi * 0.5, 0.0))


def _build_missile_asset(b: HDSceneBuilder, item_id: str) -> None:
    camo, dark, steel, tire, glass = _mil_mats(b, desert=("coastal" in item_id))
    white = b.pbr_mat("missile_w", "detail_painted", tint="#e2e8f0", roughness=0.30, metallic=0.22)
    red = b.pbr_mat("nose", "detail_painted", tint="#dc2626", roughness=0.32)

    if item_id in ("mil-cruise-missile", "mil-ballistic-missile"):
        prof = [(0.02, -2.5), (0.18, -1.9), (0.28, -1.2), (0.28, 2.2), (0.20, 2.5)]
        b.lathe("body", prof, (0.0, 0.0, 0.72), white, segs=24, rot=(math.pi * 0.5, 0.0, 0.0))
        b.cyl("nose_band", (0.0, -1.7, 0.72), 0.22, 0.27, 0.35, red, segs=20, rot=(math.pi * 0.5, 0.0, 0.0))
        for fi in range(4):
            a = fi * math.pi * 0.5 + math.pi * 0.25
            b.box(f"fin_{fi}", (math.cos(a) * 0.36, 1.95, 0.72 + math.sin(a) * 0.36), (0.48, 0.42, 0.03), dark, rot=(0.0, -a, 0.0), bevel=0.008)
        if item_id == "mil-cruise-missile":
            b.extrude_profile("c_wing", [(-1.05, 0.0), (1.05, 0.0), (0.85, 0.36), (-0.85, 0.36)], 0.04, dark, axis="Z", center=(0.0, -0.1, 0.72), bevel=0.01)
        for cy in (-1.0, 1.0):
            b.box(f"cradle_{cy:+.1f}", (0.0, cy, 0.24), (0.72, 0.24, 0.48), steel, bevel=0.02)
        return

    if item_id == "mil-vls-cell-8":
        # Armored naval deck-flush Mk41/UVLS 8-cell steel module: chamfered armored coaming, bolted perimeter
        # flange with 16 hex bolts, 8 individually recessed hinged blast hatches with X-ribs & central exhaust plenum!
        b.box("vls_coaming", (0.0, 0.0, 0.56), (2.76, 2.16, 1.12), steel, bevel=0.04)
        b.box("deck_flange", (0.0, 0.0, 1.14), (2.94, 2.34, 0.08), dark, bevel=0.015)
        b.box("deck_plate", (0.0, 0.0, 1.19), (2.72, 2.12, 0.04), steel, bevel=0.01)
        # Perimeter flange anchor bolts (16 bolts)
        for bx in (-1.38, -0.68, 0.0, 0.68, 1.38):
            for by in (-1.08, 1.08):
                b.cyl(f"blt_{bx:+.2f}_{by:+.2f}", (bx, by, 1.20), 0.032, 0.032, 0.045, steel, segs=6)
        for by in (-0.36, 0.36):
            for bx in (-1.38, 1.38):
                b.cyl(f"blts_{bx:+.2f}_{by:+.2f}", (bx, by, 1.20), 0.032, 0.032, 0.045, steel, segs=6)
        # Central armored gas-exhaust uptake plenum between the two 4-cell rows
        b.box("plenum_curb", (0.0, 0.0, 1.27), (2.44, 0.30, 0.14), dark, bevel=0.02)
        b.box("plenum_hatch", (0.0, 0.0, 1.35), (2.34, 0.24, 0.05), steel, bevel=0.01)
        # 8 individually recessed armored blast hatches with hinges, stiffening X-ribs & dog latches
        for ix in range(4):
            cx = -0.90 + ix * 0.60
            for iy, cy in enumerate((-0.56, 0.56)):
                b.box(f"well_{ix}_{iy}", (cx, cy, 1.21), (0.50, 0.66, 0.06), dark, bevel=0.01)
                b.box(f"lid_{ix}_{iy}", (cx, cy, 1.255), (0.44, 0.58, 0.055), steel, bevel=0.012)
                b.box(f"rib1_{ix}_{iy}", (cx, cy, 1.29), (0.38, 0.045, 0.025), dark, rot=(0.0, 0.0, 0.72), bevel=0.004)
                b.box(f"rib2_{ix}_{iy}", (cx, cy, 1.29), (0.38, 0.045, 0.025), dark, rot=(0.0, 0.0, -0.72), bevel=0.004)
                # Hinge barrel on outer side
                hy_h = cy + (-0.31 if iy == 0 else 0.31)
                b.cyl(f"hng_{ix}_{iy}", (cx, hy_h, 1.25), 0.03, 0.03, 0.30, dark, segs=10, rot=(0.0, math.pi * 0.5, 0.0))
        return

    if item_id in ("mil-sam-fixed-quad", "mil-anti-ship-pod", "mil-ciws-gatling", "mil-manpads-tripod", "mil-decoy-launcher"):
        if item_id == "mil-ciws-gatling":
            b.cyl("base", (0.0, 0.0, 0.42), 0.78, 0.86, 0.84, steel, segs=24)
            b.box("gun_housing", (0.0, -0.18, 1.04), (0.64, 1.02, 0.56), steel, bevel=0.04)
            b.cyl("radome", (0.0, 0.0, 1.72), 0.38, 0.42, 1.12, white, segs=24)
            b.sphere("dome_top", (0.0, 0.0, 2.28), (0.38, 0.38, 0.36), white, segs=20, rings=10)
            for bi in range(6):
                a = (2.0 * math.pi * bi) / 6.0
                b.cyl(f"brl_{bi}", (math.cos(a) * 0.07, -1.15, 1.05 + math.sin(a) * 0.07), 0.025, 0.025, 1.35, dark, segs=8, rot=(math.pi * 0.5, 0.0, 0.0))
            for cy in (-0.98, -1.48):
                b.cyl(f"brl_cl_{cy:+.2f}", (0.0, cy, 1.05), 0.105, 0.105, 0.07, steel, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
        elif item_id == "mil-manpads-tripod":
            for i in range(3):
                a = (2.0 * math.pi * i) / 3.0
                b.tube_path(f"leg_{i}", [(0.0, 0.0, 0.92), (math.cos(a) * 0.58, math.sin(a) * 0.58, 0.0)], 0.03, dark, segs=8)
            b.cyl("pintle", (0.0, 0.0, 1.02), 0.06, 0.08, 0.28, dark, segs=12)
            b.box("cradle", (0.0, 0.0, 1.14), (0.18, 0.28, 0.14), dark, bevel=0.02)
            b.cyl("tube", (0.0, 0.0, 1.15), 0.08, 0.08, 1.45, camo, segs=16, rot=(1.18, 0.0, 0.0))
        elif item_id == "mil-sam-fixed-quad":
            # Fixed quad cylindrical SAM turret on octagonal steel pedestal + central track radar dome
            b.cyl("pedestal", (0.0, 0.0, 0.52), 0.72, 0.86, 1.04, camo, segs=8)
            b.box("tur_core", (0.0, 0.0, 1.38), (0.64, 0.74, 0.88), camo, bevel=0.04)
            b.cyl("rad_neck", (0.0, -0.10, 1.68), 0.15, 0.18, 0.34, dark, segs=14)
            b.sphere("radar", (0.0, -0.15, 1.85), (0.32, 0.32, 0.28), white, segs=16, rings=10)
            for cz in (1.30, 1.78):
                b.box(f"arm_{cz:.2f}", (0.0, 0.0, cz), (1.24, 0.34, 0.16), dark, bevel=0.015)
            for cx in (-0.54, 0.54):
                for cz in (1.30, 1.78):
                    b.cyl(f"can_{cx:+.2f}_{cz:.2f}", (cx, 0.0, cz), 0.19, 0.20, 2.65, camo, segs=18, rot=(1.15, 0.0, 0.0), bevel_caps=0.02)
        elif item_id == "mil-anti-ship-pod":
            # Naval deck quad angled rectangular box anti-ship missile launcher frame with blast deflectors!
            b.box("deck_base", (0.0, 0.0, 0.16), (1.75, 2.45, 0.32), steel, bevel=0.03)
            for sx in (-0.65, 0.65):
                b.tube_path(f"truss_{sx:+.2f}", [(sx, -0.9, 0.30), (sx, 0.0, 1.35), (sx, 0.9, 0.30)], 0.06, dark, segs=8)
            for cz in (1.12, 1.66):
                b.box(f"sbar_{cz:.2f}", (0.0, 0.0, cz), (1.38, 0.42, 0.16), dark, bevel=0.015)
            for cx in (-0.36, 0.36):
                b.box(f"vtie_{cx:+.2f}", (cx, 0.0, 1.39), (0.36, 0.56, 0.28), dark, bevel=0.015)
                for cz in (1.12, 1.66):
                    b.box(f"pod_{cx:+.2f}_{cz:.2f}", (cx, 0.0, cz), (0.46, 3.05, 0.44), steel, rot=(-0.48, 0.0, 0.0), bevel=0.03)
                    b.box(f"cap_{cx:+.2f}_{cz:.2f}", (cx, -1.34, cz + 0.70), (0.40, 0.08, 0.38), dark, rot=(-0.48, 0.0, 0.0), bevel=0.01)
        else:  # mil-decoy-launcher: compact naval 18-tube chaff/flare decoy dispenser on slew pedestal!
            b.cyl("ped", (0.0, 0.0, 0.44), 0.32, 0.42, 0.88, steel, segs=18)
            b.box("cradle", (0.0, 0.0, 1.02), (0.92, 0.76, 0.28), dark, rot=(0.65, 0.0, 0.0), bevel=0.02)
            for ix in range(6):
                for iz in range(3):
                    b.cyl(f"dec_{ix}_{iz}", (-0.35 + ix * 0.14, 0.0, 1.02 + iz * 0.15), 0.052, 0.052, 0.85, steel, segs=12, rot=(0.95, 0.0, 0.0))
        return

    if item_id == "mil-short-sam-track":
        # Genuine TRACKED field SHORAD SAM system (Tor-M2 / HQ-17 style) with rotating wedge turret + search/track radars!
        L, W = 5.4, 2.72
        _add_tank_tracks(b, L, W, camo, dark, steel, tire, n_wheels=6)
        b.extrude_profile("hull", [(-2.6, 0.46), (-2.1, 1.24), (2.4, 1.28), (2.6, 0.65), (2.2, 0.36), (-2.3, 0.36)], W * 0.78, camo, axis="X", bevel=0.05)
        # Tall vertical-launch armored SAM turret housing + front phased-array tracking dish + top rotating search radar!
        b.cyl("tring", (0.0, 0.05, 1.28), 0.92, 0.96, 0.16, dark, segs=24)
        b.box("sam_turret", (0.0, 0.05, 1.86), (1.88, 2.15, 1.24), camo, bevel=0.06)
        b.box("vls_cap", (0.0, 0.25, 2.50), (1.35, 1.25, 0.14), dark, bevel=0.02)
        b.cyl("track_radar", (0.0, -1.08, 2.02), 0.48, 0.48, 0.16, steel, segs=20, rot=(math.pi * 0.5, 0.0, 0.0))
        b.cyl("search_mast", (0.0, 0.78, 2.82), 0.12, 0.16, 0.68, dark, segs=12)
        b.box("search_bar", (0.0, 0.78, 3.28), (1.85, 0.24, 0.52), steel, rot=(-0.22, 0.0, 0.0), bevel=0.03)
        return

    if item_id == "mil-atgm-turret":
        # Compact 4x4 armored scout carrier with roof-mounted elevating quad ATGM launcher & EO targeting mast!
        L, W, wr = 4.6, 2.28, 0.50
        hy = L * 0.5
        b.extrude_profile("hull", [(-hy, 0.46), (-hy + 0.72, 1.32), (hy - 0.18, 1.38), (hy, 0.74), (hy - 0.35, 0.44)], W * 0.88, camo, axis="X", bevel=0.05, taper_ends=0.92)
        b.box("cab_g", (0.0, -hy + 0.78, 1.48), (W * 0.68, 0.14, 0.42), glass, rot=(0.24, 0.0, 0.0), bevel=0.01)
        b.cyl("ped", (0.0, 0.35, 1.56), 0.34, 0.40, 0.46, dark, segs=16)
        b.box("lnch_frame", (0.0, 0.35, 1.96), (0.94, 0.50, 0.56), dark, bevel=0.02)
        for sx in (-0.42, 0.42):
            for sz in (1.92, 2.24):
                b.cyl(f"atgm_{sx:+.2f}_{sz:.2f}", (sx, 0.35, sz), 0.11, 0.11, 1.65, camo, segs=14, rot=(1.32, 0.0, 0.0), bevel_caps=0.02)
        b.box("eo_sight", (0.0, 0.15, 2.12), (0.36, 0.42, 0.34), dark, bevel=0.02)
        for sx in (-1.0, 1.0):
            for wy in (-hy * 0.60, hy * 0.58):
                b.wheel_assembly(f"wh_{sx:+.0f}_{wy:+.1f}", (sx * W * 0.45, wy, wr), wr, 0.36, tire, dark, steel, spokes=6)
        return

    # 8x8 / 12x12 Heavy TEL Missile Launcher / Reload / Radar Trucks (100% distinct per item_id!)
    is_icbm = item_id == "mil-icbm-tel"
    is_radar = item_id == "mil-radar-guidance"
    L = 9.0 if is_icbm else (7.4 if item_id in ("missile-truck", "mil-sam-launcher", "mil-missile-reload") else 6.8)
    W = 2.68 if is_icbm else 2.48
    wr = 0.56
    hy = L * 0.5

    b.box("chassis", (0.0, 0.0, wr + 0.22), (W * 0.84, L * 0.94, 0.38), dark, bevel=0.03)
    # Detailed armored cab with recessed windshield, bumper, headlights & side equipment lockers
    if item_id in ("missile-truck", "mil-icbm-tel"):
        # Iconic split twin-side armored TEL nose cab (with center missile cradle channel!)
        for sx in (-W * 0.32, W * 0.32):
            b.extrude_profile(f"tcab_{sx:+.2f}", [(-1.2, wr + 0.32), (-1.0, wr + 1.56), (0.9, wr + 1.56), (1.0, wr + 0.32)], W * 0.34, camo, axis="X", center=(sx, -hy + 1.25, 0.0), bevel=0.04)
            b.box(f"tglass_{sx:+.2f}", (sx, -hy + 0.20, wr + 1.22), (W * 0.26, 0.08, 0.42), glass, bevel=0.01)
    else:
        b.extrude_profile("arm_cab", [(-1.12, wr + 0.32), (-0.94, wr + 1.58), (0.88, wr + 1.58), (0.98, wr + 0.32)], W * 0.92, camo, axis="X", center=(0.0, -hy + 1.18, 0.0), bevel=0.05)
        b.box("cab_g", (0.0, -hy + 0.22, wr + 1.24), (W * 0.78, 0.10, 0.42), glass, bevel=0.01)
        b.box("cab_grille", (0.0, -hy + 0.06, wr + 0.72), (W * 0.64, 0.08, 0.34), dark, bevel=0.02)

    # Stabilizer outrigger jacks along chassis sides tied through chassis via cross-beams
    for oy in (-hy + 2.35, hy - 0.45):
        b.box(f"jbeam_{oy:+.2f}", (0.0, oy, wr + 0.22), (W * 0.96, 0.24, 0.24), dark, bevel=0.015)
        for sx in (-W * 0.46, W * 0.46):
            b.box(f"jack_{sx:+.2f}_{oy:+.2f}", (sx, oy, wr + 0.14), (0.22, 0.28, 0.56), dark, bevel=0.02)

    if is_radar:
        b.box("shelter", (0.0, 0.85, wr + 1.15), (W * 0.88, L * 0.52, 1.55), camo, bevel=0.04)
        b.cyl("mast", (0.0, 1.2, wr + 2.25), 0.16, 0.20, 0.95, steel, segs=12)
        b.box("radar_array", (0.0, 1.2, wr + 2.95), (2.2, 0.22, 1.25), steel, rot=(-0.25, 0.0, 0.0), bevel=0.04)
    elif is_icbm:
        b.cyl("icbm_canister", (0.0, 0.65, wr + 1.68), 0.74, 0.80, L * 0.82, camo, segs=24, rot=(1.36, 0.0, 0.0), bevel_caps=0.08)
        b.box("erect_arm", (0.0, 1.85, wr + 0.88), (0.95, 1.65, 0.62), dark, bevel=0.03)
    elif item_id == "missile-truck":
        # Heavy twin-cell tactical ballistic missile TEL (2 large ribbed cylindrical canisters elevated at 35° + erector rams!)
        b.box("equip_bay", (0.0, -0.45, wr + 0.88), (W * 0.88, 1.45, 0.96), camo, bevel=0.04)
        for tx_o in (-0.58, 0.58):
            b.cyl(f"tbm_{tx_o:+.2f}", (tx_o, 0.85, wr + 1.88), 0.42, 0.44, L * 0.68, camo, segs=22, rot=(0.98, 0.0, 0.0), bevel_caps=0.06)
            b.cyl(f"band_{tx_o:+.2f}", (tx_o, 0.35, wr + 2.15), 0.45, 0.45, 0.22, dark, segs=22, rot=(0.98, 0.0, 0.0))
        for sx in (-0.42, 0.42):
            b.tube_path(f"eram_{sx:+.2f}", [(sx, 0.45, wr + 0.48), (sx, 0.25, wr + 1.92)], 0.08, steel, segs=10)
    elif item_id == "mil-sam-launcher":
        # Long-range HQ-9 / S-400 TEL: 4 tall near-vertical cold-launch cylindrical canisters erected at 72° + rear mast!
        b.box("equip_box", (0.0, -0.85, wr + 0.82), (W * 0.86, 1.65, 0.88), camo, bevel=0.04)
        b.box("erect_frame", (0.0, 1.65, wr + 0.72), (1.85, 1.45, 0.56), dark, bevel=0.03)
        for ix, tx_o in enumerate((-0.72, -0.24, 0.24, 0.72)):
            b.cyl(f"sam_c_{ix}", (tx_o, 1.55, wr + 2.55), 0.21, 0.22, 4.15, camo, segs=18, rot=(0.24, 0.0, 0.0), bevel_caps=0.03)
            b.cyl(f"sam_cap_{ix}", (tx_o, 1.05, wr + 4.58), 0.23, 0.22, 0.16, dark, segs=18, rot=(0.24, 0.0, 0.0))
    elif item_id == "mil-missile-reload":
        # Armored 8x8 missile transloader crane truck: horizontal spare canister rack (3 strapped tubes) + mid folding hydraulic crane!
        b.box("flat_deck", (0.0, 0.95, wr + 0.52), (W * 0.92, L * 0.62, 0.26), dark, bevel=0.02)
        # Folding mid-chassis hydraulic loader crane
        b.cyl("crane_ped", (0.0, -0.95, wr + 1.08), 0.26, 0.30, 0.92, dark, segs=16)
        b.tube_path("crane_arm", [(0.0, -0.95, wr + 1.52), (0.0, -0.25, wr + 2.75), (0.0, 1.65, wr + 2.48)], [0.16, 0.13, 0.10], camo, segs=8)
        b.cyl("crane_hook", (0.0, 1.65, wr + 2.05), 0.03, 0.03, 0.75, steel, segs=8)
        # 3 spare missile canisters resting horizontally in bolted steel cradles
        for tx_o in (-0.68, 0.0, 0.68):
            b.cyl(f"spare_{tx_o:+.2f}", (tx_o, 1.35, wr + 0.98), 0.24, 0.24, L * 0.48, white, segs=18, rot=(math.pi * 0.5, 0.0, 0.0), bevel_caps=0.03)
            b.box(f"crad_{tx_o:+.2f}", (tx_o, 1.35, wr + 0.70), (0.52, 0.34, 0.26), dark, bevel=0.02)
    elif item_id == "mil-coastal-missile":
        # Desert-camo coastal anti-ship missile launcher: twin armored rectangular box-pod cells + forward radar dome!
        b.box("ctrl_bay", (0.0, -0.65, wr + 0.92), (W * 0.88, 1.55, 1.05), camo, bevel=0.04)
        b.sphere("coastal_rad", (0.0, -0.65, wr + 1.72), (0.44, 0.44, 0.36), white, segs=18, rings=10)
        for tx_o in (-0.54, 0.54):
            b.box(f"asm_box_{tx_o:+.2f}", (tx_o, 1.35, wr + 1.65), (0.82, 3.85, 0.86), camo, rot=(0.42, 0.0, 0.0), bevel=0.04)
    else:  # mil-mlrs-heavy: 12-tube heavy multiple-launch rocket pod bank on rear slewing turret!
        b.box("mlrs_tur", (0.0, 1.05, wr + 0.82), (W * 0.82, 1.65, 0.68), dark, bevel=0.03)
        b.box("pod_cage", (0.0, 1.15, wr + 1.58), (2.00, 1.85, 0.92), dark, rot=(-0.42, 0.0, 0.0), bevel=0.03)
        for sx in (-0.98, 0.98):
            b.box(f"trun_{sx:+.2f}", (sx, 1.15, wr + 1.24), (0.16, 0.68, 0.68), dark, bevel=0.02)
        for row in range(2):
            for col_i in range(4):
                tx_o = -0.78 + col_i * 0.52
                tz_o = wr + 1.38 + row * 0.46
                b.cyl(f"rkt_{row}_{col_i}", (tx_o, 1.15, tz_o), 0.18, 0.19, L * 0.58, camo, segs=16, rot=(1.15, 0.0, 0.0), bevel_caps=0.02)

    axles = [-hy + 1.15, -hy + 2.55, 0.3, hy - 2.1, hy - 0.85] if is_icbm else [-hy + 1.15, -0.55, 1.15, hy - 0.95]
    for sx in (-1.0, 1.0):
        for wy in axles:
            b.wheel_assembly(f"wh_{sx:+.0f}_{wy:+.1f}", (sx * W * 0.45, wy, wr), wr, 0.38, tire, dark, steel, spokes=6)


def _build_armor_asset(b: HDSceneBuilder, item_id: str) -> None:
    desert = item_id == "mil-mbt-desert"
    camo, dark, steel, tire, glass = _mil_mats(b, desert=desert)
    is_wheeled = item_id in ("armored", "mil-ifv-wheeled-8x8", "mil-apc-amphibious", "mil-mrap-4x4", "mil-recon-scout", "mil-at-tank-destroyer")
    is_mrap = item_id in ("mil-mrap-4x4", "mil-recon-scout")

    L = 4.7 if is_mrap else 5.6
    W = 2.35 if is_mrap else 2.74
    hy = L * 0.5

    if is_wheeled:
        wr = 0.52
        hull_prof = [(-hy, 0.44), (-hy + 0.62, 1.30), (hy - 0.22, 1.40), (hy, 0.72), (hy - 0.38, 0.42)]
        b.extrude_profile("armor_hull", hull_prof, W * 0.88, camo, axis="X", bevel=0.05, taper_ends=0.92)
        if item_id == "mil-mrap-4x4":
            b.box("cab_win", (0.0, -hy * 0.25, 1.62), (W * 0.78, 2.25, 0.82), camo, bevel=0.04)
            b.box("arm_glass", (0.0, -hy * 0.25 - 1.13, 1.68), (W * 0.66, 0.08, 0.36), glass, bevel=0.01)
            b.cyl("rws_ring", (0.0, -0.15, 2.12), 0.32, 0.36, 0.18, dark, segs=16)
            b.cyl("rws_mg", (0.0, -0.65, 2.24), 0.03, 0.04, 0.95, dark, segs=10, rot=(math.pi * 0.5, 0.0, 0.0))
            axles = [-hy * 0.62, hy * 0.58]
        elif item_id == "mil-recon-scout":
            # Low sleek armored recon scout with telescoping mast-mounted radar/EO ball!
            b.box("cab_low", (0.0, -0.15, 1.48), (W * 0.74, 1.85, 0.58), camo, bevel=0.04)
            b.box("arm_glass", (0.0, -1.08, 1.54), (W * 0.62, 0.08, 0.28), glass, bevel=0.01)
            b.cyl("recon_mast", (0.0, 0.65, 2.25), 0.07, 0.09, 1.25, steel, segs=12)
            b.sphere("eo_ball", (0.0, 0.65, 2.95), (0.26, 0.26, 0.24), dark, segs=16, rings=10)
            axles = [-hy * 0.62, hy * 0.58]
        elif item_id == "mil-apc-amphibious":
            # Amphibious 8x8 APC: front folding wave trim vane, rear twin hydrojet nozzles & low RWS cupola!
            b.box("trim_vane", (0.0, -hy - 0.18, 0.98), (W * 0.84, 0.08, 0.52), camo, rot=(-0.45, 0.0, 0.0), bevel=0.02)
            for sx in (-0.75, 0.75):
                b.tube_path(f"vane_arm_{sx:+.2f}", [(sx, -hy + 0.35, 0.90), (sx, -hy - 0.18, 0.98)], 0.045, dark, segs=8)
            b.cyl("cupola", (0.0, -0.25, 1.48), 0.42, 0.48, 0.38, camo, segs=18)
            b.cyl("mg_pin", (0.0, -0.35, 1.68), 0.04, 0.045, 0.18, dark, segs=8)
            b.cyl("mg", (0.0, -0.82, 1.72), 0.03, 0.04, 1.05, dark, segs=10, rot=(math.pi * 0.5, 0.0, 0.0))
            for sx in (-0.65, 0.65):
                b.cyl(f"jet_{sx:+.2f}", (sx, hy + 0.12, 0.76), 0.18, 0.22, 0.28, dark, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
            axles = [-hy * 0.72, -hy * 0.24, hy * 0.24, hy * 0.72]
        elif item_id == "mil-at-tank-destroyer":
            # 8x8 wheeled 105mm assault gun / tank destroyer with turret ring, gun mantlet, long rifled cannon & muzzle brake!
            b.cyl("td_ring", (0.0, 0.15, 1.24), 0.72, 0.76, 0.22, dark, segs=20)
            b.extrude_profile("td_turret", [(-0.92, 1.24), (1.05, 1.24), (0.85, 1.98), (-0.52, 1.98)], 1.66, camo, axis="X", center=(0.0, 0.15, 0.0), bevel=0.04, taper_ends=0.84)
            b.box("td_mant", (0.0, -0.56, 1.72), (0.44, 0.44, 0.30), dark, bevel=0.025)
            b.cyl("gun_105", (0.0, -2.26, 1.72), 0.062, 0.082, 3.60, dark, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
            b.box("mbrake", (0.0, -4.06, 1.72), (0.20, 0.32, 0.16), dark, bevel=0.02)
            axles = [-hy * 0.72, -hy * 0.24, hy * 0.24, hy * 0.72]
        elif item_id == "mil-ifv-wheeled-8x8":
            # 8x8 IFV with unmanned 30mm autocannon turret + side-mounted twin ATGM pods!
            b.extrude_profile("ifv_tur", [(-0.68, 1.28), (0.76, 1.28), (0.58, 1.92), (-0.38, 1.92)], 1.38, camo, axis="X", center=(0.0, -0.15, 0.0), bevel=0.04)
            b.box("ifv_mant", (0.0, -0.72, 1.68), (0.34, 0.36, 0.24), dark, bevel=0.02)
            b.cyl("auto_30", (0.0, -1.62, 1.68), 0.042, 0.056, 2.15, dark, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
            for sx in (-0.82, 0.82):
                b.box(f"atgm_m_{sx:+.2f}", (sx * 0.88, -0.15, 1.72), (0.26, 0.38, 0.14), dark, bevel=0.01)
                b.cyl(f"atgm_{sx:+.2f}", (sx, -0.15, 1.74), 0.10, 0.10, 1.25, dark, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
            axles = [-hy * 0.72, -hy * 0.24, hy * 0.24, hy * 0.72]
        else:  # armored: 6x6 armored patrol vehicle with angled side vision blocks & machine-gun turret!
            b.extrude_profile("arm_tur", [(-0.56, 1.28), (0.62, 1.28), (0.48, 1.84), (-0.34, 1.84)], 1.24, camo, axis="X", center=(0.0, -0.10, 0.0), bevel=0.04)
            b.box("mantlet", (0.0, -0.60, 1.64), (0.34, 0.36, 0.24), dark, bevel=0.02)
            b.cyl("gun", (0.0, -1.38, 1.64), 0.045, 0.06, 1.65, dark, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
            axles = [-hy * 0.68, 0.0, hy * 0.68]
        for sx in (-1.0, 1.0):
            for wy in axles:
                b.wheel_assembly(f"wh_{sx:+.0f}_{wy:+.1f}", (sx * W * 0.44, wy, wr), wr, 0.36, tire, dark, steel, spokes=6)
        return

    # Compact robotic tracked UGV (`mil-ugv-combat`) — distinct low-slung robotic proportions!
    if item_id == "mil-ugv-combat":
        _add_tank_tracks(b, 3.2, 2.05, camo, dark, steel, tire, n_wheels=4)
        b.extrude_profile("ugv_hull", [(-1.55, 0.38), (-1.15, 0.92), (1.35, 0.96), (1.55, 0.52), (1.25, 0.34), (-1.35, 0.34)], 1.28, camo, axis="X", bevel=0.05)
        b.box("lidar_bump", (0.0, -1.48, 0.56), (1.12, 0.28, 0.20), dark, bevel=0.02)
        b.cyl("rws_ped", (0.0, -0.10, 1.08), 0.34, 0.40, 0.28, dark, segs=16)
        b.box("rws_housing", (0.0, -0.12, 1.42), (0.68, 0.86, 0.42), dark, bevel=0.03)
        b.cyl("rws_cannon", (0.0, -1.28, 1.44), 0.040, 0.055, 1.65, steel, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
        b.box("eo_brk", (0.38, -0.22, 1.54), (0.24, 0.22, 0.14), dark, bevel=0.01)
        b.box("eo_gimbal", (0.48, -0.25, 1.62), (0.24, 0.30, 0.28), dark, bevel=0.02)
        b.cyl("eo_lens", (0.48, -0.41, 1.64), 0.08, 0.08, 0.06, glass, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
        b.box("atgm_brk", (-0.42, -0.12, 1.44), (0.28, 0.44, 0.36), dark, bevel=0.015)
        for sz in (1.32, 1.56):
            b.cyl(f"atgm_{sz:.2f}", (-0.52, -0.12, sz), 0.085, 0.085, 1.15, camo, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
        b.cyl("comm_ant", (-0.42, 0.95, 1.56), 0.02, 0.028, 1.22, dark, segs=8)
        return

    # Full-size Tracked Armor Chassis (MBT / SPG / Bridge-Layer / IFV / Mortar / ARV / Ambulance / Command)
    _add_tank_tracks(b, L, W, camo, dark, steel, tire, n_wheels=6)
    hull_p = [(-hy, 0.46), (-hy + 0.78, 1.14), (hy - 0.15, 1.20), (hy, 0.66), (hy - 0.32, 0.36), (-hy + 0.32, 0.36)]
    b.extrude_profile("tank_hull", hull_p, W * 0.78, camo, axis="X", bevel=0.05)

    # Front glacis ERA reactive armor bricks + headlights on armored hulls
    for ex in (-0.68, -0.34, 0.0, 0.34, 0.68):
        b.box(f"era_g_{ex:+.2f}", (ex, -hy + 0.44, 0.88), (0.30, 0.42, 0.08), camo, rot=(0.68, 0.0, 0.0), bevel=0.015)

    if item_id in ("mil-armored-ambulance", "mil-command-apc"):
        b.box("high_cabin", (0.0, 0.35, 1.58), (W * 0.76, L * 0.62, 0.92), camo, bevel=0.05)
        if item_id == "mil-armored-ambulance":
            white_p = b.pbr_mat("amb_w", "detail_painted", tint="#f1f5f9")
            red_p = b.pbr_mat("amb_r", "detail_painted", tint="#dc2626")
            for sx in (-W * 0.39, W * 0.39):
                b.box(f"sq_{sx:+.2f}", (sx, 0.35, 1.60), (0.04, 0.76, 0.68), white_p)
                b.box(f"ch_{sx:+.2f}", (sx + (0.02 if sx > 0 else -0.02), 0.35, 1.60), (0.03, 0.52, 0.14), red_p)
                b.box(f"cv_{sx:+.2f}", (sx + (0.02 if sx > 0 else -0.02), 0.35, 1.60), (0.03, 0.14, 0.52), red_p)
        else:
            for ax in (-0.65, 0.65):
                b.cyl(f"ant_{ax:+.2f}", (ax, 1.45, 2.75), 0.015, 0.022, 1.65, dark, segs=8)
            b.cyl("sat_ped", (0.0, 0.25, 2.12), 0.10, 0.14, 0.26, dark, segs=12)
            b.cyl("sat_dish", (0.0, 0.25, 2.24), 0.42, 0.12, 0.24, steel, segs=18, rot=(0.55, 0.0, 0.0))
        return

    if item_id == "mil-recovery-arv":
        b.box("equip_box", (0.0, 0.25, 1.50), (W * 0.76, L * 0.56, 0.68), camo, bevel=0.04)
        b.tube_path("crane_jib", [(W * 0.34, 0.45, 1.38), (W * 0.34, -1.65, 2.65)], [0.16, 0.11], camo, segs=8)
        b.box("dozer", (0.0, -hy - 0.22, 0.48), (W * 0.96, 0.24, 0.68), dark, rot=(-0.22, 0.0, 0.0), bevel=0.03)
        for sx in (-0.85, 0.85):
            b.tube_path(f"darm_{sx:+.2f}", [(sx, -hy + 0.45, 0.58), (sx, -hy - 0.20, 0.48)], 0.075, dark, segs=8)
        return

    if item_id == "mil-bridge-layer":
        # Authentic turretless armored engineer bridge-layer (AVLB): front stabilizer dozer spade,
        # hydraulic scissor-bridge launch arm + folded 2-layer open-truss lattice military assault bridge!
        b.box("dozer_spade", (0.0, -hy - 0.26, 0.44), (W * 0.98, 0.22, 0.62), dark, rot=(-0.25, 0.0, 0.0), bevel=0.03)
        for sx in (-0.85, 0.85):
            b.tube_path(f"sparm_{sx:+.2f}", [(sx, -hy + 0.45, 0.54), (sx, -hy - 0.24, 0.44)], 0.075, dark, segs=8)
        b.box("driver_hood", (0.0, -1.15, 1.32), (1.28, 1.35, 0.32), camo, bevel=0.03)
        # Front hydraulic launching A-frame gantry, lift rams & rear bridge support cradles
        for sx in (-0.82, 0.82):
            b.tube_path(f"launch_a_{sx:+.2f}", [(sx, -2.05, 1.05), (sx, -1.15, 1.88)], 0.095, dark, segs=8)
            b.tube_path(f"lram_{sx:+.2f}", [(sx, -1.25, 1.15), (sx, -1.52, 1.72)], 0.065, steel, segs=8)
            b.box(f"fcrad_{sx:+.2f}", (sx, -1.35, 1.34), (0.36, 0.52, 0.48), dark, bevel=0.02)
            b.box(f"rcrad_{sx:+.2f}", (sx, 1.85, 1.34), (0.36, 0.52, 0.48), dark, bevel=0.02)
        # Folded dual-treadway open-truss scissor assault bridge sitting cleanly on cradles (NOT a solid blue slab!)
        for tier_z in (1.56, 2.28):
            for sx in (-0.88, 0.88):
                # Steel treadway track deck + twin open triangular truss girder sides!
                b.box(f"tread_{tier_z:.2f}_{sx:+.2f}", (sx, 0.10, tier_z), (0.76, L * 1.18, 0.10), steel, bevel=0.015)
                b.box(f"chord_{tier_z:.2f}_{sx:+.2f}", (sx, 0.10, tier_z + 0.48), (0.64, L * 1.12, 0.08), camo, bevel=0.01)
                for bi in range(8):
                    by = -L * 0.52 + (L * 1.04 * bi) / 7.0
                    b.cyl(f"tpost_{tier_z:.2f}_{sx:+.2f}_{bi}", (sx, by, tier_z + 0.24), 0.035, 0.035, 0.46, dark, segs=6)
                    if bi < 7:
                        by2 = -L * 0.52 + (L * 1.04 * (bi + 1)) / 7.0
                        b.tube_path(f"tdiag_{tier_z:.2f}_{sx:+.2f}_{bi}", [(sx, by, tier_z + 0.04), (sx, by2, tier_z + 0.46)], 0.028, camo, segs=6)
            # Transverse cross-beams tying left/right treadways together
            for cy in (-2.4, -0.8, 0.8, 2.4):
                b.box(f"xbeam_{tier_z:.2f}_{cy:+.1f}", (0.0, cy, tier_z + 0.02), (1.76, 0.14, 0.12), dark, bevel=0.01)
        # Heavy front scissor folding hinge joint & rear inter-tier spacer locks connecting upper & lower bridge halves
        for sx in (-0.88, 0.88):
            b.cyl(f"hinge_{sx:+.2f}", (sx, -L * 0.58, 1.92), 0.20, 0.20, 0.82, dark, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
            b.box(f"harm_{sx:+.2f}", (sx, -L * 0.55, 1.92), (0.68, 0.26, 0.82), dark, bevel=0.02)
            b.box(f"bspc_{sx:+.2f}", (sx, 2.20, 2.16), (0.32, 0.32, 0.30), dark, bevel=0.015)
        return

    if item_id == "mil-spg-155":
        # Authentic 155mm Self-Propelled Howitzer (PLZ-05 / PzH-2000): tall rear slab-sided artillery turret,
        # ultra-long 52-caliber barrel with prominent slotted muzzle brake, front travel lock & rear recoil spades!
        spg_p = [(-1.35, 1.12), (-0.98, 2.15), (1.65, 2.15), (1.78, 1.16)]
        b.extrude_profile("spg_turret", spg_p, W * 0.76, camo, axis="X", center=(0.0, 0.65, 0.0), bevel=0.05, taper_ends=0.90)
        b.box("mantlet", (0.0, -0.78, 1.74), (0.68, 0.42, 0.44), dark, bevel=0.03)
        b.cyl("howitzer_brl", (0.0, -2.95, 1.92), 0.072, 0.098, 4.65, dark, segs=18, rot=(1.48, 0.0, 0.0))
        b.cyl("fume_ext", (0.0, -2.35, 1.86), 0.135, 0.135, 0.64, camo, segs=16, rot=(1.48, 0.0, 0.0))
        b.box("muzzle_brake", (0.0, -5.32, 2.12), (0.28, 0.42, 0.22), dark, rot=(1.48 - math.pi * 0.5, 0.0, 0.0), bevel=0.02)
        # Front barrel travel-lock A-frame + rear recoil spades
        b.tube_path("trav_lock", [(-0.36, -2.25, 1.05), (0.0, -2.25, 1.76), (0.36, -2.25, 1.05)], 0.045, dark, segs=8)
        for sx in (-0.82, 0.82):
            b.box(f"spade_{sx:+.2f}", (sx, hy + 0.22, 0.56), (0.48, 0.22, 0.72), dark, rot=(0.35, 0.0, 0.0), bevel=0.02)
            b.tube_path(f"sp_arm_{sx:+.2f}", [(sx, hy - 0.18, 0.74), (sx, hy + 0.22, 0.56)], 0.065, dark, segs=8)
        b.cyl("cupola", (0.46, 0.95, 2.24), 0.26, 0.28, 0.24, dark, segs=16)
        b.cyl("mg_pin", (0.46, 0.78, 2.36), 0.035, 0.04, 0.18, dark, segs=8)
        b.cyl("aahmg", (0.46, 0.35, 2.42), 0.024, 0.032, 0.95, dark, segs=8, rot=(math.pi * 0.5, 0.0, 0.0))
        return

    if item_id == "mil-mortar-carrier":
        # 120mm Tracked Self-Propelled Gun-Mortar with compact rear-sloped turret & short thick mortar barrel!
        b.extrude_profile("m_turret", [(-0.85, 1.08), (-0.52, 1.82), (0.92, 1.82), (1.05, 1.14)], W * 0.62, camo, axis="X", center=(0.0, 0.22, 0.0), bevel=0.04)
        b.cyl("mortar_brl", (0.0, -1.25, 2.02), 0.075, 0.095, 2.25, dark, segs=16, rot=(1.05, 0.0, 0.0))
        b.box("ammo_box", (0.0, 1.32, 1.56), (1.35, 0.42, 0.42), dark, bevel=0.02)
        return

    # MBT (`mil-mbt-main`, `mil-mbt-desert`), SPAAG, Mine-Clearer, Tracked IFV — elevated armor details!
    tur_w = W * (0.56 if "ifv" in item_id else 0.72)
    tw_h = tur_w * 0.5
    tur_p = [(-1.28, 1.10), (-0.68, 1.76), (1.18, 1.76), (1.36, 1.18)]
    b.extrude_profile("turret", tur_p, tur_w, camo, axis="X", center=(0.0, -0.05, 0.0), bevel=0.05, taper_ends=0.82)
    # Angled arrowhead composite cheek ERA blocks + smoke grenade dischargers + rear turret bustle rack + commander sight!
    for sx in (-1.0, 1.0):
        b.box(f"cheek_era_{sx:+.0f}", (sx * (tw_h * 0.76), -0.82, 1.48), (0.42, 0.78, 0.42), camo, rot=(0.0, 0.0, sx * 0.45), bevel=0.025)
        for si in range(4):
            b.cyl(f"smk_{sx:+.0f}_{si}", (sx * (tw_h * 0.92), -0.35 + si * 0.14, 1.56), 0.036, 0.036, 0.24, dark, segs=8, rot=(1.05, 0.0, sx * -0.35))
    b.box("bustle_rack", (0.0, 1.42, 1.52), (tur_w * 0.86, 0.48, 0.34), dark, bevel=0.02)
    b.cyl("cupola", (0.38, 0.32, 1.84), 0.26, 0.28, 0.24, dark, segs=16)
    b.cyl("citv_sight", (-0.36, 0.18, 1.86), 0.14, 0.16, 0.30, dark, segs=14)
    b.cyl("mg_pin", (0.38, 0.16, 1.96), 0.035, 0.04, 0.18, dark, segs=8)
    b.cyl("rws_mg", (0.38, -0.25, 2.02), 0.022, 0.030, 0.92, dark, segs=8, rot=(math.pi * 0.5, 0.0, 0.0))

    if item_id == "mil-spaag-twin":
        for bx in (-0.24, 0.24):
            b.cyl(f"aa_brl_{bx:+.1f}", (bx, -1.65, 1.85), 0.045, 0.06, 2.25, dark, segs=12, rot=(1.18, 0.0, 0.0))
        b.cyl("rad_mast", (0.0, 0.95, 1.96), 0.11, 0.15, 0.46, dark, segs=12)
        b.box("radar_dish", (0.0, 0.95, 2.18), (0.98, 0.18, 0.46), steel, bevel=0.02)
    elif item_id == "mil-mine-clearer":
        b.cyl("mine_roller", (0.0, -hy - 0.55, 0.44), 0.42, 0.42, W * 0.98, steel, segs=18, rot=(0.0, math.pi * 0.5, 0.0))
        for sx in (-0.95, 0.95):
            b.tube_path(f"marm_{sx:+.2f}", [(sx * 0.85, -hy + 0.45, 0.68), (sx, -hy - 0.55, 0.44)], 0.09, dark, segs=8)
    else:
        brl_len = 2.45 if "ifv" in item_id else 3.65
        b.cyl("main_gun", (0.0, -brl_len * 0.5 - 0.68, 1.50), 0.045 if "ifv" in item_id else 0.068, 0.065 if "ifv" in item_id else 0.090, brl_len, dark, segs=18, rot=(math.pi * 0.5, 0.0, 0.0))
        b.cyl("fume_ext", (0.0, -brl_len * 0.36 - 0.68, 1.50), 0.125, 0.125, 0.58, camo, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
        if item_id == "mil-mbt-desert":
            # Differentiate desert MBT with rear slat-cage RPG armor & extra twin fuel drums!
            for dx in (-0.52, 0.52):
                b.box(f"dbrk_{dx:+.2f}", (dx, hy, 1.02), (0.56, 0.44, 0.14), dark, bevel=0.01)
                b.cyl(f"drum_{dx:+.2f}", (dx, hy + 0.18, 1.08), 0.22, 0.22, 0.72, camo, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
            for sx in (-1.05, 1.05):
                b.box(f"sstrut_{sx:+.2f}", (sx, hy + 0.12, 1.02), (0.08, 0.52, 0.12), dark)
            b.box("slat_cage", (0.0, hy + 0.34, 1.02), (W * 0.88, 0.08, 0.56), dark, bevel=0.01)


def _build_bunker_asset(b: HDSceneBuilder, item_id: str, size: tuple[float, float, float]) -> None:
    tx, ty, tz = size
    camo, dark, steel, _, glass = _mil_mats(b)
    conc = b.pbr_mat("conc", "ph_concrete_wall_008_neutral", tint="#747a82", metallic=0.0, roughness=0.88, normal_strength=1.15)
    conc_d = b.pbr_mat("conc_d", "ph_concrete_wall_008_neutral", tint="#555b63", metallic=0.0, roughness=0.90, normal_strength=1.20)
    olive_st = b.pbr_mat("olive_st", "ph_green_metal_rust_neutral", tint="#485642", metallic=0.38, roughness=0.64, normal_strength=0.95)
    sand = b.pbr_mat("sand", "ph_caban_neutral", tint="#b29a72", metallic=0.0, roughness=0.90, normal_strength=1.10)
    white = b.pbr_mat("radome", "detail_painted", tint="#e4eaf0", roughness=0.34)

    if item_id == "mil-bunker-radar-dome":
        # Complete rebuild: heavy octagonal armored concrete bunker with sloped buttresses, recessed blast door,
        # blast vents, exterior access stairs, parapet ring & genuine faceted geodesic paneled radome!
        b.cyl("plinth", (0.0, 0.0, ty * 0.04), tx * 0.49, tx * 0.52, ty * 0.08, conc, segs=8)
        b.cyl("bunker_oct", (0.0, 0.0, ty * 0.26), tx * 0.40, tx * 0.47, ty * 0.40, conc, segs=8)
        # 4 armored sloped buttress ribs around perimeter
        for bi in range(4):
            a = bi * math.pi * 0.5 + math.pi * 0.25
            b.box(f"but_{bi}", (math.cos(a) * tx * 0.41, math.sin(a) * tx * 0.41, ty * 0.24), (tx * 0.10, tx * 0.18, ty * 0.36), conc, rot=(0.0, 0.0, a), bevel=0.02)
        # Recessed steel armored blast door with frame & locking wheel on -Y face
        b.box("door_frame", (0.0, -tx * 0.43, ty * 0.20), (tx * 0.22, 0.14, ty * 0.30), dark, bevel=0.02)
        b.box("blast_door", (0.0, -tx * 0.45, ty * 0.20), (tx * 0.16, 0.08, ty * 0.26), steel, bevel=0.015)
        b.cyl("door_stem", (tx * 0.04, -tx * 0.45 - 0.03, ty * 0.20), 0.025, 0.025, 0.09, dark, segs=10, rot=(math.pi * 0.5, 0.0, 0.0))
        b.cyl("door_wheel", (tx * 0.04, -tx * 0.45 - 0.055, ty * 0.20), 0.08, 0.08, 0.04, dark, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
        # Side blast-shielded intake vent louvers & exterior steel access stair
        b.box("vent_hood", (tx * 0.42, 0.0, ty * 0.28), (0.18, tx * 0.24, ty * 0.16), dark, bevel=0.02)
        for si in range(6):
            b.box(f"st_{si}", (-tx * 0.44, -tx * 0.24 + si * (tx * 0.09), ty * (0.08 + si * 0.065)), (tx * 0.14, tx * 0.09, 0.04), steel, bevel=0.008)
        # Concrete parapet deck + bolted steel radome collar ring
        b.cyl("parapet", (0.0, 0.0, ty * 0.48), tx * 0.42, tx * 0.42, ty * 0.07, conc, segs=8)
        b.cyl("collar", (0.0, 0.0, ty * 0.54), tx * 0.34, tx * 0.36, ty * 0.08, dark, segs=24)
        # Genuine faceted geodesic triangulated radome sphere with dark structural panel seams!
        rad_r = tx * 0.35
        rad_c = Vector((0.0, 0.0, ty * 0.74))
        bm_g = bmesh.new()
        bmesh.ops.create_icosphere(bm_g, subdivisions=2, radius=rad_r)
        for v in bm_g.verts:
            if v.co.z < -rad_r * 0.55:
                v.co.z = -rad_r * 0.55
            v.co += rad_c
        b._finish_bm(bm_g, "geodesic_radome", white, smooth=False, sharp_angle_deg=10.0)
        # Subtle meridian structural ribs accenting geodesic dome
        for ri in range(6):
            a = (math.pi * ri) / 6.0
            pts = [(math.cos(a) * math.cos(el) * (rad_r * 1.01), math.sin(a) * math.cos(el) * (rad_r * 1.01), rad_c.z + math.sin(el) * (rad_r * 1.01)) for el in [math.radians(d) for d in range(-30, 91, 15)]]
            b.tube_path(f"grib_{ri}", pts, max(0.015, tx * 0.006), steel, segs=5)
        return

    if item_id == "mil-trench-sandbag":
        for row in range(4):
            for col_i in range(7):
                sx = -tx * 0.42 + (tx * 0.84 * col_i) / 6.0 + (0.08 if row % 2 else 0.0)
                b.sphere(f"bag_{row}_{col_i}", (sx, 0.0, 0.16 + row * 0.24), (0.34, 0.24, 0.14), sand, segs=12, rings=8)
    elif item_id == "mil-dragons-teeth":
        b.box("apron", (0.0, 0.0, 0.04), (3.4, 1.55, 0.08), conc, bevel=0.015)
        for ix in (-1.35, -0.45, 0.45, 1.35):
            for iy in (-0.42, 0.42):
                b.cyl(f"tooth_{ix:+.2f}_{iy:+.2f}", (ix + (0.18 if iy > 0 else 0.0), iy, 0.48), 0.05, 0.38, 0.88, conc, segs=4, bevel_caps=0.02)
    elif item_id == "mil-watchtower-guard":
        for sx in (-tx * 0.36, tx * 0.36):
            for sy in (-tz * 0.36, tz * 0.36):
                b.cyl(f"post_{sx:+.1f}_{sy:+.1f}", (sx, sy, ty * 0.38), 0.07, 0.09, ty * 0.76, steel, segs=10)
        b.box("cabin", (0.0, 0.0, ty * 0.78), (tx * 0.88, tz * 0.88, ty * 0.26), camo, bevel=0.03)
        b.box("win", (0.0, 0.0, ty * 0.82), (tx * 0.90, tz * 0.90, ty * 0.11), glass, bevel=0.01)
        b.cyl("roof", (0.0, 0.0, ty * 0.96), 0.08, tx * 0.66, ty * 0.14, steel, segs=4)
    elif item_id in ("mil-tent-command", "mil-tent-medical"):
        tmat = b.pbr_mat("tent", "detail_fabric", tint="#f1f5f9", metallic=0.0, roughness=0.80) if "medical" in item_id else camo
        b.box("groundsheet", (0.0, 0.0, 0.04), (tx * 0.96, tz * 0.96, 0.08), dark, bevel=0.015)
        prof = [(-tx * 0.45, 0.06), (tx * 0.45, 0.06), (tx * 0.42, ty * 0.58), (0.0, ty * 0.96), (-tx * 0.42, ty * 0.58)]
        b.extrude_profile("tent_body", prof, tz * 0.88, tmat, axis="Y", bevel=0.06)
        b.box("door_open", (0.0, -tz * 0.45, ty * 0.34), (tx * 0.28, 0.06, ty * 0.56), dark, bevel=0.015)
        b.box("ridge_cap", (0.0, 0.0, ty * 0.96), (0.28, tz * 0.92, 0.08), dark, bevel=0.02)
        for sy in (-tz * 0.24, tz * 0.24):
            b.box(f"swin_{sy:+.2f}", (0.0, sy, ty * 0.38), (tx * 0.90, tz * 0.22, ty * 0.22), glass, bevel=0.01)
            for sx in (-1.0, 1.0):
                b.tube_path(f"guy_{sx:+.0f}_{sy:+.2f}", [(sx * tx * 0.42, sy, ty * 0.56), (sx * tx * 0.54, sy, 0.04)], 0.015, steel, segs=6)
        if "medical" in item_id:
            red = b.pbr_mat("rc", "detail_painted", tint="#dc2626")
            b.box("ch", (0.0, -tz * 0.45, ty * 0.74), (0.68, 0.04, 0.18), red)
            b.box("cv", (0.0, -tz * 0.45, ty * 0.74), (0.18, 0.04, 0.68), red)
    elif item_id == "mil-hesco-wall":
        soil_m = b.pbr_mat("hsoil", "soil_mulch", metallic=0.0, roughness=0.92)
        for ci in range(4):
            cx = -tx * 0.36 + ci * (tx * 0.24)
            b.box(f"cell_{ci}", (cx, 0.0, ty * 0.46), (tx * 0.23, tz * 0.88, ty * 0.88), sand, bevel=0.03)
            b.box(f"earth_{ci}", (cx, 0.0, ty * 0.89), (tx * 0.21, tz * 0.82, ty * 0.08), soil_m, bevel=0.02)
            for rz in (0.22, 0.52, 0.80):
                b.box(f"wire_{ci}_{rz:.2f}", (cx, 0.0, ty * rz), (tx * 0.24, tz * 0.92, 0.03), steel)
    elif item_id == "mil-shelter-iso":
        b.box("shell", (0.0, 0.0, ty * 0.48), (tx * 0.90, tz * 0.90, ty * 0.84), b.pbr_mat("iso_c", "corrugated_steel", tint="#4b5a42"), bevel=0.04)
        for sx in (-tx * 0.45, tx * 0.45):
            for sy in (-tz * 0.45, tz * 0.45):
                b.box(f"cpost_{sx:+.2f}_{sy:+.2f}", (sx, sy, ty * 0.48), (0.14, 0.14, ty * 0.88), dark, bevel=0.015)
        b.box("hvac", (0.0, -tz * 0.45 - 0.10, ty * 0.52), (tx * 0.46, 0.30, ty * 0.44), dark, bevel=0.02)
        b.box("door", (tx * 0.46, 0.0, ty * 0.44), (0.06, tz * 0.26, ty * 0.68), camo, bevel=0.015)
        b.cyl("ant", (-tx * 0.28, tz * 0.30, ty * 1.15), 0.02, 0.03, ty * 0.60, steel, segs=8)
    elif item_id == "mil-revetment-u":
        b.box("pad", (0.0, 0.0, 0.08), (tx * 0.98, tz * 0.96, 0.16), conc_d, bevel=0.02)
        b.box("back_wall", (0.0, tz * 0.40, ty * 0.50), (tx * 0.96, tz * 0.16, ty * 0.92), conc, bevel=0.04)
        for sx in (-tx * 0.42, tx * 0.42):
            b.box(f"wing_{sx:+.2f}", (sx, 0.0, ty * 0.50), (tx * 0.14, tz * 0.92, ty * 0.92), conc, bevel=0.04)
            for by in (-tz * 0.30, 0.0, tz * 0.30):
                b.box(f"but_{sx:+.2f}_{by:+.2f}", (sx * 1.12, by, ty * 0.34), (tx * 0.08, tz * 0.08, ty * 0.62), conc_d, bevel=0.015)
        for bx in (-tx * 0.30, 0.0, tx * 0.30):
            b.box(f"bbut_{bx:+.2f}", (bx, tz * 0.49, ty * 0.34), (tx * 0.08, tz * 0.08, ty * 0.62), conc_d, bevel=0.015)
        b.box("top_coping", (0.0, tz * 0.40, ty * 0.96), (tx * 0.98, tz * 0.20, ty * 0.06), olive_st, bevel=0.01)
    elif item_id == "mil-checkpoint-bar":
        b.box("chk_pad", (0.0, 0.0, 0.04), (tx * 0.98, tz * 0.92, 0.08), conc_d, bevel=0.015)
        b.box("booth", (-tx * 0.32, 0.0, ty * 0.46), (tx * 0.34, tz * 0.62, ty * 0.86), camo, bevel=0.03)
        b.box("booth_win", (-tx * 0.32, -tz * 0.32, ty * 0.62), (tx * 0.26, 0.05, ty * 0.32), glass, bevel=0.01)
        b.box("booth_roof", (-tx * 0.32, 0.0, ty * 0.89), (tx * 0.42, tz * 0.74, 0.14), dark, bevel=0.02)
        b.box("gate_post", (-tx * 0.06, 0.0, ty * 0.26), (0.28, 0.28, ty * 0.52), b.pbr_mat("hz", "hazard_red"), bevel=0.02)
        b.box("boom", (tx * 0.22, -0.14, ty * 0.40), (tx * 0.56, 0.06, 0.10), b.pbr_mat("hz2", "hazard_red"), bevel=0.01)
        b.box("jersey", (tx * 0.36, tz * 0.28, 0.36), (tx * 0.28, 0.42, 0.72), conc, bevel=0.04)
    elif item_id == "mil-comm-tower-mil":
        for i in range(4):
            a = i * math.pi * 0.5 + math.pi * 0.25
            b.tube_path(f"leg_{i}", [(math.cos(a) * tx * 0.42, math.sin(a) * tz * 0.42, 0.0), (math.cos(a) * tx * 0.12, math.sin(a) * tz * 0.12, ty * 0.92)], [0.06, 0.04], steel, segs=8)
        for li, frac in enumerate((0.20, 0.44, 0.68, 0.90)):
            r_x = tx * (0.42 + (0.12 - 0.42) * (frac / 0.92))
            r_z = tz * (0.42 + (0.12 - 0.42) * (frac / 0.92))
            ring_pts = [(math.cos(i * math.pi * 0.5 + math.pi * 0.25) * r_x, math.sin(i * math.pi * 0.5 + math.pi * 0.25) * r_z, ty * frac) for i in range(5)]
            b.tube_path(f"lring_{li}", ring_pts, 0.032, steel, segs=6)
            if li > 0:
                pf = (0.20, 0.44, 0.68, 0.90)[li - 1]
                prx = tx * (0.42 + (0.12 - 0.42) * (pf / 0.92))
                prz = tz * (0.42 + (0.12 - 0.42) * (pf / 0.92))
                for i in range(4):
                    a0 = i * math.pi * 0.5 + math.pi * 0.25
                    a1 = (i + 1) * math.pi * 0.5 + math.pi * 0.25
                    b.tube_path(f"xbr_{li}_{i}", [(math.cos(a0) * prx, math.sin(a0) * prz, ty * pf), (math.cos(a1) * r_x, math.sin(a1) * r_z, ty * frac)], 0.022, steel, segs=5)
        b.box("top_plat", (0.0, 0.0, ty * 0.91), (tx * 0.28, tz * 0.28, 0.08), dark, bevel=0.01)
        b.box("dish_brk", (0.0, -0.14, ty * 0.82), (0.14, 0.28, 0.14), dark, bevel=0.01)
        b.cyl("dish", (0.0, -0.25, ty * 0.82), 0.42, 0.08, 0.22, white, segs=20, rot=(math.pi * 0.5, 0.0, 0.0))
    elif item_id == "mil-bunker-hangar":
        # Hardened Aircraft Shelter (HAS) with external concrete arch ribs, twin sliding armored blast doors & jet-blast exhaust baffle!
        arch = [(math.cos(math.pi * k / 14.0) * tx * 0.48, math.sin(math.pi * k / 14.0) * ty * 0.84 + ty * 0.14) for k in range(15)] + [(-tx * 0.48, 0.0), (tx * 0.48, 0.0)]
        b.extrude_profile("vault", arch, tz * 0.92, conc, axis="Y", bevel=0.05)
        for ri in range(5):
            ry = -tz * 0.40 + (tz * 0.80 * ri) / 4.0
            b.tube_path(f"arib_{ri}", [(x * 1.02, ry, z + 0.04) for x, z in arch[:-2]], max(0.08, tx * 0.025), conc_d, segs=8)
        b.box("door_frame", (0.0, -tz * 0.47, ty * 0.38), (tx * 0.76, 0.18, ty * 0.72), conc_d, bevel=0.02)
        for sx in (-tx * 0.17, tx * 0.17):
            b.box(f"bdoor_{sx:+.2f}", (sx, -tz * 0.49, ty * 0.36), (tx * 0.32, 0.12, ty * 0.64), olive_st, bevel=0.015)
        b.box("exhaust_baffle", (0.0, tz * 0.46 + 0.10, ty * 0.30), (tx * 0.46, 0.36, ty * 0.44), dark, bevel=0.02)
    elif item_id == "mil-bunker-ammo":
        soil_m = b.pbr_mat("berm", "ph_farm_furrows", tint="#6e5a42", metallic=0.0, roughness=0.92, normal_strength=1.25)
        arch = [(math.cos(math.pi * k / 12.0) * tx * 0.48, math.sin(math.pi * k / 12.0) * ty * 0.78 + ty * 0.12) for k in range(13)] + [(-tx * 0.48, 0.0), (tx * 0.48, 0.0)]
        b.extrude_profile("berm_vault", arch, tz * 0.86, soil_m, axis="Y", bevel=0.06)
        b.box("headwall", (0.0, -tz * 0.44, ty * 0.46), (tx * 0.98, 0.26, ty * 0.88), conc, bevel=0.03)
        b.box("door_recess", (0.0, -tz * 0.48, ty * 0.34), (tx * 0.42, 0.16, ty * 0.60), conc_d, bevel=0.02)
        b.box("door", (0.0, -tz * 0.50, ty * 0.34), (tx * 0.34, 0.10, ty * 0.54), olive_st, bevel=0.015)
        b.box("hazard_bar", (0.0, -tz * 0.44 - 0.13, ty * 0.68), (tx * 0.56, 0.08, ty * 0.09), b.pbr_mat("hzy", "hazard_yellow"), bevel=0.01)
        b.cyl("vent_st", (0.0, tz * 0.18, ty * 0.96), 0.14, 0.16, ty * 0.35, dark, segs=12)
    elif item_id == "mil-bunker-pillbox":
        b.cyl("plinth", (0.0, 0.0, ty * 0.06), tx * 0.50, tx * 0.53, ty * 0.12, conc_d, segs=8)
        b.cyl("pill_body", (0.0, 0.0, ty * 0.44), tx * 0.42, tx * 0.48, ty * 0.72, conc, segs=8)
        b.cyl("pill_cap", (0.0, 0.0, ty * 0.86), tx * 0.48, tx * 0.52, ty * 0.18, conc_d, segs=8)
        for ai in range(3):
            a = -math.pi * 0.5 + (ai - 1) * 0.85
            b.box(f"slit_{ai}", (math.cos(a) * tx * 0.43, math.sin(a) * tx * 0.43, ty * 0.56), (tx * 0.26, 0.16, ty * 0.16), dark, rot=(0.0, 0.0, a + math.pi * 0.5), bevel=0.015)
            b.box(f"shood_{ai}", (math.cos(a) * tx * 0.47, math.sin(a) * tx * 0.47, ty * 0.66), (tx * 0.30, 0.18, ty * 0.05), olive_st, rot=(0.0, 0.0, a + math.pi * 0.5), bevel=0.01)
    elif item_id == "mil-bunker-command":
        b.box("plinth", (0.0, 0.0, ty * 0.06), (tx * 1.00, tz * 0.94, ty * 0.12), conc_d, bevel=0.02)
        b.box("body", (0.0, 0.0, ty * 0.44), (tx * 0.92, tz * 0.86, ty * 0.76), conc, bevel=0.05)
        b.box("roof", (0.0, 0.0, ty * 0.86), (tx * 1.00, tz * 0.94, ty * 0.14), conc_d, bevel=0.03)
        b.box("entry_hood", (-tx * 0.28, -tz * 0.48, ty * 0.36), (tx * 0.30, tz * 0.22, ty * 0.64), olive_st, bevel=0.02)
        b.box("obs_slit", (tx * 0.16, -tz * 0.44, ty * 0.56), (tx * 0.40, 0.12, ty * 0.16), glass, bevel=0.01)
        b.box("obs_hood", (tx * 0.16, -tz * 0.48, ty * 0.66), (tx * 0.44, 0.18, ty * 0.06), olive_st, bevel=0.01)
        b.box("hvac_unit", (tx * 0.48, tz * 0.12, ty * 0.32), (tx * 0.14, tz * 0.32, ty * 0.38), dark, bevel=0.02)
        for ax in (-tx * 0.25, 0.0, tx * 0.25):
            b.cyl(f"ant_{ax:+.2f}", (ax, tz * 0.24, ty * 1.15), 0.03, 0.04, ty * 0.56, steel, segs=8)
    elif item_id == "mil-bunker-artillery":
        b.box("floor", (0.0, 0.0, 0.08), (tx * 0.98, tz * 0.96, 0.16), conc_d, bevel=0.02)
        b.box("rear_w", (0.0, tz * 0.36, ty * 0.48), (tx * 0.92, tz * 0.22, ty * 0.88), conc, bevel=0.04)
        for sx in (-tx * 0.40, tx * 0.40):
            b.box(f"side_{sx:+.2f}", (sx, 0.0, ty * 0.48), (tx * 0.18, tz * 0.88, ty * 0.88), conc, bevel=0.04)
            b.box(f"wing_f_{sx:+.2f}", (sx * 1.05, -tz * 0.46, ty * 0.36), (tx * 0.14, tz * 0.26, ty * 0.64), conc_d, rot=(0.0, 0.0, sx * -0.14), bevel=0.02)
        b.box("casemate_roof", (0.0, tz * 0.08, ty * 0.90), (tx * 1.00, tz * 0.80, ty * 0.18), conc_d, bevel=0.04)
        b.box("blast_fascia", (0.0, -tz * 0.32, ty * 0.88), (tx * 0.96, 0.12, ty * 0.14), olive_st, bevel=0.02)
    else:  # bunker: reinforced concrete sloped-wall firing bunker with sandbag parapet, firing slit & armored door
        b.box("plinth", (0.0, 0.0, ty * 0.05), (tx * 0.98, tz * 0.94, ty * 0.10), conc_d, bevel=0.02)
        b.box("bunker_body", (0.0, 0.0, ty * 0.44), (tx * 0.90, tz * 0.86, ty * 0.80), conc, bevel=0.06)
        b.box("roof_slab", (0.0, 0.0, ty * 0.88), (tx * 1.00, tz * 0.96, ty * 0.16), conc_d, bevel=0.04)
        b.box("embrasure", (0.0, -tz * 0.44, ty * 0.56), (tx * 0.56, 0.16, ty * 0.18), dark, bevel=0.02)
        b.box("emb_hood", (0.0, -tz * 0.48, ty * 0.68), (tx * 0.62, 0.16, ty * 0.06), olive_st, bevel=0.01)
        b.box("side_door", (tx * 0.46, tz * 0.10, ty * 0.36), (0.10, tz * 0.28, ty * 0.58), olive_st, bevel=0.015)
        for bi in range(6):
            b.sphere(f"sb_{bi}", (-tx * 0.38 + bi * tx * 0.152, -tz * 0.50, ty * 0.14), (tx * 0.095, tz * 0.08, ty * 0.10), sand, segs=10, rings=6)


def _build_warship_asset(b: HDSceneBuilder, item_id: str) -> None:
    naval, dark, steel, _, glass = _mil_mats(b, naval=True)
    red_wl = b.pbr_mat("wl", "detail_painted", tint="#8c1d18", roughness=0.46)
    white = b.pbr_mat("white", "detail_painted", tint="#f1f5f9", roughness=0.30)
    red_c = b.pbr_mat("red_c", "detail_painted", tint="#dc2626", roughness=0.32)
    blue_c = b.pbr_mat("blue_c", "detail_painted", tint="#1d4ed8", roughness=0.32)
    orange_c = b.pbr_mat("org_c", "detail_painted", tint="#ea580c", roughness=0.34)
    deck_g = b.pbr_mat("deck_g", "detail_metal", tint="#424d5a", metallic=0.48, roughness=0.64)

    def _flared_warship_hull(L: float, W: float, hull_mat: bpy.types.Material, *, square_stern: bool = False) -> None:
        """True 3D multi-station lofted curved stealth warship hull with raked flared bow & tumblehome sides!"""
        from hd_vehicles import _loft_sculpted_car_body

        hy = L * 0.5
        hw = W * 0.5
        sw = 0.86 if square_stern else 0.70
        lo_st = [
            (-hy * 0.94, 0.04, 0.18, 0.34, 0.36, 0.04, 0.08, 0.06),
            (-hy * 0.52, 0.00, 0.17, 0.34, 0.36, hw * 0.42, hw * 0.70, hw * 0.68),
            (-hy * 0.12, 0.00, 0.17, 0.34, 0.36, hw * 0.72, hw * 0.90, hw * 0.88),
            ( hy * 0.62, 0.00, 0.17, 0.34, 0.36, hw * 0.70, hw * 0.88, hw * 0.86),
            ( hy * 0.96, 0.06, 0.20, 0.34, 0.36, hw * sw * 0.76, hw * sw * 0.92, hw * sw * 0.90),
        ]
        _loft_sculpted_car_body(b, "wl", lo_st, red_wl, subsurf=1)
        hi_st = [
            (-hy * 1.00, 0.34, 0.70, 1.12, 1.14, 0.05, 0.10, 0.08),
            (-hy * 0.54, 0.34, 0.68, 1.06, 1.08, hw * 0.70, hw * 0.88, hw * 0.84),
            (-hy * 0.12, 0.34, 0.68, 1.02, 1.04, hw * 0.90, hw * 1.00, hw * 0.94),
            ( hy * 0.64, 0.34, 0.68, 1.02, 1.04, hw * 0.88, hw * 0.98, hw * 0.92),
            ( hy * 0.99, 0.34, 0.68, 1.02, 1.04, hw * sw * 0.92, hw * sw * 0.98, hw * sw * 0.94),
        ]
        _loft_sculpted_car_body(b, "hull", hi_st, hull_mat, subsurf=1)
        p_dk = [(0.0, -hy * 0.94), (hw * 0.78, -hy * 0.44), (hw * 0.90, hy * 0.78), (hw * sw * 0.88, hy * 0.96), (-hw * sw * 0.88, hy * 0.96), (-hw * 0.90, hy * 0.78), (-hw * 0.78, -hy * 0.44)]
        b.extrude_profile("deck", p_dk, 0.05, deck_g, axis="Z", center=(0.0, 0.0, 1.03), bevel=0.015)

    if item_id in ("mil-ship-sub-nuclear", "mil-ship-sub-diesel"):
        is_nuc = item_id == "mil-ship-sub-nuclear"
        sub_hull_m = b.pbr_mat("sub_hull_m", "ph_blue_metal_plate_neutral", tint="#2b333d" if is_nuc else "#232a32", metallic=0.42, roughness=0.46, normal_strength=0.65)
        bronze = b.pbr_mat("prop_bronze", "detail_metal", tint="#b5833a", metallic=0.90, roughness=0.28)
        L_s = 4.65 if is_nuc else 3.35
        r_hull = 0.68 if is_nuc else 0.62
        prof = [
            (0.02, -L_s),
            (r_hull * 0.68, -L_s * 0.88),
            (r_hull * 0.96, -L_s * 0.62),
            (r_hull, -L_s * 0.20),
            (r_hull * 0.96, L_s * 0.36),
            (r_hull * 0.56, L_s * 0.76),
            (0.14, L_s * 0.96),
            (0.04, L_s),
        ]
        b.lathe("sub_hull", prof, (0.0, 0.0, r_hull + 0.06), sub_hull_m, segs=32, rot=(math.pi * 0.5, 0.0, 0.0))
        # Tapered hydro-streamlined conning tower (sail) with recessed bridge alcove & masts
        sail_y = -L_s * (0.40 if is_nuc else 0.24)
        b.extrude_profile("sail", [(-0.74, 0.0), (0.86, 0.0), (0.64, 1.08), (-0.44, 1.08)], 0.34, sub_hull_m, axis="X", center=(0.0, sail_y, r_hull * 1.62), bevel=0.05)
        b.box("bridge_win", (0.0, sail_y - 0.52, r_hull * 1.62 + 0.84), (0.28, 0.08, 0.14), glass, bevel=0.01)
        # Forward diving planes (fairwater planes on SSBN vs retractable bow hydroplanes on SSK!)
        if is_nuc:
            b.extrude_profile("sail_planes", [(0.0, -0.18), (0.88, 0.02), (0.84, 0.24), (0.0, 0.22), (-0.84, 0.24), (-0.88, 0.02)], 0.05, sub_hull_m, axis="Z", center=(0.0, sail_y - 0.12, r_hull * 1.62 + 0.66), bevel=0.01)
            # Prominent raised SSBN dorsal ballistic-missile turtleback casing with 12 recessed SLBM hatch circles!
            b.box("slbm_casing", (0.0, 0.65, r_hull * 1.56), (0.98, 3.10, 0.44), sub_hull_m, bevel=0.12)
            for row in range(6):
                hy_h = -0.52 + row * 0.46
                for sx in (-0.25, 0.25):
                    b.cyl(f"silo_{row}_{sx:+.2f}", (sx, hy_h, r_hull * 1.56 + 0.225), 0.15, 0.16, 0.04, steel, segs=14)
            # Shrouded pump-jet propulsor ring at stern
            b.cyl("pumpjet", (0.0, L_s * 0.94, r_hull + 0.06), 0.36, 0.42, 0.38, dark, segs=24, rot=(math.pi * 0.5, 0.0, 0.0))
            for my, mh in ((-0.20, 0.72), (0.14, 0.54)):
                b.cyl(f"scope_{my:+.2f}", (0.0, sail_y + my, r_hull * 1.62 + 1.08 + mh * 0.5), 0.032, 0.042, mh, steel, segs=10)
        else:
            # SSK Diesel-electric hunter-killer: low sleek sonar bow, bow hydroplanes, tall snorkel/radar/periscope array & 7-blade bronze screw!
            b.extrude_profile("bow_planes", [(0.0, -0.14), (0.72, 0.04), (0.68, 0.22), (0.0, 0.18), (-0.68, 0.22), (-0.72, 0.04)], 0.045, sub_hull_m, axis="Z", center=(0.0, -L_s * 0.68, r_hull + 0.22), bevel=0.01)
            for my, mh, mr in ((-0.22, 0.92, 0.03), (0.02, 1.15, 0.045), (0.26, 0.68, 0.035)):
                b.cyl(f"mast_{my:+.2f}", (0.0, sail_y + my, r_hull * 1.62 + 1.08 + mh * 0.5), mr, mr * 1.1, mh, steel, segs=10)
            b.box("radar_head", (0.0, sail_y + 0.02, r_hull * 1.62 + 2.24), (0.32, 0.12, 0.14), steel, bevel=0.015)
            # Exposed 7-blade skewed bronze propeller rooted solidly in hub cone
            b.cyl("prop_hub", (0.0, L_s * 0.99, r_hull + 0.06), 0.10, 0.04, 0.24, bronze, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
            for bi in range(7):
                a = (2.0 * math.pi * bi) / 7.0
                b.box(f"pbl_{bi}", (math.cos(a) * 0.20, L_s * 1.01, r_hull + 0.06 + math.sin(a) * 0.20), (0.34, 0.05, 0.11), bronze, rot=(0.35, -a, 0.0), bevel=0.01)
        # Cruciform stern control surfaces with end-plate pods
        b.extrude_profile("stern_h", [(0.0, -0.22), (0.72, 0.04), (0.72, 0.28), (0.0, 0.28), (-0.72, 0.28), (-0.72, 0.04)], 0.055, sub_hull_m, axis="Z", center=(0.0, L_s * 0.86, r_hull + 0.06), bevel=0.01)
        b.extrude_profile("stern_v", [(-0.22, -0.68), (0.28, -0.68), (0.28, 0.68), (-0.08, 0.68)], 0.055, sub_hull_m, axis="X", center=(0.0, L_s * 0.86, r_hull + 0.06), bevel=0.01)
        return

    if item_id in ("carrier", "mil-ship-lhd"):
        is_car = item_id == "carrier"
        L, W = (9.2, 2.95) if is_car else (8.0, 2.45)
        hy = L * 0.5
        hull_p = [(0.0, -hy), (W * 0.36, -hy * 0.65), (W * 0.40, hy * 0.85), (W * 0.34, hy), (-W * 0.34, hy), (-W * 0.40, hy * 0.85), (-W * 0.36, -hy * 0.65)]
        b.extrude_profile("lower", hull_p, 0.42, red_wl, axis="Z", center=(0.0, 0.0, 0.21), bevel=0.04)
        b.extrude_profile("upper", hull_p, 0.86, naval, axis="Z", center=(0.0, 0.0, 0.84), bevel=0.05)
        deck_p = [(-W * 0.44, -hy), (W * 0.44, -hy), (W * 0.50, hy * 0.2), (W * 0.48, hy), (-W * 0.48, hy), (-W * 0.56, hy * 0.1)] if is_car else [(-W * 0.48, -hy), (W * 0.48, -hy), (W * 0.48, hy), (-W * 0.48, hy)]
        b.extrude_profile("flight_deck", deck_p, 0.16, dark, axis="Z", center=(0.0, 0.0, 1.32), bevel=0.03)
        deck_mat = b.decal_mat("carrier_deck", "decal_carrier_deck.png", roughness=0.68, metallic=0.10, normal_prefix="asphalt", normal_strength=0.4)
        b.decal_plate("deck_markings", (0.0, 0.0, 1.400), W * 0.90, L * 0.96, 0.006, deck_mat, facing="+Z")
        # Multi-tier stealth island superstructure + recessed dual bridge decks + phased-array panels + lattice radar mast
        b.box("island", (W * 0.36, 0.55 if is_car else 0.15, 2.02), (0.58, 1.65 if is_car else 2.65, 1.32), naval, bevel=0.04)
        b.box("island_top", (W * 0.36, 0.62 if is_car else 0.15, 2.86), (0.44, 1.10 if is_car else 1.75, 0.42), naval, bevel=0.03)
        b.box("bridge_g", (W * 0.36, -0.28 if is_car else -1.18, 2.40), (0.60, 0.08, 0.18), glass, bevel=0.01)
        b.box("pri_fly", (W * 0.36, -0.02 if is_car else -0.68, 2.82), (0.48, 0.20, 0.16), glass, bevel=0.01)
        b.cyl("mast", (W * 0.36, 0.72, 3.42), 0.06, 0.14, 0.92, steel, segs=12)
        b.box("radar_bar", (W * 0.36, 0.72, 3.74), (0.68, 0.08, 0.18), steel, bevel=0.01)
        # Side aircraft deck elevators & safety sponsons
        for ey in (-1.4, 1.8):
            b.box(f"elev_{ey:+.1f}", (W * 0.49, ey, 1.32), (0.32, 0.88, 0.10), steel, bevel=0.015)
        if not is_car:
            b.cyl("mast_2", (W * 0.36, -0.45, 3.30), 0.05, 0.10, 0.82, steel, segs=10)
        return

    if item_id == "mil-ship-hovercraft":
        # Authentic LCAC Landing Craft Air Cushion: segmented pleated rubber hover skirt, recessed open cargo well,
        # bow/stern steel vehicle loading ramps, twin armored deckhouses & 4-blade shrouded ducted fans with rudders!
        b.box("rubber_skirt", (0.0, 0.0, 0.24), (2.46, 4.65, 0.48), dark, bevel=0.14)
        # Segmented finger cushion pleats along sides
        for fi in range(9):
            fy = -1.90 + fi * 0.475
            for sx in (-1.22, 1.22):
                b.cyl(f"pleat_{sx:+.2f}_{fi}", (sx, fy, 0.22), 0.10, 0.11, 0.44, dark, segs=10)
        b.box("hull_deck", (0.0, 0.0, 0.56), (2.38, 4.48, 0.18), naval, bevel=0.04)
        b.box("cargo_well", (0.0, -0.15, 0.67), (1.36, 3.45, 0.06), deck_g, bevel=0.01)
        # Sloped ribbed bow & stern loading ramps
        b.box("bow_ramp", (0.0, -2.30, 0.74), (1.38, 0.38, 0.46), steel, rot=(-0.42, 0.0, 0.0), bevel=0.02)
        b.box("stern_ramp", (0.0, 2.26, 0.72), (1.32, 0.28, 0.38), steel, rot=(0.35, 0.0, 0.0), bevel=0.02)
        # Twin side machinery & control deckhouses flanking the open vehicle well
        for sx in (-0.94, 0.94):
            b.box(f"sidehouse_{sx:+.2f}", (sx, -0.10, 0.94), (0.48, 2.95, 0.60), naval, bevel=0.03)
            b.box(f"intake_{sx:+.2f}", (sx, 0.85, 1.26), (0.44, 0.72, 0.26), dark, bevel=0.02)
        b.box("pilot_cab", (0.94, -1.05, 1.38), (0.50, 0.95, 0.40), naval, bevel=0.03)
        b.box("pilot_win", (0.94, -1.54, 1.42), (0.44, 0.06, 0.22), glass, bevel=0.01)
        b.cyl("radar_m", (-0.94, -0.95, 1.56), 0.04, 0.06, 0.64, steel, segs=10)
        b.box("radar_b", (-0.94, -0.95, 1.90), (0.52, 0.07, 0.09), white, bevel=0.01)
        # Twin smooth hollow aerodynamic ducted propeller shrouds + 4-blade propellers + dual steering rudder vanes!
        for sx in (-0.68, 0.68):
            shroud_pts = [(sx + math.cos(2.0 * math.pi * k / 24.0) * 0.50, 1.65, 1.22 + math.sin(2.0 * math.pi * k / 24.0) * 0.50) for k in range(25)]
            b.tube_path(f"shroud_f_{sx:+.2f}", [(p[0], p[1] - 0.14, p[2]) for p in shroud_pts], 0.065, naval, segs=10)
            b.tube_path(f"shroud_m_{sx:+.2f}", shroud_pts, 0.075, naval, segs=10)
            b.tube_path(f"shroud_r_{sx:+.2f}", [(p[0], p[1] + 0.14, p[2]) for p in shroud_pts], 0.065, naval, segs=10)
            b.cyl(f"hub_{sx:+.2f}", (sx, 1.65, 1.22), 0.11, 0.11, 0.46, dark, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
            for bi in range(4):
                a = bi * math.pi * 0.5 + 0.35
                b.box(f"fan_{sx:+.2f}_{bi}", (sx + math.cos(a) * 0.24, 1.64, 1.22 + math.sin(a) * 0.24), (0.42, 0.04, 0.09), steel, rot=(0.35, a, 0.0), bevel=0.006)
            for rx in (-0.18, 0.18):
                b.box(f"rud_{sx:+.2f}_{rx:+.2f}", (sx + rx, 1.96, 1.22), (0.04, 0.28, 0.82), naval, bevel=0.008)
        return

    if item_id == "mil-ship-missile-boat":
        for sx in (-0.68, 0.68):
            b.extrude_profile(f"demihull_{sx:+.2f}", [(0.0, -2.3), (0.28, -1.2), (0.30, 2.2), (-0.30, 2.2), (-0.28, -1.2)], 0.55, naval, axis="Z", center=(sx, 0.0, 0.28), bevel=0.04)
        b.box("bridge_deck", (0.0, 0.10, 0.68), (1.76, 3.6, 0.28), naval, bevel=0.04)
        b.extrude_profile("cabin", [(-0.9, 0.80), (1.2, 0.80), (0.9, 1.38), (-0.5, 1.38)], 1.24, naval, axis="X", bevel=0.04, taper_ends=0.78)
        b.box("launcher", (0.0, 1.35, 1.12), (1.25, 1.05, 0.52), dark, rot=(0.25, 0.0, 0.0), bevel=0.03)
        return

    if item_id == "mil-ship-hospital":
        # Peace-Ark style gleaming white Naval Hospital Ship: multi-deck ward superstructure, prominent red crosses
        # on BOTH hull sides, superstructure & aft helideck, orange lifeboats, twin radar masts & ZERO guns!
        L, W = 8.8, 2.25
        hy = L * 0.5
        _flared_warship_hull(L, W, white, square_stern=True)
        # Multi-tier hospital ward deckhouse + wraparound glazed bridge + aft hangar
        b.box("ward_1", (0.0, -0.35, 1.46), (W * 0.84, L * 0.54, 0.84), white, bevel=0.04)
        b.box("ward_2", (0.0, -0.55, 2.04), (W * 0.72, L * 0.36, 0.44), white, bevel=0.03)
        b.box("bridge", (0.0, -1.72, 2.38), (W * 0.90, 0.68, 0.34), white, bevel=0.03)
        b.box("bridge_g", (0.0, -2.07, 2.40), (W * 0.84, 0.06, 0.18), glass, bevel=0.01)
        b.cyl("funnel", (0.0, 0.68, 2.44), 0.24, 0.30, 0.78, white, segs=16)
        b.cyl("f_cap", (0.0, 0.68, 2.84), 0.22, 0.24, 0.14, dark, segs=16)
        b.cyl("mast_f", (0.0, -1.35, 2.98), 0.05, 0.10, 0.92, white, segs=10)
        b.sphere("sat_d", (0.0, -0.45, 2.42), (0.26, 0.26, 0.22), white, segs=16, rings=10)
        # Iconic Red Cross emblems on both hull flanks & aft helicopter deck!
        for sx in (-1.0, 1.0):
            b.box(f"ch_{sx:+.0f}", (sx * W * 0.44, -0.35, 1.48), (0.05, 0.82, 0.22), red_c)
            b.box(f"cv_{sx:+.0f}", (sx * W * 0.44, -0.35, 1.48), (0.05, 0.22, 0.82), red_c)
            # Orange enclosed rescue lifeboats on side davits
            for ly in (-0.85, 0.65):
                b.box(f"lboat_{sx:+.0f}_{ly:+.2f}", (sx * W * 0.47, ly, 1.88), (0.26, 0.86, 0.26), orange_c, bevel=0.07)
        b.decal_plate("helideck", (0.0, hy * 0.72, 1.056), W * 0.72, 1.85, 0.004, b.decal_mat("hhp", "decal_helipad.png"), facing="+Z")
        return

    if item_id == "mil-ship-coastguard":
        # 10,000-ton white Coast Guard Cutter: bold red+blue angled bow hull stripes, 76mm deck turret,
        # bridge-wing water cannons, integrated mast with radome & aft helicopter deck!
        L, W = 8.4, 2.08
        hy = L * 0.5
        _flared_warship_hull(L, W, white)
        for sx in (-1.0, 1.0):
            b.box(f"cg_r_{sx:+.0f}", (sx * W * 0.36, -hy * 0.50, 0.68), (0.20, 0.42, 0.64), red_c, rot=(0.48, 0.0, 0.0))
            b.box(f"cg_b_{sx:+.0f}", (sx * W * 0.40, -hy * 0.36, 0.68), (0.20, 0.26, 0.64), blue_c, rot=(0.48, 0.0, 0.0))
        b.extrude_profile("super", [(-1.9, 1.02), (1.75, 1.02), (1.55, 1.92), (-1.25, 1.92)], W * 0.74, white, axis="X", center=(0.0, 0.15, 0.0), bevel=0.04, taper_ends=0.84)
        b.box("bwin", (0.0, -1.48, 1.66), (W * 0.68, 0.22, 0.24), glass, rot=(0.30, 0.0, 0.0), bevel=0.01)
        b.box("bwing", (0.0, -1.15, 1.82), (W * 0.92, 0.44, 0.16), white, bevel=0.02)
        b.cyl("mast", (0.0, -0.45, 2.52), 0.14, 0.28, 1.18, white, segs=6)
        b.sphere("radome", (0.0, -0.45, 3.16), (0.28, 0.28, 0.24), white, segs=16, rings=10)
        b.box("turret", (0.0, -hy * 0.62, 1.18), (0.44, 0.52, 0.30), white, bevel=0.03)
        b.cyl("gun", (0.0, -hy * 0.62 - 0.48, 1.24), 0.032, 0.042, 0.78, dark, segs=10, rot=(1.42, 0.0, 0.0))
        for sx in (-W * 0.42, W * 0.42):
            b.cyl(f"wcan_{sx:+.2f}", (sx, -1.15, 1.92), 0.05, 0.06, 0.42, red_c, segs=10, rot=(1.15, 0.0, 0.0))
        b.decal_plate("helideck", (0.0, hy * 0.72, 1.056), W * 0.68, 1.65, 0.004, b.decal_mat("cghp", "decal_helipad.png"), facing="+Z")
        return

    if item_id == "mil-ship-tracking":
        # Yuan Wang space-telemetry tracking ship: flared white hull, multi-deck bridge & 3 authentic concave parabolic dishes on gimbal pedestals!
        L, W = 8.8, 2.25
        _flared_warship_hull(L, W, white, square_stern=True)
        b.box("super_lo", (0.0, 0.05, 1.38), (W * 0.80, L * 0.66, 0.72), white, bevel=0.04)
        b.box("bridge", (0.0, -L * 0.24, 1.98), (W * 0.86, 1.05, 0.48), white, bevel=0.03)
        b.box("bwin", (0.0, -L * 0.30, 2.02), (W * 0.78, 0.08, 0.20), glass, bevel=0.01)
        b.cyl("funnel", (0.0, 1.05, 2.12), 0.24, 0.30, 0.90, white, segs=16)
        b.cyl("fcap", (0.0, 1.05, 2.62), 0.22, 0.24, 0.14, blue_c, segs=16)
        for dy, dz, r_d, pitch in ((-1.15, 2.10, 0.52, 0.62), (0.08, 2.18, 0.64, 0.55), (2.15, 2.08, 0.56, 0.72)):
            b.cyl(f"ped_{dy:+.2f}", (0.0, dy, dz - 0.14), 0.16, 0.22, 0.72, steel, segs=14)
            # Concave parabolic dish via open lathe profile + tripod feed horn
            dprof = [(0.04, 0.0), (r_d * 0.45, 0.06), (r_d * 0.82, 0.18), (r_d, 0.30), (r_d * 0.96, 0.32), (r_d * 0.78, 0.21), (r_d * 0.42, 0.10), (0.04, 0.04)]
            b.lathe(f"dish_{dy:+.2f}", dprof, (0.0, dy, dz + 0.14), white, segs=22, rot=(pitch, 0.0, 0.0))
            f_tip = (0.0, dy - math.sin(pitch) * 0.34, dz + 0.14 + math.cos(pitch) * 0.34)
            b.cyl(f"feed_{dy:+.2f}", f_tip, 0.03, 0.06, 0.38, dark, segs=10, rot=(pitch, 0.0, 0.0))
            for fi in range(3):
                fa = (2.0 * math.pi * fi) / 3.0
                lx, ly, lz = math.cos(fa) * r_d * 0.72, math.sin(fa) * r_d * 0.72, 0.16
                # Rotate local dish rim point around X by pitch
                ry = ly * math.cos(pitch) - lz * math.sin(pitch)
                rz = ly * math.sin(pitch) + lz * math.cos(pitch)
                b.tube_path(f"fleg_{dy:+.2f}_{fi}", [(lx, dy + ry, dz + 0.14 + rz), f_tip], 0.015, steel, segs=6)
        return

    if item_id == "mil-ship-supply":
        L, W = 8.6, 2.25
        _flared_warship_hull(L, W, naval)
        b.box("super_aft", (0.0, 2.35, 1.68), (W * 0.80, 2.25, 1.25), naval, bevel=0.04)
        b.box("bwin", (0.0, 1.22, 2.02), (W * 0.74, 0.08, 0.22), glass, bevel=0.01)
        for gy in (-1.65, 0.15):
            for sx in (-0.82, 0.82):
                b.box(f"ras_{gy:+.2f}_{sx:+.2f}", (sx, gy, 1.82), (0.16, 0.18, 1.56), steel, bevel=0.015)
            b.box(f"ras_top_{gy:+.2f}", (0.0, gy, 2.55), (1.88, 0.22, 0.18), steel, bevel=0.015)
        return

    # 100% Differentiated Surface Combatants: Destroyer, Frigate, Cruiser, LPD, Corvette, Minesweeper, USV!
    if item_id == "mil-ship-lpd":
        L, W = 8.4, 2.40
        hy = L * 0.5
        _flared_warship_hull(L, W, naval, square_stern=True)
        b.box("fwd_super", (0.0, -1.25, 1.68), (W * 0.84, 3.25, 1.28), naval, bevel=0.04)
        b.box("bwin", (0.0, -2.88, 2.02), (W * 0.76, 0.08, 0.22), glass, bevel=0.01)
        b.cyl("mast_1", (0.0, -1.85, 2.75), 0.12, 0.24, 0.95, naval, segs=6)
        b.cyl("mast_2", (0.0, -0.35, 2.65), 0.12, 0.22, 0.85, naval, segs=6)
        b.decal_plate("helideck", (0.0, 2.05, 1.056), W * 0.82, 3.25, 0.004, b.decal_mat("lpdhp", "decal_helipad.png"), facing="+Z")
        return

    if item_id == "mil-ship-usv":
        L, W = 5.4, 1.48
        hy = L * 0.5
        _flared_warship_hull(L, W, dark)
        b.extrude_profile("stealth_hood", [(-1.4, 1.0), (1.4, 1.0), (0.8, 1.46), (-0.7, 1.46)], W * 0.72, dark, axis="X", bevel=0.04, taper_ends=0.68)
        b.cyl("sensor_mast", (0.0, 0.15, 1.88), 0.06, 0.10, 0.88, steel, segs=10)
        b.sphere("eo_ball", (0.0, 0.15, 2.34), (0.16, 0.16, 0.16), dark, segs=14, rings=8)
        return

    if item_id == "mil-ship-minesweeper":
        L, W = 6.2, 1.82
        hy = L * 0.5
        _flared_warship_hull(L, W, naval, square_stern=True)
        b.box("bridge", (0.0, -0.55, 1.52), (W * 0.74, 2.15, 0.94), naval, bevel=0.04)
        b.box("bwin", (0.0, -1.64, 1.72), (W * 0.66, 0.08, 0.22), glass, bevel=0.01)
        b.cyl("mast", (0.0, -0.45, 2.42), 0.06, 0.12, 0.92, steel, segs=10)
        # Stern A-frame mine-sweeping crane & cable winch drum
        b.tube_path("aframe", [(-0.68, hy - 0.35, 1.04), (-0.42, hy - 0.10, 2.15), (0.42, hy - 0.10, 2.15), (0.68, hy - 0.35, 1.04)], 0.065, steel, segs=8)
        b.cyl("winch", (0.0, hy - 1.25, 1.32), 0.24, 0.24, 0.68, dark, segs=16, rot=(0.0, math.pi * 0.5, 0.0))
        for sx in (-0.36, 0.36):
            b.box(f"wst_{sx:+.2f}", (sx, hy - 1.25, 1.18), (0.08, 0.28, 0.34), dark, bevel=0.01)
        return

    # Destroyer, Cruiser, Frigate, Corvette — distinct lengths, superstructures, AESA radar panels, funnels & armament!
    cfg_map = {
        "mil-ship-cruiser": (9.2, 2.22, 2, True, True),
        "mil-ship-destroyer": (8.6, 2.08, 2, True, False),
        "mil-ship-frigate": (7.6, 1.92, 1, False, False),
        "mil-ship-corvette": (6.4, 1.76, 1, False, False),
    }
    L, W, n_funnels, has_aesa, is_cruiser = cfg_map.get(item_id, (8.2, 2.05, 1, False, False))
    hy = L * 0.5
    _flared_warship_hull(L, W, naval)
    b.extrude_profile("super", [(-L * 0.24, 1.02), (L * 0.24, 1.02), (L * 0.20, 1.92), (-L * 0.16, 1.92)], W * 0.74, naval, axis="X", center=(0.0, 0.10, 0.0), bevel=0.04, taper_ends=0.82)
    b.box("bwin", (0.0, -L * 0.18, 1.66), (W * 0.66, 0.16, 0.22), glass, rot=(0.24, 0.0, 0.0), bevel=0.01)
    # Integrated stealth mast
    b.cyl("mast_main", (0.0, -0.42, 2.48), 0.14, 0.34, 1.18, naval, segs=4)
    if has_aesa:
        # 4 flat octagonal phased-array AESA radar panels on superstructure + flush bow VLS block
        for sx in (-1.0, 1.0):
            b.box(f"aesa_{sx:+.0f}", (sx * W * 0.33, -L * 0.12, 1.54), (0.06, 0.42, 0.42), steel, rot=(0.0, 0.0, sx * 0.38))
        b.box("vls_fwd", (0.0, -hy * 0.46, 1.09), (0.96, 1.12, 0.12), dark, bevel=0.015)
    for fi in range(n_funnels):
        fy = 0.45 + fi * 1.15
        b.box(f"funnel_{fi}", (0.0, fy, 2.22), (0.48, 0.62, 0.68), dark, bevel=0.04)
    if is_cruiser:
        b.cyl("mast_aft", (0.0, 1.35, 2.42), 0.10, 0.22, 0.96, naval, segs=4)
        b.box("vls_aft", (0.0, 1.95, 1.10), (0.96, 0.95, 0.12), dark, bevel=0.015)
    elif item_id == "mil-ship-frigate":
        # Midship angled anti-ship missile pods protruding cleanly from superstructure + top sphere radome
        b.sphere("top_radome", (0.0, -0.42, 3.12), (0.22, 0.22, 0.22), white, segs=14, rings=8)
        b.box("asm_mid", (0.0, 0.55, 1.54), (W * 0.84, 0.65, 0.38), dark, rot=(0.0, 0.38, 0.0), bevel=0.02)
    b.box("turret", (0.0, -hy * 0.66, 1.18), (0.48, 0.58, 0.32), naval, bevel=0.03)
    b.cyl("gun", (0.0, -hy * 0.66 - 0.52, 1.24), 0.035, 0.045, 0.85, dark, segs=10, rot=(1.42, 0.0, 0.0))
    if item_id != "mil-ship-corvette":
        b.decal_plate("helideck", (0.0, hy * 0.76, 1.056), W * 0.68, 1.55, 0.004, b.decal_mat("whp", "decal_helipad.png"), facing="+Z")


def _loft_aircraft_fuselage(
    b: HDSceneBuilder,
    name: str,
    stations: list[tuple[float, float, float, float, float]],
    mat: bpy.types.Material,
    *,
    chined: bool = False,
    subsurf: int = 1,
) -> bpy.types.Object:
    """Multi-station 3D aircraft fuselage loft: stations = [(y, z_ctr, rx, rz_top, rz_bot)].
    Supports sharp chined stealth fighter cross-sections as well as sleek elliptical airliner/helicopter fuselages."""
    bm = bmesh.new()
    rings: list[list[bmesh.types.BMVert]] = []
    n_seg = 16
    for y, zc, rx, rzt, rzb in stations:
        ring_pts = []
        for si in range(n_seg):
            th = (2.0 * math.pi * si) / n_seg
            c, s = math.cos(th), math.sin(th)
            if chined:
                # Diamond/stealth chined fuselage cross-section with sharp lateral chine edge
                px = math.copysign(abs(c) ** 0.82, c) * max(rx, 0.008)
                pz = zc + (math.copysign(abs(s) ** 1.18, s) * (max(rzt, 0.008) if s >= 0 else max(rzb, 0.008)))
            else:
                px = c * max(rx, 0.008)
                pz = zc + s * (max(rzt, 0.008) if s >= 0 else max(rzb, 0.008))
            ring_pts.append((px, y, pz))
        rings.append([bm.verts.new(pt) for pt in ring_pts])

    for ri in range(len(rings) - 1):
        r0, r1 = rings[ri], rings[ri + 1]
        for si in range(n_seg):
            ni = (si + 1) % n_seg
            bm.faces.new((r0[si], r0[ni], r1[ni], r1[si]))
    # Pointed nose tip & tail cap
    y0, z0 = stations[0][0], stations[0][1]
    y1, z1 = stations[-1][0], stations[-1][1]
    v_nose = bm.verts.new((0.0, y0 - 0.14, z0))
    v_tail = bm.verts.new((0.0, y1 + 0.06, z1))
    for si in range(n_seg):
        ni = (si + 1) % n_seg
        bm.faces.new((v_nose, rings[0][ni], rings[0][si]))
        bm.faces.new((v_tail, rings[-1][si], rings[-1][ni]))
    return b._finish_bm(bm, name, mat, smooth=True, sharp_angle_deg=32.0 if chined else 0.0, subsurf_levels=subsurf)


def _swept_fin(
    b: HDSceneBuilder,
    name: str,
    root_x: float,
    root_y0: float,
    root_y1: float,
    root_z: float,
    height: float,
    sweep_y: float,
    tip_chord: float,
    cant_rad: float,
    thick: float,
    mat: bpy.types.Material,
) -> None:
    """True swept trapezoidal vertical stabilizer / tail fin (NEVER a rectangular box!)."""
    prof = [
        (root_y0, 0.0),
        (root_y1, 0.0),
        (root_y1 + sweep_y * 0.35, height),
        (root_y1 + sweep_y * 0.35 - tip_chord, height),
    ]
    b.extrude_profile(name, prof, thick, mat, axis="X", center=(root_x, 0.0, root_z), rot=(0.0, cant_rad, 0.0), bevel=thick * 0.22)


def _build_mil_aircraft(b: HDSceneBuilder, item_id: str) -> None:
    naval, dark, steel, tire, glass = _mil_mats(b, naval=True)
    stealth = b.pbr_mat("stealth", "ph_blue_metal_plate_neutral", tint="#3a4452", metallic=0.52, roughness=0.36, normal_strength=0.55)
    air_gray = b.pbr_mat("air_gray", "ph_blue_metal_plate_neutral", tint="#9aa7b4", metallic=0.44, roughness=0.34, normal_strength=0.50)
    radome_m = b.pbr_mat("radome_m", "detail_painted", tint="#2a313b", roughness=0.38, metallic=0.14)
    gold_glass = b.glass_mat("gold_canopy", "#b08624", alpha=0.78, roughness=0.04, metallic=0.45)
    white_m = b.pbr_mat("mw", "detail_painted", tint="#e8eef5", roughness=0.30, metallic=0.16)

    if item_id == "mil-uav-loitering":
        camo_l, _, _, _, _ = _mil_mats(b)
        b.box("base", (0.0, 0.0, 0.12), (1.55, 1.65, 0.24), dark, bevel=0.03)
        b.cyl("turret", (0.0, 0.0, 0.44), 0.48, 0.56, 0.42, camo_l, segs=20)
        for col_i in range(4):
            for row_i in range(3):
                b.box(f"cell_{col_i}_{row_i}", (-0.45 + col_i * 0.30, 0.0, 0.88 + row_i * 0.24), (0.24, 1.42, 0.20), camo_l, rot=(0.48, 0.0, 0.0), bevel=0.02)
        return

    if item_id == "mil-tiltrotor":
        st = [
            (-2.65, 0.82, 0.10, 0.12, 0.10),
            (-2.15, 0.88, 0.52, 0.48, 0.36),
            (-1.20, 0.94, 0.68, 0.62, 0.48),
            ( 1.05, 0.94, 0.66, 0.60, 0.46),
            ( 2.10, 1.04, 0.34, 0.36, 0.26),
            ( 2.75, 1.12, 0.18, 0.22, 0.16),
        ]
        _loft_aircraft_fuselage(b, "fuse", st, air_gray, chined=False, subsurf=1)
        b.box("cockpit", (0.0, -2.10, 1.10), (0.76, 0.46, 0.32), glass, rot=(0.28, 0.0, 0.0), bevel=0.04)
        for sx in (-0.64, 0.64):
            b.box(f"spon_{sx:+.2f}", (sx, -0.05, 0.60), (0.34, 2.05, 0.38), air_gray, bevel=0.06)
            b.tube_path(f"mlg_s_{sx:+.2f}", [(sx, 0.22, 0.58), (sx, 0.22, 0.22)], 0.045, steel, segs=8)
            b.wheel_assembly(f"mlg_{sx:+.2f}", (sx, 0.22, 0.22), 0.22, 0.14, tire, steel, dark, spokes=5)
        b.tube_path("nlg_s", [(0.0, -1.85, 0.68), (0.0, -1.85, 0.18)], 0.04, steel, segs=8)
        b.wheel_assembly("nlg", (0.0, -1.85, 0.18), 0.18, 0.12, tire, steel, dark, spokes=5)
        b.box("high_wing", (0.0, -0.25, 1.54), (4.85, 0.68, 0.15), air_gray, bevel=0.03)
        for sx in (-2.44, 2.44):
            b.cyl(f"nacelle_{sx:+.2f}", (sx, -0.25, 1.68), 0.24, 0.28, 0.98, dark, segs=18, bevel_caps=0.04)
            b.cyl(f"spin_{sx:+.2f}", (sx, -0.25, 2.24), 0.06, 0.14, 0.24, steel, segs=14)
            for bi in range(3):
                a = (2.0 * math.pi * bi) / 3.0
                b.box(f"rot_{sx:+.2f}_{bi}", (sx + math.cos(a) * 0.68, -0.25 + math.sin(a) * 0.68, 2.24), (1.36, 0.13, 0.028), dark, rot=(0.0, 0.0, a))
        b.box("htail", (0.0, 2.52, 1.16), (2.25, 0.46, 0.09), air_gray, bevel=0.02)
        for sx in (-1.12, 1.12):
            _swept_fin(b, f"vfin_{sx:+.2f}", sx, 2.22, 2.74, 0.95, 0.96, 0.26, 0.34, 0.0, 0.08, air_gray)
        return

    if item_id in ("mil-uav-male", "mil-uav-hale"):
        is_hale = item_id == "mil-uav-hale"
        st = [
            (-2.05, 0.52, 0.06, 0.06, 0.05),
            (-1.40, 0.56, 0.26, 0.32 if is_hale else 0.26, 0.18),
            (-0.40, 0.54, 0.28, 0.26, 0.20),
            ( 0.95, 0.54, 0.18, 0.18, 0.14),
            ( 2.10, 0.58, 0.09, 0.10, 0.08),
        ]
        _loft_aircraft_fuselage(b, "fuse", st, air_gray, chined=False, subsurf=1)
        b.sphere("eo_turret", (0.0, -1.25, 0.26), (0.14, 0.14, 0.14), dark, segs=14, rings=10)
        # Tricycle landing gear so UAV sits authentically grounded!
        b.tube_path("ng_s", [(0.0, -1.42, 0.38), (0.0, -1.42, 0.12)], 0.025, steel, segs=8)
        b.wheel_assembly("ng_w", (0.0, -1.42, 0.12), 0.12, 0.07, tire, steel, dark, spokes=4)
        for sx in (-0.52, 0.52):
            b.tube_path(f"mg_s_{sx:+.2f}", [(sx * 0.45, 0.18, 0.44), (sx, 0.18, 0.14)], 0.028, steel, segs=8)
            b.wheel_assembly(f"mg_w_{sx:+.2f}", (sx, 0.18, 0.14), 0.14, 0.08, tire, steel, dark, spokes=4)
        span = 3.45 if is_hale else 2.75
        for side in (-1.0, 1.0):
            w = [(0.0, -0.18), (side * span, 0.24), (side * span, 0.40), (0.0, 0.22)]
            b.extrude_profile(f"wing_{side:+.0f}", w, 0.055, air_gray, axis="Z", center=(0.0, 0.0, 0.48), bevel=0.01)
            _swept_fin(b, f"vtail_{side:+.0f}", side * 0.10, 1.55, 2.02, 0.62, 0.78, 0.28, 0.24, side * -0.58, 0.04, air_gray)
            if not is_hale:
                b.box(f"mpyl_{side:+.0f}", (side * 0.85, 0.06, 0.42), (0.03, 0.38, 0.15), dark)
                b.cyl(f"msl_{side:+.0f}", (side * 0.85, 0.06, 0.34), 0.045, 0.045, 0.72, dark, segs=10, rot=(math.pi * 0.5, 0.0, 0.0))
        if is_hale:
            b.cyl("dorsal_eng", (0.0, 1.32, 0.88), 0.22, 0.20, 0.92, dark, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
        else:
            b.cyl("pusher_hub", (0.0, 2.18, 0.58), 0.06, 0.04, 0.16, dark, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
            for bi in range(3):
                a = (2.0 * math.pi * bi) / 3.0
                b.box(f"pprop_{bi}", (math.cos(a) * 0.22, 2.22, 0.58 + math.sin(a) * 0.22), (0.50, 0.025, 0.06), dark, rot=(0.0, -a, 0.0))
        return

    if "heli" in item_id:
        is_tr = item_id == "mil-heli-transport"
        is_asw = item_id == "mil-heli-asw"
        is_atk = item_id == "mil-heli-attack"
        h_mat = air_gray if is_asw else stealth
        # Distinct, realistic sculpted military helicopter fuselages (NO smooth floating tadpoles!)
        if is_atk:
            # Apache / Z-10 angular faceted stealth gunship with stepped tandem cockpit!
            st = [
                (-2.55, 0.76, 0.18, 0.18, 0.14),
                (-1.75, 0.92, 0.42, 0.44, 0.32),
                (-0.65, 1.06, 0.52, 0.62, 0.38),
                ( 0.85, 1.02, 0.48, 0.52, 0.34),
                ( 1.85, 1.02, 0.22, 0.24, 0.18),
                ( 3.75, 1.12, 0.13, 0.18, 0.12),
            ]
            _loft_aircraft_fuselage(b, "fuse", st, stealth, chined=True, subsurf=1)
            # Stepped tandem flat-plate gunner/pilot canopy
            b.extrude_profile("canopy", [(-1.72, 1.08), (-1.28, 1.54), (-0.18, 1.66), (0.18, 1.32), (0.18, 1.08)], 0.66, glass, axis="X", bevel=0.03, taper_ends=0.78)
            # Twin side-mounted turboshaft engine nacelles with IR suppressor exhausts
            for sx in (-0.64, 0.64):
                b.box(f"eng_m_{sx:+.2f}", (sx * 0.52, 0.35, 1.30), (0.52, 0.96, 0.24), stealth, bevel=0.03)
                b.cyl(f"eng_{sx:+.2f}", (sx, 0.35, 1.38), 0.20, 0.22, 1.35, dark, segs=14, rot=(math.pi * 0.5, 0.0, 0.0), bevel_caps=0.03)
                # Stub weapon wings + 4-rail ATGM + 19-tube rocket pod
                w_p = [(0.0, -0.26), (sx * 2.75, -0.06), (sx * 2.75, 0.32), (0.0, 0.38)]
                b.extrude_profile(f"sw_{sx:+.2f}", w_p, 0.09, stealth, axis="Z", center=(0.0, 0.0, 0.94), bevel=0.015)
                b.box(f"rkt_p_{sx:+.2f}", (sx * 1.65, 0.08, 0.86), (0.06, 0.48, 0.18), dark)
                b.cyl(f"rkt_{sx:+.2f}", (sx * 1.65, 0.08, 0.72), 0.14, 0.14, 0.78, dark, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
                b.box(f"atg_p_{sx:+.2f}", (sx * 2.35, 0.08, 0.86), (0.06, 0.50, 0.18), dark)
                b.box(f"atgm_rk_{sx:+.2f}", (sx * 2.35, 0.08, 0.74), (0.28, 0.82, 0.24), dark, bevel=0.02)
                # Fixed main taildragger wheeled landing gear
                b.tube_path(f"lg_{sx:+.2f}", [(sx * 0.32, -0.58, 0.86), (sx * 1.18, -0.58, 0.22)], 0.045, steel, segs=8)
                b.wheel_assembly(f"wh_{sx:+.2f}", (sx * 1.22, -0.58, 0.22), 0.22, 0.14, tire, steel, dark, spokes=5)
            b.wheel_assembly("tail_wh", (0.0, 3.65, 0.16), 0.16, 0.10, tire, steel, dark, spokes=4)
            b.tube_path("tw_str", [(0.0, 3.65, 1.12), (0.0, 3.65, 0.16)], 0.032, steel, segs=6)
            # Nose TADS/PNVS EO turret + chin 30mm chain gun
            b.box("tads", (0.0, -2.42, 0.88), (0.34, 0.42, 0.30), dark, bevel=0.04)
            b.cyl("gun_tur", (0.0, -1.78, 0.66), 0.11, 0.12, 0.26, dark, segs=12)
            b.cyl("chin_gun", (0.0, -2.05, 0.54), 0.035, 0.048, 1.05, dark, segs=10, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl("longbow_rad", (0.0, -0.05, 2.26), 0.36, 0.36, 0.20, dark, segs=18, bevel_caps=0.04)
        else:
            # Maritime ASW Chopper vs Heavy Utility Transport Helicopter (real glazed cabin + turbine housing + landing gear!)
            w_sc = 1.06 if is_tr else 0.82
            st = [
                (-2.55, 0.88, 0.16 * w_sc, 0.20, 0.16),
                (-1.85, 0.96, 0.62 * w_sc, 0.54, 0.42),
                (-0.45, 1.02, 0.76 * w_sc, 0.66, 0.48),
                ( 1.25, 1.04, 0.70 * w_sc, 0.62, 0.44),
                ( 2.15, 1.18, 0.28, 0.32, 0.22),
                ( 3.95, 1.28, 0.14, 0.20, 0.14),
            ]
            _loft_aircraft_fuselage(b, "fuse", st, h_mat, chined=False, subsurf=1)
            b.extrude_profile("cockpit_g", [(-2.05, 0.92), (-1.58, 1.48), (-0.82, 1.56), (-0.82, 0.92)], 1.08 * w_sc, glass, axis="X", bevel=0.04, taper_ends=0.84)
            # Side cabin windows & top twin-turbine engine doghouse + exhausts
            b.box("side_wins", (0.0, 0.12, 1.14), (1.56 * w_sc, 1.42, 0.36), glass, bevel=0.02)
            b.box("doghouse", (0.0, 0.22, 1.72), (0.78 * w_sc, 1.95, 0.44), h_mat, bevel=0.08)
            for sx in (-0.32 * w_sc, 0.32 * w_sc):
                b.cyl(f"exh_{sx:+.2f}", (sx, 1.18, 1.76), 0.11, 0.12, 0.36, dark, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
            if is_tr:
                for sx in (-0.86, 0.86):
                    b.box(f"spon_{sx:+.2f}", (sx, 0.25, 0.70), (0.44, 2.05, 0.44), h_mat, bevel=0.07)
                    b.tube_path(f"wh_s_{sx:+.2f}", [(sx * 1.04, 0.68, 0.64), (sx * 1.04, 0.68, 0.24)], 0.045, steel, segs=8)
                    b.wheel_assembly(f"wh_{sx:+.2f}", (sx * 1.04, 0.68, 0.24), 0.24, 0.16, tire, steel, dark, spokes=5)
                b.wheel_assembly("nwh", (0.0, -1.68, 0.20), 0.20, 0.14, tire, steel, dark, spokes=5)
                b.tube_path("nw_s", [(0.0, -1.68, 0.68), (0.0, -1.68, 0.20)], 0.038, steel, segs=8)
            else:  # Naval ASW
                b.sphere("chin_radome", (0.0, -1.62, 0.56), (0.38, 0.46, 0.26), dark, segs=16, rings=10)
                for sx in (-0.82, 0.82):
                    b.tube_path(f"lg_{sx:+.2f}", [(sx * 0.42, -0.45, 0.82), (sx, -0.45, 0.20)], 0.04, steel, segs=8)
                    b.wheel_assembly(f"wh_{sx:+.2f}", (sx, -0.45, 0.20), 0.20, 0.13, tire, steel, dark, spokes=5)
                b.box("torp_stub", (0.64, 0.15, 0.80), (0.48, 0.34, 0.12), h_mat, bevel=0.02)
                b.cyl("torp_pyl", (0.86, 0.15, 0.78), 0.11, 0.11, 1.25, steel, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
                b.wheel_assembly("twh", (0.0, 3.62, 0.16), 0.16, 0.10, tire, steel, dark, spokes=4)
                b.tube_path("tw_s", [(0.0, 3.62, 1.22), (0.0, 3.62, 0.16)], 0.032, steel, segs=6)
        # Main rotor hub + swashplate + tapered blades + swept tail fin + 4-blade anti-torque tail rotor + horizontal stabilizer!
        b.cyl("mast", (0.0, -0.05, 1.80), 0.10, 0.14, 0.72, dark, segs=14)
        b.cyl("hub_cap", (0.0, -0.05, 2.12), 0.22, 0.26, 0.14, steel, segs=16)
        n_bld = 5 if is_tr else 4
        for bi in range(n_bld):
            a = (2.0 * math.pi * bi) / n_bld + 0.35
            b.box(f"bld_{bi}", (math.cos(a) * 1.55, -0.05 + math.sin(a) * 1.55, 2.12), (3.10, 0.15, 0.028), dark, rot=(0.0, 0.0, a), bevel=0.005)
        _swept_fin(b, "tail_fin", 0.0, 3.45, 4.02, 1.08, 1.06, 0.42, 0.36, 0.0, 0.10, h_mat)
        b.box("tail_stab", (0.0, 3.62, 1.32), (1.35, 0.32, 0.05), h_mat, bevel=0.01)
        b.cyl("trot_hub", (0.14, 3.96, 1.96), 0.06, 0.06, 0.16, dark, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
        for ti in range(4):
            a = ti * math.pi * 0.5 + 0.25
            b.box(f"trb_{ti}", (0.19, 3.96 + math.cos(a) * 0.26, 1.96 + math.sin(a) * 0.26), (0.02, 0.52, 0.065), dark, rot=(a, 0.0, 0.0))
        return

    if item_id in ("mil-jet-bomber", "mil-uav-stealth-wing"):
        is_bomb = item_id == "mil-jet-bomber"
        wing_p = [(0.0, -2.05), (3.85, 0.65), (3.40, 1.55), (1.55, 0.82), (0.78, 1.52), (0.0, 0.98), (-0.78, 1.52), (-1.55, 0.82), (-3.40, 1.55), (-3.85, 0.65)]
        b.extrude_profile("flying_wing", wing_p, 0.42 if is_bomb else 0.26, stealth, axis="Z", center=(0.0, 0.0, 0.56), bevel=0.07, taper_ends=0.28)
        if is_bomb:
            # Faceted stealth B-2/H-20 cockpit windows + recessed serrated dorsal engine ducts
            b.sphere("cockpit_dome", (0.0, -0.95, 0.82), (0.58, 0.92, 0.28), stealth, segs=16, rings=10)
            b.extrude_profile("cockpit_g", [(0.0, -1.68), (0.48, -1.22), (0.36, -0.92), (-0.36, -0.92), (-0.48, -1.22)], 0.14, gold_glass, axis="Z", center=(0.0, 0.0, 0.92), bevel=0.02)
            for sx in (-0.82, 0.82):
                b.box(f"intake_{sx:+.2f}", (sx, -0.25, 0.86), (0.48, 1.15, 0.22), dark, bevel=0.03)
        else:
            b.box("dorsal_in", (0.0, -0.98, 0.72), (0.52, 0.92, 0.16), dark, bevel=0.03)
        # Grounded landing gear with retractable oleo struts
        b.tube_path("ng_s", [(0.0, -1.25, 0.56), (0.0, -1.25, 0.16)], 0.038, steel, segs=8)
        b.wheel_assembly("ng", (0.0, -1.25, 0.16), 0.16, 0.10, tire, steel, dark, spokes=4)
        for sx in (-0.85, 0.85):
            b.tube_path(f"mg_s_{sx:+.2f}", [(sx, 0.28, 0.56), (sx, 0.28, 0.18)], 0.045, steel, segs=8)
            b.wheel_assembly(f"mg_{sx:+.2f}", (sx, 0.28, 0.18), 0.18, 0.12, tire, steel, dark, spokes=4)
        return

    if item_id in ("early-warning", "mil-jet-transport-y20", "mil-jet-tanker", "mil-jet-maritime-patrol"):
        # Sleek, authentically proportioned 4-engine strategic military aircraft (distinct fuselage aspect ratio,
        # high-wing vs low-wing, stepped cockpit glazing, slung turbofans on pylons, landing gear & bespoke mission gear!)
        is_y20 = item_id == "mil-jet-transport-y20"
        is_awacs = item_id == "early-warning"
        is_tanker = item_id == "mil-jet-tanker"
        is_mpa = item_id == "mil-jet-maritime-patrol"
        r_f = 0.62 if is_y20 else 0.50
        st = [
            (-4.25, 1.02, 0.08, 0.08, 0.07),
            (-3.65, 1.10, r_f * 0.76, r_f * 0.84, r_f * 0.68),
            (-2.55, 1.18, r_f, r_f * 1.04, r_f * 0.94),
            ( 1.75, 1.18, r_f, r_f * 1.04, r_f * 0.94),
            ( 3.15, 1.28, r_f * 0.62, r_f * 0.72, r_f * 0.50),
            ( 4.15, 1.42, 0.14, 0.20, 0.12),
        ]
        _loft_aircraft_fuselage(b, "fuse", st, air_gray if not is_y20 else stealth, chined=False, subsurf=1)
        # Wraparound flight-deck cockpit glazing + black nose radome tip
        b.sphere("radome", (0.0, -4.16, 1.02), (0.14, 0.26, 0.14), radome_m, segs=14, rings=8)
        b.extrude_profile("cockpit_g", [(0.0, -3.72), (r_f * 0.72, -3.26), (r_f * 0.62, -3.02), (-r_f * 0.62, -3.02), (-r_f * 0.72, -3.26)], 0.20, glass, axis="Z", center=(0.0, 0.0, 1.38), bevel=0.025)
        wing_z = 1.66 if (is_y20 or is_awacs) else 0.96
        w_span = 4.35 if is_tanker else 4.05
        for side in (-1.0, 1.0):
            wing = [(0.0, -0.82), (side * w_span, 0.92), (side * w_span, 1.42), (0.0, 0.82)]
            b.extrude_profile(f"w_{side:+.0f}", wing, 0.13, air_gray if not is_y20 else stealth, axis="Z", center=(0.0, 0.0, wing_z), bevel=0.022)
            # Upturned supercritical winglets on tanker/MPA
            if is_tanker or is_mpa:
                _swept_fin(b, f"wlet_{side:+.0f}", side * w_span, 0.94, 1.42, wing_z, 0.48, 0.24, 0.18, side * -0.22, 0.04, air_gray)
            for ex, ey in ((1.35, -0.35), (2.55, 0.26)):
                eng_z = wing_z - 0.34
                b.box(f"pyl_{side:+.0f}_{ex:.2f}", (side * ex, ey + 0.16, wing_z - 0.16), (0.09, 0.64, 0.24), dark, bevel=0.01)
                b.cyl(f"eng_{side:+.0f}_{ex:.2f}", (side * ex, ey, eng_z), 0.23, 0.21, 0.92, air_gray, segs=18, rot=(math.pi * 0.5, 0.0, 0.0), bevel_caps=0.03)
                b.cyl(f"inlet_{side:+.0f}_{ex:.2f}", (side * ex, ey - 0.45, eng_z), 0.19, 0.19, 0.06, dark, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
        # Swept vertical stabilizer + T-tail (Y-20/AWACS) vs Low-tail (Tanker/MPA)
        _swept_fin(b, "vtail", 0.0, 2.38, 3.88, 1.46, 1.82, 0.95, 0.72, 0.0, 0.11, air_gray if not is_y20 else stealth)
        ht_z = 3.22 if (is_y20 or is_awacs) else 1.50
        ht_y = 3.62 if (is_y20 or is_awacs) else 3.22
        b.extrude_profile("htail", [(0.0, -0.32), (1.72, 0.42), (1.72, 0.74), (0.0, 0.40), (-1.72, 0.74), (-1.72, 0.42)], 0.085, air_gray if not is_y20 else stealth, axis="Z", center=(0.0, ht_y, ht_z), bevel=0.015)
        # Grounded landing gear (nose + twin main bogies anchored cleanly into fuselage/wing root)
        b.tube_path("ng_str", [(0.0, -3.15, 0.96), (0.0, -3.15, 0.18)], 0.045, steel, segs=8)
        b.wheel_assembly("ng_wh", (0.0, -3.15, 0.18), 0.18, 0.12, tire, steel, dark, spokes=5)
        for sx in (-0.72, 0.72):
            if is_y20 or is_awacs:
                b.box(f"spon_{sx:+.2f}", (sx * 0.68, 0.20, 0.90), (0.58, 2.15, 0.48), air_gray if not is_y20 else stealth, bevel=0.08)
                b.tube_path(f"mg_str_{sx:+.2f}", [(sx * 0.88, 0.35, 0.82), (sx, 0.35, 0.22)], 0.055, steel, segs=8)
            else:
                b.tube_path(f"mg_str_{sx:+.2f}", [(sx, 0.35, wing_z), (sx, 0.35, 0.22)], 0.055, steel, segs=8)
            b.wheel_assembly(f"mg_wh_{sx:+.2f}", (sx, 0.35, 0.22), 0.22, 0.18, tire, steel, dark, spokes=5)
        if is_awacs:
            # Signature AWACS strut-mounted circular rotodome with dark radar emitter band!
            b.cyl("rotodome", (0.0, 0.48, 2.52), 1.24, 1.24, 0.22, white_m, segs=32, bevel_caps=0.06)
            b.box("roto_stripe", (0.0, 0.48, 2.53), (2.44, 0.32, 0.23), dark, bevel=0.02)
            for sx in (-0.34, 0.34):
                b.box(f"pylon_{sx:+.2f}", (sx, 0.48, 2.08), (0.10, 0.72, 0.68), air_gray, rot=(0.0, sx * -0.24, 0.0), bevel=0.015)
        elif is_tanker:
            for sx in (-3.85, 3.85):
                b.box(f"rp_p_{sx:+.2f}", (sx, 1.18, wing_z - 0.04), (0.05, 0.44, 0.16), dark)
                b.cyl(f"rpod_{sx:+.2f}", (sx, 1.18, wing_z - 0.12), 0.12, 0.12, 1.25, dark, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
            b.tube_path("refuel_boom", [(0.0, 2.55, 0.96), (0.0, 4.45, 0.32)], [0.075, 0.04], steel, segs=10)
            b.box("boom_fins", (0.0, 3.98, 0.50), (0.76, 0.24, 0.04), dark, rot=(-0.32, 0.0, 0.0))
        elif is_mpa:
            b.sphere("chin_rad", (0.0, -2.55, 0.58), (0.42, 0.62, 0.28), dark, segs=16, rings=10)
            b.cyl("mad_boom", (0.0, 4.95, 1.42), 0.04, 0.12, 1.95, air_gray, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
        return

    # ── HIGH-DETAIL SUPERSONIC FIGHTER JETS: J-20 Stealth, Multirole Fighter, Carrier Jet, EW Jet! ──
    # Genuine pointed chined supersonic fuselage (slender 1:6.5 fineness ratio, NOT a fat flat pancake!),
    # twin DSI/caret engine intakes, teardrop bubble canopy, swept airfoil wings, canted swept trapezoidal tail fins,
    # twin afterburner exhaust nozzles, landing gear & mission ordinance!
    is_j20 = "j20" in item_id
    is_car = item_id == "mil-jet-carrier-born"
    is_ew = item_id == "mil-jet-ew"
    f_mat = stealth if is_j20 else air_gray

    # Slender pointed nosecone -> cockpit -> blended intake chine -> twin engine bays -> tailcone
    st_jet = [
        (-3.95, 0.72, 0.04, 0.04, 0.04),
        (-3.20, 0.74, 0.24, 0.20, 0.17),
        (-2.25, 0.78, 0.38, 0.30, 0.24),
        (-1.05, 0.80, 0.56, 0.34, 0.26),
        ( 0.45, 0.80, 0.64, 0.34, 0.26),
        ( 1.95, 0.78, 0.58, 0.30, 0.24),
        ( 2.85, 0.76, 0.46, 0.24, 0.20),
    ]
    _loft_aircraft_fuselage(b, "fuse", st_jet, f_mat, chined=is_j20, subsurf=1)
    # Dark pointed radar nosecone radome + nose pitot probe (on non-stealth)
    b.cyl("radome_tip", (0.0, -3.72, 0.73), 0.02, 0.21, 0.68, radome_m, segs=18, rot=(math.pi * 0.5, 0.0, 0.0))
    if not is_j20:
        b.cyl("pitot", (0.0, -4.22, 0.72), 0.012, 0.02, 0.38, steel, segs=8, rot=(math.pi * 0.5, 0.0, 0.0))
    # Teardrop bubble canopy with framing bow & dorsal spine fairing
    b.sphere("canopy", (0.0, -1.78, 1.06), (0.27, 0.86, 0.24), gold_glass if is_j20 else glass, segs=22, rings=12)
    b.box("spine", (0.0, -0.10, 1.06), (0.34, 2.25, 0.18), f_mat, bevel=0.06)

    # Twin lateral jet air intakes (DSI stealth intakes on J-20, raked rectangular supersonic inlets on multirole/carrier/EW)
    for side in (-1.0, 1.0):
        b.box(f"intake_duct_{side:+.0f}", (side * 0.56, -0.45, 0.74), (0.32, 1.65, 0.34), f_mat, rot=(0.0, 0.0, side * 0.05), bevel=0.04)
        b.box(f"intake_open_{side:+.0f}", (side * 0.58, -1.28, 0.74), (0.24, 0.08, 0.26), dark, rot=(0.0, 0.0, side * -0.22), bevel=0.01)
        # Swept Lerx strake blending intake into wing root
        lerx = [(side * 0.30, -1.45), (side * 0.78, -0.25), (side * 0.72, 0.15), (side * 0.30, 0.05)]
        b.extrude_profile(f"lerx_{side:+.0f}", lerx, 0.06, f_mat, axis="Z", center=(0.0, 0.0, 0.80), bevel=0.012)

        # Authentic Swept Main Wings (clipped delta for J-20, swept wing + horizontal tailplanes for multirole/EW/carrier)
        if is_car:
            # Sleek carrier jet with realistic 115° folded outer wingtips & tailhook!
            w_in = [(side * 0.52, -0.35), (side * 1.56, 0.52), (side * 1.56, 1.48), (side * 0.52, 1.72)]
            b.extrude_profile(f"win_{side:+.0f}", w_in, 0.08, f_mat, axis="Z", center=(0.0, 0.0, 0.78), bevel=0.015)
            # Folded outer tapered trapezoid wing panel tilted cleanly inward at 108° (NOT flat vertical walls!)
            wf_prof = [(0.52, 0.0), (1.46, 0.0), (1.48, 0.96), (1.02, 0.96)]
            b.extrude_profile(f"wfold_{side:+.0f}", wf_prof, 0.065, f_mat, axis="X", center=(side * 1.56, 0.0, 0.82), rot=(0.0, side * 0.28, 0.0), bevel=0.012)
        elif is_j20:
            # Clipped-delta main wing + forward canted all-moving stealth canards!
            w_d = [(side * 0.52, -0.18), (side * 2.48, 1.28), (side * 2.42, 1.98), (side * 0.52, 2.08)]
            b.extrude_profile(f"wing_{side:+.0f}", w_d, 0.075, f_mat, axis="Z", center=(0.0, 0.0, 0.78), bevel=0.015)
            can = [(side * 0.36, -1.68), (side * 1.22, -1.02), (side * 1.12, -0.66), (side * 0.36, -0.82)]
            b.extrude_profile(f"canard_{side:+.0f}", can, 0.045, f_mat, axis="Z", center=(0.0, 0.0, 0.84), bevel=0.008)
        else:
            # Classic swept multirole / EW jet wing + wingtip launch rail + horizontal tail stabilators!
            w_m = [(side * 0.52, -0.35), (side * 2.58, 0.92), (side * 2.48, 1.52), (side * 0.52, 1.56)]
            b.extrude_profile(f"wing_{side:+.0f}", w_m, 0.075, f_mat, axis="Z", center=(0.0, 0.0, 0.78), bevel=0.015)
            ht = [(side * 0.44, 1.92), (side * 1.58, 2.52), (side * 1.52, 2.86), (side * 0.44, 2.74)]
            b.extrude_profile(f"htail_{side:+.0f}", ht, 0.055, f_mat, axis="Z", center=(0.0, 0.0, 0.74), bevel=0.01)

        # Swept trapezoidal twin vertical tail fins (canted 28° outward on J-20, 12° on multirole/carrier/EW!)
        if is_j20:
            _swept_fin(b, f"vtail_{side:+.0f}", side * 0.54, 1.72, 2.68, 0.86, 0.86, 0.52, 0.40, side * -0.46, 0.055, f_mat)
            _swept_fin(b, f"vstrk_{side:+.0f}", side * 0.38, 1.98, 2.62, 0.42, 0.34, 0.16, 0.26, side * 0.25, 0.04, f_mat)
        else:
            _swept_fin(b, f"vtail_{side:+.0f}", side * 0.48, 1.65, 2.72, 0.88, 1.06, 0.58, 0.42, side * -0.18, 0.055, f_mat)

        # Twin serrated dark titanium afterburner exhaust nozzles + inner glowing burner ring!
        b.cyl(f"nozzle_{side:+.0f}", (side * 0.26, 2.98, 0.76), 0.19, 0.23, 0.44, dark, segs=18, rot=(math.pi * 0.5, 0.0, 0.0), bevel_caps=0.02)
        b.cyl(f"noz_in_{side:+.0f}", (side * 0.26, 3.16, 0.76), 0.14, 0.15, 0.10, steel, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))

        # Mission underwing ordinance & pods (distinct per variant!)
        if is_ew:
            b.cyl(f"ewpod_{side:+.0f}", (side * 2.58, 1.24, 0.78), 0.10, 0.10, 1.38, dark, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
            b.box(f"jp_p_{side:+.0f}", (side * 1.48, 0.78, 0.70), (0.04, 0.58, 0.18), dark)
            b.cyl(f"jampod_{side:+.0f}", (side * 1.48, 0.78, 0.56), 0.13, 0.13, 1.35, white_m, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
        elif not is_j20:
            # Wingtip rail + sleek white AAM missile with fins + underwing drop tank
            b.cyl(f"msl_{side:+.0f}", (side * 1.25, 0.65, 0.58), 0.055, 0.055, 1.28, white_m, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
            b.box(f"pyl_m_{side:+.0f}", (side * 1.25, 0.65, 0.69), (0.04, 0.62, 0.16), dark)
            if not is_car:
                b.cyl(f"wtip_m_{side:+.0f}", (side * 2.58, 1.22, 0.78), 0.045, 0.045, 1.18, white_m, segs=10, rot=(math.pi * 0.5, 0.0, 0.0))

        # Tricycle retractable landing gear legs + rubber tires so fighter stands cleanly grounded!
        b.tube_path(f"mg_str_{side:+.0f}", [(side * 0.58, 0.72, 0.78), (side * 0.78, 0.72, 0.18)], 0.04, steel, segs=8)
        b.wheel_assembly(f"mg_wh_{side:+.0f}", (side * 0.80, 0.72, 0.18), 0.18, 0.10, tire, steel, dark, spokes=5)
    b.tube_path("ng_str", [(0.0, -2.35, 0.74), (0.0, -2.35, 0.15)], 0.036, steel, segs=8)
    b.wheel_assembly("ng_wh", (0.0, -2.35, 0.15), 0.15, 0.09, tire, steel, dark, spokes=4)
    if is_ew:
        b.cyl("ew_belly", (0.0, 0.25, 0.44), 0.16, 0.16, 1.95, dark, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
    elif is_car:
        b.tube_path("tailhook", [(0.0, 2.45, 0.54), (0.0, 3.15, 0.28)], 0.028, dark, segs=8)


def build_military_asset(col: bpy.types.Collection, item_id: str, size: tuple[float, float, float]) -> list[bpy.types.Object]:
    """Dispatch all 86 `military-kit` items to bespoke realistic defense builders."""
    b = HDSceneBuilder(col, f"mil_{item_id}")

    if item_id in ("missile-truck",) or item_id.startswith(("mil-sam", "mil-icbm", "mil-coastal", "mil-mlrs", "mil-vls", "mil-anti-ship", "mil-cruise", "mil-ballistic", "mil-manpads", "mil-ciws", "mil-missile", "mil-radar-guidance", "mil-short-sam", "mil-atgm", "mil-decoy")):
        _build_missile_asset(b, item_id)
    elif item_id in ("armored",) or item_id.startswith(("mil-mbt", "mil-ifv", "mil-apc", "mil-spg", "mil-spaag", "mil-mrap", "mil-recon", "mil-command-apc", "mil-armored", "mil-bridge-layer", "mil-mine-clearer", "mil-recovery", "mil-mortar", "mil-at-tank", "mil-ugv")):
        _build_armor_asset(b, item_id)
    elif item_id in ("bunker",) or item_id.startswith(("mil-bunker", "mil-trench", "mil-watchtower", "mil-hesco", "mil-dragons", "mil-tent", "mil-shelter", "mil-comm-tower", "mil-revetment", "mil-checkpoint")):
        _build_bunker_asset(b, item_id, size)
    elif item_id in ("carrier",) or item_id.startswith("mil-ship"):
        _build_warship_asset(b, item_id)
    else:
        _build_mil_aircraft(b, item_id)

    return b.normalize(size, uniform=True)
