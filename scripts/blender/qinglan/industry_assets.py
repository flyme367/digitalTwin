"""Generate original modular pipe fittings and thumbnails for the station library."""

import math
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

KITS = Path(__file__).resolve().parents[3] / "backend\u200c" / "kits"
LIBRARY = KITS / "station-authoring"
LIBRARY.mkdir(exist_ok=True)
PIPE_RADIUS = 0.15


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    return bpy.context.scene


def material(name, rgb, metal=0.0, roughness=0.42):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*rgb, 1)
    shader.inputs["Metallic"].default_value = metal
    shader.inputs["Roughness"].default_value = roughness
    return mat


def cylinder(name, start, end, radius, mat, sides=32, bevel=0.008):
    axis = Vector(end) - Vector(start)
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=sides, radius=radius, depth=axis.length, location=(Vector(start) + Vector(end)) * 0.5
    )
    obj = bpy.context.object
    obj.name = name
    obj.rotation_euler = axis.to_track_quat("Z", "Y").to_euler()
    obj.data.materials.append(mat)
    for face in obj.data.polygons:
        face.use_smooth = len(face.vertices) == 4
    if bevel:
        modifier = obj.modifiers.new("Machined edges", "BEVEL")
        modifier.width = bevel
        modifier.segments = 2
        modifier.affect = "EDGES"
        smooth = obj.modifiers.new("Weighted face normals", "WEIGHTED_NORMAL")
        smooth.keep_sharp = True
    return obj


def flange(x, y, z, direction, steel, dark):
    point = Vector((x, y, z))
    axis = Vector(direction)
    across = axis.cross(Vector((0, 0, 1))).normalized()
    cylinder("Flange", point - axis * 0.034, point + axis * 0.034, 0.221, steel)
    cylinder("Gasket", point - axis * 0.007, point + axis * 0.007, 0.225, dark, bevel=0.003)
    for i in range(8):
        angle = i * math.tau / 8
        offset = 0.186 * (math.cos(angle) * across + math.sin(angle) * Vector((0, 0, 1)))
        for sign in [-1, 1]:
            base = point + offset + axis * (sign * 0.034)
            cylinder("Flange bolt", base, base + axis * (sign * 0.029), 0.022, dark, 6, 0.003)


def elbow(radius, z, mat):
    vertices = []
    faces = []
    n, ring = 20, 24
    for step in range(n + 1):
        t = math.pi * 0.5 * step / n
        for side in range(ring):
            a = math.tau * side / ring
            radial = radius + PIPE_RADIUS * math.cos(a)
            vertices.append(
                (-0.5 + math.sin(t) * radial, radius - math.cos(t) * radial, z + PIPE_RADIUS * math.sin(a))
            )
    for step in range(n):
        for side in range(ring):
            a, b = step * ring + side, step * ring + (side + 1) % ring
            faces.append((a, b, b + ring, a + ring))
    # Orient outward for the winding of the transported ring.
    faces = [tuple(reversed(face)) for face in faces]
    mesh = bpy.data.meshes.new("Elbow sweep")
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    obj = bpy.data.objects.new("Elbow sweep", mesh)
    bpy.context.scene.collection.objects.link(obj)
    mesh.materials.append(mat)
    return obj


def build(key):
    paint = material("Ochre powder coat", (0.73, 0.39, 0.043), 0.28)
    steel = material("Brushed steel", (0.37, 0.43, 0.49), 0.76, 0.33)
    dark = material("Dark hardware", (0.057, 0.065, 0.077), 0.34)
    z = 0.24
    if key == "straight":
        cylinder("Straight pipe", (-0.96, 0, z), (0.96, 0, z), PIPE_RADIUS, paint)
        for x in (-1, 1):
            flange(x, 0, z, (1, 0, 0), steel, dark)
    elif key == "elbow":
        cylinder("Elbow inlet", (-0.78, 0, z), (-0.49, 0, z), PIPE_RADIUS, paint)
        elbow(0.5, z, paint)
        cylinder("Elbow outlet", (0, 0.49, z), (0, 0.77, z), PIPE_RADIUS, paint)
        flange(-0.8, 0, z, (1, 0, 0), steel, dark)
        flange(0, 0.8, z, (0, 1, 0), steel, dark)
    elif key == "tee":
        cylinder("Tee run", (-0.82, 0, z), (0.82, 0, z), PIPE_RADIUS, paint)
        cylinder("Tee branch", (0, 0, z), (0, 0.62, z), PIPE_RADIUS, paint)
        for x in (-0.85, 0.85):
            flange(x, 0, z, (1, 0, 0), steel, dark)
        flange(0, 0.65, z, (0, 1, 0), steel, dark)
    elif key == "flange":
        cylinder("Flange neck", (-0.22, 0, z), (0.22, 0, z), PIPE_RADIUS, paint)
        flange(0, 0, z, (1, 0, 0), steel, dark)
    else:
        ivory = material("Ivory dial", (0.84, 0.87, 0.86), roughness=0.65)
        red = material("Dial needle", (0.77, 0.033, 0.023), roughness=0.47)
        cylinder("Gauge threaded inlet", (0, 0, 0), (0, 0, 0.16), 0.045, steel, 8)
        cylinder("Gauge stem", (0, 0, 0.14), (0, 0, 0.31), 0.035, dark)
        cylinder("Gauge housing", (0, 0.042, 0.39), (0, -0.079, 0.39), 0.154, steel)
        cylinder("Bezel", (0, -0.076, 0.39), (0, -0.094, 0.39), 0.149, dark)
        cylinder("Dial", (0, -0.091, 0.39), (0, -0.098, 0.39), 0.131, ivory, bevel=0.002)
        for i in range(21):
            a = math.radians(-45 + i * 13.5)
            x, y = math.cos(a), math.sin(a)
            inner = 0.093 if i % 5 == 0 else 0.107
            cylinder(
                "Dial tick",
                (x * inner, -0.1, 0.39 + y * inner),
                (x * 0.122, -0.1, 0.39 + y * 0.122),
                0.0024,
                dark,
                6,
                0,
            )
        cylinder("Needle", (0.019, -0.106, 0.366), (-0.067, -0.106, 0.476), 0.0042, red, 8, 0)
        cylinder("Hub", (0, -0.101, 0.39), (0, -0.109, 0.39), 0.013, dark, bevel=0.001)


