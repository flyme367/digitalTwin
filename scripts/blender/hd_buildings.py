"""
HD Architectural Blender 5.3.1 builders for ALL 111 `buildings` + `ai-samples/villa`.

Round 2 AAA Architectural Upgrades:
  - Flagship `ai-samples/villa`: luxury modern architectural residence with slate garden plinth,
    interlocking travertine + white stucco volumes, deep recessed floor-to-ceiling bronze-framed
    curtain glazing with visible interior ceiling depth, cedar timber louvers, cantilevered glass
    balcony & overhanging roof with soffit fascia & stone chimney!
  - Breaks the 12-item public/civic duplicate cluster (`party-building`, `pub-hospital-main`,
    `pub-school-teaching`, `pub-library-modern`, `pub-museum-hall`, `pub-rail-station`,
    `pub-fire-station`, `pub-police-center`, `pub-civic-service`, `pub-airport-terminal`,
    `pub-bus-terminal`, `pub-research-lab`) with 12 bespoke recognizable architectural forms!
  - Rebuilds `pub-art-theater` as a sculptural sweeping ribbed-shell glazed grand theater!
  - Breaks the 9-factory & industrial duplicate clusters (`ind-power-plant`, `fac-auto-stamping`,
    `fac-cleanroom`, `fac-warehouse-logi`, `fac-cold-storage`, etc.) with sawtooth skylights,
    cooling stacks, transformer bays, cleanroom scrubbers, dock bays & condenser banks!
  - Rebuilds `future-city`, `guiyang-ref`, `glow-city-red`, `glow-city-blue` as crisp 16-tower
    multi-scale urban skyline clusters with setbacks, spires, skybridges, roads & plaza lighting!
"""
from __future__ import annotations

import hashlib
import math

import bpy

from hd_core import HDSceneBuilder


def _seed(item_id: str) -> int:
    return int(hashlib.md5(item_id.encode("utf-8")).hexdigest()[:8], 16)


def _add_rooftop_mep(b: HDSceneBuilder, cx: float, cy: float, z: float, w: float, d: float, metal: bpy.types.Material, dark: bpy.types.Material) -> None:
    b.box("roof_core", (cx, cy, z + 0.22), (w * 0.34, d * 0.34, 0.44), metal, bevel=0.02)
    b.box("hvac_a", (cx - w * 0.24, cy + d * 0.18, z + 0.14), (w * 0.16, d * 0.14, 0.28), dark, bevel=0.015)
    b.box("hvac_b", (cx + w * 0.24, cy - d * 0.16, z + 0.12), (w * 0.14, d * 0.12, 0.24), dark, bevel=0.015)
    pw = max(0.05, min(w, d) * 0.03)
    ph = 0.14
    b.box("par_n", (cx, cy + d * 0.5 - pw * 0.5, z + ph * 0.5), (w, pw, ph), metal, bevel=0.008)
    b.box("par_s", (cx, cy - d * 0.5 + pw * 0.5, z + ph * 0.5), (w, pw, ph), metal, bevel=0.008)
    b.box("par_e", (cx + w * 0.5 - pw * 0.5, cy, z + ph * 0.5), (pw, d - pw * 2, ph), metal, bevel=0.008)
    b.box("par_w", (cx - w * 0.5 + pw * 0.5, cy, z + ph * 0.5), (pw, d - pw * 2, ph), metal, bevel=0.008)


def _build_commercial_tower(b: HDSceneBuilder, item_id: str, size: tuple[float, float, float]) -> None:
    tx, ty, tz = size
    dark_style = item_id in ("highrise-b", "com-cbd-spire", "com-finance-center", "tech-building-11", "com-media-tower")
    curtain = b.pbr_mat("curtain", "facade_curtain_dark" if dark_style else "facade_curtain_blue", uv_scale=(1.0, 1.0), normal_strength=1.1)
    frame = b.pbr_mat("frame", "detail_metal", tint="#384454" if dark_style else "#64748b", roughness=0.34, metallic=0.82)
    stone = b.pbr_mat("podium", "detail_concrete", tint="#9aa4b0", metallic=0.0, roughness=0.78)
    glass = b.glass_mat("lobby_glass", "#1c3b57", alpha=0.74)
    glow = b.emissive_mat("crown_glow", "#38bdf8" if dark_style else "#fbbf24", strength=2.6)

    pod_h = min(ty * 0.16, 2.2)
    b.box("podium_base", (0.0, 0.0, pod_h * 0.5), (tx * 0.98, tz * 0.96, pod_h), stone, bevel=0.03)
    b.box("lobby_glass", (0.0, -tz * 0.48, pod_h * 0.45), (tx * 0.62, 0.08, pod_h * 0.72), glass, bevel=0.01)
    b.box("canopy", (0.0, -tz * 0.56, pod_h * 0.85), (tx * 0.52, tz * 0.22, 0.10), frame, bevel=0.02)

    is_twin = item_id == "com-office-twin"
    is_spire = item_id in ("com-cbd-spire", "com-media-tower", "com-finance-center")
    is_mall = item_id in ("com-mall-atrium", "com-expo-hall", "com-retail-street", "com-auto-4s", "com-supermarket")

    if is_mall:
        body_h = ty - pod_h * 0.5
        b.box("mall_body", (0.0, 0.0, body_h * 0.5), (tx * 0.96, tz * 0.92, body_h), curtain, bevel=0.04, uv_scale=0.55)
        b.box("roof_slab", (0.0, 0.0, body_h + 0.12), (tx * 1.02, tz * 0.98, 0.24), frame, bevel=0.03)
        if item_id == "com-expo-hall":
            # Sweeping curved convention roof vault!
            arch = [(math.cos(math.pi * k / 12.0) * tx * 0.48, body_h + math.sin(math.pi * k / 12.0) * ty * 0.28) for k in range(13)]
            b.extrude_profile("expo_vault", arch + [(-tx * 0.48, body_h), (tx * 0.48, body_h)], tz * 0.96, frame, axis="Y", bevel=0.03)
        elif item_id == "com-auto-4s":
            # Glass showroom corner rotunda + cantilevered brand totem!
            b.cyl("showroom_drum", (-tx * 0.30, -tz * 0.28, body_h * 0.54), tx * 0.24, tx * 0.24, body_h * 1.08, glass, segs=24)
            b.box("totem_4s", (tx * 0.42, -tz * 0.47, body_h * 0.65), (0.45, 0.24, body_h * 1.25), frame, bevel=0.02)
        elif item_id == "com-retail-street":
            # Stepped shopfront canopies & warm awning bays
            for i in range(4):
                ax = -tx * 0.36 + i * (tx * 0.24)
                b.box(f"awn_{i}", (ax, -tz * 0.50, body_h * 0.42), (tx * 0.20, tz * 0.20, 0.10), b.pbr_mat("awn_r", "detail_painted", tint="#ea580c"), rot=(0.24, 0.0, 0.0), bevel=0.01)
        elif item_id == "com-supermarket":
            b.box("super_parapet", (0.0, -tz * 0.46, body_h + 0.42), (tx * 0.62, 0.22, 0.58), b.pbr_mat("sup_g", "detail_painted", tint="#16a34a"), bevel=0.02)
        else:  # com-mall-atrium
            b.cyl("atrium_skylight", (0.0, 0.0, body_h + 0.34), tx * 0.24, tx * 0.28, 0.38, glass, segs=24)
            for i in range(7):
                fx = -tx * 0.42 + (tx * 0.84 * i) / 6.0
                b.box(f"fin_{i}", (fx, -tz * 0.46, body_h * 0.5), (0.08, 0.20, body_h * 0.96), frame, bevel=0.01)
        b.box("sign_fascia", (0.0, -tz * 0.46 - 0.02, body_h * 0.88), (tx * 0.46, 0.12, 0.28), glow, bevel=0.01)
        return

    if is_twin:
        for side in (-1.0, 1.0):
            tw, td, th = tx * 0.40, tz * 0.72, ty - pod_h
            cx = side * tx * 0.26
            b.box(f"tower_{side:+.0f}", (cx, 0.0, pod_h + th * 0.5), (tw, td, th), curtain, bevel=0.04, uv_scale=0.45)
            for sx in (-1.0, 1.0):
                for sy in (-1.0, 1.0):
                    b.box(f"col_{side:+.0f}_{sx:+.0f}_{sy:+.0f}", (cx + sx * tw * 0.49, sy * td * 0.49, pod_h + th * 0.5), (0.14, 0.14, th + 0.15), frame, bevel=0.015)
            _add_rooftop_mep(b, cx, 0.0, pod_h + th, tw, td, frame, stone)
        b.box("skybridge", (0.0, 0.0, pod_h + (ty - pod_h) * 0.58), (tx * 0.26, tz * 0.28, ty * 0.08), glass, bevel=0.02)
        b.box("skybridge_bot", (0.0, 0.0, pod_h + (ty - pod_h) * 0.54), (tx * 0.28, tz * 0.30, 0.12), frame, bevel=0.01)
        return

    # Differentiated commercial skyscrapers & midrises
    tiers = 3 if (ty > 8.0 or is_spire) else 2
    rem_h = ty - pod_h - (ty * 0.14 if is_spire else 0.0)
    cur_z = pod_h
    n_fins = 7 if item_id in ("com-finance-center", "tech-building-11") else (4 if item_id in ("com-bank-branch", "com-boutique-hotel") else 5)
    for ti in range(tiers):
        frac = 1.0 - ti * (0.18 if item_id == "com-cbd-spire" else 0.13)
        tw, td = tx * 0.84 * frac, tz * 0.82 * frac
        th = rem_h * (0.46 if ti == 0 else (0.34 if ti == 1 else 0.20)) if tiers == 3 else rem_h * (0.62 if ti == 0 else 0.38)
        b.box(f"tier_{ti}", (0.0, 0.0, cur_z + th * 0.5), (tw, td, th), curtain, bevel=0.04, uv_scale=0.42)
        b.box(f"ledge_{ti}", (0.0, 0.0, cur_z + th), (tw * 1.03, td * 1.03, 0.18), frame, bevel=0.02)
        for fi in range(n_fins):
            fx = -tw * 0.44 + (tw * 0.88 * fi) / max(n_fins - 1, 1)
            b.box(f"vfin_{ti}_{fi}", (fx, -td * 0.50, cur_z + th * 0.5), (0.07, 0.12, th), frame, bevel=0.008)
        cur_z += th

    b.box("crown_trim", (0.0, 0.0, cur_z + 0.12), (tx * 0.52, tz * 0.52, 0.14), glow, bevel=0.01)
    _add_rooftop_mep(b, 0.0, 0.0, cur_z, tx * 0.58, tz * 0.58, frame, stone)
    if item_id == "com-media-tower":
        # Broadcast dish & twin antenna masts on media tower!
        b.cyl("bcast_mast", (0.0, 0.0, cur_z + ty * 0.10), 0.04, 0.22, ty * 0.18, frame, segs=12)
        b.cyl("bcast_ring", (0.0, 0.0, cur_z + ty * 0.09), tx * 0.22, tx * 0.22, 0.24, glow, segs=20)
    elif item_id == "com-finance-center":
        # Sculpted diagonal crown fin portal!
        b.box("crown_arch_l", (-tx * 0.20, 0.0, cur_z + ty * 0.07), (0.28, tz * 0.44, ty * 0.14), frame, bevel=0.02)
        b.box("crown_arch_r", (tx * 0.20, 0.0, cur_z + ty * 0.07), (0.28, tz * 0.44, ty * 0.14), frame, bevel=0.02)
        b.box("crown_cap", (0.0, 0.0, cur_z + ty * 0.14), (tx * 0.48, tz * 0.44, 0.22), frame, bevel=0.02)
    elif is_spire:
        b.cyl("spire_base", (0.0, 0.0, cur_z + ty * 0.05), 0.22, 0.42, ty * 0.08, frame, segs=16)
        b.cyl("spire_mast", (0.0, 0.0, cur_z + ty * 0.11), 0.03, 0.16, ty * 0.12, frame, segs=12)
    elif item_id == "com-boutique-hotel":
        # Rooftop pergola & illuminated boutique crown sign supported on 4 corner steel posts
        for sx in (-tx * 0.24, tx * 0.24):
            for sy in (-tz * 0.19, tz * 0.19):
                b.box(f"hp_{sx:+.2f}_{sy:+.2f}", (sx, sy, cur_z + 0.26), (0.08, 0.08, 0.56), frame, bevel=0.008)
        b.box("h_perg", (0.0, 0.0, cur_z + 0.52), (tx * 0.52, tz * 0.42, 0.08), frame, bevel=0.01)
    elif item_id == "com-bank-branch":
        # Classical modern granite entry portal surround
        b.box("bank_portal", (0.0, -tz * 0.50, pod_h * 0.56), (tx * 0.72, 0.28, pod_h * 1.12), stone, bevel=0.03)
    elif item_id == "com-plaza-podium":
        # Wide stepped terraced commercial podium
        b.box("plaza_wing", (tx * 0.34, 0.0, pod_h * 0.85), (tx * 0.32, tz * 0.90, pod_h * 1.4), curtain, bevel=0.03)
    elif item_id == "com-hotel-star":
        # Luxury 5-star hotel rooftop crown halo + grand glazed porte-cochere drop-off canopy
        b.cyl("hotel_halo", (0.0, 0.0, cur_z + 0.48), tx * 0.34, tx * 0.34, 0.14, glow, segs=24)
        b.box("porte_cochere", (0.0, -tz * 0.58, pod_h * 0.56), (tx * 0.70, tz * 0.28, 0.14), frame, bevel=0.02)
    elif item_id == "com-tech-hq":
        # Tech headquarters diagonal cantilevered sky-box lounge & rooftop helipad
        b.box("sky_lounge", (tx * 0.16, -tz * 0.18, pod_h + rem_h * 0.55), (tx * 0.54, tz * 0.36, rem_h * 0.16), glass, bevel=0.02)
        b.cyl("tech_heli", (0.0, 0.0, cur_z + 0.24), tx * 0.22, tx * 0.24, 0.08, frame, segs=20)
    elif item_id == "com-soho-hub":
        # SOHO creative hub vertical terraced corner balconies
        for bi in range(4):
            b.box(f"soho_b_{bi}", (tx * 0.38, -tz * 0.36, pod_h + rem_h * (0.20 + bi * 0.18)), (tx * 0.24, tz * 0.22, 0.16), stone, bevel=0.015)
    elif item_id == "com-incubator":
        # Innovation incubator illuminated rooftop glass conservatory box
        b.box("inc_box", (0.0, 0.0, cur_z + 0.52), (tx * 0.56, tz * 0.48, 0.88), glass, bevel=0.02)
        b.box("inc_cap", (0.0, 0.0, cur_z + 1.00), (tx * 0.62, tz * 0.54, 0.10), frame, bevel=0.015)
    elif item_id == "layered-office-building":
        # Distinct horizontal stepped facade sun-shading eyebrow bands seated flush on each corresponding tier!
        tier_fracs = (0.46, 0.34, 0.20) if tiers == 3 else (0.62, 0.38)
        for bi in range(3):
            bf = 0.24 + bi * 0.26
            acc = 0.0
            t_idx = 0
            for ti_i, tf in enumerate(tier_fracs):
                acc += tf
                t_idx = ti_i
                if bf <= acc:
                    break
            frac_b = 1.0 - t_idx * 0.13
            tw_b, td_b = tx * 0.84 * frac_b, tz * 0.82 * frac_b
            b.box(f"brow_{bi}", (0.0, -td_b * 0.50 - 0.05, pod_h + rem_h * bf), (tw_b * 1.04, 0.24, 0.12), frame, bevel=0.015)


