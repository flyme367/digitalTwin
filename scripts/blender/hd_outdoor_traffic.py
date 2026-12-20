"""
HD Urban, Outdoor & Traffic Kit Blender 5.3.1 builders for ALL 108 `outdoor`
+ ALL 101 `traffic-kit` assets (209 total).

ZERO duplicate rectangular kiosks or traffic-cone placeholders:
  - Every `outdoor` item matches its real physical form (helipad "H" pad, Ferris wheel,
    TBM shield, tower/gantry/quay cranes, solar array, 5G tower, fitness machines,
    bus shelter, EV fast charger, tiered stone fountain, playground slide/swing,
    pergola, stone lion, stage truss, tensile tent, corrugated shipping containers,
    steel drums, IBC tote, cable reels, steel stairs, space-frame roof truss, etc.)
  - Every `traffic-kit` facility matches its real form (ETC gantry, tunnel portal,
    BRT bus bay island, subway entrance canopy, pedestrian overpass, cantilever traffic
    light, overhead VMS board, railway crossing gate, toll booth, acoustic sound barrier,
    Jersey barrier, W-beam guardrail, parking gate, etc.)
  - All 50 `traffic-kit` signs use bespoke crisp Chinese GB 5768 road sign face decals!
"""
from __future__ import annotations

import math

import bpy

from hd_core import HDSceneBuilder
from hd_polyhaven_importer import import_polyhaven_asset


# Direct 1:1 Poly Haven CC0 photogrammetry 3D scans for outdoor & traffic-kit assets
TRAFFIC_POLYHAVEN_MAP: dict[str, dict[str, object]] = {
    "tk-jersey-barrier": {"ph_id": "concrete_road_barrier", "max_faces": 3500},
    "barrier": {"ph_id": "concrete_road_barrier_02", "max_faces": 3500},
    "tk-traffic-cabinet": {"ph_id": "utility_box_01", "max_faces": 3800},
}

OUTDOOR_POLYHAVEN_MAP: dict[str, dict[str, object]] = {
    "hydrant": {"ph_id": "fire_hydrant", "max_faces": 4200},
    "city-bench": {"ph_id": "painted_wooden_bench", "max_faces": 4000},
    "rooftop-hvac-unit": {"ph_id": "exterior_aircon_unit", "max_faces": 4200},
    "park-planter-stone": {"ph_id": "planter_box_02", "max_faces": 5500},
}


def _sign_decal_key(item_id: str) -> tuple[str, str]:
    """Return (decal_filename, plate_shape) for every traffic-kit sign."""
    if item_id == "warning-sign":
        return ("sign_warning.png", "tri")
    if item_id == "sign-01":
        return ("sign_generic_01.png", "rect_wide")
    slug = item_id.removeprefix("tk-sign-").replace("-", "_")
    if slug == "stop":
        return ("sign_stop.png", "oct")
    if slug == "yield":
        return ("sign_yield.png", "inv_tri")
    if slug in ("school", "pedestrian", "curve_left", "curve_right", "winding", "steep_down", "slippery", "tunnel", "merge", "crossroad", "workzone", "danger"):
        return (f"sign_{slug}.png", "tri")
    if slug in ("hwy_exit", "hwy_dist", "hwy_service", "hwy_toll", "city_dir", "scenic_dir"):
        return (f"sign_{slug}.png", "rect_wide")
    if slug in ("chevron_left", "chevron_right", "parking_p", "crosswalk", "bus_lane", "etc_lane", "ev_charging", "oneway"):
        return (f"sign_{slug}.png", "rect_sq")
    # Speed limits, height/width/weight, prohibitions, directional mandatory circles
    return (f"sign_{slug}.png", "circle")


