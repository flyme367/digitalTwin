"""Generate tileable surface materials and plant existing GLB resources as linked meshes."""

import random
import sys
import tempfile
from math import cos, pi, sin
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector


def tex(root, mat, path, normal=None, normal_amount=0.5):
    nt = mat.node_tree
    bs = nt.nodes.get("Principled BSDF")

    def image(path, isnormal=False):
        pic = bpy.data.images.load(str(path), check_existing=True)
        if isnormal:
            pic.colorspace_settings.name = "Non-Color"
        pic.pack()
        node = nt.nodes.new("ShaderNodeTexImage")
        node.image = pic
        node.location = (-740, 300 if not isnormal else -10)
        return node

    nt.links.new(image(path).outputs["Color"], bs.inputs["Base Color"])
    if normal:
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nm.location = (-420, -60)
        nm.inputs["Strength"].default_value = normal_amount
        nt.links.new(image(normal, True).outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], bs.inputs["Normal"])


def ground_maps(root, road, gravel, grass, grassbed, paving, veneer, pond):
    sys.path.insert(0, str(root / "scripts" / "blender"))
    import pbr_textures as pbr

    scratch = Path(tempfile.mkdtemp(prefix="qinglan-materials-"))

    def attach(mat, prefix, amount):
        tex(
            root,
            mat,
            scratch / (prefix + "_base.jpg"),
            (scratch / (prefix + "_n.png")) if amount else None,
            amount,
        )

    def surface(prefix, mat, rgb, h, amount):
        rgb = np.clip(rgb, 0, 255).astype("uint8")
        pbr.save_jpg_or_png(scratch / (prefix + "_base"), rgb, jpg=True)
        if amount:
            pbr.write_png(scratch / (prefix + "_n.png"), pbr.height_to_normal(h, 2.3))
        attach(mat, prefix, amount)

    # Gravel cells have differently shaded crowns with a dark, uneven interstice.
    n = 1024
    dots = 57
    rnd = np.random.default_rng(1307)
    x, y = np.meshgrid(np.arange(n, dtype=np.float32) * dots / n, np.arange(n, dtype=np.float32) * dots / n)
    x += 0.23 * (pbr.tile_fbm(n, 43, 4, 6) - 0.5)
    y += 0.19 * (pbr.tile_fbm(n, 47, 4, 7) - 0.5)
    ux = x.astype(int)
    uy = y.astype(int)
    seeds = rnd.uniform(0.02, 0.98, (dots, dots, 3)).astype(np.float32)
    d = np.full((n, n), 5.0, np.float32)
    d2 = d.copy()
    albedo = d.copy()
    for i in [-1, 0, 1]:
        for j in [-1, 0, 1]:
            offsets = seeds[(ux + i) % dots, (uy + j) % dots]
            dst = np.hypot(ux + i + offsets[:, :, 0] - x, uy + j + offsets[:, :, 1] - y)
            albedo = np.where(dst < d, offsets[:, :, 2], albedo)
            d2 = np.minimum(d2, np.maximum(d, dst))
            d = np.minimum(d, dst)
    grain = rnd.standard_normal((n, n)).astype(np.float32)
    rounded = np.clip((d2 - d) * 7, 0, 1) ** 0.55
    h = 0.53 * rounded + 0.22 * albedo - 0.23 * d + 0.056 * grain
    k = 74 + 119 * albedo + 93 * rounded - 26 * d + 13 * grain
    surface("Limestone", gravel, np.stack((k - 0.6, k + 2.2, k + 6), axis=-1), h, 0.83)
    f = pbr.tile_fbm(n, 8, 7, 44, 0.75)
    g = pbr.tile_fbm(n, 38, 5, 28, 0.79)
    field = 42 * f + 49 * g + grain * 8
    dry = np.clip((f * 0.77 + g * 0.23 - 0.536) * 6.72, 0, 1)
    v = pbr.tile_fbm(n, 11, 6, 13, 0.72)
    lawn = np.stack(
        [field + 18 + 64 * dry + 11 * v, field + 44 + 15 * dry + 6 * v, field * 0.77 + 19 + 15 * dry], -1
    )
    surface("Loam", grass, lawn, g, 0)
    surface("Lawn", grassbed, np.stack([field + 50, field + 72, field * 0.79 + 14], -1), f, 0)
    a = 13 * (g - 0.5) + 21 * (f - 0.5) + 3.8 * grain
    surface("Blacktop", road, np.stack([a + 52, a + 55, a + 65], -1), g, 0)
    u, v = np.meshgrid(np.arange(n) * 1.0 / n, np.arange(n) * 1.0 / n)

    def masonry(num, rows, base, mat, prefix):
        y = v * rows
        x = u * num + np.floor(y) * 0.5
        q = (np.sin(x * pi) ** 2 > 0.012) & (np.sin(y * pi) ** 2 > 0.022)
        tones = rnd.normal(0, 7, (rows, num))[np.floor(y).astype(int), np.floor(x).astype(int) % num]
        shade = q * (tones + 26) + 19 * g + 7 * grain + 12 * f
        surface(prefix, mat, np.stack([shade + t for t in base], -1), q * 0.13 + g * 0.12, 0)

    masonry(6, 16, [91, 81, 75], veneer, "Fieldstone")
    masonry(12, 24, [136, 95, 90], paving, "Drive")
    wave = np.sin(v * 176 * pi + np.sin(14 * pi * u) * 3 + 37 * g + f * 27) * 2.4 + 2 * grain + f * 15 - g * 8
    surface("Water", pond, np.stack([wave + 37, wave + 55, wave + 83], -1), f, 0)
    return scratch


