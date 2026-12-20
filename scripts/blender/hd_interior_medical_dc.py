"""
HD Interior, Furniture, Datacenter, Medical, Agri, Samples & Sprites Blender 5.3.1 builders
covering ALL 123 specialized assets across 7 categories:
  - `furniture` (8) + `interior-kit` (36) — ZERO duplicate brown boxes!
  - `datacenter-kit` (27) — ZERO duplicate server racks!
  - `medical-kit` (25) — ZERO duplicate white boxes!
  - `agri-kit` (15) — real tractor, combine harvester, greenhouse, irrigation pivot, drone!
  - `samples` (7) — real smartphone, laptop, coffee cup, umbrella, football, basketball, speaker!
  - `sprites` (5) — sculpted metallic-beveled 3D POI markers with crisp graphic icons!
"""
from __future__ import annotations

import math

import bpy

from hd_core import HDSceneBuilder
from hd_polyhaven_importer import import_polyhaven_asset


# Direct 1:1 Poly Haven CC0 1K photogrammetry scans for furniture & interior assets
INT_POLYHAVEN_MAP: dict[str, dict[str, object]] = {
    "sofa-1": {"ph_id": "sofa_03", "max_faces": 4500},
    "int-sofa-single": {"ph_id": "modern_arm_chair_01", "max_faces": 4000},
    "bed-1": {"ph_id": "GothicBed_01", "max_faces": 5000},
    "meeting-table": {"ph_id": "dining_table", "max_faces": 3500},
    "int-bar-stool": {"ph_id": "bar_chair_round_01", "max_faces": 3000},
    "int-bedside-table": {"ph_id": "ClassicNightstand_01", "max_faces": 3500},
    "int-bookshelf-tall": {"ph_id": "wooden_bookshelf_worn", "max_faces": 4000},
    "int-supermarket-shelf": {"ph_id": "steel_frame_shelves_01", "max_faces": 4000},
    "int-display-island": {"ph_id": "Shelf_01", "max_faces": 3800},
    "int-wardrobe-door": {"ph_id": "chinese_cabinet", "max_faces": 4200},
    "int-potted-ficus": {"ph_id": "potted_plant_02", "max_faces": 5500, "fit_height": True},
    "int-projector-screen": {"ph_id": "projector_screen", "max_faces": 9000, "fit_height": False},
    "int-pendant-ring": {"ph_id": "modern_ceiling_lamp_01", "max_faces": 3500},
    "int-conf-chair": {"ph_id": "dining_chair_02", "max_faces": 3200},
}


# ---------------------------------------------------------------------------
# 1. `furniture` (8) + `interior-kit` (36) = 44 Interior & Furniture Models
# ---------------------------------------------------------------------------
def build_interior_or_furniture_asset(col: bpy.types.Collection, item_id: str, size: tuple[float, float, float]) -> list[bpy.types.Object]:
    ph_spec = INT_POLYHAVEN_MAP.get(item_id)
    if ph_spec is not None:
        imported = import_polyhaven_asset(
            col,
            str(ph_spec["ph_id"]),
            size,
            name_prefix=f"int_{item_id}",
            uniform=True,
            fit_height=bool(ph_spec.get("fit_height", False)),
            max_total_faces=int(ph_spec.get("max_faces", 4000)),
        )
        if imported:
            return imported

    b = HDSceneBuilder(col, f"int_{item_id}")
    walnut = b.pbr_mat("walnut", "wood_walnut", roughness=0.46)
    oak = b.pbr_mat("oak", "wood_oak", roughness=0.50)
    marble = b.pbr_mat("marble", "marble_carrara", roughness=0.14)
    fabric = b.pbr_mat("fabric", "detail_fabric", tint="#64748b", roughness=0.86)
    cream_fab = b.pbr_mat("cfab", "detail_fabric", tint="#e6e1d6", roughness=0.86)
    dark_m = b.pbr_mat("dark_m", "detail_metal", tint="#27303d", metallic=0.82, roughness=0.34)
    brass = b.pbr_mat("brass", "detail_metal", tint="#d4af37", metallic=0.92, roughness=0.22)
    white = b.pbr_mat("white", "detail_painted", tint="#f1f5f9", roughness=0.30)
    glass = b.glass_mat("glass", "#8fb8d6", alpha=0.46)

    if item_id == "int-potted-ficus":
        # Genuine ceramic planter + potting soil + branching woody trunk + lush ficus alpha leaf canopy!
        pot_m = b.pbr_mat("pot", "detail_concrete", tint="#d6cfc4", roughness=0.55)
        soil_m = b.pbr_mat("soil", "soil_mulch", roughness=0.92)
        bark_m = b.pbr_mat("bark", "bark_oak", roughness=0.86)
        leaf_m = b.foliage_mat("ficus_leaf", "leaf_dark_green", roughness=0.48)
        b.lathe("pot", [(0.16, 0.0), (0.24, 0.42), (0.25, 0.46), (0.22, 0.46)], (0.0, 0.0, 0.0), pot_m, segs=24)
        b.cyl("soil", (0.0, 0.0, 0.41), 0.21, 0.21, 0.05, soil_m, segs=20)
        b.tube_path("trunk", [(0.0, 0.0, 0.42), (0.03, -0.02, 0.85), (-0.02, 0.02, 1.25)], [0.038, 0.026, 0.015], bark_m, segs=10)
        anchors = []
        for bi in range(5):
            a = bi * 1.26
            tip = (math.cos(a) * 0.24, math.sin(a) * 0.24, 1.18 + (bi % 2) * 0.22)
            b.tube_path(f"br_{bi}", [(0.0, 0.0, 0.92), tip], [0.016, 0.008], bark_m, segs=6)
            anchors.append((tip, 0.26))
        anchors.append(((0.0, 0.0, 1.48), 0.28))
        b.foliage_card_cloud("ficus_leaves", anchors, leaf_m, cards_per_anchor=5, seed=77)
    elif item_id in ("bed-1", "int-bed-king"):
        # Upholstered luxury bed frame + tufted headboard + thick mattress + folded duvet + 2 pillows!
        b.box("frame", (0.0, 0.0, 0.18), (2.05, 2.22, 0.28), walnut, bevel=0.03)
        b.box("headboard", (0.0, 1.04, 0.68), (2.10, 0.14, 1.04), fabric, bevel=0.05)
        b.box("mattress", (0.0, -0.04, 0.42), (1.92, 2.02, 0.24), cream_fab, bevel=0.06)
        b.box("duvet", (0.0, -0.26, 0.46), (1.98, 1.48, 0.22), b.pbr_mat("duvet", "detail_fabric", tint="#475569"), bevel=0.07)
        for px in (-0.48, 0.48):
            b.sphere(f"pillow_{px:+.1f}", (px, 0.72, 0.60), (0.40, 0.24, 0.11), cream_fab, segs=16, rings=10)
    elif item_id == "int-waiting-bench":
        # Authentic 3-seat airport/hospital chrome beam waiting bench with contoured perforated steel shells & armrests!
        chrome = b.pbr_mat("chr", "detail_metal", tint="#e2e8f0", metallic=0.95, roughness=0.14)
        b.box("beam", (0.0, 0.0, 0.36), (1.88, 0.10, 0.09), dark_m, bevel=0.015)
        for sx in (-0.82, 0.82):
            b.tube_path(f"leg_{sx:+.2f}", [(sx, -0.26, 0.04), (sx, 0.0, 0.36), (sx, 0.26, 0.04)], 0.032, chrome, segs=10)
            b.tube_path(f"arm_{sx:+.2f}", [(sx, 0.0, 0.36), (sx, -0.22, 0.40), (sx, -0.18, 0.62), (sx, 0.20, 0.62), (sx, 0.22, 0.40), (sx, 0.0, 0.36)], 0.022, chrome, segs=8)
        for ci in range(3):
            cx = -0.60 + ci * 0.60
            s_prof = [(-0.24, 0.0), (0.18, -0.02), (0.24, 0.08), (0.30, 0.44), (0.26, 0.46), (0.18, 0.10), (-0.24, 0.05)]
            b.extrude_profile(f"shell_{ci}", s_prof, 0.50, chrome, axis="X", center=(cx, 0.0, 0.395), bevel=0.015)
            b.box(f"pad_{ci}", (cx, -0.03, 0.445), (0.44, 0.38, 0.04), fabric, bevel=0.015)
    elif item_id in ("sofa-1", "int-sofa-l", "int-sofa-single"):
        w_s = 1.05 if "single" in item_id else (2.65 if "-l" in item_id else 2.20)
        b.box("base", (0.0, 0.0, 0.22), (w_s, 0.90, 0.24), fabric, bevel=0.05)
        b.box("back", (0.0, 0.34, 0.56), (w_s, 0.24, 0.56), fabric, bevel=0.06)
        for sx in (-w_s * 0.46, w_s * 0.46):
            b.box(f"arm_{sx:+.2f}", (sx, 0.0, 0.42), (0.20, 0.90, 0.44), fabric, bevel=0.05)
        n_c = 1 if "single" in item_id else 3
        for ci in range(n_c):
            cx = -w_s * 0.30 + (w_s * 0.60 * ci) / max(n_c - 1, 1) if n_c > 1 else 0.0
            b.box(f"cush_{ci}", (cx, -0.06, 0.38), ((w_s - 0.44) / n_c - 0.02, 0.68, 0.15), cream_fab, bevel=0.04)
        if item_id == "int-sofa-l":
            b.box("chaise", (-w_s * 0.33, -0.62, 0.28), (0.90, 1.08, 0.34), fabric, bevel=0.05)
        for lx in (-w_s * 0.42, w_s * 0.42):
            for ly in (-0.36, 0.36):
                b.cyl(f"leg_{lx:+.2f}_{ly:+.2f}", (lx, ly, 0.06), 0.025, 0.018, 0.12, brass, segs=10)
    elif item_id in ("office-chair-ergo", "int-conf-chair", "int-bar-stool"):
        # 5-star caster wheelbase + pneumatic cylinder + sculpted ergonomic curved lumbar mesh backrest!
        fine_fab = b.pbr_mat("efab", "detail_fabric", tint="#334155", roughness=0.82, uv_scale=2.4)
        b.cyl("piston", (0.0, 0.0, 0.28), 0.030, 0.038, 0.38, dark_m, segs=14)
        for i in range(5):
            a = (2.0 * math.pi * i) / 5.0
            b.tube_path(f"star_{i}", [(0.0, 0.0, 0.11), (math.cos(a) * 0.31, math.sin(a) * 0.31, 0.06)], 0.022, dark_m, segs=8)
            b.cyl(f"cast_{i}", (math.cos(a) * 0.31, math.sin(a) * 0.31, 0.03), 0.03, 0.03, 0.03, dark_m, segs=12)
        seat_h = 0.72 if "bar" in item_id else 0.48
        # Contoured waterfall seat cushion
        s_prof = [(-0.24, -0.02), (-0.18, 0.035), (0.20, 0.04), (0.24, 0.0), (0.20, -0.035), (-0.20, -0.035)]
        b.extrude_profile("seat", s_prof, 0.50, fine_fab, axis="X", center=(0.0, 0.0, seat_h), bevel=0.02, taper_ends=0.92)
        if "bar" not in item_id:
            # S-curved ergonomic lumbar backrest + spine + headrest
            b_prof = [(0.19, 0.0), (0.16, 0.18), (0.20, 0.38), (0.24, 0.58), (0.29, 0.58), (0.25, 0.38), (0.21, 0.18), (0.24, 0.0)]
            b.extrude_profile("back", b_prof, 0.44, fine_fab, axis="X", center=(0.0, 0.0, seat_h + 0.05), bevel=0.015, taper_ends=0.94)
            b.tube_path("spine", [(0.0, 0.08, seat_h - 0.04), (0.0, 0.24, seat_h + 0.06), (0.0, 0.27, seat_h + 0.52)], 0.028, dark_m, segs=10)
            b.box("headrest", (0.0, 0.25, seat_h + 0.70), (0.28, 0.05, 0.12), fine_fab, rot=(-0.18, 0.0, 0.0), bevel=0.02)
            for sx in (-0.27, 0.27):
                b.tube_path(f"arm_{sx:+.2f}", [(sx * 0.85, 0.02, seat_h - 0.02), (sx, 0.02, seat_h + 0.20), (sx, -0.15, seat_h + 0.20)], 0.020, dark_m, segs=8)
                b.box(f"armpad_{sx:+.2f}", (sx, -0.06, seat_h + 0.22), (0.07, 0.26, 0.025), dark_m, bevel=0.01)
    elif item_id == "int-coffee-table":
        b.cyl("marble_top", (0.0, 0.0, 0.42), 0.54, 0.54, 0.04, marble, segs=32, bevel_caps=0.01)
        for i in range(3):
            a = (2.0 * math.pi * i) / 3.0
            b.tube_path(f"leg_{i}", [(math.cos(a) * 0.42, math.sin(a) * 0.42, 0.40), (math.cos(a) * 0.36, math.sin(a) * 0.36, 0.0)], 0.018, brass, segs=8)
    elif item_id in ("int-pendant-ring", "int-floor-lamp"):
        glow = b.emissive_mat("lamp_glow", "#fef3c7", strength=4.2)
        if item_id == "int-pendant-ring":
            pts = [(math.cos(2 * math.pi * k / 32.0) * 0.52, math.sin(2 * math.pi * k / 32.0) * 0.52, 0.16) for k in range(33)]
            b.tube_path("halo", pts, 0.036, glow, segs=12)
            for i in range(3):
                a = (2.0 * math.pi * i) / 3.0
                b.cyl(f"wire_{i}", (math.cos(a) * 0.52, math.sin(a) * 0.52, 0.48), 0.006, 0.006, 0.64, brass, segs=6)
            b.cyl("canopy", (0.0, 0.0, 0.78), 0.14, 0.14, 0.04, brass, segs=18)
        else:
            b.cyl("base", (0.0, 0.0, 0.025), 0.18, 0.20, 0.05, marble, segs=22)
            b.tube_path("stem", [(0.0, 0.0, 0.04), (0.0, 0.10, 1.25), (0.0, -0.18, 1.72)], 0.018, brass, segs=10)
            b.cyl("shade", (0.0, -0.22, 1.54), 0.14, 0.22, 0.22, glow, segs=22)
    elif item_id in ("pingpong", "basketball-stand"):
        if item_id == "pingpong":
            b.box("table", (0.0, 0.0, 0.76), (2.40, 1.48, 0.06), b.pbr_mat("tt_b", "detail_painted", tint="#1d4ed8", roughness=0.30), bevel=0.015)
            b.box("center_line", (0.0, 0.0, 0.795), (2.38, 0.025, 0.008), white)
            b.box("net", (0.0, 0.0, 0.87), (0.02, 1.56, 0.15), white, bevel=0.004)
            for lx in (-0.95, 0.95):
                for ly in (-0.56, 0.56):
                    b.cyl(f"leg_{lx:+.1f}_{ly:+.1f}", (lx, ly, 0.37), 0.032, 0.032, 0.74, dark_m, segs=10)
        else:
            b.box("base", (0.0, 0.65, 0.18), (0.95, 1.15, 0.36), dark_m, bevel=0.05)
            b.tube_path("post", [(0.0, 0.55, 0.32), (0.0, 0.35, 2.75), (0.0, -0.42, 2.75)], 0.075, dark_m, segs=12)
            b.box("backboard", (0.0, -0.42, 2.92), (1.65, 0.05, 1.05), glass, bevel=0.02)
            b.box("rim_brk", (0.0, -0.45, 2.66), (0.14, 0.12, 0.12), b.pbr_mat("or_r", "detail_painted", tint="#ea580c"), bevel=0.01)
            pts = [(math.cos(2 * math.pi * k / 20.0) * 0.24, -0.68 + math.sin(2 * math.pi * k / 20.0) * 0.24, 2.66) for k in range(21)]
            b.tube_path("rim", pts, 0.018, b.pbr_mat("or_r", "detail_painted", tint="#ea580c"), segs=8)
    elif item_id in ("int-office-workstation-4", "int-office-workstation-2", "meeting-table", "exec-desk-l", "desk-set", "desk-chair", "int-dining-table", "int-conf-table-long", "int-lab-bench", "reception-desk", "int-reception-counter"):
        w_t = 3.2 if "long" in item_id else (2.6 if ("4" in item_id or "reception" in item_id or "lab" in item_id) else (1.35 if item_id in ("desk-set", "desk-chair") else 2.1))
        d_t = 1.4 if ("4" in item_id or "long" in item_id or "dining" in item_id) else (0.78 if item_id in ("desk-set", "desk-chair") else 1.05)
        h_t = 1.08 if "reception" in item_id else 0.76
        if "reception" in item_id:
            # Architectural fluted-wood + white Carrara marble tiered reception counter with brass toe-kick & backlit lip!
            b.box("toekick", (0.0, 0.0, 0.06), (w_t * 0.94, d_t * 0.88, 0.12), brass, bevel=0.01)
            b.box("lower_body", (0.0, 0.04, 0.44), (w_t, d_t * 0.90, 0.66), walnut, bevel=0.03)
            for si in range(13):
                sx = -w_t * 0.46 + (w_t * 0.92 * si) / 12.0
                b.box(f"slat_{si}", (sx, -d_t * 0.43, 0.44), (0.045, 0.05, 0.62), walnut, bevel=0.008)
            b.box("marble_upper", (0.0, -0.04, 0.90), (w_t * 1.02, d_t * 0.84, 0.30), marble, bevel=0.035)
            b.box("led_strip", (0.0, -d_t * 0.45, 0.75), (w_t * 0.92, 0.03, 0.03), b.emissive_mat("rec_g", "#fef3c7", 3.0))
            b.box("inner_desk", (0.0, d_t * 0.24, 0.74), (w_t * 0.92, d_t * 0.48, 0.05), oak, bevel=0.01)
        else:
            b.box("top", (0.0, 0.0, h_t), (w_t, d_t, 0.055), walnut if "dining" in item_id else (dark_m if "lab" in item_id else oak), bevel=0.015)
            b.box("apron", (0.0, 0.0, h_t - 0.06), (w_t * 0.90, d_t * 0.82, 0.065), dark_m, bevel=0.01)
            for lx in (-w_t * 0.44, w_t * 0.44):
                for ly in (-d_t * 0.40, d_t * 0.40):
                    b.box(f"leg_{lx:+.2f}_{ly:+.2f}", (lx, ly, h_t * 0.49), (0.055, 0.055, h_t - 0.03), dark_m, bevel=0.008)
            if item_id in ("desk-set", "desk-chair"):
                # Genuine desk + bookbox/drawer + matching tucked chair!
                b.box("bookbox", (0.0, 0.0, h_t - 0.12), (w_t * 0.82, d_t * 0.72, 0.14), oak, bevel=0.012)
                # Matching chair tucked in front
                cy = -d_t * 0.62
                b.box("ch_seat", (0.0, cy, 0.45), (0.44, 0.42, 0.045), oak, bevel=0.012)
                b.box("ch_back", (0.0, cy - 0.19, 0.68), (0.44, 0.04, 0.24), oak, bevel=0.01)
                for cx in (-0.19, 0.19):
                    for cly in (-0.18, 0.18):
                        b.cyl(f"cleg_{cx:+.2f}_{cly:+.2f}", (cx, cy + cly, 0.22), 0.016, 0.018, 0.44, dark_m, segs=8)
                    b.cyl(f"cbpost_{cx:+.2f}", (cx, cy - 0.19, 0.58), 0.014, 0.014, 0.30, dark_m, segs=8)
            elif item_id == "int-dining-table":
                # 6 upholstered walnut dining chairs arranged neatly around the table!
                for side in (-1.0, 1.0):
                    for ci in range(3):
                        cx = -0.66 + ci * 0.66
                        cy = side * (d_t * 0.60)
                        b.box(f"ds_{side:+.0f}_{ci}", (cx, cy, 0.46), (0.44, 0.44, 0.06), cream_fab, bevel=0.015)
                        b.box(f"db_{side:+.0f}_{ci}", (cx, cy + side * 0.20, 0.68), (0.42, 0.05, 0.44), walnut, bevel=0.012)
                        for clx in (-0.18, 0.18):
                            for cly in (-0.18, 0.18):
                                b.cyl(f"dl_{side:+.0f}_{ci}_{clx:+.2f}_{cly:+.2f}", (cx + clx, cy + cly, 0.22), 0.016, 0.014, 0.44, walnut, segs=8)
            elif item_id == "int-lab-bench":
                # Overhead stainless reagent shelf + water tap + sink basin + under-bench drawer pedestals!
                for sx in (-w_t * 0.32, w_t * 0.32):
                    b.box(f"lped_{sx:+.2f}", (sx, 0.0, 0.36), (0.72, d_t * 0.84, 0.68), white, bevel=0.02)
                for sx in (-w_t * 0.38, 0.0, w_t * 0.38):
                    b.box(f"rpost_{sx:+.2f}", (sx, 0.0, h_t + 0.36), (0.05, 0.05, 0.70), dark_m, bevel=0.006)
                b.box("reagent_shelf", (0.0, 0.0, h_t + 0.56), (w_t * 0.88, 0.34, 0.04), glass, bevel=0.008)
                b.tube_path("faucet", [(w_t * 0.36, 0.0, h_t + 0.02), (w_t * 0.36, 0.0, h_t + 0.28), (w_t * 0.36, -0.14, h_t + 0.24)], 0.014, brass, segs=8)
            elif item_id == "exec-desk-l":
                b.box("l_return", (w_t * 0.32, d_t * 0.82, h_t - 0.01), (d_t * 0.72, d_t * 0.92, 0.05), walnut, bevel=0.015)
                b.box("l_ped", (w_t * 0.32, d_t * 0.98, h_t * 0.48), (d_t * 0.66, 0.56, h_t - 0.06), dark_m, bevel=0.02)
                b.box("modesty", (0.0, -d_t * 0.42, h_t * 0.58), (w_t * 0.88, 0.04, h_t * 0.56), walnut, bevel=0.01)
            elif "workstation" in item_id:
                b.box("divider", (0.0, 0.0, h_t + 0.22), (w_t * 0.96, 0.04, 0.38), glass, bevel=0.008)
                scr_m = b.decal_mat("mon_ui", "screen_noc_ui.png", emissive_strength=1.2)
                for mx in ((-0.65, 0.65) if "4" in item_id else (0.0,)):
                    b.box(f"mfoot_{mx:+.2f}", (mx, -0.22, h_t + 0.03), (0.20, 0.16, 0.025), dark_m, bevel=0.006)
                    b.cyl(f"mneck_{mx:+.2f}", (mx, -0.20, h_t + 0.14), 0.022, 0.026, 0.22, dark_m, segs=10)
                    b.box(f"mon_{mx:+.2f}", (mx, -0.22, h_t + 0.26), (0.56, 0.04, 0.34), dark_m, bevel=0.01)
                    b.decal_plate(f"mscr_{mx:+.2f}", (mx, -0.242, h_t + 0.26), 0.52, 0.30, 0.006, scr_m)
    elif item_id in ("int-tv-console", "int-projector-screen", "int-partition-screen"):
        if item_id == "int-tv-console":
            b.box("console", (0.0, 0.0, 0.26), (2.1, 0.46, 0.42), walnut, bevel=0.025)
            b.box("tv", (0.0, 0.05, 0.88), (1.38, 0.05, 0.78), dark_m, bevel=0.015)
            b.decal_plate("tv_ui", (0.0, 0.02, 0.88), 1.32, 0.72, 0.006, b.decal_mat("tv_s", "screen_noc_ui.png", emissive_strength=1.2))
        else:
            # Modern brushed-aluminum acoustic office partition screen with stabilizer feet, fabric kick-panel & frosted glass top!
            alu = b.pbr_mat("part_alu", "detail_metal", tint="#cbd5e1", metallic=0.86, roughness=0.28)
            fab_p = b.pbr_mat("part_fab", "detail_fabric", tint="#94a3b8", metallic=0.0, roughness=0.84)
            frost = b.glass_mat("part_gl", "#cfe2f2", alpha=0.52, roughness=0.18, metallic=0.08)
            for sx in (-1.18, 1.18):
                b.box(f"foot_{sx:+.2f}", (sx, 0.0, 0.025), (0.08, 0.42, 0.05), dark_m, bevel=0.01)
                b.box(f"post_{sx:+.2f}", (sx, 0.0, 0.90), (0.055, 0.06, 1.72), alu, bevel=0.008)
            b.box("rail_bot", (0.0, 0.0, 0.09), (2.32, 0.055, 0.05), alu, bevel=0.006)
            b.box("rail_mid", (0.0, 0.0, 1.08), (2.32, 0.055, 0.045), alu, bevel=0.006)
            b.box("rail_top", (0.0, 0.0, 1.74), (2.32, 0.055, 0.05), alu, bevel=0.006)
            b.box("acoustic_low", (0.0, 0.0, 0.58), (2.28, 0.04, 0.94), fab_p, bevel=0.006)
            b.box("frosted_hi", (0.0, 0.0, 1.41), (2.28, 0.022, 0.62), frost, bevel=0.004)
    elif item_id in ("int-copier-mfp", "int-water-dispenser", "int-vanity-bath"):
        if item_id == "int-water-dispenser":
            b.box("body", (0.0, 0.0, 0.46), (0.38, 0.38, 0.92), white, bevel=0.03)
            b.cyl("carboy", (0.0, 0.0, 1.12), 0.14, 0.14, 0.42, b.glass_mat("jug", "#38bdf8", alpha=0.58), segs=20, bevel_caps=0.04)
        elif item_id == "int-vanity-bath":
            b.box("cab", (0.0, 0.0, 0.42), (1.15, 0.52, 0.78), oak, bevel=0.025)
            b.box("counter", (0.0, 0.0, 0.84), (1.20, 0.55, 0.06), marble, bevel=0.015)
            b.box("back_wall", (0.0, 0.26, 1.38), (1.18, 0.05, 1.08), marble, bevel=0.01)
            b.cyl("basin", (0.0, -0.02, 0.90), 0.24, 0.18, 0.12, white, segs=24)
            b.box("mirror", (0.0, 0.22, 1.48), (1.05, 0.04, 0.82), b.pbr_mat("bmir", "detail_metal", tint="#e2e8f0", metallic=0.96, roughness=0.06), bevel=0.015)
        else:
            b.box("base", (0.0, 0.0, 0.42), (0.68, 0.64, 0.82), white, bevel=0.03)
            b.box("scanner_top", (0.0, 0.0, 0.92), (0.70, 0.64, 0.14), dark_m, bevel=0.02)
            b.box("panel", (0.20, -0.34, 0.86), (0.24, 0.08, 0.14), dark_m, rot=(0.55, 0.0, 0.0), bevel=0.01)
    else:
        # Bookshelf / Wardrobe / Kitchen island & cabinet / Fume hood / Showcase / Shelves / Locker / File cabinet / Bedside table
        w_c = 1.6 if "bookshelf" in item_id or "wardrobe" in item_id or "kitchen" in item_id or "shelf" in item_id else 0.95
        h_c = 2.05 if ("bookshelf" in item_id or "wardrobe" in item_id or "fume" in item_id or "showcase" in item_id or "locker" in item_id or "cabinet" in item_id) else 0.92
        d_c = 0.62 if "kitchen" in item_id or "fume" in item_id else 0.48
        if item_id in ("int-bookshelf-tall", "int-display-island", "int-supermarket-shelf"):
            for sx in (-w_c * 0.48, w_c * 0.48):
                b.box(f"side_{sx:+.2f}", (sx, 0.0, h_c * 0.5), (0.05, d_c, h_c), dark_m, bevel=0.008)
            book_cols = ("#5c4033", "#3b4d61", "#4a5a48", "#8c7a6b", "#2d3748")
            for si in range(5):
                sz = 0.18 + si * (h_c - 0.30) / 4.0
                b.box(f"shelf_{si}", (0.0, 0.0, sz), (w_c, d_c, 0.04), oak, bevel=0.006)
                if si < 4:
                    for bi in range(6):
                        bh = 0.20 + ((si * 3 + bi) % 3) * 0.035
                        b.box(f"item_{si}_{bi}", (-w_c * 0.36 + bi * (w_c * 0.14), 0.0, sz + 0.02 + bh * 0.5), (0.065, d_c * 0.62, bh), b.pbr_mat(f"bk_{(si+bi)%5}", "detail_fabric", tint=book_cols[(si + bi) % 5], roughness=0.78), bevel=0.006)
        elif item_id in ("int-fume-hood", "int-display-showcase"):
            b.box("base", (0.0, 0.0, 0.42), (w_c, d_c, 0.84), white if "fume" in item_id else walnut, bevel=0.025)
            b.box("glass_box", (0.0, 0.0, 1.38), (w_c * 0.96, d_c * 0.94, 1.12), glass, bevel=0.015)
            b.box("top_cap", (0.0, 0.0, 1.98), (w_c, d_c, 0.16), dark_m if "fume" in item_id else walnut, bevel=0.02)
        elif item_id == "int-file-cabinet":
            steel_c = b.pbr_mat("st_cab", "detail_metal", tint="#94a3b8", metallic=0.68, roughness=0.38)
            b.box("body", (0.0, 0.0, h_c * 0.5), (w_c, d_c, h_c), steel_c, bevel=0.02)
            for di in range(4):
                dz = 0.28 + di * (h_c - 0.38) / 3.5
                b.box(f"drw_{di}", (0.0, -d_c * 0.51, dz), (w_c * 0.90, 0.03, 0.36), steel_c, bevel=0.012)
                b.box(f"hdl_{di}", (0.0, -d_c * 0.54, dz + 0.04), (0.24, 0.03, 0.04), dark_m, bevel=0.006)
        elif item_id == "int-kitchen-island":
            # Authentic modern waterfall-marble kitchen island with recessed sink, gooseneck faucet, walnut drawers & 2 stools!
            chrome = b.pbr_mat("chr", "detail_metal", tint="#e2e8f0", metallic=0.95, roughness=0.14)
            b.box("base_cab", (0.0, 0.08, 0.42), (2.10, 0.72, 0.82), walnut, bevel=0.02)
            for di in range(3):
                b.box(f"drw_{di}", (-0.64 + di * 0.64, 0.45, 0.44), (0.58, 0.03, 0.72), walnut, bevel=0.01)
            b.box("counter_top", (0.0, 0.0, 0.88), (2.22, 1.02, 0.07), marble, bevel=0.018)
            for sx in (-1.08, 1.08):
                b.box(f"waterfall_{sx:+.2f}", (sx, 0.0, 0.44), (0.07, 1.02, 0.86), marble, bevel=0.015)
            b.box("sink_basin", (-0.42, 0.08, 0.90), (0.64, 0.44, 0.05), dark_m, bevel=0.01)
            b.tube_path("faucet", [(-0.42, 0.34, 0.92), (-0.42, 0.34, 1.24), (-0.42, 0.14, 1.22), (-0.42, 0.10, 1.14)], 0.018, chrome, segs=10)
            for sx in (-0.52, 0.52):
                b.cyl(f"st_seat_{sx:+.2f}", (sx, -0.58, 0.64), 0.18, 0.17, 0.06, cream_fab, segs=18)
                b.cyl(f"st_leg_{sx:+.2f}", (sx, -0.58, 0.32), 0.025, 0.035, 0.62, dark_m, segs=10)
                b.cyl(f"st_base_{sx:+.2f}", (sx, -0.58, 0.02), 0.16, 0.18, 0.04, dark_m, segs=16)
        elif item_id == "int-kitchen-cabinet":
            # Full wall kitchen cabinetry: lower base doors, marble countertop, induction stove, backsplash, range hood & upper cabinets!
            chrome = b.pbr_mat("chr", "detail_metal", tint="#e2e8f0", metallic=0.95, roughness=0.14)
            b.box("lower_cab", (0.0, 0.0, 0.42), (2.72, 0.62, 0.84), white, bevel=0.02)
            for ci in range(4):
                b.box(f"ldoor_{ci}", (-0.98 + ci * 0.65, -0.32, 0.44), (0.60, 0.03, 0.74), white, bevel=0.01)
                b.box(f"lhdl_{ci}", (-0.98 + ci * 0.65, -0.345, 0.66), (0.18, 0.02, 0.025), brass, bevel=0.005)
            b.box("counter", (0.0, 0.0, 0.86), (2.78, 0.66, 0.05), marble, bevel=0.012)
            b.box("cooktop", (-0.45, 0.0, 0.895), (0.76, 0.50, 0.02), dark_m, bevel=0.006)
            b.box("backsplash", (0.0, 0.29, 1.48), (2.76, 0.06, 1.24), marble, bevel=0.008)
            # Range hood + flanking upper oak wall cabinets seated flush against backsplash
            b.box("hood_canopy", (-0.45, 0.04, 1.54), (0.86, 0.50, 0.16), chrome, bevel=0.02)
            b.box("hood_chimney", (-0.45, 0.14, 1.88), (0.34, 0.28, 0.56), chrome, bevel=0.015)
            b.box("upper_r", (0.72, 0.09, 1.78), (1.32, 0.38, 0.68), oak, bevel=0.02)
            b.box("upper_l", (-1.12, 0.09, 1.78), (0.48, 0.38, 0.68), oak, bevel=0.02)
        elif item_id == "int-bedside-table":
            # Walnut 2-drawer nightstand on tapered brass legs topped with glowing ceramic bedside lamp!
            b.box("body", (0.0, 0.0, 0.36), (0.54, 0.44, 0.38), walnut, bevel=0.02)
            for dz in (0.27, 0.45):
                b.box(f"drw_{dz:.2f}", (0.0, -0.225, dz), (0.48, 0.025, 0.15), walnut, bevel=0.008)
                b.cyl(f"knob_{dz:.2f}", (0.0, -0.25, dz), 0.016, 0.016, 0.025, brass, segs=10, rot=(math.pi * 0.5, 0.0, 0.0))
            for lx in (-0.22, 0.22):
                for ly in (-0.17, 0.17):
                    b.cyl(f"leg_{lx:+.2f}_{ly:+.2f}", (lx, ly, 0.09), 0.018, 0.012, 0.18, brass, segs=8)
            # Glowing ceramic bedside table lamp on top
            b.lathe("lamp_base", [(0.07, 0.55), (0.10, 0.63), (0.04, 0.72)], (0.04, 0.02, 0.0), white, segs=18)
            b.cyl("shade", (0.04, 0.02, 0.84), 0.10, 0.14, 0.18, b.emissive_mat("blamp", "#fef3c7", 3.4), segs=22)
        elif item_id == "int-locker-bank":
            # 6-door (3 columns x 2 tiers) steel staff locker bank with louvered vents & recessed handles!
            steel_l = b.pbr_mat("st_lck", "detail_metal", tint="#94a3b8", metallic=0.65, roughness=0.38)
            b.box("plinth", (0.0, 0.0, 0.06), (1.78, 0.48, 0.12), dark_m, bevel=0.01)
            b.box("carcass", (0.0, 0.0, 1.02), (1.78, 0.48, 1.84), steel_l, bevel=0.02)
            for ci in range(3):
                for ri in range(2):
                    lx = -0.56 + ci * 0.56
                    lz = 0.58 + ri * 0.88
                    b.box(f"ld_{ci}_{ri}", (lx, -0.245, lz), (0.52, 0.03, 0.84), steel_l, bevel=0.008)
                    b.box(f"vent_{ci}_{ri}", (lx, -0.265, lz + 0.28), (0.34, 0.02, 0.14), dark_m, bevel=0.004)
                    b.box(f"hdl_{ci}_{ri}", (lx + 0.18, -0.265, lz), (0.04, 0.03, 0.14), dark_m, bevel=0.005)
        else:  # cabinet-white, int-wardrobe-door (framed shaker-style 2/4-door cabinet with crown molding & plinth!)
            n_doors = 4 if "wardrobe" in item_id else 2
            cmat = white if item_id == "cabinet-white" else oak
            b.box("plinth", (0.0, 0.0, 0.06), (w_c * 0.96, d_c * 0.94, 0.12), dark_m, bevel=0.01)
            b.box("body", (0.0, 0.0, h_c * 0.5 + 0.04), (w_c, d_c, h_c - 0.10), cmat, bevel=0.02)
            b.box("crown", (0.0, 0.0, h_c + 0.02), (w_c * 1.04, d_c * 1.04, 0.07), cmat, bevel=0.015)
            dw = (w_c - 0.06) / n_doors
            for di in range(n_doors):
                dx = -w_c * 0.5 + 0.03 + dw * (di + 0.5)
                b.box(f"door_{di}", (dx, -d_c * 0.51, h_c * 0.5 + 0.04), (dw - 0.025, 0.03, h_c - 0.20), cmat, bevel=0.01)
                b.box(f"panel_{di}", (dx, -d_c * 0.528, h_c * 0.5 + 0.04), (dw - 0.12, 0.015, h_c - 0.36), walnut if cmat == oak else b.pbr_mat("shk_in", "detail_painted", tint="#e2e8f0"), bevel=0.006)
                hx = dx + (dw * 0.34 if di % 2 == 0 else -dw * 0.34)
                b.cyl(f"hdl_{di}", (hx, -d_c * 0.55, h_c * 0.52), 0.011, 0.011, 0.20, brass, segs=8)

    if item_id == "int-dining-table":
        return b.normalize((size[0] * 1.45, size[1], size[2] * 1.45), uniform=True)
    return b.normalize(size, uniform=True)


