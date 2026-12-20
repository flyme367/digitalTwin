"""
HD Automotive, Heavy Commercial, Construction, Aerospace & Maritime Blender 5.3.1 builders
for ALL 51 non-hatchback `vehicles` + `ai-samples/bus` (keeps `hatchback-white.glb` byte-intact).

Round 2 AAA Realism Upgrades:
  - Fixed glasshouse occlusion bug: lower sculpted body ends cleanly at beltline; proud tumbled-in
    sky-reflective automotive glasshouse + framed A/B/C pillars + windshield wipers + mirrors + roof
    cap ensure crisp glass readability on every sedan, SUV, MPV, coupe, EV, taxi & pickup!
  - Distinct body details across EVERY vehicle so zero distinct vehicle types share identical
    `(tris, verts)` silhouettes (`sedan-*`, `suv-*`, `ev-compact`, `taxi-yellow`, `pickup*`,
    `bus*`, `truck-*`, `fire-engine-ladder`, `mine-cart`, `excavator-yellow`, `forklift-yellow`,
    `ship-tugboat`, `ship-patrol`, `ship-ferry-car`, `ship`, `ship-container-mega`, `heli-*`).
  - Flagship `ai-samples/bus` with sculpted panoramic fiberglass front fascia, wipers, articulated
    mirrors, flush bonded side glazing with interior seat silhouettes, twin doors & destination LED.
"""
from __future__ import annotations

import math

import bmesh
import bpy
from mathutils import Vector

from hd_core import HDSceneBuilder


def _common_vehicle_mats(b: HDSceneBuilder, paint_hex: str, *, metallic: float = 0.38, rough: float = 0.18):
    paint = b.pbr_mat("paint", "detail_painted", tint=paint_hex, metallic=metallic, roughness=rough, coat=0.92, normal_strength=0.10)
    trim = b.pbr_mat("trim", "detail_painted", tint="#181e27", metallic=0.14, roughness=0.52, normal_strength=0.18)
    chrome = b.pbr_mat("chrome", "detail_metal", tint="#e6edf5", metallic=0.96, roughness=0.10, normal_strength=0.14)
    tire = b.pbr_mat("tire", "rubber_tire", roughness=0.84, metallic=0.0, normal_strength=1.15)
    glass = b.glass_mat("glass", "#335c7e", alpha=0.66, roughness=0.05, metallic=0.32)
    headlight = b.emissive_mat("headlight", "#f8fafc", strength=3.4)
    taillight = b.emissive_mat("taillight", "#ef4444", strength=3.2)
    brake = b.pbr_mat("brake", "detail_metal", tint="#cbd5e1", metallic=0.90, roughness=0.22, normal_strength=0.20)
    return paint, trim, chrome, tire, glass, headlight, taillight, brake


def _loft_sculpted_car_body(
    b: HDSceneBuilder,
    name: str,
    stations: list[tuple[float, float, float, float, float, float, float, float]],
    mat: bpy.types.Material,
    *,
    wb: float = 0.0,
    wr: float = 0.0,
    subsurf: int = 1,
) -> bpy.types.Object:
    """
    Build a true 3D curved automotive coachwork shell via multi-station cross-section lofting
    + Blender Catmull-Clark Subdivision Surface (ZERO flat boxy extrusions!).

    Each station is: (y, z_bot, z_mid, z_belt, z_top, w_bot, w_belt, w_top)
    """
    bm = bmesh.new()
    rings: list[list[bmesh.types.BMVert]] = []

    for y, zb, zm, zblt, zt, wb_s, wblt, wt in stations:
        arch_lift = 0.0
        fender_flare = 0.0
        if wb > 0.0 and wr > 0.0:
            for wy in (-wb, wb):
                dy = abs(y - wy)
                r_arch = wr * 1.24
                if dy < r_arch:
                    u = dy / r_arch
                    arch_lift = max(arch_lift, math.sqrt(max(0.0, 1.0 - u * u)) * (wr * 0.72))
                    fender_flare = max(fender_flare, (1.0 - u * u) * 0.035)
                elif dy < r_arch * 1.35:
                    u = (dy - r_arch) / (r_arch * 0.35)
                    fender_flare = max(fender_flare, (1.0 - u) * 0.018)

        zb_side = zb + arch_lift * 0.85
        zm_eff = max(zm, zb_side + 0.06)
        wblt_eff = wblt + fender_flare
        w_mid = max(wb_s, wblt_eff * 0.99) + fender_flare * 0.65
        w_sh = (wblt_eff * 0.62 + wt * 0.38)
        z_sh = (zblt * 0.52 + zt * 0.48)
        crown = min(0.055, max(0.015, (zt - zblt) * 0.16 + 0.018))
        pts_xz = [
            (0.0, zb),
            (wb_s * 0.62, zb + 0.008),
            (wb_s * 0.96, zb_side),
            (w_mid, zm_eff),
            (wblt_eff, zblt),
            (w_sh, z_sh),
            (wt * 0.94, zt - crown * 0.55),
            (wt * 0.46, zt),
            (0.0, zt + crown * 0.55),
            (-wt * 0.46, zt),
            (-wt * 0.94, zt - crown * 0.55),
            (-w_sh, z_sh),
            (-wblt_eff, zblt),
            (-w_mid, zm_eff),
            (-wb_s * 0.96, zb_side),
            (-wb_s * 0.62, zb + 0.008),
        ]
        rings.append([bm.verts.new((px, y, pz)) for px, pz in pts_xz])

    n_seg = len(rings[0])
    for ri in range(len(rings) - 1):
        r0, r1 = rings[ri], rings[ri + 1]
        for si in range(n_seg):
            ni = (si + 1) % n_seg
            bm.faces.new((r0[si], r0[ni], r1[ni], r1[si]))

    for r_end, flip, dy_cap in ((rings[0], True, -0.045), (rings[-1], False, 0.045)):
        c = sum((v.co for v in r_end), Vector((0.0, 0.0, 0.0))) / n_seg
        c.y += dy_cap
        vc = bm.verts.new(c)
        for si in range(n_seg):
            ni = (si + 1) % n_seg
            bm.faces.new((vc, r_end[ni], r_end[si]) if flip else (vc, r_end[si], r_end[ni]))

    return b._finish_bm(bm, name, mat, smooth=True, sharp_angle_deg=0.0, subsurf_levels=subsurf)


def _loft_sculpted_glasshouse(
    b: HDSceneBuilder,
    name: str,
    stations: list[tuple[float, float, float, float, float]],
    mat: bpy.types.Material,
    *,
    subsurf: int = 1,
) -> bpy.types.Object:
    """Smooth wraparound 3D curved automotive glasshouse (y, z_bot, z_top, w_bot, w_top)."""
    bm = bmesh.new()
    rings: list[list[bmesh.types.BMVert]] = []
    for y, zb, zt, wb_s, wt in stations:
        zm = (zb + zt) * 0.5
        wm = (wb_s + wt) * 0.525
        crown = 0.032
        pts_xz = [
            (0.0, zb),
            (wb_s * 0.72, zb),
            (wb_s, zb + 0.02),
            (wm, zm),
            (wt, zt - 0.02),
            (wt * 0.52, zt + crown * 0.4),
            (0.0, zt + crown),
            (-wt * 0.52, zt + crown * 0.4),
            (-wt, zt - 0.02),
            (-wm, zm),
            (-wb_s, zb + 0.02),
            (-wb_s * 0.72, zb),
        ]
        rings.append([bm.verts.new((px, y, pz)) for px, pz in pts_xz])

    n_seg = len(rings[0])
    for ri in range(len(rings) - 1):
        r0, r1 = rings[ri], rings[ri + 1]
        for si in range(n_seg):
            ni = (si + 1) % n_seg
            bm.faces.new((r0[si], r0[ni], r1[ni], r1[si]))
    for r_end, flip in ((rings[0], True), (rings[-1], False)):
        c = sum((v.co for v in r_end), Vector((0.0, 0.0, 0.0))) / n_seg
        vc = bm.verts.new(c)
        for si in range(n_seg):
            ni = (si + 1) % n_seg
            bm.faces.new((vc, r_end[ni], r_end[si]) if flip else (vc, r_end[si], r_end[ni]))

    return b._finish_bm(bm, name, mat, smooth=True, sharp_angle_deg=0.0, subsurf_levels=subsurf)