def _build_residential(b: HDSceneBuilder, item_id: str, size: tuple[float, float, float]) -> None:
    tx, ty, tz = size
    is_villa = "villa" in item_id
    wall_tex = "facade_residential" if not is_villa else "ph_exterior_wall_cladding_03_neutral"
    wall = b.pbr_mat(
        "wall",
        wall_tex,
        tint=None if not is_villa else "#f3ede3",
        metallic=0.0 if is_villa else None,
        roughness=0.70 if is_villa else None,
        uv_scale=0.52,
        normal_strength=0.65 if is_villa else 0.95,
    )
    stone = b.pbr_mat("stone", "ph_plaster_brick_pattern_neutral" if "courtyard" in item_id else "ph_concrete_wall_008_neutral", tint="#b8a894" if "courtyard" in item_id else "#7c848f", metallic=0.0, roughness=0.82, normal_strength=0.85)
    travertine = b.pbr_mat("trav", "ph_plaster_brick_pattern_neutral", tint="#d8cab6", metallic=0.0, roughness=0.68, normal_strength=0.65)
    roof = b.pbr_mat("roof", "roof_chinese_tile" if "courtyard" in item_id or item_id == "villa" else "roof_terracotta", metallic=0.0, uv_scale=1.25)
    trim = b.pbr_mat("trim", "detail_metal", tint="#2c3540", roughness=0.30, metallic=0.82, normal_strength=0.25)
    fascia = b.pbr_mat("fascia", "arch_stucco", tint="#f6f2eb", metallic=0.0, roughness=0.58, normal_strength=0.25)
    glass = b.glass_mat("glass", "#1c3c56", alpha=0.76, roughness=0.04, metallic=0.28)
    warm_int = b.emissive_mat("warm_int", "#ffdfa8", strength=1.15)
    wood = b.pbr_mat("wood", "wood_cedar", metallic=0.0, roughness=0.56)

    if is_villa:
        # Flagship luxury modern architectural villa (extra-detailed for `ai-samples/villa`, distinct for modern/coastal/villa-a!)
        is_flat_mod = item_id in ("villa", "res-coastal-villa")
        # 1. Terraced slate garden plinth + approach concrete steps + subtle reflecting pool on coastal/flagship villa!
        b.box("plinth", (0.0, 0.0, ty * 0.05), (tx * 0.99, tz * 0.96, ty * 0.10), stone, bevel=0.025)
        b.box("steps_1", (tx * 0.22, -tz * 0.49, ty * 0.025), (tx * 0.26, tz * 0.16, ty * 0.05), fascia, bevel=0.012)
        b.box("steps_2", (tx * 0.22, -tz * 0.45, ty * 0.06), (tx * 0.24, tz * 0.10, ty * 0.04), fascia, bevel=0.012)
        if is_flat_mod:
            pool_m = b.glass_mat("pool_w", "#207a9e", alpha=0.78, roughness=0.04)
            b.box("pool_curb", (-tx * 0.24, -tz * 0.40, ty * 0.055), (tx * 0.44, tz * 0.18, ty * 0.07), stone, bevel=0.01)
            b.box("pool_water", (-tx * 0.24, -tz * 0.40, ty * 0.078), (tx * 0.40, tz * 0.14, ty * 0.03), pool_m)

        # 2. Interlocking architectural volumes (warm travertine base wing + crisp cantilevered white upper volume)
        b.box("ground_fl", (-tx * 0.02, 0.04, ty * 0.275), (tx * 0.84, tz * 0.74, ty * 0.35), travertine, bevel=0.025)
        b.box("upper_fl", (tx * 0.08, 0.02, ty * 0.61), (tx * 0.74, tz * 0.72, ty * 0.32), wall, bevel=0.025)
        b.box("slab_band", (0.0, 0.02, ty * 0.45), (tx * 0.92, tz * 0.84, 0.11), fascia, bevel=0.018)

        # 3. Supported cantilevered terrace with frameless glass balustrade & vertical cedar timber louver sun-screen!
        balc_x, balc_y, balc_w, balc_d = -tx * 0.26, -tz * 0.22, tx * 0.34, tz * 0.34
        b.box("balc_slab", (balc_x, balc_y, ty * 0.45), (balc_w, balc_d, 0.12), fascia, bevel=0.018)
        b.cyl("balc_col", (balc_x - balc_w * 0.42, balc_y - balc_d * 0.40, ty * 0.27), 0.06, 0.06, ty * 0.35, trim, segs=14)
        b.box("balc_gf", (balc_x, balc_y - balc_d * 0.46, ty * 0.545), (balc_w * 0.94, 0.028, ty * 0.21), glass, bevel=0.004)
        b.box("balc_rf", (balc_x, balc_y - balc_d * 0.46, ty * 0.65), (balc_w, 0.045, 0.035), trim, bevel=0.006)
        b.box("balc_gl", (balc_x - balc_w * 0.46, balc_y, ty * 0.545), (0.028, balc_d * 0.94, ty * 0.21), glass, bevel=0.004)
        b.box("balc_rl", (balc_x - balc_w * 0.46, balc_y, ty * 0.65), (0.045, balc_d, 0.035), trim, bevel=0.006)
        # Architectural vertical cedar sun-shading louver screen framed by top/bottom bronze rails into upper_fl!
        for rz in (ty * 0.47, ty * 0.75):
            b.box(f"lrail_{rz:.2f}", (tx * 0.375, -tz * 0.35, rz), (tx * 0.17, 0.14, 0.055), trim, bevel=0.006)
        for li in range(7):
            lx = tx * 0.305 + li * (tx * 0.023)
            b.box(f"louver_{li}", (lx, -tz * 0.36, ty * 0.61), (0.04, 0.09, ty * 0.29), wood, bevel=0.005)
        # Warm timber patio pergola rafters over front terrace
        for pi in range(5):
            px = balc_x - balc_w * 0.40 + pi * (balc_w * 0.20)
            b.box(f"perg_{pi}", (px, balc_y, ty * 0.43), (0.055, balc_d * 0.95, 0.08), wood, bevel=0.008)

        # 4. Deep recessed floor-to-ceiling bronze-framed panoramic windows with subtle warm interior depth!
        for wname, wx, wy, wz, ww, wd, wh in (
            ("win_gf", -tx * 0.14, -tz * 0.335, ty * 0.27, tx * 0.42, 0.08, ty * 0.26),
            ("win_uf", tx * 0.02, -tz * 0.345, ty * 0.61, tx * 0.44, 0.08, ty * 0.24),
            ("win_sr", tx * 0.405, 0.04, ty * 0.27, 0.08, tz * 0.40, ty * 0.24),
            ("win_sur", tx * 0.455, 0.02, ty * 0.61, 0.08, tz * 0.38, ty * 0.22),
        ):
            is_f = ww > wd
            b.box(f"{wname}_fr", (wx, wy, wz), (ww + (0.08 if is_f else 0.02), wd + (0.02 if is_f else 0.08), wh + 0.08), trim, bevel=0.01)
            # Warm recessed interior room backing behind glass (creates genuine architectural depth!)
            b.box(f"{wname}_in", (wx + (0.0 if is_f else -0.04), wy + (0.04 if is_f else 0.0), wz), (ww * 0.92, wd * 0.6, wh * 0.90), warm_int)
            b.box(wname, (wx, wy, wz), (ww, wd, wh), glass, bevel=0.004)
            for mi in (-0.28, 0.28):
                b.box(f"{wname}_m_{mi:+.2f}", (wx + (ww * mi if is_f else 0.0), wy + (0.0 if is_f else wd * mi), wz), (0.04 if is_f else ww + 0.03, wd + 0.03 if is_f else 0.04, wh), trim)

        # Timber pivot entry door + cantilevered glass/steel entry porch canopy
        b.box("door_fr", (tx * 0.22, -tz * 0.335, ty * 0.24), (tx * 0.18, 0.09, ty * 0.28), trim, bevel=0.01)
        b.box("entry_door", (tx * 0.22, -tz * 0.345, ty * 0.24), (tx * 0.14, 0.06, ty * 0.25), wood, bevel=0.01)
        b.box("door_canopy", (tx * 0.22, -tz * 0.43, ty * 0.39), (tx * 0.26, tz * 0.18, 0.07), trim, bevel=0.012)

        # 5. Distinct roof architecture per villa variant
        roof_z = ty * 0.77
        if item_id == "villa":
            # Flagship `ai-samples/villa`: dramatic overhanging modern low-slope cantilevered roof with warm timber soffit,
            # recessed upper clerestory ribbon & stacked-stone chimney mass!
            b.box("soffit_wood", (tx * 0.04, 0.0, roof_z + 0.01), (tx * 0.92, tz * 0.88, 0.06), wood, bevel=0.01)
            r_prof = [(-tx * 0.48, 0.0), (tx * 0.48, 0.0), (tx * 0.48, ty * 0.04), (-tx * 0.48, ty * 0.16)]
            b.extrude_profile("mono_roof", r_prof, tz * 0.90, trim, axis="Y", center=(tx * 0.04, 0.0, roof_z + 0.03), bevel=0.02)
            b.box("chimney", (tx * 0.36, tz * 0.24, ty * 0.56), (tx * 0.13, tz * 0.16, ty * 0.88), stone, bevel=0.02)
        elif item_id == "res-coastal-villa":
            # Flat architectural roof deck + glazed rooftop pavilion & skylight
            b.box("roof_slab", (tx * 0.04, 0.0, roof_z + 0.04), (tx * 0.90, tz * 0.86, 0.12), fascia, bevel=0.02)
            b.box("sky_pav", (tx * 0.10, tz * 0.08, roof_z + ty * 0.10), (tx * 0.38, tz * 0.34, ty * 0.20), glass, bevel=0.01)
            b.box("sky_cap", (tx * 0.10, tz * 0.08, roof_z + ty * 0.20), (tx * 0.46, tz * 0.42, 0.08), trim, bevel=0.015)
        else:  # res-villa-modern & villa-a: pitched terracotta tiled gable roof with ridge cap & chimney
            roof_cx, roof_cy = tx * 0.05, 0.02
            roof_prof = [(-tx * 0.46, 0.0), (tx * 0.46, 0.0), (0.0, ty * 0.23)]
            b.extrude_profile("pitched_roof", roof_prof, tz * 0.86, roof, axis="Y", center=(roof_cx, roof_cy, roof_z), bevel=0.02, uv_scale=1.1)
            b.box("eave_fascia", (roof_cx, roof_cy, roof_z - 0.02), (tx * 0.91, tz * 0.87, 0.09), fascia, bevel=0.01)
            b.box("ridge_cap", (roof_cx, roof_cy, roof_z + ty * 0.235), (0.14, tz * 0.88, 0.08), trim, bevel=0.015)
            b.box("chimney", (roof_cx - tx * 0.22, roof_cy + tz * 0.18, roof_z + ty * 0.18), (tx * 0.11, tz * 0.11, ty * 0.24), stone, bevel=0.015)
            if item_id == "villa-a":
                b.box("dormer", (tx * 0.14, -tz * 0.20, roof_z + ty * 0.10), (tx * 0.20, tz * 0.22, ty * 0.12), wall, bevel=0.015)
        return

    # Multi-story residential slab / tower with recessed balconies & glazed railings (differentiated!)
    pod_h = min(ty * 0.10, 1.1)
    b.box("plinth", (0.0, 0.0, pod_h * 0.5), (tx * 0.96, tz * 0.94, pod_h), stone, bevel=0.02)
    body_h = ty - pod_h - 0.35
    b.box("main_body", (0.0, 0.0, pod_h + body_h * 0.5), (tx * 0.90, tz * 0.82, body_h), wall, bevel=0.03, uv_scale=0.45)

    n_tiers = max(3, min(10, int(body_h / 1.35)))
    balc_xs = (-tx * 0.30, 0.0, tx * 0.30) if item_id == "res-dorm-block" else (-tx * 0.26, tx * 0.26)
    bw_frac = 0.24 if len(balc_xs) == 3 else 0.32
    for fi in range(n_tiers):
        fz = pod_h + (body_h * (fi + 0.5)) / n_tiers
        for bx in balc_xs:
            b.box(f"balc_slab_{fi}_{bx:+.2f}", (bx, -tz * 0.46, fz - 0.12), (tx * bw_frac, tz * 0.16, 0.08), stone, bevel=0.01)
            b.box(f"balc_glass_{fi}_{bx:+.2f}", (bx, -tz * 0.53, fz + 0.06), (tx * (bw_frac - 0.02), 0.04, 0.28), glass, bevel=0.004)
            b.box(f"balc_rail_{fi}_{bx:+.2f}", (bx, -tz * 0.53, fz + 0.21), (tx * bw_frac, 0.05, 0.04), trim, bevel=0.004)

    for px in (-tx * 0.45, 0.0, tx * 0.45):
        b.box(f"pilaster_{px:+.1f}", (px, -tz * 0.42, pod_h + body_h * 0.5), (0.14, 0.14, body_h), stone, bevel=0.015)

    if item_id == "res-eco-housing":
        # Rooftop solar pergola supported on 4 structural steel roof legs
        for sx in (-tx * 0.30, tx * 0.30):
            for sy in (-tz * 0.20, tz * 0.20):
                b.box(f"epv_p_{sx:+.2f}_{sy:+.2f}", (sx, sy, pod_h + body_h + 0.19), (0.08, 0.08, 0.46), trim)
        b.box("eco_pv", (0.0, 0.0, pod_h + body_h + 0.38), (tx * 0.72, tz * 0.54, 0.08), b.pbr_mat("epv", "solar_pv"), rot=(0.18, 0.0, 0.0), bevel=0.01)
    elif item_id == "res-twin-flat":
        # Stepped double-gable pitched roof
        for sx in (-tx * 0.22, tx * 0.22):
            b.extrude_profile(f"tg_{sx:+.2f}", [(-tx * 0.24, 0.0), (tx * 0.24, 0.0), (0.0, 0.45)], tz * 0.84, roof, axis="Y", center=(sx, 0.0, pod_h + body_h), bevel=0.015)
    elif item_id in ("res-townhouse-a", "res-townhouse-b"):
        # European pitched terracotta/slate townhouse mansard roof + twin entry stoops!
        th_roof = roof if item_id == "res-townhouse-a" else trim
        b.extrude_profile("th_gable", [(-tx * 0.48, 0.0), (tx * 0.48, 0.0), (tx * 0.34, 0.65), (-tx * 0.34, 0.65)], tz * 0.86, th_roof, axis="Y", center=(0.0, 0.0, pod_h + body_h), bevel=0.02)
        for sx in (-tx * 0.26, tx * 0.26):
            b.box(f"stoop_{sx:+.2f}", (sx, -tz * 0.50, pod_h * 0.55), (tx * 0.22, tz * 0.18, 0.10), trim, bevel=0.01)
        if item_id == "res-townhouse-b":
            b.box("th_dormer", (0.0, -tz * 0.34, pod_h + body_h + 0.36), (tx * 0.24, tz * 0.22, 0.38), wall, bevel=0.015)
    elif item_id == "res-duplex-loft":
        # Industrial loft penthouse setback with warm wood deck & skylight
        b.box("loft_pent", (tx * 0.10, 0.0, pod_h + body_h + 0.38), (tx * 0.58, tz * 0.56, 0.88), glass, bevel=0.02)
        b.box("loft_cap", (tx * 0.10, 0.0, pod_h + body_h + 0.84), (tx * 0.66, tz * 0.64, 0.12), trim, bevel=0.015)
    elif item_id == "res-senior-care":
        # Warm stone entrance portico & glazed rooftop sunroom conservatory
        b.box("care_portico", (0.0, -tz * 0.52, pod_h * 0.72), (tx * 0.46, tz * 0.22, 0.14), wood, bevel=0.015)
        b.box("sunroom", (0.0, 0.0, pod_h + body_h + 0.28), (tx * 0.54, tz * 0.44, 0.64), glass, bevel=0.02)
    elif item_id == "res-staff-quarters":
        # Rooftop twin solar thermal water-heater racks + concrete stairwell bulkhead
        b.box("stair_hd", (-tx * 0.24, 0.0, pod_h + body_h + 0.34), (tx * 0.28, tz * 0.36, 0.78), stone, bevel=0.02)
        for sx in (tx * 0.08, tx * 0.30):
            b.box(f"swh_leg_{sx:+.2f}", (sx, 0.0, pod_h + body_h + 0.10), (tx * 0.14, tz * 0.32, 0.28), trim, bevel=0.01)
            b.box(f"swh_{sx:+.2f}", (sx, 0.0, pod_h + body_h + 0.24), (tx * 0.18, tz * 0.42, 0.08), b.pbr_mat("swp", "solar_pv"), rot=(0.35, 0.0, 0.0))
    elif item_id == "res-apartment-6f":
        # Stepped modern cornice crown & vertical corner accent fins
        b.box("apt_crown", (0.0, 0.0, pod_h + body_h + 0.10), (tx * 0.96, tz * 0.88, 0.28), fascia, bevel=0.02)
        _add_rooftop_mep(b, 0.0, 0.0, pod_h + body_h + 0.22, tx * 0.74, tz * 0.68, trim, stone)
    else:
        _add_rooftop_mep(b, 0.0, 0.0, pod_h + body_h, tx * 0.90, tz * 0.82, trim, stone)


