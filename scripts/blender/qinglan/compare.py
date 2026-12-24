"""Optional same-scale plans. Run with Blender in background after rebuild.sh."""

import json
import os
from math import radians
from pathlib import Path

import bpy

if not bpy.app.background:
    raise RuntimeError("Use a separate background process to protect open work.")

docs = Path(os.environ["DOCS"]).resolve()
layout = json.loads(
    Path(os.environ.get("QINGLAN_LAYOUT", Path(__file__).with_name("layout.json"))).read_text()
)
extent = [v * layout["metersPerUnit"] for v in layout["perimeter"]]


def plan(source, label, bounds):
    bpy.ops.wm.open_mainfile(filepath=str(source), load_ui=False, use_scripts=False)
    scene = bpy.context.scene
    for name in ("buried", "outlet", "services"):
        bpy.data.collections["COL_" + name].hide_render = True
    left, right, south, north = bounds
    cam = bpy.data.cameras.new("Plan")
    cam.type = "ORTHO"
    cam.sensor_fit = "HORIZONTAL"
    # Both images share the same field. The base station spans 96 × 54 m
    # in this view. A calibrated copy needs the same framing at its new scale.
    cam.ortho_scale = 96 * layout["metersPerUnit"] / 1.25
    cam.clip_end = 400
    scene.camera = bpy.data.objects.new("Plan", cam)
    scene.collection.objects.link(scene.camera)
    scene.camera.location = ((left + right) / 2, (north + south) / 2, 125)
    scene.camera.rotation_euler = (0, 0, 0)
    sun = next(obj for obj in scene.objects if obj.type == "LIGHT" and obj.data.type == "SUN")
    sun.data.energy = 3.55
    sun.data.angle = 0.041
    sun.rotation_euler = (radians(23), radians(-27), radians(-10))
    scene.world = bpy.data.worlds.new("Plan daylight")
    scene.world.color = (0.42, 0.48, 0.61)
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 0.18
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = 24
    scene.render.resolution_x = 3840
    scene.render.resolution_y = 2160
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.filepath = str(docs / f"plan-{label}.png")
    bpy.ops.render.render(write_still=True)


if os.environ.get("BASE_BLEND"):
    plan(Path(os.environ["BASE_BLEND"]).resolve(), "v1", (-18.6, 18.6, -11.88, 16.6))
plan(docs / "Qinglan-V2.blend", "v2", extent)