# ---------------------------------------------------------------------------
# 2. ALL 27 `datacenter-kit` Bespoke Power/Cooling/Server Models
# ---------------------------------------------------------------------------
def build_datacenter_asset(col: bpy.types.Collection, item_id: str, size: tuple[float, float, float]) -> list[bpy.types.Object]:
    b = HDSceneBuilder(col, f"dc_{item_id}")
    rack_dark = b.pbr_mat("rack", "detail_metal", tint="#1c222b", metallic=0.72, roughness=0.38)
    mesh_front = b.pbr_mat("smesh", "server_mesh", normal_strength=1.1)
    steel = b.pbr_mat("steel", "detail_metal", tint="#64748b", metallic=0.84, roughness=0.32)
    galv = b.pbr_mat("galv", "detail_galv", tint="#cbd5e1", metallic=0.86, roughness=0.34)
    blue = b.pbr_mat("blue", "detail_painted", tint="#1d4ed8", roughness=0.34)
    red = b.pbr_mat("red", "detail_painted", tint="#dc2626", roughness=0.30)
    copper = b.pbr_mat("copper", "detail_metal", tint="#b87333", metallic=0.92, roughness=0.24)
    glass = b.glass_mat("glass", "#1c4a6e", alpha=0.52)

    if item_id == "dc-chiller-water":
        # Genuine dual-barrel centrifugal water chiller with bolted flanges, saddles, gauges, piping & front-visible LCD console!
        b.box("skid", (0.0, 0.0, 0.12), (2.2, 3.65, 0.24), rack_dark, bevel=0.03)
        for sy in (-1.15, 1.15):
            b.box(f"saddle_{sy:+.2f}", (0.0, sy, 0.36), (1.96, 0.16, 0.36), rack_dark, bevel=0.02)
        b.cyl("evap", (-0.50, 0.0, 0.74), 0.44, 0.44, 3.25, blue, segs=28, rot=(math.pi * 0.5, 0.0, 0.0), bevel_caps=0.05)
        b.cyl("cond", (0.50, 0.0, 0.78), 0.48, 0.48, 3.25, steel, segs=28, rot=(math.pi * 0.5, 0.0, 0.0), bevel_caps=0.05)
        for fy in (-1.45, 0.0, 1.45):
            b.cyl(f"eflg_{fy:+.2f}", (-0.50, fy, 0.74), 0.49, 0.49, 0.07, rack_dark, segs=24, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl(f"cflg_{fy:+.2f}", (0.50, fy, 0.78), 0.53, 0.53, 0.07, rack_dark, segs=24, rot=(math.pi * 0.5, 0.0, 0.0))
        b.cyl("comp", (0.0, -0.25, 1.58), 0.36, 0.40, 1.40, blue, segs=24, rot=(math.pi * 0.5, 0.0, 0.0), bevel_caps=0.04)
        b.cyl("volute", (0.0, -1.02, 1.58), 0.48, 0.46, 0.34, steel, segs=24, rot=(math.pi * 0.5, 0.0, 0.0), bevel_caps=0.04)
        b.tube_path("pipe_a", [(-0.50, -0.5, 1.14), (-0.50, -0.5, 1.58), (-0.28, -0.5, 1.58)], 0.12, galv, segs=12)
        b.tube_path("pipe_b", [(0.50, 0.4, 1.24), (0.50, 0.4, 1.58), (0.28, 0.4, 1.58)], 0.12, galv, segs=12)
        b.tube_path("pipe_c", [(-0.50, 1.1, 1.14), (-0.50, 1.1, 1.55), (0.50, 1.1, 1.55), (0.50, 1.1, 1.24)], 0.085, copper, segs=10)
        # Front-angled LCD touch control panel clearly visible from hero 3/4 view!
        b.box("ctrl_cab", (-0.88, -1.32, 1.22), (0.52, 0.42, 1.05), galv, bevel=0.025)
        b.decal_plate("ch_ui", (-0.88, -1.532, 1.44), 0.40, 0.30, 0.01, b.decal_mat("cui", "screen_noc_ui.png", emissive_strength=1.4))
        b.cyl("estop", (-0.72, -1.54, 1.16), 0.035, 0.035, 0.04, red, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
    elif item_id == "dc-fire-fm200":
        # Bank of 6 red high-pressure FM-200 gas cylinders + skid base + retention straps + brass discharge manifold!
        b.box("fskid", (0.0, 0.02, 0.04), (1.62, 0.42, 0.08), rack_dark, bevel=0.015)
        b.box("frame", (0.0, 0.14, 0.92), (1.56, 0.10, 1.78), rack_dark, bevel=0.02)
        for sz in (0.52, 1.12):
            b.box(f"cstrap_{sz:.2f}", (0.0, 0.04, sz), (1.54, 0.22, 0.06), rack_dark, bevel=0.008)
        for i in range(6):
            cx = -0.62 + i * 0.25
            b.cyl(f"cyl_{i}", (cx, -0.06, 0.76), 0.105, 0.105, 1.42, red, segs=18, bevel_caps=0.04)
            b.cyl(f"valve_{i}", (cx, -0.06, 1.56), 0.035, 0.045, 0.18, copper, segs=10)
        b.cyl("manifold", (0.0, -0.06, 1.68), 0.045, 0.045, 1.52, steel, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
    elif item_id == "dc-cold-aisle-pod":
        # Micro-module enclosed cold aisle containment pod (twin contiguous rack rows + skylight glass roof + sliding doors)
        for sx in (-1.15, 1.15):
            for ri in range(3):
                b.box(f"rk_{sx:+.1f}_{ri}", (sx, -0.85 + ri * 0.85, 1.08), (0.82, 0.86, 2.16), rack_dark, bevel=0.025)
                b.box(f"ms_{sx:+.1f}_{ri}", (sx + (-0.42 if sx > 0 else 0.42), -0.85 + ri * 0.85, 1.08), (0.04, 0.72, 2.02), mesh_front, bevel=0.005)
        b.box("skylight", (0.0, 0.0, 2.18), (1.76, 2.58, 0.08), glass, bevel=0.01)
        b.box("door_f", (0.0, -1.28, 1.08), (1.54, 0.06, 2.12), glass, bevel=0.01)
        b.box("header_glow", (0.0, -1.32, 2.18), (1.68, 0.06, 0.12), b.emissive_mat("pod_led", "#38bdf8", 3.5), bevel=0.01)
    elif item_id == "dc-diesel-generator":
        # Acoustic ISO containerized diesel genset with skid, service doors, intake louvers, top silencer & exhaust stack!
        b.box("skid", (0.0, 0.0, 0.12), (2.42, 5.35, 0.24), rack_dark, bevel=0.03)
        b.box("container", (0.0, 0.0, 1.36), (2.35, 5.2, 2.25), b.pbr_mat("dgen", "corrugated_steel", tint="#1e3a5f"), bevel=0.04)
        for sx in (-1.18, 1.18):
            for dy in (-1.45, 0.0, 1.45):
                b.box(f"door_{sx:+.2f}_{dy:+.2f}", (sx, dy, 1.28), (0.04, 1.15, 1.75), steel, bevel=0.01)
        b.box("louver", (0.0, -2.62, 1.35), (1.85, 0.08, 1.45), rack_dark, bevel=0.015)
        b.box("ctrl_win", (1.19, -1.45, 1.62), (0.05, 0.56, 0.44), glass, bevel=0.01)
        b.cyl("silencer", (0.0, 1.25, 2.74), 0.32, 0.32, 1.85, galv, segs=20, rot=(math.pi * 0.5, 0.0, 0.0), bevel_caps=0.04)
        b.cyl("exhaust", (0.0, 2.15, 3.05), 0.16, 0.18, 0.95, steel, segs=16)
    elif item_id == "dc-dry-transformer":
        b.box("base", (0.0, 0.0, 0.12), (1.56, 1.15, 0.24), rack_dark, bevel=0.02)
        b.box("yoke_bot", (0.0, 0.0, 0.30), (1.42, 0.34, 0.22), steel, bevel=0.02)
        for cx in (-0.46, 0.0, 0.46):
            b.cyl(f"coil_{cx:+.2f}", (cx, 0.0, 1.06), 0.22, 0.22, 1.50, copper, segs=22, bevel_caps=0.03)
        b.box("yoke_top", (0.0, 0.0, 1.82), (1.42, 0.34, 0.20), steel, bevel=0.02)
    elif item_id == "dc-monitoring-wall":
        # 3x2 tiled NOC digital-twin video wall on steel structural floor stand + curved operator console desk!
        b.box("stand_base", (0.0, 0.14, 0.06), (3.35, 0.72, 0.12), rack_dark, bevel=0.02)
        for sx in (-1.35, 0.0, 1.35):
            b.box(f"stcol_{sx:+.2f}", (sx, 0.18, 1.18), (0.12, 0.14, 2.18), steel, bevel=0.015)
        b.box("frame", (0.0, 0.02, 1.28), (3.48, 0.18, 2.08), rack_dark, bevel=0.03)
        b.decal_plate("wall_ui", (0.0, -0.08, 1.28), 3.30, 1.92, 0.01, b.decal_mat("noc_w", "screen_noc_ui.png", emissive_strength=1.7))
        # Subtle tile bezel grid lines (3x2)
        for bx in (-0.56, 0.56):
            b.box(f"vbez_{bx:+.2f}", (bx, -0.088, 1.28), (0.025, 0.02, 1.94), rack_dark)
        b.box("hbez", (0.0, -0.088, 1.28), (3.32, 0.02, 0.025), rack_dark)
    elif item_id == "dc-kvm-console":
        b.box("desk", (0.0, 0.0, 0.74), (1.56, 0.90, 0.06), rack_dark, bevel=0.02)
        for sx in (-0.68, 0.68):
            b.box(f"leg_{sx:+.2f}", (sx, 0.0, 0.36), (0.08, 0.78, 0.72), steel, bevel=0.015)
        for mx in (-0.36, 0.36):
            b.box(f"mfoot_{mx:+.2f}", (mx, 0.20, 0.775), (0.20, 0.16, 0.025), steel, bevel=0.006)
            b.cyl(f"mneck_{mx:+.2f}", (mx, 0.22, 0.88), 0.024, 0.028, 0.22, steel, segs=10)
            b.box(f"mon_{mx:+.2f}", (mx, 0.20, 1.02), (0.64, 0.05, 0.40), rack_dark, bevel=0.015)
            b.decal_plate(f"mscr_{mx:+.2f}", (mx, 0.172, 1.02), 0.60, 0.36, 0.006, b.decal_mat(f"kui_{mx:+.2f}", "screen_noc_ui.png", emissive_strength=1.4))
    elif item_id in ("dc-cable-tray-3tier", "dc-busway-tap", "dc-raised-floor"):
        if item_id == "dc-raised-floor":
            for gi in (-0.8, 0.0, 0.8):
                b.box(f"strx_{gi:+.1f}", (0.0, gi, 0.31), (1.68, 0.04, 0.04), steel, bevel=0.004)
                b.box(f"stry_{gi:+.1f}", (gi, 0.0, 0.31), (0.04, 1.68, 0.04), steel, bevel=0.004)
            for ix in range(3):
                for iy in range(3):
                    b.box(f"tile_{ix}_{iy}", (-0.8 + ix * 0.8, -0.8 + iy * 0.8, 0.36), (0.78, 0.78, 0.05), galv if (ix + iy) % 2 else mesh_front, bevel=0.008)
                    b.cyl(f"ped_{ix}_{iy}", (-0.8 + ix * 0.8, -0.8 + iy * 0.8, 0.17), 0.025, 0.035, 0.34, steel, segs=8)
        elif item_id == "dc-cable-tray-3tier":
            # Authentic 3-tier datacenter ladder cable tray with twin side rails, 7 rungs/tier, Unistrut trapeze brackets, hanger rods & color cable bundles!
            c_mats = (blue, b.pbr_mat("c_yel", "detail_painted", tint="#eab308"), red)
            for sx in (-0.95, 0.95):
                for sy in (-0.28, 0.28):
                    b.cyl(f"hrod_{sx:+.2f}_{sy:+.2f}", (sx, sy, 0.44), 0.016, 0.016, 0.88, steel, segs=8)
                b.box(f"hbar_{sx:+.2f}", (sx, 0.0, 0.88), (0.06, 0.64, 0.04), steel, bevel=0.008)
            for ti in range(3):
                tz = 0.14 + ti * 0.27
                for sx in (-0.95, 0.95):
                    b.box(f"trp_{sx:+.2f}_{ti}", (sx, 0.0, tz - 0.045), (0.055, 0.62, 0.04), steel, bevel=0.006)
                for sy in (-0.24, 0.24):
                    b.box(f"rail_{ti}_{sy:+.2f}", (0.0, sy, tz), (2.55, 0.035, 0.09), galv, bevel=0.006)
                for ri in range(7):
                    b.box(f"rung_{ti}_{ri}", (-1.08 + ri * 0.36, 0.0, tz - 0.025), (0.04, 0.48, 0.025), galv, bevel=0.004)
                for cy in (-0.10, 0.10):
                    b.cyl(f"cbl_{ti}_{cy:+.2f}", (0.0, cy, tz + 0.025), 0.042, 0.042, 2.52, c_mats[ti], segs=10, rot=(0.0, math.pi * 0.5, 0.0))
        else:  # dc-busway-tap: ribbed extruded busway duct + bolted tap-off breaker box + suspension hangers!
            b.box("duct_body", (0.0, 0.0, 0.28), (2.45, 0.24, 0.20), galv, bevel=0.015)
            for sy in (-0.125, 0.125):
                b.box(f"bus_rib_{sy:+.3f}", (0.0, sy, 0.28), (2.44, 0.025, 0.06), copper, bevel=0.005)
            b.box("tap_box", (0.25, 0.0, 0.06), (0.58, 0.34, 0.34), rack_dark, bevel=0.02)
            b.box("breaker_hdl", (0.25, -0.18, 0.08), (0.14, 0.06, 0.08), red, bevel=0.01)
            for hx in (-0.95, 0.95):
                b.box(f"hgr_{hx:+.2f}", (hx, 0.0, 0.44), (0.06, 0.32, 0.18), steel, bevel=0.008)
    elif item_id in ("outdoor-substation", "substation-gis"):
        b.box("base", (0.0, 0.0, 0.14), (3.2, 2.2, 0.28), b.pbr_mat("c_sub", "detail_concrete", tint="#8c949e", metallic=0.0), bevel=0.03)
        if item_id == "substation-gis":
            for gx in (-1.0, 0.0, 1.0):
                b.cyl(f"gis_{gx:+.1f}", (gx, 0.0, 1.21), 0.32, 0.32, 1.94, galv, segs=22)
                b.cyl(f"bush_{gx:+.1f}", (gx, 0.0, 2.35), 0.08, 0.14, 0.62, b.pbr_mat("porc", "detail_painted", tint="#78350f"), segs=16)
            b.cyl("bus_h", (0.0, 0.0, 1.35), 0.24, 0.24, 2.6, galv, segs=20, rot=(0.0, math.pi * 0.5, 0.0))
        else:
            b.box("encl", (0.0, 0.0, 1.20), (2.9, 2.1, 1.90), galv, bevel=0.04)
            b.box("roof", (0.0, 0.0, 2.24), (3.1, 2.3, 0.18), blue, bevel=0.03)
            for dx in (-0.72, 0.72):
                b.box(f"door_{dx:+.2f}", (dx, -1.06, 1.15), (0.96, 0.04, 1.56), galv, bevel=0.01)
                b.box(f"lvr_{dx:+.2f}", (dx, -1.08, 0.68), (0.72, 0.03, 0.42), rack_dark, bevel=0.008)
            b.decal_plate("warn", (-0.72, -1.085, 1.48), 0.42, 0.42, 0.01, b.decal_mat("subw", "decal_elec_warning.png"))
    else:
        # 100% Differentiated Datacenter Racks, Power Cabinets & Cooling Units (ZERO duplicate clusters!)
        if item_id == "dc-server-rack-open":
            # 42U Open Double-Door Mesh Server Rack: twin perforated French doors visibly swung open ~105°, exposing racked 1U/2U blades & colorful patch cabling!
            b.box("plinth", (0.0, 0.0, 0.06), (0.86, 1.08, 0.12), rack_dark, bevel=0.015)
            b.box("back_wall", (0.0, 0.48, 1.10), (0.82, 0.05, 1.98), rack_dark, bevel=0.01)
            for sx in (-0.39, 0.39):
                b.box(f"side_{sx:+.2f}", (sx, 0.0, 1.10), (0.05, 1.00, 1.98), rack_dark, bevel=0.012)
                b.box(f"post_{sx:+.2f}", (sx * 0.88, -0.44, 1.10), (0.04, 0.04, 1.92), steel, bevel=0.005)
                b.box(f"pdu_{sx:+.2f}", (sx * 0.88, 0.28, 1.10), (0.05, 0.06, 1.82), red if sx > 0 else blue, bevel=0.006)
            b.box("top_cap", (0.0, 0.0, 2.12), (0.84, 1.04, 0.08), steel, bevel=0.015)
            # 9 visibly recessed 1U/2U racked enterprise servers with drive caddies, aluminum ears & activity LEDs
            for ui in range(9):
                uz = 0.24 + ui * 0.20
                sh = 0.14 if ui % 3 == 0 else 0.09
                b.box(f"srv_{ui}", (0.0, 0.02, uz), (0.64, 0.78, sh), steel if ui % 2 else rack_dark, bevel=0.008)
                b.box(f"bezel_{ui}", (0.0, -0.38, uz), (0.62, 0.03, sh * 0.82), rack_dark, bevel=0.004)
                for cx in (-0.22, -0.08, 0.06):
                    b.box(f"drv_{ui}_{cx:+.2f}", (cx, -0.40, uz), (0.11, 0.02, sh * 0.65), galv, bevel=0.003)
                b.box(f"led_{ui}", (0.24, -0.40, uz), (0.06, 0.02, 0.022), b.emissive_mat(f"oled_{ui}", "#22c55e" if ui % 4 else "#38bdf8", 3.6))
            # Sweeping blue & yellow network patch cables along right vertical organizer
            yel_c = b.pbr_mat("cbl_y", "detail_painted", tint="#eab308", metallic=0.0, roughness=0.45)
            b.tube_path("patch_b", [(0.30, -0.39, 1.84), (0.35, -0.44, 1.32), (0.35, -0.44, 0.64), (0.28, -0.39, 0.44)], 0.018, blue, segs=8)
            b.tube_path("patch_y", [(-0.30, -0.39, 1.64), (-0.35, -0.44, 1.15), (-0.35, -0.44, 0.48), (-0.26, -0.39, 0.24)], 0.016, yel_c, segs=8)
            # Twin split perforated mesh French doors hinged solidly onto front rack corners (~105°!)
            for sx in (-0.40, 0.40):
                for hz in (0.45, 1.75):
                    b.cyl(f"hinge_{sx:+.2f}_{hz:.2f}", (sx, -0.49, hz), 0.022, 0.022, 0.10, steel, segs=10)
            b.box("door_l", (-0.46, -0.67, 1.10), (0.40, 0.04, 1.92), mesh_front, rot=(0.0, 0.0, 1.25), bevel=0.01)
            b.box("door_r", (0.46, -0.67, 1.10), (0.40, 0.04, 1.92), mesh_front, rot=(0.0, 0.0, -1.25), bevel=0.01)
            b.box("hdl_r", (0.51, -0.82, 1.10), (0.05, 0.05, 0.20), steel, bevel=0.006)
        elif item_id == "dc-blade-rack":
            # High-Density Blade Server Cabinet: 3 giant 10U blade enclosures packed with vertical silver/black blade cartridges!
            b.box("plinth", (0.0, 0.0, 0.06), (0.86, 1.08, 0.12), rack_dark, bevel=0.015)
            b.box("cabinet", (0.0, 0.0, 1.10), (0.84, 1.04, 1.98), rack_dark, bevel=0.025)
            b.box("top_hood", (0.0, 0.0, 2.14), (0.82, 1.00, 0.10), steel, bevel=0.015)
            for ei in range(3):
                ez = 0.46 + ei * 0.62
                b.box(f"encl_{ei}", (0.0, -0.515, ez), (0.74, 0.05, 0.54), steel, bevel=0.01)
                for bi in range(8):
                    bx = -0.30 + bi * 0.086
                    b.box(f"blade_{ei}_{bi}", (bx, -0.545, ez + 0.03), (0.068, 0.035, 0.40), rack_dark if bi % 2 == 0 else galv, bevel=0.005)
                    b.box(f"latch_{ei}_{bi}", (bx, -0.568, ez - 0.13), (0.045, 0.016, 0.03), blue, bevel=0.003)
                b.box(f"ebus_{ei}", (0.0, -0.548, ez - 0.22), (0.70, 0.025, 0.06), b.emissive_mat(f"bl_led_{ei}", "#38bdf8", 3.2))
            b.decal_plate("mgmt_scr", (0.0, -0.535, 2.02), 0.36, 0.12, 0.008, b.decal_mat("bl_ui", "screen_noc_ui.png", emissive_strength=1.4))
        elif item_id == "dc-storage-array":
            # Enterprise All-Flash NVMe Storage Array: 6 dense 4U drive shelves filled with 2.5" NVMe sleds & amber/cyan activity bars!
            b.box("plinth", (0.0, 0.0, 0.06), (0.90, 1.10, 0.12), rack_dark, bevel=0.015)
            b.box("cabinet", (0.0, 0.0, 1.10), (0.88, 1.06, 1.98), rack_dark, bevel=0.025)
            b.box("header_bar", (0.0, -0.54, 2.06), (0.84, 0.05, 0.12), blue, bevel=0.015)
            b.box("header_glow", (0.0, -0.57, 2.06), (0.64, 0.02, 0.03), b.emissive_mat("st_glow", "#38bdf8", 4.0))
            for si in range(6):
                sz = 0.28 + si * 0.29
                b.box(f"shelf_{si}", (0.0, -0.535, sz), (0.78, 0.04, 0.24), steel, bevel=0.008)
                for di in range(10):
                    dx = -0.315 + di * 0.070
                    b.box(f"nvme_{si}_{di}", (dx, -0.562, sz), (0.054, 0.025, 0.17), rack_dark, bevel=0.004)
                b.box(f"sbar_{si}", (0.0, -0.575, sz + 0.09), (0.72, 0.012, 0.018), b.emissive_mat(f"nv_l_{si}", "#22c55e" if si != 2 else "#f59e0b", 3.2))
            for sx in (-0.42, 0.42):
                b.box(f"trim_{sx:+.2f}", (sx, -0.54, 1.10), (0.04, 0.05, 1.94), galv, bevel=0.008)
        elif item_id == "dc-network-core":
            # Core Network Switch Rack: twin 12U modular chassis switches + side vertical cable fingers + cyan/yellow fiber waterfalls!
            cyan_c = b.pbr_mat("fib_c", "detail_painted", tint="#06b6d4", metallic=0.0, roughness=0.35)
            yel_c = b.pbr_mat("fib_y", "detail_painted", tint="#facc15", metallic=0.0, roughness=0.35)
            b.box("plinth", (0.0, 0.0, 0.06), (0.94, 1.00, 0.12), rack_dark, bevel=0.015)
            b.box("cabinet", (0.0, 0.06, 1.10), (0.92, 0.88, 1.98), rack_dark, bevel=0.025)
            for sx in (-0.41, 0.41):
                b.box(f"cmgr_{sx:+.2f}", (sx, -0.44, 1.10), (0.09, 0.14, 1.92), steel, bevel=0.01)
            # Upper & lower modular core router chassis with horizontal line cards
            for ci, cz in enumerate((0.68, 1.54)):
                b.box(f"core_{ci}", (0.0, -0.40, cz), (0.70, 0.08, 0.64), steel, bevel=0.012)
                for li in range(5):
                    lz = cz - 0.22 + li * 0.11
                    b.box(f"lcard_{ci}_{li}", (0.0, -0.45, lz), (0.64, 0.03, 0.08), rack_dark, bevel=0.004)
                    b.box(f"port_{ci}_{li}", (0.0, -0.47, lz), (0.56, 0.015, 0.025), b.emissive_mat(f"pt_{ci}_{li}", "#22c55e" if li % 2 == 0 else "#38bdf8", 3.0))
            # Fiber patch cable waterfall bundles cascading down both sides
            for k, (sx, cm) in enumerate(((-0.34, cyan_c), (-0.38, yel_c), (0.34, cyan_c), (0.38, blue))):
                b.tube_path(f"fib_{k}", [(sx * 0.6, -0.46, 1.82), (sx, -0.50, 1.42), (sx, -0.50, 0.72), (sx * 0.6, -0.46, 0.42)], 0.024, cm, segs=8)
            b.box("top_tray", (0.0, 0.0, 2.12), (0.94, 0.96, 0.10), galv, bevel=0.015)
        elif item_id == "dc-edge-micro-dc":
            # All-in-One Acoustic Edge Micro-DC Cabinet: sleek wide white/slate body, tinted viewing glass door, top fan hood & external LCD HMI!
            white_dc = b.pbr_mat("edg_w", "detail_painted", tint="#e6edf5", metallic=0.0, roughness=0.28, coat=0.35)
            b.box("plinth", (0.0, 0.0, 0.06), (1.18, 1.08, 0.12), rack_dark, bevel=0.02)
            b.box("shell", (0.0, 0.04, 1.08), (1.14, 1.00, 1.92), white_dc, bevel=0.04)
            b.box("top_ac", (0.0, 0.0, 2.18), (1.12, 1.02, 0.28), rack_dark, bevel=0.03)
            b.box("top_glow", (0.0, -0.52, 2.18), (0.96, 0.03, 0.04), b.emissive_mat("edg_led", "#38bdf8", 4.0))
            # Recessed interior servers + UPS behind tempered glass door
            b.box("glass_door", (-0.12, -0.48, 1.06), (0.76, 0.04, 1.72), glass, bevel=0.015)
            for ui in range(5):
                b.box(f"esrv_{ui}", (-0.12, -0.42, 0.46 + ui * 0.26), (0.64, 0.04, 0.18), rack_dark, bevel=0.006)
                b.box(f"eled_{ui}", (0.12, -0.445, 0.46 + ui * 0.26), (0.08, 0.015, 0.02), b.emissive_mat(f"el_{ui}", "#22c55e", 3.4))
            # Right side control column with integrated touchscreen HMI & card reader
            b.box("ctrl_col", (0.42, -0.48, 1.06), (0.24, 0.06, 1.74), steel, bevel=0.015)
            b.decal_plate("edg_hmi", (0.42, -0.515, 1.48), 0.18, 0.28, 0.008, b.decal_mat("edgui", "screen_noc_ui.png", emissive_strength=1.5))
        elif item_id == "dc-battery-rack":
            # Open Seismic 4-Post LiFePO4 Battery Rack: ZERO solid door, 6 visible LiFePO4 modules + thick orange HV busbar harnesses!
            org_hv = b.pbr_mat("hv_org", "detail_painted", tint="#f97316", metallic=0.0, roughness=0.32)
            b.box("base_skid", (0.0, 0.0, 0.06), (1.18, 0.96, 0.12), rack_dark, bevel=0.02)
            for sx in (-0.54, 0.54):
                for sy in (-0.42, 0.42):
                    b.box(f"post_{sx:+.2f}_{sy:+.2f}", (sx, sy, 1.08), (0.06, 0.06, 1.98), steel, bevel=0.008)
            b.box("top_bms", (0.0, 0.0, 2.02), (1.12, 0.88, 0.22), rack_dark, bevel=0.02)
            b.decal_plate("bms_ui", (0.0, -0.436, 2.02), 0.44, 0.14, 0.016, b.decal_mat("bms_s", "screen_noc_ui.png", emissive_strength=1.4))
            for bi in range(6):
                bz = 0.28 + bi * 0.27
                for sx in (-0.51, 0.51):
                    b.box(f"brail_{bi}_{sx:+.2f}", (sx, 0.0, bz - 0.09), (0.08, 0.84, 0.04), steel, bevel=0.005)
                b.box(f"bpack_{bi}", (0.0, 0.02, bz), (1.02, 0.78, 0.21), galv, bevel=0.015)
                b.box(f"bfrm_{bi}", (0.0, -0.37, bz), (0.94, 0.04, 0.17), rack_dark, bevel=0.006)
                b.box(f"soc_{bi}", (-0.28, -0.392, bz), (0.18, 0.015, 0.025), b.emissive_mat(f"bsoc_{bi}", "#22c55e", 3.2))
                for hx in (-0.38, 0.38):
                    b.box(f"bhdl_{bi}_{hx:+.2f}", (hx, -0.40, bz), (0.03, 0.04, 0.10), steel, bevel=0.004)
            # High-voltage orange battery interconnect busbars running vertically up left/right
            b.tube_path("hv_pos", [(0.44, -0.40, 0.28), (0.48, -0.42, 1.15), (0.44, -0.40, 1.95)], 0.026, org_hv, segs=8)
            b.tube_path("hv_neg", [(-0.44, -0.40, 0.28), (-0.48, -0.42, 1.15), (-0.44, -0.40, 1.95)], 0.026, rack_dark, segs=8)
            b.decal_plate("hv_warn", (0.36, -0.442, 2.02), 0.14, 0.14, 0.008, b.decal_mat("bwarn", "decal_elec_warning.png"))
        elif item_id == "dc-hv-switchgear":
            # 10kV Medium-Voltage Metal-Clad KYN28 Switchgear: top arc-chute chimney hood, breaker inspection porthole, mimic busbar & crank handle!
            b.box("plinth", (0.0, 0.0, 0.07), (0.96, 1.24, 0.14), rack_dark, bevel=0.015)
            b.box("body", (0.0, 0.0, 1.14), (0.94, 1.20, 2.02), galv, bevel=0.025)
            # Sloped top arc-pressure relief chimney hood
            b.box("arc_hood", (0.0, 0.08, 2.28), (0.92, 1.02, 0.28), steel, bevel=0.02)
            # Upper relay door + mimic single-line diagram + 3 HV indicator lamps
            b.box("relay_door", (0.0, -0.61, 1.84), (0.86, 0.035, 0.52), galv, bevel=0.01)
            b.decal_plate("relay_ui", (-0.16, -0.635, 1.86), 0.36, 0.26, 0.008, b.decal_mat("hvui", "screen_noc_ui.png", emissive_strength=1.3))
            for li, lcol in enumerate(("#ef4444", "#22c55e", "#eab308")):
                b.cyl(f"lamp_{li}", (0.18 + li * 0.09, -0.635, 1.96), 0.024, 0.024, 0.03, b.emissive_mat(f"hvl_{li}", lcol, 3.8), segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
            # Armored middle breaker door with circular inspection porthole + warning sign + HV hazard stripe
            b.box("brk_door", (0.0, -0.61, 1.06), (0.86, 0.035, 0.96), galv, bevel=0.01)
            b.cyl("porthole_rim", (-0.12, -0.64, 1.22), 0.16, 0.16, 0.04, rack_dark, segs=22, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl("porthole_glass", (-0.12, -0.655, 1.22), 0.12, 0.12, 0.02, glass, segs=22, rot=(math.pi * 0.5, 0.0, 0.0))
            b.decal_plate("hv_sign", (0.24, -0.628, 1.22), 0.24, 0.24, 0.008, b.decal_mat("hvw", "decal_elec_warning.png"))
            b.box("crank_hdl", (0.24, -0.65, 0.84), (0.16, 0.07, 0.06), red, bevel=0.01)
            b.box("hazard_bar", (0.0, -0.612, 0.42), (0.86, 0.04, 0.10), b.pbr_mat("hv_haz", "hazard_yellow", metallic=0.0, roughness=0.45), bevel=0.006)
        elif item_id == "dc-ups-cabinet":
            # Modular Dark-Slate & Brushed-Silver UPS Cabinet: 4 hot-swap power drawers, center HMI & vertical cyan online bar!
            b.box("plinth", (0.0, 0.0, 0.06), (0.88, 1.04, 0.12), rack_dark, bevel=0.015)
            b.box("body", (0.0, 0.0, 1.08), (0.86, 1.00, 1.94), rack_dark, bevel=0.03)
            b.box("bezel_frame", (0.0, -0.505, 1.08), (0.82, 0.04, 1.86), steel, bevel=0.015)
            b.decal_plate("ups_hmi", (0.0, -0.526, 1.80), 0.48, 0.24, 0.008, b.decal_mat("ups_ui", "screen_noc_ui.png", emissive_strength=1.5))
            b.box("online_bar", (-0.36, -0.535, 1.12), (0.035, 0.02, 1.56), b.emissive_mat("ups_g", "#22c55e", 3.8))
            for mi in range(4):
                mz = 0.34 + mi * 0.33
                b.box(f"mod_{mi}", (0.03, -0.53, mz), (0.68, 0.04, 0.26), galv, bevel=0.01)
                b.box(f"mlvr_{mi}", (0.03, -0.555, mz), (0.56, 0.02, 0.14), rack_dark, bevel=0.004)
            b.box("top_fan_cap", (0.0, 0.0, 2.11), (0.82, 0.96, 0.12), steel, bevel=0.015)
        elif item_id == "dc-pdu-cabinet":
            # Row-End Precision PDU Cabinet: upper glass MCB breaker bank + dual digital meters + A/B/C phase lamps!
            b.box("plinth", (0.0, 0.0, 0.06), (0.86, 1.02, 0.12), rack_dark, bevel=0.015)
            b.box("body", (0.0, 0.0, 1.08), (0.84, 0.98, 1.94), rack_dark, bevel=0.025)
            b.box("door_win", (0.0, -0.50, 1.10), (0.72, 0.03, 1.32), glass, bevel=0.01)
            # Visible internal rows of miniature circuit breakers behind window
            for ri in range(4):
                rz = 0.62 + ri * 0.28
                b.box(f"mcb_row_{ri}", (0.0, -0.45, rz), (0.62, 0.06, 0.16), galv, bevel=0.008)
                for bi in range(6):
                    b.box(f"tog_{ri}_{bi}", (-0.24 + bi * 0.095, -0.485, rz), (0.04, 0.03, 0.07), blue if ri % 2 == 0 else rack_dark, bevel=0.004)
            # Upper metering crown with 3 phase indicator lamps (Y/G/R) + digital power analyzer
            b.decal_plate("pdu_ui", (-0.10, -0.492, 1.90), 0.38, 0.18, 0.008, b.decal_mat("pdu_s", "screen_noc_ui.png", emissive_strength=1.4))
            for pi, pcol in enumerate(("#eab308", "#22c55e", "#ef4444")):
                b.cyl(f"ph_{pi}", (0.20 + pi * 0.08, -0.51, 1.90), 0.022, 0.022, 0.03, b.emissive_mat(f"phl_{pi}", pcol, 3.8), segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
            b.box("copper_bus", (0.0, -0.44, 0.28), (0.66, 0.06, 0.10), copper, bevel=0.008)
        elif item_id == "ggd-cabinet":
            # Classic GGD Low-Voltage Distribution Cabinet: 3 square analog dial meters on eyebrow, heavy rotary breaker handle & twin doors!
            light_g = b.pbr_mat("ggd_g", "detail_painted", tint="#d4dbe3", metallic=0.0, roughness=0.40)
            b.box("plinth", (0.0, 0.0, 0.06), (0.98, 0.88, 0.12), rack_dark, bevel=0.015)
            b.box("body", (0.0, 0.0, 1.10), (0.96, 0.84, 1.98), light_g, bevel=0.02)
            # Top instrument eyebrow panel with 3 crisp recessed analog volt/amp meters
            b.box("eyebrow", (0.0, -0.43, 1.92), (0.90, 0.04, 0.28), light_g, bevel=0.01)
            for mi in range(3):
                mx = -0.26 + mi * 0.26
                b.box(f"ameter_{mi}", (mx, -0.455, 1.94), (0.14, 0.025, 0.14), rack_dark, bevel=0.006)
                b.box(f"dial_{mi}", (mx, -0.47, 1.94), (0.11, 0.01, 0.11), b.pbr_mat(f"dlw_{mi}", "detail_painted", tint="#f8fafc", metallic=0.0, roughness=0.25))
            # Split twin lower doors with central heavy rotary knife-switch handle
            for dx in (-0.22, 0.22):
                b.box(f"door_{dx:+.2f}", (dx, -0.43, 0.94), (0.43, 0.03, 1.56), light_g, bevel=0.008)
                b.box(f"vlvr_{dx:+.2f}", (dx, -0.45, 0.42), (0.32, 0.025, 0.32), rack_dark, bevel=0.005)
            b.box("knife_sw", (-0.20, -0.465, 1.32), (0.14, 0.06, 0.20), rack_dark, bevel=0.01)
            b.box("knife_bar", (-0.20, -0.50, 1.32), (0.18, 0.04, 0.04), red, bevel=0.006)
            b.decal_plate("ggd_w", (0.22, -0.446, 1.34), 0.24, 0.24, 0.008, b.decal_mat("ggdw", "decal_elec_warning.png"))
        elif item_id == "abb-vfd":
            # ABB Variable Frequency Drive Cabinet: off-white chassis + signature red vertical stripe + top protruding fan shroud + keypad + E-stop!
            abb_w = b.pbr_mat("abb_w", "detail_painted", tint="#e8edf2", metallic=0.0, roughness=0.30)
            b.box("plinth", (0.0, 0.0, 0.07), (0.94, 0.88, 0.14), rack_dark, bevel=0.015)
            b.box("body", (0.0, 0.0, 1.06), (0.92, 0.84, 1.84), abb_w, bevel=0.025)
            # Protruding industrial exhaust fan hood on roof
            b.box("fan_hood", (0.0, 0.0, 2.12), (0.76, 0.72, 0.30), steel, bevel=0.02)
            b.box("hood_lvr", (0.0, -0.37, 2.12), (0.62, 0.03, 0.18), rack_dark, bevel=0.006)
            # Signature vertical red ABB branding stripe + keypad console + mushroom E-stop
            b.box("red_stripe", (-0.36, -0.435, 1.06), (0.08, 0.03, 1.76), red, bevel=0.008)
            b.box("keypad_pod", (0.06, -0.45, 1.48), (0.34, 0.06, 0.42), rack_dark, bevel=0.015)
            b.decal_plate("vfd_ui", (0.06, -0.485, 1.54), 0.26, 0.20, 0.008, b.decal_mat("vfdui", "screen_noc_ui.png", emissive_strength=1.4))
            b.cyl("estop", (0.32, -0.46, 1.24), 0.045, 0.045, 0.06, red, segs=14, rot=(math.pi * 0.5, 0.0, 0.0))
            b.box("filter_lvr", (0.06, -0.435, 0.56), (0.64, 0.04, 0.58), rack_dark, bevel=0.01)
        elif item_id == "dc-liquid-cooling-cdu":
            # Liquid Cooling CDU: visible twin blue supply & red return stainless flanged manifolds, twin pumps, gauges & HMI!
            b.box("plinth", (0.0, 0.0, 0.06), (0.94, 1.04, 0.12), rack_dark, bevel=0.015)
            b.box("body", (0.0, 0.02, 1.08), (0.92, 0.96, 1.94), galv, bevel=0.03)
            b.box("window", (0.0, -0.47, 0.86), (0.74, 0.03, 1.12), glass, bevel=0.01)
            for px, pm in ((-0.20, blue), (0.20, red)):
                b.cyl(f"pipe_in_{px:+.2f}", (px, -0.34, 1.16), 0.055, 0.055, 1.58, pm, segs=14)
                b.cyl(f"pipe_top_{px:+.2f}", (px, 0.0, 2.26), 0.06, 0.06, 0.42, pm, segs=14)
                b.cyl(f"pump_{px:+.2f}", (px, -0.32, 0.48), 0.12, 0.12, 0.24, steel, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
            b.decal_plate("cdu_ui", (0.0, -0.462, 1.76), 0.54, 0.28, 0.008, b.decal_mat("cduui", "screen_noc_ui.png", emissive_strength=1.5))
        elif item_id in ("dc-crac-cooling", "dc-crac-room"):
            is_room = item_id == "dc-crac-room"
            w_c = 1.48 if is_room else 0.64
            b.box("plinth", (0.0, 0.0, 0.06), (w_c * 1.02, 1.02, 0.12), rack_dark, bevel=0.015)
            b.box("cabinet", (0.0, 0.0, 1.08), (w_c, 0.98, 1.94), galv if is_room else rack_dark, bevel=0.03)
            if is_room:
                b.box("plenum_hood", (0.0, 0.0, 2.24), (w_c * 0.98, 0.96, 0.36), steel, bevel=0.02)
                for fx in (-0.36, 0.36):
                    b.cyl(f"blower_{fx:+.2f}", (fx, -0.49, 2.24), 0.24, 0.24, 0.06, rack_dark, segs=18, rot=(math.pi * 0.5, 0.0, 0.0))
                for dx in (-0.35, 0.35):
                    b.box(f"ret_g_{dx:+.2f}", (dx, -0.50, 0.72), (0.58, 0.04, 0.88), rack_dark, bevel=0.01)
                b.decal_plate("crac_ui", (0.0, -0.492, 1.62), 0.44, 0.26, 0.008, b.decal_mat("crmui", "screen_noc_ui.png", emissive_strength=1.4))
            else:
                # Slim in-row precision cooling unit: full-height slatted vertical coil louvers + blue cooling trim
                for fi in range(8):
                    b.box(f"vslat_{fi}", (0.0, -0.505, 0.32 + fi * 0.20), (0.52, 0.03, 0.12), steel, rot=(0.24, 0.0, 0.0), bevel=0.004)
                b.box("cool_glow", (0.0, -0.51, 1.96), (0.48, 0.03, 0.05), b.emissive_mat("ic_led", "#38bdf8", 3.6))
                b.decal_plate("irc_ui", (0.0, -0.51, 1.82), 0.36, 0.16, 0.008, b.decal_mat("ircui", "screen_noc_ui.png", emissive_strength=1.4))
        else:  # server-rack (closed enterprise 42U perforated hex-mesh server cabinet)
            b.box("plinth", (0.0, 0.0, 0.06), (0.86, 1.06, 0.12), rack_dark, bevel=0.015)
            b.box("cabinet", (0.0, 0.0, 1.10), (0.84, 1.02, 1.98), rack_dark, bevel=0.03)
            b.box("top_plenum", (0.0, 0.0, 2.13), (0.80, 0.98, 0.09), steel, bevel=0.015)
            b.box("mesh_door", (0.0, -0.515, 1.10), (0.74, 0.04, 1.88), mesh_front, bevel=0.015)
            for sx in (-0.39, 0.39):
                b.box(f"vrail_{sx:+.2f}", (sx, -0.525, 1.10), (0.05, 0.04, 1.92), steel, bevel=0.008)
            b.box("led_accent", (0.0, -0.535, 2.06), (0.64, 0.03, 0.04), b.emissive_mat("rack_led", "#22c55e", 3.6))
            b.box("door_hdl", (0.34, -0.55, 1.10), (0.04, 0.06, 0.24), galv, bevel=0.008)

    if item_id == "dc-server-rack-open":
        return b.normalize((size[0] * 1.65, size[1], size[2] * 1.65), uniform=True)
    return b.normalize(size, uniform=True)


# ---------------------------------------------------------------------------
# 3. ALL 25 `medical-kit` Bespoke Clinical & Imaging Models
# ---------------------------------------------------------------------------
def build_medical_asset(col: bpy.types.Collection, item_id: str, size: tuple[float, float, float]) -> list[bpy.types.Object]:
    b = HDSceneBuilder(col, f"med_{item_id}")
    abs_w = b.pbr_mat("abs_w", "detail_painted", tint="#f2f5f9", roughness=0.22, coat=0.55)
    teal = b.pbr_mat("teal", "detail_painted", tint="#0ea5e9", roughness=0.32, coat=0.35)
    vinyl = b.pbr_mat("vinyl", "detail_fabric", tint="#1d6fa5", roughness=0.58)
    steel = b.pbr_mat("steel", "detail_metal", tint="#cbd5e1", metallic=0.92, roughness=0.18)
    dark = b.pbr_mat("dark", "detail_metal", tint="#27303d", metallic=0.65, roughness=0.38)
    red = b.pbr_mat("red", "detail_painted", tint="#dc2626", roughness=0.28, coat=0.45)
    ecg_m = b.decal_mat("ecg", "screen_medical_ecg.png", emissive_strength=1.5)

    if item_id == "mri":
        # Deep 3.0T Superconducting MRI Bore Tunnel: massive deep cryostat magnet housing, glowing blue patient-comfort halo, top cryogen quench chimney & cantilevered table!
        glow_b = b.emissive_mat("mri_halo", "#38bdf8", strength=3.4)
        # Deep flared hollow bore cylinder built from dense ring cross-section (1.52m deep!)
        for yi in (-0.42, 0.0, 0.42):
            pts = [(math.cos(2 * math.pi * k / 32.0) * 0.78, yi, 1.16 + math.sin(2 * math.pi * k / 32.0) * 0.78) for k in range(33)]
            b.tube_path(f"bore_seg_{yi:+.2f}", pts, 0.36, abs_w, segs=18)
        b.box("magnet_base", (0.0, 0.0, 0.26), (2.10, 1.54, 0.52), abs_w, bevel=0.06)
        # Outer square-chamfered cryostat side shoulders + top quench vent chimney
        for sx in (-0.98, 0.98):
            b.box(f"shldr_{sx:+.2f}", (sx, 0.08, 1.12), (0.28, 1.38, 1.48), abs_w, bevel=0.08)
        b.cyl("quench_pipe", (0.0, 0.35, 2.18), 0.16, 0.18, 0.48, steel, segs=18)
        # Glowing ambient blue LED ring framing the deep bore opening
        h_pts = [(math.cos(2 * math.pi * k / 32.0) * 0.48, -0.78, 1.16 + math.sin(2 * math.pi * k / 32.0) * 0.48) for k in range(33)]
        b.tube_path("bore_led", h_pts, 0.025, glow_b, segs=10)
        b.decal_plate("mri_pad", (0.72, -0.75, 1.36), 0.26, 0.18, 0.008, ecg_m)
        # Heavy cantilevered MRI patient couch + floor cable raceway + RF head coil cradle
        b.box("mri_track", (0.0, -0.96, 0.04), (0.68, 1.50, 0.08), dark, bevel=0.015)
        b.box("couch_ped", (0.0, -1.62, 0.42), (0.64, 1.15, 0.84), abs_w, bevel=0.05)
        b.box("couch_top", (0.0, -1.32, 0.84), (0.66, 2.38, 0.10), vinyl, bevel=0.03)
        b.box("head_coil", (0.0, -0.42, 0.98), (0.34, 0.36, 0.22), abs_w, bevel=0.04)
    elif item_id == "med-ct-scanner":
        # Slim Tilted Helical CT Scanner: sleek 0.56m-thin oval doughnut gantry tilted back 10° on sculpted side feet + floor track + carbon CT table!
        pts = [(math.cos(2 * math.pi * k / 32.0) * 0.76, -math.sin(2 * math.pi * k / 32.0) * 0.14, 1.18 + math.sin(2 * math.pi * k / 32.0) * 0.78) for k in range(33)]
        b.tube_path("ct_ring", pts, 0.24, abs_w, segs=18)
        # Sleek curved teal accent collar framing front bore
        t_pts = [(math.cos(2 * math.pi * k / 32.0) * 0.58, -0.22 - math.sin(2 * math.pi * k / 32.0) * 0.10, 1.18 + math.sin(2 * math.pi * k / 32.0) * 0.58) for k in range(33)]
        b.tube_path("ct_accent", t_pts, 0.035, teal, segs=10)
        for sx in (-0.82, 0.82):
            b.box(f"foot_{sx:+.2f}", (sx, 0.0, 0.32), (0.42, 0.64, 0.62), abs_w, bevel=0.06)
        b.box("base_plate", (0.0, 0.0, 0.08), (1.96, 0.72, 0.16), dark, bevel=0.02)
        b.box("ct_track", (0.0, -0.82, 0.04), (0.62, 1.62, 0.08), dark, bevel=0.015)
        for sx in (-0.72, 0.72):
            b.box(f"btn_{sx:+.2f}", (sx, -0.24, 1.24), (0.18, 0.04, 0.26), dark, bevel=0.01)
        # Sleek telescoping CT cradle pedestal & thin carbon-fiber tabletop
        b.box("ct_ped", (0.0, -1.48, 0.44), (0.48, 0.92, 0.86), abs_w, bevel=0.05)
        b.box("ct_cradle", (0.0, -1.16, 0.86), (0.56, 2.26, 0.07), dark, bevel=0.02)
        b.box("ct_pad", (0.0, -1.16, 0.91), (0.48, 2.18, 0.04), vinyl, bevel=0.015)
    elif item_id == "med-pet-ct":
        # Tandem Dual-Ring PET-CT Fusion Scanner: front CT ring + recessed blue-lit seam + rear deeper PET ring + floor track + extended table!
        glow_c = b.emissive_mat("pet_glow", "#0ea5e9", strength=3.0)
        for yi, rad_t in ((-0.46, 0.24), (0.34, 0.34)):
            pts = [(math.cos(2 * math.pi * k / 32.0) * 0.78, yi, 1.18 + math.sin(2 * math.pi * k / 32.0) * 0.78) for k in range(33)]
            b.tube_path(f"ring_{yi:+.2f}", pts, rad_t, abs_w, segs=18)
        seam_pts = [(math.cos(2 * math.pi * k / 32.0) * 0.86, -0.10, 1.18 + math.sin(2 * math.pi * k / 32.0) * 0.86) for k in range(33)]
        b.tube_path("fusion_seam", seam_pts, 0.045, glow_c, segs=10)
        b.box("tandem_base", (0.0, -0.04, 0.24), (2.06, 1.66, 0.48), abs_w, bevel=0.05)
        b.box("pet_track", (0.0, -0.96, 0.04), (0.64, 1.82, 0.08), dark, bevel=0.015)
        b.box("couch_ped", (0.0, -1.75, 0.45), (0.54, 1.08, 0.88), abs_w, bevel=0.05)
        b.box("couch_top", (0.0, -1.35, 0.88), (0.58, 2.65, 0.08), vinyl, bevel=0.025)
        b.decal_plate("pet_ui", (0.76, -0.68, 1.38), 0.26, 0.20, 0.008, ecg_m)
    elif item_id == "c-arm":
        # Compact Mobile Orthopedic Surgical C-Arm: 4-caster chassis, push handles, vertical lift column, polished C-arc + dome intensifier!
        b.box("wheel_base", (0.0, 0.56, 0.14), (0.76, 1.02, 0.14), dark, bevel=0.03)
        for sx in (-0.34, 0.34):
            for sy in (0.14, 0.98):
                b.cyl(f"cw_{sx:+.2f}_{sy:+.2f}", (sx, sy, 0.06), 0.06, 0.06, 0.04, dark, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
        b.box("cart_body", (0.0, 0.58, 0.58), (0.64, 0.82, 0.78), abs_w, bevel=0.05)
        b.box("kbd_top", (0.0, 0.58, 1.02), (0.56, 0.42, 0.08), teal, rot=(0.12, 0.0, 0.0), bevel=0.015)
        b.tube_path("push_bar", [(-0.28, 0.98, 0.92), (-0.28, 1.12, 1.04), (0.28, 1.12, 1.04), (0.28, 0.98, 0.92)], 0.02, steel, segs=8)
        b.cyl("lift_col", (0.0, 0.36, 1.14), 0.09, 0.10, 0.74, steel, segs=16)
        b.box("cross_arm", (0.0, 0.08, 1.24), (0.22, 0.72, 0.18), abs_w, bevel=0.03)
        pts = [(0.0, -0.34 + math.sin(a) * 0.68, 1.22 + math.cos(a) * 0.68) for a in [math.radians(d) for d in range(16, 204, 14)]]
        b.tube_path("c_bow", pts, 0.065, steel, segs=12)
        b.cyl("intensifier", (0.0, -0.34 + math.sin(math.radians(16)) * 0.68, 1.22 + math.cos(math.radians(16)) * 0.68), 0.18, 0.22, 0.28, abs_w, segs=22)
        b.cyl("xray_tube", (0.0, -0.34 + math.sin(math.radians(200)) * 0.68, 1.22 + math.cos(math.radians(200)) * 0.68), 0.12, 0.14, 0.24, dark, segs=18)
    elif item_id == "med-dsa-angio":
        # Full Interventional DSA Angiography Suite: floor robotic swivel L-arm + deep C-gantry + flat-panel detector + floating angio table + ceiling triple-monitor boom!
        # Floor-mounted robotic L-arm + massive C-gantry at head end
        b.cyl("robot_base", (0.0, 0.88, 0.14), 0.44, 0.48, 0.28, dark, segs=24)
        b.cyl("robot_turret", (0.0, 0.88, 0.66), 0.26, 0.32, 0.82, abs_w, segs=20)
        b.tube_path("l_arm", [(0.0, 0.88, 0.98), (0.0, 0.88, 1.52), (0.0, 0.36, 1.52)], 0.11, abs_w, segs=12)
        pts = [(0.0, -0.18 + math.sin(a) * 0.84, 1.22 + math.cos(a) * 0.84) for a in [math.radians(d) for d in range(8, 198, 14)]]
        b.tube_path("dsa_arc", pts, 0.085, steel, segs=14)
        # Wide square flat-panel digital detector on top & shielded tube below
        b.box("flat_panel", (0.0, -0.18 + math.sin(math.radians(8)) * 0.84, 1.22 + math.cos(math.radians(8)) * 0.84), (0.48, 0.48, 0.14), abs_w, bevel=0.03)
        b.box("fp_trim", (0.0, -0.18 + math.sin(math.radians(8)) * 0.84, 1.22 + math.cos(math.radians(8)) * 0.84 - 0.075), (0.44, 0.44, 0.03), teal, bevel=0.008)
        b.box("tube_housing", (0.0, -0.18 + math.sin(math.radians(196)) * 0.84, 1.22 + math.cos(math.radians(196)) * 0.84), (0.28, 0.36, 0.26), dark, bevel=0.03)
        # Interventional carbon-fiber table + floor rail + connected overhead diagnostic monitor gantry!
        b.box("floor_rail", (0.0, -0.18, 0.04), (0.58, 2.25, 0.08), dark, bevel=0.015)
        b.box("tbl_ped", (0.0, -1.25, 0.44), (0.52, 0.68, 0.86), abs_w, bevel=0.05)
        b.box("tbl_top", (0.0, -0.78, 0.86), (0.56, 2.08, 0.07), dark, bevel=0.02)
        b.box("tbl_pad", (0.0, -0.78, 0.91), (0.50, 1.98, 0.04), vinyl, bevel=0.015)
        # Connected ceiling boom gantry carrying triple-monitor diagnostic display bank
        b.tube_path("boom_post", [(0.0, 0.88, 0.98), (0.88, 0.88, 2.38), (0.88, -0.25, 2.38)], 0.055, steel, segs=10)
        b.tube_path("boom_arm", [(0.88, -0.25, 2.38), (0.88, -0.25, 1.78), (0.64, -0.50, 1.78), (0.64, -0.50, 1.62)], 0.045, steel, segs=10)
        b.box("mon_frame", (0.64, -0.52, 1.62), (0.98, 0.08, 0.46), dark, bevel=0.02)
        b.decal_plate("dsa_scr", (0.64, -0.562, 1.62), 0.90, 0.38, 0.008, ecg_m)
    elif item_id == "med-shadowless-lamp":
        # Ceiling-mounted dual-dome articulated surgical LED lamp!
        b.cyl("mount", (0.0, 0.0, 2.12), 0.14, 0.16, 0.26, abs_w, segs=18)
        glow = b.emissive_mat("led_s", "#f8fafc", strength=4.2)
        for sx, h_d in ((-0.52, 1.48), (0.54, 1.62)):
            b.tube_path(f"arm_{sx:+.2f}", [(0.0, 0.0, 2.02), (sx * 0.7, 0.0, 1.92), (sx, -0.15, h_d + 0.02)], 0.035, steel, segs=10)
            b.cyl(f"dome_{sx:+.2f}", (sx, -0.15, h_d), 0.26, 0.34, 0.12, abs_w, segs=24, bevel_caps=0.03)
            b.cyl(f"lens_{sx:+.2f}", (sx, -0.15, h_d - 0.06), 0.29, 0.29, 0.02, glow, segs=24)
    elif item_id in ("hospital-bed", "med-operating-table", "med-stretcher-trolley"):
        if item_id == "med-operating-table":
            # Articulated electro-hydraulic surgical table: stainless base, column, full-length frame spine, 4 padded sections & side rails!
            b.box("base", (0.0, 0.0, 0.07), (0.64, 1.08, 0.14), steel, bevel=0.03)
            b.box("pedestal", (0.0, 0.06, 0.46), (0.34, 0.40, 0.74), steel, bevel=0.03)
            b.box("frame_spine", (0.0, -0.02, 0.81), (0.58, 1.66, 0.08), steel, bevel=0.015)
            b.box("head_pad", (0.0, 0.84, 0.88), (0.52, 0.34, 0.09), dark, rot=(-0.10, 0.0, 0.0), bevel=0.025)
            b.box("back_pad", (0.0, 0.34, 0.87), (0.58, 0.60, 0.10), dark, bevel=0.025)
            b.box("seat_pad", (0.0, -0.24, 0.87), (0.58, 0.50, 0.10), dark, bevel=0.025)
            for sx in (-0.15, 0.15):
                b.box(f"leg_pad_{sx:+.2f}", (sx, -0.78, 0.85), (0.26, 0.52, 0.09), dark, rot=(0.08, 0.0, 0.0), bevel=0.02)
            for sx in (-0.33, 0.33):
                b.cyl(f"acc_rail_{sx:+.2f}", (sx, 0.0, 0.82), 0.014, 0.014, 1.72, steel, segs=8, rot=(math.pi * 0.5, 0.0, 0.0))
                for ry in (-0.55, 0.55):
                    b.box(f"rbrk_{sx:+.2f}_{ry:+.2f}", (sx * 0.90, ry, 0.82), (0.10, 0.04, 0.04), steel)
        elif item_id == "med-stretcher-trolley":
            # Slim hydraulic emergency stretcher gurney on 4 large locking casters + X-lift + O2 bottle + chrome side rails + IV pole!
            b.box("lower_frame", (0.0, 0.0, 0.22), (0.76, 1.72, 0.08), abs_w, bevel=0.02)
            for sx in (-0.32, 0.32):
                for sy in (-0.76, 0.76):
                    b.cyl(f"cast_{sx:+.2f}_{sy:+.2f}", (sx, sy, 0.09), 0.085, 0.085, 0.05, dark, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
            b.cyl("o2_bottle", (0.0, 0.0, 0.32), 0.075, 0.075, 0.78, b.pbr_mat("o2g", "detail_painted", tint="#16a34a"), segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
            for sy in (-0.42, 0.42):
                b.cyl(f"hyd_{sy:+.2f}", (0.0, sy, 0.50), 0.055, 0.065, 0.54, steel, segs=14)
            b.box("deck", (0.0, 0.0, 0.78), (0.80, 1.98, 0.06), dark, bevel=0.015)
            b.box("pad", (0.0, 0.0, 0.86), (0.76, 1.92, 0.11), vinyl, bevel=0.03)
            for sx in (-0.42, 0.42):
                b.tube_path(f"srail_{sx:+.2f}", [(sx, -0.58, 0.80), (sx, -0.58, 1.06), (sx, 0.58, 1.06), (sx, 0.58, 0.80)], 0.018, steel, segs=8)
            b.cyl("iv_pole", (0.36, 0.92, 1.28), 0.016, 0.018, 0.98, steel, segs=8)
        else:  # hospital-bed
            b.box("frame", (0.0, 0.0, 0.56), (0.98, 2.08, 0.10), abs_w, bevel=0.02)
            b.box("mattress", (0.0, 0.0, 0.68), (0.92, 1.96, 0.16), vinyl, bevel=0.04)
            b.box("head", (0.0, 1.02, 0.86), (0.98, 0.07, 0.58), abs_w, bevel=0.02)
            b.box("foot", (0.0, -1.02, 0.78), (0.98, 0.07, 0.44), abs_w, bevel=0.02)
            for sx in (-0.48, 0.48):
                b.box(f"rail_{sx:+.2f}", (sx, 0.10, 0.84), (0.04, 1.15, 0.28), teal, bevel=0.01)
                for sy in (-0.85, 0.85):
                    b.cyl(f"leg_{sx:+.2f}_{sy:+.2f}", (sx * 0.85, sy, 0.28), 0.03, 0.03, 0.54, steel, segs=10)
    elif item_id == "med-wheelchair":
        b.box("seat", (0.0, 0.0, 0.48), (0.48, 0.46, 0.06), dark, bevel=0.02)
        b.box("back", (0.0, 0.22, 0.76), (0.48, 0.05, 0.48), dark, bevel=0.02)
        b.cyl("rear_ax", (0.0, 0.08, 0.34), 0.018, 0.018, 0.58, steel, segs=10, rot=(0.0, math.pi * 0.5, 0.0))
        for sx in (-0.28, 0.28):
            b.wheel_assembly(f"rw_{sx:+.2f}", (sx, 0.08, 0.34), 0.34, 0.05, b.pbr_mat("wtire", "rubber_tire", metallic=0.0), steel, spokes=6)
            b.wheel_assembly(f"fw_{sx:+.2f}", (sx * 0.85, -0.32, 0.11), 0.11, 0.04, b.pbr_mat("wtire2", "rubber_tire", metallic=0.0), steel, spokes=4)
            b.tube_path(f"frame_{sx:+.2f}", [(sx * 0.85, 0.08, 0.34), (sx * 0.85, 0.22, 0.48), (sx * 0.85, -0.22, 0.48), (sx * 0.85, -0.32, 0.11)], 0.018, steel, segs=8)
            b.tube_path(f"push_{sx:+.2f}", [(sx * 0.85, 0.22, 0.48), (sx * 0.85, 0.22, 0.96), (sx * 0.85, 0.36, 0.96)], 0.018, steel, segs=8)
    elif item_id == "med-dental-chair":
        b.box("base", (0.0, 0.0, 0.06), (0.68, 1.05, 0.12), abs_w, bevel=0.03)
        b.box("lift_col", (0.0, 0.06, 0.34), (0.34, 0.46, 0.52), abs_w, bevel=0.03)
        b.box("cusp_arm", (0.20, 0.10, 0.24), (0.44, 0.22, 0.14), abs_w, bevel=0.02)
        b.box("cuspidor", (0.42, 0.10, 0.48), (0.24, 0.36, 0.54), abs_w, bevel=0.03)
        b.box("seat", (0.0, -0.10, 0.58), (0.58, 1.25, 0.14), vinyl, rot=(0.14, 0.0, 0.0), bevel=0.04)
        b.box("back", (0.0, 0.58, 0.96), (0.52, 0.14, 0.76), vinyl, rot=(-0.42, 0.0, 0.0), bevel=0.04)
        b.tube_path("lamp_arm", [(0.42, 0.10, 0.68), (0.52, 0.10, 1.52), (0.0, -0.15, 1.48), (0.0, -0.18, 1.44)], 0.024, steel, segs=8)
        b.cyl("dlamp", (0.0, -0.18, 1.42), 0.14, 0.16, 0.08, abs_w, segs=18)
    elif item_id == "med-icu-pendant":
        # Ceiling-mounted ICU medical supply pendant bridge with articulated double arm, gas outlet console & trays!
        b.cyl("ceil_mount", (0.0, 0.0, 2.22), 0.16, 0.18, 0.16, abs_w, segs=20)
        b.tube_path("arm", [(0.0, 0.0, 2.15), (0.0, -0.45, 2.02), (0.0, -0.45, 1.55)], 0.065, steel, segs=12)
        b.box("service_head", (0.0, -0.45, 1.15), (0.36, 0.32, 0.82), abs_w, bevel=0.035)
        b.box("gas_strip", (0.0, -0.62, 1.15), (0.28, 0.03, 0.58), teal, bevel=0.008)
        for tz in (0.78, 1.12):
            b.box(f"tray_{tz:.2f}", (0.0, -0.78, tz), (0.48, 0.36, 0.04), steel, bevel=0.01)
    elif item_id in ("med-infusion-tower", "med-monitor-stand"):
        b.cyl("base", (0.0, 0.0, 0.05), 0.26, 0.28, 0.10, dark, segs=18)
        b.cyl("pole", (0.0, 0.0, 0.92), 0.024, 0.032, 1.78, steel, segs=12)
        if item_id == "med-infusion-tower":
            for pi in range(4):
                b.box(f"pump_{pi}", (0.0, -0.06, 0.82 + pi * 0.20), (0.24, 0.14, 0.14), abs_w, bevel=0.02)
                b.decal_plate(f"pscr_{pi}", (0.0, -0.135, 0.82 + pi * 0.20), 0.16, 0.08, 0.006, ecg_m)
        else:
            b.box("mon", (0.0, -0.06, 1.38), (0.44, 0.12, 0.34), abs_w, bevel=0.025)
            b.decal_plate("mscr", (0.0, -0.125, 1.38), 0.38, 0.26, 0.006, ecg_m)
    elif item_id == "med-nurse-station":
        b.box("counter", (0.0, 0.0, 0.54), (3.15, 1.12, 1.08), abs_w, bevel=0.04)
        b.box("top_lip", (0.0, -0.04, 1.10), (3.22, 0.44, 0.07), teal, bevel=0.015)
        b.box("teal_band", (0.0, -0.57, 0.82), (3.10, 0.04, 0.14), teal, bevel=0.01)
        for mx in (-0.85, 0.0, 0.85):
            b.box(f"m_{mx:+.2f}", (mx, 0.06, 1.32), (0.56, 0.05, 0.34), dark, bevel=0.01)
            b.decal_plate(f"ms_{mx:+.2f}", (mx, 0.03, 1.32), 0.52, 0.30, 0.005, ecg_m)
    elif item_id == "med-oxygen-manifold":
        # Medical O2 central cylinder bank: steel rack + 8 green/white high-pressure O2 tanks + copper header + dual gauges!
        o2_g = b.pbr_mat("o2g", "detail_painted", tint="#16a34a", roughness=0.30, coat=0.45)
        copper_m = b.pbr_mat("cop", "detail_metal", tint="#b87333", metallic=0.92, roughness=0.22)
        b.box("skid", (0.0, 0.0, 0.06), (2.05, 0.92, 0.12), dark, bevel=0.02)
        b.box("back_rack", (0.0, 0.26, 0.95), (1.98, 0.08, 1.76), steel, bevel=0.015)
        for i in range(6):
            cx = -0.78 + i * 0.31
            b.cyl(f"tank_{i}", (cx, -0.05, 0.76), 0.115, 0.115, 1.38, o2_g if i % 2 == 0 else abs_w, segs=20, bevel_caps=0.04)
            b.cyl(f"neck_{i}", (cx, -0.05, 1.54), 0.036, 0.045, 0.18, copper_m, segs=12)
            b.tube_path(f"pig_{i}", [(cx, -0.05, 1.62), (cx, 0.10, 1.76)], 0.016, copper_m, segs=6)
        b.cyl("header", (0.0, 0.10, 1.76), 0.036, 0.036, 1.92, copper_m, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
        b.box("ctrl_panel", (0.0, 0.16, 1.96), (0.58, 0.18, 0.32), abs_w, bevel=0.02)
        b.decal_plate("o2_ui", (0.0, 0.065, 1.96), 0.44, 0.22, 0.008, ecg_m)
    elif item_id == "med-dr-xray":
        # Complete DR digital radiography gantry suite: floor rail + dual portal columns + overhead rail + telescoping X-ray tube + upright chest bucky + patient table!
        b.box("floor_rail", (0.0, 0.08, 0.04), (2.22, 0.52, 0.08), dark, bevel=0.015)
        b.box("table_base", (0.0, 0.0, 0.38), (0.68, 1.12, 0.72), abs_w, bevel=0.04)
        b.box("table_top", (0.0, 0.0, 0.76), (0.82, 2.05, 0.08), dark, bevel=0.02)
        b.box("left_col", (-0.98, 0.15, 1.20), (0.16, 0.18, 2.34), steel, bevel=0.02)
        b.box("rail_top", (0.0, 0.08, 2.34), (2.18, 0.28, 0.12), steel, bevel=0.015)
        b.cyl("tele_col", (0.0, 0.0, 1.88), 0.075, 0.09, 0.92, steel, segs=14)
        b.box("tube_head", (0.0, 0.0, 1.44), (0.44, 0.32, 0.32), abs_w, bevel=0.04)
        b.box("collimator", (0.0, 0.0, 1.22), (0.24, 0.24, 0.16), dark, bevel=0.02)
        # Upright chest bucky detector stand + sliding carriage bracket at right column
        b.box("bucky_col", (0.98, 0.15, 1.20), (0.18, 0.18, 2.34), steel, bevel=0.02)
        b.box("bucky_arm", (0.90, 0.15, 1.38), (0.20, 0.16, 0.22), dark, bevel=0.015)
        b.box("bucky_det", (0.80, 0.15, 1.38), (0.10, 0.56, 0.56), abs_w, bevel=0.02)
    elif item_id == "med-anesthesia":
        # Multifunction clinical anesthesia workstation: rolling cart + vaporizer backbar + 3 color vaporizers + bellows + monitor!
        b.box("cart", (0.0, 0.0, 0.50), (0.76, 0.64, 0.82), abs_w, bevel=0.03)
        for sx in (-0.30, 0.30):
            for sy in (-0.24, 0.24):
                b.cyl(f"cw_{sx:+.2f}_{sy:+.2f}", (sx, sy, 0.05), 0.05, 0.05, 0.04, dark, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
        for di in range(3):
            b.box(f"drw_{di}", (0.0, -0.33, 0.26 + di * 0.20), (0.64, 0.03, 0.16), teal if di == 0 else abs_w, bevel=0.008)
        b.box("upright", (0.0, 0.18, 1.18), (0.72, 0.24, 0.64), abs_w, bevel=0.03)
        b.box("vap_bar", (0.0, 0.02, 1.18), (0.66, 0.16, 0.10), steel, bevel=0.01)
        for vi, vc in enumerate(("#7c3aed", "#eab308", "#2563eb")):
            b.cyl(f"vap_{vi}", (-0.20 + vi * 0.16, -0.04, 1.16), 0.055, 0.055, 0.24, b.pbr_mat(f"vp_{vi}", "detail_painted", tint=vc), segs=14)
        b.cyl("bellows", (0.24, -0.04, 1.18), 0.07, 0.07, 0.30, b.glass_mat("bel", "#a8d8f0", alpha=0.58), segs=16)
        b.box("mon", (-0.12, 0.06, 1.56), (0.48, 0.08, 0.36), dark, bevel=0.02)
        b.decal_plate("mscr", (-0.12, 0.018, 1.56), 0.42, 0.28, 0.006, ecg_m)
    elif item_id in ("med-ventilator", "med-dialysis"):
        # Distinct rolling ICU ventilator (turbine + breathing hoses + flex arm) vs hemodialysis console (blood pump + dialyzer + IV pole)!
        b.box("wheel_base", (0.0, 0.0, 0.08), (0.58, 0.58, 0.08), dark, bevel=0.02)
        b.box("column", (0.0, 0.04, 0.64), (0.44 if "dial" in item_id else 0.36, 0.44, 1.12), abs_w, bevel=0.035)
        b.box("trim_b", (0.0, -0.18, 0.42), (0.36, 0.03, 0.10), teal, bevel=0.008)
        b.box("scr_box", (0.0, -0.04, 1.34), (0.46, 0.09, 0.34), abs_w, rot=(-0.20, 0.0, 0.0), bevel=0.02)
        b.decal_plate("scr", (0.0, -0.088, 1.34), 0.40, 0.26, 0.006, ecg_m, rot=(-0.20, 0.0, 0.0))
        if item_id == "med-ventilator":
            b.tube_path("hose_arm", [(0.16, 0.0, 1.08), (0.44, -0.18, 1.48), (0.28, -0.34, 1.32)], 0.018, steel, segs=8)
            b.tube_path("hose_1", [(0.06, -0.18, 0.96), (0.26, -0.38, 0.72), (0.28, -0.34, 1.30)], 0.020, teal, segs=8)
        else:
            b.cyl("pump_rotor", (-0.08, -0.20, 0.96), 0.075, 0.075, 0.08, dark, segs=18, rot=(math.pi * 0.5, 0.0, 0.0))
            b.box("dial_brk", (0.22, -0.14, 0.98), (0.14, 0.06, 0.08), steel, bevel=0.008)
            b.cyl("dialyzer", (0.26, -0.14, 0.98), 0.042, 0.042, 0.38, b.glass_mat("dlg", "#c8e6f8", alpha=0.62), segs=16)
            b.box("iv_brk", (0.22, 0.14, 1.05), (0.14, 0.06, 0.08), steel, bevel=0.008)
            b.cyl("iv_pole", (0.26, 0.14, 1.32), 0.015, 0.015, 0.95, steel, segs=8)
    elif item_id == "med-autoclave":
        # Genuine Hospital CSSD Rectangular Stainless Steam Sterilizer (NOT a washing machine!):
        # Heavy brushed stainless vertical-sliding pressure chamber door, dark perimeter gasket, twin dial pressure gauges, HMI & top steam piping!
        ss_br = b.pbr_mat("ss_br", "detail_galv", tint="#d4dde6", metallic=0.90, roughness=0.22)
        b.box("plinth", (0.0, 0.0, 0.08), (1.22, 1.44, 0.16), dark, bevel=0.02)
        b.box("chassis", (0.0, 0.0, 1.04), (1.20, 1.40, 1.82), ss_br, bevel=0.03)
        # Heavy rectangular recessed pressure-chamber frame + vertical-sliding stainless door + perimeter silicone gasket
        b.box("chamber_bezel", (0.0, -0.71, 1.00), (0.86, 0.06, 0.96), dark, bevel=0.02)
        b.box("chamber_door", (0.0, -0.75, 1.00), (0.76, 0.05, 0.86), ss_br, bevel=0.02)
        b.box("door_rail_l", (-0.42, -0.75, 1.00), (0.05, 0.06, 0.92), steel, bevel=0.008)
        b.box("door_rail_r", (0.42, -0.75, 1.00), (0.05, 0.06, 0.92), steel, bevel=0.008)
        b.box("cam_handle", (0.0, -0.79, 0.68), (0.46, 0.04, 0.05), dark, bevel=0.01)
        b.box("chamber_band", (0.0, -0.78, 1.34), (0.64, 0.02, 0.06), teal, bevel=0.006)
        # Upper control header: twin analog chamber/jacket steam pressure dial gauges + touchscreen HMI + emergency stop
        b.box("header_panel", (0.0, -0.71, 1.72), (1.12, 0.04, 0.36), dark, bevel=0.015)
        b.decal_plate("auto_ui", (-0.22, -0.732, 1.72), 0.42, 0.24, 0.008, ecg_m)
        for gx in (0.18, 0.38):
            b.cyl(f"gauge_rim_{gx:.2f}", (gx, -0.74, 1.74), 0.072, 0.072, 0.04, steel, segs=18, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl(f"gauge_face_{gx:.2f}", (gx, -0.762, 1.74), 0.056, 0.056, 0.01, abs_w, segs=18, rot=(math.pi * 0.5, 0.0, 0.0))
        b.cyl("estop", (0.48, -0.75, 1.62), 0.032, 0.032, 0.04, red, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
        # Exposed top stainless steam manifold & safety relief valve + status light beacon
        b.tube_path("steam_pipe", [(-0.36, 0.25, 1.94), (-0.36, 0.25, 2.22), (0.32, 0.25, 2.22), (0.32, 0.25, 1.94)], 0.045, steel, segs=12)
        b.cyl("beacon", (0.46, -0.48, 2.08), 0.045, 0.045, 0.24, b.emissive_mat("st_bcn", "#22c55e", 3.6), segs=14)
    elif item_id in ("med-biosafety-cab", "med-pharmacy-dispenser"):
        # Lab Class-II A2 Biosafety Cabinet: angled 10° sash, illuminated recessed stainless interior, airflow grilles, ergonomic armrest, angled digital console & HEPA duct collar!
        if item_id == "med-biosafety-cab":
            ss_in = b.pbr_mat("ss_in", "detail_galv", tint="#dce4ec", metallic=0.88, roughness=0.20)
            for sx in (-0.68, 0.68):
                for sy in (-0.34, 0.34):
                    b.box(f"leg_{sx:+.2f}_{sy:+.2f}", (sx, sy, 0.38), (0.065, 0.065, 0.76), dark, bevel=0.01)
                b.box(f"footbar_{sx:+.2f}", (sx, 0.0, 0.14), (0.05, 0.72, 0.05), dark, bevel=0.008)
            b.box("crossbar", (0.0, 0.32, 0.14), (1.36, 0.05, 0.05), dark, bevel=0.008)
            # Lower work deck + stainless recessed interior + perforated airflow intake grille + ergonomic front armrest
            b.box("work_plenum", (0.0, 0.0, 0.80), (1.50, 0.84, 0.14), abs_w, bevel=0.02)
            b.box("ss_deck", (0.0, 0.04, 0.88), (1.36, 0.70, 0.03), ss_in, bevel=0.005)
            b.box("intake_grille", (0.0, -0.32, 0.885), (1.32, 0.10, 0.02), dark, bevel=0.004)
            b.box("armrest", (0.0, -0.43, 0.86), (1.38, 0.08, 0.04), teal, bevel=0.015)
            b.box("back_wall", (0.0, 0.34, 1.44), (1.48, 0.14, 1.24), abs_w, bevel=0.02)
            b.box("inner_back", (0.0, 0.26, 1.32), (1.34, 0.03, 0.86), ss_in, bevel=0.005)
            b.box("inner_light", (0.0, 0.0, 1.75), (1.24, 0.14, 0.04), b.emissive_mat("bsc_led", "#f0f9ff", 3.4))
            for sx in (-0.71, 0.71):
                b.box(f"side_{sx:+.2f}", (sx, 0.0, 1.44), (0.08, 0.82, 1.24), abs_w, bevel=0.02)
            # Angled 10° tempered viewing sash (open 22cm working aperture at bottom!)
            b.box("sash_glass", (0.0, -0.36, 1.40), (1.34, 0.035, 0.56), b.glass_mat("bsg", "#60a5fa", alpha=0.42), rot=(-0.18, 0.0, 0.0), bevel=0.008)
            b.box("sash_bar", (0.0, -0.41, 1.12), (1.34, 0.04, 0.04), steel, bevel=0.006)
            # Sloped HEPA hood header + digital airflow console + top exhaust duct collar
            b.box("hepa_hood", (0.0, -0.02, 1.92), (1.50, 0.84, 0.34), teal, bevel=0.03)
            b.decal_plate("bsc_ui", (0.0, -0.45, 1.92), 0.56, 0.20, 0.008, ecg_m, rot=(-0.18, 0.0, 0.0))
            b.cyl("exhaust_collar", (0.0, 0.06, 2.20), 0.16, 0.16, 0.24, steel, segs=18)
        else:
            b.box("cab", (0.0, 0.0, 1.08), (2.15, 1.02, 2.12), abs_w, bevel=0.04)
            b.box("disp_win", (-0.32, -0.52, 1.28), (1.28, 0.04, 1.18), b.glass_mat("phg", "#3b6e94", alpha=0.52), bevel=0.01)
            for ri in range(4):
                b.box(f"tray_{ri}", (-0.32, -0.42, 0.86 + ri * 0.28), (1.20, 0.24, 0.04), steel, bevel=0.006)
            b.decal_plate("ph_ui", (0.68, -0.512, 1.42), 0.44, 0.38, 0.01, ecg_m)
            b.box("chute", (0.68, -0.52, 0.82), (0.44, 0.12, 0.26), dark, bevel=0.02)
    else:  # ultrasound & med-crash-cart
        if item_id == "med-crash-cart":
            # Bright red 5-drawer emergency crash cart on casters + push handle + top biphasic defibrillator + IV pole!
            b.box("body", (0.0, 0.0, 0.54), (0.76, 0.56, 0.86), red, bevel=0.03)
            for di in range(5):
                b.box(f"drw_{di}", (0.0, -0.29, 0.22 + di * 0.16), (0.66, 0.03, 0.13), abs_w if di == 0 else red, bevel=0.008)
                b.box(f"hdl_{di}", (0.0, -0.31, 0.22 + di * 0.16), (0.28, 0.025, 0.025), steel, bevel=0.005)
            for sx in (-0.32, 0.32):
                for sy in (-0.22, 0.22):
                    b.cyl(f"cw_{sx:+.2f}_{sy:+.2f}", (sx, sy, 0.055), 0.055, 0.055, 0.04, dark, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
            b.box("defib", (-0.08, 0.0, 1.12), (0.44, 0.32, 0.28), abs_w, bevel=0.025)
            b.decal_plate("def_scr", (-0.08, -0.17, 1.14), 0.34, 0.20, 0.006, ecg_m)
            b.cyl("iv", (0.36, 0.22, 1.32), 0.015, 0.015, 0.86, steel, segs=8)
        else:  # ultrasound: ergonomic rolling diagnostic cart + tilted keyboard console + probe holsters + articulated LCD!
            b.box("base", (0.0, 0.0, 0.09), (0.62, 0.74, 0.10), dark, bevel=0.02)
            b.box("tower", (0.0, 0.08, 0.56), (0.52, 0.56, 0.84), abs_w, bevel=0.04)
            b.box("keyboard_deck", (0.0, -0.14, 0.98), (0.64, 0.44, 0.10), abs_w, rot=(0.14, 0.0, 0.0), bevel=0.025)
            b.box("kbd_keys", (0.0, -0.16, 1.04), (0.52, 0.26, 0.02), dark, rot=(0.14, 0.0, 0.0), bevel=0.006)
            for px in (-0.34, 0.34):
                b.cyl(f"probe_{px:+.2f}", (px, -0.18, 1.06), 0.028, 0.022, 0.18, teal, segs=12)
            b.tube_path("mon_arm", [(0.0, 0.14, 0.98), (0.0, 0.18, 1.38), (0.0, -0.01, 1.48)], 0.032, steel, segs=10)
            b.box("mon_h", (0.0, -0.02, 1.50), (0.58, 0.06, 0.38), dark, rot=(-0.10, 0.0, 0.0), bevel=0.02)
            b.decal_plate("mon_s", (0.0, -0.052, 1.50), 0.52, 0.32, 0.006, ecg_m, rot=(-0.10, 0.0, 0.0))

    return b.normalize(size, uniform=True)


# ---------------------------------------------------------------------------
# 4. ALL 15 `agri-kit` + 7 `samples` + 5 `sprites`
# ---------------------------------------------------------------------------
def build_agri_asset(col: bpy.types.Collection, item_id: str, size: tuple[float, float, float]) -> list[bpy.types.Object]:
    b = HDSceneBuilder(col, f"agri_{item_id}")
    green = b.pbr_mat("ag_g", "detail_painted", tint="#16a34a", roughness=0.32, coat=0.45)
    yellow = b.pbr_mat("ag_y", "detail_painted", tint="#eab308", roughness=0.34, coat=0.4)
    galv = b.pbr_mat("galv", "detail_galv", tint="#cbd5e1", metallic=0.86, roughness=0.32)
    dark = b.pbr_mat("dark", "detail_metal", tint="#1f2937", metallic=0.65, roughness=0.44)
    tire = b.pbr_mat("tire", "rubber_tire", roughness=0.86)
    glass = b.glass_mat("glass", "#1e405c", alpha=0.62)

    if item_id == "greenhouse":
        poly = b.glass_mat("poly", "#d8ecfa", alpha=0.44, roughness=0.22)
        arch = [(math.cos(math.pi * k / 14.0) * 1.7, math.sin(math.pi * k / 14.0) * 1.9 + 1.0) for k in range(15)] + [(-1.7, 0.0), (1.7, 0.0)]
        b.extrude_profile("shell", arch, 4.5, poly, axis="Y", bevel=0.04)
        for ry in (-2.2, -1.1, 0.0, 1.1, 2.2):
            pts = [(x, ry, z) for x, z in arch[:-2]]
            b.tube_path(f"rib_{ry:+.1f}", pts, 0.045, galv, segs=8)
    elif item_id == "agri-tractor":
        # Authentic Heavy Row-Crop Agricultural Tractor: tapered ventilated hood, suitcase front weights, panoramic 4-post glass cab w/ interior seat & steering wheel, exhaust shield, beacons & 3-point hitch!
        hl_m = b.emissive_mat("tr_hl", "#fef9c3", strength=4.0)
        amb_m = b.emissive_mat("tr_amb", "#f59e0b", strength=4.2)
        seat_m = b.pbr_mat("tr_seat", "detail_fabric", tint="#272c33", metallic=0.0, roughness=0.82)
        b.box("chassis", (0.0, -0.22, 0.62), (0.86, 2.62, 0.36), dark, bevel=0.03)
        # Sculpted sloping tractor engine hood + side cooling grilles + front radiator mesh
        h_prof = [(-1.58, 0.78), (-1.52, 1.32), (-1.22, 1.46), (-0.08, 1.62), (0.14, 1.62), (0.14, 0.78)]
        b.extrude_profile("hood", h_prof, 0.88, green, axis="X", center=(0.0, -0.10, 0.0), bevel=0.06, taper_ends=0.86)
        b.box("nose_grille", (0.0, -1.69, 1.06), (0.68, 0.07, 0.44), dark, bevel=0.02)
        for sx in (-0.43, 0.43):
            b.box(f"side_vent_{sx:+.2f}", (sx, -0.92, 1.12), (0.04, 0.82, 0.28), dark, bevel=0.01)
        # Stacked cast-iron suitcase ballast weights on front bumper
        for wi in range(5):
            b.box(f"wt_{wi}", (-0.32 + wi * 0.16, -1.84, 0.66), (0.12, 0.28, 0.38), dark, bevel=0.015)
        for sx in (-0.28, 0.28):
            b.box(f"hl_{sx:+.2f}", (sx, -1.71, 1.24), (0.18, 0.06, 0.10), hl_m, bevel=0.01)
        # Panoramic ROPS glass cab with visible interior seat, steering wheel, roof work lights, mirrors & amber beacon
        cab_y = 0.58
        b.box("cab_floor", (0.0, cab_y, 1.26), (1.32, 1.22, 0.10), dark, bevel=0.02)
        b.box("cab_glass", (0.0, cab_y, 1.84), (1.24, 1.14, 1.06), glass, bevel=0.03)
        b.box("seat_ped", (0.0, cab_y + 0.18, 1.37), (0.34, 0.34, 0.20), dark, bevel=0.02)
        b.box("seat_cushion", (0.0, cab_y + 0.18, 1.48), (0.46, 0.44, 0.12), seat_m, bevel=0.02)
        b.box("seat_back", (0.0, cab_y + 0.36, 1.76), (0.44, 0.12, 0.48), seat_m, bevel=0.02)
        b.box("dash_con", (0.0, cab_y - 0.42, 1.42), (0.56, 0.28, 0.30), dark, bevel=0.025)
        b.cyl("steer_col", (0.0, cab_y - 0.36, 1.62), 0.03, 0.035, 0.46, dark, segs=10, rot=(0.45, 0.0, 0.0))
        sw_pts = [(math.cos(2 * math.pi * k / 16.0) * 0.17, cab_y - 0.26 + math.sin(2 * math.pi * k / 16.0) * 0.14, 1.82 + math.sin(2 * math.pi * k / 16.0) * 0.08) for k in range(17)]
        b.tube_path("steer_wheel", sw_pts, 0.018, dark, segs=6)
        for sx in (-0.63, 0.63):
            for sy in (-0.56, 0.56):
                b.cyl(f"cpil_{sx:+.2f}_{sy:+.2f}", (sx, cab_y + sy, 1.84), 0.036, 0.036, 1.12, dark, segs=8)
            # Curved wraparound rear mudguards + linked boarding ladder steps + side mirrors
            f_prof = [(-0.08, 1.26), (0.35, 1.54), (0.85, 1.54), (1.24, 1.22), (1.16, 1.14), (0.82, 1.44), (0.36, 1.44), (0.0, 1.18)]
            b.extrude_profile(f"fender_{sx:+.2f}", f_prof, 0.48, green, axis="X", center=(sx * 1.42, 0.0, 0.0), bevel=0.02)
            b.box(f"step_{sx:+.2f}", (sx * 1.06, -0.02, 0.56), (0.24, 0.36, 0.05), galv, bevel=0.008)
            b.box(f"step2_{sx:+.2f}", (sx * 1.06, -0.02, 0.86), (0.24, 0.36, 0.05), galv, bevel=0.008)
            for sy_s in (-0.16, 0.12):
                b.tube_path(f"srail_{sx:+.2f}_{sy_s:+.2f}", [(sx * 1.06, sy_s, 0.56), (sx * 1.06, sy_s, 1.26), (sx * 0.82, sy_s, 1.26)], 0.018, dark, segs=6)
            b.tube_path(f"mir_arm_{sx:+.2f}", [(sx * 0.98, cab_y - 0.54, 2.08), (sx * 1.42, cab_y - 0.62, 2.04)], 0.016, dark, segs=6)
            b.box(f"mir_{sx:+.2f}", (sx * 1.44, cab_y - 0.62, 2.04), (0.04, 0.14, 0.26), dark, bevel=0.01)
        b.box("cab_roof", (0.0, cab_y, 2.42), (1.46, 1.38, 0.14), green, bevel=0.04)
        b.cyl("beacon", (-0.54, cab_y - 0.52, 2.55), 0.055, 0.06, 0.16, amb_m, segs=14)
        # Upright exhaust stack + cast-iron front/rear axles + differential housing + 3-point hydraulic hitch!
        b.cyl("exhaust", (0.52, -0.32, 1.84), 0.05, 0.06, 1.46, dark, segs=12)
        b.cyl("exh_shield", (0.52, -0.32, 1.54), 0.082, 0.082, 0.68, galv, segs=14)
        b.box("rear_diff", (0.0, 0.72, 0.82), (0.94, 0.92, 0.68), dark, bevel=0.03)
        b.cyl("rear_axle", (0.0, 0.60, 0.78), 0.13, 0.13, 1.88, dark, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
        b.cyl("front_axle", (0.0, -1.12, 0.48), 0.09, 0.09, 1.62, dark, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
        b.box("front_piv", (0.0, -1.12, 0.56), (0.42, 0.30, 0.24), dark, bevel=0.02)
        for sx in (-0.34, 0.34):
            b.tube_path(f"hitch_{sx:+.2f}", [(sx, 1.08, 0.62), (sx * 1.18, 1.64, 0.52)], 0.036, dark, segs=8)
        b.tube_path("top_link", [(0.0, 1.08, 1.02), (0.0, 1.62, 0.92)], 0.028, galv, segs=8)
        for sx in (-0.92, 0.92):
            b.wheel_assembly(f"rw_{sx:+.2f}", (sx, 0.60, 0.78), 0.78, 0.48, tire, yellow, dark, spokes=6)
            b.wheel_assembly(f"fw_{sx:+.2f}", (sx * 0.84, -1.12, 0.48), 0.48, 0.30, tire, yellow, dark, spokes=5)
    elif item_id == "agri-harvester":
        # Authentic Combine Harvester: 6-bar open tine reel header + crop dividers + feederhouse + forward panoramic cab + grain tank + long unloading auger chute!
        red_h = b.pbr_mat("hr_r", "detail_painted", tint="#dc2626", metallic=0.0, roughness=0.30, coat=0.45)
        hl_m = b.emissive_mat("hv_hl", "#fef9c3", strength=3.8)
        # Bulky combine body, side maintenance panels, top grain hopper & engine louver deck
        b.box("chassis", (0.0, 0.35, 0.76), (1.82, 3.65, 0.44), dark, bevel=0.03)
        b.box("main_body", (0.0, 0.48, 1.68), (1.96, 3.45, 1.42), yellow, bevel=0.06)
        b.box("stripe_red", (0.0, 0.48, 1.48), (2.00, 3.35, 0.16), red_h, bevel=0.01)
        b.box("grain_hopper", (0.0, 0.32, 2.66), (1.84, 2.25, 0.64), yellow, bevel=0.06)
        b.box("eng_louvers", (0.0, 1.88, 2.18), (1.72, 0.85, 0.56), dark, bevel=0.03)
        # Elevated forward-slanted panoramic operator cab + boarding ladder
        b.box("cab_glass", (0.0, -1.12, 2.14), (1.42, 1.28, 1.08), glass, bevel=0.03)
        for sx in (-0.70, 0.70):
            for sy in (-0.62, 0.62):
                b.cyl(f"cpil_{sx:+.2f}_{sy:+.2f}", (sx, -1.12 + sy, 2.14), 0.036, 0.036, 1.10, dark, segs=8)
        b.box("cab_roof", (0.0, -1.10, 2.74), (1.56, 1.44, 0.16), yellow, bevel=0.04)
        for sx in (-0.52, 0.52):
            b.box(f"chl_{sx:+.2f}", (sx, -1.80, 2.72), (0.18, 0.06, 0.08), hl_m, bevel=0.01)
        b.tube_path("ladder_l", [(-1.08, -0.82, 0.42), (-1.08, -0.82, 1.64)], 0.022, galv, segs=6)
        b.tube_path("ladder_r", [(-1.08, -1.14, 0.42), (-1.08, -1.14, 1.64)], 0.022, galv, segs=6)
        # Inclined central feederhouse + wide cutting header + auger + OPEN 6-bar red tine reel + pointed crop dividers!
        b.box("feederhouse", (0.0, -1.68, 0.96), (1.16, 1.18, 0.68), dark, rot=(-0.38, 0.0, 0.0), bevel=0.03)
        b.box("header_back", (0.0, -2.32, 0.56), (3.45, 0.56, 0.66), yellow, bevel=0.03)
        b.box("cutter_floor", (0.0, -2.64, 0.28), (3.45, 0.68, 0.12), dark, bevel=0.02)
        b.cyl("feed_auger", (0.0, -2.42, 0.54), 0.22, 0.22, 3.25, galv, segs=18, rot=(0.0, math.pi * 0.5, 0.0))
        # Open 6-bar red rotating tine reel (central axle + 3 spoke stars + 6 horizontal tine bars)
        b.cyl("reel_axle", (0.0, -2.76, 0.94), 0.06, 0.06, 3.35, red_h, segs=12, rot=(0.0, math.pi * 0.5, 0.0))
        for rx in (-1.45, 0.0, 1.45):
            for si in range(6):
                a = (2.0 * math.pi * si) / 6.0
                b.tube_path(f"rspk_{rx:+.1f}_{si}", [(rx, -2.76, 0.94), (rx, -2.76 + math.cos(a) * 0.44, 0.94 + math.sin(a) * 0.44)], 0.018, red_h, segs=6)
        for bi in range(6):
            a = (2.0 * math.pi * bi) / 6.0
            b.cyl(f"tbar_{bi}", (0.0, -2.76 + math.cos(a) * 0.44, 0.94 + math.sin(a) * 0.44), 0.024, 0.024, 3.32, red_h, segs=8, rot=(0.0, math.pi * 0.5, 0.0))
        for sx in (-1.74, 1.74):
            b.box(f"hside_{sx:+.2f}", (sx, -2.56, 0.58), (0.08, 0.95, 0.68), red_h, bevel=0.02)
            b.cyl(f"div_{sx:+.2f}", (sx, -3.26, 0.34), 0.02, 0.10, 0.62, yellow, segs=10, rot=(-1.42, 0.0, 0.0))
        # Long angled grain-unloading auger chute emerging from grain hopper
        b.tube_path("unload_auger", [(-0.55, 0.45, 2.75), (-1.45, 1.65, 2.95), (-1.52, 1.72, 2.66)], [0.14, 0.13, 0.11], galv, segs=14)
        # Large front drive wheels + smaller rear steering wheels
        for sx in (-1.12, 1.12):
            b.wheel_assembly(f"fw_{sx:+.2f}", (sx, -0.78, 0.80), 0.80, 0.52, tire, yellow, dark, spokes=6)
            b.wheel_assembly(f"rw_{sx:+.2f}", (sx * 0.86, 1.48, 0.52), 0.52, 0.34, tire, yellow, dark, spokes=5)
    elif item_id == "agri-sprinkler-pivot":
        for sx in (-1.8, 1.8):
            b.tube_path(f"a1_{sx:+.1f}", [(sx, -0.58, 0.25), (sx, 0.0, 2.1)], 0.055, galv, segs=8)
            b.tube_path(f"a2_{sx:+.1f}", [(sx, 0.58, 0.25), (sx, 0.0, 2.1)], 0.055, galv, segs=8)
            for sy in (-0.58, 0.58):
                b.wheel_assembly(f"pw_{sx:+.1f}_{sy:+.1f}", (sx, sy, 0.34), 0.34, 0.18, tire, galv)
        b.cyl("main_pipe", (0.0, 0.0, 2.08), 0.09, 0.09, 4.8, galv, segs=14, rot=(0.0, math.pi * 0.5, 0.0))
        for nx in (-1.4, -0.7, 0.0, 0.7, 1.4):
            b.cyl(f"drop_{nx:+.1f}", (nx, 0.0, 1.45), 0.015, 0.015, 1.15, dark, segs=6)
    elif item_id == "agri-grain-silo":
        b.cyl("silo", (0.0, 0.0, 1.85), 1.18, 1.18, 3.6, b.pbr_mat("silo_c", "corrugated_steel", tint="#d4dce6"), segs=28)
        b.cyl("roof_cone", (0.0, 0.0, 4.10), 0.12, 1.24, 0.95, galv, segs=28)
    elif item_id == "agri-hydroponic-rack":
        leaf = b.foliage_mat("hleaf", "leaf_crop_green")
        for sx in (-1.05, 1.05):
            for sy in (-0.42, 0.42):
                b.box(f"post_{sx:+.2f}_{sy:+.2f}", (sx, sy, 1.18), (0.06, 0.06, 2.36), galv, bevel=0.01)
            b.box(f"top_x_{sx:+.2f}", (sx, 0.0, 2.32), (0.05, 0.90, 0.05), galv, bevel=0.006)
        for ti in range(4):
            tz = 0.32 + ti * 0.50
            b.box(f"tray_{ti}", (0.0, 0.0, tz), (2.14, 0.88, 0.08), b.pbr_mat("trw", "detail_painted", tint="#eef2f7"), bevel=0.015)
            b.box(f"lbar_{ti}", (0.0, 0.0, tz + 0.42), (2.14, 0.14, 0.035), galv, bevel=0.005)
            for sx in (-1.05, 1.05):
                b.box(f"lbrk_{ti}_{sx:+.2f}", (sx, 0.0, tz + 0.42), (0.05, 0.88, 0.04), galv, bevel=0.005)
            b.box(f"led_{ti}", (0.0, 0.0, tz + 0.405), (1.96, 0.12, 0.025), b.emissive_mat("grow_led", "#e879f9", 3.2))
            b.foliage_card_cloud(f"greens_{ti}", [((-0.65 + 0.65 * j, 0.0, tz + 0.18), 0.24) for j in range(3)], leaf, cards_per_anchor=3, seed=50 + ti, flat_bias=0.6)
    elif item_id == "agri-drone-sprayer":
        # Industrial DJI-Agras Style Hexacopter Agricultural Spray Drone: faceted carbon avionics fuselage, front radar, ribbed spray tank, 6 folding carbon arms w/ red clamps, brushless motors, landing skids & 4-nozzle spray boom!
        red_c = b.pbr_mat("dr_red", "detail_painted", tint="#dc2626", metallic=0.0, roughness=0.28, coat=0.45)
        tank_w = b.pbr_mat("dr_tank", "detail_painted", tint="#eef4fa", metallic=0.0, roughness=0.26, coat=0.4)
        brass = b.pbr_mat("dr_brs", "detail_metal", tint="#d4af37", metallic=0.92, roughness=0.22)
        # Central faceted carbon-fiber avionics deck + front radar dome + GPS mast
        b.box("deck_core", (0.0, 0.0, 0.54), (0.56, 0.68, 0.16), dark, bevel=0.04)
        b.box("top_hood", (0.0, -0.04, 0.65), (0.44, 0.54, 0.08), red_c, bevel=0.03)
        b.sphere("radar_front", (0.0, -0.36, 0.54), (0.11, 0.07, 0.07), dark, segs=16, rings=10)
        b.cyl("gps_mast", (0.0, 0.16, 0.78), 0.015, 0.015, 0.20, dark, segs=8)
        b.cyl("gps_puck", (0.0, 0.16, 0.89), 0.055, 0.055, 0.03, tank_w, segs=16)
        # Ribbed under-slung translucent pesticide liquid tank with top filler cap
        b.box("liquid_tank", (0.0, 0.04, 0.34), (0.44, 0.46, 0.28), tank_w, bevel=0.07)
        b.cyl("tank_cap", (0.0, 0.20, 0.50), 0.055, 0.055, 0.05, red_c, segs=14)
        # Dual carbon landing skids + angled support struts
        for sx in (-0.36, 0.36):
            b.cyl(f"skid_{sx:+.2f}", (sx, 0.0, 0.04), 0.022, 0.022, 0.88, dark, segs=10, rot=(math.pi * 0.5, 0.0, 0.0))
            for sy in (-0.24, 0.24):
                b.tube_path(f"strut_{sx:+.2f}_{sy:+.2f}", [(sx * 0.65, sy * 0.85, 0.48), (sx, sy, 0.05)], 0.018, dark, segs=8)
        # 6 folding carbon rotor arms with anodized red folding clamps, brushless motor pods & twin blades
        for i in range(6):
            a = (2.0 * math.pi * i) / 6.0 + math.pi / 6.0
            ca, sa = math.cos(a), math.sin(a)
            mx, my = ca * 0.34, sa * 0.34
            ex, ey = ca * 0.88, sa * 0.88
            b.tube_path(f"arm_{i}", [(ca * 0.22, sa * 0.22, 0.54), (ex, ey, 0.60)], 0.026, dark, segs=10)
            b.cyl(f"clamp_{i}", (mx, my, 0.555), 0.042, 0.042, 0.07, red_c, segs=12, rot=(0.0, math.pi * 0.5, a))
            b.cyl(f"motor_{i}", (ex, ey, 0.62), 0.055, 0.06, 0.08, galv, segs=16)
            b.box(f"prop_{i}", (ex, ey, 0.675), (0.62, 0.058, 0.014), dark, rot=(0.0, 0.0, a + 0.5), bevel=0.004)
            b.cyl(f"nav_{i}", (ex, ey, 0.56), 0.022, 0.022, 0.025, b.emissive_mat(f"dnav_{i}", "#22c55e" if sa < 0 else "#ef4444", 3.5), segs=10)
        # Rear precision aluminum spray boom + 4 brass/red atomizing spray nozzles
        b.tube_path("boom_br_l", [(-0.34, 0.22, 0.16), (-0.42, 0.44, 0.16)], 0.014, galv, segs=6)
        b.tube_path("boom_br_r", [(0.34, 0.22, 0.16), (0.42, 0.44, 0.16)], 0.014, galv, segs=6)
        b.cyl("spray_boom", (0.0, 0.44, 0.16), 0.016, 0.016, 1.56, galv, segs=10, rot=(0.0, math.pi * 0.5, 0.0))
        for nx in (-0.66, -0.22, 0.22, 0.66):
            b.cyl(f"noz_{nx:+.2f}", (nx, 0.44, 0.11), 0.022, 0.014, 0.09, brass, segs=10)
            b.cyl(f"ncap_{nx:+.2f}", (nx, 0.44, 0.055), 0.012, 0.024, 0.03, red_c, segs=10)
    elif item_id == "fertilizer-tank":
        # Industrial Agricultural Pressure Fertigation Tank: galvanized skid frame, ribbed domed vessel, bolted manway, sight glass, flanged pipes, red handwheel valve, pressure gauge & side ladder!
        ft_blue = b.pbr_mat("ft_b", "detail_painted", tint="#0284c7", metallic=0.0, roughness=0.28, coat=0.45)
        red_v = b.pbr_mat("ft_r", "detail_painted", tint="#dc2626", metallic=0.0, roughness=0.30)
        white_g = b.pbr_mat("ft_w", "detail_painted", tint="#f8fafc", metallic=0.0, roughness=0.25)
        # Galvanized steel structural skid base + 4 gusseted legs
        b.box("skid_base", (0.0, 0.0, 0.05), (1.28, 1.28, 0.10), dark, bevel=0.015)
        for i in range(4):
            a = i * math.pi * 0.5 + math.pi * 0.25
            b.cyl(f"leg_{i}", (math.cos(a) * 0.46, math.sin(a) * 0.46, 0.26), 0.048, 0.056, 0.42, dark, segs=12)
        # Domed cylindrical pressure vessel + 2 reinforcement belly bands + top bolted manway
        b.lathe("tank", [(0.16, 0.26), (0.48, 0.36), (0.54, 0.46), (0.54, 1.56), (0.46, 1.76), (0.24, 1.92), (0.18, 1.98)], (0.0, 0.0, 0.0), ft_blue, segs=28)
        for rz in (0.68, 1.32):
            b.cyl(f"band_{rz:.2f}", (0.0, 0.0, rz), 0.555, 0.555, 0.055, galv, segs=28)
        b.cyl("manway", (0.0, 0.0, 1.99), 0.22, 0.22, 0.08, galv, segs=20, bevel_caps=0.015)
        # Vertical clear sight-glass level gauge tube on front face
        b.cyl("sight_glass", (-0.18, -0.57, 1.02), 0.022, 0.022, 0.92, glass, segs=12)
        for sz in (0.56, 1.48):
            b.cyl(f"sg_brk_{sz:.2f}", (-0.18, -0.54, sz), 0.032, 0.032, 0.10, galv, segs=10, rot=(math.pi * 0.5, 0.0, 0.0))
        # Flanged inlet/outlet piping manifold + red spoked handwheel gate valve + pressure gauge
        b.tube_path("inlet_pipe", [(0.42, -0.34, 1.44), (0.68, -0.34, 1.44), (0.68, -0.34, 0.42), (0.44, -0.34, 0.42)], 0.042, galv, segs=12)
        b.cyl("valve_body", (0.68, -0.34, 0.94), 0.068, 0.068, 0.14, ft_blue, segs=14)
        b.cyl("valve_stem", (0.75, -0.34, 0.94), 0.022, 0.022, 0.16, galv, segs=10, rot=(0.0, math.pi * 0.5, 0.0))
        for si in range(4):
            a = (math.pi * si) / 2.0
            b.tube_path(f"vspk_{si}", [(0.82, -0.34, 0.94), (0.82, -0.34 + math.cos(a) * 0.14, 0.94 + math.sin(a) * 0.14)], 0.014, red_v, segs=6)
        w_pts = [(0.82, -0.34 + math.cos(2 * math.pi * k / 18.0) * 0.14, 0.94 + math.sin(2 * math.pi * k / 18.0) * 0.14) for k in range(19)]
        b.tube_path("valve_wheel", w_pts, 0.02, red_v, segs=8)
        b.cyl("gauge_stem", (0.68, -0.34, 1.50), 0.018, 0.018, 0.16, galv, segs=10)
        b.cyl("gauge_rim", (0.68, -0.34, 1.58), 0.068, 0.068, 0.04, dark, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
        b.cyl("gauge_face", (0.68, -0.362, 1.58), 0.054, 0.054, 0.01, white_g, segs=16, rot=(math.pi * 0.5, 0.0, 0.0))
        # Side steel maintenance ladder with tank standoffs
        for ly in (-0.14, 0.14):
            b.cyl(f"lrail_{ly:+.2f}", (-0.62, ly, 1.06), 0.018, 0.018, 1.96, galv, segs=8)
            for lz in (0.58, 1.48):
                b.cyl(f"lbrk_{ly:+.2f}_{lz:.2f}", (-0.56, ly, lz), 0.018, 0.018, 0.16, galv, segs=8, rot=(0.0, math.pi * 0.5, 0.0))
        for ri in range(6):
            b.cyl(f"lrung_{ri}", (-0.62, 0.0, 0.32 + ri * 0.28), 0.014, 0.014, 0.28, galv, segs=8, rot=(math.pi * 0.5, 0.0, 0.0))
    elif item_id == "valve":
        # Authentic industrial flanged cast-iron gate valve: bolted pipe flanges (8 bolts/side), ribbed valve bonnet, brass stem & 5-spoke red handwheel!
        v_blue = b.pbr_mat("vb", "ph_blue_metal_plate_neutral", tint="#1d4ed8", metallic=0.42, roughness=0.36)
        v_red = b.pbr_mat("vr", "detail_painted", tint="#dc2626", roughness=0.30, coat=0.4)
        brass_v = b.pbr_mat("vbr", "detail_metal", tint="#ca8a04", metallic=0.88, roughness=0.24)
        b.cyl("pipe", (0.0, 0.0, 0.30), 0.13, 0.13, 0.92, v_blue, segs=22, rot=(0.0, math.pi * 0.5, 0.0))
        b.sphere("body_ctr", (0.0, 0.0, 0.30), (0.20, 0.20, 0.22), v_blue, segs=20, rings=12)
        for sx in (-0.42, 0.42):
            b.cyl(f"flg_{sx:+.2f}", (sx, 0.0, 0.30), 0.25, 0.25, 0.065, v_blue, segs=24, rot=(0.0, math.pi * 0.5, 0.0), bevel_caps=0.012)
            for bi in range(8):
                a = (2.0 * math.pi * bi) / 8.0
                b.cyl(f"blt_{sx:+.2f}_{bi}", (sx, math.cos(a) * 0.20, 0.30 + math.sin(a) * 0.20), 0.018, 0.018, 0.10, galv, segs=6, rot=(0.0, math.pi * 0.5, 0.0))
        b.cyl("bonnet_flg", (0.0, 0.0, 0.48), 0.17, 0.19, 0.06, v_blue, segs=18)
        b.cyl("bonnet", (0.0, 0.0, 0.58), 0.09, 0.13, 0.18, v_blue, segs=16)
        b.cyl("stem", (0.0, 0.0, 0.72), 0.032, 0.032, 0.22, brass_v, segs=12)
        b.cyl("hub", (0.0, 0.0, 0.80), 0.055, 0.055, 0.06, v_red, segs=14)
        pts = [(math.cos(2 * math.pi * k / 24.0) * 0.26, math.sin(2 * math.pi * k / 24.0) * 0.26, 0.80) for k in range(25)]
        b.tube_path("wheel", pts, 0.025, v_red, segs=10)
        for si in range(5):
            a = (2.0 * math.pi * si) / 5.0
            b.tube_path(f"spk_{si}", [(0.0, 0.0, 0.80), (math.cos(a) * 0.25, math.sin(a) * 0.25, 0.80)], 0.016, v_red, segs=8)
    elif item_id == "agri-pump-house":
        # Genuine agricultural irrigation pump house skid: concrete pad + blue centrifugal pump + pressure vessel + flanged steel manifold!
        blue_p = b.pbr_mat("pblue", "detail_painted", tint="#1d4ed8", roughness=0.30)
        b.box("pad", (0.0, 0.0, 0.09), (1.85, 1.35, 0.18), b.pbr_mat("pc", "detail_concrete", tint="#9aa3ae", metallic=0.0), bevel=0.025)
        b.box("encl", (-0.35, 0.08, 0.82), (0.98, 0.96, 1.30), b.pbr_mat("cor", "corrugated_steel", tint="#dbe4ee"), bevel=0.03)
        b.box("roof", (-0.35, 0.08, 1.52), (1.10, 1.08, 0.12), green, bevel=0.02)
        b.box("pm_ped", (0.52, -0.18, 0.24), (0.48, 0.34, 0.16), dark, bevel=0.015)
        b.cyl("pump_motor", (0.52, -0.18, 0.44), 0.20, 0.20, 0.54, blue_p, segs=20, rot=(0.0, math.pi * 0.5, 0.0))
        b.cyl("pressure_tank", (0.52, 0.32, 0.72), 0.22, 0.22, 0.96, blue_p, segs=20, bevel_caps=0.05)
        b.tube_path("manifold", [(0.52, -0.18, 0.64), (0.52, -0.18, 1.05), (0.52, 0.32, 1.05)], 0.055, galv, segs=10)
    elif item_id == "agri-drip-station":
        # Smart fertigation drip-irrigation headworks skid: twin fertilizer dosing tanks + twin blue sand filters + manifold & pedestal PLC panel!
        blue_f = b.pbr_mat("fblue", "detail_painted", tint="#0284c7", roughness=0.30)
        b.box("skid", (0.0, 0.0, 0.06), (1.65, 1.15, 0.12), dark, bevel=0.02)
        for tx_o, tm in ((-0.52, green), (-0.12, yellow)):
            b.cyl(f"ftank_{tx_o:+.2f}", (tx_o, 0.18, 0.62), 0.19, 0.20, 1.06, tm, segs=20, bevel_caps=0.03)
        for fx in (0.30, 0.62):
            b.cyl(f"filter_{fx:+.2f}", (fx, -0.18, 0.54), 0.13, 0.13, 0.90, blue_f, segs=18, bevel_caps=0.03)
        b.tube_path("header", [(-0.52, 0.18, 1.18), (0.62, 0.18, 1.18), (0.62, -0.18, 0.98)], 0.036, galv, segs=10)
        b.box("plc_post", (-0.32, -0.36, 0.44), (0.14, 0.12, 0.76), dark, bevel=0.015)
        b.box("plc", (-0.32, -0.36, 1.02), (0.48, 0.22, 0.56), b.pbr_mat("plcw", "detail_painted", tint="#f1f5f9"), bevel=0.02)
        b.decal_plate("plc_ui", (-0.32, -0.472, 1.06), 0.34, 0.24, 0.008, b.decal_mat("d_ui", "screen_noc_ui.png", emissive_strength=1.3))
    elif item_id == "agri-weather-station":
        # Field automatic meteorological station: tripod mast + bracketed white radiation shield + spoked 3-cup anemometer + rain bucket + solar!
        for i in range(3):
            a = (2.0 * math.pi * i) / 3.0
            b.tube_path(f"tleg_{i}", [(math.cos(a) * 0.44, math.sin(a) * 0.44, 0.0), (0.0, 0.0, 1.15)], 0.026, galv, segs=8)
        b.cyl("mast", (0.0, 0.0, 1.62), 0.038, 0.048, 2.85, galv, segs=12)
        b.cyl("rad_arm", (0.14, 0.0, 2.15), 0.018, 0.018, 0.30, galv, segs=8, rot=(0.0, math.pi * 0.5, 0.0))
        b.cyl("rad_rod", (0.28, 0.0, 2.15), 0.022, 0.022, 0.32, galv, segs=10)
        for zi in range(5):
            b.cyl(f"rad_{zi}", (0.28, 0.0, 2.02 + zi * 0.065), 0.12, 0.13, 0.032, b.pbr_mat("rw", "detail_painted", tint="#f8fafc"), segs=18)
        b.box("crossarm", (0.0, 0.0, 2.95), (0.88, 0.05, 0.05), galv, bevel=0.01)
        b.cyl("rain_gauge", (-0.42, 0.0, 3.08), 0.11, 0.11, 0.24, galv, segs=18)
        b.cyl("anem_stem", (0.42, 0.0, 3.12), 0.018, 0.022, 0.30, dark, segs=8)
        for ci in range(3):
            a = (2.0 * math.pi * ci) / 3.0
            b.tube_path(f"carm_{ci}", [(0.42, 0.0, 3.24), (0.42 + math.cos(a) * 0.12, math.sin(a) * 0.12, 3.24)], 0.008, dark, segs=6)
            b.sphere(f"cup_{ci}", (0.42 + math.cos(a) * 0.12, math.sin(a) * 0.12, 3.24), (0.04, 0.04, 0.04), dark, segs=10, rings=6)
        b.cyl("pv_arm", (0.0, -0.10, 1.68), 0.020, 0.020, 0.22, galv, segs=8, rot=(math.pi * 0.5, 0.0, 0.0))
        b.box("solar", (0.0, -0.20, 1.68), (0.58, 0.44, 0.04), b.pbr_mat("spv", "solar_pv"), rot=(0.55, 0.0, 0.0), bevel=0.01)
    else:
        # Insect lamp, sensor pole, soil probe
        b.cyl("mast", (0.0, 0.0, 1.15 if "probe" in item_id else 1.35), 0.040, 0.055, 2.20 if "probe" in item_id else 2.70, galv, segs=12)
        b.box("solar", (0.0, -0.18, 1.85 if "probe" in item_id else 2.05), (0.52, 0.40, 0.04), b.pbr_mat("spv", "solar_pv"), rot=(0.55, 0.0, 0.0), bevel=0.01)
        if item_id == "agri-insect-lamp":
            b.cyl("uv_tube", (0.0, 0.0, 2.38), 0.10, 0.10, 0.48, b.emissive_mat("uv", "#a855f7", 4.5), segs=16)
            b.cyl("rain_hat", (0.0, 0.0, 2.66), 0.05, 0.24, 0.12, galv, segs=18)
        elif item_id == "agri-soil-probe":
            # Distinct smart LoRa soil-moisture multi-depth probe station: soil mound base + 3 stainless sensor probes + compact green armored telemetry dome + mini solar wing!
            soil_p = b.pbr_mat("sp_soil", "ph_farm_furrows", tint="#6e5038", metallic=0.0, roughness=0.92)
            b.cyl("soil_base", (0.0, 0.0, 0.06), 0.32, 0.38, 0.12, soil_p, segs=20, bevel_caps=0.04)
            for pi in range(3):
                a = (2.0 * math.pi * pi) / 3.0
                b.cyl(f"prong_{pi}", (math.cos(a) * 0.12, math.sin(a) * 0.12, 0.22), 0.016, 0.018, 0.30, galv, segs=10)
            b.cyl("soil_collar", (0.0, 0.0, 0.42), 0.16, 0.18, 0.24, green, segs=18, bevel_caps=0.03)
            b.cyl("rad_sh1", (0.0, 0.0, 1.32), 0.13, 0.14, 0.05, b.pbr_mat("sw", "detail_painted", tint="#f1f5f9"), segs=18)
            b.cyl("rad_sh2", (0.0, 0.0, 1.40), 0.13, 0.14, 0.05, b.pbr_mat("sw", "detail_painted", tint="#f1f5f9"), segs=18)
            b.cyl("rad_sh3", (0.0, 0.0, 1.48), 0.12, 0.14, 0.05, b.pbr_mat("sw", "detail_painted", tint="#f1f5f9"), segs=18)
            b.cyl("lora_ant", (0.0, 0.0, 2.38), 0.014, 0.018, 0.42, dark, segs=8)
        else:
            # Tall IoT Agricultural Field Sensor Pole with twin sensor crossarms, bullet camera, LED status & NEMA cabinet!
            b.box("sensor_box", (0.0, 0.0, 1.35), (0.38, 0.28, 0.50), b.pbr_mat("sw", "detail_painted", tint="#f1f5f9"), bevel=0.025)
            b.box("cross_arm", (0.0, 0.0, 2.52), (0.76, 0.05, 0.05), galv, bevel=0.01)
            b.cyl("cam_body", (-0.34, -0.14, 2.48), 0.06, 0.07, 0.22, dark, segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
            b.sphere("env_ball", (0.34, 0.0, 2.62), (0.09, 0.09, 0.09), b.pbr_mat("sw", "detail_painted", tint="#f1f5f9"), segs=14, rings=8)

    return b.normalize(size, uniform=True)


def build_sample_or_sprite_asset(col: bpy.types.Collection, slug: str, item_id: str, size: tuple[float, float, float]) -> list[bpy.types.Object]:
    b = HDSceneBuilder(col, f"{slug}_{item_id}")

    if slug == "sprites":
        # Sleek metallic-beveled 3D glass/emissive architectural POI pin with crisp icon medallion!
        col_map = {"office": "#2563eb", "store": "#0d9488", "supermarket": "#16a34a", "atm": "#d97706", "metro": "#dc2626"}
        rim_m = b.pbr_mat("rim", "detail_metal", tint=col_map.get(item_id, "#2563eb"), metallic=0.82, roughness=0.22, coat=0.6)
        glow_m = b.emissive_mat("glow", col_map.get(item_id, "#38bdf8"), strength=2.6)
        icon_m = b.decal_mat("icon", f"poi_{item_id}.png", roughness=0.22, emissive_strength=0.65)
        b.cyl("ring_base", (0.0, 0.0, 0.04), 0.34, 0.38, 0.06, glow_m, segs=28)
        b.cyl("stem", (0.0, 0.0, 0.28), 0.04, 0.14, 0.46, rim_m, segs=18)
        b.cyl("medallion", (0.0, 0.0, 0.96), 0.52, 0.52, 0.16, rim_m, segs=32, rot=(math.pi * 0.5, 0.0, 0.0), bevel_caps=0.04)
        b.cyl("face_f", (0.0, -0.085, 0.96), 0.45, 0.45, 0.012, icon_m, segs=32, rot=(math.pi * 0.5, 0.0, 0.0), uv_mode="planar_y")
        b.cyl("face_b", (0.0, 0.085, 0.96), 0.45, 0.45, 0.012, icon_m, segs=32, rot=(math.pi * 0.5, 0.0, 0.0), uv_mode="planar_y")
        return b.normalize(size, uniform=True)

    # 7 Hero Product Samples
    if item_id == "laptop":
        imported = import_polyhaven_asset(col, "classic_laptop", size, name_prefix="samples_laptop", uniform=True, max_total_faces=4000)
        if imported:
            return imported
    titanium = b.pbr_mat("ti", "detail_metal", tint="#94a3b8", metallic=0.92, roughness=0.20)
    dark = b.pbr_mat("dark", "detail_metal", tint="#181c22", metallic=0.45, roughness=0.28)
    lens_g = b.glass_mat("lens_g", "#0b192c", alpha=0.88, roughness=0.04, metallic=0.35)
    if item_id == "phone":
        b.box("chassis", (0.0, 0.0, 0.64), (0.60, 0.068, 1.24), titanium, bevel=0.045, bevel_segs=3)
        b.box("bezel_f", (0.0, -0.032, 0.64), (0.565, 0.010, 1.20), dark, bevel=0.025)
        b.decal_plate("screen", (0.0, -0.039, 0.64), 0.535, 1.15, 0.005, b.decal_mat("ph_ui", "screen_phone_ui.png", emissive_strength=1.35))
        b.box("back_glass", (0.0, 0.033, 0.64), (0.56, 0.008, 1.19), b.pbr_mat("pback", "detail_painted", tint="#2c3440", roughness=0.22, coat=0.65), bevel=0.025)
        b.box("cam_bump", (0.13, 0.044, 0.99), (0.24, 0.024, 0.25), dark, bevel=0.03)
        for lx, lz in ((0.08, 1.045), (0.08, 0.935), (0.185, 0.99)):
            b.cyl(f"lring_{lx:.2f}_{lz:.2f}", (lx, 0.058, lz), 0.042, 0.042, 0.016, titanium, segs=18, rot=(math.pi * 0.5, 0.0, 0.0))
            b.cyl(f"lglass_{lx:.2f}_{lz:.2f}", (lx, 0.066, lz), 0.030, 0.030, 0.006, lens_g, segs=18, rot=(math.pi * 0.5, 0.0, 0.0))
        b.cyl("flash", (0.185, 0.056, 1.06), 0.018, 0.018, 0.006, b.emissive_mat("pflash", "#fef3c7", 1.8), segs=12, rot=(math.pi * 0.5, 0.0, 0.0))
        b.box("pwr_btn", (0.305, 0.0, 0.78), (0.014, 0.018, 0.14), titanium, bevel=0.004)
        for vz in (0.86, 0.72):
            b.box(f"vol_{vz:.2f}", (-0.305, 0.0, vz), (0.014, 0.018, 0.10), titanium, bevel=0.004)
    elif item_id == "laptop":
        b.box("base", (0.0, 0.0, 0.015), (0.42, 0.30, 0.022), titanium, bevel=0.008)
        b.box("kbd", (0.0, -0.02, 0.028), (0.36, 0.14, 0.006), dark, bevel=0.002)
        b.box("lid", (0.0, 0.15, 0.16), (0.42, 0.016, 0.28), titanium, rot=(-0.22, 0.0, 0.0), bevel=0.006)
        b.decal_plate("scr", (0.0, 0.138, 0.16), 0.39, 0.25, 0.005, b.decal_mat("lp_ui", "screen_noc_ui.png", emissive_strength=1.4), rot=(-0.22, 0.0, 0.0))
    elif item_id == "cup":
        paper = b.pbr_mat("paper", "detail_painted", tint="#f5efe6", roughness=0.72)
        sleeve = b.pbr_mat("sleeve", "cardboard", roughness=0.84)
        b.lathe("cup", [(0.23, 0.0), (0.24, 0.02), (0.355, 0.79), (0.375, 0.81), (0.36, 0.825)], (0.0, 0.0, 0.0), paper, segs=32)
        b.cyl("sleeve", (0.0, 0.0, 0.44), 0.33, 0.29, 0.30, sleeve, segs=32)
        b.lathe("lid", [(0.382, 0.80), (0.386, 0.85), (0.36, 0.87), (0.33, 0.91), (0.26, 0.915), (0.24, 0.89)], (0.0, 0.0, 0.0), dark, segs=32)
        b.box("sip_tab", (0.0, -0.28, 0.91), (0.09, 0.05, 0.025), dark, bevel=0.006)
    elif item_id == "umbrella":
        cloth = b.pbr_mat("cloth", "detail_fabric", tint="#1d4ed8", metallic=0.0, roughness=0.52, double_sided=True)
        b.tube_path("handle", [(0.0, 0.0, 1.46), (0.0, 0.0, 0.14), (0.08, 0.0, 0.05), (0.16, 0.0, 0.12)], 0.022, b.pbr_mat("uh", "wood_walnut", metallic=0.0), segs=12)
        b.cyl("ferrule", (0.0, 0.0, 1.50), 0.008, 0.018, 0.14, titanium, segs=12)
        b.cyl("runner", (0.0, 0.0, 1.06), 0.032, 0.032, 0.07, dark, segs=14)
        # Sculpted 12-gore smooth umbrella canopy with exposed exterior steel ribs, stretcher struts & metal tip beads
        b.lathe("canopy", [(0.94, 0.78), (0.76, 1.08), (0.44, 1.30), (0.02, 1.40)], (0.0, 0.0, 0.0), cloth, segs=12, cap_bottom=False, smooth=True)
        for ri in range(12):
            a = (2.0 * math.pi * ri) / 12.0
            ca, sa = math.cos(a), math.sin(a)
            b.tube_path(f"rib_{ri}", [(0.0, 0.0, 1.41), (ca * 0.45, sa * 0.45, 1.31), (ca * 0.95, sa * 0.95, 0.78)], 0.010, titanium, segs=6)
            b.tube_path(f"str_{ri}", [(0.0, 0.0, 1.06), (ca * 0.44, sa * 0.44, 1.29)], 0.007, titanium, segs=6)
            b.sphere(f"tip_{ri}", (ca * 0.96, sa * 0.96, 0.77), (0.016, 0.016, 0.016), titanium, segs=8, rings=6)
    elif item_id == "football":
        # Genuine 3D Truncated-Icosahedron (Goldberg) stitched soccer ball: 12 black pentagons + 20 white hexagons projected onto sphere!
        import bmesh
        from mathutils import Vector

        w_leather = b.pbr_mat("fb_w", "detail_fabric", tint="#f4f5f7", metallic=0.0, roughness=0.38, normal_strength=0.6)
        b_leather = b.pbr_mat("fb_b", "detail_fabric", tint="#161a20", metallic=0.0, roughness=0.42, normal_strength=0.6)
        bm_s = bmesh.new()
        bmesh.ops.create_icosphere(bm_s, subdivisions=1, radius=1.0)
        # Truncate every icosahedron vertex at 1/3 (33.33%) along edges -> 12 black pentagons + 20 white hexagons!
        bmesh.ops.bevel(bm_s, geom=list(bm_s.verts), offset=33.33, offset_type="PERCENT", segments=1, affect="VERTICES")
        # Extrude each polygonal panel outward slightly & spherize for crisp stitched panel pillowing!
        orig_faces = list(bm_s.faces)
        pent_faces = [f for f in orig_faces if len(f.verts) == 5]
        hex_faces = [f for f in orig_faces if len(f.verts) == 6]
        for f in pent_faces:
            f.material_index = 1
        for f in hex_faces:
            f.material_index = 0
        # Subdivide each face by inserting center + mid-edge points and projecting to sphere with pillowing!
        bm_out = bmesh.new()
        R = 0.45
        cz = 0.45
        for f in orig_faces:
            mat_i = f.material_index
            c_dir = f.calc_center_median().normalized()
            v_ring = [v.co.normalized() for v in f.verts]
            n_v = len(v_ring)
            # Inset slightly toward center for realistic recessed stitched seam
            inner_r = [((vr * 0.92 + c_dir * 0.08).normalized() * R + Vector((0, 0, cz))) for vr in v_ring]
            seam_r = [(vr * (R * 0.968) + Vector((0, 0, cz))) for vr in v_ring]
            ctr = bm_out.verts.new(c_dir * (R * 1.02) + Vector((0, 0, cz)))
            iv_list = [bm_out.verts.new(p) for p in inner_r]
            sv_list = [bm_out.verts.new(p) for p in seam_r]
            for k in range(n_v):
                nk = (k + 1) % n_v
                ft = bm_out.faces.new((ctr, iv_list[k], iv_list[nk]))
                ft.material_index = mat_i
                fs = bm_out.faces.new((iv_list[k], sv_list[k], sv_list[nk], iv_list[nk]))
                fs.material_index = mat_i
        bm_s.free()
        b._finish_bm(bm_out, "soccer_ball", [w_leather, b_leather], smooth=True, sharp_angle_deg=42.0)
    elif item_id == "basketball":
        b.sphere("ball", (0.0, 0.0, 0.45), (0.45, 0.45, 0.45), b.pbr_mat("bb", "ball_basketball", metallic=0.0, roughness=0.60, normal_strength=1.2), segs=32, rings=20)
    else:  # smart-speaker: sleek softly-tapered HomePod/Sonos woven acoustic body, brushed titanium bezel collar, glossy obsidian top deck w/ cyan LED halo & touch buttons
        b.cyl("rubber_foot", (0.0, 0.0, 0.010), 0.106, 0.102, 0.020, dark, segs=32)
        b.lathe(
            "woven_body",
            [(0.104, 0.018), (0.122, 0.055), (0.128, 0.155), (0.124, 0.255), (0.114, 0.305), (0.104, 0.312)],
            (0.0, 0.0, 0.0),
            b.pbr_mat("mesh_sp", "detail_fabric", tint="#2f3b4c", metallic=0.0, roughness=0.80, normal_strength=1.25, uv_scale=3.4),
            segs=36,
        )
        b.cyl("top_bezel", (0.0, 0.0, 0.314), 0.112, 0.115, 0.014, titanium, segs=36, bevel_caps=0.004)
        b.cyl("ring_led", (0.0, 0.0, 0.323), 0.098, 0.098, 0.008, b.emissive_mat("sp_led", "#38bdf8", 4.2), segs=36)
        b.cyl("top_cap", (0.0, 0.0, 0.324), 0.088, 0.088, 0.010, b.pbr_mat("sp_glass", "detail_painted", tint="#0f172a", metallic=0.0, roughness=0.08, coat=0.85), segs=36)
        for bx in (-0.032, 0.0, 0.032):
            b.cyl(f"btn_{bx:+.3f}", (bx, 0.0, 0.331), 0.007, 0.007, 0.004, titanium, segs=12)
        b.cyl("mic_dot", (0.0, -0.042, 0.331), 0.006, 0.006, 0.004, b.emissive_mat("sp_mic", "#f8fafc", 2.2), segs=10)

    return b.normalize(size, uniform=True)