def _build_factory_or_industrial(b: HDSceneBuilder, item_id: str, size: tuple[float, float, float]) -> None:
    """100% distinct architectural archetypes across all factory & industrial plants (breaks 9-item duplicate cluster!)."""
    tx, ty, tz = size
    cladding = b.pbr_mat("cladding", "corrugated_steel", tint="#d2dce6" if any(k in item_id for k in ("cleanroom", "pharma", "cold", "food")) else "#9fb0c4", normal_strength=1.15)
    accent = b.pbr_mat("accent", "detail_painted", tint="#2563eb" if any(k in item_id for k in ("battery", "cleanroom", "water", "cold")) else ("#16a34a" if "food" in item_id else "#d97706"), roughness=0.38)
    concrete = b.pbr_mat("concrete", "ph_concrete_wall_008_neutral", tint="#7e8792", metallic=0.0, roughness=0.86, normal_strength=0.85)
    steel = b.pbr_mat("steel", "ph_metal_plate_02_neutral", tint="#475569", roughness=0.36, metallic=0.82, normal_strength=0.65)
    red_b = b.pbr_mat("red_b", "detail_painted", tint="#dc2626", roughness=0.40)
    glass = b.glass_mat("clerestory", "#1e3e58", alpha=0.72)

    if item_id == "ind-hangar-aircraft":
        arch_pts = [(math.cos(math.pi * i / 12.0) * tx * 0.5, math.sin(math.pi * i / 12.0) * ty * 0.65 + ty * 0.35) for i in range(13)] + [(-tx * 0.5, 0.0), (tx * 0.5, 0.0)]
        b.extrude_profile("hangar_shell", arch_pts, tz * 0.94, cladding, axis="Y", bevel=0.04)
        b.box("hangar_door", (0.0, -tz * 0.48, ty * 0.32), (tx * 0.72, 0.12, ty * 0.62), steel, bevel=0.02)
        b.box("stripe", (0.0, -tz * 0.49, ty * 0.64), (tx * 0.88, 0.08, 0.22), accent, bevel=0.01)
        return

    if item_id == "ind-gas-station":
        b.box("pad", (0.0, 0.0, 0.08), (tx * 0.96, tz * 0.92, 0.16), concrete, bevel=0.02)
        b.box("canopy", (0.0, 0.0, ty * 0.86), (tx * 0.98, tz * 0.84, ty * 0.22), cladding, bevel=0.03)
        b.box("fascia", (0.0, -tz * 0.42 - 0.02, ty * 0.86), (tx * 0.99, 0.12, ty * 0.14), accent, bevel=0.01)
        for cx in (-tx * 0.28, tx * 0.28):
            b.box(f"col_{cx:+.1f}", (cx, 0.0, ty * 0.44), (0.34, 0.34, ty * 0.72), steel, bevel=0.02)
            b.box(f"island_{cx:+.1f}", (cx, 0.0, 0.22), (0.72, tz * 0.58, 0.20), concrete, bevel=0.03)
            for py in (-tz * 0.16, tz * 0.16):
                b.box(f"pump_{cx:+.1f}_{py:+.1f}", (cx, py, 0.72), (0.42, 0.32, 0.90), accent, bevel=0.02)
        return

    if item_id == "ind-power-plant":
        # Comprehensive Energy Power Station: tall turbine generator hall + twin red/white striped tall exhaust stacks
        # + exterior step-up transformer switchyard bay + insulated steam header ducts!
        b.box("plinth", (0.0, 0.0, ty * 0.06), (tx * 0.98, tz * 0.94, ty * 0.12), concrete, bevel=0.02)
        b.box("turbine_hall", (-tx * 0.12, 0.0, ty * 0.36), (tx * 0.66, tz * 0.82, ty * 0.54), cladding, bevel=0.03)
        b.box("boiler_bay", (-tx * 0.26, tz * 0.14, ty * 0.52), (tx * 0.36, tz * 0.46, ty * 0.72), steel, bevel=0.03)
        b.box("clerestory", (-tx * 0.12, -tz * 0.42, ty * 0.52), (tx * 0.54, 0.08, ty * 0.12), glass, bevel=0.01)
        # Twin tall tapered power-plant smokestacks with red/white aviation warning bands
        for sy in (-tz * 0.18, tz * 0.22):
            b.cyl(f"stack_{sy:+.2f}", (tx * 0.34, sy, ty * 0.56), tx * 0.05, tx * 0.09, ty * 0.98, concrete, segs=20)
            b.cyl(f"sband_{sy:+.2f}", (tx * 0.34, sy, ty * 0.86), tx * 0.06, tx * 0.065, ty * 0.10, red_b, segs=20)
            b.cyl(f"duct_{sy:+.2f}", (tx * 0.16, sy, ty * 0.44), 0.18, 0.18, tx * 0.32, steel, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
        # Exterior step-up transformer yard on front-right
        for tx_o in (tx * 0.28, tx * 0.42):
            b.box(f"xfmr_{tx_o:.2f}", (tx_o, -tz * 0.34, ty * 0.20), (tx * 0.11, tz * 0.18, ty * 0.22), steel, bevel=0.02)
            b.cyl(f"bush_{tx_o:.2f}", (tx_o, -tz * 0.34, ty * 0.36), 0.04, 0.06, ty * 0.12, b.pbr_mat("porc", "detail_painted", tint="#78350f"), segs=10)
        return

    if item_id in ("fac-auto-stamping", "fac-textile-mill", "fac-assembly-hall"):
        # Multi-bay iconic SAWTOOTH north-light skylight factory roof!
        n_bays = 4 if item_id == "fac-auto-stamping" else 3
        wall_h = ty * 0.64
        b.box("dado", (0.0, 0.0, ty * 0.12), (tx * 0.96, tz * 0.90, ty * 0.24), concrete, bevel=0.02)
        b.box("hall", (0.0, 0.0, ty * 0.24 + wall_h * 0.40), (tx * 0.94, tz * 0.88, wall_h * 0.80), cladding, bevel=0.03)
        b.box("stripe", (0.0, -tz * 0.44 - 0.01, wall_h * 0.92), (tx * 0.95, 0.10, ty * 0.07), accent, bevel=0.01)
        bay_w = (tx * 0.94) / n_bays
        for bi in range(n_bays):
            bx = -tx * 0.47 + (bi + 0.5) * bay_w
            saw_p = [(-bay_w * 0.50, 0.0), (bay_w * 0.50, 0.0), (-bay_w * 0.36, ty * 0.24)]
            b.extrude_profile(f"saw_{bi}", saw_p, tz * 0.90, cladding, axis="Y", center=(bx, 0.0, wall_h + ty * 0.10), bevel=0.015)
            b.box(f"skyg_{bi}", (bx - bay_w * 0.42, 0.0, wall_h + ty * 0.21), (0.08, tz * 0.84, ty * 0.20), glass, rot=(0.0, -0.35, 0.0))
        if item_id == "fac-auto-stamping":
            b.box("press_annex", (tx * 0.38, tz * 0.22, ty * 0.46), (tx * 0.22, tz * 0.42, ty * 0.82), steel, bevel=0.03)
        elif item_id == "fac-assembly-hall":
            b.box("office_wing", (-tx * 0.26, -tz * 0.46, ty * 0.36), (tx * 0.42, tz * 0.18, ty * 0.62), glass, bevel=0.02)
        return

    if item_id in ("fac-cleanroom", "fac-pharma-gmp"):
        # High-tech white modular semiconductor/GMP cleanroom fab with rooftop stainless exhaust scrubbers, huge round ducts & glazed front spine!
        b.box("fab_main", (0.0, 0.06, ty * 0.38), (tx * 0.94, tz * 0.78, ty * 0.74), cladding, bevel=0.04)
        b.box("office_spine", (0.0, -tz * 0.40, ty * 0.34), (tx * 0.84, tz * 0.18, ty * 0.60), glass, bevel=0.02)
        b.box("blue_fascia", (0.0, -tz * 0.49, ty * 0.64), (tx * 0.88, 0.08, ty * 0.10), accent, bevel=0.01)
        # Rooftop stainless scrubber towers & large cleanroom HVAC ducts
        n_scrub = 4 if item_id == "fac-cleanroom" else 2
        for si in range(n_scrub):
            sx = -tx * 0.32 + (tx * 0.64 * si) / max(n_scrub - 1, 1)
            b.cyl(f"scrub_{si}", (sx, tz * 0.12, ty * 0.88), tx * 0.06, tx * 0.07, ty * 0.34, steel, segs=18)
        b.cyl("air_duct", (0.0, -tz * 0.10, ty * 0.82), tx * 0.055, tx * 0.055, tx * 0.76, steel, segs=16, rot=(0.0, math.pi * 0.5, 0.0))
        return

    if item_id in ("fac-warehouse-logi", "fac-cold-storage", "fac-packaging-hall"):
        # Modern wide logistics / cold-storage distribution center with 6 recessed dock levelers & dock shelters!
        is_cold = item_id == "fac-cold-storage"
        b.box("apron", (0.0, -tz * 0.04, 0.08), (tx * 0.99, tz * 0.98, 0.16), concrete, bevel=0.02)
        hall_h = ty * 0.85 - 0.10
        b.box("hall", (0.0, tz * 0.06, 0.10 + hall_h * 0.5), (tx * 0.96, tz * 0.78, hall_h), cladding, bevel=0.03)
        b.box("dock_canopy", (0.0, -tz * 0.40, ty * 0.50), (tx * 0.92, tz * 0.18, 0.10), accent, bevel=0.015)
        n_docks = 6 if item_id == "fac-warehouse-logi" else (4 if is_cold else 5)
        for di in range(n_docks):
            dx = -tx * 0.40 + (tx * 0.80 * di) / max(n_docks - 1, 1)
            b.box(f"dock_{di}", (dx, -tz * 0.33, 0.10 + ty * 0.19), (tx * 0.09, 0.16, ty * 0.38), steel, bevel=0.01)
        if is_cold:
            # Rooftop ammonia refrigeration condenser banks + insulated pipe bridge!
            for cx in (-tx * 0.24, tx * 0.24):
                b.box(f"cond_{cx:+.2f}", (cx, 0.0, ty * 0.92), (tx * 0.32, tz * 0.34, ty * 0.18), steel, bevel=0.02)
        elif item_id == "fac-packaging-hall":
            b.box("roof_mon", (0.0, tz * 0.06, ty * 0.90), (tx * 0.64, tz * 0.22, ty * 0.14), glass, bevel=0.015)
        return

    # Distinct variations for remaining factories & heavy industrial halls
    dado_h = ty * 0.22
    wall_h = ty * 0.54
    b.box("dado", (0.0, 0.0, dado_h * 0.5), (tx * 0.96, tz * 0.90, dado_h), concrete, bevel=0.02)
    b.box("hall", (0.0, 0.0, dado_h + wall_h * 0.5), (tx * 0.94, tz * 0.88, wall_h), cladding, bevel=0.03, uv_scale=0.6)
    b.box("brand_band", (0.0, -tz * 0.44 - 0.01, dado_h + wall_h * 0.84), (tx * 0.95, 0.10, ty * 0.07), accent, bevel=0.008)
    r_prof = [(-tx * 0.50, 0.0), (tx * 0.50, 0.0), (0.0, ty * 0.22)]
    b.extrude_profile("roof", r_prof, tz * 0.94, cladding, axis="Y", center=(0.0, 0.0, dado_h + wall_h), bevel=0.02)
    b.box("ridge_vent", (0.0, 0.0, dado_h + wall_h + ty * 0.22), (tx * 0.24, tz * 0.72, ty * 0.09), steel, bevel=0.015)
    b.box("clerestory", (0.0, -tz * 0.44 - 0.01, dado_h + wall_h * 0.62), (tx * 0.82, 0.12, ty * 0.14), glass, bevel=0.01)

    n_doors = 2 if item_id in ("fac-food-plant", "ind-substation-house") else 3
    for di in range(n_doors):
        dx = (-tx * 0.24 + di * tx * 0.48) if n_doors == 2 else (-tx * 0.26 + di * tx * 0.26)
        b.box(f"door_{di}", (dx, -tz * 0.44 - 0.02, ty * 0.22), (tx * 0.18, 0.14, ty * 0.36), steel, bevel=0.01)
        b.box(f"awning_{di}", (dx, -tz * 0.44 - 0.16, ty * 0.42), (tx * 0.21, 0.42, 0.07), accent, bevel=0.01)

    if item_id in ("ind-grain-depot", "ind-cement-kiln-house"):
        # Twin/triple external bulk grain/cement silos + top conveyor bridge!
        for sy in (-tz * 0.24, 0.0, tz * 0.24):
            b.cyl(f"silo_{sy:+.2f}", (tx * 0.46, sy, ty * 0.50), tx * 0.12, tx * 0.12, ty * 0.96, cladding, segs=20, bevel_caps=0.03)
    elif item_id in ("ind-water-plant-house", "ind-wastewater-house"):
        # Side outdoor circular clarifier / aeration basin tank!
        water = b.glass_mat("basin_w", "#1e6e8e", alpha=0.72)
        b.cyl("basin_w", (tx * 0.44, 0.0, ty * 0.16), tx * 0.22, tx * 0.24, ty * 0.30, concrete, segs=22)
        b.cyl("basin_liq", (tx * 0.44, 0.0, ty * 0.28), tx * 0.19, tx * 0.19, 0.06, water, segs=22)
        if item_id == "ind-wastewater-house":
            b.box("bridge_arm", (tx * 0.44, 0.0, ty * 0.34), (tx * 0.40, 0.14, 0.08), steel)
    elif item_id in ("ind-smelter-hall", "industrial-plant"):
        # Twin industrial furnace exhaust stacks + baghouse collector
        for sy in (-tz * 0.22, tz * 0.22):
            b.cyl(f"stack_{sy:+.2f}", (tx * 0.44, sy, ty * 0.64), 0.20, 0.28, ty * 1.18, steel, segs=18)
        if item_id == "ind-smelter-hall":
            b.box("baghouse", (-tx * 0.46, 0.0, ty * 0.42), (tx * 0.18, tz * 0.46, ty * 0.72), steel, bevel=0.02)
    elif item_id == "fac-battery-gigafab":
        # Rooftop solar PV array across gigafactory roof!
        b.box("giga_pv", (0.0, 0.0, dado_h + wall_h + ty * 0.15), (tx * 0.72, tz * 0.78, 0.08), b.pbr_mat("gpv", "solar_pv"), bevel=0.01)
    elif item_id == "fac-steel-workshop":
        # Exterior steel portal crane runway columns along front!
        for cx in (-tx * 0.44, 0.0, tx * 0.44):
            b.box(f"butt_{cx:+.2f}", (cx, -tz * 0.48, ty * 0.44), (0.20, 0.28, ty * 0.84), steel, bevel=0.015)
    elif item_id == "ind-substation-house":
        # Rooftop HV portal gantries & bushings rooted solidly through roof into hall!
        for px in (-tx * 0.26, tx * 0.26):
            b.cyl(f"hvp_{px:+.2f}", (px, -tz * 0.18, dado_h + wall_h + ty * 0.23), 0.07, 0.09, ty * 0.48, steel, segs=12)
        b.box("hv_beam", (0.0, -tz * 0.18, dado_h + wall_h + ty * 0.46), (tx * 0.62, 0.12, 0.12), steel)
    elif item_id == "ind-chem-reactor-hall":
        # External tall stainless distillation column + spherical pressure storage tank + steel pipe bridge!
        b.cyl("distill_col", (tx * 0.46, tz * 0.12, ty * 0.62), tx * 0.08, tx * 0.08, ty * 1.16, steel, segs=20, bevel_caps=0.04)
        b.sphere("chem_sphere", (tx * 0.44, -tz * 0.24, ty * 0.32), (tx * 0.15, tx * 0.15, tx * 0.15), cladding, segs=18, rings=12)
        b.cyl("pipe_br", (tx * 0.22, tz * 0.12, ty * 0.56), 0.14, 0.14, tx * 0.44, accent, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
    elif item_id == "ind-boiler-house":
        # Stepped steel steam boiler penthouse + twin tall insulated flues + coal bunker hopper!
        b.box("boiler_pent", (-tx * 0.16, 0.0, dado_h + wall_h + ty * 0.24), (tx * 0.48, tz * 0.62, ty * 0.36), steel, bevel=0.025)
        for fy in (-tz * 0.20, tz * 0.20):
            b.cyl(f"flue_{fy:+.2f}", (tx * 0.32, fy, ty * 0.66), 0.22, 0.28, ty * 1.18, red_b, segs=16)
    elif item_id == "ind-coal-prep-plant":
        # Inclined covered coal conveyor gallery rising into washery tower!
        b.box("wash_tower", (-tx * 0.22, 0.0, ty * 0.58), (tx * 0.42, tz * 0.66, ty * 0.96), steel, bevel=0.03)
        b.box("conv_bridge", (tx * 0.22, -tz * 0.12, ty * 0.52), (tx * 0.68, tz * 0.20, ty * 0.18), accent, rot=(0.0, -0.48, 0.0), bevel=0.02)
    elif item_id == "fac-food-plant":
        # Twin hygienic stainless ingredient silos + green hygienic canopy band!
        for sy in (-tz * 0.18, tz * 0.18):
            b.cyl(f"food_silo_{sy:+.2f}", (tx * 0.44, sy, ty * 0.48), tx * 0.12, tx * 0.12, ty * 0.88, steel, segs=20, bevel_caps=0.04)
    elif item_id == "fac-machining-bay":
        # Full-length high-bay glass clerestory monitor + side CNC office annex!
        b.box("cnc_mon", (0.0, 0.0, dado_h + wall_h + ty * 0.25), (tx * 0.34, tz * 0.82, ty * 0.16), glass, bevel=0.015)
        b.box("cnc_annex", (-tx * 0.46, -tz * 0.16, ty * 0.28), (tx * 0.22, tz * 0.44, ty * 0.48), glass, bevel=0.02)
    elif item_id == "factory-a":
        # Front glazed administrative office block + twin rooftop extractor domes rooted solidly in roof!
        b.box("admin_f", (-tx * 0.18, -tz * 0.48, ty * 0.26), (tx * 0.46, tz * 0.22, ty * 0.44), glass, bevel=0.02)
        for ex in (-tx * 0.22, tx * 0.22):
            b.cyl(f"ext_{ex:+.2f}", (ex, 0.0, dado_h + wall_h + ty * 0.19), 0.24, 0.28, ty * 0.32, steel, segs=16)


def _build_structures_and_traditional(b: HDSceneBuilder, item_id: str, size: tuple[float, float, float]) -> None:
    tx, ty, tz = size
    concrete = b.pbr_mat("concrete", "detail_concrete", tint="#9ca3af", metallic=0.0, roughness=0.84)
    steel = b.pbr_mat("steel", "detail_metal", tint="#475569", roughness=0.35, metallic=0.84)
    red_wood = b.pbr_mat("red_wood", "wood_cedar", tint="#8f231e", metallic=0.0, roughness=0.52)
    tile = b.pbr_mat("tile", "roof_chinese_tile", tint="#383e48", metallic=0.0, roughness=0.76, uv_scale=1.4)
    glass = b.glass_mat("glass", "#275170", alpha=0.58)
    cream = b.pbr_mat("cream", "detail_concrete", tint="#e6dfd2", metallic=0.0, roughness=0.82)

    if item_id == "str-cooling-tower-hyper":
        b.cyl("basin", (0.0, 0.0, 0.22), tx * 0.48, tx * 0.50, 0.44, concrete, segs=32)
        for i in range(16):
            a = (2.0 * math.pi * i) / 16.0
            a2 = a + 0.22
            b.tube_path(f"vcol_{i}", [(math.cos(a) * tx * 0.44, math.sin(a) * tx * 0.44, 0.35), (math.cos(a2) * tx * 0.41, math.sin(a2) * tx * 0.41, ty * 0.18)], [0.09, 0.08], concrete, segs=6)
        prof = [(tx * (0.29 + 0.14 * ((k / 13.0 - 0.72) / 0.72) ** 2), ty * (0.17 + (k / 13.0) * 0.83)) for k in range(14)]
        b.lathe("hyper_shell", prof, (0.0, 0.0, 0.0), concrete, segs=32, cap_top=False, cap_bottom=False)
        return

    if item_id in ("str-arch-bridge", "str-cable-bridge-pylon", "str-viaduct-pier"):
        asphalt = b.pbr_mat("asphalt", "asphalt", metallic=0.0, roughness=0.88)
        b.box("deck", (0.0, 0.0, ty * 0.34), (tx, tz * 0.92, 0.26), asphalt, bevel=0.02)
        b.box("girder", (0.0, 0.0, ty * 0.29), (tx, tz * 0.82, 0.24), concrete, bevel=0.02)
        for sy in (-tz * 0.44, tz * 0.44):
            b.box(f"rail_{sy:+.1f}", (0.0, sy, ty * 0.34 + 0.22), (tx, 0.07, 0.26), steel, bevel=0.01)
        if item_id == "str-arch-bridge":
            for sy in (-tz * 0.40, tz * 0.40):
                pts = [(-tx * 0.46 + tx * 0.92 * (k / 14.0), sy, ty * 0.34 + math.sin(math.pi * k / 14.0) * ty * 0.62) for k in range(15)]
                b.tube_path(f"arch_{sy:+.1f}", pts, 0.14, steel, segs=10)
                for k in range(2, 13, 2):
                    p = pts[k]
                    b.cyl(f"susp_{sy:+.1f}_{k}", (p[0], sy, (p[2] + ty * 0.34) * 0.5), 0.03, 0.03, p[2] - ty * 0.34, steel, segs=6)
        elif item_id == "str-cable-bridge-pylon":
            for sy in (-tz * 0.44, tz * 0.44):
                b.tube_path(f"leg_{sy:+.1f}", [(0.0, sy, 0.0), (0.0, sy * 0.65, ty * 0.68), (0.0, 0.0, ty * 0.98)], [0.34, 0.28, 0.22], concrete, segs=8)
                for ci in range(1, 7):
                    z_att = ty * (0.62 + ci * 0.055)
                    for side in (-1.0, 1.0):
                        b.tube_path(f"cab_{sy:+.1f}_{side:+.0f}_{ci}", [(0.0, sy * 0.3, z_att), (side * tx * (0.12 + ci * 0.062), sy * 0.95, ty * 0.36)], 0.025, steel, segs=6)
            b.box("crossbeam", (0.0, 0.0, ty * 0.62), (0.36, tz * 0.72, 0.28), concrete, bevel=0.02)
        else:
            for px in (-tx * 0.30, tx * 0.30):
                b.cyl(f"pier_{px:+.1f}", (px, 0.0, ty * 0.15), 0.36, 0.44, ty * 0.30, concrete, segs=16)
        return

    if item_id in ("oth-pagoda-5f", "oth-park-gazebo-hex", "oth-archway-gate", "ancient-town"):
        if item_id == "oth-archway-gate":
            b.box("base_plinth", (0.0, 0.0, 0.14), (tx * 0.96, tz * 0.75, 0.28), cream, bevel=0.03)
            for cx in (-tx * 0.40, -tx * 0.16, tx * 0.16, tx * 0.40):
                ch = ty * 0.90 if abs(cx) < tx * 0.25 else ty * 0.78
                b.cyl(f"col_{cx:+.1f}", (cx, 0.0, 0.14 + ch * 0.5), 0.11, 0.13, ch, red_wood, segs=16)
                b.box(f"drum_{cx:+.1f}", (cx, 0.0, 0.34), (0.34, 0.44, 0.32), cream, bevel=0.03)
            b.box("lintel_main", (0.0, 0.0, ty * 0.78), (tx * 0.90, 0.22, 0.28), red_wood, bevel=0.02)
            b.box("plaque_board", (0.0, 0.0, ty * 0.86), (tx * 0.36, 0.20, ty * 0.16), red_wood, bevel=0.015)
            for rx, rw, rz in ((0.0, tx * 0.48, ty * 0.92), (-tx * 0.32, tx * 0.30, ty * 0.78), (tx * 0.32, tx * 0.30, ty * 0.78)):
                rprof = [(-rw * 0.56, 0.0), (rw * 0.56, 0.0), (rw * 0.32, 0.18), (0.0, 0.34), (-rw * 0.32, 0.18)]
                b.extrude_profile(f"roof_{rx:+.1f}", rprof, tz * 0.88, tile, axis="Y", center=(rx, 0.0, rz), bevel=0.02)
            return
        if item_id == "oth-pagoda-5f":
            b.cyl("base", (0.0, 0.0, 0.24), tx * 0.46, tx * 0.50, 0.48, cream, segs=8)
            cur_z = 0.48
            for tier in range(5):
                frac = 1.0 - tier * 0.13
                th = (ty * 0.76) / 5.0
                r_body = tx * 0.34 * frac
                b.cyl(f"body_{tier}", (0.0, 0.0, cur_z + th * 0.45), r_body * 0.96, r_body, th * 0.9, cream if tier % 2 == 0 else red_wood, segs=8)
                eave_prof = [(r_body * 1.48, cur_z + th * 0.82), (r_body * 1.18, cur_z + th * 0.94), (r_body * 0.85, cur_z + th * 1.12)]
                b.lathe(f"eave_{tier}", eave_prof, (0.0, 0.0, 0.0), tile, segs=8, smooth=False)
                cur_z += th
            b.cyl("finial", (0.0, 0.0, cur_z + ty * 0.08), 0.02, 0.14, ty * 0.18, steel, segs=12)
            return
        if item_id == "oth-park-gazebo-hex":
            b.cyl("plinth", (0.0, 0.0, 0.14), tx * 0.46, tx * 0.50, 0.28, cream, segs=6)
            col_h = ty * 0.66 - 0.18
            for i in range(6):
                a = (2.0 * math.pi * i) / 6.0
                b.cyl(f"col_{i}", (math.cos(a) * tx * 0.36, math.sin(a) * tx * 0.36, 0.18 + col_h * 0.5), 0.08, 0.09, col_h, red_wood, segs=12)
            b.lathe("hex_roof", [(tx * 0.56, ty * 0.62), (tx * 0.34, ty * 0.78), (tx * 0.12, ty * 0.92), (0.02, ty * 1.0)], (0.0, 0.0, 0.0), tile, segs=6, smooth=False)
            return
        # Authentic Jiangnan traditional courtyard cluster (`ancient-town`): stone paved courtyard,
        # stepped Hui-style horse-head gable walls (马头墙), dark ceramic tiled curved eaves, red timber colonnades & glowing lattice windows!
        plaster_w = b.pbr_mat("jt_plaster", "ph_plastered_wall_neutral", tint="#eee8dc", metallic=0.0, roughness=0.82, normal_strength=0.75)
        brick_g = b.pbr_mat("jt_brick", "ph_concrete_wall_003_neutral", tint="#626870", metallic=0.0, roughness=0.86, normal_strength=0.95)
        slate_p = b.pbr_mat("jt_pave", "ph_granite_tile_neutral", tint="#8c9096", metallic=0.0, roughness=0.84)
        tile = b.pbr_mat("jt_tile", "ph_grey_roof_tiles_02_neutral", tint="#383e48", metallic=0.0, roughness=0.76, uv_scale=1.4)
        warm_win = b.emissive_mat("jt_win", "#ffcf86", strength=1.5)
        b.box("courtyard_base", (0.0, 0.0, 0.12), (tx * 0.98, tz * 0.98, 0.24), slate_p, bevel=0.025)
        # Perimeter gray-brick courtyard walls + front traditional gateway arch
        b.box("wall_f_l", (-tx * 0.32, -tz * 0.45, 0.24 + ty * 0.16), (tx * 0.30, 0.16, ty * 0.32), plaster_w, bevel=0.015)
        b.box("wall_f_r", ( tx * 0.32, -tz * 0.45, 0.24 + ty * 0.16), (tx * 0.30, 0.16, ty * 0.32), plaster_w, bevel=0.015)
        b.box("wall_cap_l", (-tx * 0.32, -tz * 0.45, 0.24 + ty * 0.33), (tx * 0.32, 0.26, 0.08), tile, bevel=0.01)
        b.box("wall_cap_r", ( tx * 0.32, -tz * 0.45, 0.24 + ty * 0.33), (tx * 0.32, 0.26, 0.08), tile, bevel=0.01)
        # Main north hall + east/west wing pavilions + front gatehouse
        halls = (
            (0.0,        tz * 0.24,  tx * 0.78, tz * 0.32, ty * 0.62, True),
            (-tx * 0.32, -tz * 0.08, tx * 0.26, tz * 0.46, ty * 0.44, False),
            ( tx * 0.32, -tz * 0.08, tx * 0.26, tz * 0.46, ty * 0.44, False),
            (0.0,        -tz * 0.40, tx * 0.30, tz * 0.18, ty * 0.42, False),
        )
        for idx, (ox, oy, bw, bd, bh, is_main) in enumerate(halls):
            # Stone plinth + plaster wall core + red timber eaves & columns
            b.box(f"hplinth_{idx}", (ox, oy, 0.24 + bh * 0.06), (bw * 1.04, bd * 1.04, bh * 0.12), brick_g, bevel=0.015)
            b.box(f"hall_{idx}", (ox, oy, 0.24 + bh * 0.46), (bw, bd, bh * 0.76), plaster_w, bevel=0.02)
            # Red timber fascia beam & corner/front veranda pillars + glowing lattice windows
            b.box(f"beam_{idx}", (ox, oy, 0.24 + bh * 0.80), (bw * 1.03, bd * 1.03, bh * 0.08), red_wood, bevel=0.01)
            n_col = 4 if is_main else 2
            for ci in range(n_col):
                cx = ox - bw * 0.44 + (bw * 0.88 * ci) / max(n_col - 1, 1)
                b.cyl(f"hcol_{idx}_{ci}", (cx, oy - bd * 0.48, 0.24 + bh * 0.44), 0.055, 0.065, bh * 0.72, red_wood, segs=10)
            if is_main:
                for wx in (-bw * 0.26, 0.0, bw * 0.26):
                    b.box(f"wfr_{idx}_{wx:+.2f}", (ox + wx, oy - bd * 0.505, 0.24 + bh * 0.48), (bw * 0.18, 0.05, bh * 0.34), red_wood, bevel=0.008)
                    b.box(f"wgl_{idx}_{wx:+.2f}", (ox + wx, oy - bd * 0.525, 0.24 + bh * 0.48), (bw * 0.14, 0.02, bh * 0.26), warm_win)
                # Stepped Hui-style horse-head gable end walls (马头墙) flanking the main hall!
                for sx in (-1.0, 1.0):
                    gx = ox + sx * (bw * 0.51)
                    b.box(f"mtq_lo_{sx:+.0f}", (gx, oy, 0.24 + bh * 0.62), (0.14, bd * 1.08, bh * 0.82), plaster_w, bevel=0.01)
                    b.box(f"mtq_hi_{sx:+.0f}", (gx, oy, 0.24 + bh * 0.92), (0.14, bd * 0.68, bh * 0.58), plaster_w, bevel=0.01)
                    b.box(f"mtq_cap_{sx:+.0f}", (gx, oy, 0.24 + bh * 1.22), (0.20, bd * 0.72, 0.08), tile, bevel=0.008)
            else:
                b.box(f"wfr_{idx}", (ox, oy - bd * 0.505, 0.24 + bh * 0.46), (bw * 0.44, 0.05, bh * 0.30), red_wood, bevel=0.008)
                b.box(f"wgl_{idx}", (ox, oy - bd * 0.525, 0.24 + bh * 0.46), (bw * 0.36, 0.02, bh * 0.22), warm_win)
            # Sweeping curved Chinese ceramic tiled pitched roof with overhanging eaves & ridge beam!
            if idx in (1, 2):
                r_p = [(-bd * 0.58, 0.0), (bd * 0.58, 0.0), (bd * 0.24, bh * 0.22), (0.0, bh * 0.38), (-bd * 0.24, bh * 0.22)]
                b.extrude_profile(f"roof_{idx}", r_p, bw * 1.22, tile, axis="X", center=(ox, oy, 0.24 + bh * 0.82), bevel=0.015, uv_scale=1.2)
                b.box(f"ridge_{idx}", (ox, oy, 0.24 + bh * 1.20), (bw * 1.24, 0.10, 0.09), brick_g, bevel=0.01)
            else:
                r_p = [(-bw * 0.58, 0.0), (bw * 0.58, 0.0), (bw * 0.26, bh * 0.24), (0.0, bh * 0.42), (-bw * 0.26, bh * 0.24)]
                b.extrude_profile(f"roof_{idx}", r_p, bd * 1.18, tile, axis="Y", center=(ox, oy, 0.24 + bh * 0.82), bevel=0.015, uv_scale=1.2)
                b.box(f"ridge_{idx}", (ox, oy, 0.24 + bh * 1.24), (0.11, bd * 1.20, 0.09), brick_g, bevel=0.01)
        # Central courtyard garden feature: carved stone lantern + stepping stone path
        b.box("path_c", (0.0, -tz * 0.12, 0.248), (tx * 0.16, tz * 0.52, 0.03), brick_g, bevel=0.006)
        b.cyl("lantern_p", (0.0, -tz * 0.06, 0.42), 0.10, 0.14, 0.36, brick_g, segs=8)
        b.cyl("lantern_g", (0.0, -tz * 0.06, 0.66), 0.11, 0.11, 0.14, warm_win, segs=6)
        b.cyl("lantern_r", (0.0, -tz * 0.06, 0.78), 0.02, 0.22, 0.12, tile, segs=6, smooth=False)
        return

    if item_id == "oth-glass-conservatory":
        b.cyl("base_wall", (0.0, 0.0, ty * 0.15), tx * 0.46, tx * 0.48, ty * 0.30, cream, segs=24)
        dome_prof = [(math.cos(math.pi * 0.5 * k / 10.0) * tx * 0.45, ty * 0.30 + math.sin(math.pi * 0.5 * k / 10.0) * ty * 0.68) for k in range(11)]
        b.lathe("glass_dome", dome_prof, (0.0, 0.0, 0.0), glass, segs=24, cap_bottom=False)
        for i in range(12):
            a = (2.0 * math.pi * i) / 12.0
            b.tube_path(f"rib_{i}", [(math.cos(a) * r, math.sin(a) * r, z) for r, z in dome_prof], 0.045, steel, segs=6)
        return

    if item_id == "str-radar-tower":
        b.cyl("shaft", (0.0, 0.0, ty * 0.36), tx * 0.22, tx * 0.34, ty * 0.72, concrete, segs=16)
        b.cyl("cab", (0.0, 0.0, ty * 0.76), tx * 0.42, tx * 0.32, ty * 0.14, glass, segs=16)
        b.cyl("cab_roof", (0.0, 0.0, ty * 0.835), tx * 0.44, tx * 0.44, max(0.18, ty * 0.03), steel, segs=16)
        b.sphere("radome", (0.0, 0.0, ty * 0.93), (tx * 0.24, tx * 0.24, tx * 0.24), cream, segs=20, rings=12)
        return

    if item_id == "sluice-dam":
        # Authentic Reinforced-Concrete Hydroelectric Sluice Gate Dam: weathered concrete spillway apron,
        # rounded bullnose cutwater piers, ribbed steel radial Tainter gates, hoist gantry deck, winches & steel railings!
        dam_conc = b.pbr_mat("dam_c", "ph_concrete_wall_003_neutral", tint="#9aa1a9", metallic=0.0, roughness=0.86, normal_strength=0.95)
        gate_steel = b.pbr_mat("gate_s", "ph_metal_plate_02_neutral", tint="#3b4d61", metallic=0.76, roughness=0.38, normal_strength=0.75)
        winch_y = b.pbr_mat("winch_y", "detail_painted", tint="#d97706", roughness=0.38)
        water = b.glass_mat("water", "#1a688a", alpha=0.78, roughness=0.05)
        foam = b.pbr_mat("foam", "detail_painted", tint="#d8ecf5", roughness=0.45)
        # Spillway apron foundation + sloped ogee sill + upstream/downstream water surfaces
        b.box("dam_base", (0.0, 0.0, ty * 0.10), (tx, tz * 0.98, ty * 0.20), dam_conc, bevel=0.03)
        b.box("water_up", (0.0, tz * 0.26, ty * 0.34), (tx * 0.92, tz * 0.42, ty * 0.26), water, bevel=0.01)
        b.box("water_dn", (0.0, -tz * 0.28, ty * 0.21), (tx * 0.92, tz * 0.40, 0.08), water, bevel=0.01)
        # 4 heavy reinforced-concrete spillway piers with rounded hydraulic bullnose cutwaters
        for px in (-tx * 0.40, -tx * 0.135, tx * 0.135, tx * 0.40):
            b.box(f"pier_{px:+.2f}", (px, 0.0, ty * 0.48), (tx * 0.085, tz * 0.72, ty * 0.72), dam_conc, bevel=0.025)
            b.cyl(f"nose_f_{px:+.2f}", (px, -tz * 0.36, ty * 0.44), tx * 0.044, tx * 0.052, ty * 0.64, dam_conc, segs=16)
            b.cyl(f"nose_b_{px:+.2f}", (px,  tz * 0.36, ty * 0.44), tx * 0.044, tx * 0.052, ty * 0.64, dam_conc, segs=16)
            # Hoist gantry tower frames rising above bridge deck
            b.box(f"htow_{px:+.2f}", (px, -tz * 0.02, ty * 0.90), (tx * 0.065, tz * 0.30, ty * 0.20), dam_conc, bevel=0.02)
        # 3 ribbed curved steel radial sluice gates + horizontal stiffeners + lifting cables + aerated spillway water
        for gx in (-tx * 0.268, 0.0, tx * 0.268):
            b.box(f"gate_{gx:+.2f}", (gx, -tz * 0.02, ty * 0.42), (tx * 0.21, 0.14, ty * 0.42), gate_steel, bevel=0.015)
            for rz in (ty * 0.28, ty * 0.42, ty * 0.56):
                b.box(f"grib_{gx:+.2f}_{rz:.2f}", (gx, -tz * 0.09, rz), (tx * 0.21, 0.09, 0.06), steel, bevel=0.008)
            for cx in (gx - tx * 0.06, gx + tx * 0.06):
                b.cyl(f"cable_{cx:+.2f}", (cx, -tz * 0.02, ty * 0.74), 0.018, 0.018, ty * 0.36, steel, segs=8)
            b.box(f"winch_{gx:+.2f}", (gx, -tz * 0.02, ty * 0.96), (tx * 0.12, tz * 0.14, ty * 0.10), winch_y, bevel=0.015)
            b.box(f"spill_foam_{gx:+.2f}", (gx, -tz * 0.15, ty * 0.22), (tx * 0.17, tz * 0.14, 0.05), foam, bevel=0.01)
        # Overhead service roadway bridge + cantilevered walkways + steel guardrails + control house
        b.box("service_deck", (0.0, -tz * 0.02, ty * 0.84), (tx * 0.96, tz * 0.36, ty * 0.08), dam_conc, bevel=0.02)
        for sy in (-tz * 0.19, tz * 0.15):
            b.box(f"drail_{sy:+.2f}", (0.0, sy, ty * 0.90), (tx * 0.94, 0.04, 0.05), steel)
            for rp in range(7):
                rx = -tx * 0.45 + (tx * 0.90 * rp) / 6.0
                b.box(f"drp_{sy:+.2f}_{rp}", (rx, sy, ty * 0.87), (0.04, 0.04, ty * 0.08), steel)
        b.box("hoist_beam", (0.0, -tz * 0.02, ty * 1.01), (tx * 0.90, tz * 0.24, ty * 0.06), dam_conc, bevel=0.02)
        b.box("ctrl_house", (tx * 0.38, tz * 0.02, ty * 0.95), (tx * 0.16, tz * 0.28, ty * 0.16), cream, bevel=0.02)
        b.box("ctrl_win", (tx * 0.38, -tz * 0.125, ty * 0.96), (tx * 0.10, 0.04, ty * 0.07), glass)
        return

    if item_id == "str-toll-plaza":
        accent = b.pbr_mat("accent", "detail_painted", tint="#2563eb", roughness=0.38)
        b.box("canopy", (0.0, 0.0, ty * 0.84), (tx * 0.98, tz * 0.88, ty * 0.24), steel, bevel=0.03)
        b.box("fascia", (0.0, -tz * 0.435, ty * 0.84), (tx * 0.98, 0.16, ty * 0.15), accent, bevel=0.01)
        for ix in (-tx * 0.34, 0.0, tx * 0.34):
            b.box(f"island_{ix:+.1f}", (ix, 0.0, 0.22), (0.85, tz * 0.86, 0.22), concrete, bevel=0.04)
            bh = ty * 0.76 - 0.24
            b.box(f"booth_{ix:+.1f}", (ix, 0.0, 0.24 + bh * 0.5), (0.72, tz * 0.46, bh), glass, bevel=0.02)
            ch = ty * 0.84 - 0.20
            b.cyl(f"col_{ix:+.1f}", (ix, tz * 0.28, 0.20 + ch * 0.5), 0.14, 0.16, ch, steel, segs=12)
        return

    if item_id == "str-silo-cluster":
        for sx in (-tx * 0.26, tx * 0.26):
            b.cyl(f"silo_{sx:+.1f}", (sx, 0.0, ty * 0.44), tx * 0.23, tx * 0.23, ty * 0.84, steel, segs=24)
            b.cyl(f"cone_{sx:+.1f}", (sx, 0.0, ty * 0.92), 0.05, tx * 0.24, ty * 0.16, steel, segs=24)
        b.box("bridge_top", (0.0, 0.0, ty * 0.96), (tx * 0.62, 0.36, 0.22), concrete, bevel=0.02)
        return

    if item_id == "str-chimney-stack":
        red = b.pbr_mat("red", "detail_painted", tint="#dc2626", roughness=0.58)
        b.cyl("base", (0.0, 0.0, ty * 0.12), tx * 0.42, tx * 0.48, ty * 0.24, concrete, segs=24)
        b.cyl("shaft", (0.0, 0.0, ty * 0.56), tx * 0.22, tx * 0.40, ty * 0.76, concrete, segs=24)
        b.cyl("band_1", (0.0, 0.0, ty * 0.78), tx * 0.26, tx * 0.28, ty * 0.10, red, segs=24)
        b.cyl("band_2", (0.0, 0.0, ty * 0.92), tx * 0.23, tx * 0.24, ty * 0.08, red, segs=24)
        return

    if item_id in ("str-water-tower", "str-observation-tower", "oth-landmark-monument"):
        b.cyl("plinth", (0.0, 0.0, ty * 0.06), tx * 0.42, tx * 0.48, ty * 0.12, concrete, segs=20)
        b.cyl("core", (0.0, 0.0, ty * 0.46), tx * 0.18, tx * 0.26, ty * 0.76, concrete, segs=20)
        if item_id == "str-water-tower":
            b.lathe("tank", [(tx * 0.24, ty * 0.70), (tx * 0.46, ty * 0.80), (tx * 0.46, ty * 0.92), (tx * 0.12, ty * 1.0)], (0.0, 0.0, 0.0), steel, segs=24)
        elif item_id == "str-observation-tower":
            b.cyl("deck", (0.0, 0.0, ty * 0.82), tx * 0.46, tx * 0.36, ty * 0.16, glass, segs=24)
            b.cyl("roof", (0.0, 0.0, ty * 0.90), tx * 0.48, tx * 0.48, max(0.14, ty * 0.06), steel, segs=24)
            b.cyl("spire", (0.0, 0.0, ty * 0.96), 0.02, 0.10, ty * 0.16, steel, segs=12)
        else:
            b.extrude_profile("obelisk", [(-tx * 0.20, 0.0), (tx * 0.20, 0.0), (tx * 0.08, ty * 0.82), (0.0, ty * 0.96), (-tx * 0.08, ty * 0.82)], tx * 0.32, cream, axis="Y", center=(0.0, 0.0, 0.04), bevel=0.02)
        return

    # oth-modular-container-hub
    cont_mat = b.pbr_mat("cont", "corrugated_steel", tint="#1d4ed8", normal_strength=1.2)
    cont_w = b.pbr_mat("cont2", "corrugated_steel", tint="#e2e8f0", normal_strength=1.2)
    wood_d = b.pbr_mat("wood_deck", "wood_cedar", metallic=0.0, roughness=0.62)
    b.box("pad", (0.0, 0.0, 0.08), (tx * 0.98, tz * 0.92, 0.16), concrete, bevel=0.02)
    b.box("cont_bot", (-tx * 0.04, 0.0, ty * 0.28), (tx * 0.88, tz * 0.74, ty * 0.44), cont_mat, bevel=0.03)
    b.box("cont_top", (tx * 0.12, 0.0, ty * 0.74), (tx * 0.64, tz * 0.72, ty * 0.44), cont_w, bevel=0.03)
    for sx in (-tx * 0.47, tx * 0.39):
        for sy in (-tz * 0.36, tz * 0.36):
            b.box(f"iso_p_{sx:+.1f}_{sy:+.1f}", (sx, sy, ty * 0.28), (0.12, 0.12, ty * 0.46), steel, bevel=0.01)
    b.box("win_fr", (-tx * 0.12, -tz * 0.38, ty * 0.28), (tx * 0.48, 0.08, ty * 0.32), steel, bevel=0.01)
    b.box("window", (-tx * 0.12, -tz * 0.385, ty * 0.28), (tx * 0.44, 0.06, ty * 0.28), glass, bevel=0.008)
    b.box("win_top", (tx * 0.12, -tz * 0.37, ty * 0.74), (tx * 0.42, 0.06, ty * 0.26), glass, bevel=0.008)
    b.box("awning", (-tx * 0.12, -tz * 0.49, ty * 0.46), (tx * 0.54, tz * 0.24, 0.06), steel, rot=(0.18, 0.0, 0.0), bevel=0.01)
    b.box("terrace_deck", (-tx * 0.32, 0.0, ty * 0.51), (tx * 0.28, tz * 0.72, 0.06), wood_d, bevel=0.01)
    b.box("terrace_rail", (-tx * 0.32, -tz * 0.35, ty * 0.66), (tx * 0.28, 0.04, ty * 0.24), glass, bevel=0.005)
    b.box("rail_top", (-tx * 0.32, -tz * 0.35, ty * 0.78), (tx * 0.30, 0.06, 0.05), steel, bevel=0.008)
    for si in range(6):
        b.box(f"st_{si}", (-tx * 0.46, -tz * 0.32 + si * (tz * 0.11), 0.18 + si * (ty * 0.055)), (0.36, 0.22, 0.04), steel, bevel=0.006)


def _build_public_or_kiosk_or_campus(b: HDSceneBuilder, item_id: str, size: tuple[float, float, float]) -> None:
    tx, ty, tz = size
    concrete = b.pbr_mat("concrete", "ph_concrete_wall_008_neutral", tint="#cfd6df", metallic=0.0, roughness=0.78, normal_strength=0.75)
    stone = b.pbr_mat("stone", "ph_exterior_wall_cladding_03_neutral", tint="#dfd9ce", metallic=0.0, roughness=0.72, normal_strength=0.65)
    curtain = b.pbr_mat("curtain", "facade_curtain_blue", uv_scale=0.6)
    curt_d = b.pbr_mat("curt_d", "facade_curtain_dark", uv_scale=0.6)
    steel = b.pbr_mat("steel", "detail_metal", tint="#475569", roughness=0.34, metallic=0.84)
    white_a = b.pbr_mat("white_a", "detail_painted", tint="#eef2f7", roughness=0.28, coat=0.35)
    red_a = b.pbr_mat("red_a", "detail_painted", tint="#dc2626", roughness=0.36)
    blue_a = b.pbr_mat("blue_a", "detail_painted", tint="#1d4ed8", roughness=0.34)
    gold_a = b.pbr_mat("gold_a", "detail_metal", tint="#d4a017", metallic=0.86, roughness=0.26)
    wood = b.pbr_mat("wood", "wood_cedar", metallic=0.0, roughness=0.58)
    glass = b.glass_mat("glass", "#1e3d59", alpha=0.72, roughness=0.05, metallic=0.28)
    warm_g = b.emissive_mat("warm_g", "#ffdca0", strength=1.8)

    if item_id in ("future-city", "glow-city-red", "glow-city-blue", "guiyang-ref", "ground-base"):
        # Rich, crisp 16-tower multi-scale architectural urban clusters (NO tiny 5-cube disks!)
        asph = b.pbr_mat("asph", "asphalt", metallic=0.0, roughness=0.88)
        b.box("urban_base", (0.0, 0.0, ty * 0.04), (tx, tz, ty * 0.08), concrete if item_id == "guiyang-ref" else steel, bevel=0.025)
        b.box("road_x", (0.0, 0.0, ty * 0.085), (tx * 0.98, tz * 0.12, 0.03), asph)
        b.box("road_y", (0.0, 0.0, ty * 0.085), (tx * 0.12, tz * 0.98, 0.03), asph)
        if item_id == "ground-base":
            b.box("plaza_c", (0.0, 0.0, ty * 0.095), (tx * 0.32, tz * 0.32, 0.04), concrete, bevel=0.01)
            return
        dark_hull = curt_d if "glow" in item_id or "future" in item_id else curtain
        em_col = "#ef4444" if "red" in item_id else ("#f43f5e" if "guiyang" in item_id else "#38bdf8")
        glow = b.emissive_mat("glow", em_col, strength=3.6)
        # 15 varied multi-scale skyscrapers + setback landmarks + podium blocks + spire!
        city_towers = [
            ( 0.00,  0.00, 0.18, 0.18, 0.92, True),   # Central supertall landmark with spire
            (-0.24, -0.22, 0.15, 0.16, 0.68, True),
            ( 0.24,  0.20, 0.16, 0.15, 0.76, True),
            (-0.26,  0.24, 0.14, 0.14, 0.54, False),
            ( 0.26, -0.24, 0.14, 0.16, 0.60, False),
            (-0.40, -0.06, 0.11, 0.14, 0.44, False),
            ( 0.40,  0.04, 0.12, 0.13, 0.48, False),
            (-0.06, -0.38, 0.14, 0.11, 0.42, False),
            ( 0.08,  0.38, 0.15, 0.12, 0.50, False),
            (-0.38, -0.36, 0.12, 0.12, 0.34, False),
            ( 0.38,  0.36, 0.12, 0.12, 0.38, False),
            (-0.38,  0.38, 0.11, 0.11, 0.30, False),
            ( 0.38, -0.38, 0.11, 0.11, 0.36, False),
            ( 0.14, -0.14, 0.11, 0.11, 0.46, False),
            (-0.14,  0.14, 0.11, 0.11, 0.42, False),
        ]
        base_z = ty * 0.08
        for idx, (ox, oy, fw, fd, fh, is_hero) in enumerate(city_towers):
            tw, td, th = tx * fw, tz * fd, ty * fh
            px, py = tx * ox, tz * oy
            b.box(f"ct_{idx}", (px, py, base_z + th * 0.5), (tw, td, th), dark_hull if idx % 3 else curtain, bevel=0.015, uv_scale=0.8)
            if is_hero:
                # Setback upper crown tier + vertical glow fin + landmark spire
                b.box(f"ct2_{idx}", (px, py, base_z + th + th * 0.10), (tw * 0.72, td * 0.72, th * 0.20), dark_hull, bevel=0.012)
                b.box(f"cg_{idx}", (px, py, base_z + th * 1.21), (tw * 0.74, td * 0.74, 0.06), glow)
                if idx == 0:
                    b.cyl("hero_spire", (px, py, base_z + th * 1.18 + ty * 0.10), 0.02, 0.08, ty * 0.24, glow, segs=10)
            else:
                b.box(f"cg_{idx}", (px, py, base_z + th + 0.03), (tw * 0.92, td * 0.92, 0.05), glow)
        if item_id == "future-city":
            # Distinct futuristic circular eco-skyring & cyan glowing orbital skybridge ring (clearly distinct from glow-city-blue!)
            cyan_g = b.emissive_mat("fut_cyan", "#22d3ee", strength=3.8)
            b.cyl("skyring_outer", (0.0, 0.0, base_z + ty * 0.56), tx * 0.34, tx * 0.34, 0.08, cyan_g, segs=32)
            b.cyl("skyring_core", (0.0, 0.0, base_z + ty * 0.56), tx * 0.27, tx * 0.27, 0.10, dark_hull, segs=32)
            b.box("skybr_1", (tx * 0.12, tz * 0.10, base_z + ty * 0.56), (tx * 0.32, tz * 0.06, 0.10), cyan_g, rot=(0.0, 0.0, 0.68))
            b.box("skybr_2", (-tx * 0.12, -tz * 0.11, base_z + ty * 0.48), (tx * 0.32, tz * 0.06, 0.10), cyan_g, rot=(0.0, 0.0, 0.72))
            b.cyl("fut_dome", (0.0, -tz * 0.24, base_z + ty * 0.14), tx * 0.14, tx * 0.18, ty * 0.22, glass, segs=24)
        elif item_id == "guiyang-ref":
            # Ceremonial red-roofed Guiyang landmark civic hall podium at front plaza!
            b.box("gy_hall", (0.0, -tz * 0.28, base_z + ty * 0.14), (tx * 0.36, tz * 0.18, ty * 0.22), stone, bevel=0.02)
            b.box("gy_roof", (0.0, -tz * 0.28, base_z + ty * 0.26), (tx * 0.40, tz * 0.22, ty * 0.05), red_a, bevel=0.01)
        return

    if item_id == "pub-stadium-bowl":
        # Authentic Modern Football Stadium: cantilevered radial steel truss canopy ring, stepped concrete concourse,
        # exterior structural fin columns, glowing floodlight pylons & emerald turf pitch!
        turf = b.pbr_mat("turf", "detail_fabric", tint="#2f7d32", metallic=0.0, roughness=0.84)
        chalk = b.pbr_mat("chalk", "detail_painted", tint="#eef2f6", roughness=0.50)
        sy_r = tz / max(tx, 0.1)
        b.cyl("plinth", (0.0, 0.0, ty * 0.04), tx * 0.52, tx * 0.54, ty * 0.08, concrete, segs=36, scale_xy=(1.0, sy_r))
        bowl_prof = [(tx * 0.35, ty * 0.06), (tx * 0.50, ty * 0.44), (tx * 0.49, ty * 0.84), (tx * 0.35, ty * 0.94), (tx * 0.33, ty * 0.72), (tx * 0.33, ty * 0.10)]
        b.lathe("stadium_bowl", bowl_prof, (0.0, 0.0, 0.0), white_a, segs=40, scale_xy=(1.0, sy_r), cap_top=False)
        # Exterior glazed concourse band & 18 sculpted structural radial rib fins
        b.cyl("concourse_g", (0.0, 0.0, ty * 0.34), tx * 0.475, tx * 0.455, ty * 0.24, glass, segs=36, scale_xy=(1.0, sy_r))
        for ri in range(18):
            a = (2.0 * math.pi * ri) / 18.0
            ca, sa = math.cos(a), math.sin(a)
            b.tube_path(
                f"srib_{ri}",
                [
                    (ca * tx * 0.50, sa * tz * 0.50, ty * 0.08),
                    (ca * tx * 0.51, sa * tz * 0.51, ty * 0.78),
                    (ca * tx * 0.35, sa * tz * 0.35, ty * 0.96),
                ],
                max(0.08, tx * 0.015),
                steel,
                segs=6,
            )
        # Emerald turf pitch with crisp white touchline & center circle
        b.cyl("pitch", (0.0, 0.0, ty * 0.10), tx * 0.33, tx * 0.33, ty * 0.06, turf, segs=32, scale_xy=(1.0, sy_r))
        b.box("pitch_line", (0.0, 0.0, ty * 0.135), (tx * 0.48, 0.06, 0.02), chalk)
        return

    if item_id == "pub-art-theater":
        # Complete architectural rebuild: Grand Modern Sculptural Performing Arts Center (Sydney/Harbin Opera style)!
        # Tiered travertine plaza + tranquil reflecting pool + clean low-E dark faceted curved glass foyer
        # crowned by 3 sleek sweeping overlapping titanium-white shell vaults (ZERO protruding sticks or melted blobs!).
        water = b.glass_mat("pool_w", "#16506b", alpha=0.80, roughness=0.04, metallic=0.22)
        b.cyl("plaza_1", (0.0, 0.0, ty * 0.03), tx * 0.51, tx * 0.53, ty * 0.06, concrete, segs=40, scale_xy=(1.0, tz / max(tx, 0.1)))
        b.cyl("plaza_2", (0.0, tz * 0.02, ty * 0.075), tx * 0.46, tx * 0.48, ty * 0.05, stone, segs=40, scale_xy=(1.0, tz * 0.90 / max(tx, 0.1)))
        b.box("reflect_pool", (0.0, -tz * 0.38, ty * 0.068), (tx * 0.64, tz * 0.18, 0.03), water, bevel=0.01)
        b.box("grand_steps", (0.0, -tz * 0.28, ty * 0.085), (tx * 0.28, tz * 0.14, ty * 0.07), stone, bevel=0.015)

        # Clean horizontal cantilevered glazed atrium podium + warm recessed lobby interior!
        b.cyl("aud_core", (0.0, tz * 0.06, ty * 0.28), tx * 0.28, tx * 0.30, ty * 0.34, warm_g, segs=28, scale_xy=(1.0, 0.72))
        b.cyl("foyer_glass", (0.0, 0.00, ty * 0.28), tx * 0.40, tx * 0.42, ty * 0.36, glass, segs=36, scale_xy=(1.0, 0.78))
        # Sleek continuous horizontal bronze/steel fascia band & subtle recessed mullions flush with glass
        b.cyl("foyer_roof", (0.0, 0.00, ty * 0.465), tx * 0.425, tx * 0.435, ty * 0.04, steel, segs=36, scale_xy=(1.0, 0.80))
        b.cyl("foyer_band", (0.0, 0.00, ty * 0.28), tx * 0.415, tx * 0.425, ty * 0.025, steel, segs=36, scale_xy=(1.0, 0.79))

        # 3 cleanly staggered, non-intersecting sweeping acoustic sail-shell canopies arching gracefully OVER the glass atrium!
        # Staggered in X & Y so NO shell slices through another shell's glazed arch diaphragm (ZERO WebGPU/WebGL2 Z-fighting!).
        shell_specs = (
            (-tx * 0.24, -tz * 0.05, 0.68, 0.66, -0.10, tz * 0.24),
            ( 0.00,       tz * 0.12, 0.96, 0.96,  0.00, tz * 0.36),
            ( tx * 0.24, -tz * 0.05, 0.68, 0.66,  0.10, tz * 0.24),
        )
        z_spring = ty * 0.46  # Cleanly seated above foyer_roof so upper glass diaphragms NEVER intersect foyer_glass!
        for idx, (ox, oy, sx_s, h_s, yaw, depth_s) in enumerate(shell_specs):
            r_out_x = tx * 0.28 * sx_s
            r_out_z = ty * (0.48 * h_s + 0.06)
            shell_p = []
            for k in range(17):
                ang = math.pi * k / 16.0
                shell_p.append((math.cos(ang) * r_out_x, z_spring + math.sin(ang) * r_out_z))
            for k in range(16, -1, -1):
                ang = math.pi * k / 16.0
                thick_x = tx * (0.025 + 0.032 * math.sin(ang)) * sx_s
                thick_z = ty * (0.040 + 0.055 * math.sin(ang)) * h_s
                shell_p.append((math.cos(ang) * (r_out_x - thick_x), z_spring + math.sin(ang) * (r_out_z - thick_z)))
            b.extrude_profile(f"shell_{idx}", shell_p, depth_s, white_a, axis="Y", center=(ox, oy, 0.0), bevel=0.025, rot=(0.0, 0.0, yaw))
            # Recessed tinted glass infill diaphragm cleanly inside each shell's inner arch, strictly above foyer_roof!
            r_gl_x = r_out_x - tx * 0.032 * sx_s
            r_gl_z = r_out_z - ty * 0.062 * h_s
            diaph_p = [(math.cos(math.pi * k / 14.0) * r_gl_x, z_spring + math.sin(math.pi * k / 14.0) * r_gl_z) for k in range(15)]
            gl_y = oy - depth_s * 0.36
            b.extrude_profile(f"sglass_{idx}", diaph_p, 0.035, glass, axis="Y", center=(ox, gl_y, 0.0), rot=(0.0, 0.0, yaw))
            # Crisp architectural steel vertical mullions framing the upper glass arch
            for mf in (-0.42, 0.0, 0.42):
                mx_l = mf * r_gl_x
                mh = math.sqrt(max(0.02, 1.0 - mf * mf)) * r_gl_z
                ca_y, sa_y = math.cos(yaw), math.sin(yaw)
                b.box(
                    f"smul_{idx}_{mf:+.2f}",
                    (ox + mx_l * ca_y, gl_y + mx_l * sa_y - 0.022, z_spring + mh * 0.5),
                    (0.045, 0.045, mh),
                    steel,
                    rot=(0.0, 0.0, yaw),
                )
        return

    if item_id in ("peq-ev-canopy", "peq-bike-shelter"):
        solar = b.pbr_mat("solar", "solar_pv", roughness=0.14, normal_strength=0.9)
        b.box("pad", (0.0, 0.0, 0.06), (tx * 0.96, tz * 0.90, 0.12), concrete, bevel=0.02)
        b.box("solar_roof", (0.0, 0.0, ty * 0.88), (tx * 0.98, tz * 0.92, 0.12), solar if item_id == "peq-ev-canopy" else glass, rot=(0.14, 0.0, 0.0), bevel=0.02)
        post_top = ty * 0.90 + tz * 0.28 * math.sin(0.14)
        post_h = post_top - 0.06
        for cx in (-tx * 0.36, 0.0, tx * 0.36):
            b.box(f"post_{cx:+.1f}", (cx, tz * 0.28, 0.06 + post_h * 0.5), (0.16, 0.16, post_h), steel, bevel=0.015)
            if item_id == "peq-ev-canopy":
                b.box(f"charger_{cx:+.1f}", (cx, tz * 0.10, 0.72), (0.34, 0.24, 1.24), white_a, bevel=0.02)
            else:
                b.tube_path(f"rack_{cx:+.1f}", [(cx - 0.22, -tz * 0.12, 0.10), (cx - 0.22, -tz * 0.12, 0.58), (cx + 0.22, -tz * 0.12, 0.58), (cx + 0.22, -tz * 0.12, 0.10)], 0.03, steel, segs=8)
        return

    if item_id.startswith("peq-") or item_id == "public-pavilion":
        accent_c = "#0ea5e9" if "info" in item_id else ("#16a34a" if "waste" in item_id else ("#f59e0b" if "locker" in item_id else ("#1d4ed8" if "guard" in item_id else "#334155")))
        accent = b.pbr_mat("acc", "detail_painted", tint=accent_c, roughness=0.34)
        b.box("base", (0.0, 0.0, 0.09), (tx * 0.98, tz * 0.92, 0.18), concrete, bevel=0.02)
        k_h = ty * 0.88 - 0.12
        k_cz = 0.12 + k_h * 0.5
        if item_id == "peq-express-locker":
            cab_y, cab_d = 0.06, tz * 0.62
            front_y = cab_y - cab_d * 0.5
            b.box("locker_cab", (0.0, cab_y, k_cz), (tx * 0.90, cab_d, k_h), concrete, bevel=0.025)
            for ci in range(4):
                for ri in range(4):
                    if ci == 2 and ri in (1, 2):
                        continue
                    b.box(f"cell_{ci}_{ri}", (-tx * 0.32 + ci * (tx * 0.215), front_y - 0.025, 0.28 + ri * (ty * 0.16)), (tx * 0.185, 0.05, ty * 0.135), accent if (ci + ri) % 3 == 0 else steel, bevel=0.008)
            b.decal_plate("touch", (tx * 0.11, front_y - 0.012, ty * 0.48), tx * 0.18, ty * 0.26, 0.016, b.decal_mat("lk_ui", "screen_noc_ui.png", emissive_strength=1.4))
            b.box("canopy", (0.0, -tz * 0.08, ty * 0.88), (tx * 0.98, tz * 0.96, 0.14), accent, bevel=0.025)
            return
        if item_id == "peq-waste-station":
            sh_y, sh_d = 0.08, tz * 0.72
            front_y = sh_y - sh_d * 0.5
            b.box("shelter", (0.0, sh_y, k_cz), (tx * 0.92, sh_d, k_h), concrete, bevel=0.03)
            for bi, bc in enumerate(("#2563eb", "#16a34a", "#dc2626", "#475569")):
                bx = -tx * 0.33 + bi * (tx * 0.22)
                b.box(f"door_{bi}", (bx, front_y - 0.025, ty * 0.42), (tx * 0.19, 0.07, ty * 0.52), b.pbr_mat(f"bin_{bi}", "detail_painted", tint=bc, roughness=0.34), bevel=0.015)
                b.box(f"slot_{bi}", (bx, front_y - 0.06, ty * 0.56), (tx * 0.13, 0.05, ty * 0.12), steel, bevel=0.008)
            b.box("canopy", (0.0, -tz * 0.06, ty * 0.88), (tx * 1.00, tz * 1.00, 0.16), accent, bevel=0.03)
            return
        if item_id == "peq-public-restroom":
            # Modern prefabricated wood-slat & stone modular public restroom with twin entry doors & skylight!
            b.box("rr_body", (0.0, 0.0, k_cz), (tx * 0.92, tz * 0.80, k_h), stone, bevel=0.03)
            for sx in (-tx * 0.24, tx * 0.24):
                b.box(f"rr_door_{sx:+.2f}", (sx, -tz * 0.40 - 0.01, ty * 0.40), (tx * 0.22, 0.08, ty * 0.56), wood, bevel=0.01)
            b.box("rr_louver", (0.0, -tz * 0.40 - 0.01, ty * 0.48), (tx * 0.16, 0.08, ty * 0.62), steel, bevel=0.01)
            b.box("rr_roof", (0.0, 0.0, ty * 0.88), (tx * 1.00, tz * 0.92, 0.14), steel, bevel=0.025)
            return
        if item_id == "peq-guard-booth":
            # Octagonal/chamfered security sentry booth with wraparound glazing & roof patrol strobe!
            gb_h = ty * 0.46 - 0.12
            b.cyl("gb_base", (0.0, 0.0, 0.12 + gb_h * 0.5), tx * 0.42, tx * 0.44, gb_h, blue_a, segs=8)
            b.cyl("gb_glass", (0.0, 0.0, ty * 0.62), tx * 0.41, tx * 0.41, ty * 0.40, glass, segs=8)
            b.cyl("gb_roof", (0.0, 0.0, ty * 0.86), tx * 0.22, tx * 0.52, ty * 0.18, steel, segs=8)
            b.cyl("gb_strobe", (0.0, 0.0, ty * 0.97), 0.10, 0.12, 0.12, b.emissive_mat("gbs", "#3b82f6", 4.0), segs=14)
            return
        if item_id == "peq-ticket-kiosk":
            cab_y, cab_d = 0.08, tz * 0.66
            front_y = cab_y - cab_d * 0.5
            b.box("tk_body", (0.0, cab_y, k_cz), (tx * 0.86, cab_d, k_h), white_a, bevel=0.03)
            b.box("tk_bezel", (0.0, front_y - 0.015, ty * 0.50), (tx * 0.76, 0.05, ty * 0.46), steel, bevel=0.012)
            for sx in (-tx * 0.20, tx * 0.20):
                b.decal_plate(f"tscr_{sx:+.2f}", (sx, front_y - 0.042, ty * 0.54), tx * 0.30, ty * 0.32, 0.012, b.decal_mat(f"tui_{sx:+.2f}", "screen_noc_ui.png", emissive_strength=1.4))
                b.box(f"ttray_{sx:+.2f}", (sx, front_y - 0.05, ty * 0.32), (tx * 0.24, 0.09, ty * 0.05), steel, bevel=0.008)
            b.box("tk_roof", (0.0, -tz * 0.04, ty * 0.88), (tx * 1.02, tz * 0.96, 0.14), accent, bevel=0.03)
            b.box("tk_header", (0.0, -tz * 0.51, ty * 0.88), (tx * 0.74, 0.06, 0.08), b.emissive_mat("tk_led", "#38bdf8", 2.4))
            return
        if item_id == "public-pavilion":
            # Authentic Open Architectural Park Pavilion: terraced granite plinth, 6 dark steel columns,
            # recessed glass windbreak screen, warm cedar seating bench, slatted timber soffit & floating cantilevered roof!
            b.box("terrace_1", (0.0, 0.0, ty * 0.04), (tx * 0.98, tz * 0.94, ty * 0.08), stone, bevel=0.025)
            b.box("terrace_2", (0.0, 0.0, ty * 0.09), (tx * 0.86, tz * 0.82, ty * 0.06), concrete, bevel=0.02)
            for cx in (-tx * 0.38, 0.0, tx * 0.38):
                for cy in (-tz * 0.32, tz * 0.32):
                    b.cyl(f"pcol_{cx:+.2f}_{cy:+.2f}", (cx, cy, ty * 0.47), 0.085, 0.10, ty * 0.76, steel, segs=14)
            # Rear cedar vertical-slat feature screen + recessed clear glass windbreaks
            b.box("rear_glass", (0.0, tz * 0.30, ty * 0.44), (tx * 0.72, 0.04, ty * 0.62), glass, bevel=0.008)
            for li in range(9):
                lx = -tx * 0.34 + (tx * 0.68 * li) / 8.0
                b.box(f"pslat_{li}", (lx, tz * 0.34, ty * 0.45), (0.055, 0.09, ty * 0.68), wood, bevel=0.006)
            # Built-in curved-edge cedar timber park seating bench + backrest inside pavilion
            b.box("bench_leg_l", (-tx * 0.24, tz * 0.12, ty * 0.17), (0.08, tz * 0.20, ty * 0.14), steel, bevel=0.01)
            b.box("bench_leg_r", ( tx * 0.24, tz * 0.12, ty * 0.17), (0.08, tz * 0.20, ty * 0.14), steel, bevel=0.01)
            b.box("bench_seat", (0.0, tz * 0.12, ty * 0.25), (tx * 0.62, tz * 0.22, 0.06), wood, bevel=0.012)
            # Cantilevered architectural low-slope roof with warm cedar slatted soffit & warm LED cove strip
            b.box("soffit_timber", (0.0, 0.0, ty * 0.83), (tx * 0.94, tz * 0.88, 0.07), wood, bevel=0.012)
            b.box("soffit_led", (0.0, 0.0, ty * 0.83 - 0.035), (tx * 0.68, tz * 0.56, 0.03), warm_g)
            r_prof = [(-tx * 0.52, 0.0), (tx * 0.52, 0.0), (tx * 0.46, ty * 0.09), (-tx * 0.46, ty * 0.15)]
            b.extrude_profile("pav_roof", r_prof, tz * 0.96, steel, axis="Y", center=(0.0, 0.0, ty * 0.83 + 0.02), bevel=0.025)
            return
        # peq-info-pavilion
        b.box("kiosk_body", (0.0, 0.04, k_cz), (tx * 0.82, tz * 0.76, k_h), concrete, bevel=0.03)
        b.box("win_f", (0.0, -tz * 0.35, ty * 0.56), (tx * 0.68, 0.08, ty * 0.38), glass, bevel=0.01)
        b.box("counter", (0.0, -tz * 0.38 - 0.04, ty * 0.37), (tx * 0.74, 0.18, 0.06), steel, bevel=0.01)
        b.box("roof_canopy", (0.0, -tz * 0.06, ty * 0.88), (tx * 1.04, tz * 1.02, ty * 0.14), accent, bevel=0.03)
        b.decal_plate("info_scr", (0.0, -tz * 0.35 - 0.04, ty * 0.56), tx * 0.44, ty * 0.32, 0.016, b.decal_mat("inf_ui", "screen_noc_ui.png", emissive_strength=1.5))
        return

    # ── 12 COMPLETELY BESPOKE PUBLIC / CIVIC ARCHETYPES (breaks the 12-building duplicate cluster!) ──
    if item_id == "pub-hospital-main":
        # Modern Tertiary Hospital: broad 2-story clinical podium + tall glazed inpatient tower + bold Red Cross
        # facade emblem + cantilevered ambulance drop-off canopy + rooftop helipad!
        b.box("podium", (0.0, 0.0, ty * 0.18), (tx * 0.98, tz * 0.92, ty * 0.34), white_a, bevel=0.03)
        b.box("podium_g", (0.0, -tz * 0.47, ty * 0.18), (tx * 0.76, 0.08, ty * 0.22), glass, bevel=0.01)
        b.box("amb_canopy", (0.0, -tz * 0.56, ty * 0.16), (tx * 0.42, tz * 0.20, 0.10), blue_a, bevel=0.02)
        b.box("med_tower", (0.0, tz * 0.06, ty * 0.62), (tx * 0.76, tz * 0.66, ty * 0.58), curtain, bevel=0.04)
        b.box("crown_cap", (0.0, tz * 0.06, ty * 0.92), (tx * 0.80, tz * 0.70, ty * 0.06), white_a, bevel=0.02)
        # Signature red medical cross emblem on tower facade + rooftop helipad!
        b.box("cross_h", (0.0, -tz * 0.28, ty * 0.76), (tx * 0.22, 0.08, ty * 0.055), red_a)
        b.box("cross_v", (0.0, -tz * 0.28, ty * 0.76), (tx * 0.06, 0.08, ty * 0.20), red_a)
        b.cyl("helipad", (0.0, tz * 0.06, ty * 0.95), tx * 0.22, tx * 0.24, ty * 0.06, steel, segs=24)
        b.decal_plate("h_mark", (0.0, tz * 0.06, ty * 0.981), tx * 0.30, tx * 0.30, 0.004, b.decal_mat("hosp_h", "decal_helipad.png"), facing="+Z")
        return

    if item_id == "pub-rail-station":
        # High-Speed Rail Station: grand arched steel-and-glass bowstring canopy roof + sweeping glazed concourse + plaza steps!
        b.box("plaza", (0.0, -tz * 0.04, ty * 0.06), (tx * 0.99, tz * 0.96, ty * 0.12), concrete, bevel=0.02)
        b.box("concourse", (0.0, 0.04, ty * 0.40), (tx * 0.88, tz * 0.72, ty * 0.56), curtain, bevel=0.03)
        # Grand sweeping barrel-arch canopy roof with 7 exposed white structural bowstring ribs!
        arch = [(math.cos(math.pi * k / 14.0) * tx * 0.50, ty * 0.66 + math.sin(math.pi * k / 14.0) * ty * 0.30) for k in range(15)]
        b.extrude_profile("arch_roof", arch + [(-tx * 0.50, ty * 0.62), (tx * 0.50, ty * 0.62)], tz * 0.94, white_a, axis="Y", bevel=0.03)
        for ri in range(5):
            ry = -tz * 0.44 + (tz * 0.88 * ri) / 4.0
            b.tube_path(f"rrib_{ri}", [(x, ry, z + 0.04) for x, z in arch], 0.09, steel, segs=8)
        b.box("station_sign", (0.0, -tz * 0.47, ty * 0.72), (tx * 0.42, 0.10, ty * 0.10), b.emissive_mat("rs_led", "#ef4444", 3.0), bevel=0.01)
        return

    if item_id == "pub-airport-terminal":
        # Airport Terminal Concourse: sculpted aerodynamic wing-roof over sloped panoramic curtain wall + twin passenger jetways!
        b.box("apron", (0.0, 0.0, ty * 0.05), (tx * 0.98, tz * 0.94, ty * 0.10), concrete, bevel=0.02)
        b.box("term_hall", (0.0, 0.06, ty * 0.38), (tx * 0.90, tz * 0.62, ty * 0.56), glass, bevel=0.03)
        # Dramatic curved aerodynamic gull-wing roof shell
        wprof = [(-tz * 0.48, ty * 0.68), (-tz * 0.18, ty * 0.96), (tz * 0.22, ty * 0.84), (tz * 0.46, ty * 0.64), (tz * 0.46, ty * 0.58), (-tz * 0.48, ty * 0.62)]
        b.extrude_profile("wing_roof", wprof, tx * 1.00, white_a, axis="X", bevel=0.04)
        for jx in (-tx * 0.26, tx * 0.26):
            b.box(f"jetway_{jx:+.2f}", (jx, -tz * 0.42, ty * 0.34), (tx * 0.12, tz * 0.36, ty * 0.20), steel, bevel=0.02)
            b.cyl(f"jw_rot_{jx:+.2f}", (jx, -tz * 0.58, ty * 0.22), 0.12, 0.14, ty * 0.40, concrete, segs=12)
        return

    if item_id == "pub-library-modern":
        # Contemporary Modern Library: interlocking cantilevered staggered book-stack volumes + warm cedar louvers + rooftop skylight!
        b.box("base", (0.0, 0.0, ty * 0.06), (tx * 0.98, tz * 0.94, ty * 0.12), concrete, bevel=0.02)
        b.box("vol_1", (-tx * 0.06, 0.0, ty * 0.28), (tx * 0.82, tz * 0.78, ty * 0.34), glass, bevel=0.02)
        b.box("vol_2", (tx * 0.06, -tz * 0.04, ty * 0.62), (tx * 0.86, tz * 0.82, ty * 0.36), stone, bevel=0.03)
        b.box("vol_2_g", (tx * 0.06, -tz * 0.46, ty * 0.62), (tx * 0.70, 0.06, ty * 0.22), glass, bevel=0.01)
        for li in range(9):
            lx = -tx * 0.34 + (tx * 0.74 * li) / 8.0
            b.box(f"lib_l_{li}", (lx, -tz * 0.44, ty * 0.62), (0.08, 0.20, ty * 0.32), wood, bevel=0.008)
        b.box("skylight", (0.0, 0.0, ty * 0.85), (tx * 0.48, tz * 0.44, ty * 0.14), glass, bevel=0.02)
        return

    if item_id == "pub-museum-hall":
        # Sculptural Urban Planning Museum: bold cantilevered trapezoid monolith over recessed colonnade & reflecting court!
        b.box("plinth", (0.0, 0.0, ty * 0.06), (tx * 0.98, tz * 0.94, ty * 0.12), concrete, bevel=0.02)
        b.box("atrium_base", (0.0, tz * 0.06, ty * 0.28), (tx * 0.64, tz * 0.60, ty * 0.34), glass, bevel=0.02)
        trap = [(-tx * 0.38, ty * 0.44), (tx * 0.38, ty * 0.44), (tx * 0.50, ty * 0.92), (-tx * 0.50, ty * 0.92)]
        b.extrude_profile("cantilever_crown", trap, tz * 0.88, stone, axis="Y", bevel=0.04)
        b.box("gallery_slit", (0.0, -tz * 0.435, ty * 0.68), (tx * 0.78, 0.14, ty * 0.16), glass, bevel=0.01)
        return

    if item_id == "pub-school-teaching":
        # U-Shaped Campus Teaching Block with continuous ribbon windows, central glazed stair atrium & red brick wings!
        brick = b.pbr_mat("brick_s", "arch_brick", metallic=0.0, roughness=0.80)
        b.box("plinth", (0.0, 0.0, ty * 0.05), (tx * 0.98, tz * 0.94, ty * 0.10), concrete, bevel=0.02)
        b.box("main_spine", (0.0, tz * 0.18, ty * 0.46), (tx * 0.94, tz * 0.48, ty * 0.74), brick, bevel=0.03)
        for sx in (-tx * 0.34, tx * 0.34):
            b.box(f"wing_{sx:+.2f}", (sx, -tz * 0.18, ty * 0.42), (tx * 0.26, tz * 0.44, ty * 0.66), brick, bevel=0.03)
        b.box("center_atrium", (0.0, -tz * 0.06, ty * 0.52), (tx * 0.26, tz * 0.26, ty * 0.86), glass, bevel=0.02)
        b.box("clock_cap", (0.0, -tz * 0.06, ty * 0.96), (tx * 0.28, tz * 0.28, ty * 0.10), white_a, bevel=0.02)
        for fi in range(3):
            b.box(f"rib_w_{fi}", (0.0, -tz * 0.065, ty * (0.24 + fi * 0.22)), (tx * 0.90, 0.06, ty * 0.11), glass)
        return

    if item_id == "pub-fire-station":
        # Smart Fire Station: 3 tall red-framed fire-apparatus bay garage doors + crew quarters + corner hose-drying tower!
        b.box("apron", (0.0, 0.0, ty * 0.05), (tx * 0.98, tz * 0.94, ty * 0.10), concrete, bevel=0.02)
        b.box("bay_block", (-tx * 0.10, 0.0, ty * 0.36), (tx * 0.74, tz * 0.78, ty * 0.56), white_a, bevel=0.03)
        b.box("red_fascia", (-tx * 0.10, -tz * 0.40, ty * 0.62), (tx * 0.76, 0.08, ty * 0.10), red_a, bevel=0.01)
        for bi in range(3):
            bx = -tx * 0.34 + bi * (tx * 0.24)
            b.box(f"bdoor_{bi}", (bx, -tz * 0.40, ty * 0.26), (tx * 0.18, 0.08, ty * 0.38), red_a, bevel=0.01)
            b.box(f"bwin_{bi}", (bx, -tz * 0.415, ty * 0.34), (tx * 0.14, 0.04, ty * 0.12), glass)
        # Iconic tall corner training / hose-drying tower!
        b.box("drill_tower", (tx * 0.34, tz * 0.06, ty * 0.52), (tx * 0.24, tz * 0.36, ty * 0.94), red_a, bevel=0.03)
        b.box("tower_win", (tx * 0.34, -tz * 0.115, ty * 0.58), (tx * 0.12, 0.10, ty * 0.62), glass)
        return

    if item_id == "pub-police-center":
        # Police Command Center: symmetrical authoritative granite & blue-glass headquarters + illuminated blue roof band + comms mast!
        b.box("steps", (0.0, -tz * 0.04, ty * 0.06), (tx * 0.98, tz * 0.94, ty * 0.12), concrete, bevel=0.02)
        b.box("hq_main", (0.0, 0.04, ty * 0.46), (tx * 0.92, tz * 0.76, ty * 0.72), curt_d, bevel=0.03)
        b.box("blue_crown", (0.0, 0.04, ty * 0.84), (tx * 0.95, tz * 0.80, ty * 0.08), blue_a, bevel=0.02)
        b.box("portico", (0.0, -tz * 0.40, ty * 0.26), (tx * 0.42, tz * 0.20, ty * 0.38), stone, bevel=0.02)
        b.cyl("shield_emblem", (0.0, -tz * 0.495, ty * 0.42), tx * 0.07, tx * 0.07, 0.12, gold_a, segs=6, rot=(math.pi * 0.5, 0.0, 0.0))
        b.cyl("comms_mast", (0.0, tz * 0.10, ty * 0.96), 0.06, 0.12, ty * 0.26, steel, segs=12)
        b.sphere("radome", (0.0, tz * 0.10, ty * 0.94), (tx * 0.10, tx * 0.10, tx * 0.10), white_a, segs=16, rings=10)
        return

    if item_id == "pub-civic-service":
        # Civic Service Hall: curved elliptical glass entrance drum flanked by symmetrical stone wings!
        b.box("plinth", (0.0, 0.0, ty * 0.05), (tx * 0.98, tz * 0.92, ty * 0.10), concrete, bevel=0.02)
        b.box("wings", (0.0, tz * 0.08, ty * 0.44), (tx * 0.94, tz * 0.66, ty * 0.70), stone, bevel=0.03)
        b.cyl("rotunda", (0.0, -tz * 0.14, ty * 0.48), tx * 0.28, tx * 0.28, ty * 0.78, glass, segs=28)
        b.cyl("rot_cap", (0.0, -tz * 0.14, ty * 0.88), tx * 0.32, tx * 0.32, ty * 0.08, steel, segs=28)
        return

    if item_id == "pub-bus-terminal":
        # Transit Bus Terminal Hub: wide cantilevered sawtooth boarding bays + glazed ticketing lounge!
        b.box("platform", (0.0, 0.0, ty * 0.06), (tx * 0.98, tz * 0.94, ty * 0.12), concrete, bevel=0.02)
        b.box("lounge", (0.0, tz * 0.16, ty * 0.36), (tx * 0.86, tz * 0.44, ty * 0.52), glass, bevel=0.02)
        b.box("canopy", (0.0, -tz * 0.08, ty * 0.68), (tx * 0.98, tz * 0.86, ty * 0.12), blue_a, rot=(0.08, 0.0, 0.0), bevel=0.03)
        for px in (-tx * 0.38, -tx * 0.12, tx * 0.12, tx * 0.38):
            b.cyl(f"bcol_{px:+.2f}", (px, -tz * 0.34, ty * 0.38), 0.11, 0.14, ty * 0.56, steel, segs=12)
        return

    if item_id == "pub-research-lab":
        # High-Tech Science Research Lab: horizontal aluminum sun-shading brise-soleil grid + rooftop cleanroom stacks!
        b.box("base", (0.0, 0.0, ty * 0.06), (tx * 0.96, tz * 0.90, ty * 0.12), concrete, bevel=0.02)
        b.box("lab_core", (0.0, 0.0, ty * 0.46), (tx * 0.90, tz * 0.78, ty * 0.72), curtain, bevel=0.03)
        for zi in range(5):
            b.box(f"brise_{zi}", (0.0, -tz * 0.39 - 0.06, ty * (0.20 + zi * 0.14)), (tx * 0.92, 0.22, 0.08), white_a, bevel=0.01)
        for sx in (-tx * 0.24, 0.0, tx * 0.24):
            b.cyl(f"lab_st_{sx:+.2f}", (sx, tz * 0.12, ty * 0.92), 0.16, 0.18, ty * 0.26, steel, segs=14)
        return

    # party-building: Dignified Red-and-Gold Ceremonial Civic Party Hall with grand steps, 8 colonnade pillars & gold emblem!
    b.box("steps_1", (0.0, -tz * 0.06, ty * 0.04), (tx * 0.99, tz * 0.96, ty * 0.08), stone, bevel=0.02)
    b.box("steps_2", (0.0, -tz * 0.03, ty * 0.10), (tx * 0.92, tz * 0.88, ty * 0.06), stone, bevel=0.02)
    b.box("main", (0.0, tz * 0.04, ty * 0.48), (tx * 0.88, tz * 0.72, ty * 0.70), stone, bevel=0.03)
    for i in range(8):
        cx = -tx * 0.39 + (tx * 0.78 * i) / 7.0
        b.cyl(f"pcol_{i}", (cx, -tz * 0.38, ty * 0.47), 0.12, 0.14, ty * 0.66, stone, segs=14)
    b.box("red_frieze", (0.0, -tz * 0.02, ty * 0.85), (tx * 0.96, tz * 0.88, ty * 0.11), red_a, bevel=0.025)
    b.box("gold_trim", (0.0, -tz * 0.465, ty * 0.85), (tx * 0.94, 0.04, ty * 0.03), gold_a)
    b.cyl("emblem", (0.0, -tz * 0.47, ty * 0.85), tx * 0.075, tx * 0.075, 0.06, gold_a, segs=20, rot=(math.pi * 0.5, 0.0, 0.0))
    b.box("front_glass", (0.0, -tz * 0.33, ty * 0.46), (tx * 0.66, 0.08, ty * 0.54), glass, bevel=0.01)
    _add_rooftop_mep(b, 0.0, tz * 0.04, ty * 0.91, tx * 0.66, tz * 0.56, steel, concrete)


def build_building_asset(col: bpy.types.Collection, item_id: str, size: tuple[float, float, float]) -> list[bpy.types.Object]:
    """Dispatch all 111 `buildings` + `ai-samples/villa` to bespoke architectural builders."""
    b = HDSceneBuilder(col, f"bld_{item_id}")

    if item_id in ("villa", "villa-a", "highrise-a", "residential-19f") or item_id.startswith("res-"):
        _build_residential(b, item_id, size)
    elif item_id in ("highrise-b", "tech-building-11", "layered-office-building", "oblique-sample") or item_id.startswith("com-"):
        _build_commercial_tower(b, item_id, size)
    elif item_id in ("factory-a", "industrial-plant") or item_id.startswith(("fac-", "ind-")):
        _build_factory_or_industrial(b, item_id, size)
    elif item_id in ("sluice-dam", "ancient-town") or item_id.startswith(("str-", "oth-")):
        _build_structures_and_traditional(b, item_id, size)
    else:
        _build_public_or_kiosk_or_campus(b, item_id, size)

    return b.normalize(size, uniform=False)
