"""Open the generated Blender sources in isolation and check the editable scenes.

Run in background mode with --factory-startup --python-exit-code 1. This does
not render, rebake or save anything. See docs/SMART_FACTORY_RENDERING.md.
"""

import json
import math
from pathlib import Path

import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[2] / "backend\u200c" / "kits" / "smart-factory" / "v2"
POSES = {
    "Cam_Hero": "hero",
    "Cam_TankFarm": "hero",
    "Cam_TourLow": "tour_low",
    "Cam_Gallery": "closeup_gallery",
    "Cam_Roofs": "closeup_roofs",
    "Cam_Gate": "closeup_gate",
    "Cam_Sphere": "closeup_hot_sphere",
    "Cam_FrontRow": "front_row",
}


def from_bevy(point):
    x, y, z = point
    return Vector((x, -z, y))


def check_cameras(scene, poses):
    cameras = [obj for obj in scene.objects if obj.type == "CAMERA"]
    assert POSES[scene.camera.name] == "hero", scene.camera.name
    assert sorted(POSES[cam.name] for cam in cameras) == sorted(poses)
    for cam in cameras:
        pose = poses[POSES[cam.name]]
        eye = cam.matrix_world.translation
        forward = cam.matrix_world.to_quaternion() @ Vector((0, 0, -1))
        target_dir = (from_bevy(pose["target"]) - eye).normalized()
        assert (eye - from_bevy(pose["pos"])).length < 0.001, cam.name
        assert (forward - target_dir).length < 0.001, cam.name
        # Ask Blender for the actual film gate, including sensor fit and aspect.
        frame = cam.data.view_frame(scene=scene)
        angles = [math.atan2(p.y, -p.z) for p in frame]
        fov = math.degrees(max(angles) - min(angles))
        assert math.isclose(fov, pose["fov"], abs_tol=0.001), (cam.name, fov)


def check_gate(scene):
    assert (scene.render.fps, scene.frame_start, scene.frame_end) == (24, 0, 288)
    hinge = scene.objects["gate_hinge"]
    truck = scene.objects["gate_truck"]

    # Derive forward from the physical meshes. A correct root trajectory can
    # still carry a backwards-facing truck through the gate.
    cab = scene.objects["shuttle_truck_cab"]
    trailer = scene.objects["shuttle_truck_trailer"]
    def center(obj):
        return obj.matrix_local @ (sum(map(Vector, obj.bound_box), Vector()) / 8)

    forward = center(cab) - center(trailer)
    forward.z = 0
    forward.normalize()
    corners = [obj.matrix_local @ Vector(p) for obj in (cab, trailer) for p in obj.bound_box]
    previous = None
    openings = crossings = 0
    was_open = False
    for frame in range(scene.frame_end + 1):
        scene.frame_set(frame)
        angle = hinge.matrix_local.to_euler().y
        opened = angle < -0.02
        openings += opened and not was_open
        was_open = opened
        pose = truck.matrix_local
        pos = pose.translation.copy()
        ys = [(pose @ p).y for p in corners]
        if min(ys) <= -0.2 and max(ys) >= -0.31:
            assert angle < -0.60, f"Barrier crossing occupied lane at {frame}"
        if previous is None:
            assert not opened and max(ys) < -0.31, "Truck must wait outside"
        else:
            step = pos - previous
            assert step.dot(pose.to_quaternion() @ forward) >= -1e-5, f"Reversing at {frame}"
            crossings += previous.y < -0.255 <= pos.y
            if frame > 264:
                assert not opened and step.length < 1e-5, "Truck must stay parked"
        previous = pos
    assert openings == crossings == 1, (openings, crossings)
    assert pos.x < -4 and pos.y > 3, "Truck must finish inside beside the lobby"


def check_scene(name, manifest):
    path = ROOT / "blend" / f"{name}.blend"
    bpy.ops.wm.open_mainfile(filepath=str(path), load_ui=True, use_scripts=False)
    scene = bpy.context.scene
    assert (scene.render.resolution_x, scene.render.resolution_y) == (1920, 1080)
    views = (a.spaces.active for a in bpy.context.screen.areas if a.type == "VIEW_3D")
    assert any(v.region_3d.view_perspective == "CAMERA" and v.camera == scene.camera
               and v.shading.type == "MATERIAL" for v in views), "Missing camera preview"
    for image in bpy.data.images:
        if image.users and image.source == "FILE" and image.type != "RENDER_RESULT":
            assert image.packed_file and min(image.size) > 0, image.name

    if not name.startswith("gate_"):
        check_cameras(scene, manifest[name]["cameras"])
    if name.startswith("factory_"):
        parts = bpy.data.collections["StaticBaked"].objects
        assert len(parts) > 1, "The editable buildings were merged"
        for obj in parts:
            assert "UVMap_Bake" in obj.data.uv_layers, obj.name
        for anchor in ("gate_pier_l", "gate_booth", "accent_tank_orange"):
            assert anchor in scene.objects, anchor
    if name == "tank_farm":
        assert "warning_pin" in scene.objects
        for label, shell in (("blue", "front_cyl_1"), ("amber", "front_cyl_3"), ("sphere", "mid_sphere_2")):
            wall = scene.objects[f"lining_{label}"]
            vessel = scene.objects[shell]
            assert wall.parent == vessel and wall.active_material.name == "tf_pressure_wall", label
            assert (wall.matrix_world.translation - vessel.matrix_world.translation).length < 0.001
            assert all(0 < inner < outer for inner, outer in zip(wall.dimensions, vessel.dimensions))
    else:
        check_gate(scene)
    print(f"PASS {name} ({len(scene.objects)} objects)", flush=True)


if __name__ == "__main__":
    scenes = json.loads((ROOT / "scene_manifest.json").read_text(encoding="utf-8"))
    for source in ("gate_dark", "gate_day", "factory_dark", "factory_day", "tank_farm"):
        check_scene(source, scenes)
