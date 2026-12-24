"""Build the reusable meshes for the editor's parametric equipment in background Blender."""

import os
import sys
from math import cos, pi, sin
from pathlib import Path

import bpy

if not bpy.app.background:
    raise RuntimeError("Run in a separate Blender background process.")

sys.path.insert(0, str(Path(__file__).resolve().parent))
import station as s  # noqa: E402

library = Path(os.environ.get("EQUIPMENT_OUTPUT", s.ROOT / "backend\u200c" / "kits" / "station-authoring"))
library.mkdir(exist_ok=True, parents=True)


def export_parts(filename):
    bpy.ops.object.select_all(action="DESELECT")
    for batch in s.groups.values():
        obj = batch.finish()
        obj.name = batch.name.removeprefix("SM_")
        obj.data.name = obj.name
        assert not obj.location.length and not obj.data.validate()
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
    bpy.context.view_layer.update()
    result = bpy.ops.export_scene.gltf(
        filepath=str(library / filename),
        export_format="GLB",
        export_yup=True,
        use_selection=True,
        export_animations=False,
        export_cameras=False,
        export_lights=False,
    )
    assert "FINISHED" in result
    s.groups.clear()


def meter_parts():
    # Use the same runs as the original two banks. Their origin is the meter centreline.
    for side, front, rear in (("east", -6.87, 7.08), ("west", -6.23, 10.35)):
        s.counter_bank(side, [0], front, 0, rear)
        run = s.groups.pop(f"{side}_Meter_01")
        del s.groups[side + "_Collectors"], s.groups[side + "_SteelWalk"]
        run.export = "site"
        run.name = side + "Run"
        # The templates below are authored in metres, unlike the reference layout.
        run.v = [tuple(1.25 * c for c in point) for point in run.v]
        s.groups[run.name] = run
        s.group(side + "Bypass")
        start, end = front * 1.25, rear * 1.25
        s.cyl((0, (start + end) / 2, 1.0375), s.Y, 0.073, end - start, s.gold)
        s.gate((0, start + 1.55, 1.0375), r=0.103)
        for y in (start + 1.55, -0.7, end - 2.4):
            s.saddle(0, y, 1.0375, 0.171)
    s.group("collector")
    s.cyl((0, 0, 0), s.X, 0.25, 1, s.silver, 32)
    s.group("collectorEnd")
    s.flange((0, 0, 0), s.X, 0.25, s.silver, 10)
    s.group("collectorSupport")
    s.pier((0, 0, 1.0375), 0.25)
    s.group("deck")
    for y in (-0.555, 0.555):
        s.box((0, y, 1.39), (1, 0.066, 0.135), s.steel)
    for z in (1.85, 2.41):
        s.cyl((0, 0.555, z), s.X, 0.026, 1, s.silver, 10)
    for i in range(10):
        s.box(((i + 0.5) / 10 - 0.5, 0, 1.475), (0.093, 1.16, 0.051), s.silver)
    s.group("post")
    for y in (-0.555, 0.555):
        s.box((0, y, 0.735), (0.054, 0.073, 1.325), s.dark)
        s.box((0, y, 0.087), (0.225, 0.196, 0.174), s.steel)
    s.box((0, 0.555, 1.9), (0.036, 0.04, 1.025), s.silver)
    for direction, name in [(-1, "stairsLeft"), (1, "stairsRight")]:
        s.group(name)
        for j in range(6):
            s.box(
                (direction * (j + 0.5) * 0.179, 0, 1.44 - j * 0.2275),
                (0.196, 1.12, 0.065),
                s.silver,
            )
        for y in (-0.55, 0.55):
            x = direction * 1.11
            s.box((direction * 1.046, y, 0.072), (0.18, 0.131, 0.144), s.steel)
            s.rod((0, y, 1.39), (x, y, 0.144), 0.0475, s.steel, 10)
            s.rod((0, y, 2.41), (x, y, 1.17), 0.026, s.steel, 10)
            s.cyl((x, y, 0.655), s.Z, 0.026, 1.05, s.steel, 10)
            s.cyl((0, y, 1.93), s.Z, 0.026, 1.01, s.steel, 10)
    # The original site has a raised plinth. Extend just the concrete bases
    # to the ground for a freestanding assembly, keeping all pipe axes fixed.
    for name in ("westRun", "eastRun", "westBypass", "eastBypass", "collectorSupport"):
        batch = s.groups[name]
        floor = min(point[2] for point in batch.v)
        batch.v = [(x, y, 0 if abs(z - floor) < 1e-5 else z) for x, y, z in batch.v]
    export_parts("meter-parts.glb")


def vessel_parts():
    # The shell is a unit cylinder. Heads scale uniformly so varying shell height
    # cannot distort their ellipsoidal profiles, ports, feet or pressure gauge.
    s.group("shell")
    s.cyl((0, 0, 0.5), s.Z, 0.5, 1, s.silver, 64)
    s.group("hoop")
    s.cyl((0, 0, 0), s.Z, 0.505, 0.025, s.steel, 64)
    theta = [i * pi / 24 for i in range(12)] + [pi * 0.496]
    dome = [(0.22 * sin(t), 0.5 * cos(t)) for t in theta]
    for name, sign in (("upperHead", 1), ("lowerHead", -1)):
        s.group(name)
        s.lathe((0, 0, 0), sign * s.Z, dome, s.silver, 64)
        s.cyl((0, 0, 0), s.Z, 0.51, 0.032, s.steel, 64)
    s.group("leg")
    s.cyl((0, 0, 0.51), s.Z, 0.058, 0.98, s.steel, 20)
    s.cyl((0, 0, 0.03), s.Z, 0.107, 0.06, s.dark, 20)
    for i in range(4):
        s.cyl((0.082 * cos(i * pi / 2), 0.082 * sin(i * pi / 2), 0.062), s.Z, 0.013, 0.024, s.silver, 6)
    s.group("nozzle")
    s.cyl((0.161, 0, 0), s.X, 0.097, 0.423, s.gold, 24)
    s.flange((0.34, 0, 0), s.X, 0.11, s.steel, 8)
    s.group("vent")
    s.cyl((0, 0, 0.075), s.Z, 0.077, 0.24, s.steel, 24)
    s.flange((0, 0, 0.18), s.Z, 0.1, s.steel, 8)
    s.cyl((0, 0, 0.24), s.Z, 0.124, 0.048, s.gold, 28)
    s.group("instrument")
    s.cyl((0, -0.069, -0.164), s.Y, 0.038, 0.224, s.steel)
    s.dial((0, -0.166, 0), 0.145)
    s.box((0, -0.044, -0.38), (0.26, 0.04, 0.14), s.dark)
    for i in range(3):
        s.box((-0.023, -0.066, -0.344 - i * 0.036), (0.154, 0.007, 0.009), s.white)
    export_parts("vessel-parts.glb")


s.S = 1.0
meter_parts()
vessel_parts()