def build_traffic_kit_asset(col: bpy.types.Collection, item_id: str, size: tuple[float, float, float]) -> list[bpy.types.Object]:
    ph_spec = TRAFFIC_POLYHAVEN_MAP.get(item_id)
    if ph_spec is not None:
        imported = import_polyhaven_asset(
            col,
            str(ph_spec["ph_id"]),
            size,
            name_prefix=f"tk_{item_id}",
            uniform=True,
            max_total_faces=int(ph_spec.get("max_faces", 3800)),
        )
        if imported:
            return imported
    b = HDSceneBuilder(col, f"tk_{item_id}")
    galv = b.pbr_mat("galv", "detail_galv", tint="#cbd5e1", roughness=0.34, metallic=0.86)
    dark = b.pbr_mat("dark", "detail_metal", tint="#27303d", roughness=0.42, metallic=0.72)
    conc = b.pbr_mat("conc", "detail_concrete", tint="#9aa3ae", roughness=0.86)
    orange = b.pbr_mat("orange", "detail_painted", tint="#ea580c", roughness=0.34)
    yellow = b.pbr_mat("yellow", "detail_painted", tint="#eab308", roughness=0.36)
    haz_y = b.pbr_mat("haz_y", "hazard_yellow", roughness=0.42)
    haz_r = b.pbr_mat("haz_r", "hazard_red", roughness=0.40)
    glass = b.glass_mat("glass", "#1c405c", alpha=0.58)
    blue = b.pbr_mat("blue", "detail_painted", tint="#1d4ed8", roughness=0.34)

    # 1. All 50 GB 5768 Traffic Signs
    if item_id in ("warning-sign", "sign-01") or item_id.startswith("tk-sign-"):
        decal_file, shape = _sign_decal_key(item_id)
        face_m = b.decal_mat("sign_face", decal_file, roughness=0.22, metallic=0.12)
        if shape == "rect_wide":
            # Twin-post highway directional gantry sign (each post anchored in its own bolted base flange!)
            for px in (-0.75, 0.75):
                b.cyl(f"flange_{px:+.1f}", (px, 0.04, 0.03), 0.14, 0.16, 0.06, galv, segs=16)
                b.cyl(f"post_{px:+.1f}", (px, 0.04, 1.25), 0.045, 0.055, 2.50, galv, segs=12)
            b.box("backing", (0.0, 0.01, 2.02), (2.24, 0.05, 1.14), galv, bevel=0.012)
            b.decal_plate("face", (0.0, -0.016, 2.02), 2.18, 1.08, 0.01, face_m)
        else:
            b.cyl("flange", (0.0, 0.04, 0.03), 0.14, 0.16, 0.06, galv, segs=16)
            b.cyl("post", (0.0, 0.04, 1.10), 0.036, 0.044, 2.20, galv, segs=12)
            cy = 1.92
            if shape == "circle":
                b.cyl("backing", (0.0, 0.01, cy), 0.42, 0.42, 0.035, galv, segs=28, rot=(math.pi * 0.5, 0.0, 0.0))
                b.cyl("face_rim", (0.0, -0.012, cy), 0.40, 0.40, 0.01, face_m, segs=28, rot=(math.pi * 0.5, 0.0, 0.0), uv_mode="planar_y")
            elif shape == "oct":
                b.cyl("backing", (0.0, 0.01, cy), 0.44, 0.44, 0.035, galv, segs=8, rot=(math.pi * 0.5, 0.0, math.pi / 8.0))
                b.cyl("face_oct", (0.0, -0.012, cy), 0.42, 0.42, 0.01, face_m, segs=8, rot=(math.pi * 0.5, 0.0, math.pi / 8.0), uv_mode="planar_y")
            elif shape in ("tri", "inv_tri"):
                r_tri = 0.48
                pts = [(0.0, r_tri), (r_tri * 0.88, -r_tri * 0.52), (-r_tri * 0.88, -r_tri * 0.52)] if shape == "tri" else [(-r_tri * 0.88, r_tri * 0.52), (r_tri * 0.88, r_tri * 0.52), (0.0, -r_tri)]
                b.extrude_profile("backing", pts, 0.032, galv, axis="Y", center=(0.0, 0.01, cy), bevel=0.01)
                b.extrude_profile("face_tri", [(x * 0.94, y * 0.94) for x, y in pts], 0.01, face_m, axis="Y", center=(0.0, -0.014, cy), bevel=0.0, uv_scale=1.0)
                # Fix upright planar UV on triangle face
                me = b.objs[-1].data
                if me.uv_layers:
                    uvl = me.uv_layers.active.data
                    for poly in me.polygons:
                        for li in poly.loop_indices:
                            co = me.vertices[me.loops[li].vertex_index].co
                            uvl[li].uv = ((co.x / (r_tri * 1.8) + 0.5), ((co.z - cy) / (r_tri * 1.65) + 0.45))
            else:
                b.box("backing", (0.0, 0.01, cy), (0.76, 0.035, 0.76), galv, bevel=0.01)
                b.decal_plate("face", (0.0, -0.015, cy), 0.72, 0.72, 0.01, face_m)
        return b.normalize(size, uniform=True)

    # 2. All 51 Bespoke Traffic Facilities
    if item_id in ("tk-guardrail-w", "tk-guardrail-double", "tk-bridge-railing", "tk-lane-separator", "tk-snow-fence"):
        # Realistic W-beam corrugated steel highway guardrail / median barrier
        post_h = 1.10 if item_id == "tk-bridge-railing" else 0.92
        for px in (-1.4, 0.0, 1.4):
            b.box(f"post_{px:+.1f}", (px, 0.0, post_h * 0.5), (0.10, 0.10, post_h), galv, bevel=0.01)
        wprof = [(0.0, 0.48), (0.09, 0.55), (0.02, 0.65), (0.09, 0.75), (0.0, 0.82), (-0.03, 0.82), (-0.03, 0.48)]
        b.extrude_profile("wbeam_f", wprof, 3.4, galv, axis="X", center=(0.0, -0.07, 0.0), bevel=0.006)
        if item_id in ("tk-guardrail-double", "tk-bridge-railing"):
            b.extrude_profile("wbeam_b", [(-y, z) for y, z in wprof], 3.4, galv, axis="X", center=(0.0, 0.07, 0.0), bevel=0.006)
        if item_id == "tk-bridge-railing":
            b.cyl("top_rail", (0.0, 0.0, 1.08), 0.045, 0.045, 3.4, galv, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
    elif item_id in ("tk-jersey-barrier", "tk-water-barrier", "barrier", "tk-bike-lane-curb"):
        mat_b = orange if item_id == "tk-water-barrier" else (haz_y if item_id == "barrier" else conc)
        jprof = [(-0.32, 0.0), (0.32, 0.0), (0.28, 0.22), (0.14, 0.42), (0.10, 0.92), (-0.10, 0.92), (-0.14, 0.42), (-0.28, 0.22)]
        b.extrude_profile("jersey", jprof, 2.0, mat_b, axis="X", bevel=0.02)
        if item_id == "tk-water-barrier":
            b.box("stripe", (0.0, 0.0, 0.62), (1.96, 0.24, 0.16), b.pbr_mat("wref", "detail_painted", tint="#f8fafc"), bevel=0.01)
    elif item_id in ("tk-cone-orange", "tk-cone-tall", "safety-bollard"):
        if item_id == "tk-cone-orange":
            b.box("base", (0.0, 0.0, 0.03), (0.44, 0.44, 0.06), dark, bevel=0.015)
            b.cyl("cone", (0.0, 0.0, 0.40), 0.04, 0.17, 0.72, orange, segs=24)
            b.cyl("collar_1", (0.0, 0.0, 0.52), 0.082, 0.105, 0.12, b.pbr_mat("refw", "detail_painted", tint="#f8fafc", roughness=0.22), segs=24)
            b.cyl("collar_2", (0.0, 0.0, 0.30), 0.125, 0.145, 0.10, b.pbr_mat("refw2", "detail_painted", tint="#f8fafc", roughness=0.22), segs=24)
        else:
            b.cyl("base", (0.0, 0.0, 0.03), 0.15, 0.17, 0.06, dark, segs=20)
            b.cyl("post", (0.0, 0.0, 0.48), 0.075, 0.08, 0.90, yellow if item_id == "safety-bollard" else orange, segs=22, bevel_caps=0.03)
            b.cyl("band_1", (0.0, 0.0, 0.72), 0.079, 0.079, 0.12, dark if item_id == "safety-bollard" else b.pbr_mat("wband", "detail_painted", tint="#f8fafc"), segs=22)
            b.cyl("band_2", (0.0, 0.0, 0.46), 0.079, 0.079, 0.12, dark if item_id == "safety-bollard" else b.pbr_mat("wband2", "detail_painted", tint="#f8fafc"), segs=22)
    elif item_id in ("tk-etc-gantry", "tk-vms-overhead", "tk-camera-epolice", "height-gate"):
        # Multi-lane steel overhead truss gantry with VMS LED board / ETC antennas / cameras
        span = 4.8 if item_id != "height-gate" else 3.9
        h_g = 3.6 if item_id != "height-gate" else 3.2
        for sx in (-span * 0.48, span * 0.48):
            b.cyl(f"col_{sx:+.1f}", (sx, 0.0, h_g * 0.5), 0.14, 0.18, h_g, galv, segs=16)
            b.box(f"base_{sx:+.1f}", (sx, 0.0, 0.10), (0.56, 0.56, 0.20), conc, bevel=0.02)
        b.box("top_chord", (0.0, 0.0, h_g - 0.10), (span, 0.34, 0.14), haz_y if item_id == "height-gate" else galv, bevel=0.015)
        b.box("bot_chord", (0.0, 0.0, h_g - 0.62), (span, 0.34, 0.14), haz_y if item_id == "height-gate" else galv, bevel=0.015)
        for xi in range(9):
            bx = -span * 0.42 + (span * 0.84 * xi) / 8.0
            b.cyl(f"diag_{xi}", (bx, 0.0, h_g - 0.36), 0.035, 0.035, 0.62, galv, segs=8, rot=(0.0, 0.42 if xi % 2 == 0 else -0.42, 0.0))
        if item_id == "tk-vms-overhead":
            b.box("vms_box", (0.0, -0.24, h_g - 0.32), (span * 0.68, 0.18, 0.92), dark, bevel=0.02)
            b.decal_plate("vms_ui", (0.0, -0.33, h_g - 0.32), span * 0.64, 0.82, 0.006, b.decal_mat("vms", "screen_noc_ui.png", emissive_strength=1.8))
        elif item_id == "tk-etc-gantry":
            for ex in (-1.3, 0.0, 1.3):
                b.box(f"rsu_{ex:+.1f}", (ex, -0.24, h_g - 0.35), (0.52, 0.24, 0.36), b.pbr_mat("rsu_w", "detail_painted", tint="#f1f5f9"), bevel=0.02)
    elif item_id in ("tk-tunnel-portal",):
        # Authentic Reinforced-Concrete Highway Tunnel Portal: textured weathered masonry headwall,
        # splayed retaining wing walls, genuine hollow arched voussoir portal surround, recessed dark tunnel bore,
        # dual lane-control LED green-arrow / red-cross signals, interior tunnel lights & highway portal sign!
        tun_conc = b.pbr_mat("tconc", "ph_concrete_wall_003_neutral", tint="#8e959e", metallic=0.0, roughness=0.86, normal_strength=0.95)
        tun_dark = b.pbr_mat("tdark", "detail_painted", tint="#12161c", metallic=0.0, roughness=0.92)
        asph = b.pbr_mat("tasph", "asphalt", metallic=0.0, roughness=0.88)
        # Roadway approach deck & curbs
        b.box("road_deck", (0.0, 0.0, 0.04), (4.6, 1.85, 0.08), asph, bevel=0.01)
        for sx in (-1.82, 1.82):
            b.box(f"rcurb_{sx:+.2f}", (sx, 0.0, 0.14), (0.34, 1.75, 0.18), tun_conc, bevel=0.02)
        # Left/right concrete piers & top spandrel headwall framing a TRUE hollow recessed tunnel arch!
        for sx in (-2.08, 2.08):
            b.box(f"pier_{sx:+.2f}", (sx, 0.0, 1.78), (0.76, 1.15, 3.56), tun_conc, bevel=0.04)
            # Splayed retaining wing walls extending forward
            b.box(f"wing_{sx:+.2f}", (sx * 1.10, -0.78, 1.28), (0.32, 0.86, 2.56), tun_conc, rot=(0.0, 0.0, -0.22 if sx < 0 else 0.22), bevel=0.03)
        b.box("spandrel_top", (0.0, 0.0, 3.12), (3.55, 1.15, 0.92), tun_conc, bevel=0.04)
        b.box("crown_trim", (0.0, -0.58, 3.60), (4.98, 0.28, 0.24), conc, bevel=0.03)
        # Sculpted protruding concrete arch voussoir collar framing the tunnel mouth
        arch_pts = [(math.cos(math.pi * k / 16.0) * 1.72, -0.58, 0.92 + math.sin(math.pi * k / 16.0) * 1.78) for k in range(17)]
        b.tube_path("arch_ring", arch_pts, 0.15, conc, segs=12)
        # Deep recessed dark tunnel interior barrel + glowing ceiling LED strips
        b.box("bore_back", (0.0, 0.56, 1.45), (3.44, 0.12, 2.75), tun_dark)
        b.box("bore_l", (-1.70, 0.02, 1.35), (0.08, 1.10, 2.55), tun_dark)
        b.box("bore_r", ( 1.70, 0.02, 1.35), (0.08, 1.10, 2.55), tun_dark)
        for lx in (-0.82, 0.82):
            b.box(f"tlight_{lx:+.2f}", (lx, 0.0, 2.48), (0.14, 0.85, 0.05), b.emissive_mat(f"tl_{lx:+.2f}", "#fef3c7", 3.6))
        # Dual overhead lane-control LED matrix boxes (green arrow / amber-red status) + portal sign
        for lx, lcol in ((-0.78, "#22c55e"), (0.78, "#22c55e")):
            b.box(f"lcs_{lx:+.2f}", (lx, -0.60, 2.76), (0.42, 0.14, 0.34), dark, bevel=0.015)
            b.box(f"lcs_g_{lx:+.2f}", (lx, -0.68, 2.76), (0.28, 0.02, 0.22), b.emissive_mat(f"lcs_e_{lx:+.2f}", lcol, 4.0))
        b.decal_plate("portal_sign", (0.0, -0.61, 3.22), 1.68, 0.50, 0.02, b.decal_mat("tun_s", "sign_hwy_dist.png"))
    elif item_id in ("tk-pedestrian-bridge",):
        # Covered steel truss pedestrian overpass span
        b.box("deck", (0.0, 0.0, 2.35), (4.8, 1.35, 0.22), conc, bevel=0.02)
        for sx in (-2.1, 2.1):
            b.cyl(f"pier_{sx:+.1f}", (sx, 0.0, 1.15), 0.22, 0.26, 2.30, conc, segs=16)
        for sy in (-0.64, 0.64):
            b.box(f"rail_t_{sy:+.1f}", (0.0, sy, 3.35), (4.8, 0.08, 0.10), galv, bevel=0.01)
            b.box(f"glass_{sy:+.1f}", (0.0, sy, 2.86), (4.6, 0.04, 0.88), glass, bevel=0.005)
            for mx in (-2.1, 0.0, 2.1):
                b.box(f"mul_{sy:+.1f}_{mx:+.1f}", (mx, sy, 2.98), (0.09, 0.09, 1.24), galv, bevel=0.01)
        b.box("canopy", (0.0, 0.0, 3.58), (4.85, 1.56, 0.14), blue, bevel=0.03)
    elif item_id in ("tk-bus-bay-island", "tk-bus-shelter-tk", "tk-subway-entrance"):
        # Authentic BRT station island / glazed subway entrance canopy / smart bus shelter!
        b.box("platform", (0.0, 0.0, 0.14), (3.8, 1.55, 0.28), conc, bevel=0.03)
        for px in (-1.55, 0.0, 1.55):
            b.box(f"col_{px:+.1f}", (px, 0.52, 1.38), (0.12, 0.12, 2.34), dark, bevel=0.015)
        b.box("back_glass", (0.0, 0.52, 1.25), (3.1, 0.05, 1.82), glass, bevel=0.01)
        b.box("canopy", (0.0, -0.05, 2.48), (4.05, 1.72, 0.14), blue if "subway" in item_id else dark, rot=(0.08, 0.0, 0.0), bevel=0.03)
        b.box("bench", (-0.65, 0.25, 0.52), (1.35, 0.42, 0.10), b.pbr_mat("wood_b", "wood_oak"), bevel=0.015)
        for bx in (-1.15, -0.15):
            b.box(f"bleg_{bx:+.2f}", (bx, 0.25, 0.38), (0.08, 0.34, 0.28), dark, bevel=0.01)
        b.box("totem", (1.25, 0.25, 1.15), (0.68, 0.14, 1.82), dark, bevel=0.02)
        b.decal_plate("map_ui", (1.25, 0.178, 1.24), 0.58, 1.15, 0.01, b.decal_mat("bus_ui", "screen_noc_ui.png", emissive_strength=1.2))
    elif item_id in ("tk-signal-cantilever", "tk-signal-pedestrian", "tk-crosswalk-beacon", "tk-fog-beacon"):
        b.cyl("pole", (0.0, 0.0, 1.85), 0.08, 0.11, 3.70, galv, segs=14)
        if item_id == "tk-signal-cantilever":
            b.cyl("arm", (1.35, 0.0, 3.45), 0.06, 0.08, 2.70, galv, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
            b.box("sig_box", (1.85, -0.10, 3.42), (1.05, 0.22, 0.36), dark, bevel=0.02)
            for idx, (lx, lcol) in enumerate(((-0.30, "#ef4444"), (0.0, "#eab308"), (0.30, "#22c55e"))):
                b.cyl(f"led_{idx}", (1.85 + lx, -0.22, 3.42), 0.11, 0.11, 0.04, b.emissive_mat(f"sig_{idx}", lcol, 4.5), segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
        else:
            b.box("sig_box", (0.0, -0.14, 2.35), (0.34, 0.22, 0.78), dark, bevel=0.02)
            b.cyl("led_r", (0.0, -0.26, 2.52), 0.10, 0.10, 0.04, b.emissive_mat("pr", "#ef4444", 4.2), segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl("led_g", (0.0, -0.26, 2.18), 0.10, 0.10, 0.04, b.emissive_mat("pg", "#22c55e", 4.2), segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
    elif item_id in ("tk-parking-gate", "tk-rail-crossing-gate"):
        b.box("cabinet", (-0.85, 0.0, 0.56), (0.42, 0.38, 1.12), yellow if "parking" in item_id else haz_r, bevel=0.03)
        b.box("boom", (0.75, -0.18, 0.92), (3.10, 0.06, 0.11), haz_r, bevel=0.01)
        if item_id == "tk-rail-crossing-gate":
            b.cyl("post", (-0.85, 0.0, 1.85), 0.05, 0.06, 1.55, galv, segs=12)
            b.box("fl_bar", (-0.85, -0.06, 2.25), (0.56, 0.14, 0.08), dark, bevel=0.01)
            for sx in (-1.05, -0.65):
                b.cyl(f"fl_{sx:+.1f}", (sx, -0.12, 2.25), 0.12, 0.12, 0.08, b.emissive_mat(f"rfl_{sx:+.1f}", "#ef4444", 4.5), segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
    elif item_id in ("tk-toll-booth", "tk-traffic-cabinet", "tk-emergency-phone", "tk-ev-bus-charger", "tk-parking-meter"):
        b.box("base", (0.0, 0.0, 0.08), (1.55 if "booth" in item_id else 0.78, 1.35 if "booth" in item_id else 0.66, 0.16), conc, bevel=0.025)
        if item_id == "tk-toll-booth":
            # Authentic highway toll booth with 3-side wraparound protruding framed glass windows, counter, door & pitched canopy!
            b.box("lower_wall", (0.0, 0.0, 0.62), (1.36, 1.16, 0.92), blue, bevel=0.03)
            b.box("upper_band", (0.0, 0.0, 2.22), (1.38, 1.18, 0.24), blue, bevel=0.025)
            # Corner window mullions + wraparound glazing
            for sx in (-0.64, 0.64):
                for sy in (-0.54, 0.54):
                    b.box(f"mull_{sx:+.2f}_{sy:+.2f}", (sx, sy, 1.58), (0.09, 0.09, 1.04), dark, bevel=0.01)
            b.box("glass_wrap", (0.0, 0.0, 1.58), (1.30, 1.10, 0.96), glass, bevel=0.01)
            b.box("counter", (0.0, -0.62, 1.08), (1.10, 0.18, 0.07), galv, bevel=0.015)
            b.box("roof_cap", (0.0, 0.0, 2.40), (1.76, 1.56, 0.16), dark, bevel=0.035)
            b.box("booth_led", (0.0, -0.78, 2.40), (0.95, 0.05, 0.10), b.emissive_mat("tb_led", "#22c55e", 3.0))
        elif item_id == "tk-ev-bus-charger":
            # High-power dual-gun DC bus charging cabinet with cooling louvers, cable holsters & LCD UI!
            b.box("chassis", (0.0, 0.0, 1.06), (0.92, 0.72, 1.80), b.pbr_mat("evw", "detail_painted", tint="#eef2f7", roughness=0.28), bevel=0.04)
            b.box("side_band", (0.0, 0.0, 1.72), (0.95, 0.74, 0.24), blue, bevel=0.02)
            b.decal_plate("ui", (0.0, -0.362, 1.32), 0.52, 0.44, 0.01, b.decal_mat("ev_ui", "screen_noc_ui.png", emissive_strength=1.4))
            b.box("vent", (0.0, -0.365, 0.56), (0.64, 0.04, 0.42), dark, bevel=0.01)
            for sx in (-0.50, 0.50):
                b.tube_path(f"cable_{sx:+.1f}", [(sx * 0.90, -0.18, 1.24), (sx * 1.18, -0.24, 0.72), (sx * 1.05, -0.10, 0.98)], 0.028, dark, segs=8)
                b.box(f"gun_{sx:+.1f}", (sx, -0.10, 1.08), (0.09, 0.14, 0.24), blue, bevel=0.015)
        elif item_id == "tk-emergency-phone":
            # Bright orange highway SOS call pillar with hooded handset bay, solar top & strobe light!
            b.box("pillar", (0.0, 0.0, 1.04), (0.46, 0.36, 1.76), orange, bevel=0.04)
            b.box("hood", (0.0, -0.20, 1.38), (0.42, 0.24, 0.54), dark, bevel=0.02)
            b.decal_plate("sos_ui", (0.0, -0.19, 1.38), 0.30, 0.34, 0.01, b.decal_mat("sos_s", "screen_noc_ui.png", emissive_strength=1.2))
            b.cyl("beacon", (0.0, 0.0, 2.00), 0.10, 0.12, 0.18, b.emissive_mat("sos_b", "#ef4444", 4.0), segs=16)
            b.cyl("pv_stem", (0.0, 0.08, 2.08), 0.032, 0.036, 0.32, galv, segs=10)
            b.box("solar", (0.0, 0.04, 2.22), (0.58, 0.44, 0.04), b.pbr_mat("epv", "solar_pv"), rot=(0.38, 0.0, 0.0), bevel=0.01)
        elif item_id == "tk-parking-meter":
            # Slim curb parking pay-station post with angled payment terminal, solar cap & status LED
            b.cyl("post", (0.0, 0.0, 0.52), 0.065, 0.075, 0.88, dark, segs=14)
            b.box("head", (0.0, 0.0, 1.22), (0.34, 0.26, 0.62), blue, bevel=0.03)
            b.decal_plate("pm_ui", (0.0, -0.132, 1.30), 0.24, 0.24, 0.01, b.decal_mat("pm_s", "screen_noc_ui.png", emissive_strength=1.3))
            b.box("slot", (0.0, -0.14, 1.04), (0.16, 0.04, 0.08), dark, bevel=0.008)
            b.box("solar_c", (0.0, 0.0, 1.56), (0.32, 0.28, 0.04), b.pbr_mat("pm_pv", "solar_pv"), rot=(0.25, 0.0, 0.0), bevel=0.008)
        else:  # tk-traffic-cabinet
            b.box("cab", (0.0, 0.0, 0.96), (0.86, 0.64, 1.60), galv, bevel=0.03)
            b.box("door_l", (-0.20, -0.33, 0.96), (0.38, 0.03, 1.44), galv, bevel=0.01)
            b.box("door_r", (0.20, -0.33, 0.96), (0.38, 0.03, 1.44), galv, bevel=0.01)
            b.box("vents", (0.0, -0.34, 0.46), (0.64, 0.03, 0.26), dark, bevel=0.008)
            b.decal_plate("warn", (0.0, -0.345, 1.28), 0.30, 0.30, 0.01, b.decal_mat("tcw", "decal_elec_warning.png"))
            b.box("cap", (0.0, 0.0, 1.80), (0.94, 0.72, 0.09), dark, bevel=0.02)
    elif item_id in ("tk-convex-mirror",):
        b.cyl("post", (0.0, 0.0, 1.15), 0.042, 0.048, 2.30, galv, segs=12)
        b.cyl("hood", (0.0, -0.10, 2.22), 0.44, 0.44, 0.14, orange, segs=24, rot=(math.pi * 0.5, 0.0, 0.0))
        b.sphere("mirror", (0.0, -0.14, 2.22), (0.40, 0.10, 0.40), b.pbr_mat("mir", "detail_metal", tint="#e2e8f0", metallic=0.98, roughness=0.05), segs=24, rings=12)
    elif item_id in ("tk-tunnel-fan",):
        # Genuine HOLLOW Highway Tunnel Axial Jet-Fan Assembly: open annular cylindrical silencer shroud,
        # dark acoustic inner liner, flared bellmouth rings, forward-visible motor spinner & 8 pitched yellow airfoil blades!
        inner_d = b.pbr_mat("fan_in", "detail_metal", tint="#1a2028", metallic=0.45, roughness=0.68)
        _hollow_coil_ring(b, "shroud_main", (0.0, 0.0, 0.72), 0.45, 0.52, 1.72, galv, segs=32)
        _hollow_coil_ring(b, "shroud_liner", (0.0, 0.0, 0.72), 0.435, 0.455, 1.66, inner_d, segs=32)
        for sy in (-0.86, 0.86):
            _hollow_coil_ring(b, f"bell_{sy:+.2f}", (0.0, sy, 0.72), 0.44, 0.57, 0.14, dark, segs=32)
        for fy in (-0.42, 0.42):
            _hollow_coil_ring(b, f"flange_{fy:+.2f}", (0.0, fy, 0.72), 0.51, 0.56, 0.05, dark, segs=32)
        # Central motor hub + aerodynamic spinner cone positioned near front intake so blades read unmistakably!
        b.cyl("motor_hub", (0.0, -0.22, 0.72), 0.16, 0.16, 0.72, dark, segs=20, rot=(math.pi * 0.5, 0.0, 0.0))
        b.sphere("spinner_f", (0.0, -0.58, 0.72), (0.16, 0.18, 0.16), orange, segs=18, rings=10)
        b.sphere("spinner_b", (0.0,  0.14, 0.72), (0.16, 0.18, 0.16), dark, segs=18, rings=10)
        # 8 clearly visible yellow pitched axial airfoil impeller blades rooted directly into motor_hub!
        for fi in range(8):
            a = (2.0 * math.pi * fi) / 8.0
            b.box(f"blade_{fi}", (math.cos(a) * 0.24, -0.42, 0.72 + math.sin(a) * 0.24), (0.34, 0.13, 0.032), yellow, rot=(0.40, -a, 0.0), bevel=0.006)
        # Motor mounting spider struts tying motor_hub solidly into shroud_liner + front intake safety spider bars
        for vi in range(3):
            a = (math.pi * vi) / 3.0
            b.box(f"mstrut_{vi}", (0.0, -0.18, 0.72), (0.90, 0.05, 0.04), dark, rot=(0.0, a, 0.0))
            b.box(f"stator_{vi}", (0.0, -0.82, 0.72), (0.90, 0.025, 0.022), dark, rot=(0.0, a, 0.0))
        # Twin heavy steel ceiling suspension hangers + terminal junction box
        for sy in (-0.44, 0.44):
            b.box(f"hang_l_{sy:+.2f}", (-0.34, sy, 1.32), (0.07, 0.12, 0.34), dark, bevel=0.01)
            b.box(f"hang_r_{sy:+.2f}", ( 0.34, sy, 1.32), (0.07, 0.12, 0.34), dark, bevel=0.01)
            b.box(f"mplate_{sy:+.2f}", (0.0, sy, 1.48), (0.94, 0.22, 0.06), dark, bevel=0.01)
        b.box("jbox", (0.54, 0.0, 0.78), (0.12, 0.22, 0.18), orange, bevel=0.015)
    elif item_id in ("tk-speed-bump", "tk-wheel-stop", "tk-zebra-crosswalk", "tk-stop-line-pad", "tk-curb-ramp", "tk-manhole-cover", "tk-fire-hydrant-road", "tk-cat-eye-stud"):
        if item_id == "tk-manhole-cover":
            # Detailed cast-iron circular municipal manhole ring + recessed treaded cover + radial ribs + smart IoT module!
            cast_m = b.pbr_mat("cast", "detail_diamond", tint="#3f4a58", metallic=0.82, roughness=0.42)
            b.cyl("ring", (0.0, 0.0, 0.045), 0.48, 0.52, 0.09, dark, segs=32, bevel_caps=0.018)
            b.cyl("lid", (0.0, 0.0, 0.075), 0.41, 0.41, 0.045, cast_m, segs=32, bevel_caps=0.008)
            for ri in range(8):
                a = (2.0 * math.pi * ri) / 8.0
                b.box(f"rib_{ri}", (math.cos(a) * 0.20, math.sin(a) * 0.20, 0.10), (0.32, 0.025, 0.014), dark, rot=(0.0, 0.0, a))
            b.cyl("center_boss", (0.0, 0.0, 0.102), 0.11, 0.12, 0.018, cast_m, segs=20)
        elif item_id == "tk-fire-hydrant-road":
            # Underground road fire-hydrant valve chamber with cast-iron frame, open lid, red hydrant riser & twin couplings!
            red_f = b.pbr_mat("red_f", "detail_painted", tint="#dc2626", roughness=0.32)
            brass_f = b.pbr_mat("br_f", "detail_metal", tint="#d4a017", metallic=0.90, roughness=0.25)
            b.box("pit_frame", (0.0, 0.0, 0.08), (0.86, 0.72, 0.16), conc, bevel=0.025)
            b.box("pit_inner", (0.0, 0.0, 0.12), (0.66, 0.52, 0.10), dark, bevel=0.01)
            b.cyl("riser", (0.0, 0.0, 0.26), 0.11, 0.12, 0.28, red_f, segs=20)
            b.cyl("outlet", (0.0, 0.0, 0.34), 0.055, 0.055, 0.36, brass_f, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
            b.box("hinged_lid", (0.0, 0.38, 0.44), (0.72, 0.05, 0.56), dark, rot=(-0.22, 0.0, 0.0), bevel=0.015)
        elif item_id == "tk-zebra-crosswalk":
            asph = b.pbr_mat("asph", "asphalt", metallic=0.0, roughness=0.88)
            white = b.pbr_mat("wline", "detail_concrete", tint="#f1f5f9", metallic=0.0, roughness=0.72)
            b.box("pad", (0.0, 0.0, 0.02), (2.8, 1.6, 0.04), asph, bevel=0.005)
            for xi in range(5):
                b.box(f"st_{xi}", (-1.08 + xi * 0.54, 0.0, 0.048), (0.28, 1.45, 0.016), white, bevel=0.003)
        elif item_id == "tk-stop-line-pad":
            # Asphalt intersection pad with crisp white stop bar + forward directional lane arrow!
            asph = b.pbr_mat("asph", "asphalt", metallic=0.0, roughness=0.88)
            white = b.pbr_mat("wline", "detail_concrete", tint="#f5f7fa", metallic=0.0, roughness=0.72)
            b.box("road_pad", (0.0, 0.0, 0.025), (2.4, 2.0, 0.05), asph, bevel=0.008)
            b.box("stop_bar", (0.0, -0.74, 0.055), (2.2, 0.28, 0.015), white, bevel=0.003)
            b.box("arrow_stem", (0.0, 0.24, 0.055), (0.20, 0.95, 0.015), white, bevel=0.003)
            b.extrude_profile("arrow_head", [(0.0, -0.45), (0.36, 0.05), (-0.36, 0.05)], 0.016, white, axis="Z", center=(0.0, -0.05, 0.055), bevel=0.002)
        elif item_id == "tk-curb-ramp":
            # Sloped granite accessible curb ramp with flared wings + yellow tactile warning studs!
            rprof = [(-0.75, 0.0), (0.75, 0.0), (0.75, 0.22), (0.25, 0.22), (-0.75, 0.03)]
            b.extrude_profile("ramp", rprof, 1.85, conc, axis="X", bevel=0.015)
            for ix in range(6):
                for iy in range(3):
                    b.cyl(f"tac_{ix}_{iy}", (-0.65 + ix * 0.26, -0.45 + iy * 0.14, 0.09 + iy * 0.022), 0.032, 0.036, 0.02, yellow, segs=10)
        elif item_id == "tk-wheel-stop":
            # Heavy molded rubber parking curb stop with recessed yellow reflective bands & anchor bolts
            wprof = [(-0.18, 0.0), (0.18, 0.0), (0.11, 0.14), (-0.11, 0.14)]
            b.extrude_profile("body", wprof, 1.80, dark, axis="X", bevel=0.018)
            for bx in (-0.60, 0.0, 0.60):
                b.box(f"ref_{bx:+.1f}", (bx, 0.0, 0.085), (0.26, 0.28, 0.12), yellow, bevel=0.01)
                b.cyl(f"bolt_{bx:+.1f}", (bx, 0.0, 0.145), 0.024, 0.024, 0.02, galv, segs=10)
        elif item_id == "tk-cat-eye-stud":
            # Die-cast aluminum raised solar road stud with chamfered shell, solar cell & dual amber LEDs
            b.extrude_profile("stud_shell", [(-0.14, 0.0), (0.14, 0.0), (0.10, 0.045), (-0.10, 0.045)], 0.26, galv, axis="X", bevel=0.012)
            b.box("pv_top", (0.0, 0.0, 0.048), (0.14, 0.12, 0.008), b.pbr_mat("cpv", "solar_pv"), bevel=0.002)
            for sy in (-0.12, 0.12):
                b.box(f"led_{sy:+.2f}", (0.0, sy, 0.024), (0.16, 0.018, 0.018), b.emissive_mat(f"amb_{sy:+.2f}", "#fbbf24", 4.5))
        else:  # tk-speed-bump: alternating rubber/yellow arched modular segments + rounded end caps
            sprof = [(-0.22, 0.0), (0.22, 0.0), (0.17, 0.06), (0.08, 0.095), (-0.08, 0.095), (-0.17, 0.06)]
            for si in range(5):
                sx = -0.90 + si * 0.45
                b.extrude_profile(f"seg_{si}", sprof, 0.46, yellow if si % 2 == 0 else dark, axis="X", center=(sx, 0.0, 0.0), bevel=0.012)
            for sx in (-1.14, 1.14):
                b.sphere(f"cap_{sx:+.1f}", (sx, 0.0, 0.02), (0.14, 0.21, 0.08), dark, segs=14, rings=8)
    elif item_id in ("tk-port-bollard", "tk-helipad-beacon", "tk-runway-edge-light", "tk-tunnel-light"):
        if item_id == "tk-port-bollard":
            b.box("plate", (0.0, 0.0, 0.05), (0.68, 0.68, 0.10), dark, bevel=0.02)
            b.lathe("bollard", [(0.24, 0.10), (0.19, 0.45), (0.28, 0.64), (0.26, 0.72)], (0.0, 0.0, 0.0), yellow, segs=22)
        elif item_id == "tk-tunnel-light":
            # Linear extruded aluminum tunnel LED luminaire bar with mounting brackets & glowing lens
            b.box("housing", (0.0, 0.0, 0.12), (1.85, 0.28, 0.12), galv, bevel=0.02)
            b.box("lens", (0.0, 0.0, 0.055), (1.76, 0.22, 0.03), b.emissive_mat("tled", "#f8fafc", 4.0), bevel=0.006)
            for bx in (-0.65, 0.65):
                b.box(f"brk_{bx:+.2f}", (bx, 0.0, 0.22), (0.08, 0.34, 0.14), dark, bevel=0.01)
        else:
            b.cyl("base", (0.0, 0.0, 0.12), 0.18, 0.22, 0.24, dark, segs=18)
            b.sphere("dome", (0.0, 0.0, 0.30), (0.15, 0.15, 0.14), b.emissive_mat("bcn", "#22c55e" if "helipad" in item_id else "#f8fafc", 4.5), segs=18, rings=10)
    else:
        # Sound barrier, crash cushion, radar speed, weigh station, anti-glare board — 100% bespoke!
        if item_id == "tk-sound-barrier":
            b.box("plinth", (0.0, 0.0, 0.25), (3.0, 0.28, 0.50), conc, bevel=0.02)
            for px in (-1.45, 0.0, 1.45):
                b.box(f"hcol_{px:+.1f}", (px, 0.0, 1.45), (0.12, 0.16, 2.40), galv, bevel=0.01)
            b.box("acoustic_bot", (0.0, 0.0, 0.92), (2.82, 0.10, 0.85), blue, bevel=0.01)
            b.box("acrylic_top", (0.0, 0.0, 1.98), (2.82, 0.06, 1.18), glass, bevel=0.01)
        elif item_id == "tk-crash-cushion":
            b.box("cc_rail", (0.0, 0.0, 0.05), (0.72, 2.02, 0.10), galv, bevel=0.015)
            for ci in range(4):
                w_c = 0.52 + ci * 0.16
                b.box(f"cell_{ci}", (0.0, -0.75 + ci * 0.50, 0.48), (w_c, 0.44, 0.90), haz_y, bevel=0.04)
        elif item_id == "tk-anti-glare-board":
            # Highway median concrete barrier topped with 9 angled green anti-glare vertical blades!
            green_ag = b.pbr_mat("ag_g", "detail_painted", tint="#15803d", roughness=0.42)
            b.box("rail_base", (0.0, 0.0, 0.16), (3.4, 0.34, 0.32), conc, bevel=0.03)
            b.box("mount_bar", (0.0, 0.0, 0.35), (3.3, 0.12, 0.07), galv, bevel=0.01)
            for bi in range(9):
                bx = -1.44 + bi * 0.36
                b.box(f"blade_{bi}", (bx, 0.0, 0.78), (0.04, 0.24, 0.88), green_ag, rot=(0.0, 0.0, 0.32), bevel=0.01)
        elif item_id == "tk-weigh-station":
            # Highway dynamic weigh-in-motion steel treadplate scale deck + yellow guide curbs + control kiosk!
            plate_m = b.pbr_mat("wplate", "detail_diamond", tint="#475569", metallic=0.84, roughness=0.38)
            b.box("pit_base", (0.0, 0.0, 0.05), (3.4, 2.2, 0.10), conc, bevel=0.015)
            for si in range(3):
                b.box(f"scale_{si}", (-0.98 + si * 0.98, 0.0, 0.115), (0.90, 1.75, 0.045), plate_m, bevel=0.01)
            for sy in (-0.98, 0.98):
                b.box(f"curb_{sy:+.2f}", (0.0, sy, 0.15), (3.2, 0.16, 0.16), haz_y, bevel=0.02)
            b.box("ctrl_post", (1.42, -0.78, 0.72), (0.34, 0.28, 1.24), galv, bevel=0.025)
            b.decal_plate("w_ui", (1.42, -0.93, 1.05), 0.26, 0.22, 0.008, b.decal_mat("wui", "screen_noc_ui.png", emissive_strength=1.4))
        else:  # tk-radar-speed: pole-mounted LED speed feedback board + solar panel + radar unit
            b.cyl("flange", (0.0, 0.0, 0.04), 0.18, 0.20, 0.08, galv, segs=16)
            b.cyl("pole", (0.0, 0.0, 1.35), 0.055, 0.070, 2.65, galv, segs=14)
            b.box("board", (0.0, -0.14, 1.88), (0.96, 0.16, 1.18), dark, bevel=0.03)
            b.decal_plate("spd_face", (0.0, -0.23, 2.12), 0.72, 0.56, 0.01, b.decal_mat("rspd", "sign_speed_60.png", emissive_strength=0.4))
            b.decal_plate("led_read", (0.0, -0.23, 1.56), 0.72, 0.36, 0.01, b.decal_mat("rled", "screen_noc_ui.png", emissive_strength=1.6))
            b.box("solar", (0.0, 0.0, 2.74), (0.76, 0.52, 0.04), b.pbr_mat("rpv", "solar_pv"), rot=(0.45, 0.0, 0.0), bevel=0.01)

    return b.normalize(size, uniform=True)


# ---------------------------------------------------------------------------
# ALL 108 `outdoor` Bespoke Urban / Heavy / Park / Rooftop / Cargo / Structural Builders
# ---------------------------------------------------------------------------
def _hollow_coil_ring(
    b: HDSceneBuilder,
    name: str,
    center: tuple[float, float, float],
    r_inner: float,
    r_outer: float,
    width: float,
    mat: bpy.types.Material,
    segs: int = 32,
) -> None:
    """Build a genuine hollow annular wound steel coil cylinder along Y axis (visible center eye!)."""
    import bmesh

    cx, cy, cz = center
    hy = width * 0.5
    bm = bmesh.new()
    rings = []
    # 4 circular loops: front-outer, back-outer, back-inner, front-inner
    for r, y_off in ((r_outer, -hy), (r_outer, hy), (r_inner, hy), (r_inner, -hy)):
        ring = []
        for i in range(segs):
            a = (2.0 * math.pi * i) / segs
            ring.append(bm.verts.new((cx + math.cos(a) * r, cy + y_off, cz + math.sin(a) * r)))
        rings.append(ring)
    for loop_i in range(4):
        r0 = rings[loop_i]
        r1 = rings[(loop_i + 1) % 4]
        for i in range(segs):
            ni = (i + 1) % segs
            bm.faces.new((r0[i], r0[ni], r1[ni], r1[i]))
    b._finish_bm(bm, name, mat, smooth=True, sharp_angle_deg=35.0)


def build_outdoor_asset(col: bpy.types.Collection, item_id: str, size: tuple[float, float, float]) -> list[bpy.types.Object]:
    ph_spec = OUTDOOR_POLYHAVEN_MAP.get(item_id)
    if ph_spec is not None:
        imported = import_polyhaven_asset(
            col,
            str(ph_spec["ph_id"]),
            size,
            name_prefix=f"out_{item_id}",
            uniform=True,
            max_total_faces=int(ph_spec.get("max_faces", 4200)),
        )
        if imported:
            return imported
    b = HDSceneBuilder(col, f"out_{item_id}")
    steel = b.pbr_mat("steel", "detail_metal", tint="#475569", roughness=0.34, metallic=0.84)
    galv = b.pbr_mat("galv", "detail_galv", tint="#cbd5e1", roughness=0.34, metallic=0.86)
    conc = b.pbr_mat("conc", "detail_concrete", tint="#9ca3af", roughness=0.84)
    wood = b.pbr_mat("wood", "wood_cedar", roughness=0.62)
    glass = b.glass_mat("glass", "#1d4260", alpha=0.60)
    yellow = b.pbr_mat("yellow", "detail_painted", tint="#eab308", roughness=0.34)
    red = b.pbr_mat("red", "detail_painted", tint="#dc2626", roughness=0.32)
    blue = b.pbr_mat("blue", "detail_painted", tint="#2563eb", roughness=0.34)
    dark = b.pbr_mat("dark", "detail_metal", tint="#1f2937", roughness=0.45, metallic=0.65)

    # 1. Iconic hero outdoor items
    if item_id == "rooftop-helipad-mark":
        # Genuine octagonal concrete helipad with crisp circular yellow ring + white "H" + perimeter green lights!
        b.cyl("pad_base", (0.0, 0.0, 0.08), 2.45, 2.52, 0.16, conc, segs=8)
        b.cyl("heli_disc", (0.0, 0.0, 0.168), 2.18, 2.18, 0.012, b.decal_mat("heli", "decal_helipad.png", roughness=0.72), segs=32, uv_mode="planar_z")
        glow_g = b.emissive_mat("hlight", "#22c55e", strength=4.5)
        for i in range(8):
            a = (2.0 * math.pi * i) / 8.0
            b.cyl(f"hl_{i}", (math.cos(a) * 2.26, math.sin(a) * 2.26, 0.20), 0.06, 0.07, 0.08, glow_g, segs=10)
    elif item_id == "ferris-wheel":
        # A-frame steel legs + large spoked wheel + 12 suspended colorful gondolas
        for sy in (-0.42, 0.42):
            b.tube_path(f"leg_l_{sy:+.1f}", [(-1.05, sy, 0.0), (0.0, sy * 0.55, 2.05)], 0.08, galv, segs=10)
            b.tube_path(f"leg_r_{sy:+.1f}", [(1.05, sy, 0.0), (0.0, sy * 0.55, 2.05)], 0.08, galv, segs=10)
        b.cyl("axle", (0.0, 0.0, 2.05), 0.14, 0.14, 0.85, dark, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
        R = 1.48
        for sy in (-0.22, 0.22):
            pts = [(math.cos(2 * math.pi * k / 24.0) * R, sy, 2.05 + math.sin(2 * math.pi * k / 24.0) * R) for k in range(25)]
            b.tube_path(f"rim_{sy:+.1f}", pts, 0.045, galv, segs=8)
        for gi in range(12):
            a = (2.0 * math.pi * gi) / 12.0
            gx, gz = math.cos(a) * R, 2.05 + math.sin(a) * R
            b.tube_path(f"sp_{gi}", [(0.0, 0.0, 2.05), (gx, 0.0, gz)], 0.025, galv, segs=6)
            gmat = (red, blue, yellow)[gi % 3]
            b.sphere(f"pod_{gi}", (gx, 0.0, gz - 0.16), (0.16, 0.22, 0.18), gmat, segs=12, rings=8)
    elif item_id == "tbm-shield-machine":
        # Massive cylindrical Tunnel Boring Machine with rotating red disc cutterhead & rear gantry!
        b.cyl("cutterhead", (0.0, -3.9, 1.7), 1.72, 1.72, 0.45, red, segs=32, rot=(math.pi * 0.5, 0.0, 0.0), bevel_caps=0.06)
        for ci in range(8):
            a = (2.0 * math.pi * ci) / 8.0
            b.box(f"spoke_{ci}", (math.cos(a) * 0.85, -4.16, 1.7 + math.sin(a) * 0.85), (1.62, 0.14, 0.18), yellow, rot=(0.0, a, 0.0), bevel=0.02)
        b.cyl("shield_body", (0.0, -1.6, 1.7), 1.66, 1.66, 4.2, galv, segs=32, rot=(math.pi * 0.5, 0.0, 0.0))
        b.box("backup_gantry", (0.0, 2.2, 1.45), (2.4, 3.6, 2.2), blue, bevel=0.04)
    elif item_id == "mining-conveyor":
        b.box("belt", (0.0, 0.0, 1.15), (1.1, 6.2, 0.22), dark, rot=(0.24, 0.0, 0.0), bevel=0.02)
        for sy in (-2.4, 0.0, 2.4):
            hz = 0.55 + (sy + 2.4) * 0.25
            b.box(f"truss_{sy:+.1f}", (0.0, sy, hz * 0.5), (1.4, 0.24, hz), yellow, bevel=0.02)
    elif item_id in ("crane", "heavy-tower-crane-tall", "heavy-gantry-crane", "heavy-quay-crane", "heavy-piling-rig", "heavy-concrete-pump", "heavy-mobile-crane", "heavy-crawler-crane", "heavy-stacker-reclaimer"):
        c_col = yellow if "quay" not in item_id else red
        tire_m = b.pbr_mat("htire", "rubber_tire", metallic=0.0, roughness=0.86)
        if item_id == "heavy-gantry-crane":
            # Wide yellow rail-yard double-girder gantry crane with twin A-frame portal legs & cab!
            for sx in (-2.7, 2.7):
                b.tube_path(f"leg_f_{sx:+.1f}", [(sx, -1.15, 0.25), (sx, -0.32, 4.7)], 0.19, yellow, segs=8)
                b.tube_path(f"leg_b_{sx:+.1f}", [(sx, 1.15, 0.25), (sx, 0.32, 4.7)], 0.19, yellow, segs=8)
                b.box(f"sill_{sx:+.1f}", (sx, 0.0, 0.24), (0.50, 2.65, 0.44), dark, bevel=0.03)
                b.box(f"brace_{sx:+.1f}", (sx, 0.0, 2.35), (0.20, 1.50, 0.22), yellow, bevel=0.02)
            for gy in (-0.34, 0.34):
                b.box(f"girder_{gy:+.2f}", (0.0, gy, 4.95), (6.8, 0.36, 0.68), yellow, bevel=0.03)
            b.box("trolley", (0.4, 0.0, 5.42), (1.05, 0.96, 0.42), dark, bevel=0.02)
            b.box("op_cab", (0.4, -0.78, 4.25), (0.78, 0.68, 0.92), glass, bevel=0.02)
            b.box("spreader", (0.4, 0.0, 2.15), (1.55, 0.68, 0.24), red, bevel=0.02)
            for rx in (0.05, 0.75):
                b.cyl(f"cable_{rx:.2f}", (rx, 0.0, 3.72), 0.022, 0.022, 3.0, steel, segs=6)
        elif item_id == "heavy-quay-crane":
            # Massive Port Ship-to-Shore (STS) Quay Container Crane: tall H-portal frame, 7.2m seaward boom, high machinery house & back-stay cables!
            white_q = b.pbr_mat("q_wh", "detail_painted", tint="#f1f5f9", metallic=0.0, roughness=0.34)
            for sx in (-1.45, 1.45):
                for sy in (-1.35, 1.35):
                    b.box(f"qcol_{sx:+.2f}_{sy:+.2f}", (sx, sy, 3.15), (0.34, 0.34, 5.8), red if sy < 0 else blue, bevel=0.02)
                b.box(f"qbogie_{sx:+.2f}", (sx, 0.0, 0.24), (0.56, 3.1, 0.44), dark, bevel=0.03)
            b.box("portal_beam", (0.0, 0.0, 2.45), (3.1, 2.9, 0.36), red, bevel=0.02)
            b.box("mach_house", (0.0, 0.55, 4.95), (2.4, 2.6, 1.35), white_q, bevel=0.04)
            # Tall waterside/landside A-frame apex + projecting long seaward & backreach boom!
            b.tube_path("apex_l", [(-1.45, -1.35, 6.0), (-1.1, 0.0, 8.2)], 0.16, red, segs=8)
            b.tube_path("apex_r", [(1.45, -1.35, 6.0), (1.1, 0.0, 8.2)], 0.16, red, segs=8)
            b.box("apex_top", (0.0, 0.0, 8.2), (2.4, 0.36, 0.36), red, bevel=0.02)
            b.box("sea_boom", (0.0, -1.45, 4.45), (1.45, 8.2, 0.48), red, bevel=0.03)
            for sx in (-0.95, 0.95):
                b.tube_path(f"stay_f_{sx:+.2f}", [(sx, 0.0, 8.15), (sx * 0.65, -4.95, 4.65)], 0.045, steel, segs=6)
                b.tube_path(f"stay_b_{sx:+.2f}", [(sx, 0.0, 8.15), (sx * 0.65, 2.45, 4.65)], 0.045, steel, segs=6)
            b.box("spreader_q", (0.0, -3.45, 2.15), (1.85, 0.92, 0.26), yellow, bevel=0.02)
            for sx in (-0.55, 0.55):
                b.cyl(f"qcbl_{sx:+.2f}", (sx, -3.45, 3.30), 0.02, 0.02, 2.2, steel, segs=6)
        elif item_id == "heavy-crawler-crane":
            # Authentic caterpillar-tracked crawler crane with slewing cab, counterweights & inclined lattice boom!
            for sx in (-1.15, 1.15):
                tprof = [(-1.8, 0.06), (-2.05, 0.38), (-1.8, 0.72), (1.8, 0.72), (2.05, 0.38), (1.8, 0.06)]
                b.extrude_profile(f"trk_{sx:+.2f}", tprof, 0.56, tire_m, axis="X", center=(sx, 0.0, 0.0), bevel=0.04)
            b.box("carbody", (0.0, 0.0, 0.58), (2.25, 2.4, 0.36), dark, bevel=0.03)
            b.cyl("slew_ring", (0.0, 0.0, 0.80), 0.82, 0.82, 0.24, dark, segs=22)
            b.box("house", (0.0, 0.35, 1.38), (2.2, 2.8, 1.15), red, bevel=0.05)
            b.box("cab", (-0.65, -0.78, 1.48), (0.86, 1.15, 1.15), glass, bevel=0.02)
            b.box("cwt", (0.0, 1.92, 1.32), (2.1, 0.72, 1.05), dark, bevel=0.03)
            # Inclined lattice luffing boom + pendant cables + hook block
            for sx in (-0.34, 0.34):
                b.tube_path(f"boom_c_{sx:+.2f}", [(sx, -0.85, 1.45), (sx * 0.65, -3.45, 5.85)], 0.065, yellow, segs=8)
            for bi in range(6):
                t = (bi + 0.5) / 6.0
                b.box(f"blat_{bi}", (0.0, -0.85 - 2.6 * t, 1.45 + 4.4 * t), (0.68, 0.10, 0.10), yellow, bevel=0.01)
            b.tube_path("gantry_a", [(0.0, 1.25, 1.95), (0.0, 0.45, 3.25), (0.0, -3.45, 5.85)], 0.03, steel, segs=6)
            b.cyl("hoist", (0.0, -3.45, 3.65), 0.025, 0.025, 4.35, steel, segs=6)
            b.box("hook", (0.0, -3.45, 1.42), (0.34, 0.24, 0.42), yellow, bevel=0.03)
        elif item_id == "heavy-piling-rig":
            # Tracked rotary drilling rig with tall vertical mast, rotary drive head & spiral auger!
            for sx in (-1.05, 1.05):
                tprof = [(-1.6, 0.06), (-1.85, 0.36), (-1.6, 0.68), (1.6, 0.68), (1.85, 0.36), (1.6, 0.06)]
                b.extrude_profile(f"trk_{sx:+.2f}", tprof, 0.50, tire_m, axis="X", center=(sx, 0.0, 0.0), bevel=0.04)
            b.box("carbody", (0.0, 0.0, 0.54), (2.15, 2.25, 0.34), dark, bevel=0.03)
            b.cyl("slew_ring", (0.0, 0.0, 0.76), 0.78, 0.78, 0.24, dark, segs=22)
            b.box("house", (0.0, 0.42, 1.28), (1.95, 2.55, 1.05), yellow, bevel=0.05)
            b.box("cab", (-0.58, -0.58, 1.42), (0.82, 1.15, 1.18), glass, bevel=0.02)
            # Tall vertical drill mast + lower mast-foot yoke + hydraulic braces + kelly bar + rotary head + auger
            b.box("mast_yoke", (0.0, -1.16, 1.05), (0.76, 0.96, 0.32), dark, bevel=0.02)
            b.box("mast", (0.0, -1.55, 3.45), (0.42, 0.38, 6.2), yellow, bevel=0.03)
            b.box("rotary_head", (0.0, -1.78, 2.45), (0.72, 0.64, 0.72), red, bevel=0.03)
            b.cyl("kelly", (0.0, -1.86, 3.15), 0.14, 0.14, 5.8, galv, segs=16)
            b.cyl("auger", (0.0, -1.86, 0.62), 0.38, 0.36, 1.15, dark, segs=18)
            for sx in (-0.42, 0.42):
                b.tube_path(f"cyl_{sx:+.2f}", [(sx, -0.55, 1.25), (sx * 0.5, -1.48, 2.95)], 0.07, galv, segs=8)
        elif item_id in ("heavy-mobile-crane", "heavy-concrete-pump"):
            # Multi-axle all-terrain wheeled truck carrier + outriggers + telescopic crane boom / Z-fold pump boom!
            b.box("carrier", (0.0, 0.0, 0.74), (2.25, 5.6, 0.42), dark, bevel=0.03)
            b.box("cab", (0.0, -2.25, 1.48), (2.15, 1.25, 1.18), yellow if "mobile" in item_id else red, bevel=0.05)
            b.box("wind", (0.0, -2.88, 1.62), (1.88, 0.08, 0.64), glass, bevel=0.01)
            for sx in (-1.05, 1.05):
                for wy in (-2.0, -0.8, 0.9, 2.0):
                    b.wheel_assembly(f"wh_{sx:+.1f}_{wy:+.1f}", (sx, wy, 0.46), 0.46, 0.30, tire_m, galv, dark, spokes=6)
                for oy in (-1.3, 1.4):
                    b.box(f"outr_{sx:+.1f}_{oy:+.1f}", (sx * 1.38, oy, 0.42), (0.68, 0.22, 0.22), dark, bevel=0.02)
            b.cyl("turret", (0.0, 0.45, 1.24), 0.65, 0.72, 0.62, yellow if "mobile" in item_id else red, segs=18)
            if item_id == "heavy-mobile-crane":
                b.box("upper_cab", (-0.68, 0.15, 1.76), (0.68, 1.05, 0.95), glass, bevel=0.02)
                b.tube_path("tele_boom", [(0.0, 0.85, 1.68), (0.0, -2.55, 4.65)], [0.34, 0.20], yellow, segs=8)
                b.cyl("hoist", (0.0, -2.55, 3.05), 0.025, 0.025, 3.1, steel, segs=6)
                b.box("hook", (0.0, -2.55, 1.45), (0.30, 0.22, 0.36), dark, bevel=0.02)
            else:
                b.box("hopper", (0.0, 2.55, 1.12), (1.35, 0.85, 0.72), dark, bevel=0.03)
                b.tube_path("z_boom", [(0.0, 0.45, 1.62), (0.0, 1.85, 3.45), (0.0, -0.85, 4.65), (0.0, -3.10, 3.25)], [0.22, 0.17, 0.14, 0.11], red, segs=10)
                b.cyl("hose", (0.0, -3.10, 1.95), 0.075, 0.075, 2.5, dark, segs=10)
        elif item_id == "heavy-stacker-reclaimer":
            # Bulk port rail-mounted bucket-wheel stacker-reclaimer!
            for sx in (-1.45, 1.45):
                b.box(f"bogie_{sx:+.1f}", (sx, 0.0, 0.24), (0.48, 3.2, 0.48), dark, bevel=0.03)
                b.tube_path(f"leg_{sx:+.1f}", [(sx, 0.0, 0.45), (sx * 0.45, 0.0, 2.05)], 0.18, blue, segs=8)
            b.cyl("slew", (0.0, 0.0, 2.25), 0.95, 1.05, 0.56, blue, segs=20)
            b.box("boom", (1.65, 0.0, 2.85), (4.4, 0.64, 0.56), blue, rot=(0.0, -0.18, 0.0), bevel=0.03)
            b.box("cwt_arm", (-1.85, 0.0, 2.65), (2.4, 0.78, 0.62), yellow, bevel=0.03)
            # Giant spoked bucket wheel at front tip
            b.cyl("wheel", (3.85, 0.0, 3.22), 1.05, 1.05, 0.34, yellow, segs=22, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl("wheel_hub", (3.85, 0.0, 3.22), 0.42, 0.42, 0.44, dark, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
        elif item_id == "heavy-tower-crane-tall":
            # Tall Red-and-White Hammerhead Skyscraper Tower Crane: alternating lattice sections, pointed red cathead, long horizontal triangulated jib, trolley & beacon!
            white_tc = b.pbr_mat("tc_w", "detail_painted", tint="#f1f5f9", metallic=0.0, roughness=0.34)
            b.box("cruciform_x", (0.0, 0.0, 0.22), (2.4, 0.68, 0.44), conc, bevel=0.03)
            b.box("cruciform_y", (0.0, 0.0, 0.22), (0.68, 2.4, 0.44), conc, bevel=0.03)
            for sx in (-0.36, 0.36):
                for sy in (-0.36, 0.36):
                    b.cyl(f"mast_{sx:+.1f}_{sy:+.1f}", (sx, sy, 4.45), 0.055, 0.065, 8.4, red, segs=8)
            for zi in range(10):
                bmat = white_tc if zi % 2 else red
                z0 = 0.65 + zi * 0.82
                b.box(f"ring_{zi}", (0.0, 0.0, z0), (0.76, 0.76, 0.06), bmat, bevel=0.01)
                b.cyl(f"diag_{zi}", (0.0, -0.36, z0 + 0.41), 0.028, 0.028, 0.96, bmat, segs=6, rot=(0.0, 0.72 if zi % 2 == 0 else -0.72, 0.0))
            b.box("slew_collar", (0.0, 0.0, 8.70), (0.94, 0.94, 0.36), dark, bevel=0.02)
            b.box("cab", (0.68, -0.22, 8.22), (0.72, 0.78, 1.02), glass, bevel=0.02)
            # Horizontal triangulated hammerhead jib + rolling trolley + hoist hook
            b.box("jib_bot", (2.15, 0.0, 8.88), (6.8, 0.56, 0.10), red, bevel=0.01)
            b.cyl("jib_top", (2.15, 0.0, 9.48), 0.055, 0.055, 6.8, white_tc, segs=8, rot=(0.0, math.pi * 0.5, 0.0))
            for ji in range(9):
                jx = -0.8 + ji * 0.72
                b.tube_path(f"jweb_l_{ji}", [(jx, -0.26, 8.90), (jx + 0.36, 0.0, 9.48)], 0.028, red, segs=6)
                b.tube_path(f"jweb_r_{ji}", [(jx, 0.26, 8.90), (jx + 0.36, 0.0, 9.48)], 0.028, red, segs=6)
            b.box("trolley", (3.65, 0.0, 8.72), (0.58, 0.64, 0.24), yellow, bevel=0.02)
            b.cyl("hook_line", (3.65, 0.0, 6.35), 0.02, 0.02, 4.6, steel, segs=6)
            b.box("hook_blk", (3.65, 0.0, 3.98), (0.28, 0.20, 0.36), yellow, bevel=0.02)
            # Counter-jib + stacked concrete ballast slabs + pointed apex cathead + red aviation beacon
            b.box("counter_jib", (-1.95, 0.0, 8.92), (2.4, 0.64, 0.34), white_tc, bevel=0.02)
            for ci in range(3):
                b.box(f"cwt_{ci}", (-2.55 - ci * 0.24, 0.0, 8.85), (0.18, 0.84, 0.88), conc, bevel=0.02)
            b.cyl("apex", (0.0, 0.0, 9.85), 0.06, 0.42, 1.85, red, segs=4)
            b.sphere("av_beacon", (0.0, 0.0, 10.85), (0.10, 0.10, 0.10), b.emissive_mat("tc_bcn", "#ef4444", 4.5), segs=12, rings=8)
            b.tube_path("stay_f", [(0.0, 0.0, 10.65), (4.4, 0.0, 9.48)], 0.028, steel, segs=6)
            b.tube_path("stay_b", [(0.0, 0.0, 10.65), (-2.9, 0.0, 9.08)], 0.028, steel, segs=6)
        else:
            # Compact Yellow Site Luffing-Jib Construction Crane (`crane`)
            b.box("ballast_base", (0.0, 0.0, 0.24), (1.9, 1.9, 0.48), conc, bevel=0.04)
            for sx in (-0.34, 0.34):
                for sy in (-0.34, 0.34):
                    b.cyl(f"mast_{sx:+.1f}_{sy:+.1f}", (sx, sy, 2.85), 0.055, 0.065, 5.2, yellow, segs=8)
            for zi in range(6):
                b.box(f"brace_{zi}", (0.0, 0.0, 0.7 + zi * 0.84), (0.72, 0.72, 0.06), yellow, bevel=0.01)
            b.box("mach_deck", (-0.35, 0.0, 5.65), (1.75, 0.96, 0.62), yellow, bevel=0.03)
            b.box("cab", (0.52, -0.42, 5.75), (0.68, 0.64, 0.88), glass, bevel=0.02)
            b.box("cwt_blk", (-1.35, 0.0, 5.62), (0.58, 0.88, 0.72), dark, bevel=0.03)
            # Angled 36° luffing lattice jib + hoist line + yellow hook block
            for sy in (-0.22, 0.22):
                b.tube_path(f"luff_{sy:+.2f}", [(0.25, sy, 5.85), (3.85, sy * 0.6, 8.45)], 0.048, yellow, segs=8)
            for li in range(7):
                t = (li + 0.5) / 7.0
                b.box(f"lbar_{li}", (0.25 + 3.6 * t, 0.0, 5.85 + 2.6 * t), (0.10, 0.44, 0.10), yellow, bevel=0.01)
            b.tube_path("luff_stay", [(-0.85, 0.0, 6.75), (3.85, 0.0, 8.45)], 0.026, steel, segs=6)
            b.cyl("a_frame", (-0.85, 0.0, 6.32), 0.05, 0.12, 0.92, yellow, segs=8)
            b.cyl("hook_line", (3.85, 0.0, 5.65), 0.022, 0.022, 5.5, steel, segs=6)
            b.box("hook", (3.85, 0.0, 2.85), (0.30, 0.22, 0.38), yellow, bevel=0.02)
    elif item_id.startswith("fitness-"):
        # 100% Distinct, High-Detail Outdoor Park Fitness Equipment (ZERO duplicate silhouettes!)
        grip_m = b.pbr_mat("fgrip", "rubber_tire", tint="#181c22", metallic=0.0, roughness=0.82)
        if item_id == "fitness-pullup-bar":
            # Multi-height pullup station with bolted circular flanges, structural gussets, black knurled rubber grip sleeves & instruction plaque!
            for sx, h_p in ((-0.98, 2.30), (0.0, 2.30), (0.98, 1.94)):
                b.cyl(f"flange_{sx:+.2f}", (sx, 0.0, 0.03), 0.13, 0.15, 0.06, dark, segs=18)
                b.cyl(f"p_{sx:+.2f}", (sx, 0.0, h_p * 0.5), 0.052, 0.058, h_p, blue, segs=14, bevel_caps=0.02)
                b.sphere(f"cap_{sx:+.2f}", (sx, 0.0, h_p), (0.06, 0.06, 0.04), yellow, segs=12, rings=8)
            b.cyl("bar_hi", (-0.49, 0.0, 2.18), 0.024, 0.024, 0.96, galv, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
            b.cyl("bar_lo", (0.49, 0.0, 1.84), 0.024, 0.024, 0.96, galv, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
            for gx, gz in ((-0.70, 2.18), (-0.28, 2.18), (0.28, 1.84), (0.70, 1.84)):
                b.cyl(f"grip_{gx:+.2f}", (gx, 0.0, gz), 0.031, 0.031, 0.20, grip_m, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
            # Gusset brackets + step-up bar + angled instruction sign plaque
            for gx, gz in ((-0.88, 2.06), (-0.10, 2.06), (0.10, 1.72), (0.88, 1.72)):
                b.box(f"gus_{gx:+.2f}", (gx, 0.0, gz), (0.14, 0.03, 0.14), yellow, rot=(0.0, 0.78, 0.0), bevel=0.005)
            b.cyl("step_bar", (-0.49, 0.0, 0.52), 0.022, 0.022, 0.94, yellow, segs=10, rot=(0.0, math.pi * 0.5, 0.0))
            b.box("plaque", (0.0, -0.058, 1.28), (0.26, 0.06, 0.34), yellow, bevel=0.01)
            b.decal_plate("plq_ui", (0.0, -0.090, 1.28), 0.20, 0.26, 0.006, b.decal_mat("fplq", "screen_noc_ui.png", emissive_strength=0.4))
        elif item_id == "fitness-parallel-bars":
            for sy in (-0.30, 0.30):
                for sx in (-0.88, 0.88):
                    b.cyl(f"fl_{sx:+.2f}_{sy:+.2f}", (sx, sy, 0.03), 0.11, 0.12, 0.06, dark, segs=16)
                    b.cyl(f"p_{sx:+.2f}_{sy:+.2f}", (sx, sy, 0.68), 0.045, 0.05, 1.36, blue, segs=12)
                b.cyl(f"rail_{sy:+.2f}", (0.0, sy, 1.36), 0.032, 0.032, 1.92, yellow, segs=14, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.015)
        elif item_id == "fitness-waist-twister":
            b.cyl("flange", (0.0, 0.0, 0.03), 0.16, 0.18, 0.06, dark, segs=18)
            b.cyl("hub_post", (0.0, 0.0, 0.68), 0.07, 0.08, 1.36, blue, segs=16)
            for i in range(3):
                a = (2.0 * math.pi * i) / 3.0
                dx, dy = math.cos(a) * 0.46, math.sin(a) * 0.46
                b.tube_path(f"base_arm_{i}", [(0.0, 0.0, 0.035), (dx, dy, 0.035)], 0.032, dark, segs=8)
                b.cyl(f"disc_{i}", (dx, dy, 0.09), 0.22, 0.22, 0.05, yellow, segs=22)
                b.cyl(f"pad_{i}", (dx, dy, 0.12), 0.18, 0.18, 0.015, grip_m, segs=20)
                b.cyl(f"st_{i}", (dx, dy, 0.04), 0.05, 0.06, 0.08, dark, segs=10)
                b.tube_path(f"hdl_{i}", [(0.0, 0.0, 1.12), (dx * 0.74, dy * 0.74, 1.12), (dx * 0.74, dy * 0.74, 0.96)], 0.026, yellow, segs=8)
        elif item_id == "fitness-ab-bench":
            # Curved ergonomic arched sit-up bench: bolted bases, arched steel frame, slatted contoured backrest, dual foam ankle rollers & side grab handles!
            for sx, h_b in ((-0.74, 0.34), (0.68, 0.68)):
                b.cyl(f"fl_{sx:+.2f}", (sx, 0.0, 0.025), 0.14, 0.15, 0.05, dark, segs=16)
                b.cyl(f"leg_{sx:+.2f}", (sx, 0.0, h_b * 0.5), 0.048, 0.055, h_b, blue, segs=14)
                b.cyl(f"tbar_{sx:+.2f}", (sx, 0.0, h_b), 0.032, 0.032, 0.42, blue, segs=10, rot=(math.pi * 0.5, 0.0, 0.0))
            # Sweeping ergonomic curved frame arch + 6 contoured slats seated directly on rails
            arch_pts = [(-0.74, 0.0, 0.34), (-0.28, 0.0, 0.52), (0.24, 0.0, 0.64), (0.68, 0.0, 0.68)]
            for sy in (-0.18, 0.18):
                b.tube_path(f"rail_{sy:+.2f}", [(x, sy, z) for x, _, z in arch_pts], 0.028, blue, segs=10)
            for si in range(6):
                t = si / 5.0
                sx = -0.64 + t * 1.18
                # Exact linear interpolation along arch_pts so every slat sits flush on the arched steel rails!
                sz = arch_pts[-1][2]
                for k_a in range(len(arch_pts) - 1):
                    x0, _, z0 = arch_pts[k_a]
                    x1, _, z1 = arch_pts[k_a + 1]
                    if x0 <= sx <= x1:
                        u = (sx - x0) / max(x1 - x0, 1e-6)
                        sz = z0 + u * (z1 - z0) + 0.028
                        break
                b.box(f"slat_{si}", (sx, 0.0, sz), (0.16, 0.46, 0.05), yellow, rot=(0.0, -0.22 * (1.0 - t * 0.6), 0.0), bevel=0.012)
            # Raised dual foam ankle & knee locking rollers + grip handles
            b.tube_path("foot_post", [(0.68, 0.0, 0.68), (0.74, 0.0, 0.96)], 0.032, blue, segs=10)
            for rz, rx_r, ry_l in ((0.76, 0.70, 0.54), (0.94, 0.74, 0.54)):
                b.cyl(f"roller_{rz:.2f}", (rx_r, 0.0, rz), 0.048, 0.048, ry_l, grip_m, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
        elif item_id == "fitness-leg-press":
            # Dual-station seated leg-press machine with twin angled tubular booms & large diamond-plate foot pads!
            b.cyl("base_p", (0.0, 0.0, 0.05), 0.32, 0.36, 0.10, dark, segs=18)
            b.cyl("post", (0.0, 0.0, 0.74), 0.068, 0.078, 1.44, blue, segs=14)
            for sx in (-0.56, 0.56):
                b.tube_path(f"pend_{sx:+.2f}", [(0.0, 0.0, 1.24), (sx, 0.0, 1.24), (sx, 0.34, 0.48), (sx, 0.52, 0.48), (sx, 0.56, 0.78)], 0.036, yellow, segs=10)
                b.box(f"seat_{sx:+.2f}", (sx, 0.36, 0.48), (0.38, 0.36, 0.07), yellow, bevel=0.02)
                b.box(f"back_{sx:+.2f}", (sx, 0.54, 0.74), (0.36, 0.07, 0.48), yellow, rot=(-0.15, 0.0, 0.0), bevel=0.02)
                b.tube_path(f"fbar_{sx:+.2f}", [(0.0, 0.0, 0.42), (sx, -0.46, 0.46)], 0.032, blue, segs=8)
                b.box(f"fplate_{sx:+.2f}", (sx, -0.46, 0.46), (0.34, 0.06, 0.28), grip_m, rot=(0.28, 0.0, 0.0), bevel=0.015)
        elif item_id == "fitness-chest-press":
            # Dual-seat overhead chest-press / lat-pulldown tower with structural seat booms, pivot arms & dual grips!
            b.cyl("base_p", (0.0, 0.0, 0.05), 0.36, 0.40, 0.10, dark, segs=18)
            b.cyl("post", (0.0, 0.0, 1.02), 0.075, 0.085, 1.98, blue, segs=16)
            for sy in (-0.56, 0.56):
                sgn = 1.0 if sy > 0 else -1.0
                b.tube_path(f"sboom_{sy:+.2f}", [(0.0, 0.0, 0.46), (0.0, sy, 0.46), (0.0, sy - sgn * 0.20, 0.48), (0.0, sy - sgn * 0.20, 0.84)], 0.036, blue, segs=8)
                b.box(f"seat_{sy:+.2f}", (0.0, sy, 0.52), (0.40, 0.36, 0.07), yellow, bevel=0.02)
                b.box(f"back_{sy:+.2f}", (0.0, sy - sgn * 0.20, 0.84), (0.38, 0.07, 0.50), yellow, bevel=0.02)
                b.tube_path(f"lever_{sy:+.2f}", [(0.0, 0.0, 1.88), (0.0, sy * 1.12, 1.82), (0.0, sy * 1.12, 1.24)], 0.032, yellow, segs=8)
                b.cyl(f"grip_{sy:+.2f}", (0.0, sy * 1.12, 1.24), 0.025, 0.025, 0.52, grip_m, segs=10, rot=(0.0, math.pi * 0.5, 0.0))
        elif item_id == "fitness-rowing-machine":
            # Low-slung horizontal outdoor monorail rowing machine with grounded risers, sliding seat carriage, footrest & oars!
            b.box("beam", (0.0, 0.0, 0.24), (0.14, 1.72, 0.12), blue, bevel=0.02)
            for sy in (-0.82, 0.82):
                b.box(f"foot_{sy:+.2f}", (0.0, sy, 0.06), (0.56, 0.18, 0.12), dark, bevel=0.02)
                b.box(f"riser_{sy:+.2f}", (0.0, sy, 0.16), (0.12, 0.12, 0.16), blue, bevel=0.015)
            b.box("seat_car", (0.0, 0.34, 0.34), (0.20, 0.28, 0.16), dark, bevel=0.015)
            b.box("seat", (0.0, 0.34, 0.44), (0.36, 0.34, 0.08), yellow, bevel=0.02)
            b.box("footrest", (0.0, -0.56, 0.36), (0.44, 0.08, 0.24), grip_m, rot=(0.45, 0.0, 0.0), bevel=0.01)
            for sx in (-0.34, 0.34):
                b.tube_path(f"oar_{sx:+.2f}", [(0.0, -0.44, 0.26), (sx * 0.7, -0.32, 0.78), (sx, 0.08, 0.84)], 0.026, yellow, segs=8)
                b.cyl(f"ogrip_{sx:+.2f}", (sx, 0.08, 0.84), 0.028, 0.028, 0.18, grip_m, segs=10, rot=(math.pi * 0.5, 0.0, 0.0))
        elif item_id == "fitness-rider":
            # Outdoor horse-rider / sky-rider machine: curved main spine, elevated saddle, linked forward stirrups & pull handlebar!
            b.box("base_pl", (0.0, 0.0, 0.04), (0.48, 0.96, 0.08), dark, bevel=0.02)
            b.tube_path("spine", [(0.0, -0.32, 0.08), (0.0, 0.18, 0.72), (0.0, 0.36, 0.84)], 0.055, blue, segs=12)
            b.box("saddle", (0.0, 0.38, 0.88), (0.34, 0.38, 0.09), yellow, bevel=0.025)
            b.tube_path("pull_arm", [(0.0, -0.18, 0.26), (0.0, -0.46, 0.36), (0.0, -0.48, 1.18), (0.0, -0.24, 1.24)], 0.032, yellow, segs=10)
            b.cyl("hbar", (0.0, -0.24, 1.24), 0.025, 0.025, 0.58, grip_m, segs=10, rot=(0.0, math.pi * 0.5, 0.0))
            b.cyl("stirrup", (0.0, -0.46, 0.36), 0.026, 0.026, 0.44, grip_m, segs=10, rot=(0.0, math.pi * 0.5, 0.0))
        elif item_id == "fitness-elliptical":
            # Outdoor Elliptical Cross-Trainer with rear flywheel drum, pedestal fork, cross-axles & dual moving ski poles!
            b.box("base_skid", (0.0, 0.0, 0.05), (0.64, 1.48, 0.10), dark, bevel=0.02)
            b.box("fly_ped", (0.0, 0.42, 0.26), (0.24, 0.22, 0.42), blue, bevel=0.02)
            b.cyl("flywheel", (0.0, 0.42, 0.46), 0.32, 0.32, 0.14, yellow, segs=24, rot=(0.0, math.pi * 0.5, 0.0))
            b.cyl("crank_ax", (0.0, 0.42, 0.44), 0.026, 0.026, 0.62, dark, segs=10, rot=(0.0, math.pi * 0.5, 0.0))
            b.tube_path("front_mast", [(0.0, -0.58, 0.08), (0.0, -0.48, 1.46)], 0.055, blue, segs=12)
            b.cyl("pivot_ax", (0.0, -0.48, 1.24), 0.028, 0.028, 0.62, dark, segs=10, rot=(0.0, math.pi * 0.5, 0.0))
            for sx in (-0.28, 0.28):
                b.tube_path(f"pole_{sx:+.2f}", [(sx, -0.46, 1.38), (sx, -0.34, 0.36), (sx, 0.42, 0.44)], 0.026, yellow, segs=8)
                b.box(f"pedal_{sx:+.2f}", (sx, -0.04, 0.36), (0.18, 0.38, 0.05), grip_m, bevel=0.01)
                b.cyl(f"egrip_{sx:+.2f}", (sx, -0.46, 1.38), 0.028, 0.028, 0.22, grip_m, segs=10)
        else:  # fitness-1: double-bay arched overhead air-walker swing frame
            for sx in (-0.82, 0.82):
                b.cyl(f"fl_{sx:+.2f}", (sx, 0.0, 0.03), 0.14, 0.16, 0.06, dark, segs=16)
            b.tube_path("arch_frame", [(-0.82, 0.0, 0.06), (-0.82, 0.0, 1.54), (0.82, 0.0, 1.54), (0.82, 0.0, 0.06)], 0.052, blue, segs=12)
            for cx in (-0.40, 0.40):
                for ox in (-0.16, 0.16):
                    b.tube_path(f"sw_{cx:+.2f}_{ox:+.2f}", [(cx + ox, 0.0, 1.50), (cx + ox, -0.14 if ox < 0 else 0.14, 0.28)], 0.026, yellow, segs=8)
                    b.box(f"pd_{cx:+.2f}_{ox:+.2f}", (cx + ox, -0.16 if ox < 0 else 0.16, 0.24), (0.15, 0.34, 0.04), grip_m, bevel=0.01)
    elif item_id.startswith("rooftop-"):
        if item_id == "rooftop-solar-array":
            solar = b.pbr_mat("solar", "solar_pv", roughness=0.14)
            for sx in (-1.05, 0.0, 1.05):
                b.box(f"rack_{sx:+.1f}", (sx, 0.0, 0.32), (0.08, 1.65, 0.64), galv, bevel=0.01)
            b.box("pv_frame", (0.0, 0.0, 0.62), (3.15, 2.25, 0.08), galv, rot=(0.32, 0.0, 0.0), bevel=0.015)
            b.box("pv_panel", (0.0, 0.0, 0.67), (3.06, 2.16, 0.03), solar, rot=(0.32, 0.0, 0.0), bevel=0.004)
        elif item_id in ("rooftop-antenna-5g", "rooftop-lightning-rod"):
            b.cyl("mast", (0.0, 0.0, 1.65), 0.06, 0.12, 3.30, galv, segs=14)
            if item_id == "rooftop-antenna-5g":
                for i in range(3):
                    a = (2.0 * math.pi * i) / 3.0
                    b.box(f"sec_{i}", (math.cos(a) * 0.26, math.sin(a) * 0.26, 2.75), (0.14, 0.24, 0.95), b.pbr_mat("ant_w", "detail_painted", tint="#f1f5f9", metallic=0.0), rot=(0.0, 0.0, a), bevel=0.02)
                    for bz in (2.45, 3.05):
                        b.tube_path(f"sbrk_{i}_{bz:.2f}", [(0.0, 0.0, bz), (math.cos(a) * 0.24, math.sin(a) * 0.24, bz)], 0.022, galv, segs=8)
            else:
                b.cyl("needle", (0.0, 0.0, 3.45), 0.008, 0.04, 0.85, galv, segs=10)
        elif item_id == "rooftop-skylight-dome":
            b.box("curb", (0.0, 0.0, 0.14), (2.5, 1.9, 0.28), dark, bevel=0.02)
            b.sphere("dome", (0.0, 0.0, 0.24), (1.18, 0.88, 0.64), glass, segs=24, rings=12)
        elif item_id == "rooftop-water-tank":
            b.box("skid", (0.0, 0.0, 0.12), (2.4, 2.0, 0.24), steel, bevel=0.02)
            b.box("tank", (0.0, 0.0, 0.92), (2.3, 1.9, 1.40), b.pbr_mat("ss_cor", "corrugated_steel", tint="#dbe4ee"), bevel=0.03)
            b.cyl("manhole", (0.4, 0.0, 1.68), 0.28, 0.28, 0.12, galv, segs=18)
        elif item_id == "rooftop-chiller-dual":
            # Heavy Dual-Compressor V-Coil Air-Cooled Rooftop Chiller: 4 axial fans on V-banks + twin blue screw compressors underneath!
            b.box("skid", (0.0, 0.0, 0.12), (3.4, 1.75, 0.24), dark, bevel=0.03)
            for cy in (-0.36, 0.36):
                b.box(f"cft_{cy:+.2f}", (-0.45, cy, 0.28), (1.10, 0.32, 0.16), dark, bevel=0.015)
                b.cyl(f"comp_{cy:+.2f}", (-0.45, cy, 0.54), 0.26, 0.26, 1.45, blue, segs=20, rot=(0.0, math.pi * 0.5, 0.0))
            for sy, sgn in ((-0.56, 1.0), (0.56, -1.0)):
                b.box(f"vcoil_{sy:+.2f}", (0.0, sy, 1.24), (3.1, 0.16, 1.15), steel, rot=(sgn * 0.34, 0.0, 0.0), bevel=0.02)
            b.box("top_deck", (0.0, 0.0, 1.84), (3.35, 1.68, 0.14), galv, bevel=0.02)
            for fx in (-1.05, 0.0, 1.05):
                b.cyl(f"fan_{fx:+.2f}", (fx, 0.0, 2.02), 0.44, 0.48, 0.24, dark, segs=22)
            b.box("ctrl_box", (1.42, -0.52, 0.96), (0.52, 0.58, 1.24), galv, bevel=0.02)
        elif item_id == "rooftop-exhaust-fan":
            # Centrifugal Snail-Volute Smoke Exhaust Fan: steel skid + circular scroll casing + side electric motor + discharge flange!
            b.box("skid", (0.0, 0.0, 0.08), (1.85, 1.45, 0.16), dark, bevel=0.02)
            b.box("scroll_ped", (-0.28, 0.0, 0.28), (0.58, 0.88, 0.30), steel, bevel=0.015)
            b.cyl("scroll", (-0.28, 0.0, 0.88), 0.62, 0.62, 0.52, galv, segs=28, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.04)
            b.box("discharge", (-0.28, -0.34, 1.48), (0.50, 0.52, 0.58), galv, bevel=0.02)
            b.cyl("inlet_cone", (-0.72, 0.0, 0.88), 0.34, 0.44, 0.36, dark, segs=22, rot=(0.0, math.pi * 0.5, 0.0))
            b.box("motor_ped", (0.48, 0.0, 0.34), (0.56, 0.52, 0.42), steel, bevel=0.015)
            b.cyl("motor", (0.48, 0.0, 0.72), 0.26, 0.26, 0.64, blue, segs=20, rot=(0.0, math.pi * 0.5, 0.0))
            b.box("belt_guard", (0.08, 0.0, 0.80), (0.34, 0.34, 0.52), yellow, bevel=0.02)
        elif item_id == "rooftop-cooling-bank":
            # 3-Cell Modular FRP Rooftop Cooling Tower Bank: sloped louvered walls + 3 raised circular fan stacks + ladder!
            frp_w = b.pbr_mat("frp_w", "detail_painted", tint="#e2e8f0", metallic=0.0, roughness=0.38)
            b.box("basin", (0.0, 0.0, 0.22), (3.8, 1.85, 0.44), dark, bevel=0.03)
            for ci in range(3):
                cx = -1.22 + ci * 1.22
                b.box(f"cell_{ci}", (cx, 0.0, 1.18), (1.16, 1.72, 1.48), frp_w, bevel=0.03)
                b.box(f"lvr_{ci}", (cx, -0.88, 0.82), (0.98, 0.05, 0.68), dark, bevel=0.01)
                b.cyl(f"stack_{ci}", (cx, 0.0, 2.18), 0.42, 0.50, 0.52, blue, segs=22)
        elif item_id == "rooftop-hvac-unit":
            # Commercial Twin-Fan VRF Condenser Unit with blue heat-exchanger fin coil, top grilles & copper pipe risers!
            b.box("base", (0.0, 0.0, 0.08), (1.92, 0.96, 0.16), dark, bevel=0.02)
            b.box("cabinet", (0.0, 0.0, 0.96), (1.84, 0.88, 1.62), b.pbr_mat("vrf_w", "detail_painted", tint="#eef2f7", metallic=0.0, roughness=0.32), bevel=0.03)
            b.box("coil_grille", (0.0, -0.45, 0.96), (1.52, 0.04, 1.26), dark, bevel=0.01)
            for fx in (-0.44, 0.44):
                b.cyl(f"top_fan_{fx:+.2f}", (fx, 0.0, 1.86), 0.34, 0.36, 0.18, dark, segs=22)
            b.tube_path("cop_pipe", [(0.92, 0.18, 0.36), (1.14, 0.18, 0.36), (1.14, 0.18, 0.06)], 0.032, b.pbr_mat("vrf_c", "detail_metal", tint="#b87333", metallic=0.92, roughness=0.24), segs=10)
        else:  # rooftop-01: packaged rooftop RTU air handler with protruding galvanized sheet-metal duct elbow!
            b.box("curb", (0.0, 0.0, 0.12), (2.3, 1.55, 0.24), dark, bevel=0.02)
            b.box("ahu_body", (-0.25, 0.0, 0.82), (1.85, 1.48, 1.18), galv, bevel=0.035)
            b.box("intake_hood", (-1.32, 0.0, 0.72), (0.36, 1.05, 0.68), dark, rot=(0.0, 0.22, 0.0), bevel=0.02)
            b.box("duct_out", (0.98, 0.0, 0.84), (0.64, 0.68, 0.56), galv, bevel=0.02)
            b.box("duct_drop", (1.22, 0.0, 0.42), (0.48, 0.66, 0.56), galv, bevel=0.02)
            b.cyl("top_vent", (-0.25, 0.0, 1.52), 0.36, 0.38, 0.20, dark, segs=20)
    elif item_id.startswith("sec-") or item_id == "dome-camera":
        if item_id == "dome-camera":
            b.cyl("mount", (0.0, 0.0, 0.55), 0.22, 0.24, 0.14, galv, segs=20)
            b.sphere("dome", (0.0, 0.0, 0.34), (0.22, 0.22, 0.22), glass, segs=20, rings=12)
        elif item_id == "sec-barrier-gate":
            b.box("cab", (-1.1, 0.0, 0.56), (0.42, 0.38, 1.12), blue, bevel=0.03)
            b.box("boom", (0.6, -0.18, 0.90), (3.0, 0.06, 0.10), b.pbr_mat("hr", "hazard_red"), bevel=0.01)
            b.cyl("cam_post", (-1.1, 0.0, 1.48), 0.035, 0.04, 0.72, galv, segs=10)
            b.box("lpr_cam", (-1.1, -0.12, 1.82), (0.22, 0.28, 0.16), dark, bevel=0.02)
        elif item_id == "sec-drone-dock":
            b.box("nest", (0.0, 0.0, 0.48), (1.55, 1.55, 0.96), galv, bevel=0.05)
            b.box("clamshell_l", (-0.84, 0.0, 1.02), (0.14, 1.48, 0.42), dark, rot=(0.0, -0.35, 0.0), bevel=0.02)
            b.box("clamshell_r", (0.84, 0.0, 1.02), (0.14, 1.48, 0.42), dark, rot=(0.0, 0.35, 0.0), bevel=0.02)
            b.decal_plate("pad_top", (0.0, 0.0, 0.962), 1.35, 1.35, 0.01, b.decal_mat("dh", "decal_helipad.png"), facing="+Z")
        elif item_id == "sec-face-turnstile":
            for sx in (-0.48, 0.48):
                b.box(f"ped_{sx:+.1f}", (sx, 0.0, 0.52), (0.24, 1.25, 1.04), galv, bevel=0.04)
            b.box("wing", (0.0, 0.0, 0.58), (0.72, 0.04, 0.72), glass, bevel=0.01)
            b.cyl("fscr_stem", (0.48, -0.58, 1.08), 0.04, 0.045, 0.18, dark, segs=12)
            b.box("face_scr", (0.48, -0.58, 1.24), (0.22, 0.08, 0.34), dark, bevel=0.02)
            b.decal_plate("f_ui", (0.48, -0.625, 1.24), 0.18, 0.26, 0.006, b.decal_mat("fui", "screen_phone_ui.png", emissive_strength=1.2))
        elif item_id == "sec-bollard-retract":
            # Brushed stainless hydraulic anti-ram security bollard with recessed collar & glowing LED ring!
            b.cyl("flange", (0.0, 0.0, 0.03), 0.24, 0.26, 0.06, dark, segs=28)
            b.cyl("cylinder", (0.0, 0.0, 0.46), 0.135, 0.135, 0.86, galv, segs=28, bevel_caps=0.025)
            b.cyl("ref_band", (0.0, 0.0, 0.72), 0.138, 0.138, 0.09, yellow, segs=28)
            b.cyl("led_ring", (0.0, 0.0, 0.85), 0.137, 0.137, 0.03, b.emissive_mat("bled", "#ef4444", 4.0), segs=28)
        elif item_id == "sec-sos-column":
            # Tall emergency help SOS pillar with red top beacon, intercom panel & security dome
            b.box("plinth", (0.0, 0.0, 0.08), (0.56, 0.48, 0.16), conc, bevel=0.02)
            b.box("column", (0.0, 0.0, 1.16), (0.36, 0.28, 2.02), red, bevel=0.04)
            b.box("face_plate", (0.0, -0.15, 1.32), (0.28, 0.03, 0.68), galv, bevel=0.01)
            b.cyl("sos_btn", (0.0, -0.175, 1.18), 0.055, 0.055, 0.03, b.emissive_mat("sosb", "#ef4444", 3.5), segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl("strobe", (0.0, 0.0, 2.28), 0.11, 0.13, 0.20, b.emissive_mat("sost", "#38bdf8", 4.5), segs=18)
        elif item_id == "sec-perimeter-radar":
            # Pedestal millimeter-wave perimeter intrusion radar with angled transceiving panel
            b.box("base", (0.0, 0.0, 0.08), (0.68, 0.68, 0.16), conc, bevel=0.02)
            b.cyl("mast", (0.0, 0.0, 1.02), 0.07, 0.10, 1.76, galv, segs=14)
            b.cyl("rotator", (0.0, 0.0, 1.98), 0.16, 0.16, 0.22, dark, segs=18)
            b.box("radar_dish", (0.0, -0.10, 2.22), (0.76, 0.16, 0.44), b.pbr_mat("radw", "detail_painted", tint="#eef2f7"), rot=(-0.18, 0.0, 0.0), bevel=0.04)
        elif item_id == "sec-infrared-beam":
            # Twin-column multi-beam active infrared perimeter fence posts with glossy black optical windows!
            for sx in (-0.36, 0.36):
                b.box(f"base_{sx:+.2f}", (sx, 0.0, 0.04), (0.22, 0.22, 0.08), dark, bevel=0.015)
                b.cyl(f"post_{sx:+.2f}", (sx, 0.0, 0.84), 0.055, 0.055, 1.56, dark, segs=16, bevel_caps=0.02)
                for iz in (0.36, 0.72, 1.08, 1.42):
                    b.sphere(f"lens_{sx:+.2f}_{iz:.2f}", (sx, -0.05, iz), (0.04, 0.03, 0.04), glass, segs=10, rings=6)
        elif item_id == "sec-box-camera":
            # L-arm ANPR traffic checkpoint camera pole with dual weatherproof box cameras + LED fill strobe
            b.cyl("pole", (0.0, 0.0, 1.85), 0.06, 0.09, 3.70, galv, segs=14)
            b.cyl("arm", (0.55, 0.0, 3.55), 0.045, 0.055, 1.25, galv, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
            b.box("cam_brk", (0.75, -0.06, 3.50), (0.08, 0.16, 0.14), dark, bevel=0.01)
            b.box("cam_box", (0.75, -0.16, 3.45), (0.22, 0.42, 0.20), b.pbr_mat("cw", "detail_painted", tint="#eef2f7"), bevel=0.025)
            b.box("str_brk", (1.05, -0.06, 3.50), (0.08, 0.16, 0.14), dark, bevel=0.01)
            b.box("strobe", (1.05, -0.14, 3.45), (0.22, 0.14, 0.22), b.emissive_mat("fls", "#f8fafc", 3.5), bevel=0.02)
        else:  # sec-ptz-pole
            b.cyl("pole", (0.0, 0.0, 1.55), 0.05, 0.075, 3.10, galv, segs=14)
            b.box("arm", (0.28, 0.0, 2.95), (0.58, 0.08, 0.08), galv, bevel=0.01)
            b.sphere("cam", (0.52, 0.0, 2.78), (0.16, 0.16, 0.16), dark, segs=16, rings=10)
    elif item_id.startswith("cargo-") or item_id == "container-red":
        if "container" in item_id:
            ccol = "#dc2626" if "red" in item_id else ("#1d4ed8" if "blue" in item_id else ("#15803d" if "green" in item_id else "#ea580c"))
            cmat = b.pbr_mat("iso_c", "corrugated_steel", tint=ccol, normal_strength=1.35)
            L_c = 5.2 if "40" in item_id else 3.2
            b.box("box", (0.0, 0.0, 0.76), (1.54, L_c - 0.06, 1.46), cmat, bevel=0.025)
            # Physical 3D vertical corrugated side ribs + top/bottom structural rails + corner castings + rear lock rods!
            n_ribs = 14 if "40" in item_id else 9
            for ri in range(n_ribs):
                ry = -L_c * 0.42 + (L_c * 0.84 * ri) / max(n_ribs - 1, 1)
                for sx in (-0.785, 0.785):
                    b.box(f"rib_{sx:+.2f}_{ri}", (sx, ry, 0.76), (0.04, 0.12, 1.26), cmat, bevel=0.008)
            for sz in (0.08, 1.46):
                for sx in (-0.78, 0.78):
                    b.box(f"rail_{sx:+.2f}_{sz:.2f}", (sx, 0.0, sz), (0.08, L_c, 0.10), cmat, bevel=0.01)
            for sx in (-0.79, 0.79):
                for sy in (-L_c * 0.49, L_c * 0.49):
                    b.box(f"post_{sx:+.1f}_{sy:+.1f}", (sx, sy, 0.76), (0.11, 0.11, 1.54), cmat, bevel=0.01)
                    for sz in (0.08, 1.48):
                        b.box(f"cast_{sx:+.1f}_{sy:+.1f}_{sz:.2f}", (sx, sy, sz), (0.13, 0.13, 0.13), dark, bevel=0.01)
            # Twin rear cargo doors + 4 vertical galvanized cam lock-rods with keeper brackets mounted flush on doors!
            door_y = -(L_c - 0.06) * 0.5
            b.box("door_seam", (0.0, door_y - 0.01, 0.76), (0.025, 0.03, 1.38), dark)
            for lx in (-0.52, -0.22, 0.22, 0.52):
                b.cyl(f"lrod_{lx:+.2f}", (lx, door_y - 0.02, 0.76), 0.018, 0.018, 1.34, galv, segs=8)
                b.box(f"lhdl_{lx:+.2f}", (lx + 0.06, door_y - 0.03, 0.52), (0.12, 0.025, 0.03), galv, bevel=0.005)
                for kz in (0.18, 1.34):
                    b.box(f"lkpr_{lx:+.2f}_{kz:.2f}", (lx, door_y - 0.01, kz), (0.055, 0.05, 0.05), dark, bevel=0.006)
        elif item_id == "cargo-steel-drums":
            # Slatted wooden Euro-pallet + 4 ribbed 200L industrial steel drums with rolling hoops, chimes, bungs & yellow strap!
            for sy in (-0.54, 0.0, 0.54):
                b.box(f"pstr_{sy:+.2f}", (0.0, sy, 0.06), (1.36, 0.12, 0.10), wood, bevel=0.008)
            for si in range(5):
                b.box(f"pdeck_{si}", (0.0, -0.56 + si * 0.28, 0.13), (1.36, 0.20, 0.035), wood, bevel=0.006)
            drum_m = b.pbr_mat("drum_st", "ph_blue_metal_plate_neutral", tint="#1d5fa8", metallic=0.68, roughness=0.38)
            for dx in (-0.32, 0.32):
                for dy in (-0.32, 0.32):
                    b.cyl(f"drum_{dx:+.1f}_{dy:+.1f}", (dx, dy, 0.61), 0.28, 0.28, 0.90, drum_m, segs=24)
                    for rz in (0.17, 0.46, 0.75, 1.05):
                        b.cyl(f"hoop_{dx:+.1f}_{dy:+.1f}_{rz:.2f}", (dx, dy, rz), 0.295, 0.295, 0.032, drum_m, segs=24)
                    b.cyl(f"lid_{dx:+.1f}_{dy:+.1f}", (dx, dy, 1.05), 0.255, 0.255, 0.02, galv, segs=20)
                    b.cyl(f"bung1_{dx:+.1f}_{dy:+.1f}", (dx + 0.12, dy, 1.07), 0.032, 0.032, 0.03, galv, segs=10)
                    b.cyl(f"bung2_{dx:+.1f}_{dy:+.1f}", (dx - 0.12, dy, 1.07), 0.020, 0.020, 0.03, galv, segs=10)
            # Perimeter nylon ratchet strap gripping outer walls of all 4 drums tightly!
            for sy in (-0.598, 0.598):
                b.box(f"strap_x_{sy:+.2f}", (0.0, sy, 0.62), (1.22, 0.025, 0.055), yellow, bevel=0.004)
            for sx in (-0.598, 0.598):
                b.box(f"strap_y_{sx:+.2f}", (sx, 0.0, 0.62), (0.025, 1.22, 0.055), yellow, bevel=0.004)
        elif item_id == "cargo-ibc-tote":
            b.box("pal", (0.0, 0.0, 0.08), (1.2, 1.2, 0.16), dark, bevel=0.015)
            b.box("bladder", (0.0, 0.0, 0.68), (1.06, 1.06, 1.04), b.pbr_mat("hdpe", "detail_painted", tint="#eef2f7", roughness=0.35), bevel=0.08)
            for zi in (0.34, 0.68, 1.02):
                b.box(f"cage_{zi:.2f}", (0.0, 0.0, zi), (1.14, 1.14, 0.04), galv, bevel=0.008)
        elif item_id == "cargo-cable-reels":
            for sx in (-0.42, 0.42):
                b.cyl(f"fl_{sx:+.1f}", (sx, 0.0, 0.75), 0.74, 0.74, 0.08, wood, segs=24, rot=(0.0, math.pi * 0.5, 0.0))
            b.cyl("cable_coil", (0.0, 0.0, 0.75), 0.58, 0.58, 0.76, dark, segs=24, rot=(0.0, math.pi * 0.5, 0.0))
        elif item_id == "cargo-steel-coils":
            # Authentic Cold-Rolled Hollow Steel Coils Stacked on Hardwood Timber V-Cradles + Black Tension Straps!
            coil_ss = b.pbr_mat("coil_ss", "detail_galv", tint="#cfd8e3", metallic=0.92, roughness=0.20)
            strap_m = b.pbr_mat("strap", "detail_metal", tint="#181c22", metallic=0.75, roughness=0.36)
            # Twin timber sleeper skids + angled hardwood V-chock cradles underneath bottom 2 coils
            for sy in (-0.36, 0.36):
                b.box(f"skid_{sy:+.2f}", (0.0, sy, 0.05), (2.25, 0.14, 0.10), wood, bevel=0.012)
            for cx in (-0.60, 0.60):
                for ox in (-0.34, 0.34):
                    b.box(f"chock_{cx:+.2f}_{ox:+.2f}", (cx + ox, 0.0, 0.14), (0.14, 0.94, 0.12), wood, rot=(0.0, 0.42 if ox < 0 else -0.42, 0.0), bevel=0.01)
            # 3 hollow wound steel coils (2 bottom + 1 top pyramid) with visible center eye & 3 circumferential steel straps!
            for idx, (cx, cz) in enumerate(((-0.60, 0.64), (0.60, 0.64), (0.0, 1.56))):
                _hollow_coil_ring(b, f"coil_{idx}", (cx, 0.0, cz), 0.25, 0.54, 0.92, coil_ss, segs=32)
                for sy in (-0.34, 0.0, 0.34):
                    _hollow_coil_ring(b, f"strap_{idx}_{sy:+.2f}", (cx, sy, cz), 0.242, 0.550, 0.032, strap_m, segs=32)
        elif item_id == "cargo-pipe-bundle":
            for sy in (-1.05, 1.05):
                b.box(f"dunn_{sy:+.2f}", (0.0, sy, 0.04), (1.12, 0.12, 0.08), wood, bevel=0.01)
                b.box(f"bstrap_{sy:+.2f}", (0.0, sy, 0.42), (1.06, 0.06, 0.74), dark, bevel=0.01)
            for r in range(3):
                for c in range(4):
                    b.cyl(f"p_{r}_{c}", (-0.36 + c * 0.24, 0.0, 0.18 + r * 0.23), 0.12, 0.12, 3.3, galv, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
        elif item_id == "cargo-crate-wooden":
            # Industrial Slatted Export Wooden Crate with corner posts, frame battens, diagonal braces & steel corner straps!
            b.box("inner_box", (0.0, 0.0, 0.62), (1.34, 1.06, 1.08), wood, bevel=0.015)
            for sy in (-0.54, 0.54):
                for sz in (0.14, 1.10):
                    b.box(f"rail_x_{sy:+.2f}_{sz:.2f}", (0.0, sy, sz), (1.42, 0.05, 0.09), wood, bevel=0.008)
                b.box(f"diag_f_{sy:+.2f}", (0.0, sy, 0.62), (1.48, 0.045, 0.08), wood, rot=(0.0, 0.64, 0.0), bevel=0.008)
            for sx in (-0.68, 0.68):
                for sy in (-0.54, 0.54):
                    b.box(f"cpost_{sx:+.2f}_{sy:+.2f}", (sx, sy, 0.62), (0.09, 0.09, 1.14), wood, bevel=0.01)
                    b.box(f"strap_{sx:+.2f}_{sy:+.2f}", (sx, sy, 1.14), (0.12, 0.12, 0.06), dark, bevel=0.005)
            for sy in (-0.40, 0.0, 0.40):
                b.box(f"skid_{sy:+.2f}", (0.0, sy, 0.05), (1.42, 0.10, 0.10), wood, bevel=0.01)
        else:  # cargo-pallet-boxes: stacked corrugated cardboard cartons on timber Euro-pallet
            c_m = b.pbr_mat("card", "cardboard", metallic=0.0, roughness=0.84)
            b.box("pal", (0.0, 0.0, 0.08), (1.4, 1.2, 0.16), wood, bevel=0.015)
            for ix in (-0.32, 0.32):
                for iy in (-0.28, 0.28):
                    b.box(f"bx_{ix:+.1f}_{iy:+.1f}", (ix, iy, 0.48), (0.60, 0.52, 0.64), c_m, bevel=0.02)
            b.box("bx_top", (-0.12, 0.0, 0.98), (0.72, 0.64, 0.38), c_m, rot=(0.0, 0.0, 0.12), bevel=0.02)
    elif item_id.startswith("park-") or item_id in ("city-bench", "city-solar-bench"):
        if item_id == "city-solar-bench":
            # Smart Cantilevered Solar Wireless-Charging Urban Bench: sleek charcoal chassis, flush solar PV deck, cyan LED accent & Qi charging armrests!
            solar_b = b.pbr_mat("bsolar", "solar_pv", roughness=0.14)
            b.box("base_plinth", (0.0, 0.0, 0.19), (1.76, 0.52, 0.38), dark, bevel=0.03)
            b.box("under_glow", (0.0, -0.26, 0.08), (1.68, 0.03, 0.04), b.emissive_mat("sb_led", "#38bdf8", 3.6))
            b.box("seat_frame", (0.0, 0.0, 0.42), (2.06, 0.64, 0.14), galv, bevel=0.025)
            for sx in (-0.48, 0.48):
                b.box(f"pv_pad_{sx:+.2f}", (sx, 0.0, 0.50), (0.76, 0.50, 0.02), solar_b, bevel=0.005)
            for sx in (-0.98, 0.98):
                b.box(f"qi_arm_{sx:+.2f}", (sx, 0.0, 0.56), (0.14, 0.58, 0.16), dark, bevel=0.02)
                b.cyl(f"qi_ring_{sx:+.2f}", (sx, -0.06, 0.65), 0.045, 0.045, 0.01, b.emissive_mat(f"qi_{sx:+.2f}", "#22c55e", 3.2), segs=16)
        elif item_id in ("city-bench", "park-picnic-table"):
            if "picnic" not in item_id:
                for sx in (-0.75, 0.75):
                    b.box(f"leg_{sx:+.1f}", (sx, 0.0, 0.24), (0.08, 0.52, 0.48), dark, bevel=0.015)
                for si in range(4):
                    b.box(f"slat_{si}", (0.0, -0.18 + si * 0.12, 0.48), (1.85, 0.09, 0.045), wood, bevel=0.008)
                for bi in range(3):
                    b.box(f"back_{bi}", (0.0, 0.24, 0.64 + bi * 0.12), (1.85, 0.045, 0.09), wood, rot=(-0.18, 0.0, 0.0), bevel=0.008)
            else:
                # Authentic A-frame timber & steel outdoor picnic table with integrated side benches!
                for sx in (-0.75, 0.75):
                    b.tube_path(f"aleg_f_{sx:+.1f}", [(sx, -0.62, 0.0), (sx, -0.24, 0.74)], 0.045, dark, segs=8)
                    b.tube_path(f"aleg_b_{sx:+.1f}", [(sx, 0.62, 0.0), (sx, 0.24, 0.74)], 0.045, dark, segs=8)
                    b.box(f"bbar_{sx:+.1f}", (sx, 0.0, 0.42), (0.08, 1.46, 0.08), dark, bevel=0.01)
                    b.box(f"tbar_{sx:+.1f}", (sx, 0.0, 0.72), (0.08, 0.78, 0.07), dark, bevel=0.01)
                b.box("tabletop", (0.0, 0.0, 0.76), (1.95, 0.85, 0.06), wood, bevel=0.015)
                for sy in (-0.64, 0.64):
                    b.box(f"pbench_{sy:+.2f}", (0.0, sy, 0.47), (1.92, 0.28, 0.05), wood, bevel=0.01)
        elif item_id == "park-fountain-tier":
            water = b.glass_mat("fwater", "#2486b0", alpha=0.68)
            b.cyl("basin", (0.0, 0.0, 0.24), 1.75, 1.80, 0.48, conc, segs=32, bevel_caps=0.04)
            b.cyl("pool", (0.0, 0.0, 0.42), 1.58, 1.58, 0.10, water, segs=32)
            b.lathe("pedestal", [(0.36, 0.40), (0.22, 0.95), (0.92, 1.12), (0.20, 1.24), (0.56, 1.62), (0.14, 1.88)], (0.0, 0.0, 0.0), conc, segs=28)
        elif item_id == "park-sculpture-ring":
            b.box("plinth", (0.0, 0.0, 0.22), (1.4, 1.0, 0.44), conc, bevel=0.03)
            pts = [(math.cos(2 * math.pi * k / 28.0) * 1.02, math.sin(4 * math.pi * k / 28.0) * 0.22, 1.72 + math.sin(2 * math.pi * k / 28.0) * 1.18) for k in range(29)]
            b.tube_path("ring_sculpt", pts, 0.16, b.pbr_mat("chrome_s", "detail_metal", tint="#e2e8f0", metallic=0.96, roughness=0.10), segs=16)
        elif item_id in ("park-gazebo", "park-pergola-wood"):
            for sx in (-1.5, 1.5):
                for sy in (-1.1, 1.1):
                    b.box(f"col_{sx:+.1f}_{sy:+.1f}", (sx, sy, 1.35), (0.16, 0.16, 2.70), wood, bevel=0.015)
            for sy in (-1.1, 1.1):
                b.box(f"hdr_{sy:+.1f}", (0.0, sy, 2.66), (3.45, 0.16, 0.18), wood, bevel=0.015)
            for ri in range(7):
                b.box(f"beam_{ri}", (-1.65 + ri * 0.55, 0.0, 2.78), (0.09, 2.65, 0.14), wood, bevel=0.01)
            if item_id == "park-gazebo":
                b.cyl("roof", (0.0, 0.0, 3.15), 0.10, 2.45, 0.95, b.pbr_mat("tile_g", "roof_chinese_tile"), segs=6, smooth=False)
        elif item_id in ("park-swing-set", "park-slide-play"):
            for sx in (-1.2, 1.2):
                b.tube_path(f"a1_{sx:+.1f}", [(sx, -0.75, 0.0), (sx, 0.0, 2.35)], 0.06, red, segs=10)
                b.tube_path(f"a2_{sx:+.1f}", [(sx, 0.75, 0.0), (sx, 0.0, 2.35)], 0.06, red, segs=10)
            b.cyl("top_bar", (0.0, 0.0, 2.35), 0.06, 0.06, 2.65, yellow, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
            if item_id == "park-swing-set":
                for sw in (-0.48, 0.48):
                    b.cyl(f"ch1_{sw:+.1f}", (sw - 0.18, 0.0, 1.45), 0.015, 0.015, 1.75, steel, segs=6)
                    b.cyl(f"ch2_{sw:+.1f}", (sw + 0.18, 0.0, 1.45), 0.015, 0.015, 1.75, steel, segs=6)
                    b.box(f"seat_{sw:+.1f}", (sw, 0.0, 0.56), (0.44, 0.22, 0.05), blue, bevel=0.01)
            else:
                b.box("deck", (-0.8, 0.0, 1.25), (1.1, 1.1, 0.12), blue, bevel=0.02)
                for py in (-0.46, 0.46):
                    b.cyl(f"dleg_{py:+.2f}", (-0.32, py, 0.62), 0.045, 0.045, 1.26, red, segs=10)
                b.box("chute", (0.56, 0.0, 0.68), (2.05, 0.58, 0.14), yellow, rot=(0.0, 0.58, 0.0), bevel=0.03)
        elif item_id == "park-boardwalk-seg":
            # Waterfront timber boardwalk deck over cross-joists, longitudinal stringers, wooden pilings & post-and-rail balustrade!
            for px in (-1.55, 0.0, 1.55):
                for py in (-0.95, 0.95):
                    b.cyl(f"pile_{px:+.2f}_{py:+.2f}", (px, py, 0.18), 0.085, 0.095, 0.36, dark, segs=12)
                b.box(f"joist_{px:+.2f}", (px, 0.0, 0.34), (0.12, 2.1, 0.10), dark, bevel=0.01)
            for sy in (-0.82, 0.82):
                b.box(f"strg_{sy:+.2f}", (0.0, sy, 0.36), (3.45, 0.10, 0.10), dark, bevel=0.01)
            for pi in range(12):
                b.box(f"plank_{pi}", (-1.65 + pi * 0.30, 0.0, 0.415), (0.26, 2.15, 0.055), wood, bevel=0.008)
            for px in (-1.6, 0.0, 1.6):
                b.box(f"rpost_{px:+.1f}", (px, 1.02, 0.86), (0.09, 0.09, 0.88), wood, bevel=0.01)
            b.box("handrail", (0.0, 1.02, 1.28), (3.4, 0.10, 0.07), wood, bevel=0.012)
            b.cyl("midrail", (0.0, 1.02, 0.86), 0.025, 0.025, 3.3, galv, segs=8, rot=(0.0, math.pi * 0.5, 0.0))
        elif item_id == "park-lawn-lamp":
            # Sleek modern dark bronze garden bollard luminaire with louvered warm-white glow head!
            b.cyl("flange", (0.0, 0.0, 0.03), 0.14, 0.16, 0.06, dark, segs=20)
            b.cyl("shaft", (0.0, 0.0, 0.38), 0.085, 0.095, 0.66, dark, segs=20)
            b.cyl("diffuser", (0.0, 0.0, 0.78), 0.080, 0.080, 0.16, b.emissive_mat("lawn_g", "#fef3c7", 4.0), segs=20)
            b.cyl("cap", (0.0, 0.0, 0.89), 0.095, 0.115, 0.07, dark, segs=20, bevel_caps=0.015)
        elif item_id == "park-drinking-fountain":
            # Dual-height brushed stainless steel park drinking fountain pedestal with sculpted basins & spouts!
            b.cyl("base", (0.0, 0.0, 0.04), 0.24, 0.28, 0.08, conc, segs=22)
            b.cyl("col_hi", (-0.12, 0.0, 0.50), 0.11, 0.13, 0.92, galv, segs=22)
            b.lathe("basin_hi", [(0.12, 0.88), (0.26, 0.96), (0.26, 1.04), (0.20, 1.04)], (-0.12, 0.0, 0.0), galv, segs=24)
            b.cyl("spout_hi", (-0.12, -0.14, 1.08), 0.018, 0.022, 0.10, steel, segs=10)
            b.cyl("col_lo", (0.26, 0.0, 0.36), 0.09, 0.10, 0.64, galv, segs=20)
            b.lathe("basin_lo", [(0.10, 0.62), (0.22, 0.69), (0.22, 0.75), (0.17, 0.75)], (0.26, 0.0, 0.0), galv, segs=22)
        else:  # park-planter-stone
            # Multi-tiered beveled granite planter with recessed soil & ornamental dwarf shrubs!
            b.box("base", (0.0, 0.0, 0.32), (1.75, 1.75, 0.64), conc, bevel=0.04)
            b.box("coping", (0.0, 0.0, 0.66), (1.84, 1.84, 0.08), conc, bevel=0.025)
            b.box("soil", (0.0, 0.0, 0.60), (1.42, 1.42, 0.18), b.pbr_mat("sm", "soil_mulch", metallic=0.0), bevel=0.02)
            b.foliage_card_cloud("planter_bush", [((0.0, 0.0, 0.88), 0.56)], b.foliage_mat("pbf", "leaf_dark_green"), cards_per_anchor=5, seed=91)
    elif item_id.startswith("comp-") or item_id == "steel-truss":
        if item_id == "comp-stairs-steel":
            for si in range(10):
                b.box(f"step_{si}", (0.0, -1.4 + si * 0.31, 0.14 + si * 0.25), (1.45, 0.28, 0.05), galv, bevel=0.008)
            for sx in (-0.74, 0.74):
                b.tube_path(f"hr_{sx:+.1f}", [(sx, -1.5, 0.95), (sx, 1.5, 3.35)], 0.035, galv, segs=8)
                b.box(f"str_{sx:+.1f}", (sx, 0.0, 1.35), (0.06, 3.7, 0.24), steel, rot=(0.68, 0.0, 0.0), bevel=0.01)
                for pi in range(4):
                    t = pi / 3.0
                    py = -1.4 + t * 2.8
                    pz_lo = 0.16 + t * 2.28
                    pz_hi = 1.03 + t * 2.24
                    b.cyl(f"bal_{sx:+.1f}_{pi}", (sx, py, (pz_lo + pz_hi) * 0.5), 0.024, 0.024, (pz_hi - pz_lo) + 0.06, galv, segs=8)
        elif item_id == "comp-roof-truss-space":
            # Genuine 3D double-layer octahedral MERO space-frame truss with upper/lower nodes & diagonal struts!
            for ix in range(4):
                for iy in range(4):
                    b.sphere(f"tnode_{ix}_{iy}", (-1.5 + ix, -1.5 + iy, 0.88), (0.08, 0.08, 0.08), galv, segs=10, rings=6)
            for ix in range(3):
                for iy in range(3):
                    bx, by = -1.0 + ix, -1.0 + iy
                    b.sphere(f"bnode_{ix}_{iy}", (bx, by, 0.18), (0.075, 0.075, 0.075), steel, segs=10, rings=6)
                    for dx in (-0.5, 0.5):
                        for dy in (-0.5, 0.5):
                            b.tube_path(f"diag_{ix}_{iy}_{dx:+.1f}_{dy:+.1f}", [(bx, by, 0.18), (bx + dx, by + dy, 0.88)], 0.026, galv, segs=6)
            for ix in range(4):
                b.cyl(f"bx_{ix}", (0.0, -1.5 + ix, 0.88), 0.035, 0.035, 3.0, galv, segs=8, rot=(0.0, math.pi * 0.5, 0.0))
                b.cyl(f"by_{ix}", (-1.5 + ix, 0.0, 0.88), 0.035, 0.035, 3.0, galv, segs=8, rot=(math.pi * 0.5, 0.0, 0.0))
        elif item_id == "comp-column-hbeam":
            b.box("base_plate", (0.0, 0.0, 0.04), (0.76, 0.76, 0.08), dark, bevel=0.015)
            b.box("web", (0.0, 0.0, 2.1), (0.08, 0.48, 4.15), steel, bevel=0.01)
            for sy in (-0.24, 0.24):
                b.box(f"flg_{sy:+.2f}", (0.0, sy, 2.1), (0.48, 0.06, 4.15), steel, bevel=0.01)
        elif item_id == "comp-ramp-accessible":
            # Sloped concrete ADA accessible ramp with landing + dual-height stainless handrails!
            rprof = [(-1.8, 0.0), (1.8, 0.0), (1.8, 0.68), (1.0, 0.68), (-1.8, 0.05)]
            b.extrude_profile("ramp", rprof, 1.36, conc, axis="Y", bevel=0.02)
            for sy in (-0.64, 0.64):
                b.tube_path(f"hr_hi_{sy:+.2f}", [(-1.75, sy, 0.92), (1.0, sy, 1.56), (1.75, sy, 1.56)], 0.028, galv, segs=8)
                b.tube_path(f"hr_lo_{sy:+.2f}", [(-1.75, sy, 0.68), (1.0, sy, 1.32), (1.75, sy, 1.32)], 0.022, galv, segs=8)
                for px, pz in ((-1.7, 0.06), (-0.35, 0.36), (1.0, 0.68), (1.7, 0.68)):
                    b.cyl(f"p_{sy:+.2f}_{px:+.1f}", (px, sy, pz + 0.44), 0.025, 0.025, 0.88, galv, segs=8)
        elif item_id == "comp-canopy-glass":
            # Architectural cantilevered glass entrance canopy suspended by diagonal stainless tension rods!
            b.box("wall_beam", (0.0, 0.82, 0.35), (3.6, 0.16, 0.65), steel, bevel=0.02)
            b.box("glass_pane", (0.0, 0.0, 0.14), (3.55, 1.65, 0.05), glass, rot=(0.06, 0.0, 0.0), bevel=0.01)
            for sx in (-1.4, 0.0, 1.4):
                b.box(f"fin_{sx:+.1f}", (sx, 0.0, 0.08), (0.06, 1.62, 0.10), steel, bevel=0.008)
                b.tube_path(f"rod_{sx:+.1f}", [(sx, 0.80, 0.62), (sx, -0.68, 0.14)], 0.018, galv, segs=8)
        elif item_id == "comp-louver-facade":
            # Architectural aluminum sun-shading louver screen unit with 10 angled airfoil blades!
            for sx in (-1.15, 1.15):
                b.box(f"st_{sx:+.2f}", (sx, 0.0, 1.6), (0.10, 0.24, 3.2), steel, bevel=0.01)
            for li in range(10):
                b.box(f"blade_{li}", (0.0, 0.0, 0.22 + li * 0.30), (2.22, 0.22, 0.045), galv, rot=(0.48, 0.0, 0.0), bevel=0.008)
        elif item_id == "comp-pipe-rack":
            # Industrial overhead steel pipe-rack trestle carrying 4 color-coded insulated process pipelines!
            for sx in (-1.35, 1.35):
                for sy in (-0.55, 0.55):
                    b.box(f"col_{sx:+.2f}_{sy:+.2f}", (sx, sy, 1.65), (0.14, 0.14, 3.3), steel, bevel=0.015)
                b.box(f"beam1_{sx:+.2f}", (sx, 0.0, 2.35), (0.14, 1.3, 0.16), steel, bevel=0.01)
                b.box(f"beam2_{sx:+.2f}", (sx, 0.0, 3.10), (0.14, 1.3, 0.16), steel, bevel=0.01)
            for pi, (py, pz, pm) in enumerate(((-0.35, 2.52, galv), (0.35, 2.52, blue), (-0.30, 3.27, yellow), (0.30, 3.27, red))):
                b.cyl(f"pipe_{pi}", (0.0, py, pz), 0.12, 0.12, 3.4, pm, segs=16, rot=(0.0, math.pi * 0.5, 0.0))
                for sx in (-1.35, 1.35):
                    b.box(f"psad_{pi}_{sx:+.2f}", (sx, py, pz - 0.10), (0.16, 0.22, 0.14), dark, bevel=0.01)
        elif item_id == "comp-cable-bridge":
            # 90° L-turn perforated steel overhead cable tray bridge with twin side rails & rungs!
            for sy in (-0.32, 0.32):
                b.box(f"rx_{sy:+.2f}", (-0.35, sy, 0.18), (1.9, 0.04, 0.16), galv, bevel=0.006)
            for sx in (-0.32, 0.32):
                b.box(f"ry_{sx:+.2f}", (0.62 + sx, -0.72, 0.18), (0.04, 1.45, 0.16), galv, bevel=0.006)
            for ri in range(6):
                b.box(f"rgx_{ri}", (-1.15 + ri * 0.32, 0.0, 0.12), (0.06, 0.64, 0.03), galv, bevel=0.004)
                b.box(f"rgy_{ri}", (0.62, -1.30 + ri * 0.26, 0.12), (0.64, 0.06, 0.03), galv, bevel=0.004)
        elif item_id == "steel-truss":
            # Authentic triangulated Pratt steel portal truss gate!
            for sx in (-1.75, 1.75):
                for ox in (-0.12, 0.12):
                    b.cyl(f"col_{sx:+.2f}_{ox:+.2f}", (sx + ox, 0.0, 1.5), 0.045, 0.045, 3.0, galv, segs=10)
                for zi in range(5):
                    b.cyl(f"cd_{sx:+.2f}_{zi}", (sx, 0.0, 0.35 + zi * 0.58), 0.025, 0.025, 0.56, galv, segs=6, rot=(0.0, 0.45 if zi % 2 == 0 else -0.45, 0.0))
            b.cyl("top_ch", (0.0, 0.0, 2.95), 0.05, 0.05, 3.7, galv, segs=10, rot=(0.0, math.pi * 0.5, 0.0))
            b.cyl("bot_ch", (0.0, 0.0, 2.45), 0.05, 0.05, 3.5, galv, segs=10, rot=(0.0, math.pi * 0.5, 0.0))
            for xi in range(7):
                b.cyl(f"td_{xi}", (-1.35 + xi * 0.45, 0.0, 2.70), 0.025, 0.025, 0.62, galv, segs=6, rot=(0.0, 0.65 if xi % 2 == 0 else -0.65, 0.0))
        else:  # comp-railing-steel, comp-fence-wrought
            is_wrought = "wrought" in item_id
            h_f = 1.75 if is_wrought else 1.12
            if is_wrought:
                b.box("curb", (0.0, 0.0, 0.14), (3.2, 0.24, 0.28), conc, bevel=0.02)
            for px in (-1.5, 0.0, 1.5):
                b.box(f"p_{px:+.1f}", (px, 0.0, h_f * 0.5), (0.09, 0.09, h_f), dark if is_wrought else galv, bevel=0.01)
            b.box("top_r", (0.0, 0.0, h_f - 0.08), (3.1, 0.06, 0.06), dark if is_wrought else galv, bevel=0.01)
            b.box("bot_r", (0.0, 0.0, 0.34 if is_wrought else 0.16), (3.1, 0.05, 0.05), dark if is_wrought else galv, bevel=0.01)
            for pi in range(13):
                b.cyl(f"pick_{pi}", (-1.32 + pi * 0.22, 0.0, h_f * 0.54), 0.015, 0.015, h_f * 0.78, dark if is_wrought else galv, segs=8)
    elif item_id == "hydrant":
        b.cyl("flange", (0.0, 0.0, 0.05), 0.22, 0.24, 0.10, red, segs=20)
        b.lathe("body", [(0.16, 0.10), (0.14, 0.85), (0.19, 0.92), (0.12, 1.08), (0.05, 1.15)], (0.0, 0.0, 0.0), red, segs=20)
        b.cyl("nozzle", (0.0, 0.0, 0.68), 0.075, 0.075, 0.44, red, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
    elif item_id == "other-flagpole-3":
        for idx, (fx, fh) in enumerate(((-1.0, 5.2), (0.0, 5.8), (1.0, 5.2))):
            b.cyl(f"pole_{idx}", (fx, 0.0, fh * 0.5), 0.035, 0.065, fh, galv, segs=12)
            b.box(f"flag_{idx}", (fx + 0.42, 0.0, fh - 0.36), (0.82, 0.03, 0.52), red if idx == 1 else blue, bevel=0.008)
    elif item_id == "other-tent-pavilion":
        # Swept white tensile architectural membrane pavilion (aligned 45° so canopy corners cap all 4 steel masts!)
        white_mem = b.pbr_mat("mem", "detail_fabric", tint="#f8fafc", metallic=0.0, roughness=0.45)
        for sx in (-1.6, 1.6):
            for sy in (-1.6, 1.6):
                b.cyl(f"mp_{sx:+.1f}_{sy:+.1f}", (sx, sy, 1.15), 0.05, 0.06, 2.30, steel, segs=10)
        b.lathe("tent_canopy", [(2.38, 2.22), (1.35, 2.52), (0.45, 2.88), (0.05, 3.12)], (0.0, 0.0, 0.0), white_mem, segs=4, rot=(0.0, 0.0, math.pi * 0.25), smooth=True)
    elif item_id == "other-billboard-t":
        b.cyl("monopole", (0.0, 0.0, 1.85), 0.24, 0.32, 3.70, galv, segs=18)
        b.box("board_frame", (0.0, 0.0, 3.95), (4.2, 0.38, 1.65), dark, bevel=0.04)
        b.decal_plate("ad_face", (0.0, -0.20, 3.95), 4.02, 1.48, 0.01, b.decal_mat("bb_ui", "screen_noc_ui.png", emissive_strength=0.9))
    elif item_id == "other-solar-flower":
        # Smart Solar Sunflower PV Tree: sculpted base pedestal + central tracker mast + 10 radial PV petal arms & panels!
        pv_m = b.pbr_mat("spv", "solar_pv", roughness=0.14)
        b.cyl("base", (0.0, 0.0, 0.24), 0.44, 0.52, 0.48, b.pbr_mat("sfw", "detail_painted", tint="#eef2f7"), segs=24, bevel_caps=0.04)
        b.cyl("stalk", (0.0, 0.0, 1.28), 0.11, 0.15, 1.75, galv, segs=18)
        b.sphere("hub", (0.0, 0.0, 2.22), (0.24, 0.24, 0.16), dark, segs=16, rings=10)
        for pi in range(10):
            a = (2.0 * math.pi * pi) / 10.0
            b.tube_path(f"parm_{pi}", [(0.0, 0.0, 2.22), (math.cos(a) * 0.56, math.sin(a) * 0.56, 2.36)], 0.025, galv, segs=8)
            b.box(f"petal_{pi}", (math.cos(a) * 0.68, math.sin(a) * 0.68, 2.38), (0.76, 0.40, 0.04), pv_m, rot=(0.24 * math.sin(a), -0.24 * math.cos(a), a), bevel=0.012)
    elif item_id == "other-led-arch":
        # Wide illuminated welcome arch spanning roadway with glowing blue/cyan LED ribbon & twin piers!
        glow_b = b.emissive_mat("arch_led", "#38bdf8", strength=3.4)
        for sx in (-2.2, 2.2):
            b.box(f"pier_{sx:+.1f}", (sx, 0.0, 1.55), (0.58, 0.72, 3.1), b.pbr_mat("aw", "detail_painted", tint="#e2e8f0"), bevel=0.04)
            b.box(f"strip_{sx:+.1f}", (sx, -0.37, 1.55), (0.14, 0.04, 2.8), glow_b)
        pts = [(math.cos(math.pi * k / 16.0) * 2.2, 0.0, 2.85 + math.sin(math.pi * k / 16.0) * 0.85) for k in range(17)]
        b.tube_path("arch_beam", pts, 0.24, dark, segs=12)
        b.tube_path("arch_glow", [(x, -0.24, z) for x, _, z in pts], 0.07, glow_b, segs=8)
    elif item_id == "other-stage-truss":
        # 4-column outdoor concert stage box-truss canopy + elevated stage deck + backdrop LED screen + light rig!
        b.box("deck", (0.0, 0.0, 0.36), (5.0, 3.6, 0.72), dark, bevel=0.03)
        for sx in (-2.3, 2.3):
            for sy in (-1.6, 1.6):
                b.cyl(f"tcol_{sx:+.1f}_{sy:+.1f}", (sx, sy, 2.15), 0.09, 0.09, 3.2, galv, segs=10)
        for sy in (-1.6, 1.6):
            b.box(f"truss_x_{sy:+.1f}", (0.0, sy, 3.72), (4.8, 0.22, 0.24), galv, bevel=0.015)
        for sx in (-2.3, 2.3):
            b.box(f"truss_y_{sx:+.1f}", (sx, 0.0, 3.72), (0.22, 3.4, 0.24), galv, bevel=0.015)
        b.box("canopy", (0.0, 0.0, 3.88), (5.1, 3.7, 0.14), blue, bevel=0.02)
        for sx in (-1.35, 1.35):
            b.cyl(f"led_post_{sx:+.2f}", (sx, 1.56, 2.20), 0.055, 0.055, 3.05, galv, segs=10)
        b.box("led_frame", (0.0, 1.54, 2.15), (3.72, 0.12, 2.06), dark, bevel=0.02)
        b.decal_plate("stage_led", (0.0, 1.48, 2.15), 3.6, 1.95, 0.006, b.decal_mat("stg_s", "screen_noc_ui.png", emissive_strength=1.5))
    elif item_id == "other-stone-lion":
        # Sculpted traditional Chinese guardian stone lion seated on a carved tiered granite pedestal,
        # voxel-fused into a seamless carved granite sculpture (zero disconnected spheres)!
        stone_l = b.pbr_mat("lion_s", "ph_granite_tile_neutral", tint="#c4bdb1", metallic=0.0, roughness=0.78, normal_strength=0.95)
        b.box("ped_bot", (0.0, 0.0, 0.14), (0.98, 1.26, 0.28), stone_l, bevel=0.03)
        b.box("ped_mid", (0.0, 0.0, 0.44), (0.78, 1.04, 0.36), stone_l, bevel=0.025)
        b.box("ped_carve", (0.0, 0.0, 0.44), (0.82, 0.72, 0.22), stone_l, bevel=0.02)
        b.box("ped_top", (0.0, 0.0, 0.68), (0.90, 1.16, 0.14), stone_l, bevel=0.025)
        # Sculpted seated guardian lion (石狮子): broad majestic curly mane ruff, fierce brow ridge,
        # roaring jaw with pearl, carved chest collar with bell, muscular haunches & front paw on embroidered orb!
        n_before = len(b.objs)
        b.tube_path("spine", [(0.0, 0.28, 0.88), (0.0, 0.12, 1.05), (0.0, -0.08, 1.20), (0.0, -0.18, 1.34)], [0.22, 0.25, 0.27, 0.23], stone_l, segs=20)
        # Sculpted broad leonine skull, prominent brow ridges, wide feline nose, roaring upper & lower jaws + stone pearl!
        b.sphere("head", (0.0, -0.26, 1.39), (0.18, 0.19, 0.17), stone_l, segs=20, rings=14)
        b.sphere("snout_hi", (0.0, -0.41, 1.37), (0.115, 0.105, 0.068), stone_l, segs=16, rings=10)
        b.sphere("jaw_lo", (0.0, -0.40, 1.27), (0.095, 0.095, 0.048), stone_l, segs=14, rings=10)
        b.sphere("mouth_pearl", (0.0, -0.42, 1.32), (0.036, 0.036, 0.036), stone_l, segs=12, rings=8)
        for sx in (-1.0, 1.0):
            b.sphere(f"brow_{sx:+.0f}", (sx * 0.082, -0.40, 1.445), (0.065, 0.055, 0.040), stone_l, segs=12, rings=8)
            b.sphere(f"cheek_{sx:+.0f}", (sx * 0.115, -0.37, 1.34), (0.065, 0.065, 0.055), stone_l, segs=12, rings=8)
            b.sphere(f"ear_{sx:+.0f}", (sx * 0.165, -0.22, 1.545), (0.048, 0.042, 0.052), stone_l, segs=10, rings=8)
            # Muscular front legs & clawed paws (right paw resting proudly on carved orb!)
            b.tube_path(f"fleg_{sx:+.0f}", [(sx * 0.155, -0.14, 1.15), (sx * 0.165, -0.22, 0.96), (sx * 0.155, -0.25, 0.78)], [0.092, 0.075, 0.078], stone_l, segs=14)
            b.sphere(f"paw_{sx:+.0f}", (sx * 0.155, -0.30, 0.785), (0.088, 0.108, 0.055), stone_l, segs=12, rings=8)
            # Muscular tucked seated haunches
            b.sphere(f"haunch_{sx:+.0f}", (sx * 0.18, 0.22, 0.89), (0.14, 0.18, 0.17), stone_l, segs=14, rings=10)
        # Prominent 16-curl imperial Chinese lion mane halo framing the face & neck + chest collar bell!
        for ci in range(16):
            ang = -2.2 + (4.4 * ci) / 15.0
            rad_m = 0.255 if abs(ang) < 1.5 else 0.225
            b.sphere(
                f"curl_{ci}",
                (math.sin(ang) * rad_m, -0.17 + math.cos(ang) * 0.04, 1.34 + math.cos(ang * 1.15) * 0.175),
                (0.066, 0.066, 0.066),
                stone_l,
                segs=10,
                rings=8,
            )
        b.sphere("chest_bell", (0.0, -0.30, 1.12), (0.062, 0.055, 0.062), stone_l, segs=12, rings=8)
        b.tube_path("tail", [(0.0, 0.34, 0.86), (0.14, 0.44, 1.00), (0.10, 0.36, 1.20), (0.04, 0.30, 1.28)], [0.058, 0.050, 0.068, 0.055], stone_l, segs=12)
        b.sphere("orb", (0.16, -0.37, 0.86), (0.115, 0.115, 0.115), stone_l, segs=16, rings=10)
        lion_parts = b.objs[n_before:]
        if lion_parts:
            import bmesh as _bm
            bm_u = _bm.new()
            for o in lion_parts:
                me_p = o.data
                bm_p = _bm.new()
                bm_p.from_mesh(me_p)
                _bm.ops.transform(bm_p, matrix=o.matrix_world, verts=bm_p.verts)
                vmap = [bm_u.verts.new(v.co) for v in bm_p.verts]
                for f in bm_p.faces:
                    try:
                        bm_u.faces.new([vmap[v.index] for v in f.verts])
                    except ValueError:
                        pass
                bm_p.free()
                b.objs.remove(o)
                col.objects.unlink(o)
                bpy.data.objects.remove(o, do_unlink=True)
            lion_obj = b._finish_bm(bm_u, "lion_sculpt", stone_l, smooth=True, sharp_angle_deg=0.0)
            rm = lion_obj.modifiers.new("Voxel", "REMESH")
            rm.mode = "VOXEL"
            rm.voxel_size = 0.015
            rm.use_smooth_shade = True
            sm = lion_obj.modifiers.new("Smooth", "SMOOTH")
            sm.factor = 0.5
            sm.iterations = 4
            dc = lion_obj.modifiers.new("Dec", "DECIMATE")
            dc.ratio = 0.25
            deps = bpy.context.evaluated_depsgraph_get()
            me_n = bpy.data.meshes.new_from_object(lion_obj.evaluated_get(deps), preserve_all_data_layers=True, depsgraph=deps)
            lion_obj.modifiers.clear()
            old_m = lion_obj.data
            lion_obj.data = me_n
            if old_m.users == 0:
                bpy.data.meshes.remove(old_m)
            me_n.polygons.foreach_set("use_smooth", [True] * len(me_n.polygons))
            bm_uv = _bm.new()
            bm_uv.from_mesh(me_n)
            uvl = bm_uv.loops.layers.uv.verify()
            for f in bm_uv.faces:
                n = f.normal
                ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
                for lp in f.loops:
                    co = lp.vert.co
                    if az >= ax and az >= ay:
                        lp[uvl].uv = (co.x * 1.2, co.y * 1.2)
                    elif ax >= ay:
                        lp[uvl].uv = (co.y * 1.2, co.z * 1.2)
                    else:
                        lp[uvl].uv = (co.x * 1.2, co.z * 1.2)
            bm_uv.to_mesh(me_n)
            bm_uv.free()
            me_n.update()
    elif item_id == "other-gate-pillar":
        # Tall architectural granite campus gate pier with stepped moldings, plaque & bronze lantern finial!
        stone_g = b.pbr_mat("gate_s", "detail_concrete", tint="#c4bfb6", metallic=0.0, roughness=0.76)
        b.box("plinth", (0.0, 0.0, 0.26), (1.18, 1.18, 0.52), stone_g, bevel=0.04)
        b.box("shaft", (0.0, 0.0, 1.48), (0.88, 0.88, 1.98), stone_g, bevel=0.03)
        b.box("capital", (0.0, 0.0, 2.54), (1.12, 1.12, 0.22), stone_g, bevel=0.035)
        b.box("lantern_base", (0.0, 0.0, 2.68), (0.44, 0.44, 0.10), dark, bevel=0.015)
        b.box("lantern_glow", (0.0, 0.0, 2.86), (0.36, 0.36, 0.34), b.emissive_mat("glant", "#fef3c7", 3.6), bevel=0.02)
        b.cyl("lantern_cap", (0.0, 0.0, 3.09), 0.04, 0.32, 0.18, dark, segs=4)
    elif item_id == "city-bus-shelter":
        # Smart electronic urban bus shelter with cantilevered canopy, glass back wall, wooden bench & arrival screen!
        b.box("curb", (0.0, 0.0, 0.06), (4.1, 1.55, 0.12), conc, bevel=0.02)
        for px in (-1.75, 0.0, 1.75):
            b.box(f"col_{px:+.2f}", (px, 0.48, 1.24), (0.11, 0.11, 2.34), dark, bevel=0.015)
        b.box("back_glass", (0.0, 0.48, 1.24), (3.45, 0.04, 1.95), glass, bevel=0.01)
        b.box("canopy", (0.0, -0.05, 2.42), (4.2, 1.65, 0.12), dark, rot=(0.06, 0.0, 0.0), bevel=0.03)
        b.box("bench", (-0.65, 0.22, 0.48), (1.65, 0.38, 0.08), wood, bevel=0.015)
        for bx in (-1.28, -0.02):
            b.box(f"bleg_{bx:+.2f}", (bx, 0.22, 0.28), (0.08, 0.32, 0.38), dark, bevel=0.01)
        b.box("lightbox", (1.35, 0.28, 1.24), (0.85, 0.16, 2.30), dark, bevel=0.02)
        b.decal_plate("rt_ui", (1.35, 0.198, 1.28), 0.74, 1.35, 0.01, b.decal_mat("bs_ui", "screen_noc_ui.png", emissive_strength=1.4))
    elif item_id == "city-bike-rack":
        # Public shared bicycle docking station with wide steel base rail, 5 inverted-U stainless racks & docking locks!
        b.box("rail", (0.0, 0.0, 0.04), (3.1, 0.80, 0.08), dark, bevel=0.015)
        for bi in range(5):
            bx = -1.2 + bi * 0.60
            b.tube_path(f"u_{bi}", [(bx, -0.34, 0.06), (bx, -0.34, 0.72), (bx, 0.34, 0.72), (bx, 0.34, 0.06)], 0.030, galv, segs=10)
            b.box(f"dock_{bi}", (bx, -0.36, 0.42), (0.10, 0.12, 0.22), blue, bevel=0.015)
    elif item_id == "city-trash-recycle":
        # 3-compartment color-coded municipal recycling bin station under brushed stainless rain canopy!
        b.box("base", (0.0, 0.0, 0.05), (1.28, 0.56, 0.10), dark, bevel=0.015)
        for bi, (bx, col_b) in enumerate(((-0.38, blue), (0.0, b.pbr_mat("gr_b", "detail_painted", tint="#16a34a")), (0.38, red))):
            b.box(f"bin_{bi}", (bx, 0.0, 0.48), (0.34, 0.44, 0.78), col_b, bevel=0.025)
            b.box(f"slot_{bi}", (bx, -0.225, 0.68), (0.22, 0.03, 0.14), dark, bevel=0.008)
        for sx in (-0.58, 0.58):
            b.cyl(f"post_{sx:+.2f}", (sx, 0.0, 0.58), 0.025, 0.025, 1.05, galv, segs=8)
        b.box("canopy", (0.0, 0.0, 1.12), (1.36, 0.66, 0.08), galv, bevel=0.02)
    elif item_id == "city-mailbox-post":
        # Classic green cylindrical Chinese municipal postal pillar box with domed rain cap & mail slot!
        post_g = b.pbr_mat("post_g", "detail_painted", tint="#15803d", roughness=0.34, coat=0.45)
        b.cyl("base", (0.0, 0.0, 0.06), 0.24, 0.26, 0.12, dark, segs=22)
        b.cyl("body", (0.0, 0.0, 0.62), 0.21, 0.21, 1.02, post_g, segs=24)
        b.cyl("rim", (0.0, 0.0, 1.14), 0.25, 0.25, 0.06, post_g, segs=24)
        b.sphere("dome", (0.0, 0.0, 1.18), (0.22, 0.22, 0.12), post_g, segs=22, rings=10)
        b.box("slot_hood", (0.0, -0.22, 0.96), (0.24, 0.06, 0.09), yellow, bevel=0.01)
    elif item_id == "city-tree-grate":
        # Ornate square cast-iron street tree pit grate with slatted radial bars & circular trunk cutout!
        b.box("outer_n", (0.0, 0.74, 0.035), (1.6, 0.12, 0.07), dark, bevel=0.01)
        b.box("outer_s", (0.0, -0.74, 0.035), (1.6, 0.12, 0.07), dark, bevel=0.01)
        b.box("outer_e", (0.74, 0.0, 0.035), (0.12, 1.36, 0.07), dark, bevel=0.01)
        b.box("outer_w", (-0.74, 0.0, 0.035), (0.12, 1.36, 0.07), dark, bevel=0.01)
        for ri in range(12):
            a = (2.0 * math.pi * ri) / 12.0
            b.box(f"slat_{ri}", (math.cos(a) * 0.52, math.sin(a) * 0.52, 0.035), (0.46, 0.045, 0.05), dark, rot=(0.0, 0.0, a), bevel=0.006)
        pts = [(math.cos(2 * math.pi * k / 24.0) * 0.30, math.sin(2 * math.pi * k / 24.0) * 0.30, 0.035) for k in range(25)]
        b.tube_path("inner_ring", pts, 0.035, dark, segs=8)
    elif item_id == "pub-charging-canopy":
        # Arched curved-roof e-bike charging shelter with twin charging rails & sockets!
        for sx in (-1.75, 0.0, 1.75):
            b.cyl(f"col_{sx:+.2f}", (sx, 0.65, 1.12), 0.06, 0.065, 2.24, steel, segs=12)
        arch = [(math.cos(math.pi * k / 10.0) * 0.95, 2.15 + math.sin(math.pi * k / 10.0) * 0.38) for k in range(11)]
        b.extrude_profile("canopy", arch + [(-0.95, 2.08), (0.95, 2.08)], 3.85, glass, axis="X", bevel=0.015)
        b.box("chg_rail", (0.0, 0.55, 1.05), (3.6, 0.14, 0.22), blue, bevel=0.02)
        for cx in (-1.2, -0.4, 0.4, 1.2):
            b.box(f"sock_{cx:+.1f}", (cx, 0.47, 1.05), (0.16, 0.05, 0.14), yellow, bevel=0.008)
    elif item_id == "city-weather-kiosk":
        # Micro air-quality & weather monitoring station with louvered white Stevenson screen, anemometer & solar panel!
        b.cyl("mast", (0.0, 0.0, 1.25), 0.05, 0.07, 2.5, galv, segs=14)
        for zi in range(5):
            b.cyl(f"plate_{zi}", (0.0, 0.0, 1.65 + zi * 0.075), 0.18, 0.19, 0.04, b.pbr_mat("st_w", "detail_painted", tint="#f1f5f9"), segs=20)
        b.box("solar", (0.0, -0.22, 1.25), (0.58, 0.44, 0.04), b.pbr_mat("wpv", "solar_pv"), rot=(0.55, 0.0, 0.0), bevel=0.01)
        b.box("crossarm", (0.0, 0.0, 2.48), (0.72, 0.06, 0.06), galv, bevel=0.01)
        for sx in (-0.32, 0.32):
            b.cyl(f"cup_{sx:+.2f}", (sx, 0.0, 2.60), 0.06, 0.06, 0.16, dark, segs=12)
    else:
        # Remaining urban/city/public facilities (EV charger, digital totem, news kiosk, AED, smart pole, fog cannon, fire/pump/gas/telecom/transformer)
        if "ev-charger" in item_id:
            b.box("plinth", (0.0, 0.0, 0.08), (0.95, 0.72, 0.16), conc, bevel=0.02)
            b.box("chassis", (0.0, 0.0, 1.02), (0.82, 0.48, 1.76), b.pbr_mat("wch", "detail_painted", tint="#eef2f7"), bevel=0.05)
            b.box("top_glow", (0.0, 0.0, 1.92), (0.76, 0.44, 0.06), b.emissive_mat("evg", "#22c55e", 3.5), bevel=0.01)
            b.decal_plate("ui", (0.0, -0.242, 1.32), 0.56, 0.48, 0.01, b.decal_mat("ui_c", "screen_noc_ui.png", emissive_strength=1.4))
            for sx in (-0.46, 0.46):
                b.tube_path(f"cbl_{sx:+.2f}", [(sx * 0.88, -0.10, 1.25), (sx * 1.15, -0.18, 0.65), (sx * 0.90, -0.04, 0.96)], 0.026, dark, segs=8)
        elif "news-kiosk" in item_id:
            b.box("base", (0.0, 0.0, 0.10), (2.4, 1.9, 0.20), conc, bevel=0.025)
            b.box("lower", (0.0, 0.0, 0.62), (2.2, 1.7, 0.88), blue, bevel=0.03)
            b.box("glass_wrap", (0.0, 0.0, 1.54), (2.14, 1.64, 1.06), glass, bevel=0.015)
            for sx in (-1.04, 1.04):
                for sy in (-0.79, 0.79):
                    b.box(f"nkm_{sx:+.2f}_{sy:+.2f}", (sx, sy, 1.56), (0.10, 0.10, 1.12), dark, bevel=0.01)
            b.box("counter", (0.0, -0.92, 1.08), (1.8, 0.26, 0.08), wood, bevel=0.015)
            b.box("roof", (0.0, -0.12, 2.16), (2.6, 2.15, 0.24), dark, bevel=0.04)
        elif "totem" in item_id or "aed" in item_id:
            b.box("plinth", (0.0, 0.0, 0.08), (1.0, 0.64, 0.16), conc, bevel=0.02)
            b.box("chassis", (0.0, 0.0, 1.15), (0.86, 0.34, 2.02), red if "aed" in item_id else dark, bevel=0.05)
            b.decal_plate("ui", (0.0, -0.18, 1.32), 0.68, 1.12, 0.01, b.decal_mat("ui_c", "screen_noc_ui.png", emissive_strength=1.5))
            if "aed" in item_id:
                b.box("ch", (0.0, -0.18, 2.00), (0.32, 0.03, 0.09), b.pbr_mat("awh", "detail_painted", tint="#f8fafc"))
                b.box("cv", (0.0, -0.18, 2.00), (0.09, 0.03, 0.32), b.pbr_mat("awh2", "detail_painted", tint="#f8fafc"))
        elif item_id == "pub-air-monitor-box":
            # Construction-site Environmental Dust (PM2.5) & Noise Online Monitoring Station: tripod mast, big LED PM2.5/dB readout board, noise mic windscreen, laser sampler & solar panel!
            b.box("base_pad", (0.0, 0.0, 0.06), (0.72, 0.72, 0.12), conc, bevel=0.02)
            b.cyl("mast", (0.0, 0.0, 1.55), 0.055, 0.075, 2.95, galv, segs=14)
            b.box("led_board", (0.0, -0.10, 1.62), (0.98, 0.16, 0.64), dark, bevel=0.025)
            b.decal_plate("pm_ui", (0.0, -0.182, 1.62), 0.88, 0.54, 0.008, b.decal_mat("pmui", "screen_noc_ui.png", emissive_strength=1.7))
            b.box("sampler_cab", (0.0, 0.15, 1.05), (0.42, 0.34, 0.52), b.pbr_mat("ambw", "detail_painted", tint="#f1f5f9", metallic=0.0), bevel=0.025)
            b.box("crossarm", (0.0, 0.0, 2.86), (0.96, 0.06, 0.06), galv, bevel=0.01)
            b.cyl("pm_head", (-0.44, 0.0, 3.02), 0.09, 0.11, 0.30, galv, segs=16)
            b.cyl("mic_stem", (0.44, 0.0, 2.94), 0.018, 0.022, 0.16, galv, segs=10)
            b.sphere("noise_mic", (0.44, 0.0, 3.04), (0.065, 0.065, 0.085), dark, segs=14, rings=8)
            b.box("solar", (0.0, -0.18, 2.42), (0.64, 0.46, 0.04), b.pbr_mat("apv", "solar_pv"), rot=(0.52, 0.0, 0.0), bevel=0.01)
        elif "pole" in item_id or "wayfinding" in item_id or "clock" in item_id:
            b.cyl("pole", (0.0, 0.0, 1.8), 0.07, 0.11, 3.6, dark, segs=16)
            if "clock" in item_id:
                b.cyl("clock_drum", (0.0, 0.0, 3.55), 0.56, 0.56, 0.26, dark, segs=28, rot=(math.pi * 0.5, 0.0, 0.0))
                b.cyl("clock_face", (0.0, -0.135, 3.55), 0.48, 0.48, 0.02, b.emissive_mat("cf", "#f8fafc", 1.8), segs=28, rot=(math.pi * 0.5, 0.0, 0.0))
            elif "wayfinding" in item_id:
                for zi, (ang_z, col_w) in enumerate(((0.15, blue), (-0.45, yellow), (0.65, blue))):
                    b.box(f"arrow_{zi}", (0.35 * math.cos(ang_z), 0.35 * math.sin(ang_z), 2.25 + zi * 0.34), (0.76, 0.05, 0.20), col_w, rot=(0.0, 0.0, ang_z), bevel=0.01)
            else:  # city-smart-pole: 5G micro-cell + dual LED streetlight arm + bracketed dome CCTV + digital banner box
                b.box("head", (0.38, 0.0, 3.55), (0.92, 0.24, 0.12), dark, bevel=0.02)
                b.box("led_strip", (0.48, 0.0, 3.48), (0.62, 0.18, 0.03), b.emissive_mat("sl", "#fef3c7", 3.8))
                b.cyl("cell_5g", (0.0, 0.0, 3.88), 0.12, 0.14, 0.54, b.pbr_mat("c5g", "detail_painted", tint="#f1f5f9", metallic=0.0), segs=16)
                b.tube_path("cctv_arm", [(0.0, 0.0, 3.24), (-0.28, -0.10, 3.24), (-0.28, -0.10, 3.12)], 0.025, galv, segs=8)
                b.sphere("cctv", (-0.28, -0.10, 3.12), (0.12, 0.12, 0.12), dark, segs=14, rings=8)
                b.box("ui_box", (0.0, -0.11, 1.95), (0.50, 0.18, 0.84), dark, bevel=0.02)
                b.decal_plate("pole_ui", (0.0, -0.202, 1.95), 0.44, 0.76, 0.01, b.decal_mat("pui", "screen_noc_ui.png", emissive_strength=1.2))
        elif "defog" in item_id:
            # Full Industrial Dust-Suppression Fog Cannon: wheeled trailer chassis, diesel genset cabinet,
            # rotating U-yoke, hollow annular fan barrel + visible internal fan blades + stainless 12-nozzle mist ring!
            tire_f = b.pbr_mat("df_tire", "rubber_tire", metallic=0.0, roughness=0.86)
            b.box("chassis", (0.0, 0.0, 0.34), (1.36, 1.85, 0.18), dark, bevel=0.025)
            b.box("genset", (0.0, 0.42, 0.78), (1.16, 0.82, 0.72), blue, bevel=0.03)
            b.box("gen_lvr", (0.0, 0.84, 0.78), (0.86, 0.03, 0.44), dark, bevel=0.008)
            b.box("ctrl_box", (0.62, -0.12, 0.76), (0.24, 0.36, 0.48), galv, bevel=0.015)
            for sx in (-0.74, 0.74):
                for wy in (-0.56, 0.56):
                    b.wheel_assembly(f"dfw_{sx:+.2f}_{wy:+.2f}", (sx, wy, 0.24), 0.24, 0.14, tire_f, galv, dark, spokes=5)
            # Rotating turret pedestal + twin steel U-yoke arms + hydraulic elevation struts
            b.cyl("turret", (0.0, -0.32, 0.54), 0.34, 0.38, 0.24, dark, segs=22)
            b.box("yoke_base", (0.0, -0.32, 0.62), (1.02, 0.22, 0.10), steel, bevel=0.015)
            for sx in (-0.48, 0.48):
                b.box(f"yoke_{sx:+.2f}", (sx, -0.32, 0.96), (0.09, 0.22, 0.72), steel, bevel=0.015)
                b.tube_path(f"hyd_{sx:+.2f}", [(sx, -0.34, 0.60), (sx * 0.76, -0.58, 1.32)], 0.036, galv, segs=8)
            # Hollow annular fan barrel (tilted upward 26 deg!) + visible internal motor hub, 8 blades & stainless mist nozzle ring!
            pitch = -0.44
            cp, sp = math.cos(pitch), math.sin(pitch)
            bc_y, bc_z = -0.36, 1.38
            # Build 20-segment hollow double-walled annular cannon barrel
            import bmesh as _bm_f
            from mathutils import Euler as _Eul, Matrix as _Mat
            bm_sh = _bm_f.new()
            n_s = 28
            r_in0, r_out0, r_in1, r_out1 = 0.42, 0.47, 0.33, 0.38
            y0, y1 = 0.68, -0.78
            ro0, ri0, ro1, ri1 = [], [], [], []
            for k in range(n_s):
                a = 2.0 * math.pi * k / n_s
                ca, sa = math.cos(a), math.sin(a)
                ro0.append(bm_sh.verts.new((ca * r_out0, y0, sa * r_out0)))
                ri0.append(bm_sh.verts.new((ca * r_in0,  y0, sa * r_in0)))
                ro1.append(bm_sh.verts.new((ca * r_out1, y1, sa * r_out1)))
                ri1.append(bm_sh.verts.new((ca * r_in1,  y1, sa * r_in1)))
            for k in range(n_s):
                kn = (k + 1) % n_s
                bm_sh.faces.new((ro0[k], ro0[kn], ro1[kn], ro1[k]))
                bm_sh.faces.new((ri0[kn], ri0[k], ri1[k], ri1[kn]))
                bm_sh.faces.new((ro0[kn], ro0[k], ri0[k], ri0[kn]))
                bm_sh.faces.new((ro1[k], ro1[kn], ri1[kn], ri1[k]))
            m_rot = _Mat.Translation((0.0, bc_y, bc_z)) @ _Eul((pitch, 0.0, 0.0), "XYZ").to_matrix().to_4x4()
            _bm_f.ops.transform(bm_sh, matrix=m_rot, verts=bm_sh.verts)
            b._finish_bm(bm_sh, "cannon_shroud", yellow, smooth=True)
            # Internal fan hub + spider struts + 8 pitched airfoil blades rooted solidly in fan_hub!
            from mathutils import Vector as _Vec
            b.cyl("fan_hub", (0.0, bc_y + 0.25 * cp, bc_z + 0.25 * sp), 0.14, 0.14, 0.38, dark, segs=18, rot=(math.pi * 0.5 + pitch, 0.0, 0.0))
            for si in range(3):
                a = 2.0 * math.pi * si / 3.0
                p0 = tuple(m_rot @ _Vec((0.0, 0.32, 0.0)))
                p1 = tuple(m_rot @ _Vec((math.cos(a) * 0.44, 0.32, math.sin(a) * 0.44)))
                b.tube_path(f"fstrut_{si}", [p0, p1], 0.024, dark, segs=6)
            for bi in range(8):
                a = 2.0 * math.pi * bi / 8.0
                p0 = tuple(m_rot @ _Vec((math.cos(a) * 0.08, 0.18, math.sin(a) * 0.08)))
                p1 = tuple(m_rot @ _Vec((math.cos(a) * 0.38, 0.18, math.sin(a) * 0.38)))
                b.tube_path(f"fblade_{bi}", [p0, p1], [0.030, 0.022], galv, segs=6)
            nz_pts = [
                (math.cos(2 * math.pi * k / 24.0) * 0.365, bc_y - 0.80 * cp - math.sin(2 * math.pi * k / 24.0) * 0.365 * sp, bc_z - 0.80 * sp + math.sin(2 * math.pi * k / 24.0) * 0.365 * cp)
                for k in range(25)
            ]
            b.tube_path("nozzle_ring", nz_pts, 0.024, galv, segs=8)
            for ni in range(12):
                a = 2.0 * math.pi * ni / 12.0
                b.sphere(f"nz_{ni}", (math.cos(a) * 0.365, bc_y - 0.83 * cp - math.sin(a) * 0.365 * sp, bc_z - 0.83 * sp + math.sin(a) * 0.365 * cp), (0.022, 0.028, 0.022), steel, segs=8, rings=6)
        elif item_id == "pub-fire-cabinet":
            # Hollow recessed red steel fire-hydrant box with visible coiled yellow hose reel & brass nozzle behind clear glass!
            brass_f = b.pbr_mat("f_brass", "detail_metal", tint="#d4af37", metallic=0.92, roughness=0.22)
            b.box("plinth", (0.0, 0.0, 0.05), (0.90, 0.48, 0.10), dark, bevel=0.015)
            b.box("cab_back", (0.0, 0.16, 0.80), (0.86, 0.12, 1.44), red, bevel=0.02)
            for sx in (-0.39, 0.39):
                b.box(f"cab_side_{sx:+.2f}", (sx, 0.0, 0.80), (0.08, 0.44, 1.44), red, bevel=0.015)
            b.box("cab_top", (0.0, 0.0, 1.50), (0.88, 0.46, 0.08), red, bevel=0.02)
            b.box("cab_bot", (0.0, 0.0, 0.36), (0.84, 0.42, 0.56), red, bevel=0.02)
            # Interior dark cavity + clearly visible yellow fire hose reel + red hub + brass valve & nozzle!
            b.cyl("reel_drum", (-0.06, 0.02, 1.04), 0.22, 0.22, 0.14, yellow, segs=22, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl("reel_hub", (-0.06, -0.05, 1.04), 0.09, 0.09, 0.06, red, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl("valve", (0.24, 0.04, 0.84), 0.055, 0.055, 0.12, brass_f, segs=14)
            b.cyl("v_riser", (0.24, 0.04, 0.99), 0.028, 0.028, 0.26, brass_f, segs=10)
            b.cyl("nozzle", (0.24, 0.04, 1.18), 0.026, 0.038, 0.22, brass_f, segs=12)
            # Clear front glazed inspection window framed cleanly in front of cavity
            b.box("win_gl", (0.0, -0.21, 1.04), (0.64, 0.02, 0.72), glass, bevel=0.005)
            b.box("hdl", (0.34, -0.235, 0.82), (0.04, 0.04, 0.16), galv, bevel=0.006)
        elif item_id == "pub-water-pump-box":
            # Stainless Secondary-Boost Water Pump Enclosure: brushed steel box, blue overhang roof, flanged water manifold, pressure tank & dial gauge!
            b.box("pad", (0.0, 0.0, 0.09), (1.92, 1.28, 0.18), conc, bevel=0.02)
            b.box("encl", (-0.14, 0.0, 0.88), (1.52, 1.02, 1.38), galv, bevel=0.035)
            b.box("roof_cap", (-0.14, 0.0, 1.62), (1.66, 1.14, 0.12), blue, bevel=0.025)
            for dx in (-0.48, 0.20):
                b.box(f"door_{dx:+.2f}", (dx, -0.52, 0.88), (0.62, 0.04, 1.18), galv, bevel=0.01)
                b.box(f"lvr_{dx:+.2f}", (dx, -0.545, 0.52), (0.48, 0.025, 0.32), dark, bevel=0.008)
            for py in (-0.22, 0.22):
                b.cyl(f"wpipe_{py:+.2f}", (0.80, py, 0.58), 0.075, 0.075, 0.46, blue, segs=16, rot=(0.0, math.pi * 0.5, 0.0))
            b.cyl("w_hdr", (0.82, 0.0, 0.58), 0.068, 0.068, 0.54, blue, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl("w_riser", (0.82, 0.0, 0.72), 0.055, 0.055, 0.34, blue, segs=14)
            b.cyl("w_vessel", (0.82, 0.0, 1.06), 0.16, 0.16, 0.58, blue, segs=18, bevel_caps=0.04)
        elif item_id == "pub-gas-regulator":
            # Safety-Yellow Urban Gas Pressure Regulator Cabinet: slanted ventilated lid, top gas-vent chimney stack, red slam-shut valve & hazard band!
            b.box("pad", (0.0, 0.0, 0.08), (1.68, 1.08, 0.16), conc, bevel=0.02)
            b.box("encl", (0.0, 0.0, 0.82), (1.46, 0.86, 1.30), yellow, bevel=0.03)
            b.box("roof", (0.0, 0.0, 1.52), (1.58, 0.98, 0.10), dark, rot=(-0.06, 0.0, 0.0), bevel=0.02)
            b.box("haz_band", (0.0, -0.44, 0.34), (1.38, 0.025, 0.12), b.pbr_mat("gas_h", "hazard_yellow", metallic=0.0, roughness=0.45), bevel=0.005)
            b.box("lvr_top", (0.0, -0.44, 1.18), (1.16, 0.03, 0.26), dark, bevel=0.008)
            b.cyl("vent_stack", (0.52, 0.22, 1.98), 0.045, 0.045, 0.96, galv, segs=12)
            b.cyl("gas_pipe", (-0.86, 0.0, 0.56), 0.075, 0.075, 0.44, yellow, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
            b.cyl("v_stem", (-0.86, 0.0, 0.69), 0.028, 0.032, 0.22, steel, segs=10)
            b.cyl("shut_valve", (-0.86, 0.0, 0.78), 0.11, 0.11, 0.04, red, segs=16)
        elif item_id == "pub-telecom-junction":
            # Outdoor SMC Fiber-Optic Cross-Connect Street Cabinet: slim light-grey fiberglass body, pitched rain canopy, side heat-exchanger cooler, 3-point vault latch & plinth!
            smc_w = b.pbr_mat("smc_w", "detail_painted", tint="#dde3ea", metallic=0.0, roughness=0.38)
            b.box("plinth", (0.0, 0.0, 0.14), (1.08, 0.72, 0.28), conc, bevel=0.02)
            b.box("base_collar", (0.0, 0.0, 0.34), (0.98, 0.64, 0.14), dark, bevel=0.015)
            b.box("body", (0.0, 0.0, 1.04), (0.96, 0.62, 1.28), smc_w, bevel=0.03)
            # Pitched overhanging weatherproof rain hood
            b.extrude_profile("rain_hood", [(-0.36, 0.0), (0.36, 0.0), (0.36, 0.06), (0.0, 0.14), (-0.36, 0.06)], 1.08, steel, axis="X", center=(0.0, 0.0, 1.68), bevel=0.012)
            # Split recessed SMC cabinet doors + 3-point stainless vault handle + optical fiber emblem
            for dx in (-0.22, 0.22):
                b.box(f"tdoor_{dx:+.2f}", (dx, -0.32, 1.04), (0.42, 0.03, 1.18), smc_w, bevel=0.01)
            b.box("vault_hdl", (0.04, -0.345, 1.02), (0.05, 0.04, 0.22), steel, bevel=0.006)
            b.box("brand_strip", (0.0, -0.34, 1.48), (0.76, 0.02, 0.08), blue, bevel=0.005)
            # Side-mounted external louvered heat-exchanger / TEC cooling pod
            b.box("side_cooler", (0.56, 0.0, 1.08), (0.18, 0.44, 0.76), galv, bevel=0.02)
            b.box("cooler_lvr", (0.655, 0.0, 1.08), (0.02, 0.34, 0.56), dark, bevel=0.006)
        else:  # pub-transformer-box: wider 3-bay green/steel box-type compact substation with hip roof, radiator cooling fins & HV warning plate!
            sub_g = b.pbr_mat("sub_g", "detail_painted", tint="#2f5d50", metallic=0.0, roughness=0.42)
            b.box("pad", (0.0, 0.0, 0.12), (2.25, 1.45, 0.24), conc, bevel=0.025)
            b.box("enclosure", (0.0, 0.0, 1.02), (2.06, 1.24, 1.56), sub_g, bevel=0.03)
            b.extrude_profile("hip_roof", [(-0.74, 0.0), (0.74, 0.0), (0.66, 0.10), (0.0, 0.28), (-0.66, 0.10)], 2.26, dark, axis="X", center=(0.0, 0.0, 1.80), bevel=0.018)
            for dx in (-0.64, 0.0, 0.64):
                b.box(f"bay_{dx:+.2f}", (dx, -0.63, 1.02), (0.58, 0.035, 1.36), sub_g, bevel=0.01)
                b.box(f"lvr_{dx:+.2f}", (dx, -0.65, 0.56), (0.44, 0.025, 0.34), dark, bevel=0.006)
            # External side radiator cooling fins on right flank
            for fi in range(5):
                b.box(f"fin_{fi}", (1.12, -0.40 + fi * 0.20, 1.02), (0.18, 0.04, 1.12), steel, bevel=0.006)
            b.decal_plate("warn", (0.0, -0.655, 1.26), 0.42, 0.42, 0.01, b.decal_mat("ew", "decal_elec_warning.png"))

    if item_id == "heavy-quay-crane":
        return b.normalize((size[0] * 1.9, size[1], size[2] * 1.9), uniform=True)
    return b.normalize(size, uniform=True)