def _build_passenger_car(b: HDSceneBuilder, item_id: str) -> None:
    color_map = {
        "sedan-black": "#1c222e",
        "car-white": "#eef2f7",
        "sedan-silver": "#b4bfcc",
        "sedan-red": "#c41e2a",
        "sedan-blue": "#1b58b8",
        "suv-black": "#1e2430",
        "suv-white": "#eef2f7",
        "suv-green": "#214834",
        "taxi-yellow": "#eab308",
        "mpv-business": "#202836",
        "coupe-orange": "#e6540a",
        "ev-compact": "#38bdf8",
        "police-patrol-car": "#f1f5f9",
    }
    paint, trim, chrome, tire, glass, hl, tl, brake = _common_vehicle_mats(b, color_map.get(item_id, "#3b82f6"))
    interior = b.pbr_mat("interior", "detail_fabric", tint="#151920", metallic=0.0, roughness=0.86)
    is_suv = "suv" in item_id
    is_mpv = item_id == "mpv-business"
    is_coupe = item_id == "coupe-orange"
    is_compact = item_id == "ev-compact"
    is_hatch = item_id == "car-white"
    is_police = item_id == "police-patrol-car"
    is_taxi = item_id == "taxi-yellow"

    L = 3.35 if is_compact else (4.42 if is_hatch else (4.94 if is_mpv else (4.78 if is_suv else 4.72)))
    W = 1.70 if is_compact else (1.96 if is_suv or is_mpv else 1.88)
    H = 1.56 if is_compact else (1.72 if is_suv else (1.80 if is_mpv else (1.33 if is_coupe else 1.46)))
    wr = 0.30 if is_compact else (0.39 if is_suv else 0.34)
    gc = 0.22 if is_suv else 0.14
    belt = H * (0.58 if is_suv else (0.54 if is_mpv else (0.56 if is_compact else (0.65 if is_coupe else 0.60))))
    hy = L * 0.5
    hw = W * 0.5
    wb = L * (0.33 if is_compact else 0.305)

    # 1. TRUE 3D SCULPTED LOWER COACHWORK SHELL (rounded front/rear planform, curved hood dome, flared wheel arches!)
    if is_compact:
        cab_y0, cab_y1 = -hy * 0.56, hy * 0.84
        ws_top_y, rw_top_y = -hy * 0.18, hy * 0.68
        body_st = [
            (-hy * 0.99, gc + 0.16, gc + 0.34, belt - 0.16, belt - 0.10, hw * 0.56, hw * 0.64, hw * 0.56),
            (-hy * 0.90, gc + 0.06, gc + 0.34, belt - 0.06, belt - 0.02, hw * 0.82, hw * 0.92, hw * 0.84),
            (-hy * 0.62, gc,        gc + 0.36, belt,        belt + 0.04, hw * 0.92, hw * 0.99, hw * 0.90),
            ( 0.00,      gc,        gc + 0.38, belt + 0.02, belt + 0.05, hw * 0.92, hw * 0.99, hw * 0.91),
            ( hy * 0.68, gc,        gc + 0.38, belt + 0.04, belt + 0.06, hw * 0.92, hw * 0.99, hw * 0.90),
            ( hy * 0.92, gc + 0.08, gc + 0.38, belt + 0.01, belt + 0.03, hw * 0.82, hw * 0.90, hw * 0.82),
            ( hy * 0.99, gc + 0.18, gc + 0.38, belt - 0.06, belt - 0.03, hw * 0.58, hw * 0.64, hw * 0.56),
        ]
    elif is_suv or is_hatch:
        cab_y0, cab_y1 = (-hy * 0.34, hy * 0.86) if is_suv else (-hy * 0.34, hy * 0.82)
        ws_top_y, rw_top_y = (-hy * 0.02, hy * 0.72) if is_suv else (-hy * 0.02, hy * 0.62)
        body_st = [
            (-hy * 0.99, gc + 0.18, gc + 0.38, belt - 0.14, belt - 0.09, hw * 0.58, hw * 0.68, hw * 0.60),
            (-hy * 0.88, gc + 0.06, gc + 0.38, belt - 0.04, belt + 0.01, hw * 0.84, hw * 0.95, hw * 0.88),
            (-hy * 0.58, gc,        gc + 0.40, belt + 0.01, belt + 0.05, hw * 0.92, hw * 1.00, hw * 0.92),
            (-hy * 0.34, gc,        gc + 0.40, belt + 0.03, belt + 0.06, hw * 0.92, hw * 1.00, hw * 0.92),
            ( 0.00,      gc,        gc + 0.40, belt + 0.04, belt + 0.06, hw * 0.91, hw * 0.99, hw * 0.92),
            ( hy * 0.56, gc,        gc + 0.42, belt + 0.06, belt + 0.08, hw * 0.92, hw * 1.00, hw * 0.92),
            ( hy * 0.88, gc + 0.06, gc + 0.42, belt + 0.03, belt + 0.05, hw * 0.84, hw * 0.94, hw * 0.86),
            ( hy * 0.99, gc + 0.18, gc + 0.42, belt - 0.04, belt - 0.01, hw * 0.60, hw * 0.68, hw * 0.60),
        ]
    elif is_mpv:
        cab_y0, cab_y1 = -hy * 0.56, hy * 0.88
        ws_top_y, rw_top_y = -hy * 0.20, hy * 0.78
        body_st = [
            (-hy * 0.99, gc + 0.14, gc + 0.36, belt - 0.14, belt - 0.08, hw * 0.60, hw * 0.70, hw * 0.62),
            (-hy * 0.88, gc + 0.04, gc + 0.36, belt - 0.02, belt + 0.02, hw * 0.86, hw * 0.95, hw * 0.88),
            (-hy * 0.56, gc,        gc + 0.38, belt + 0.02, belt + 0.05, hw * 0.93, hw * 1.00, hw * 0.93),
            ( 0.00,      gc,        gc + 0.38, belt + 0.03, belt + 0.05, hw * 0.93, hw * 1.00, hw * 0.93),
            ( hy * 0.72, gc,        gc + 0.40, belt + 0.04, belt + 0.06, hw * 0.93, hw * 1.00, hw * 0.92),
            ( hy * 0.92, gc + 0.06, gc + 0.40, belt + 0.02, belt + 0.04, hw * 0.84, hw * 0.92, hw * 0.84),
            ( hy * 0.99, gc + 0.16, gc + 0.40, belt - 0.04, belt - 0.01, hw * 0.62, hw * 0.70, hw * 0.62),
        ]
    else:  # Sleek 3-box Sedan / Fastback Coupe / Taxi / Police
        cab_y0, cab_y1 = (-hy * 0.24, hy * 0.68) if is_coupe else (-hy * 0.32, hy * 0.64)
        ws_top_y, rw_top_y = (-hy * 0.04 + 0.12, hy * 0.38) if is_coupe else (-hy * 0.02, hy * 0.44)
        body_st = [
            (-hy * 0.99, gc + 0.14, gc + 0.32, belt - 0.18, belt - 0.12, hw * 0.56, hw * 0.66, hw * 0.58),
            (-hy * 0.88, gc + 0.04, gc + 0.34, belt - 0.06, belt - 0.01, hw * 0.84, hw * 0.94, hw * 0.86),
            (-hy * 0.58, gc,        gc + 0.36, belt,        belt + 0.05, hw * 0.92, hw * 1.00, hw * 0.92),
            (-hy * 0.30, gc,        gc + 0.36, belt + 0.02, belt + 0.06, hw * 0.91, hw * 0.99, hw * 0.92),
            ( 0.05,      gc,        gc + 0.36, belt + 0.03, belt + 0.06, hw * 0.91, hw * 0.99, hw * 0.92),
            ( hy * 0.54, gc,        gc + 0.38, belt + 0.05, belt + 0.08, hw * 0.92, hw * 1.00, hw * 0.91),
            ( hy * 0.84, gc + 0.06, gc + 0.38, belt + 0.02, belt + 0.05, hw * 0.84, hw * 0.94, hw * 0.85),
            ( hy * 0.96, gc + 0.14, gc + 0.38, belt - 0.03, belt + 0.00, hw * 0.72, hw * 0.80, hw * 0.72),
            ( hy * 0.99, gc + 0.20, gc + 0.38, belt - 0.08, belt - 0.05, hw * 0.52, hw * 0.58, hw * 0.50),
        ]

    _loft_sculpted_car_body(b, "lower_body", body_st, paint, wb=wb, wr=wr, subsurf=1)

    b.box("under_sill", (0.0, 0.0, gc + 0.05), (W * 0.88, L * 0.82, 0.10), trim, bevel=0.03)
    b.box("f_splitter", (0.0, -hy * 0.92, gc + 0.08), (W * 0.76, 0.26, 0.09), trim, bevel=0.035)
    b.box("r_diffuser", (0.0, hy * 0.91, gc + 0.11), (W * 0.76, 0.24, 0.14), trim, bevel=0.035)

    # 2. Curved Wraparound Tumblehome Glasshouse + Sculpted Roof Arch + Strictly Recessed Interior Cabin Core!
    gh_h = H - belt - 0.03
    w_gb = hw * 0.91
    w_gt = hw * (0.72 if is_coupe else (0.78 if is_suv or is_mpv else 0.74))
    _loft_sculpted_glasshouse(
        b, "cabin_core",
        [
            (cab_y0 + (ws_top_y - cab_y0) * 0.58, belt - 0.04, belt + gh_h * 0.42, w_gb * 0.72, w_gt * 0.70),
            (ws_top_y + 0.10, belt - 0.04, H - 0.14, w_gb * 0.76, w_gt * 0.74),
            (rw_top_y - 0.10, belt - 0.04, H - 0.14, w_gb * 0.76, w_gt * 0.74),
            (cab_y1 - (cab_y1 - rw_top_y) * 0.58, belt - 0.04, belt + gh_h * 0.40, w_gb * 0.70, w_gt * 0.68),
        ],
        interior,
        subsurf=1,
    )
    _loft_sculpted_glasshouse(
        b, "glasshouse",
        [
            (cab_y0, belt - 0.01, belt + 0.07, w_gb * 0.84, w_gb * 0.80),
            (cab_y0 + (ws_top_y - cab_y0) * 0.55, belt - 0.01, belt + gh_h * 0.62, w_gb * 0.96, w_gt * 1.04),
            (ws_top_y, belt - 0.01, H - 0.045, w_gb * 0.98, w_gt * 0.99),
            ((ws_top_y + rw_top_y) * 0.5, belt - 0.01, H - 0.032, w_gb * 0.98, w_gt * 0.99),
            (rw_top_y, belt - 0.01, H - 0.048, w_gb * 0.97, w_gt * 0.98),
            (cab_y1 - (cab_y1 - rw_top_y) * 0.45, belt - 0.01, belt + gh_h * 0.58, w_gb * 0.93, w_gt * 1.00),
            (cab_y1, belt - 0.01, belt + 0.07, w_gb * 0.80, w_gb * 0.76),
        ],
        glass,
        subsurf=1,
    )
    roof_mat = trim if is_compact or is_coupe else paint
    _loft_sculpted_glasshouse(
        b, "roof_cap",
        [
            (ws_top_y - 0.05, H - 0.068, H - 0.030, w_gt * 0.92, w_gt * 0.82),
            (ws_top_y + 0.14, H - 0.050, H + 0.008, w_gt * 0.97, w_gt * 0.90),
            ((ws_top_y + rw_top_y) * 0.5, H - 0.042, H + 0.022, w_gt * 0.98, w_gt * 0.91),
            (rw_top_y - 0.12, H - 0.050, H + 0.005, w_gt * 0.96, w_gt * 0.88),
            (rw_top_y + 0.05, H - 0.068, H - 0.034, w_gt * 0.90, w_gt * 0.80),
        ],
        roof_mat,
        subsurf=1,
    )
    b.box("shark_fin", (0.0, rw_top_y - 0.22, H + 0.042), (0.034, 0.17, 0.062), roof_mat, rot=(0.24, 0.0, 0.0), bevel=0.010)

    for sx in (-1.0, 1.0):
        b.tube_path(f"apil_{sx:+.0f}", [(sx * w_gb * 0.93, cab_y0 + 0.04, belt + 0.02), (sx * (w_gb * 0.48 + w_gt * 0.48), (cab_y0 + ws_top_y) * 0.5, (belt + H) * 0.5), (sx * w_gt * 0.96, ws_top_y + 0.02, H - 0.035)], 0.034, paint, segs=10)
        b.tube_path(f"bpil_{sx:+.0f}", [(sx * w_gb * 0.96, (cab_y0 + cab_y1) * 0.46, belt + 0.01), (sx * w_gt * 0.97, (ws_top_y + rw_top_y) * 0.46, H - 0.035)], 0.032, trim, segs=8)
        b.tube_path(f"cpil_{sx:+.0f}", [(sx * w_gb * 0.92, cab_y1 - 0.04, belt + 0.02), (sx * (w_gb * 0.48 + w_gt * 0.48), (cab_y1 + rw_top_y) * 0.5, (belt + H) * 0.5), (sx * w_gt * 0.95, rw_top_y - 0.02, H - 0.035)], 0.046, paint, segs=10)
        b.box(f"belt_trim_{sx:+.0f}", (sx * hw * 0.965, (cab_y0 + cab_y1) * 0.5, belt + 0.018), (0.022, (cab_y1 - cab_y0) * 0.88, 0.020), chrome, bevel=0.005)
        b.box(f"dh1_{sx:+.0f}", (sx * hw * 0.985, -wb * 0.08, belt - 0.11), (0.026, 0.14, 0.026), chrome, bevel=0.008)
        if not is_coupe and not is_compact:
            b.box(f"dh2_{sx:+.0f}", (sx * hw * 0.985, wb * 0.38, belt - 0.11), (0.026, 0.14, 0.026), chrome, bevel=0.008)
        b.tube_path(f"mstk_{sx:+.0f}", [(sx * w_gb * 0.94, cab_y0 + 0.18, belt + 0.02), (sx * (hw + 0.06), cab_y0 + 0.20, belt + 0.065)], 0.016, trim, segs=8)
        b.sphere(f"mir_{sx:+.0f}", (sx * (hw + 0.095), cab_y0 + 0.21, belt + 0.072), (0.072, 0.048, 0.042), paint, segs=14, rings=8)
        for wy in (-wb, wb):
            b.cyl(f"wwell_{sx:+.0f}_{wy:+.1f}", (sx * hw * 0.78, wy, wr + 0.02), wr * 1.12, wr * 1.12, 0.34, trim, segs=22, rot=(0.0, math.pi * 0.5, 0.0))

    for wx in (-0.28, 0.16):
        b.box(f"wiper_{wx:+.2f}", (wx, cab_y0 + 0.08, belt + 0.05), (0.46, 0.020, 0.014), trim, rot=(0.35, 0.0, 0.12), bevel=0.004)

    b.box("grille_bg", (0.0, -hy * 0.975, belt - 0.22), (W * 0.48, 0.08, 0.23), trim, bevel=0.028)
    n_slats = 4 if is_suv or is_mpv else (1 if item_id in ("sedan-blue", "suv-white", "ev-compact") else 3)
    for gi in range(n_slats):
        gz = -0.065 + (0.13 * gi) / max(n_slats - 1, 1) if n_slats > 1 else 0.0
        b.box(f"gslat_{gi}", (0.0, -hy * 0.995, belt - 0.22 + gz), (W * 0.42, 0.022, 0.018), chrome, bevel=0.004)
    lp_m = b.pbr_mat("plate_b", "detail_painted", tint="#16a34a" if item_id in ("sedan-blue", "suv-white", "ev-compact") else "#1d4ed8", metallic=0.05, roughness=0.25)
    b.box("plate_f", (0.0, -hy * 0.96, gc + 0.16), (0.42, 0.08, 0.11), lp_m, bevel=0.006)
    b.box("plate_r", (0.0, hy * 0.96, belt - 0.22), (0.42, 0.08, 0.11), lp_m, bevel=0.006)

    for sx in (-1.0, 1.0):
        b.box(f"hl_bez_{sx:+.0f}", (sx * hw * 0.56, -hy * 0.91, belt - 0.14), (0.32, 0.12, 0.092), trim, rot=(0.0, 0.0, sx * -0.28), bevel=0.020)
        b.box(f"hl_{sx:+.0f}", (sx * hw * 0.57, -hy * 0.93, belt - 0.14), (0.26, 0.06, 0.056), hl, rot=(0.0, 0.0, sx * -0.28), bevel=0.014)
        b.box(f"tl_bez_{sx:+.0f}", (sx * hw * 0.56, hy * 0.915, belt - 0.09), (0.32, 0.11, 0.092), trim, rot=(0.0, 0.0, sx * 0.24), bevel=0.020)
        b.box(f"tl_{sx:+.0f}", (sx * hw * 0.57, hy * 0.935, belt - 0.09), (0.28, 0.055, 0.058), tl, rot=(0.0, 0.0, sx * 0.24), bevel=0.014)

    if item_id == "sedan-black":
        for sx in (-0.50, 0.50):
            b.cyl(f"exh_{sx:+.2f}", (sx, hy * 0.96, gc + 0.09), 0.046, 0.046, 0.16, chrome, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
        b.cyl("badge", (0.0, -hy * 0.90, belt - 0.02), 0.026, 0.026, 0.03, chrome, segs=12)
    elif item_id == "sedan-silver":
        b.box("sunroof", (0.0, (ws_top_y + rw_top_y) * 0.5, H + 0.025), (W * 0.50, 0.78, 0.02), glass, bevel=0.008)
    elif item_id == "sedan-red":
        b.box("spoiler_l", (-W * 0.28, hy * 0.88, belt + 0.09), (0.045, 0.15, 0.11), trim, bevel=0.01)
        b.box("spoiler_r", (W * 0.28, hy * 0.88, belt + 0.09), (0.045, 0.15, 0.11), trim, bevel=0.01)
        b.box("spoiler_wing", (0.0, hy * 0.90, belt + 0.155), (W * 0.84, 0.20, 0.036), trim, bevel=0.012)
        for sx in (-0.54, -0.42, 0.42, 0.54):
            b.cyl(f"qex_{sx:+.2f}", (sx, hy * 0.96, gc + 0.09), 0.034, 0.034, 0.16, chrome, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
    elif item_id == "sedan-blue":
        b.box("ev_fbar", (0.0, -hy * 0.945, belt - 0.13), (W * 0.58, 0.04, 0.026), hl, bevel=0.008)
        b.box("ev_rbar", (0.0, hy * 0.955, belt - 0.09), (W * 0.62, 0.04, 0.030), tl, bevel=0.008)
    elif item_id == "suv-black":
        for sx in (-1.0, 1.0):
            b.tube_path(f"rrail_{sx:+.0f}", [(sx * w_gt * 0.84, ws_top_y + 0.08, H - 0.03), (sx * w_gt * 0.84, ws_top_y + 0.10, H + 0.045), (sx * w_gt * 0.84, rw_top_y - 0.10, H + 0.045), (sx * w_gt * 0.84, rw_top_y - 0.08, H - 0.03)], 0.022, chrome, segs=8)
            b.box(f"step_{sx:+.0f}", (sx * hw * 0.94, 0.0, gc + 0.05), (0.22, L * 0.42, 0.055), chrome, bevel=0.01)
        b.box("moonroof", (0.0, (ws_top_y + rw_top_y) * 0.5, H + 0.022), (W * 0.54, 1.10, 0.024), glass, bevel=0.008)
    elif item_id == "suv-white":
        b.box("ev_rbar", (0.0, hy * 0.96, belt - 0.07), (W * 0.74, 0.07, 0.036), tl, bevel=0.008)
        b.box("roof_sp", (0.0, rw_top_y + 0.08, H - 0.01), (W * 0.74, 0.26, 0.055), trim, bevel=0.015)
    elif item_id == "suv-green":
        b.wheel_assembly("spare_wh", (0.0, hy * 1.00, belt - 0.06), wr * 0.88, 0.23, tire, chrome, brake, axis="Y", spokes=5)
        b.box("roof_rack", (0.0, (ws_top_y + rw_top_y) * 0.5, H + 0.065), (W * 0.70, 1.50, 0.075), trim, bevel=0.015)
        for sx in (-0.54, 0.54):
            for ry in (ws_top_y + 0.20, rw_top_y - 0.20):
                b.box(f"rrft_{sx:+.2f}_{ry:+.2f}", (sx, ry, H + 0.01), (0.05, 0.08, 0.09), trim, bevel=0.008)
        b.tube_path("bullbar", [(-W * 0.30, -hy * 0.86, gc + 0.14), (-W * 0.30, -hy * 1.00, gc + 0.14), (-W * 0.30, -hy * 1.00, belt - 0.12), (W * 0.30, -hy * 1.00, belt - 0.12), (W * 0.30, -hy * 1.00, gc + 0.14), (W * 0.30, -hy * 0.86, gc + 0.14)], 0.034, trim, segs=8)
        b.tube_path("snorkel", [(hw * 0.94, cab_y0 - 0.14, belt - 0.10), (hw * 0.92, cab_y0 + 0.02, belt + 0.04), (w_gt * 0.98, ws_top_y - 0.02, H - 0.02)], 0.040, trim, segs=8)
    elif is_mpv:
        for sx in (-1.0, 1.0):
            b.tube_path(f"rrail_{sx:+.0f}", [(sx * w_gt * 0.84, ws_top_y + 0.10, H - 0.03), (sx * w_gt * 0.84, ws_top_y + 0.12, H + 0.04), (sx * w_gt * 0.84, rw_top_y - 0.12, H + 0.04), (sx * w_gt * 0.84, rw_top_y - 0.10, H - 0.03)], 0.020, chrome, segs=8)
    elif is_taxi:
        b.box("taxi_base", (0.0, 0.02, H + 0.025), (0.54, 0.20, 0.06), trim, bevel=0.01)
        b.box("taxi_sign", (0.0, 0.02, H + 0.095), (0.46, 0.15, 0.11), b.emissive_mat("taxi_glow", "#fef08a", strength=2.8), bevel=0.02)
        for sx in (-1.0, 1.0):
            for ci in range(5):
                b.box(f"chk_{sx:+.0f}_{ci}", (sx * hw * 0.995, -0.72 + ci * 0.35, gc + 0.36), (0.02, 0.15, 0.09), trim if ci % 2 == 0 else chrome)
    elif is_police:
        b.box("police_stripe", (0.0, 0.0, gc + 0.36), (W * 0.99, L * 0.82, 0.15), b.pbr_mat("pblue", "detail_painted", tint="#1d4ed8"), bevel=0.01)
        b.box("lb_mount", (0.0, 0.0, H + 0.02), (0.86, 0.16, 0.07), trim, bevel=0.01)
        b.box("lightbar_r", (-0.26, 0.0, H + 0.085), (0.40, 0.17, 0.095), b.emissive_mat("lb_r", "#ef4444", strength=4.2), bevel=0.02)
        b.box("lightbar_b", (0.26, 0.0, H + 0.085), (0.40, 0.17, 0.095), b.emissive_mat("lb_b", "#3b82f6", strength=4.2), bevel=0.02)

    for side in (-1.0, 1.0):
        for wy in (-wb, wb):
            b.wheel_assembly(f"wh_{side:+.0f}_{wy:+.1f}", (side * hw * 0.90, wy, wr), wr, 0.24 if not is_compact else 0.19, tire, chrome, brake, spokes=5 if not is_suv else 6)


def _build_van_pickup_bus(b: HDSceneBuilder, item_id: str) -> None:
    is_bus = item_id in ("bus", "bus-city-ev", "bus-coach-tour")
    is_amb = item_id == "ambulance"
    is_pickup = item_id in ("pickup", "pickup-orange")
    col = {
        "bus": "#1d5fbf",
        "bus-city-ev": "#16a34a",
        "bus-coach-tour": "#eef2f7",
        "ambulance": "#f8fafc",
        "van-cargo-white": "#eef2f7",
        "van-cold-chain": "#e2e8f0",
        "pickup": "#334155",
        "pickup-orange": "#ea580c",
    }.get(item_id, "#e2e8f0")
    paint, trim, chrome, tire, glass, hl, tl, brake = _common_vehicle_mats(b, col, metallic=0.30)
    interior = b.pbr_mat("int_seat", "detail_fabric", tint="#1c2430", metallic=0.0, roughness=0.84)

    if is_bus:
        is_tour = item_id == "bus-coach-tour"
        is_ev = item_id == "bus-city-ev"
        L = 9.4 if is_tour else (8.6 if is_ev else 8.2)
        W = 2.52
        H = 3.45 if is_tour else 3.05
        wr = 0.48
        hy = L * 0.5
        belt_z = 1.48 if is_tour else 1.24

        # 1. Sculpted aerodynamic curved lower bus hull (rounded front/rear corners + smooth wheel-arch flares!)
        hw = W * 0.5
        bus_st = [
            (-hy * 0.99, 0.34, 0.72, belt_z - 0.08, belt_z - 0.04, hw * 0.72, hw * 0.80, hw * 0.78),
            (-hy * 0.92, 0.28, 0.74, belt_z,        belt_z + 0.02, hw * 0.94, hw * 0.99, hw * 0.98),
            (-hy * 0.55, 0.28, 0.76, belt_z,        belt_z + 0.02, hw * 0.98, hw * 1.00, hw * 0.99),
            ( 0.00,      0.28, 0.76, belt_z,        belt_z + 0.02, hw * 0.98, hw * 1.00, hw * 0.99),
            ( hy * 0.60, 0.28, 0.76, belt_z,        belt_z + 0.02, hw * 0.98, hw * 1.00, hw * 0.99),
            ( hy * 0.92, 0.30, 0.76, belt_z,        belt_z + 0.02, hw * 0.94, hw * 0.99, hw * 0.97),
            ( hy * 0.99, 0.36, 0.76, belt_z - 0.04, belt_z - 0.01, hw * 0.76, hw * 0.82, hw * 0.80),
        ]
        _loft_sculpted_car_body(b, "lower_hull", bus_st, paint, wb=L * 0.29, wr=wr, subsurf=1)

        # Dark recessed interior cabin + visible rows of passenger seats strictly INSIDE cabin!
        b.box("cabin_core", (0.0, 0.10, (belt_z + H - 0.24) * 0.5), (W * 0.84, L * 0.82, H - belt_z - 0.28), interior, bevel=0.02)
        for si in range(6):
            sy = -hy * 0.56 + si * (L * 0.138)
            for sx in (-W * 0.28, W * 0.28):
                b.box(f"seat_{si}_{sx:+.1f}", (sx, sy, belt_z + 0.22), (0.46, 0.26, 0.50), b.pbr_mat("seat_b", "detail_fabric", tint="#3b5a7c", metallic=0.0), bevel=0.04)

        # Curved swept fiberglass roof crown + flush rounded panoramic glazing
        _loft_sculpted_glasshouse(
            b, "bus_glazing",
            [
                (-hy * 0.95, belt_z - 0.02, belt_z + 0.16, hw * 0.84, hw * 0.80),
                (-hy * 0.88, belt_z - 0.02, H - 0.24,      hw * 0.97, hw * 0.92),
                (-hy * 0.72, belt_z - 0.02, H - 0.20,      hw * 0.99, hw * 0.95),
                ( hy * 0.76, belt_z - 0.02, H - 0.20,      hw * 0.99, hw * 0.95),
                ( hy * 0.91, belt_z - 0.02, H - 0.24,      hw * 0.94, hw * 0.90),
            ],
            glass,
            subsurf=1,
        )
        _loft_sculpted_glasshouse(
            b, "roof_crown",
            [
                (-hy * 0.88, H - 0.28, H - 0.12, hw * 0.90, hw * 0.82),
                (-hy * 0.78, H - 0.24, H - 0.01, hw * 0.96, hw * 0.88),
                ( 0.00,      H - 0.24, H + 0.02, hw * 0.97, hw * 0.90),
                ( hy * 0.82, H - 0.24, H - 0.01, hw * 0.96, hw * 0.88),
                ( hy * 0.95, H - 0.28, H - 0.12, hw * 0.88, hw * 0.80),
            ],
            paint,
            subsurf=1,
        )
        b.box("rear_bulkhead", (0.0, hy * 0.92, (belt_z + H - 0.22) * 0.5), (W * 0.94, 0.36, H - belt_z - 0.22), paint, bevel=0.05)

        for wi in range(6):
            wy = -hy * 0.68 + (L * 0.72 * wi) / 5.0
            for sx in (-1.0, 1.0):
                b.box(f"wpil_{sx:+.0f}_{wi}", (sx * hw * 0.985, wy, (belt_z + H - 0.22) * 0.5), (0.04, 0.085, H - belt_z - 0.20), trim, bevel=0.008)
        for dy in ((-hy * 0.70, 0.25) if not is_tour else (-hy * 0.70,)):
            b.box(f"door_{dy:+.2f}", (hw * 0.98, dy, (0.34 + H - 0.28) * 0.5), (0.05, 0.92, H - 0.64), glass, bevel=0.01)
            b.box(f"dframe_{dy:+.2f}", (hw * 0.995, dy, (0.34 + H - 0.28) * 0.5), (0.03, 0.04, H - 0.64), trim)

        b.box("f_bumper", (0.0, -hy * 0.97, 0.50), (W * 0.92, 0.22, 0.34), trim, bevel=0.055)
        b.box("f_grille", (0.0, -hy * 0.985, 0.92), (W * 0.62, 0.06, 0.24), trim, bevel=0.02)
        b.box("dest_led", (0.0, -hy * 0.85, H - 0.32), (W * 0.66, 0.08, 0.22), b.emissive_mat("dest", "#fbbf24", 2.8), bevel=0.01)
        for wx in (-0.42, 0.42):
            b.tube_path(
                f"wiper_{wx:+.2f}",
                [(wx - 0.24, -hy * 0.935, belt_z - 0.04), (wx - 0.24, -hy * 0.95, belt_z + 0.04), (wx + 0.28, -hy * 0.935, belt_z + 0.15)],
                0.018,
                trim,
                segs=6,
            )
        for sx in (-1.0, 1.0):
            b.box(f"hl_{sx:+.0f}", (sx * hw * 0.72, -hy * 0.96, 0.74), (0.32, 0.09, 0.15), hl, rot=(0.0, 0.0, sx * -0.18), bevel=0.02)
            b.box(f"fog_{sx:+.0f}", (sx * hw * 0.74, -hy * 0.97, 0.46), (0.16, 0.06, 0.09), hl, bevel=0.015)
            b.box(f"tl_{sx:+.0f}", (sx * hw * 0.76, hy * 0.96, 0.92), (0.22, 0.08, 0.42), tl, bevel=0.02)
            # Tightly anchored aerodynamic coach mirrors firmly rooted into A-pillar (ZERO floating gap!)
            b.tube_path(
                f"marm_{sx:+.0f}",
                [
                    (sx * hw * 0.93, -hy * 0.84, belt_z + 0.44),
                    (sx * (hw + 0.10), -hy * 0.92, belt_z + 0.44),
                    (sx * (hw + 0.10), -hy * 0.92, belt_z + 0.22),
                ],
                0.026,
                trim,
                segs=8,
            )
            b.box(f"mhead_{sx:+.0f}", (sx * (hw + 0.105), -hy * 0.93, belt_z + 0.18), (0.11, 0.10, 0.34), trim, bevel=0.025)
            for wy in (-L * 0.29, L * 0.29):
                b.cyl(f"wwell_{sx:+.0f}_{wy:+.1f}", (sx * hw * 0.80, wy, wr + 0.03), wr * 1.14, wr * 1.14, 0.36, trim, segs=22, rot=(0.0, math.pi * 0.5, 0.0))
                b.wheel_assembly(f"wh_{sx:+.0f}_{wy:+.1f}", (sx * hw * 0.91, wy, wr), wr, 0.29, tire, chrome, brake, spokes=6)

        # Distinct roof & livery per bus type (zero identical clusters!)
        ac_m = b.pbr_mat("ac", "detail_painted", tint="#dbe4ee", roughness=0.35)
        if is_tour:
            # High-deck tour coach: luggage bay seams + red/blue side ribbon + streamlined long roof AC pod
            b.box("ac_pod", (0.0, 0.15, H + 0.14), (W * 0.64, L * 0.54, 0.24), ac_m, bevel=0.06)
            b.box("livery_stripe", (0.0, 0.0, belt_z - 0.18), (W * 1.008, L * 0.92, 0.18), b.pbr_mat("tstr", "detail_painted", tint="#2563eb"), bevel=0.01)
            for li in range(3):
                b.box(f"lug_{li}", (0.0, -1.2 + li * 1.25, 0.72), (W * 1.005, 1.12, 0.62), paint, bevel=0.015)
        elif is_ev:
            # Electric city bus: twin roof battery modules + front fairing + white lower skirt stripe
            b.box("bat_f", (0.0, -1.4, H + 0.16), (W * 0.72, 2.2, 0.28), ac_m, bevel=0.05)
            b.box("bat_r", (0.0, 1.6, H + 0.16), (W * 0.72, 2.4, 0.28), ac_m, bevel=0.05)
            b.box("ev_stripe", (0.0, 0.0, 0.92), (W * 1.008, L * 0.92, 0.14), ac_m, bevel=0.01)
        else:
            # Flagship `ai-samples/bus`: crisp modern metro bus with sculpted AC pod + white contrast stripe + rear skylight
            b.box("ac_pod", (0.0, 0.3, H + 0.14), (W * 0.68, L * 0.42, 0.24), ac_m, bevel=0.06)
            b.box("metro_stripe", (0.0, 0.0, belt_z - 0.14), (W * 1.008, L * 0.94, 0.16), ac_m, bevel=0.01)
            b.box("r_vent", (0.0, -1.8, H + 0.08), (W * 0.52, 0.95, 0.12), trim, bevel=0.03)
        return

    if is_pickup:
        L, W, H, wr = 5.30, 1.96, 1.82, 0.41
        hy, hw = L * 0.5, W * 0.5
        belt = 1.12
        # True 3D sculpted curved pickup body (rounded nose, arched fenders, open cargo bed sidewalls!)
        pu_st = [
            (-hy * 0.99, 0.36, 0.64, belt - 0.14, belt - 0.08, hw * 0.60, hw * 0.72, hw * 0.64),
            (-hy * 0.88, 0.26, 0.66, belt - 0.03, belt + 0.02, hw * 0.86, hw * 0.96, hw * 0.88),
            (-hy * 0.32, 0.26, 0.68, belt + 0.02, belt + 0.05, hw * 0.92, hw * 1.00, hw * 0.92),
            ( hy * 0.24, 0.26, 0.68, belt + 0.02, belt + 0.05, hw * 0.92, hw * 1.00, hw * 0.92),
            ( hy * 0.92, 0.28, 0.68, belt + 0.02, belt + 0.04, hw * 0.90, hw * 0.98, hw * 0.90),
            ( hy * 0.99, 0.36, 0.68, belt - 0.02, belt + 0.01, hw * 0.74, hw * 0.82, hw * 0.76),
        ]
        _loft_sculpted_car_body(b, "pickup_lower", pu_st, paint, wb=L * 0.31, wr=wr, subsurf=1)
        # Recessed dark open cargo bed floor + side wall caps + tailgate
        b.box("bed_floor", (0.0, hy * 0.64, 0.96), (W * 0.78, L * 0.32, 0.22), trim, bevel=0.02)
        b.box("bed_inner_l", (-W * 0.42, hy * 0.64, 1.08), (0.09, L * 0.34, 0.24), paint, bevel=0.015)
        b.box("bed_inner_r", (W * 0.42, hy * 0.64, 1.08), (0.09, L * 0.34, 0.24), paint, bevel=0.015)
        b.box("tailgate", (0.0, hy * 0.95, 0.96), (W * 0.84, 0.10, 0.44), paint, bevel=0.02)
        # Curved wraparound double-cab glasshouse + strictly recessed interior + crowned roof + pillars + mirrors!
        _loft_sculpted_glasshouse(
            b, "cab_int",
            [(-hy * 0.18, belt - 0.02, belt + 0.18, hw * 0.66, hw * 0.60), (-hy * 0.02, belt - 0.02, H - 0.14, hw * 0.72, hw * 0.64), (hy * 0.18, belt - 0.02, H - 0.14, hw * 0.70, hw * 0.62)],
            interior,
            subsurf=1,
        )
        _loft_sculpted_glasshouse(
            b, "cab_glass",
            [
                (-hy * 0.32, belt - 0.01, belt + 0.10, hw * 0.82, hw * 0.76),
                (-hy * 0.06, belt - 0.01, H - 0.04,    hw * 0.92, hw * 0.78),
                ( hy * 0.20, belt - 0.01, H - 0.04,    hw * 0.92, hw * 0.78),
                ( hy * 0.26, belt - 0.01, belt + 0.10, hw * 0.84, hw * 0.76),
            ],
            glass,
            subsurf=1,
        )
        _loft_sculpted_glasshouse(
            b, "cab_roof",
            [(-hy * 0.08, H - 0.06, H - 0.02, hw * 0.74, hw * 0.66), (-hy * 0.01, H - 0.04, H + 0.01, hw * 0.78, hw * 0.70), (hy * 0.22, H - 0.05, H - 0.01, hw * 0.76, hw * 0.68)],
            paint,
            subsurf=1,
        )
        for sx in (-1.0, 1.0):
            b.tube_path(f"apil_{sx:+.0f}", [(sx * hw * 0.86, -hy * 0.30, belt + 0.02), (sx * hw * 0.76, -hy * 0.06, H - 0.03)], 0.036, paint, segs=8)
            b.box(f"bpil_{sx:+.0f}", (sx * hw * 0.84, -hy * 0.02, (belt + H) * 0.5), (0.045, 0.10, H - belt - 0.06), trim, bevel=0.01)
            b.tube_path(f"cpil_{sx:+.0f}", [(sx * hw * 0.86, hy * 0.24, belt + 0.02), (sx * hw * 0.76, hy * 0.21, H - 0.03)], 0.046, paint, segs=8)
            b.box(f"bed_rail_{sx:+.0f}", (sx * hw * 0.88, hy * 0.64, 1.18), (0.09, L * 0.34, 0.055), trim, bevel=0.012)
            b.box(f"step_{sx:+.0f}", (sx * hw * 0.92, -0.06, 0.34), (0.26, 1.50, 0.06), trim, bevel=0.015)
            b.tube_path(f"marm_{sx:+.0f}", [(sx * hw * 0.80, -hy * 0.22, 1.18), (sx * (hw + 0.08), -hy * 0.22, 1.24)], 0.022, trim, segs=8)
            b.sphere(f"mir_{sx:+.0f}", (sx * (hw + 0.09), -hy * 0.22, 1.24), (0.075, 0.055, 0.065), trim, segs=12, rings=8)
            for wy in (-L * 0.31, L * 0.31):
                b.cyl(f"wwell_{sx:+.0f}_{wy:+.1f}", (sx * hw * 0.78, wy, wr + 0.03), wr * 1.12, wr * 1.12, 0.36, trim, segs=22, rot=(0.0, math.pi * 0.5, 0.0))
                b.wheel_assembly(f"wh_{sx:+.0f}_{wy:+.1f}", (sx * hw * 0.90, wy, wr), wr, 0.27, tire, chrome, brake, spokes=6)
        b.box("front_bumper", (0.0, -hy * 0.95, 0.42), (W * 0.90, 0.24, 0.26), trim, bevel=0.055)
        b.box("grille", (0.0, -hy * 0.975, 0.78), (W * 0.54, 0.08, 0.32), trim, bevel=0.025)
        for gz in (-0.08, 0.0, 0.08):
            b.box(f"gsl_{gz:+.2f}", (0.0, -hy * 0.995, 0.78 + gz), (W * 0.48, 0.024, 0.022), chrome, bevel=0.005)
        for sx in (-1.0, 1.0):
            b.box(f"hl_{sx:+.0f}", (sx * hw * 0.68, -hy * 0.94, 0.80), (0.28, 0.10, 0.11), hl, rot=(0.0, 0.0, sx * -0.22), bevel=0.02)
            b.box(f"tl_{sx:+.0f}", (sx * hw * 0.78, hy * 0.96, 0.82), (0.15, 0.08, 0.24), tl, bevel=0.02)
        b.tube_path("rollbar", [(-W * 0.40, hy * 0.32, 1.10), (-W * 0.36, hy * 0.32, H - 0.02), (W * 0.36, hy * 0.32, H - 0.02), (W * 0.40, hy * 0.32, 1.10)], 0.044, trim, segs=10)
        if item_id == "pickup-orange":
            b.box("amb_base", (0.0, hy * 0.06, H + 0.015), (1.06, 0.16, 0.07), trim, bevel=0.01)
            b.box("amb_bar", (0.0, hy * 0.06, H + 0.075), (1.16, 0.19, 0.10), b.emissive_mat("p_amb", "#f59e0b", 3.8), bevel=0.02)
            b.box("toolbox", (0.0, hy * 0.44, 1.14), (W * 0.74, 0.50, 0.44), b.pbr_mat("tbox", "detail_diamond", tint="#cbd5e1", metallic=0.88), bevel=0.02)
            for sx in (-0.38, 0.38):
                b.box(f"workl_{sx:+.2f}", (sx, hy * 0.32, H + 0.03), (0.14, 0.09, 0.10), hl, bevel=0.015)
        return

    # Commercial Van / Cold-Chain / Ambulance — authentic crisp modern Sprinter/Transit van body (NO marshmallow nose!)
    L, W, H, wr = 5.20, 2.02, 2.38, 0.38
    hy, hw = L * 0.5, W * 0.5
    # 1. Lower van body + distinct short stepped hood + clean beltline up to z=1.22 (rear cargo body rises to H!)
    van_hood_st = [
        (-hy * 0.99, 0.30, 0.56, 0.92, 0.96, hw * 0.68, hw * 0.78, hw * 0.72),
        (-hy * 0.88, 0.24, 0.60, 1.06, 1.12, hw * 0.90, hw * 0.98, hw * 0.92),
        (-hy * 0.56, 0.24, 0.64, 1.18, 1.24, hw * 0.95, hw * 1.00, hw * 0.94),
        ( hy * 0.92, 0.24, 0.66, 1.20, 1.24, hw * 0.95, hw * 1.00, hw * 0.94),
        ( hy * 0.99, 0.30, 0.66, 1.16, 1.20, hw * 0.82, hw * 0.90, hw * 0.86),
    ]
    _loft_sculpted_car_body(b, "van_lower", van_hood_st, paint, wb=L * 0.31, wr=wr, subsurf=1)
    # 2. Rear full-height cargo box starting cleanly behind cab bulkhead (y = 0.08 .. +hy*0.98) — ZERO cab_glass poke-through!
    van_cargo_st = [
        ( 0.08,      1.14, 1.56, 2.05, H,        hw * 0.96, hw * 0.95, hw * 0.84),
        ( hy * 0.45, 1.14, 1.56, 2.05, H,        hw * 0.98, hw * 0.96, hw * 0.86),
        ( hy * 0.91, 1.14, 1.56, 2.04, H - 0.03, hw * 0.96, hw * 0.94, hw * 0.84),
        ( hy * 0.98, 1.14, 1.54, 1.98, H - 0.10, hw * 0.86, hw * 0.84, hw * 0.76),
    ]
    _loft_sculpted_car_body(b, "van_cargo_hi", van_cargo_st, paint, subsurf=1)
    # 3. Sleek raked panoramic cab glazing + clean flat bulkhead + recessed dashboard/seats + flush A-pillars & roof fairing!
    dash_m = b.pbr_mat("van_dash", "detail_fabric", tint="#3b4758", metallic=0.0, roughness=0.80)
    b.box("van_bulkhead", (0.0, 0.05, 1.72), (W * 0.84, 0.06, 1.04), dash_m, bevel=0.015)
    b.box("van_dash", (0.0, -hy * 0.36, 1.32), (W * 0.72, 0.38, 0.24), dash_m, bevel=0.04)
    for sx in (-0.38, 0.38):
        b.box(f"vseat_b_{sx:+.2f}", (sx, -hy * 0.18, 1.24), (0.44, 0.42, 0.20), dash_m, bevel=0.04)
        b.box(f"vseat_{sx:+.2f}", (sx, -hy * 0.14, 1.52), (0.42, 0.16, 0.56), dash_m, rot=(0.12, 0.0, 0.0), bevel=0.05)
        b.cyl(f"vhr_p_{sx:+.2f}", (sx, -hy * 0.115, 1.84), 0.028, 0.028, 0.16, chrome, segs=8)
        b.box(f"vheadr_{sx:+.2f}", (sx, -hy * 0.11, 1.92), (0.24, 0.12, 0.18), dash_m, bevel=0.04)
    _loft_sculpted_glasshouse(
        b, "cab_glass",
        [
            (-hy * 0.58, 1.16, 1.24, hw * 0.90, hw * 0.86),
            (-hy * 0.40, 1.16, 1.78, hw * 0.95, hw * 0.87),
            (-hy * 0.22, 1.18, H - 0.10, hw * 0.96, hw * 0.84),
            ( 0.01,      1.18, H - 0.10, hw * 0.96, hw * 0.84),
        ],
        glass,
        subsurf=1,
    )
    _loft_sculpted_glasshouse(
        b, "cab_roof",
        [(-hy * 0.25, H - 0.12, H - 0.04, hw * 0.84, hw * 0.78), (-hy * 0.10, H - 0.10, H + 0.01, hw * 0.88, hw * 0.80), (0.08, H - 0.10, H + 0.01, hw * 0.88, hw * 0.80)],
        paint,
        subsurf=1,
    )
    for sx in (-1.0, 1.0):
        b.tube_path(f"vapil_{sx:+.0f}", [(sx * hw * 0.92, -hy * 0.55, 1.21), (sx * hw * 0.89, -hy * 0.39, 1.77), (sx * hw * 0.83, -hy * 0.22, H - 0.11)], 0.042, paint, segs=10)
        b.box(f"vbpil_{sx:+.0f}", (sx * hw * 0.95, 0.01, 1.66), (0.06, 0.14, 0.94), trim, bevel=0.012)
        b.box(f"rubstrip_{sx:+.0f}", (sx * hw * 0.995, 0.12, 0.62), (0.03, L * 0.68, 0.16), trim, bevel=0.008)
    for wx in (-0.32, 0.24):
        b.box(f"vwip_{wx:+.2f}", (wx, -hy * 0.56, 1.25), (0.50, 0.02, 0.016), trim, rot=(0.42, 0.0, 0.12))
    b.box("f_bump", (0.0, -hy * 0.96, 0.42), (W * 0.92, 0.22, 0.28), trim, bevel=0.05)
    b.box("grille", (0.0, -hy * 0.985, 0.74), (W * 0.54, 0.08, 0.26), trim, bevel=0.02)
    for gz in (-0.06, 0.0, 0.06):
        b.box(f"vgsl_{gz:+.2f}", (0.0, -hy * 1.005, 0.74 + gz), (W * 0.48, 0.02, 0.018), chrome, bevel=0.004)
    # Rear double cargo door seam + chrome vertical door handle
    b.box("rear_seam", (0.0, hy * 0.985, 1.38), (0.03, 0.03, 1.62), trim)
    b.box("r_bump", (0.0, hy * 0.98, 0.42), (W * 0.92, 0.20, 0.22), trim, bevel=0.04)
    if is_amb:
        red = b.pbr_mat("amb_red", "detail_painted", tint="#dc2626", roughness=0.28)
        b.box("amb_stripe", (0.0, 0.45, 0.98), (W * 1.01, L * 0.64, 0.16), red, bevel=0.01)
        b.box("cross_h", (0.0, 0.85, 1.66), (W * 1.005, 0.52, 0.14), red, bevel=0.01)
        b.box("cross_v", (0.0, 0.85, 1.66), (W * 1.005, 0.14, 0.52), red, bevel=0.01)
        b.box("lightbar_b", (-0.34, -hy * 0.16, H + 0.08), (0.48, 0.19, 0.12), b.emissive_mat("amb_lbb", "#3b82f6", 4.2), bevel=0.02)
        b.box("lightbar_r", ( 0.34, -hy * 0.16, H + 0.08), (0.48, 0.19, 0.12), b.emissive_mat("amb_lbr", "#ef4444", 4.2), bevel=0.02)
    elif item_id == "van-cold-chain":
        b.box("reefer", (0.0, -hy * 0.12, H + 0.16), (1.28, 0.68, 0.28), b.pbr_mat("reefer", "detail_metal", tint="#94a3b8"), bevel=0.04)
        b.box("reefer_g", (0.0, -hy * 0.26, H + 0.16), (0.92, 0.06, 0.18), trim, bevel=0.01)
        b.box("cool_stripe", (0.0, 0.55, 1.62), (W * 1.005, L * 0.56, 0.16), b.pbr_mat("cblue", "detail_painted", tint="#0ea5e9"), bevel=0.01)
    for sx in (-1.0, 1.0):
        b.box(f"hl_bez_{sx:+.0f}", (sx * hw * 0.68, -hy * 0.94, 0.76), (0.30, 0.12, 0.14), trim, rot=(0.0, 0.0, sx * -0.22), bevel=0.02)
        b.box(f"hl_{sx:+.0f}", (sx * hw * 0.68, -hy * 0.96, 0.76), (0.24, 0.06, 0.09), hl, rot=(0.0, 0.0, sx * -0.22), bevel=0.015)
        b.box(f"tl_{sx:+.0f}", (sx * hw * 0.84, hy * 0.96, 1.15), (0.14, 0.08, 0.42), tl, bevel=0.02)
        b.tube_path(f"marm_{sx:+.0f}", [(sx * hw * 0.94, -hy * 0.44, 1.38), (sx * (hw + 0.10), -hy * 0.46, 1.40)], 0.018, trim, segs=6)
        b.box(f"mir_{sx:+.0f}", (sx * (hw + 0.11), -hy * 0.47, 1.44), (0.08, 0.10, 0.24), trim, bevel=0.02)
        for wy in (-L * 0.31, L * 0.31):
            b.cyl(f"wwell_{sx:+.0f}_{wy:+.1f}", (sx * hw * 0.78, wy, wr + 0.03), wr * 1.12, wr * 1.12, 0.36, trim, segs=22, rot=(0.0, math.pi * 0.5, 0.0))
            b.wheel_assembly(f"wh_{sx:+.0f}_{wy:+.1f}", (sx * hw * 0.90, wy, wr), wr, 0.24, tire, chrome, brake, spokes=5)


def _add_hydraulic_cylinder(
    b: HDSceneBuilder,
    name: str,
    p_base: tuple[float, float, float],
    p_tip: tuple[float, float, float],
    barrel_r: float,
    rod_r: float,
    barrel_mat: bpy.types.Material,
    rod_mat: bpy.types.Material,
    pin_mat: bpy.types.Material,
    *,
    barrel_frac: float = 0.56,
    pin_len: float = 0.26,
    pin_axis: str = "X",
) -> None:
    """Build a 100% physically pinned hydraulic cylinder (clevis eye + barrel + gland collar + chrome rod + tip eye + pins)."""
    vb = Vector(p_base)
    vt = Vector(p_tip)
    span = vt - vb
    length = span.length
    if length < 1e-4:
        return
    u = span / length
    p_gland = vb + u * (length * barrel_frac)
    p_rod_start = vb + u * (length * max(0.25, barrel_frac - 0.08))
    p_collar0 = vb + u * (length * max(0.15, barrel_frac - 0.05))
    p_collar1 = vb + u * (length * min(0.88, barrel_frac + 0.03))
    pin_rot = (0.0, math.pi * 0.5, 0.0) if pin_axis == "X" else (math.pi * 0.5, 0.0, 0.0)

    # Cylinder barrel + end cap + threaded gland collar + overlapping mirror-chrome piston rod
    b.tube_path(f"{name}_brl", [tuple(vb), tuple(p_gland)], barrel_r, barrel_mat, segs=14)
    b.tube_path(f"{name}_gld", [tuple(p_collar0), tuple(p_collar1)], barrel_r * 1.16, pin_mat, segs=14)
    b.tube_path(f"{name}_rod", [tuple(p_rod_start), tuple(vt)], rod_r, rod_mat, segs=12)
    # Clevis eyes & forged transverse steel pivot pins at BOTH ends
    b.cyl(f"{name}_beye", tuple(vb), barrel_r * 1.12, barrel_r * 1.12, barrel_r * 2.1, barrel_mat, segs=14, rot=pin_rot, bevel_caps=0.008)
    b.cyl(f"{name}_teye", tuple(vt), rod_r * 1.45, rod_r * 1.45, barrel_r * 1.8, barrel_mat, segs=14, rot=pin_rot, bevel_caps=0.008)
    if pin_len > 0.0:
        b.cyl(f"{name}_bpin", tuple(vb), rod_r * 0.85, rod_r * 0.85, pin_len, pin_mat, segs=12, rot=pin_rot, bevel_caps=0.006)
        b.cyl(f"{name}_tpin", tuple(vt), rod_r * 0.85, rod_r * 0.85, pin_len, pin_mat, segs=12, rot=pin_rot, bevel_caps=0.006)


def _add_steel_link_bar(
    b: HDSceneBuilder,
    name: str,
    p0: tuple[float, float, float],
    p1: tuple[float, float, float],
    width_x: float,
    height_bar: float,
    mat: bpy.types.Material,
    *,
    bevel: float = 0.012,
) -> None:
    """Build a beveled rectangular forged steel linkage bar spanning exact 3D points p0 -> p1 in the YZ plane."""
    v0 = Vector(p0)
    v1 = Vector(p1)
    mid = (v0 + v1) * 0.5
    dv = v1 - v0
    length = dv.length + height_bar * 0.95
    ang_x = math.atan2(dv.z, dv.y)
    b.box(name, tuple(mid), (width_x, length, height_bar), mat, rot=(ang_x, 0.0, 0.0), bevel=bevel)


def _build_heavy_truck_or_machine(b: HDSceneBuilder, item_id: str) -> None:
    col_map = {
        "dump-truck": "#d97706",
        "mining-dump-truck": "#eab308",
        "truck-container-blue": "#1d4ed8",
        "truck-flatbed": "#334155",
        "truck-box-logistics": "#f1f5f9",
        "truck-tanker-oil": "#cbd5e1",
        "truck-concrete-mixer": "#e2e8f0",
        "truck-tipper-red": "#b91c1c",
        "truck-crane-heavy": "#eab308",
        "truck-timber-carrier": "#475569",
        "fire-engine-ladder": "#dc2626",
        "sweeper-road": "#16a34a",
        "sprinkler-truck": "#0284c7",
        "aerial-bucket-truck": "#f59e0b",
        "forklift-yellow": "#eab308",
        "excavator-yellow": "#eab308",
        "bulldozer-heavy": "#d97706",
        "agv-heavy-port": "#0ea5e9",
        "mine-cart": "#526072",
    }
    paint, trim, chrome, tire, glass, hl, tl, brake = _common_vehicle_mats(b, col_map.get(item_id, "#334155"), metallic=0.30)
    steel = b.pbr_mat("steel", "ph_metal_plate_02_neutral", tint="#64748b", metallic=0.82, roughness=0.34, normal_strength=0.65)
    corrug = b.pbr_mat("corrug", "corrugated_steel", tint="#1d4ed8" if "blue" in item_id else "#d97706")

    if item_id == "mine-cart":
        # Genuine hollow open-top ribbed steel mining ore hopper car + crushed ore mound + bogie chassis + rails!
        ore_m = b.pbr_mat("ore", "detail_rock", tint="#4b423a", metallic=0.0, roughness=0.92, normal_strength=1.4)
        wood = b.pbr_mat("sleeper", "wood_oak", metallic=0.0, roughness=0.84)
        # Short rail ties & twin steel rails underneath
        for ty in (-0.95, -0.32, 0.32, 0.95):
            b.box(f"tie_{ty:+.2f}", (0.0, ty, 0.04), (1.42, 0.16, 0.08), wood, bevel=0.01)
        for sx in (-0.48, 0.48):
            b.box(f"rail_{sx:+.2f}", (sx, 0.0, 0.11), (0.07, 2.45, 0.08), steel, bevel=0.008)
        # Heavy steel channel bogie frame + end buffers & coupler hooks
        b.box("frame", (0.0, 0.0, 0.36), (1.06, 2.15, 0.16), trim, bevel=0.02)
        for sy in (-1.14, 1.14):
            b.cyl(f"buf_{sy:+.2f}", (0.0, sy, 0.36), 0.10, 0.12, 0.16, steel, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
        # Hollow flared open-top steel hopper walls (4 separate angled plates + rolled rim + external vertical ribs!)
        b.box("hop_bot", (0.0, 0.0, 0.48), (1.08, 1.92, 0.08), steel, bevel=0.01)
        for sx in (-1.0, 1.0):
            b.box(f"wall_s_{sx:+.0f}", (sx * 0.62, 0.0, 0.88), (0.06, 2.08, 0.84), steel, rot=(0.0, sx * 0.18, 0.0), bevel=0.01)
            b.box(f"lip_s_{sx:+.0f}", (sx * 0.70, 0.0, 1.29), (0.10, 2.14, 0.07), trim, bevel=0.012)
            for ry in (-0.72, -0.24, 0.24, 0.72):
                b.box(f"rib_{sx:+.0f}_{ry:+.2f}", (sx * 0.66, ry, 0.88), (0.07, 0.06, 0.78), trim, rot=(0.0, sx * 0.18, 0.0), bevel=0.008)
        for sy in (-1.0, 1.0):
            b.box(f"wall_e_{sy:+.0f}", (0.0, sy * 1.00, 0.88), (1.28, 0.06, 0.84), steel, rot=(sy * -0.14, 0.0, 0.0), bevel=0.01)
            b.box(f"lip_e_{sy:+.0f}", (0.0, sy * 1.06, 1.29), (1.42, 0.10, 0.07), trim, bevel=0.012)
        # Crushed dark iron-ore mound seated solidly inside the hopper bed & walls!
        for oy, ox, r_o in ((-0.45, 0.0, 0.52), (0.0, 0.05, 0.56), (0.45, -0.05, 0.50)):
            b.sphere(f"ore_{oy:+.2f}", (ox, oy, 0.88), (0.58, r_o, 0.42), ore_m, segs=14, rings=8)
        # Flanged cast-iron rail wheels with axles
        for wy in (-0.64, 0.64):
            b.cyl(f"axle_{wy:+.2f}", (0.0, wy, 0.29), 0.055, 0.055, 1.06, trim, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
            for sx in (-0.48, 0.48):
                b.cyl(f"rwh_{sx:+.2f}_{wy:+.2f}", (sx, wy, 0.29), 0.18, 0.18, 0.10, steel, segs=20, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.015)
                b.cyl(f"flg_{sx:+.2f}_{wy:+.2f}", (sx * 0.90, wy, 0.29), 0.22, 0.22, 0.025, trim, segs=20, rot=(0.0, math.pi * 0.5, 0.0))
        return

    if item_id == "forklift-yellow":
        # Sculpted counterbalance industrial forklift with rounded counterweight, operator controls, slatted ROPS & dual-stage mast!
        b.box("chassis", (0.0, 0.16, 0.44), (1.14, 1.62, 0.42), paint, bevel=0.05)
        # Rounded curved rear cast-iron counterweight with radiator vent & tow pin
        b.cyl("cwt_arc", (0.0, 0.88, 0.64), 0.56, 0.58, 0.72, trim, segs=20, bevel_caps=0.06)
        b.box("cwt_vent", (0.0, 1.44, 0.64), (0.52, 0.04, 0.36), steel, bevel=0.01)
        b.box("hood_c", (0.0, 0.38, 0.76), (0.96, 0.92, 0.32), paint, bevel=0.05)
        # Operator cockpit: contoured seat, steering column & wheel, hydraulic control levers
        b.box("seat_b", (0.0, 0.32, 1.00), (0.48, 0.42, 0.10), trim, bevel=0.03)
        b.box("seat_bk", (0.0, 0.52, 1.24), (0.46, 0.10, 0.44), trim, rot=(-0.12, 0.0, 0.0), bevel=0.03)
        b.tube_path("steer_col", [(0.0, -0.34, 0.66), (0.0, -0.18, 1.18)], 0.038, trim, segs=8)
        b.cyl("steer_wh", (0.0, -0.16, 1.20), 0.15, 0.15, 0.03, trim, segs=18, rot=(0.55, 0.0, 0.0))
        # Overhead tubular ROPS safety cage with slatted roof guard + amber flashing beacon + work headlights
        for sx in (-0.48, 0.48):
            b.tube_path(f"cage_{sx:+.2f}", [(sx, -0.44, 0.64), (sx, -0.26, 2.04), (sx, 0.82, 2.04), (sx, 0.94, 0.96)], 0.036, trim, segs=8)
            b.box(f"fhl_{sx:+.2f}", (sx * 0.92, -0.34, 1.82), (0.12, 0.09, 0.09), hl, bevel=0.015)
        for ry in (-0.18, 0.08, 0.34, 0.60):
            b.box(f"rslat_{ry:+.2f}", (0.0, ry, 2.05), (0.96, 0.05, 0.03), trim, bevel=0.006)
        b.cyl("beacon", (0.0, 0.60, 2.11), 0.065, 0.075, 0.14, b.emissive_mat("fbcn", "#f59e0b", 3.8), segs=14)
        # Dual-stage I-beam steel mast, chassis pivot brackets, twin tilt cylinders, carriage plate & forged tapered forks!
        for sx in (-0.34, 0.34):
            b.box(f"mast_out_{sx:+.2f}", (sx, -0.78, 1.26), (0.10, 0.14, 2.22), trim, bevel=0.015)
            b.box(f"mast_mnt_{sx:+.2f}", (sx, -0.68, 0.46), (0.12, 0.32, 0.26), trim, bevel=0.015)
            _add_hydraulic_cylinder(
                b, f"tilt_{sx:+.2f}",
                (sx * 0.92, -0.28, 0.58), (sx * 0.92, -0.76, 0.72),
                0.040, 0.025, trim, chrome, steel, barrel_frac=0.55, pin_len=0.12,
            )
            b.box(f"mast_in_{sx:+.2f}", (sx * 0.84, -0.84, 1.32), (0.07, 0.10, 2.10), steel, bevel=0.01)
            b.box(f"fork_v_{sx:+.2f}", (sx * 0.80, -0.96, 0.42), (0.10, 0.06, 0.56), steel, bevel=0.008)
            b.extrude_profile(f"fork_h_{sx:+.2f}", [(-0.02, 0.14), (1.16, 0.14), (1.16, 0.16), (-0.02, 0.20)], 0.10, steel, axis="X", center=(sx * 0.80, -2.08, 0.0), bevel=0.006)
        # Fork carriage apron & backrest guard locking forks firmly onto inner mast!
        b.box("carriage_apron", (0.0, -0.90, 0.50), (0.76, 0.12, 0.36), trim, bevel=0.012)
        for mz in (0.48, 0.72, 1.56, 2.26):
            b.box(f"mbar_{mz:.2f}", (0.0, -0.84, mz), (0.72, 0.06, 0.07), trim, bevel=0.008)
        b.cyl("hyd_mast", (0.0, -0.78, 1.12), 0.048, 0.056, 1.82, chrome, segs=14)
        for sx in (-0.56, 0.56):
            b.wheel_assembly(f"fw_{sx:+.2f}", (sx, -0.46, 0.36), 0.36, 0.24, tire, chrome, brake, spokes=5)
            b.wheel_assembly(f"rw_{sx:+.2f}", (sx * 0.90, 0.72, 0.28), 0.28, 0.18, tire, chrome, brake, spokes=5)
        return

    if item_id in ("excavator-yellow", "bulldozer-heavy"):
        # Authentic heavy-duty tracked undercarriage (beveled track belts, steel grouser shoes,
        # front idlers, rear toothed drive sprockets, bottom track rollers, top carrier rollers & X-frame carbody!)
        dark_steel = b.pbr_mat("dark_steel", "ph_metal_plate_02_neutral", tint="#1f2630", metallic=0.58, roughness=0.44, normal_strength=0.55)
        worn_steel = b.pbr_mat("worn_steel", "ph_metal_plate_02_neutral", tint="#5e6b7c", metallic=0.86, roughness=0.30, normal_strength=0.65)
        haz_y = b.pbr_mat("haz_strip", "hazard_yellow", roughness=0.38)
        work_led = b.emissive_mat("work_led", "#fffbeb", 3.8)
        beacon_amb = b.emissive_mat("beacon_amb", "#f59e0b", 4.2)

        for sx in (-0.98, 0.98):
            # Continuous beveled rubber/steel crawler belt loop
            tprof = [(-1.38, 0.04), (-1.66, 0.16), (-1.72, 0.38), (-1.66, 0.60), (-1.38, 0.72), (1.38, 0.72), (1.66, 0.60), (1.72, 0.38), (1.66, 0.16), (1.38, 0.04)]
            b.extrude_profile(f"track_{sx:+.2f}", tprof, 0.48, tire, axis="X", center=(sx, 0.0, 0.0), bevel=0.03)
            # Ribbed steel grouser track shoes around bottom, top & curved idler/sprocket ends
            for gy in (-1.26, -0.90, -0.54, -0.18, 0.18, 0.54, 0.90, 1.26):
                b.box(f"gr_b_{sx:+.2f}_{gy:+.2f}", (sx, gy, 0.025), (0.53, 0.13, 0.055), dark_steel, bevel=0.008)
                b.box(f"gr_t_{sx:+.2f}_{gy:+.2f}", (sx, gy, 0.735), (0.53, 0.13, 0.055), dark_steel, bevel=0.008)
            for end_s, cy_e in ((-1.0, -1.36), (1.0, 1.36)):
                for deg in (-60.0, -30.0, 0.0, 30.0, 60.0):
                    rad = math.radians(deg)
                    py = cy_e + end_s * math.cos(rad) * 0.35
                    pz = 0.38 + math.sin(rad) * 0.35
                    b.box(f"gr_e_{sx:+.2f}_{end_s:+.0f}_{int(deg)}", (sx, py, pz), (0.53, 0.055, 0.12), dark_steel, rot=(-end_s * rad, 0.0, 0.0), bevel=0.008)
            # Heavy steel track side-frame box + recessed armor guard
            b.box(f"tframe_{sx:+.2f}", (sx, 0.0, 0.39), (0.44, 2.74, 0.32), dark_steel, bevel=0.025)
            b.box(f"tguard_{sx:+.2f}", (sx + (0.21 if sx > 0 else -0.21), 0.0, 0.39), (0.06, 2.25, 0.24), worn_steel, bevel=0.012)
            # Front idler wheel & rear toothed drive sprocket + final-drive motor drum
            b.cyl(f"idler_{sx:+.2f}", (sx, -1.36, 0.38), 0.26, 0.26, 0.50, worn_steel, segs=18, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.02)
            b.cyl(f"sprocket_{sx:+.2f}", (sx, 1.36, 0.38), 0.28, 0.28, 0.50, worn_steel, segs=18, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.02)
            b.cyl(f"fdrive_{sx:+.2f}", (sx * 0.78, 1.36, 0.38), 0.23, 0.25, 0.26, dark_steel, segs=16, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.015)
            # 6 compact lower track rollers + 2 upper carrier rollers with mounting pedestals
            for ty_r in (-0.96, -0.58, -0.19, 0.19, 0.58, 0.96):
                b.cyl(f"lrol_{sx:+.2f}_{ty_r:+.2f}", (sx, ty_r, 0.15), 0.105, 0.105, 0.50, worn_steel, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
            for ty_c in (-0.52, 0.52):
                b.box(f"cped_{sx:+.2f}_{ty_c:+.2f}", (sx, ty_c, 0.55), (0.20, 0.14, 0.18), dark_steel, bevel=0.01)
                b.cyl(f"urol_{sx:+.2f}_{ty_c:+.2f}", (sx, ty_c, 0.63), 0.095, 0.095, 0.48, worn_steel, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
        # Structural X-frame carbody locking both track side-frames solidly together
        b.box("carbody", (0.0, 0.0, 0.54), (1.16, 1.56, 0.34), dark_steel, bevel=0.03)
        for sx in (-1.0, 1.0):
            for sy in (-1.0, 1.0):
                b.tube_path(f"xleg_{sx:+.0f}_{sy:+.0f}", [(0.0, 0.0, 0.48), (sx * 0.98, sy * 0.84, 0.40)], 0.13, dark_steel, segs=8)

        if item_id == "bulldozer-heavy":
            # Heavy crawler bulldozer: solid lower frame, beveled engine hood + front radiator grille + exhaust,
            # ROPS cab, heavy C-frame push arms, hydraulic blade lift & tilt cylinders, curved dozer blade & rear ripper!
            b.box("lower_chassis", (0.0, 0.0, 0.78), (1.42, 2.38, 0.32), dark_steel, bevel=0.03)
            b.box("hood", (0.0, -0.58, 1.32), (1.36, 1.95, 0.96), paint, bevel=0.06)
            b.box("rad_grille", (0.0, -1.56, 1.30), (1.02, 0.08, 0.72), dark_steel, bevel=0.02)
            b.cyl("exhaust_d", (0.42, -0.82, 2.02), 0.065, 0.075, 0.62, dark_steel, segs=12)
            b.box("cab_f", (0.0, 0.68, 1.72), (1.42, 1.25, 1.48), dark_steel, bevel=0.04)
            b.box("cab_g", (0.0, 0.68, 1.96), (1.46, 1.12, 0.78), glass, bevel=0.02)
            b.box("cab_r", (0.0, 0.68, 2.48), (1.52, 1.34, 0.12), paint, bevel=0.03)
            b.cyl("beacon_d", (0.0, 0.96, 2.60), 0.065, 0.075, 0.14, beacon_amb, segs=14)
            bprof = [(-0.24, 0.04), (0.14, 0.18), (0.06, 0.65), (-0.18, 1.18), (-0.30, 1.14), (-0.08, 0.62)]
            b.extrude_profile("blade", bprof, 2.95, paint, axis="X", center=(0.0, -2.28, 0.0), bevel=0.03)
            b.box("blade_edge", (0.0, -2.42, 0.08), (2.98, 0.14, 0.10), worn_steel, bevel=0.01)
            for sx in (-1.04, 1.04):
                b.box(f"trun_{sx:+.2f}", (sx * 1.06, 0.18, 0.42), (0.16, 0.28, 0.24), dark_steel, bevel=0.015)
                b.tube_path(f"arm_{sx:+.2f}", [(sx * 1.04, 0.18, 0.42), (sx * 1.04, -2.26, 0.30)], 0.09, dark_steel, segs=10)
                b.tube_path(f"brace_{sx:+.2f}", [(sx * 1.04, -1.35, 0.36), (sx * 0.62, -2.28, 0.84)], 0.055, dark_steel, segs=8)
                _add_hydraulic_cylinder(
                    b, f"dlift_{sx:+.2f}",
                    (sx * 0.56, -1.48, 1.54), (sx * 0.56, -2.28, 0.90),
                    0.065, 0.042, dark_steel, chrome, worn_steel, barrel_frac=0.56, pin_len=0.18,
                )
            # Rear heavy hydraulic ripper shank assembly welded via twin mounting plates into chassis!
            for rx in (-0.48, 0.48):
                b.box(f"rip_mnt_{rx:+.2f}", (rx, 1.22, 0.80), (0.14, 0.62, 0.34), dark_steel, bevel=0.015)
            b.box("rip_beam", (0.0, 1.48, 0.82), (1.32, 0.32, 0.34), dark_steel, bevel=0.025)
            for rx in (-0.42, 0.42):
                b.extrude_profile(f"rip_{rx:+.2f}", [(0.0, 0.0), (0.34, 0.02), (0.48, -0.58), (0.34, -0.64), (0.16, -0.18)], 0.10, worn_steel, axis="X", center=(rx, 1.46, 0.78), bevel=0.01)
        else:
            # =================================================================================
            # FLAGSHIP AAA ENGINEERING HYDRAULIC EXCAVATOR (CAT 320 / Komatsu PC200 / Sany SY215)
            # 100% physically connected boom, stick, 4-bar H-link/idler linkage, forged pivot pins,
            # ALL 4 pinned hydraulic cylinders (twin boom + stick + bucket), hollow 5-tooth bucket!
            # =================================================================================
            X_B = 0.28  # Boom centerline right beside operator cab

            # 1. Slewing ring bearing, beveled upper turntable deck, machinery house & wraparound counterweight
            b.cyl("slew_ring", (0.0, 0.0, 0.78), 0.76, 0.76, 0.24, dark_steel, segs=24, bevel_caps=0.02)
            b.box("upper_deck", (0.0, 0.20, 0.96), (2.24, 2.52, 0.20), dark_steel, bevel=0.03)
            # Right & rear sculpted machinery house + raised engine hood + louvers + exhaust + handrails
            b.box("house_right", (0.48, 0.38, 1.42), (1.24, 2.16, 0.78), paint, bevel=0.06)
            b.box("house_rear", (0.0, 0.94, 1.42), (2.20, 1.04, 0.78), paint, bevel=0.06)
            b.box("eng_hood", (0.42, 0.62, 1.85), (1.16, 1.38, 0.18), paint, bevel=0.04)
            b.box("eng_louver_t", (0.42, 0.56, 1.94), (0.90, 0.92, 0.04), dark_steel, bevel=0.01)
            b.box("eng_louver_s", (1.10, 0.42, 1.44), (0.05, 1.24, 0.46), dark_steel, bevel=0.012)
            b.cyl("air_filter", (0.84, 0.92, 2.04), 0.11, 0.11, 0.32, dark_steel, segs=14, bevel_caps=0.015)
            b.tube_path("exhaust", [(0.58, 1.12, 1.84), (0.58, 1.12, 2.38), (0.58, 1.24, 2.46)], 0.058, dark_steel, segs=12)
            # Safety handrails along right engine deck (stanchions rooted directly into house_right)
            b.tube_path("hrail_top", [(1.02, -0.54, 1.76), (1.02, -0.54, 2.22), (1.02, 1.22, 2.22), (1.02, 1.22, 1.76)], 0.024, dark_steel, segs=8)
            b.tube_path("hrail_mid", [(1.02, 0.34, 1.76), (1.02, 0.34, 2.22)], 0.022, dark_steel, segs=8)
            # Wraparound curved cast-iron counterweight with safety hazard chevron & rear tail lamps
            cwt_xy = [
                (-1.08, 1.30), (1.08, 1.30), (1.08, 1.56), (0.94, 1.74),
                (0.62, 1.86), (0.0, 1.90), (-0.62, 1.86), (-0.94, 1.74), (-1.08, 1.56),
            ]
            b.extrude_profile("cwt_rear", cwt_xy, 0.88, dark_steel, axis="Z", center=(0.0, 0.0, 1.38), bevel=0.06)
            b.box("cwt_hazard", (0.0, 1.84, 1.12), (1.42, 0.14, 0.16), haz_y, bevel=0.015)
            for rx in (-0.68, 0.68):
                b.box(f"rear_tl_{rx:+.2f}", (rx, 1.82, 1.62), (0.18, 0.10, 0.08), tl, bevel=0.015)

            # 2. Detailed Left-Side ROPS Operator Cab (raked A-pillars, interior seat/joysticks, glazing, mirror, LED work lamps & beacon!)
            b.box("cab_base", (-0.61, -0.26, 1.22), (0.94, 1.40, 0.42), paint, bevel=0.04)
            b.box("cab_step", (-1.10, -0.42, 0.94), (0.18, 0.52, 0.06), worn_steel, bevel=0.01)
            # Operator interior visible through tinted safety glazing
            b.box("op_seat_b", (-0.61, 0.04, 1.50), (0.44, 0.42, 0.12), dark_steel, bevel=0.025)
            b.box("op_seat_bk", (-0.61, 0.24, 1.80), (0.42, 0.12, 0.52), dark_steel, rot=(-0.12, 0.0, 0.0), bevel=0.025)
            for jx in (-0.86, -0.36):
                b.box(f"joy_con_{jx:+.2f}", (jx, -0.06, 1.58), (0.12, 0.36, 0.22), dark_steel, bevel=0.02)
                b.tube_path(f"joy_stk_{jx:+.2f}", [(jx, -0.18, 1.66), (jx, -0.24, 1.84)], 0.018, worn_steel, segs=8)
            for px in (-0.70, -0.52):
                b.tube_path(f"tlev_{px:+.2f}", [(px, -0.52, 1.38), (px, -0.58, 1.76)], 0.016, worn_steel, segs=8)
            # Raked glasshouse core + framed structural ROPS pillars & roof visor
            cab_g_prof = [(-0.90, 1.40), (-0.73, 2.40), (0.38, 2.40), (0.40, 1.40)]
            b.extrude_profile("cab_glass", cab_g_prof, 0.88, glass, axis="X", center=(-0.61, 0.0, 0.0), bevel=0.02)
            for cx in (-1.05, -0.17):
                b.tube_path(f"apil_{cx:+.2f}", [(cx, -0.92, 1.38), (cx, -0.74, 2.42)], 0.038, dark_steel, segs=8)
                b.tube_path(f"bpil_{cx:+.2f}", [(cx, -0.18, 1.38), (cx, -0.18, 2.42)], 0.034, dark_steel, segs=8)
                b.tube_path(f"cpil_{cx:+.2f}", [(cx, 0.40, 1.38), (cx, 0.38, 2.42)], 0.040, dark_steel, segs=8)
                b.tube_path(f"toprail_{cx:+.2f}", [(cx, -0.74, 2.40), (cx, 0.38, 2.40)], 0.034, dark_steel, segs=8)
            b.box("cab_roof", (-0.61, -0.19, 2.45), (1.02, 1.24, 0.12), paint, bevel=0.035)
            b.box("cab_visor", (-0.61, -0.82, 2.43), (0.98, 0.18, 0.07), dark_steel, rot=(0.20, 0.0, 0.0), bevel=0.015)
            for lx in (-0.88, -0.34):
                b.box(f"cab_wl_{lx:+.2f}", (lx, -0.84, 2.44), (0.14, 0.10, 0.09), work_led, bevel=0.015)
            b.cyl("cab_bcn_base", (-0.61, 0.24, 2.53), 0.055, 0.065, 0.08, dark_steel, segs=12)
            b.cyl("cab_bcn", (-0.61, 0.24, 2.61), 0.055, 0.062, 0.12, beacon_amb, segs=14)
            b.tube_path("cab_marm", [(-1.05, -0.80, 2.08), (-1.18, -0.94, 2.08), (-1.18, -0.94, 1.88)], 0.018, dark_steel, segs=6)
            b.box("cab_mir", (-1.18, -0.95, 1.86), (0.09, 0.08, 0.24), dark_steel, bevel=0.015)
            b.tube_path("cab_grab", [(-1.06, -0.24, 1.56), (-1.12, -0.24, 1.58), (-1.12, -0.24, 2.04), (-1.06, -0.24, 2.06)], 0.016, dark_steel, segs=6)

            # 3. Exact Kinematic Pivot Coordinates (Y, Z) for Boom, Stick, 4-Bar Linkage & Bucket
            P_BOOM_FOOT = (-0.52, 1.26)
            P_BCYL_BASE = (-0.86, 1.06)
            P_BCYL_TOP = (-1.18, 2.16)
            P_SCYL_BASE = (-1.36, 2.94)
            P_BOOM_TIP = (-2.62, 2.86)
            P_SCYL_TIP = (-2.38, 3.34)
            P_KCYL_BASE = (-2.86, 3.04)
            P_IDLER_PIVOT = (-3.24, 1.46)
            P_LINK_KNEE = (-3.62, 1.62)
            P_BUCKET_PIN = (-3.38, 1.08)
            P_BUCKET_LINK_PIN = (-3.74, 1.18)

            # Boom-foot pedestal clevis ears & lower boom-cylinder deck ears welded into upper house/deck!
            for sx in (-0.23, 0.23):
                ear_prof = [(-0.78, 0.96), (-0.72, 1.44), (-0.34, 1.46), (0.08, 1.28), (0.08, 0.96)]
                b.extrude_profile(f"bfoot_ear_{sx:+.2f}", ear_prof, 0.09, dark_steel, axis="X", center=(X_B + sx, 0.0, 0.0), bevel=0.015)
                b.box(f"bcyl_ear_{sx:+.2f}", (X_B + sx * 1.12, -0.78, 1.04), (0.14, 0.36, 0.24), dark_steel, bevel=0.015)
            b.cyl("pin_boom_foot", (X_B, P_BOOM_FOOT[0], P_BOOM_FOOT[1]), 0.068, 0.068, 0.62, worn_steel, segs=16, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.01)

            # 4. Authentic Curved Gooseneck Box-Section Steel Boom + Clevis Ears + Hydraulic Piping!
            boom_prof = [
                (-0.60, 1.44), (-1.10, 2.38), (-1.38, 2.86), (-1.70, 3.04), (-2.18, 3.08), (-2.68, 2.98),
                (-2.66, 2.74), (-2.16, 2.74), (-1.72, 2.66), (-1.44, 2.42), (-1.04, 1.76), (-0.42, 1.12),
            ]
            b.extrude_profile("boom_plate", boom_prof, 0.36, paint, axis="X", center=(X_B, 0.0, 0.0), bevel=0.03)
            # Tapered stick-cylinder anchor clevis ears welded smoothly onto gooseneck back of boom
            scyl_ear_prof = [(-1.58, 2.86), (-1.42, 3.04), (-1.28, 3.02), (-1.12, 2.52), (-1.44, 2.66)]
            for sx in (-0.11, 0.11):
                b.extrude_profile(f"scyl_ear_{sx:+.2f}", scyl_ear_prof, 0.06, paint, axis="X", center=(X_B + sx, 0.0, 0.0), bevel=0.01)
            # Boom-tip twin clevis cheek plates straddling the stick + forged boom-to-stick pivot pin
            for sx in (-0.175, 0.175):
                b.box(f"btip_ear_{sx:+.2f}", (X_B + sx, -2.56, 2.86), (0.06, 0.32, 0.28), paint, bevel=0.012)
            b.cyl("pin_boom_stick", (X_B, P_BOOM_TIP[0], P_BOOM_TIP[1]), 0.062, 0.062, 0.50, worn_steel, segs=16, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.01)
            # Transverse boom lift cylinder upper pin + boss passing cleanly through boom web
            b.cyl("pin_bcyl_top", (X_B, P_BCYL_TOP[0], P_BCYL_TOP[1]), 0.056, 0.056, 0.68, worn_steel, segs=14, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.01)
            # Boom hydraulic steel lines & boom work light
            for sx in (-0.19, 0.19):
                b.tube_path(f"bpipe_{sx:+.2f}", [(X_B + sx, -0.68, 1.50), (X_B + sx, -1.36, 2.76), (X_B + sx, -2.18, 2.96)], 0.022, dark_steel, segs=8)
            b.box("boom_wl", (X_B - 0.21, -1.56, 2.78), (0.08, 0.12, 0.10), work_led, bevel=0.012)

            # Twin Boom Lift Hydraulic Cylinders (100% pinned at deck clevis & boom web pin!)
            for sx in (-0.25, 0.25):
                _add_hydraulic_cylinder(
                    b, f"bcyl_{sx:+.2f}",
                    (X_B + sx, P_BCYL_BASE[0], P_BCYL_BASE[1]),
                    (X_B + sx, P_BCYL_TOP[0], P_BCYL_TOP[1]),
                    0.072, 0.044, dark_steel, chrome, worn_steel, barrel_frac=0.58, pin_len=0.20,
                )

            # 5. Tapered Box-Section Stick / Dipper Arm with Upper Rocker Horn & Bucket-Cylinder Gusset!
            stick_prof = [
                (-2.30, 3.40), (-2.48, 3.40), (-2.78, 2.94),
                (-3.48, 1.12), (-3.38, 0.99), (-3.26, 1.06), (-2.50, 2.74),
            ]
            b.extrude_profile("stick_plate", stick_prof, 0.24, paint, axis="X", center=(X_B, 0.0, 0.0), bevel=0.025)
            # Welded bucket-cylinder base clevis bracket on upper front spine of stick
            for sx in (-0.095, 0.095):
                b.box(f"kcyl_ear_{sx:+.2f}", (X_B + sx, -2.78, 2.98), (0.055, 0.34, 0.28), paint, rot=(-0.38, 0.0, 0.0), bevel=0.01)

            # Stick Hydraulic Cylinder (on top of boom gooseneck -> stick upper rocker horn!)
            _add_hydraulic_cylinder(
                b, "scyl",
                (X_B, P_SCYL_BASE[0], P_SCYL_BASE[1]),
                (X_B, P_SCYL_TIP[0], P_SCYL_TIP[1]),
                0.074, 0.045, dark_steel, chrome, worn_steel, barrel_frac=0.56, pin_len=0.36,
            )

            # Bucket Hydraulic Cylinder (front spine of stick -> 4-bar linkage knee pin!)
            _add_hydraulic_cylinder(
                b, "kcyl",
                (X_B, P_KCYL_BASE[0], P_KCYL_BASE[1]),
                (X_B, P_LINK_KNEE[0], P_LINK_KNEE[1]),
                0.064, 0.040, dark_steel, chrome, worn_steel, barrel_frac=0.56, pin_len=0.34,
            )

            # 6. Authentic 4-Bar Excavator Bucket Linkage: Twin Idler/Guide Links + Forged H-Link + Steel Pins!
            for sx in (-0.165, 0.165):
                _add_steel_link_bar(
                    b, f"idler_link_{sx:+.2f}",
                    (X_B + sx, P_IDLER_PIVOT[0], P_IDLER_PIVOT[1]),
                    (X_B + sx, P_LINK_KNEE[0], P_LINK_KNEE[1]),
                    0.055, 0.11, dark_steel, bevel=0.012,
                )
            for sx in (-0.105, 0.105):
                _add_steel_link_bar(
                    b, f"h_link_{sx:+.2f}",
                    (X_B + sx, P_LINK_KNEE[0], P_LINK_KNEE[1]),
                    (X_B + sx, P_BUCKET_LINK_PIN[0], P_BUCKET_LINK_PIN[1]),
                    0.055, 0.11, worn_steel, bevel=0.012,
                )
            # Central H-link crossbar bridge
            b.box(
                "h_link_cross",
                (X_B, (P_LINK_KNEE[0] + P_BUCKET_LINK_PIN[0]) * 0.5, (P_LINK_KNEE[1] + P_BUCKET_LINK_PIN[1]) * 0.5),
                (0.24, 0.10, 0.12),
                worn_steel,
                bevel=0.012,
            )
            # All 4 lower linkage & bucket forged steel pivot pins!
            b.cyl("pin_idler", (X_B, P_IDLER_PIVOT[0], P_IDLER_PIVOT[1]), 0.046, 0.046, 0.44, worn_steel, segs=14, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.008)
            b.cyl("pin_knee", (X_B, P_LINK_KNEE[0], P_LINK_KNEE[1]), 0.048, 0.048, 0.46, worn_steel, segs=14, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.008)
            b.cyl("pin_bkt_main", (X_B, P_BUCKET_PIN[0], P_BUCKET_PIN[1]), 0.052, 0.052, 0.48, worn_steel, segs=14, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.008)
            b.cyl("pin_bkt_link", (X_B, P_BUCKET_LINK_PIN[0], P_BUCKET_LINK_PIN[1]), 0.048, 0.048, 0.48, worn_steel, segs=14, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.008)

            # 7. Sculpted Hollow Heavy-Duty Curved Digging Bucket + Mounting Ears + Side Cheeks + Wear Ribs + 5 Forged Teeth!
            bkt_ear_prof = [(-3.84, 1.24), (-3.64, 1.28), (-3.28, 1.18), (-3.26, 0.94), (-3.86, 0.94)]
            for sx in (-0.175, 0.175):
                b.extrude_profile(f"bkt_ear_{sx:+.2f}", bkt_ear_prof, 0.06, dark_steel, axis="X", center=(X_B + sx, 0.0, 0.0), bevel=0.01)
            b.box("bkt_hanger", (X_B, -3.56, 0.96), (0.88, 0.58, 0.10), dark_steel, bevel=0.015)

            buck_shell = [
                (-3.26, 1.00), (-3.82, 1.02), (-4.04, 0.78), (-4.06, 0.46),
                (-3.82, 0.22), (-3.46, 0.20), (-2.98, 0.36),
                (-3.02, 0.45), (-3.46, 0.30), (-3.76, 0.32),
                (-3.95, 0.50), (-3.93, 0.76), (-3.76, 0.92), (-3.28, 0.92),
            ]
            b.extrude_profile("bucket_shell", buck_shell, 0.88, dark_steel, axis="X", center=(X_B, 0.0, 0.0), bevel=0.014)
            cheek_prof = [
                (-3.28, 0.98), (-3.80, 1.00), (-4.02, 0.76), (-4.04, 0.46),
                (-3.80, 0.24), (-3.46, 0.22), (-3.00, 0.38), (-3.14, 0.64),
            ]
            for sx in (-0.41, 0.41):
                b.extrude_profile(f"bkt_cheek_{sx:+.2f}", cheek_prof, 0.06, dark_steel, axis="X", center=(X_B + sx, 0.0, 0.0), bevel=0.01)
            # External curved wear strips along back belly of bucket
            wear_prof = [(-3.86, 1.00), (-4.08, 0.78), (-4.10, 0.44), (-3.84, 0.19), (-3.44, 0.18), (-3.44, 0.25), (-3.80, 0.26), (-4.02, 0.47), (-4.00, 0.76), (-3.80, 0.96)]
            for sx in (-0.28, 0.0, 0.28):
                b.extrude_profile(f"bkt_rib_{sx:+.2f}", wear_prof, 0.08, worn_steel, axis="X", center=(X_B + sx, 0.0, 0.0), bevel=0.008)
            # Hardened beveled cutting edge + 5 forged tapered digging teeth bolted solidly into cutting lip!
            b.box("bkt_cut_edge", (X_B, -3.04, 0.39), (0.90, 0.16, 0.07), worn_steel, rot=(0.32, 0.0, 0.0), bevel=0.01)
            tooth_prof = [(-3.10, 0.34), (-2.78, 0.44), (-2.78, 0.48), (-3.08, 0.46)]
            for ti in range(5):
                tx = X_B - 0.34 + ti * 0.17
                b.extrude_profile(f"tooth_{ti}", tooth_prof, 0.08, worn_steel, axis="X", center=(tx, 0.0, 0.0), bevel=0.008)
        return

    # Heavy commercial & specialized trucks (high-detail cab-over chassis + bespoke rear superstructure!)
    is_mining = item_id == "mining-dump-truck"
    is_agv = item_id == "agv-heavy-port"
    L = 7.4 if item_id in ("truck-container-blue", "fire-engine-ladder", "truck-flatbed") else (6.9 if not is_agv else 5.8)
    W = 3.1 if is_mining else 2.42
    wr = 0.74 if is_mining else 0.48
    hy = L * 0.5

    b.box("frame", (0.0, 0.2, wr + 0.16), (W * 0.72, L * 0.92, 0.28), trim, bevel=0.02)
    if is_agv:
        # Authentic Automated Port Container AGV: low chamfered industrial chassis, dual corner LiDAR towers,
        # hazard safety bumpers, battery swap bays, twist-lock corner guide cones & detailed corrugated ISO container!
        haz_y = b.pbr_mat("agv_haz", "hazard_yellow", roughness=0.40)
        amb_led = b.emissive_mat("agv_led", "#f59e0b", 3.8)
        b.box("agv_deck", (0.0, 0.0, wr + 0.36), (W * 0.98, L * 0.94, 0.36), paint, bevel=0.06)
        b.box("deck_top", (0.0, 0.0, wr + 0.56), (W * 0.92, L * 0.88, 0.06), steel, bevel=0.015)
        for sy in (-hy + 0.12, hy - 0.12):
            b.box(f"bumper_{sy:+.2f}", (0.0, sy, wr + 0.24), (W * 0.94, 0.22, 0.26), haz_y, bevel=0.04)
            b.box(f"ledbar_{sy:+.2f}", (0.0, sy + (-0.06 if sy < 0 else 0.06), wr + 0.36), (W * 0.58, 0.10, 0.07), amb_led, bevel=0.01)
            for sx in (-W * 0.40, W * 0.40):
                b.cyl(f"lidar_{sx:+.2f}_{sy:+.2f}", (sx, sy * 0.92, wr + 0.66), 0.10, 0.12, 0.26, trim, segs=14)
        # Side battery module doors & wheel mudguards
        for sx in (-W * 0.49, W * 0.49):
            b.box(f"bat_{sx:+.2f}", (sx, 0.0, wr + 0.18), (0.08, 1.55, 0.42), trim, bevel=0.02)
        # 4 steel twist-lock guide cones + detailed ISO shipping container with corner castings & locking rods!
        for sx in (-W * 0.44, W * 0.44):
            for sy in (-L * 0.36, L * 0.36):
                b.cyl(f"tlock_{sx:+.2f}_{sy:+.2f}", (sx, sy, wr + 0.62), 0.06, 0.12, 0.14, haz_y, segs=8)
                b.box(f"cpost_{sx:+.2f}_{sy:+.2f}", (sx, sy, wr + 1.52), (0.14, 0.14, 1.76), trim, bevel=0.015)
        b.box("container", (0.0, 0.0, wr + 1.52), (W * 0.90, L * 0.74, 1.74), corrug, bevel=0.03)
        for sx in (-0.36, -0.14, 0.14, 0.36):
            b.cyl(f"lbar_{sx:+.2f}", (sx, L * 0.375, wr + 1.52), 0.022, 0.022, 1.56, chrome, segs=8)
    else:
        # Detailed sculpted cab-over cabin with sun visor, wipers, framed windshield, recessed grille, bumper & side steps!
        is_crew_cab = item_id == "fire-engine-ladder"
        cab_len = 2.45 if is_crew_cab else 1.98
        cab_y = -hy + cab_len * 0.5 + 0.08
        cab_h = 2.74 if not is_mining else 3.10
        cab_x = 0.0 if not is_mining else -W * 0.16
        cab_w = W * (0.94 if not is_mining else 0.62)
        hl_c = cab_len * 0.5
        cab_prof = [(-hl_c, wr + 0.18), (-hl_c + 0.08, cab_h - 0.18), (-hl_c + 0.36, cab_h), (hl_c - 0.10, cab_h), (hl_c, wr + 0.18)]
        b.extrude_profile("cab", cab_prof, cab_w, paint, axis="X", center=(cab_x, cab_y, 0.0), bevel=0.065)
        b.box("windshield", (cab_x, cab_y - hl_c + 0.04, cab_h - 0.54), (cab_w * 0.90, 0.14, 0.78), glass, bevel=0.02)
        b.box("sun_visor", (cab_x, cab_y - hl_c - 0.02, cab_h - 0.12), (cab_w * 0.92, 0.24, 0.10), trim, rot=(0.24, 0.0, 0.0), bevel=0.015)
        b.box("side_glass", (cab_x, cab_y - 0.10, cab_h - 0.54), (cab_w * 1.025, cab_len * 0.68, 0.72), glass, bevel=0.015)
        b.box("grille_f", (cab_x, cab_y - hl_c - 0.02, wr + 0.88), (cab_w * 0.76, 0.10, 0.58), trim, bevel=0.02)
        for gz in (-0.16, 0.0, 0.16):
            b.box(f"cgsl_{gz:+.2f}", (cab_x, cab_y - hl_c - 0.07, wr + 0.88 + gz), (cab_w * 0.68, 0.025, 0.03), chrome, bevel=0.005)
        b.box("bumper_f", (0.0, -hy + 0.02, wr + 0.32), (W * 1.00, 0.26, 0.34), trim, bevel=0.045)
        for sx in (-1.0, 1.0):
            b.box(f"hl_{sx:+.0f}", (sx * W * 0.36, -hy - 0.02, wr + 0.34), (0.30, 0.08, 0.14), hl, bevel=0.02)
            b.tube_path(f"marm_{sx:+.0f}", [(cab_x + sx * cab_w * 0.48, cab_y - hl_c + 0.24, cab_h - 0.26), (cab_x + sx * cab_w * 0.62, cab_y - hl_c + 0.14, cab_h - 0.28), (cab_x + sx * cab_w * 0.62, cab_y - hl_c + 0.14, cab_h - 0.78), (cab_x + sx * cab_w * 0.48, cab_y - hl_c + 0.24, cab_h - 0.80)], 0.022, trim, segs=6)
            b.box(f"mir_{sx:+.0f}", (cab_x + sx * cab_w * 0.62, cab_y - hl_c + 0.12, cab_h - 0.54), (0.10, 0.12, 0.42), trim, bevel=0.02)
            b.box(f"step_{sx:+.0f}", (cab_x + sx * cab_w * 0.48, cab_y - 0.18, wr + 0.12), (0.14, 0.42, 0.08), chrome, bevel=0.01)
        b.cyl("fuel_tank", (-W * 0.38, -0.35, wr + 0.18), 0.24, 0.24, 1.15, chrome, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))

        # Bespoke rear superstructure by truck type (100% distinct geometry per truck!)
        if item_id == "truck-tanker-oil":
            # Elliptical polished aluminum hazmat fuel tanker + saddle cradles + top catwalk guardrail + 4 vapor domes + valve box!
            b.cyl("tank_body", (0.0, 1.05, wr + 1.24), W * 0.44, W * 0.44, L * 0.64, chrome, segs=28, rot=(math.pi * 0.5, 0.0, 0.0), bevel_caps=0.10)
            for sy in (-0.35, 1.05, 2.45):
                b.box(f"tsaddle_{sy:+.2f}", (0.0, sy, wr + 0.42), (W * 0.74, 0.22, 0.46), trim, bevel=0.02)
            for my in (-0.45, 0.55, 1.55, 2.45):
                b.cyl(f"dome_{my:+.2f}", (0.0, my, wr + 1.24 + W * 0.46), 0.22, 0.24, 0.16, trim, segs=14)
            for sx in (-0.44, 0.44):
                b.box(f"cwalk_{sx:+.2f}", (sx, 1.05, wr + 1.24 + W * 0.44), (0.06, L * 0.58, 0.16), steel, bevel=0.01)
            b.box("valve_box", (W * 0.44, 0.95, wr + 0.34), (0.28, 1.25, 0.44), trim, bevel=0.02)
            b.box("haz_pl", (0.0, 1.05 + L * 0.32 + 0.02, wr + 1.24), (0.64, 0.08, 0.64), b.pbr_mat("haz_o", "hazard_red"), rot=(0.0, 0.785, 0.0))
        elif item_id == "sprinkler-truck":
            # Municipal water sprinkler truck: blue-white tank + saddle cradles + rear spray platform + swivel water cannon + bracketed side hoses!
            b.cyl("tank_body", (0.0, 0.85, wr + 1.18), W * 0.42, W * 0.42, L * 0.56, paint, segs=26, rot=(math.pi * 0.5, 0.0, 0.0), bevel_caps=0.08)
            for sy in (-0.30, 0.85, 2.00):
                b.box(f"ssaddle_{sy:+.2f}", (0.0, sy, wr + 0.42), (W * 0.74, 0.22, 0.46), trim, bevel=0.02)
            b.box("rear_plat", (0.0, hy - 0.36, wr + 0.46), (W * 0.92, 0.78, 0.12), steel, bevel=0.02)
            b.cyl("cannon_p", (0.0, hy - 0.36, wr + 0.96), 0.06, 0.08, 0.88, chrome, segs=12)
            b.sphere("cannon_swiv", (0.0, hy - 0.36, wr + 1.40), (0.09, 0.09, 0.09), trim, segs=12, rings=8)
            b.cyl("cannon_n", (0.0, hy - 0.08, wr + 1.48), 0.04, 0.06, 0.65, chrome, segs=12, rot=(1.32, 0.0, 0.0))
            for sx in (-W * 0.44, W * 0.44):
                b.cyl(f"hose_{sx:+.2f}", (sx, 0.85, wr + 0.74), 0.07, 0.07, L * 0.54, trim, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
                for hy_b in (-0.15, 1.85):
                    b.box(f"hbrk_{sx:+.2f}_{hy_b:+.2f}", (sx * 0.82, hy_b, wr + 0.74), (0.34, 0.08, 0.10), steel, bevel=0.01)
        elif item_id == "truck-concrete-mixer":
            # Full sub-frame + front hydraulic drive pedestal + rear A-frame drum cradle + mixing drum + hopper + pivoted discharge chute!
            b.box("mixer_subframe", (0.0, 1.10, wr + 0.36), (W * 0.76, L * 0.64, 0.16), trim, bevel=0.02)
            b.box("drum_ped_f", (0.0, -0.58, wr + 0.92), (0.76, 0.52, 1.12), trim, bevel=0.03)
            b.cyl("water_tank", (0.0, -0.68, wr + 1.66), 0.28, 0.28, 1.18, steel, segs=16, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.03)
            for sx in (-0.54, 0.54):
                b.tube_path(f"cradle_r_{sx:+.2f}", [(sx, hy - 0.62, wr + 0.36), (sx * 0.72, hy - 0.55, wr + 2.32)], 0.075, trim, segs=8)
                b.tube_path(f"cradle_b_{sx:+.2f}", [(sx, hy - 1.25, wr + 0.36), (sx * 0.72, hy - 0.55, wr + 1.68)], 0.065, trim, segs=8)
            b.box("cradle_cross", (0.0, hy - 0.55, wr + 1.56), (1.16, 0.24, 0.22), trim, bevel=0.02)
            b.box("cradle_top", (0.0, hy - 0.45, wr + 2.26), (0.96, 0.38, 0.14), trim, bevel=0.02)
            drum_prof = [(0.42, 0.0), (0.98, 1.05), (1.05, 2.25), (0.64, 3.65), (0.48, 4.05)]
            b.lathe("mixer_drum", drum_prof, (0.0, -0.55, wr + 1.38), paint, segs=24, rot=(-1.32, 0.0, 0.0))
            b.box("chute_piv", (0.0, hy - 0.48, wr + 1.24), (0.38, 0.32, 0.86), trim, bevel=0.02)
            b.box("chute", (0.0, hy - 0.10, wr + 0.94), (0.44, 0.95, 0.26), trim, rot=(0.45, 0.0, 0.0), bevel=0.02)
            b.box("hopper_top", (0.0, hy - 0.38, wr + 2.35), (0.72, 0.62, 0.42), trim, bevel=0.03)
        elif item_id in ("dump-truck", "truck-tipper-red", "mining-dump-truck"):
            bprof = [(-2.0, wr + 0.32), (2.2, wr + 0.32), (2.45, wr + 1.55), (-1.95, wr + 1.68), (-2.65, wr + 2.15), (-2.65, wr + 1.98), (-2.0, wr + 1.58)]
            b.extrude_profile("dump_bed", bprof, W * 0.96, paint if is_mining else steel, axis="X", center=(0.0, 0.95, 0.0), bevel=0.04)
            # External structural bed stiffener ribs + front hydraulic lift ram on ALL dump trucks (NOT plain smooth slab!)
            for ry in (-0.55, 0.15, 0.85, 1.55, 2.25):
                for sx in (-W * 0.49, W * 0.49):
                    b.box(f"brib_{sx:+.2f}_{ry:+.2f}", (sx, ry, wr + 0.98), (0.08, 0.10, 1.24), trim, bevel=0.01)
            b.cyl("hoist_ram", (0.0, -0.95, wr + 1.05), 0.11, 0.13, 1.35, chrome, segs=14)
            if is_mining:
                # Giant off-highway CAT-style front deck catwalk, safety handrails, diagonal access ladder & wide radiator grille!
                b.box("deck_plat", (0.0, -hy + 0.55, wr + 1.22), (W * 0.98, 1.25, 0.16), trim, bevel=0.02)
                b.box("rad_wall", (W * 0.31, -hy + 0.46, wr + 1.65), (W * 0.32, 0.92, 0.88), paint, bevel=0.04)
                b.box("rad_mesh", (W * 0.31, -hy - 0.01, wr + 1.62), (W * 0.26, 0.06, 0.68), trim, bevel=0.01)
                b.tube_path("handrail_f", [(-W * 0.46, -hy - 0.04, wr + 1.28), (-W * 0.46, -hy - 0.04, wr + 2.18), (W * 0.46, -hy - 0.04, wr + 2.18), (W * 0.46, -hy - 0.04, wr + 1.28)], 0.032, paint, segs=8)
                b.tube_path("stair_l", [(-W * 0.44, -hy - 0.08, wr + 0.18), (W * 0.12, -hy - 0.08, wr + 1.24)], 0.035, chrome, segs=8)
                # Cantilevered ROPS canopy guard rising CLEANLY ABOVE cab roof (cab_h=3.10) & rooted into dump_bed front headboard!
                b.box("canopy_guard", (0.0, cab_y + 0.35, cab_h + 0.14), (W * 0.96, 2.65, 0.16), paint, bevel=0.03)
                for sx in (-W * 0.36, W * 0.36):
                    b.box(f"can_gus_{sx:+.2f}", (sx, -1.18, (wr + 1.98 + cab_h + 0.14) * 0.5), (0.14, 0.58, (cab_h + 0.14) - (wr + 1.72)), paint, bevel=0.02)
            elif item_id == "truck-tipper-red":
                b.cyl("snorkel", (W * 0.46, cab_y + 0.96, cab_h - 0.22), 0.07, 0.08, 1.15, trim, segs=12)
        elif item_id == "fire-engine-ladder":
            # Flagship Aerial Ladder Fire Engine: ribbed chrome roll-up equipment shutters, hose reels,
            # red/blue roof lightbars, telescopic outriggers, elevation cylinders & open-lattice steel aerial ladder!
            b.box("equip_body", (0.0, 1.35, wr + 0.92), (W * 0.96, L * 0.56, 1.22), paint, bevel=0.04)
            b.box("lightbar_r", (-0.42, cab_y - 0.55, cab_h + 0.055), (0.68, 0.22, 0.14), b.emissive_mat("flb_r", "#ef4444", 4.5), bevel=0.02)
            b.box("lightbar_b", (0.42, cab_y - 0.55, cab_h + 0.055), (0.68, 0.22, 0.14), b.emissive_mat("flb_b", "#3b82f6", 4.5), bevel=0.02)
            # Flush livery stripes split cleanly between cab and rear body (ZERO mid-air plank across chassis gap!)
            b.box("stripe_w_cab", (cab_x, cab_y, wr + 0.92), (cab_w * 1.015, cab_len * 0.94, 0.14), b.pbr_mat("fw", "detail_painted", tint="#f8fafc"), bevel=0.01)
            b.box("stripe_w_body", (0.0, 1.35, wr + 0.92), (W * 0.985, L * 0.55, 0.14), b.pbr_mat("fw", "detail_painted", tint="#f8fafc"), bevel=0.01)
            for sx in (-W * 0.49, W * 0.49):
                for sy in (0.15, 1.35, 2.55):
                    b.box(f"shut_{sx:+.2f}_{sy:+.2f}", (sx, sy, wr + 0.90), (0.04, 0.96, 0.94), chrome, bevel=0.01)
                for oy in (-0.35, 2.85):
                    b.box(f"outr_{sx:+.2f}_{oy:+.2f}", (sx * 0.96, oy, wr + 0.16), (0.62, 0.22, 0.22), trim, bevel=0.015)
            # Rear turntable + twin elevation hydraulic rams + open-lattice steel aerial extension ladder!
            b.cyl("turntable", (0.0, 2.05, wr + 1.66), 0.56, 0.62, 0.34, trim, segs=20)
            p_base = (0.0, 2.05, wr + 1.88)
            p_tip = (0.0, -2.55, wr + 4.35)
            for sx in (-0.34, 0.34):
                b.tube_path(f"lbot_{sx:+.2f}", [(sx, p_base[1], p_base[2]), (sx, p_tip[1], p_tip[2])], 0.055, chrome, segs=8)
                b.tube_path(f"ltop_{sx:+.2f}", [(sx, p_base[1], p_base[2] + 0.42), (sx, p_tip[1], p_tip[2] + 0.36)], 0.042, chrome, segs=8)
                _add_hydraulic_cylinder(
                    b, f"lram_{sx:+.2f}",
                    (sx, p_base[1] - 0.36, wr + 1.66),
                    (sx, p_base[1] + (p_tip[1] - p_base[1]) * 0.36, p_base[2] + (p_tip[2] - p_base[2]) * 0.36),
                    0.052, 0.032, trim, chrome, steel, barrel_frac=0.55, pin_len=0.14,
                )
            for ri in range(11):
                t = ri / 10.0
                ly = p_base[1] + (p_tip[1] - p_base[1]) * t
                lz = p_base[2] + (p_tip[2] - p_base[2]) * t
                b.cyl(f"rung_{ri}", (0.0, ly, lz + 0.04), 0.022, 0.022, 0.68, chrome, segs=8, rot=(0.0, math.pi * 0.5, 0.0))
                for sx in (-0.34, 0.34):
                    b.cyl(f"post_{ri}_{sx:+.2f}", (sx, ly, lz + 0.20), 0.020, 0.020, 0.38, chrome, segs=6)
            # Top open-top rescue platform cage (floor + 4 corner stanchions + safety handrails + water monitor nozzle!)
            bkt_w = b.pbr_mat("fbkt", "detail_painted", tint="#f8fafc")
            b_cy, b_cz = p_tip[1] - 0.32, p_tip[2] + 0.02
            b.box("basket_fl", (0.0, b_cy, b_cz), (1.06, 0.76, 0.12), bkt_w, bevel=0.02)
            for bx in (-0.49, 0.49):
                b.box(f"bkt_sw_{bx:+.2f}", (bx, b_cy, b_cz + 0.30), (0.06, 0.72, 0.56), bkt_w, bevel=0.015)
                for by in (-0.34, 0.34):
                    b.cyl(f"bkt_p_{bx:+.2f}_{by:+.2f}", (bx, b_cy + by, b_cz + 0.42), 0.024, 0.024, 0.78, chrome, segs=8)
            for by in (-0.34, 0.34):
                b.box(f"bkt_ew_{by:+.2f}", (0.0, b_cy + by, b_cz + 0.30), (1.02, 0.06, 0.56), bkt_w, bevel=0.015)
            b.tube_path(
                "bkt_rail",
                [(-0.49, b_cy - 0.34, b_cz + 0.78), (0.49, b_cy - 0.34, b_cz + 0.78), (0.49, b_cy + 0.34, b_cz + 0.78), (-0.49, b_cy + 0.34, b_cz + 0.78), (-0.49, b_cy - 0.34, b_cz + 0.78)],
                0.026, chrome, segs=8,
            )
            b.cyl("monitor", (0.0, b_cy - 0.42, b_cz + 0.64), 0.05, 0.07, 0.44, paint, segs=12, rot=(1.35, 0.0, 0.0))
        elif item_id in ("truck-crane-heavy", "aerial-bucket-truck"):
            b.box("equip_deck", (0.0, 1.05, wr + 0.82), (W * 0.94, L * 0.62, 0.95), paint, bevel=0.04)
            for sx in (-W * 0.49, W * 0.49):
                for oy in (-0.30, 2.55):
                    b.box(f"coutr_{sx:+.2f}_{oy:+.2f}", (sx * 0.96, oy, wr + 0.24), (0.58, 0.24, 0.24), trim, bevel=0.015)
            b.cyl("turret", (0.0, 1.05, wr + 1.48), 0.52, 0.58, 0.44, trim, segs=18)
            if item_id == "aerial-bucket-truck":
                # Articulated knuckle boom + hydraulic lift cylinder + open-top fiberglass insulated man-basket!
                b.box("turret_ears", (0.0, 1.05, wr + 1.82), (0.42, 0.48, 0.38), paint, bevel=0.02)
                b.tube_path("boom_lo", [(0.0, 1.05, wr + 1.88), (0.0, 2.35, wr + 3.05)], [0.20, 0.16], paint, segs=8)
                b.tube_path("boom_hi", [(0.0, 2.35, wr + 3.05), (0.0, -0.85, wr + 4.35)], [0.16, 0.12], paint, segs=8)
                b.cyl("knuckle_pin", (0.0, 2.35, wr + 3.05), 0.10, 0.10, 0.40, steel, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
                _add_hydraulic_cylinder(
                    b, "boom_lift",
                    (0.0, 1.28, wr + 1.62), (0.0, 1.88, wr + 2.62),
                    0.068, 0.042, trim, chrome, steel, barrel_frac=0.56, pin_len=0.28,
                )
                b.box("bkt_arm", (0.0, -0.92, wr + 4.35), (0.34, 0.32, 0.26), trim, bevel=0.02)
                bkt_m = b.pbr_mat("bkt", "detail_painted", tint="#f8fafc")
                b.box("bkt_fl", (0.0, -1.05, wr + 4.02), (0.96, 0.74, 0.10), bkt_m, bevel=0.02)
                for bx in (-0.44, 0.44):
                    b.box(f"bkt_sw_{bx:+.2f}", (bx, -1.05, wr + 4.42), (0.08, 0.72, 0.78), bkt_m, bevel=0.015)
                for by in (-0.33, 0.33):
                    b.box(f"bkt_ew_{by:+.2f}", (0.0, -1.05 + by, wr + 4.42), (0.94, 0.08, 0.78), bkt_m, bevel=0.015)
                b.tube_path(
                    "bkt_rim",
                    [(-0.44, -1.38, wr + 4.82), (0.44, -1.38, wr + 4.82), (0.44, -0.72, wr + 4.82), (-0.44, -0.72, wr + 4.82), (-0.44, -1.38, wr + 4.82)],
                    0.028, trim, segs=8,
                )
            else:
                # Heavy 2-Stage Telescopic Mobile Truck Crane: slewing operator cabin, twin luffing cylinders,
                # long telescopic box boom extending CLEANLY PAST cab nose (y=-3.85, z=wr+4.55) + sheave head + hanging hook block!
                b.box("crane_house", (0.0, 1.38, wr + 2.02), (1.36, 1.56, 0.96), paint, bevel=0.04)
                b.box("crane_cwt", (0.0, 2.28, wr + 2.02), (1.42, 0.44, 0.86), trim, bevel=0.03)
                b.box("crane_cab_g", (-0.64, 0.92, wr + 2.12), (0.34, 0.82, 0.62), glass, bevel=0.02)
                b.tube_path("boom_s1", [(0.0, 1.55, wr + 2.18), (0.0, -1.45, wr + 3.60)], [0.28, 0.24], paint, segs=8)
                b.tube_path("boom_s2", [(0.0, -1.25, wr + 3.50), (0.0, -3.85, wr + 4.72)], [0.20, 0.16], steel, segs=8)
                for sx in (-0.24, 0.24):
                    _add_hydraulic_cylinder(
                        b, f"boom_lift_{sx:+.2f}",
                        (sx, 0.86, wr + 1.66), (sx, -0.18, wr + 2.98),
                        0.072, 0.046, trim, chrome, steel, barrel_frac=0.56, pin_len=0.20,
                    )
                b.box("boom_head", (0.0, -3.90, wr + 4.74), (0.36, 0.40, 0.34), paint, bevel=0.02)
                b.cyl("sheave", (0.0, -3.92, wr + 4.72), 0.18, 0.18, 0.22, trim, segs=16, rot=(0.0, math.pi * 0.5, 0.0))
                b.cyl("hook_line", (0.0, -3.92, wr + 3.52), 0.026, 0.026, 2.38, steel, segs=8)
                b.box("hook_blk", (0.0, -3.92, wr + 2.28), (0.28, 0.22, 0.34), b.pbr_mat("chaz", "hazard_yellow"), bevel=0.02)
                b.tube_path("hook_j", [(0.0, -3.92, wr + 2.14), (0.0, -3.92, wr + 1.94), (0.0, -4.04, wr + 1.84), (0.0, -4.12, wr + 1.94)], 0.036, trim, segs=8)
        elif item_id == "truck-flatbed":
            # Heavy flatbed truck with planked timber bed, tall steel headache rack behind cab & side stake posts!
            wood = b.pbr_mat("deck_w", "wood_oak", metallic=0.0, roughness=0.78)
            b.box("flatbed_f", (0.0, 1.15, wr + 0.38), (W * 0.98, L * 0.66, 0.18), steel, bevel=0.02)
            b.box("flatbed_w", (0.0, 1.15, wr + 0.50), (W * 0.90, L * 0.64, 0.06), wood, bevel=0.01)
            b.box("headache", (0.0, -1.18, wr + 1.32), (W * 0.94, 0.12, 1.58), trim, bevel=0.02)
            for sx in (-W * 0.47, W * 0.47):
                for sy in (-0.65, 0.55, 1.75, 2.95):
                    b.box(f"stake_{sx:+.2f}_{sy:+.2f}", (sx, sy, wr + 0.72), (0.08, 0.08, 0.52), steel, bevel=0.01)
        elif item_id == "truck-timber-carrier":
            b.box("flatbed", (0.0, 1.0, wr + 0.42), (W * 0.96, L * 0.66, 0.20), steel, bevel=0.02)
            for by in (-0.35, 1.0, 2.35):
                b.box(f"lbol_{by:+.2f}", (0.0, by, wr + 0.54), (W * 0.96, 0.14, 0.12), trim, bevel=0.01)
                for sx in (-W * 0.46, W * 0.46):
                    b.box(f"lstk_{by:+.2f}_{sx:+.2f}", (sx, by, wr + 1.06), (0.09, 0.10, 1.08), trim, bevel=0.01)
            wood = b.pbr_mat("log", "bark_oak", metallic=0.0, roughness=0.86)
            for lx in (-0.55, 0.0, 0.55):
                b.cyl(f"log_{lx:+.1f}", (lx, 1.0, wr + 0.74), 0.24, 0.24, L * 0.60, wood, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
            for lx in (-0.28, 0.28):
                b.cyl(f"log2_{lx:+.2f}", (lx, 1.0, wr + 1.11), 0.22, 0.22, L * 0.58, wood, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
        elif item_id == "sweeper-road":
            # Authentic Municipal Road Sweeper Truck: sloped stainless/green debris hopper, auxiliary blower engine cowling,
            # flexible suction trunk, 4 articulated rotary gutter brooms, amber beacon bar & rear spray bar!
            b.box("aux_eng", (0.0, -0.68, wr + 0.96), (W * 0.88, 1.05, 1.18), steel, bevel=0.04)
            b.box("aux_louver", (0.0, -0.68, wr + 1.04), (W * 0.91, 0.72, 0.56), trim, bevel=0.015)
            h_prof = [(-1.35, wr + 0.36), (1.75, wr + 0.36), (1.88, wr + 1.72), (-1.15, wr + 1.88), (-1.45, wr + 1.42)]
            b.extrude_profile("hopper", h_prof, W * 0.92, paint, axis="X", center=(0.0, 1.35, 0.0), bevel=0.05)
            b.box("sw_stripe", (0.0, 1.35, wr + 1.06), (W * 0.95, 2.85, 0.18), b.pbr_mat("sw_w", "detail_painted", tint="#f8fafc"), bevel=0.01)
            b.box("beacon_b", (0.0, cab_y - 0.25, cab_h + 0.05), (1.15, 0.20, 0.12), b.emissive_mat("sw_amb", "#f59e0b", 4.0), bevel=0.02)
            b.box("rear_arrow", (0.0, 3.22, wr + 1.48), (W * 0.68, 0.10, 0.28), b.emissive_mat("sw_arr", "#fbbf24", 3.2), bevel=0.01)
            for sx in (-W * 0.48, W * 0.48):
                for by in (-0.35, 0.42):
                    b.cyl(f"brush_{sx:+.1f}_{by:+.2f}", (sx, by, 0.18), 0.38, 0.42, 0.24, trim, segs=18)
                    b.tube_path(f"barm_{sx:+.1f}_{by:+.2f}", [(sx * 0.78, by, wr + 0.22), (sx, by, 0.30)], 0.045, steel, segs=8)
                b.tube_path(f"suct_{sx:+.1f}", [(sx * 0.72, 0.35, 0.24), (sx * 0.88, 0.65, wr + 0.85), (sx * 0.68, 0.95, wr + 1.35)], 0.11, trim, segs=10)
        elif item_id == "truck-container-blue":
            # Heavy blue tractor + fifth-wheel flatbed chassis carrying corrugated ISO shipping container with corner locks!
            b.box("cab_fairing", (0.0, cab_y + 0.15, cab_h + 0.34), (cab_w * 0.88, 1.35, 0.56), paint, rot=(0.28, 0.0, 0.0), bevel=0.05)
            b.box("container", (0.0, 1.18, wr + 1.46), (W * 0.96, L * 0.65, 2.08), corrug, bevel=0.03)
            for sx in (-W * 0.48, W * 0.48):
                for sy in (-1.18, 3.55):
                    b.box(f"cpost_{sx:+.2f}_{sy:+.2f}", (sx, sy, wr + 1.46), (0.14, 0.14, 2.12), trim, bevel=0.015)
        else:  # truck-box-logistics: aerodynamic roof wind deflector + insulated white box + side underrun guards + rear tail-lift!
            b.extrude_profile("wind_def", [(-0.85, cab_h - 0.04), (0.65, cab_h + 0.68), (0.65, cab_h - 0.04)], cab_w * 0.86, paint, axis="X", center=(0.0, cab_y + 0.15, 0.0), bevel=0.04)
            b.box("cargo_box", (0.0, 1.05, wr + 1.44), (W * 0.98, L * 0.64, 2.06), paint, bevel=0.035)
            b.box("box_stripe", (0.0, 1.05, wr + 1.44), (W * 0.995, L * 0.62, 0.24), b.pbr_mat("log_b", "detail_painted", tint="#2563eb"), bevel=0.01)
            b.box("rear_door_f", (0.0, hy - 0.12, wr + 1.44), (W * 0.86, 0.06, 1.88), chrome, bevel=0.01)
            b.box("tail_lift", (0.0, hy - 0.06, wr + 0.42), (W * 0.90, 0.10, 0.48), trim, bevel=0.015)
            for sx in (-W * 0.48, W * 0.48):
                b.box(f"guard_{sx:+.2f}", (sx, 0.15, wr + 0.08), (0.06, 1.65, 0.24), chrome, bevel=0.01)
                for gy in (-0.45, 0.75):
                    b.box(f"gbrk_{sx:+.2f}_{gy:+.2f}", (sx * 0.88, gy, wr + 0.28), (0.28, 0.08, 0.36), trim, bevel=0.01)

    axles = [-hy + 1.25, hy - 1.55, hy - 0.55] if not is_mining else [-hy + 1.45, hy - 1.35]
    for sx in (-1.0, 1.0):
        for wy in axles:
            b.wheel_assembly(f"wh_{sx:+.0f}_{wy:+.1f}", (sx * W * 0.44, wy, wr), wr, 0.36 if not is_mining else 0.62, tire, chrome, brake, spokes=6)


def _build_aircraft(b: HDSceneBuilder, item_id: str) -> None:
    is_heli = item_id in ("heli-rescue", "heli-police")
    is_jet = item_id == "jet-regional"
    is_evtol = item_id == "evtol-airtaxi"
    col = "#dc2626" if item_id == "heli-rescue" else ("#1e3a8a" if item_id == "heli-police" else "#f1f5f9")
    paint, trim, chrome, _, glass, hl, tl, _ = _common_vehicle_mats(b, col, metallic=0.35)
    carbon = b.pbr_mat("carbon", "detail_fabric", tint="#1e242c", roughness=0.32, metallic=0.35)

    if is_heli:
        # Authentic sleek twin-turbine Airbus H145 / AW139 rescue & police helicopter (NOT a cartoon tadpole!)
        from hd_military import _loft_aircraft_fuselage, _swept_fin

        st_h = [
            (-2.35, 0.92, 0.14, 0.16, 0.14),
            (-1.68, 1.04, 0.62, 0.56, 0.42),
            (-0.45, 1.12, 0.76, 0.66, 0.48),
            ( 1.05, 1.12, 0.68, 0.62, 0.44),
            ( 1.92, 1.24, 0.26, 0.30, 0.20),
            ( 3.95, 1.36, 0.13, 0.18, 0.12),
        ]
        _loft_aircraft_fuselage(b, "fuselage", st_h, paint, chined=False, subsurf=1)
        # Flush raked panoramic nose glazing + cabin doors + side windows + white livery stripe
        b.extrude_profile("cockpit", [(-2.02, 0.96), (-1.48, 1.58), (-0.72, 1.66), (-0.72, 0.96)], 1.18, glass, axis="X", bevel=0.05, taper_ends=0.82)
        b.box("cabin_wins", (0.0, 0.22, 1.26), (1.54, 1.35, 0.42), glass, bevel=0.02)
        b.box("livery_st", (0.0, 0.55, 0.96), (1.54, 2.85, 0.14), b.pbr_mat("hliv", "detail_painted", tint="#f8fafc"), bevel=0.01)
        # Top twin-turbine engine fairing + twin jet exhaust pipes
        b.box("turbine_deck", (0.0, 0.28, 1.84), (0.76, 1.95, 0.42), paint, bevel=0.09)
        for sx in (-0.28, 0.28):
            b.cyl(f"exh_{sx:+.2f}", (sx, 1.26, 1.88), 0.10, 0.11, 0.32, trim, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
        # Swept tail fin + horizontal stabilizer + 4-blade anti-torque tail rotor!
        _swept_fin(b, "tail_fin", 0.0, 3.45, 4.02, 1.15, 1.12, 0.38, 0.34, 0.0, 0.11, paint)
        b.box("tail_stab", (0.0, 3.35, 1.38), (1.38, 0.32, 0.05), paint, bevel=0.01)
        b.cyl("tr_hub", (0.13, 3.92, 1.96), 0.06, 0.06, 0.16, trim, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
        for ti in range(4):
            a = ti * math.pi * 0.5 + 0.2
            b.box(f"trb_{ti}", (0.18, 3.92 + math.cos(a) * 0.26, 1.96 + math.sin(a) * 0.26), (0.02, 0.52, 0.065), carbon, rot=(a, 0.0, 0.0))
        # Main rotor mast + hub cap + 4 airfoil blades
        b.cyl("mast", (0.0, -0.05, 2.18), 0.10, 0.14, 0.42, trim, segs=16)
        b.cyl("hub", (0.0, -0.05, 2.38), 0.22, 0.26, 0.12, chrome, segs=16)
        for bi in range(4):
            ang = bi * math.pi * 0.5 + 0.35
            b.box(f"blade_{bi}", (math.cos(ang) * 1.62, -0.05 + math.sin(ang) * 1.62, 2.38), (3.24, 0.15, 0.028), carbon, rot=(0.0, 0.0, ang), bevel=0.006)
        for sx in (-0.82, 0.82):
            b.tube_path(f"skid_{sx:+.1f}", [(sx, -1.78, 0.22), (sx, -1.42, 0.06), (sx, 1.55, 0.06)], 0.052, trim, segs=10)
            for sy in (-0.65, 0.78):
                b.tube_path(f"strut_{sx:+.1f}_{sy:+.1f}", [(sx, sy, 0.06), (sx * 0.60, sy, 0.92)], 0.042, trim, segs=8)
        if item_id == "heli-rescue":
            b.tube_path("winch_arm", [(0.26, -0.25, 1.78), (0.86, -0.25, 1.78)], 0.045, chrome, segs=8)
            b.cyl("winch", (0.86, -0.25, 1.78), 0.13, 0.13, 0.34, chrome, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
            b.sphere("slight", (0.0, -1.85, 0.76), (0.14, 0.14, 0.14), hl, segs=12, rings=8)
        else:
            b.sphere("flir", (0.0, -2.02, 0.72), (0.20, 0.20, 0.20), trim, segs=14, rings=10)
            b.box("p_strobe", (0.0, 3.88, 2.32), (0.14, 0.14, 0.10), b.emissive_mat("pstr", "#3b82f6", 4.2))
        return

    if is_jet:
        prof = [(0.04, -3.6), (0.42, -3.1), (0.64, -2.2), (0.66, 1.8), (0.42, 3.0), (0.12, 3.6)]
        b.lathe("fuselage", prof, (0.0, 0.0, 1.38), paint, segs=28, rot=(math.pi * 0.5, 0.0, 0.0))
        b.box("cockpit_g", (0.0, -2.92, 1.62), (0.74, 0.44, 0.22), glass, bevel=0.04)
        # Continuous fuselage cabin window line & navy livery cheatline
        b.box("livery_line", (0.0, -0.15, 1.32), (1.33, 4.65, 0.12), b.pbr_mat("jliv", "detail_painted", tint="#1d4ed8"), bevel=0.01)
        for wi in range(12):
            wy = -2.05 + wi * 0.34
            b.box(f"cwin_{wi}", (0.0, wy, 1.56), (1.335, 0.14, 0.16), glass, bevel=0.02)
        for side in (-1.0, 1.0):
            wing = [(0.0, -0.55), (side * 3.35, 0.95), (side * 3.35, 1.45), (0.0, 0.72)]
            b.extrude_profile(f"wing_{side:+.0f}", wing, 0.12, paint, axis="Z", center=(0.0, 0.0, 1.15), bevel=0.02)
            # Swept wingtip winglets rooted flush into wingtip
            b.box(f"wlet_{side:+.0f}", (side * 3.30, 1.22, 1.38), (0.08, 0.46, 0.58), b.pbr_mat("wlt_b", "detail_painted", tint="#2563eb"), rot=(0.0, side * -0.22, 0.0), bevel=0.01)
            # Underwing turbofan nacelle, pylon, chrome intake lip & dark fan core
            b.box(f"pylon_{side:+.0f}", (side * 1.35, -0.12, 1.02), (0.12, 0.78, 0.28), trim, bevel=0.01)
            b.cyl(f"eng_{side:+.0f}", (side * 1.35, -0.10, 0.82), 0.28, 0.26, 0.98, paint, segs=22, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl(f"elip_{side:+.0f}", (side * 1.35, -0.56, 0.82), 0.285, 0.275, 0.10, chrome, segs=22, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl(f"efan_{side:+.0f}", (side * 1.35, -0.52, 0.82), 0.23, 0.23, 0.06, trim, segs=18, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl(f"eexh_{side:+.0f}", (side * 1.35, 0.44, 0.82), 0.15, 0.22, 0.26, trim, segs=18, rot=(math.pi * 0.5, 0.0, 0.0))
            # Main landing gear struts & rubber tires seated cleanly into wing root
            b.cyl(f"mleg_{side:+.0f}", (side * 0.82, 0.25, 0.68), 0.05, 0.055, 1.06, chrome, segs=10)
            b.cyl(f"mwh_{side:+.0f}", (side * 0.82, 0.25, 0.18), 0.18, 0.18, 0.16, trim, segs=16, rot=(0.0, math.pi * 0.5, 0.0))
        b.cyl("nleg", (0.0, -2.45, 0.66), 0.045, 0.05, 1.04, chrome, segs=10)
        b.cyl("nwh", (0.0, -2.45, 0.15), 0.15, 0.15, 0.14, trim, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
        vtail = [(-0.25, 0.0), (0.95, 0.0), (1.35, 1.45), (0.82, 1.48)]
        b.extrude_profile("vtail", vtail, 0.10, b.pbr_mat("tail_accent", "detail_painted", tint="#2563eb"), axis="X", center=(0.0, 2.35, 1.58), bevel=0.02)
        b.extrude_profile("htail", [(0.0, -0.25), (1.35, 0.35), (1.35, 0.62), (0.0, 0.32), (-1.35, 0.62), (-1.35, 0.35)], 0.08, paint, axis="Z", center=(0.0, 3.05, 2.78), bevel=0.015)
        return

    if is_evtol:
        b.sphere("cabin", (0.0, 0.0, 0.72), (0.82, 1.65, 0.56), paint, segs=24, rings=14)
        b.sphere("canopy", (0.0, -0.35, 0.90), (0.74, 1.12, 0.42), glass, segs=20, rings=12)
        b.extrude_profile("wing", [(-2.1, 0.15), (2.1, 0.15), (1.9, 0.65), (-1.9, 0.65)], 0.09, paint, axis="Z", center=(0.0, 0.0, 0.92), bevel=0.02)
        for sx in (-1.65, -0.85, 0.85, 1.65):
            for sy in (-0.85, 1.05):
                b.cyl(f"pmot_{sx:+.1f}_{sy:+.1f}", (sx, sy, 1.09), 0.065, 0.075, 0.14, chrome, segs=12)
                b.cyl(f"prop_{sx:+.1f}_{sy:+.1f}", (sx, sy, 1.15), 0.42, 0.42, 0.03, carbon, segs=16)
                b.tube_path(f"boom_{sx:+.1f}_{sy:+.1f}", [(sx, 0.35, 0.92), (sx, sy, 1.06)], 0.045, trim, segs=8)
    else:
        n_arms = 6 if item_id == "drone-heavy-cargo" else 4
        b.sphere("hub", (0.0, 0.0, 0.38), (0.28, 0.34, 0.14), carbon, segs=18, rings=10)
        b.sphere("gimbal", (0.0, -0.18, 0.24), (0.09, 0.11, 0.09), trim, segs=14, rings=10)
        for i in range(n_arms):
            a = (2.0 * math.pi * i) / n_arms + math.pi / 4.0
            ex, ey = math.cos(a) * 0.78, math.sin(a) * 0.78
            b.tube_path(f"arm_{i}", [(0.0, 0.0, 0.38), (ex, ey, 0.42)], 0.032, carbon, segs=8)
            b.cyl(f"motor_{i}", (ex, ey, 0.46), 0.065, 0.072, 0.09, chrome, segs=14)
            b.box(f"prop_{i}", (ex, ey, 0.52), (0.58, 0.06, 0.014), trim, rot=(0.0, 0.0, a), bevel=0.004)
        for sx in (-0.28, 0.28):
            b.tube_path(f"leg_{sx:+.1f}", [(sx, -0.25, 0.04), (sx, 0.25, 0.04)], 0.024, carbon, segs=8)
            b.tube_path(f"lstrut_{sx:+.1f}", [(sx, 0.0, 0.04), (sx * 0.65, 0.0, 0.36)], 0.022, carbon, segs=8)


def _build_ship(b: HDSceneBuilder, item_id: str) -> None:
    """Realistic flared-bow marine vessels — 100% distinct geometry for tugboat, patrol, ferry & cargo ships!"""
    hull_col = "#1e293b" if item_id in ("ship", "ship-container-mega", "ship-bulk-carrier") else ("#991b1b" if item_id == "ship-tugboat" else "#eef2f7")
    hull_m = b.pbr_mat("hull", "ph_metal_plate_02_neutral", tint=hull_col, metallic=0.45, roughness=0.42, normal_strength=0.65)
    red_wl = b.pbr_mat("waterline", "detail_painted", tint="#8c1d18", roughness=0.48)
    white = b.pbr_mat("super", "detail_painted", tint="#eef2f7", roughness=0.32)
    deck = b.pbr_mat("deck", "detail_metal", tint="#475569", roughness=0.68)
    dark = b.pbr_mat("dark", "detail_rubber", tint="#1d2229", metallic=0.0, roughness=0.84)
    blue = b.pbr_mat("mblue", "detail_painted", tint="#1d4ed8", roughness=0.34)
    orange = b.pbr_mat("morg", "detail_painted", tint="#ea580c", roughness=0.34)
    glass = b.glass_mat("bridge_g", "#0f2940", alpha=0.80, roughness=0.05, metallic=0.30)

    def _flared_hull(L: float, W: float, h_lo: float, h_hi: float) -> None:
        """True 3D multi-station lofted curved marine hull with raked flared bow sheer & rounded bilge!"""
        hy = L * 0.5
        hw = W * 0.5
        z_wl = h_lo
        z_dk = h_lo + h_hi
        lo_st = [
            (-hy * 0.92, 0.04, z_wl * 0.55, z_wl, z_wl + 0.02, 0.04, 0.06, 0.05),
            (-hy * 0.64, 0.00, z_wl * 0.50, z_wl, z_wl + 0.02, hw * 0.34, hw * 0.62, hw * 0.60),
            (-hy * 0.20, 0.00, z_wl * 0.48, z_wl, z_wl + 0.02, hw * 0.72, hw * 0.90, hw * 0.89),
            ( hy * 0.55, 0.00, z_wl * 0.48, z_wl, z_wl + 0.02, hw * 0.72, hw * 0.89, hw * 0.88),
            ( hy * 0.92, 0.06, z_wl * 0.55, z_wl, z_wl + 0.02, hw * 0.52, hw * 0.74, hw * 0.72),
            ( hy * 0.99, 0.12, z_wl * 0.62, z_wl, z_wl + 0.02, hw * 0.42, hw * 0.64, hw * 0.62),
        ]
        _loft_sculpted_car_body(b, "lower_hull", lo_st, red_wl, subsurf=1)
        hi_st = [
            (-hy * 1.00, z_wl, z_wl + h_hi * 0.52, z_dk + 0.14, z_dk + 0.16, 0.05, 0.10, 0.08),
            (-hy * 0.66, z_wl, z_wl + h_hi * 0.52, z_dk + 0.06, z_dk + 0.08, hw * 0.62, hw * 0.84, hw * 0.82),
            (-hy * 0.22, z_wl, z_wl + h_hi * 0.50, z_dk,        z_dk + 0.02, hw * 0.90, hw * 1.00, hw * 0.98),
            ( hy * 0.56, z_wl, z_wl + h_hi * 0.50, z_dk,        z_dk + 0.02, hw * 0.89, hw * 0.99, hw * 0.97),
            ( hy * 0.94, z_wl, z_wl + h_hi * 0.52, z_dk + 0.02, z_dk + 0.04, hw * 0.76, hw * 0.88, hw * 0.86),
            ( hy * 1.00, z_wl, z_wl + h_hi * 0.55, z_dk + 0.03, z_dk + 0.05, hw * 0.68, hw * 0.80, hw * 0.78),
        ]
        _loft_sculpted_car_body(b, "upper_hull", hi_st, hull_m, subsurf=1)
        p_dk = [(0.0, -hy * 0.92), (hw * 0.78, -hy * 0.56), (hw * 0.92, hy * 0.78), (hw * 0.76, hy * 0.96), (-hw * 0.76, hy * 0.96), (-hw * 0.92, hy * 0.78), (-hw * 0.78, -hy * 0.56)]
        b.extrude_profile("deck_plate", p_dk, 0.06, deck, axis="Z", center=(0.0, 0.0, z_dk + 0.02), bevel=0.02)

    if item_id == "ship-tugboat":
        # Chunky wide-beamed harbor tugboat with black rubber bow push-fender, 6 hanging tire fenders,
        # 360°-glazed wheelhouse, twin exhaust stacks, towing winch & aft staple arch!
        L, W = 5.4, 2.35
        hy = L * 0.5
        _flared_hull(L, W, 0.38, 0.74)
        # Heavy black rubber bow push-fender + 6 hanging side rubber tire fenders!
        b.cyl("bow_fender", (0.0, -hy - 0.05, 0.92), 0.34, 0.34, 0.46, dark, segs=18)
        for sx in (-1.0, 1.0):
            for fy, fx_s in ((-1.1, 0.43), (0.0, 0.48), (1.1, 0.46)):
                b.cyl(f"tfend_{sx:+.0f}_{fy:+.1f}", (sx * W * fx_s, fy, 0.82), 0.22, 0.22, 0.16, dark, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
        # High forward deckhouse + 360° wraparound glazed wheelhouse + twin stacks + aft towing winch
        b.box("deckhouse", (0.0, -0.35, 1.56), (W * 0.68, 2.05, 0.86), white, bevel=0.04)
        b.box("wheelhouse", (0.0, -0.45, 2.24), (W * 0.58, 1.42, 0.58), white, bevel=0.03)
        b.box("wh_glass", (0.0, -0.45, 2.28), (W * 0.60, 1.44, 0.28), glass, bevel=0.01)
        b.box("wh_roof", (0.0, -0.45, 2.56), (W * 0.66, 1.56, 0.08), orange, bevel=0.02)
        for sx in (-0.42, 0.42):
            b.cyl(f"stack_{sx:+.2f}", (sx, 0.48, 2.42), 0.16, 0.20, 1.12, orange, segs=16)
            b.cyl(f"stcap_{sx:+.2f}", (sx, 0.48, 2.98), 0.15, 0.16, 0.14, dark, segs=16)
        b.cyl("tow_winch", (0.0, 1.48, 1.38), 0.28, 0.28, 0.74, dark, segs=16, rot=(0.0, math.pi * 0.5, 0.0))
        b.tube_path("tow_arch", [(-0.72, 1.95, 1.12), (-0.58, 1.95, 1.95), (0.58, 1.95, 1.95), (0.72, 1.95, 1.12)], 0.06, white, segs=8)
        b.cyl("mast", (0.0, -0.45, 3.05), 0.04, 0.06, 0.95, white, segs=10)
        return

    if item_id == "ship-patrol":
        # Sleek fast V-hull maritime law-enforcement patrol cutter with red/blue diagonal hull stripes,
        # bow water cannon, raked dark bridge, radar dome + aft RHIB boarding boat!
        L, W = 6.4, 1.78
        hy = L * 0.5
        _flared_hull(L, W, 0.30, 0.62)
        # Signature red & blue diagonal maritime patrol hull stripes
        for sx in (-1.0, 1.0):
            b.box(f"st_r_{sx:+.0f}", (sx * W * 0.42, -hy * 0.45, 0.66), (0.14, 0.36, 0.56), red_wl, rot=(0.45, 0.0, 0.0))
            b.box(f"st_b_{sx:+.0f}", (sx * W * 0.44, -hy * 0.30, 0.66), (0.14, 0.26, 0.56), blue, rot=(0.45, 0.0, 0.0))
        # Sleek raked faceted bridge superstructure
        b.extrude_profile("super", [(-1.45, 0.92), (1.35, 0.92), (1.15, 1.62), (-0.85, 1.62)], W * 0.72, white, axis="X", center=(0.0, 0.05, 0.0), bevel=0.04, taper_ends=0.84)
        b.box("bwin", (0.0, -1.08, 1.42), (W * 0.66, 0.24, 0.26), glass, rot=(0.35, 0.0, 0.0), bevel=0.01)
        b.box("swin", (0.0, 0.05, 1.38), (W * 0.74, 1.55, 0.24), glass, bevel=0.01)
        b.cyl("mast", (0.0, 0.15, 2.25), 0.06, 0.12, 1.25, white, segs=10)
        b.sphere("radome", (0.0, 0.15, 2.86), (0.24, 0.24, 0.20), white, segs=16, rings=10)
        # Bow deck water cannon & aft orange RHIB rescue boat
        b.cyl("wc_base", (0.0, -hy * 0.66, 1.08), 0.14, 0.18, 0.32, blue, segs=14)
        b.cyl("wc_noz", (0.0, -hy * 0.74, 1.28), 0.04, 0.06, 0.52, white, segs=10, rot=(1.32, 0.0, 0.0))
        b.box("rhib", (0.0, hy * 0.66, 1.14), (0.68, 1.35, 0.32), orange, bevel=0.10)
        return

    if item_id == "ship-ferry-car":
        # Wide multi-deck Ro-Ro vehicle & passenger ferry with bow loading visor, vehicle deck openings,
        # panoramic upper passenger lounge windows, lifeboats & twin angled funnels!
        L, W = 7.6, 2.65
        hy = L * 0.5
        _flared_hull(L, W, 0.34, 0.68)
        # Tall boxy Ro-Ro car deck enclosure with side ventilation cutouts + bow visor line
        b.box("car_deck", (0.0, 0.12, 1.48), (W * 0.94, L * 0.78, 0.92), white, bevel=0.04)
        b.box("deck_stripe", (0.0, 0.12, 1.14), (W * 0.96, L * 0.80, 0.18), blue, bevel=0.01)
        for sx in (-W * 0.48, W * 0.48):
            for vy in (-1.8, -0.6, 0.6, 1.8):
                b.box(f"vent_{sx:+.2f}_{vy:+.1f}", (sx, vy, 1.56), (0.04, 0.82, 0.34), dark, bevel=0.01)
        # Upper passenger saloon deck with continuous panoramic windows & forward bridge
        b.box("saloon", (0.0, 0.05, 2.24), (W * 0.86, L * 0.64, 0.64), white, bevel=0.04)
        b.box("saloon_g", (0.0, 0.05, 2.28), (W * 0.88, L * 0.58, 0.28), glass, bevel=0.01)
        b.box("bridge", (0.0, -hy * 0.42, 2.74), (W * 0.92, 0.95, 0.42), white, bevel=0.03)
        b.box("bridge_g", (0.0, -hy * 0.54, 2.76), (W * 0.88, 0.08, 0.22), glass, bevel=0.01)
        for sx in (-0.55, 0.55):
            b.cyl(f"funnel_{sx:+.2f}", (sx, 1.25, 2.86), 0.22, 0.28, 0.76, blue, segs=16, rot=(-0.18, 0.0, 0.0))
            b.box(f"lboat_{sx:+.2f}", (sx * 2.15, 0.45, 2.02), (0.28, 1.15, 0.28), orange, bevel=0.08)
        return

    # Cargo / Container / Bulk Carrier Ships (differentiated!)
    L = 9.0 if item_id == "ship-container-mega" else (8.4 if item_id == "ship-bulk-carrier" else 7.6)
    W = 2.55 if item_id == "ship-container-mega" else 2.35
    hy = L * 0.5
    _flared_hull(L, W, 0.42, 0.74)

    br_y = hy * 0.56
    b.box("super_1", (0.0, br_y, 1.66), (W * 0.78, L * 0.20, 0.98), white, bevel=0.04)
    b.box("bridge", (0.0, br_y - 0.14, 2.34), (W * 0.96, L * 0.13, 0.48), white, bevel=0.03)
    b.box("bridge_win", (0.0, br_y - 0.14 - L * 0.068, 2.36), (W * 0.90, 0.06, 0.22), glass, bevel=0.01)
    b.cyl("funnel", (0.0, br_y + L * 0.07, 2.64), 0.20, 0.26, 0.82, red_wl, segs=16)
    b.cyl("mast", (0.0, br_y - 0.14, 2.98), 0.04, 0.07, 0.88, white, segs=10)

    if item_id in ("ship", "ship-container-mega"):
        c_cols = ("#2563eb", "#dc2626", "#16a34a", "#ea580c")
        n_rows = 4 if item_id == "ship-container-mega" else 3
        n_tiers = 2 if item_id == "ship-container-mega" else 1
        for tier in range(n_tiers):
            for row in range(n_rows):
                for col_i in (-1, 0, 1):
                    cmat = b.pbr_mat(f"iso_{tier}_{row}_{col_i}", "corrugated_steel", tint=c_cols[(row + col_i + tier + 4) % 4])
                    b.box(f"cont_{tier}_{row}_{col_i}", (col_i * W * 0.28, -hy * 0.52 + row * (L * 0.62 / n_rows), 1.50 + tier * 0.63), (W * 0.25, L * 0.14, 0.64), cmat, bevel=0.02)
    elif item_id == "ship-bulk-carrier":
        for hi in range(3):
            b.box(f"hatch_{hi}", (0.0, -hy * 0.45 + hi * L * 0.22, 1.32), (W * 0.68, L * 0.17, 0.34), red_wl, bevel=0.03)
            b.cyl(f"crane_{hi}", (0.0, -hy * 0.34 + hi * L * 0.22, 1.75), 0.10, 0.12, 0.95, white, segs=10)


def build_vehicle_asset(col: bpy.types.Collection, item_id: str, size: tuple[float, float, float]) -> list[bpy.types.Object]:
    """Dispatch all 51 non-hatchback vehicles + `ai-samples/bus`."""
    b = HDSceneBuilder(col, f"veh_{item_id}")

    if item_id in (
        "sedan-black", "car-white", "sedan-silver", "sedan-red", "sedan-blue",
        "suv-black", "suv-white", "suv-green", "taxi-yellow", "mpv-business",
        "coupe-orange", "ev-compact", "police-patrol-car",
    ):
        _build_passenger_car(b, item_id)
    elif item_id in ("bus", "bus-city-ev", "bus-coach-tour", "ambulance", "van-cargo-white", "van-cold-chain", "pickup", "pickup-orange"):
        _build_van_pickup_bus(b, item_id)
    elif item_id in ("heli-rescue", "heli-police", "jet-regional", "uav", "drone-heavy-cargo", "evtol-airtaxi"):
        _build_aircraft(b, item_id)
    elif item_id.startswith("ship"):
        _build_ship(b, item_id)
    else:
        _build_heavy_truck_or_machine(b, item_id)

    return b.normalize(size, uniform=True)