def thumbnail(scene, label):
    bounds = [
        obj.matrix_world @ Vector(corner)
        for obj in scene.objects
        if obj.type == "MESH"
        for corner in obj.bound_box
    ]
    assert bounds, label
    lo = Vector(tuple(min(point[i] for point in bounds) for i in range(3)))
    hi = Vector(tuple(max(point[i] for point in bounds) for i in range(3)))
    center = (lo + hi) / 2
    extent = max(hi - lo)
    eye = Vector((0.91, -1.94, 1.55)).normalized()
    if label == "gauge":
        eye = Vector((0.31, -1.94, 0.69)).normalized()
    cam_data = bpy.data.cameras.new("Catalog camera")
    cam = bpy.data.objects.new("Catalog camera", cam_data)
    scene.collection.objects.link(cam)
    cam.location = center + eye * extent * 2.8
    cam.rotation_euler = (-eye).to_track_quat("-Z", "Y").to_euler()
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = extent * 1.38
    cam_data.clip_end = max(30, extent * 10)
    scene.camera = cam
    bpy.ops.mesh.primitive_plane_add(size=extent * 200, location=(center.x, center.y, lo.z - extent * 0.025))
    floor = bpy.context.object
    floor.data.materials.append(material("Studio floor", (0.075, 0.1, 0.122), roughness=0.78))
    scene.world = bpy.data.worlds.new("Studio")
    scene.world.color = (0.3, 0.34, 0.40)
    for name, direction, power, color in [
        ("Key", (-2, -3, 4), 260, (1.0, 0.9, 0.76)),
        ("Fill", (4, -2, 2), 120, (0.74, 0.87, 1.0)),
        ("Rim", (1, 3, 4), 200, (1.0, 0.97, 0.88)),
    ]:
        lamp = bpy.data.lights.new(name, "AREA")
        lamp.energy = power * extent * extent
        lamp.size = extent * 2.4
        lamp.color = color
        obj = bpy.data.objects.new(name, lamp)
        scene.collection.objects.link(obj)
        obj.location = center + Vector(direction).normalized() * extent * 2.4
        obj.rotation_euler = (center - obj.location).to_track_quat("-Z", "Y").to_euler()
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = 20
    scene.render.resolution_x, scene.render.resolution_y = 300, 200
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.quality = 88
    scene.render.filepath = str(LIBRARY / f"{label}.webp")
    bpy.ops.render.render(write_still=True)


if not bpy.app.background:
    raise RuntimeError("Run in a separate Blender background process.")

for name in ("straight", "elbow", "tee", "flange", "gauge"):
    scene = reset()
    build(name)
    tris = 0
    for obj in scene.objects:
        assert obj.type == "MESH" and obj.data.materials
        obj.data.calc_loop_triangles()
        tris += len(obj.data.loop_triangles)
    assert tris < 8000, (name, tris)
    bpy.ops.export_scene.gltf(filepath=str(LIBRARY / f"{name}.glb"), export_format="GLB", export_yup=True)
    thumbnail(scene, name)

for name in ("branch", "eastBank", "auxiliary", "east", "west", "office", "annex", "tower"):
    scene = reset()
    bpy.ops.import_scene.gltf(filepath=str(KITS / "gas-station-demo" / "v2" / f"{name}.glb"))
    thumbnail(scene, name)

scene = reset()
bpy.ops.import_scene.gltf(
    filepath=str(KITS / "gas-station-demo" / "v2" / "canopy.glb"), import_shading="NORMALS"
)
specimen = scene.objects["SM_Linden"]
for obj in list(scene.objects):
    if obj != specimen:
        bpy.data.objects.remove(obj, do_unlink=True)
specimen.matrix_world = Matrix.Identity(4)
specimen.select_set(True)
bpy.context.view_layer.objects.active = specimen
specimen.data.calc_loop_triangles()
assert len(specimen.data.loop_triangles) < 5500
bpy.ops.export_scene.gltf(
    filepath=str(LIBRARY / "linden.glb"), export_format="GLB", export_yup=True, use_selection=True
)