def plants(root, collection, land_z, S, scratch):
    """Linked geometry, with lighter stock used for hedging and the avenue."""
    r = random.Random(47850)
    lib = root / "backend\u200c" / "kits" / "modellib" / "glb" / "vegetation"

    def library(key):
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=str(lib / (key + ".glb")), import_shading="NORMALS")
        objects = sorted(set(bpy.data.objects) - before, key=lambda o: o.name)
        geo = [(o.data, o.matrix_world.copy()) for o in objects if o.type == "MESH"]
        for o in objects:
            bpy.data.objects.remove(o, do_unlink=True)
        for i, (me, _) in enumerate(geo):
            me.name = f"{key}_{i}"
            for slot in me.materials:
                if slot and not slot.name.startswith("MAT_"):
                    slot.name = "MAT_" + slot.name
        return geo

    def place(source, x, y, z, height, width):
        a = r.uniform(0, pi * 2)
        s = (width * S, width * S, height * S)
        mat = (
            Matrix.Translation(Vector((x, y, z)) * S)
            @ Matrix.Rotation(a, 4, "Z")
            @ Matrix.Diagonal(Vector((*s, 1)))
        )
        for mesh, p in source:
            ob = bpy.data.objects.new("SM_" + mesh.name, mesh)
            collection.objects.link(ob)
            ob.matrix_world = mat @ p

    import hd_core
    import pbr_textures as pbr
    from hd_core import HDSceneBuilder
    from hd_vegetation_crops import _branch_tree_skeleton

    hd_core.TEX_CACHE = pbr.CACHE_DIR = scratch
    pbr._render_leaf_card(
        "ql_summer", 81, "broadleaf", (0.051, 0.146, 0.077), (0.16, 0.421, 0.159), (0.54, 0.812, 0.361), 448
    )
    pbr._render_leaf_card(
        "ql_linden", 75, "broadleaf", (0.07, 0.225, 0.089), (0.24, 0.512, 0.181), (0.624, 0.821, 0.42), 451
    )
    pbr._render_leaf_card(
        "ql_amber", 66, "broadleaf", (0.17, 0.137, 0.043), (0.46, 0.487, 0.138), (0.88, 0.752, 0.31), 473
    )
    bark = bpy.data.materials.new("MAT_Plant_Bark")
    bark.use_nodes = True
    bark.node_tree.nodes.get("Principled BSDF").inputs["Base Color"].default_value = (
        0.073,
        0.043,
        0.025,
        1.0,
    )
    mats = {}

    def specimen(name, w, h, seed, prefix, count):
        b = HDSceneBuilder(collection, name)
        if prefix not in mats:
            mats[prefix] = b.foliage_mat(prefix, prefix, roughness=0.78, alpha_cutoff=0.37)
        anchors = _branch_tree_skeleton(b, bark, 4.95, 1.35, 0.128, seed, bough_count=count, lean=0.09)
        anchors = [((x, y, 2.86 + (z - 3.11) * 0.961), r * 1.514) for (x, y, z), r in anchors]
        anchors += [
            ((0.65 * cos(i * pi / 4), 0.65 * sin(i * pi / 4), 2.495 + 0.265 * sin(i * 1.5)), 0.873)
            for i in range(8)
        ]
        b.foliage_card_cloud(
            "Foliage", anchors, mats[prefix], cards_per_anchor=8, seed=seed + 6, flat_bias=0.46
        )
        bpy.context.view_layer.update()
        b.normalize((w, h, w), uniform=False)
        bpy.ops.object.select_all(action="DESELECT")
        for ob in b.objs:
            ob.select_set(True)
        bpy.context.view_layer.objects.active = b.objs[0]
        bpy.ops.object.join()
        ob = bpy.context.view_layer.objects.active
        ob.data.name = name
        data = [(ob.data, ob.matrix_world.copy())]
        bpy.data.objects.remove(ob, do_unlink=True)
        return data

    tree = specimen("Sycamore", 4.49, 5.47, 731, "ql_summer", 8)
    soft = specimen("Avenue", 1.596, 2.162, 852, "ql_linden", 6)
    little = specimen("Linden", 4.025, 5.2, 351, "ql_linden", 7)
    yellow = specimen("Golden_Flame", 3.52, 4.16, 531, "ql_amber", 6)
    shrub = library("aerial-bush-cluster")
    topiary = library("boxwood-sphere")

    def big(x, y, h=1):
        size = h * r.uniform(0.88, 1.106)
        place(
            tree if r.random() < 0.72 else little,
            x,
            y,
            land_z(x, y) - 0.045,
            size,
            size * r.uniform(1.03, 1.192),
        )

    def medium(x, y, z, s=0.78):
        s *= r.uniform(0.89, 1.08)
        place(soft, x, y, z, s, s * r.uniform(1.094, 1.32))

    # Preserve the gaps through which the header, south wall and front gate can be seen.
    for x, y, h in [
        (-35, -19.13, 0.96),
        (-29.14, -20.08, 0.88),
        (-21.62, -21.14, 1.09),
        (-14.73, -20.94, 1.07),
        (-7.06, -20.66, 1.06),
        (-0.81, -21.23, 1.0),
        (6.26, -20.89, 1.01),
        (12.48, -21.29, 1.04),
        (19.0, -21.39, 1.02),
        (24.45, -20.85, 1.04),
        (31.54, -19.5, 0.888),
        (37.5, -19.8, 1.04),
    ]:
        place(tree if x % 3 < 1.8 else little, x, y, land_z(x, y) - 0.035, h, h * r.uniform(1.08, 1.22))
    for x, y, h in [
        (11, -28.7, 0.98),
        (16.58, -27.96, 0.962),
        (21, -26.22, 0.98),
        (25.22, -26.98, 1.15),
        (-3, -29.72, 1.03),
        (-28, -26.45, 0.967),
        (39.5, -26.56, 0.927),
        (33, -31, 1.214),
    ]:
        big(x, y, h)
    for i in range(8):
        big(-37.04 + r.random(), -12.3 + 4.71 * i, 1.03)
        if i != 1:
            big(37.1 + r.random(), -11.6 + 4.82 * i, 1.06)
    for i in range(15):
        big(-45 + i * 5.804, 37.5 + (i * 5.804) * 0.104, r.uniform(0.81, 1.022))
    for x, y in [(-44.29, 28.427), (-39.73, 27.918), (-25.725, 31.554), (19.79, 27.6), (31.033, 31.1)]:
        place(yellow, x, y, land_z(x, y), 0.921, 0.951)
    for x0, y0 in [
        (-38, 24),
        (-10, 30),
        (19, 31),
        (35, 28),
        (-50, 45),
        (42, 49),
        (-21, 27),
        (-26, 28),
        (-24, 28),
        (26, 28),
        (-44, 24),
        (38, 7),
    ]:
        for j in range(4):
            x, y = x0 + r.uniform(-5.78, 5.78), y0 + r.uniform(-3.37, 3.37)
            if y > 23.7 and y < 31.9 + (0.1 * (x + 46)) or x > 39 or x < -47:
                big(x, y, r.uniform(0.79, 1.29))
    for i in range(26):
        a = 2 * pi * i / 26
        if sin(a) < 0.38 and abs(3.55 - 48 * sin(a)) > 4.3:
            big(63 * cos(a), -3.5 + 48 * sin(a), 1.131)
    for x in (-18.045, -14.496):
        for i in range(14):
            medium(x, -10.93 + i * 1.614, 0.092, 0.68)
        medium(x, -13.95, 0.092, 0.555)
    for x, y, dx, dy, n in [
        (10.65, -4.108, 1.172, 0, 7),
        (22.16, -4.108, 1.115, 0, 8),
        (10.24, -2.1, 0, 1.37, 6),
        (11.13, 5.986, 1.366, 0, 15),
        (30.78, -2.5, 0, 1.462, 6),
        (10.858, 11.879, 1.293, 0, 16),
        (11.03, 15.722, 1.62, 0, 13),
    ]:
        for j in range(n):
            s = r.uniform(0.868, 1.109)
            if y > 8 and j % 3 == 1:
                medium(x + j * dx, y + j * dy, 0.093, 1.69)
            elif y < 0 and j % 2 == 0:
                medium(x + j * dx, y + j * dy, 0.093, 0.772)
            else:
                place(topiary, x + j * dx, y + j * dy, 0.101, s, s)
    for x, y, dx, dy, n in [
        (13.9, -14.99, 0, 0.627, 8),
        (29.39, -14.79, 0, 0.627, 9),
        (12.5, 10.156, 0.646, 0, 26),
        (10.07, 12.07, 0, 0.51, 17),
    ]:
        for k in range(n):
            s = r.uniform(0.492, 0.784)
            place(shrub, x + dx * k, y + dy * k, 0.098, s, s)
    for x, y in [(14, 19.3), (19, 18.23), (25, 19.51), (29.83, 19.43)]:
        place(tree, x, y, 0.081, 0.755, 0.701)
    print("Plant instances", len(collection.objects))
