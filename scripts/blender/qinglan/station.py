"""Parametric Qinglan station, v2. Run in an isolated Blender background process.

The layout uses reference-plane units. The GLBs, Blender cameras and project
nodes all use metres, with one conversion at the export boundary.
"""

import json
import math
import os
import shutil
import sys
from dataclasses import dataclass
from itertools import pairwise
from math import cos, pi, radians, sin
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

SOURCE = Path(__file__).resolve().parent
ROOT = SOURCE.parents[2]
PUBLIC = ROOT / "backend\u200c" / "kits" / "gas-station-demo" / "v2"
OUTPUT = Path(os.environ.get("OUTPUT", PUBLIC))
DOCS = Path(os.environ.get("DOCS", ROOT / "test-results" / "qinglan-v2"))
for d in (OUTPUT, DOCS):
    d.mkdir(exist_ok=True, parents=True)
DEFAULT_LAYOUT = json.loads((SOURCE / "layout.json").read_text())
layout_file = os.environ.get("QINGLAN_LAYOUT")
LAYOUT = json.loads(Path(layout_file).read_text()) if layout_file else DEFAULT_LAYOUT.copy()
for field in ("parts", "partFiles", "signParents"):
    LAYOUT[field] = {**DEFAULT_LAYOUT[field], **LAYOUT.get(field, {})}
S = LAYOUT["metersPerUnit"]
LO, HI, FRONT, BACK = LAYOUT["perimeter"]
BLOCK = os.environ.get("BLOCK") == "1"
sys.path.insert(0, str(SOURCE))
if not bpy.app.background:
    raise RuntimeError("Use a separate background process to protect open work.")
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.preferences.filepaths.save_version = 0
scene = bpy.context.scene
scene.unit_settings.system = "METRIC"
scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
scene.render.resolution_percentage = 100
X, Y, Z = Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))
cols = {}
for name in ["Cameras", "Lights", "Reference", *LAYOUT["parts"]]:
    col = bpy.data.collections.new("COL_" + name)
    scene.collection.children.link(col)
    cols[name] = col


def camera(name, p, t, f):
    data = bpy.data.cameras.new(name)
    data.sensor_fit = "HORIZONTAL"
    data.lens = data.sensor_width * 9 / 32 / math.tan(radians(f) / 2)
    data.clip_end = 1000
    obj = bpy.data.objects.new("CAM_" + name, data)
    cols["Cameras"].objects.link(obj)
    obj.location = Vector(p) * S
    goal = bpy.data.objects.new("EMPTY_CamTarget_" + name, None)
    goal.empty_display_size = 0.25
    cols["Cameras"].objects.link(goal)
    goal.location = Vector(t) * S
    obj.rotation_euler = (goal.location - obj.location).to_track_quat("-Z", "Y").to_euler()
    return obj


cams = {k: camera(k, *v) for k, v in LAYOUT["cameras"].items()}
for key, (_, (x, y), aim) in LAYOUT["posts"].items():
    arm = math.copysign(LAYOUT["cameraArm"], aim[0] - x)
    cams[key] = camera(key, (x + arm, y, LAYOUT["lensHeight"]), aim, 46.2)
scene.camera = cams["home"]


def make_mat(id, h, rough=0.48, metal=0.0):
    def linear(c):
        x = int(c, 16) / 255
        return x / 12.92 if x < 0.04045 else ((x + 0.055) / 1.055) ** 2.4

    rgb = tuple(linear(h[i : i + 2]) for i in [0, 2, 4]) + (1,)
    m = bpy.data.materials.new("MAT_" + id)
    m.diffuse_color = rgb
    m.use_nodes = True
    s = m.node_tree.nodes.get("Principled BSDF")
    s.inputs["Base Color"].default_value = rgb
    s.inputs["Roughness"].default_value = rough
    s.inputs["Metallic"].default_value = metal
    m.metallic = metal
    m.roughness = rough
    return m


gold = make_mat("Gas_yellow", "FFB41D", 0.37, 0.025)
oc = make_mat("Paint_ochre", "D57706", 0.42, 0.16)
glass = make_mat("Blue_glass", "78888F", 0.37, 0.21)
office_glass = make_mat("Window", "9699A2", 0.51, 0.16)
paint = make_mat("Door", "91796C", 0.7, 0.035)
night = make_mat("Shaded", "575151", 0.74)
sign_amber = make_mat("Sign_amber", "F58E0A", 0.32, 0.042)
stripe = make_mat("Sign_blue", "85BDE4", 0.44)
louvres = make_mat("Louvres", "9BA5B2", 0.67, 0.048)
blue = make_mat("Valve_blue", "175D97", 0.33, 0.23)
red = make_mat("Wheel_red", "D12F1A", 0.33, 0.17)
silver = make_mat("Header", "E2DEE1", 0.42, 0.28)
steel = make_mat("Steel", "8698A2", 0.35, 0.48)
dark = make_mat("Anthracite", "354053", 0.43, 0.28)
chalk = make_mat("Marking", "F4F4EA", 0.76)
slab = make_mat("Porcelain", "C6CDD1", 0.82)
conc = make_mat("Concrete", "A5B2B6", 0.85)
road = make_mat("Asphalt", "343A45", 0.88)
grass = make_mat("Grass", "79A15D", 0.95)
label = make_mat("Teal", "008780", 0.39)
groups = {}


@dataclass(frozen=True)
class Separator:
    """Shared pipe centres for the visible separator and its buried connections."""

    x: float
    front: float
    span: float
    offset: float
    top: float
    lead: float

    @property
    def rear(self):
        return self.front + self.span

    @property
    def side(self):
        return self.x + self.offset

    @property
    def hand(self):
        return 1 if self.offset > 0 else -1

    @property
    def drain(self):
        return self.x - self.hand * 0.41, self.front - self.lead - 1.05


east1, east2, west1 = separators = tuple(Separator(**cfg) for cfg in LAYOUT["separators"])
west_intake = LAYOUT["westIntake"]
west_feeds = LAYOUT["westLines"][::2]


class Batch:
    """One logical object, merged by material without losing smooth pipe bends."""

    def __init__(self, name, export="site"):
        self.name = "SM_" + name
        self.export = export
        self.v = []
        self.f = []
        self.mi = []
        self.smooth = []
        self.mats = []
        groups[name] = self

    def put(self, v, faces, m, smooth=False):
        base = len(self.v)
        self.v.extend(v)
        if m not in self.mats:
            self.mats.append(m)
        i = self.mats.index(m)
        for f in faces:
            self.f.append(tuple(base + k for k in f))
            self.mi.append(i)
            self.smooth.append(smooth and len(f) == 4)

    def finish(self):
        mesh = bpy.data.meshes.new(self.name)
        offset = Vector(LAYOUT["parts"].get(self.export, ["", [0, 0, 0]])[1])
        mesh.from_pydata([tuple((Vector(v) - offset) * S) for v in self.v], [], self.f)
        for m in self.mats:
            mesh.materials.append(m)
        mesh.polygons.foreach_set("material_index", self.mi)
        mesh.polygons.foreach_set("use_smooth", self.smooth)
        assert not mesh.validate(verbose=False), self.name
        mesh.update()
        # Planar UVs in meters. Surfaces with the same finish intentionally share UVs.
        uv = mesh.uv_layers.new(name="Surface")
        coords = []
        for p in mesh.polygons:
            n = p.normal
            a, b = (0, 1) if abs(n.z) > 0.55 else (1, 2) if abs(n.x) > abs(n.y) else (0, 2)
            for i in p.vertices:
                pos = self.v[i]
                scale = {
                    grass: 77.7,
                    gravel: 3.74,
                    grassbed: 4.4,
                    paving: 2.91,
                    pond: 15.6,
                    road: 4.57,
                    veneer: 3.7,
                }.get(self.mats[p.material_index], 3.0)
                coords.extend((pos[a] / scale, pos[b] / scale))
        uv.data.foreach_set("uv", coords)
        obj = bpy.data.objects.new(self.name, mesh)
        col = cols[self.export]
        col.objects.link(obj)
        obj.location = offset * S
        return obj


def box(c, d, m, angle=0):
    x, y, z = c
    a, b, h = [s / 2 for s in d]
    xy = [(-a, -b), (a, -b), (a, b), (-a, b)]
    v = [
        (x + u * cos(angle) - w * sin(angle), y + u * sin(angle) + w * cos(angle), z + j)
        for j in (-h, h)
        for u, w in xy
    ]
    G.put(v, [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)], m)


def revolve(centers, radii, axes, m, n=14, loop=False, ref=None):
    v = []
    f = []
    for c, r, axis in zip(centers, radii, axes):
        z = axis.normalized()
        if ref is None:
            ref = X.copy() if abs(z.x) < 0.95 else Y.copy()
        u = (ref - ref.dot(z) * z).normalized()
        if u.length < 0.1:
            u = z.orthogonal().normalized()
        w = z.cross(u)
        ref = u
        v.extend(tuple(c + r * (cos(2 * pi * k / n) * u + sin(2 * pi * k / n) * w)) for k in range(n))
    rings = len(centers)
    for i in range(rings if loop else rings - 1):
        t = i * n
        q = ((i + 1) % rings) * n
        for k in range(n):
            h = (k + 1) % n
            f.append((t + k, t + h, q + h, q + k))
    if not loop:
        f.extend([tuple(reversed(range(n))), tuple(range((rings - 1) * n, rings * n))])
    G.put(v, f, m, True)


def rod(a, b, r, m, n=12):
    a = Vector(a)
    b = Vector(b)
    revolve([a, b], [r, r], [b - a] * 2, m, n)


def lathe(c, axis, profile, m, n=18):
    c = Vector(c)
    revolve([c + s * axis for s, r in profile], [r for s, r in profile], [axis] * len(profile), m, n)


def cyl(c, axis, r, l, m, n=14):
    t = axis * (l / 2)
    rod(Vector(c) - t, Vector(c) + t, r, m, n)


def pipe(points, r, m, bend=0.42, n=16, arc=6):
    pts = list(map(Vector, points))
    cent = [pts[0]]
    tang = [pts[1] - pts[0]]
    for a, b, c in zip(pts, pts[1:], pts[2:]):
        u = (b - a).normalized()
        v = (c - b).normalized()
        assert abs(u.dot(v)) < 0.001, (a, b, c)
        R = min(bend, 0.47 * (b - a).length, 0.47 * (c - b).length)
        o = b - u * R + v * R
        for k in range(arc + 1):
            t = pi * 0.5 * k / arc
            cent.append(o + R * (sin(t) * u - cos(t) * v))
            tang.append(cos(t) * u + sin(t) * v)
    cent.append(pts[-1])
    tang.append(pts[-1] - pts[-2])
    revolve(cent, [r] * len(cent), tang, m, n)


def flange(c, axis, r, m, bolts=0):
    c = Vector(c)
    a = r * 1.43
    t = r * 0.38
    lathe(c, axis, [(-t, a * 0.95), (-t * 0.85, a), (t * 0.85, a), (t, a * 0.95)], m, 16)
    cyl(c, axis, a * 1.004, 0.019, oc if m == gold else dark, 16)
    u = Y if axis == X else X
    v = axis.cross(u)
    for k in range(bolts):
        q = pi * 2 * (k + 0.5) / bolts
        cyl(c + 1.21 * r * (u * cos(q) + v * sin(q)), axis, r * 0.104, t * 2.6, steel, 6)


def wheel(c, axis, r, m=red):
    c = Vector(c)
    u = Y if axis == X else X
    v = axis.cross(u)
    n = 16
    circ = [u * cos(i * 2 * pi / n) + v * sin(i * 2 * pi / n) for i in range(n)]
    revolve([c + q * r for q in circ], [r * 0.087] * n, [axis.cross(q) for q in circ], m, 6, True, axis)
    for q in (u, v):
        cyl(c, q, r * 0.075, 2 * r, m, 6)
    cyl(c, axis, r * 0.24, 0.065, m, 10)


def gate(c, axis=Y, r=0.17, drive=False, detail=0):
    c = Vector(c)
    lathe(
        c,
        axis,
        [
            (s * r, t * r)
            for s, t in [(-2, 1), (-1.3, 1.12), (-0.95, 1.47), (0.95, 1.47), (1.3, 1.12), (2, 1)]
        ],
        gold,
        14,
    )
    for k in [-1, 1]:
        flange(c + k * axis * (r * 2), axis, r, gold, detail)
    cyl(c + Z * r * 1.45, Z, r * 0.73, r * 1.1, gold)
    cyl(c + Z * r * 2, Z, r * 0.98, r * 0.28, oc)
    cyl(c + Z * r * 2.75, Z, r * 0.26, r * 1.45, steel, 10)
    if drive:
        box(c + Z * r * 3.3, (r * 2.6, r * 2, r * 1.45), blue)
        cyl(c + Z * r * 3.3 + X * r * 1.75, X, r * 0.79, r * 2.1, blue)
        cyl(c + Z * r * 3.3 + X * r * 2.8, X, r * 0.69, 0.035, dark)
        wheel(c + Z * r * 3.3 - X * r * 1.8, X, r * 1.34)
    else:
        wheel(c + Z * r * 3.48, Z, r * 1.38)


def dial(c, r=0.133):
    c = Vector(c)
    cyl(c - Z * 0.21, Z, 0.025, 0.42, steel, 8)
    cyl(c, Y, r, 0.11, dark, 18)
    cyl(c - Y * 0.058, Y, r * 0.84, 0.012, chalk, 18)
    rod(c - Y * 0.067, c + X * (r * 0.49) - Y * 0.067 + Z * (r * 0.36), 0.01, red, 6)


def pier(c, r):
    x, y, z = c
    box((x, y, (z - r + 0.1) / 2), (r * 2.6, r * 2.3, z - r - 0.1), conc)
    box((x, y, z - r), (r * 2.82, r * 2.45, 0.085), steel)
    box((x, y, z - r * 0.8), (r * 1.4, r * 1.4, r * 0.38), dark)


gravel = make_mat("Limestone", "C7CEDB", 0.83)
redpipe = make_mat("Return", "A1392F", 0.51, 0.15)
mains = make_mat("Buried_gas", "EC9326", 0.37, 0.102)
return_pipe = make_mat("Buried_return", "AB2424", 0.51, 0.09)
buried_sky = make_mat("Cutaway_background", "83AEFF", 0.91)
primer = make_mat("Drain", "643F38", 0.44, 0.22)
salmon = make_mat("Coping", "EB959D", 0.48)
plaster = make_mat("Facade", "F1CDAF", 0.82)
gallery = make_mat("Recessed_Facade", "BE9981", 0.82)
reveal = make_mat("Soffit", "947D72", 0.82)
veneer = make_mat("Stone", "8C8480", 0.87)
paving = make_mat("Pavers", "A98178", 0.91)
grassbed = make_mat("Bed", "708B44", 0.89)
white = make_mat("Porcelain_light", "F9F7F3", 0.74)
pond = make_mat("Reservoir", "334566", 0.82, 0.018)
roof = make_mat("Warehouse", "15AAF7", 0.45, 0.021)


def pad(x0, x1, y0, y1, z, h, m):
    box(((x0 + x1) / 2, (y0 + y1) / 2, z - h / 2), (x1 - x0, y1 - y0, h), m)


def blockout():
    global G
    G = Batch("Floor")
    pad(LO, HI, FRONT, BACK, 0, 0.22, road)
    for x1, x2, y1, y2 in LAYOUT["decks"].values():
        pad(x1, x2, y1, y2, 0.1, 0.1, gravel)
    for mid in (-18.1, -14.45):
        pad(mid - 0.82, mid + 0.82, -13.8, 10.57, 0.1, 0.1, grassbed)
    for a, b in [(-32.6, -23.3), (-20.9, -14.8), (-13.25, 1.43)]:
        pad(a, b, 13.7, 21, 0.1, 0.1, gravel)
        for i in range(3):
            cyl((a + 1.5 + i * (b - a - 3) / 2, 18, 1.1), Z, 0.4, 2, blue)
    for x in [LO, HI]:
        pad(x - 0.11, x + 0.11, FRONT, BACK, 1.9, 1.9, slab)
    pad(LO, HI, BACK - 0.1, BACK + 0.1, 1.85, 1.85, slab)
    pad(LO, HI, FRONT - 0.1, FRONT + 0.1, 1.34, 1.34, slab)
    pad(10.65, 30.3, -2.95, 5.23, 6.45, 6.45, plaster)
    pad(3.6, 10.1, 12.44, 21.8, 4.73, 4.73, veneer)
    for key in ["eastLines", "westLines"]:
        xs = LAYOUT[key]
        for x in xs:
            cyl((x, 1, 0.87), Y, 0.14, 15, gold)
        for y in (-14.08, -5.42, 8.5):
            cyl(((xs[0] + xs[-1]) / 2, y, 0.87), X, 0.24, 9, silver)
    for unit in separators:
        x, h, sx = unit.x, unit.top, unit.side
        cyl((x, unit.front + unit.span / 2, 0.82), Y, 0.34, unit.span + 1, silver)
        for sy in (unit.front, unit.rear):
            pipe([(x, sy, 0.75), (x, sy, h), (sx, sy, h), (sx, sy, 0.75)], 0.184, gold)
    pad(-39, 31, 42, 73, 0.1, 0.55, pond)
    pad(-220, 220, -220, 220, -0.17, 0.34, grass)
    pad(-59, -52, 18, 24, 1.0, 1, white)
    cyl((-55.5, 21, 6.4), Z, 0.11, 11.0, red)
    for x in (-31, 5):
        pad(x - 8, x + 8, 80, 88, 4.45, 4.45, roof)


def lighting():
    light = bpy.data.lights.new("LGT_Key_Sun", "SUN")
    light.energy = 3.55
    light.angle = 0.041
    obj = bpy.data.objects.new("LGT_Key_Sun", light)
    cols["Lights"].objects.link(obj)
    obj.rotation_euler = (radians(23), radians(-27), radians(-10))
    scene.world = bpy.data.worlds.new("Soft daylight")
    scene.world.color = (0.48, 0.58, 0.72)
    world = scene.world.node_tree
    world.nodes.clear()
    out = world.nodes.new("ShaderNodeOutputWorld")
    bg = world.nodes.new("ShaderNodeBackground")
    path = world.nodes.new("ShaderNodeLightPath")
    mix = world.nodes.new("ShaderNodeMixRGB")
    mix.inputs[1].default_value = (0.42, 0.48, 0.61, 1)
    mix.inputs[2].default_value = (0.85, 1.56, 2.8, 1)
    world.links.new(path.outputs["Is Camera Ray"], mix.inputs[0])
    world.links.new(mix.outputs[0], bg.inputs[0])
    world.links.new(bg.outputs[0], out.inputs[0])
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = 16
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = 0.18


def shots(ids):
    scene.render.resolution_x, scene.render.resolution_y = 1280, 720
    scene.eevee.taa_render_samples = 6 if BLOCK else 16
    for k in ids:
        scene.camera = cams[k]
        scene.render.filepath = str(DOCS / (("block-" if BLOCK else "render-") + k + ".png"))
        bpy.ops.render.render(write_still=True)


lighting()
if __name__ == "__main__" and BLOCK:
    blockout()
    for b in groups.values():
        b.finish()
    shots(["home", "wide", "meter"])


def group(name, part="site"):
    global G
    G = Batch(name, part)


def prism(xy, z0, z1, m):
    """Closed counter-clockwise footprint with vertical walls."""
    n = len(xy)
    pts = [(x, y, z) for z in (z0, z1) for x, y in xy]
    faces = [tuple(reversed(range(n))), tuple(range(n, 2 * n))]
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, j + n, i + n))
    G.put(pts, faces, m)


def curve(x, y, r, a, b, n=10):
    return [
        (x + r * cos(radians(a + (b - a) * i / n)), y + r * sin(radians(a + (b - a) * i / n)))
        for i in range(n + 1)
    ]


def strip(path, width, z, m, h=0.006):
    for (x, y), (xx, yy) in pairwise(path):
        box(
            ((x + xx) / 2, (y + yy) / 2, z - h / 2),
            (math.hypot(xx - x, yy - y) + 0.006, width, h),
            m,
            math.atan2(yy - y, xx - x),
        )


def slab_outline(rect, radii, e=0):
    a, b, c, d = rect
    outline = []
    for x, y, deg, r in zip([a, b, b, a], [c, c, d, d], [180, 270, 0, 90], radii):
        if r == 0:
            outline.append((x + (-e if x == a else e), y + (-e if y == c else e)))
        else:
            outline.extend(
                curve(x + (r if x == a else -r), y + (r if y == c else -r), r + e, deg, deg + 90, 12)
            )
    return outline


def island(rect, radii=(0, 0, 0, 0)):
    edge = slab_outline(rect, radii)
    prism(edge, -0.013, 0.094, gravel)
    for gap, w, z, m in [
        (0.045, 0.088, 0.104, steel),
        (0.14, 0.10, 0.069, dark),
        (0.29, 0.054, 0.012, chalk),
        (0.45, 0.035, 0.012, chalk),
    ]:
        path = slab_outline(rect, radii, gap)
        strip(path + path[:1], w, z, m, z + 0.005)


def greenery(bounds):
    a, b, c, d = bounds
    pad(a, b, c, d, 0.092, 0.098, conc)
    pad(a + 0.075, b - 0.075, c + 0.075, d - 0.075, 0.106, 0.058, grassbed)


def civil():
    group("PavedCourts")
    pad(LO, HI, FRONT, BACK, 0, 0.31, road)
    island(LAYOUT["decks"]["west"])
    island(LAYOUT["decks"]["east"], (0, 0, 4.25, 0))
    island((-32.68, -23.58, 13.66, 21.1), (0, 2.35, 0, 0))
    island((-20.35, -14.36, 13.66, 21.1), (1.85, 0, 0, 0))
    island((-12.59, 2.85, 13.66, 21.1))
    for a in (-18.79, -15.24):
        greenery([a, a + 1.49, -11.51, 10.8])
        greenery([a, a + 1.49, -14.91, -12.93])
    greenery([10.08, 31.2, -4.73, 6.38])
    greenery([10.11, 31.2, 6.52, 10.62])
    greenery([10.23, 14.09, -15.34, -9.48])
    greenery([28.84, 33.99, -15.34, -9.48])
    greenery([10.25, 32.14, 11.34, 21.33])
    pad(14.14, 28.76, -15.34, -9.47, 0.045, 0.076, paving)
    pad(6.99, 10.17, -15.31, -9.47, 0.044, 0.07, paving)
    for y in [-4.95, -9.2]:
        strip([(10.18, y), (34.34, y)], 0.068, 0.009, chalk)
    strip([(9.93, -4.9), (9.93, 10.55)], 0.066, 0.009, chalk)
    strip([(31.42, -4.93), (31.42, 10.6)], 0.066, 0.009, chalk)
    # Broken white end markings and direction arrows, in the lane surface.
    for x, y, a in [
        (-22.05, 17.2, pi / 2),
        (-25.9, 12.28, 0),
        (8.45, -2, -pi / 2),
        (31.8, -7.05, 0),
        (-16.25, 2, pi / 2),
    ]:
        box((x, y, 0.011), (1.91, 0.665, 0.012), label, a)

        def at(u, v, x=x, y=y, a=a):
            return x + cos(a) * u - sin(a) * v, y + sin(a) * u + cos(a) * v

        strip([at(-0.73, 0), at(0.47, 0)], 0.057, 0.023, white)
        strip([at(0.31, 0.16), at(0.71, 0), at(0.31, -0.16)], 0.064, 0.024, white)
    group("Perimeter")

    def wall(x, y, length, angle):
        def panel(s, w, z, h, d, m):
            box((x + cos(angle) * s, y + sin(angle) * s, z), (w, d, h), m, angle)

        for z, h, d, m in [
            (0.23, 0.48, 0.216, dark),
            (1.054, 1.18, 0.183, plaster),
            (1.67, 0.145, 0.198, salmon),
            (1.812, 0.15, 0.224, chalk),
            (1.904, 0.054, 0.262, conc),
        ]:
            panel(length / 2, length, z, h, d, m)
        n = math.ceil(length / 5)
        for i in range(n + 1):
            panel(i * length / n, 0.16, 0.946, 1.897, 0.237, slab)

    wall(LO, BACK, HI - LO, 0)
    wall(LO, FRONT, BACK - FRONT, pi / 2)
    wall(HI, FRONT, -9.59 - FRONT, pi / 2)
    wall(HI, -4.49, BACK + 4.49, pi / 2)
    wall(LO, FRONT, 24.2, 0)
    for x in [-22.02, -13.38, 1.64]:
        box((x, BACK - 0.134, 0.76), (0.89, 0.09, 1.52), label)
        box((x + 0.3, BACK - 0.2, 0.75), (0.105, 0.095, 0.066), silver)
    for y in [-4, 7, 15]:
        box((LO + 0.13, y, 0.77), (0.09, 0.93, 1.55), label)
    for x in [-29.8, -18.9, -9.2, -1.56, 17, 28]:
        box((x, BACK - 0.114, 1.07), (0.96, 0.04, 0.24), red)
        for i in range(4):
            box((x - 0.3 + i * 0.2, BACK - 0.141, 1.07), (0.093, 0.018, 0.102), white)
    # East gate and south open-panel fence.
    n = 20
    start = -9.4
    delta = (HI - start) / n
    for i in range(n + 1):
        x = start + i * delta
        box((x, FRONT, 0.698), (0.22, 0.31, 1.398), chalk)
        box((x, FRONT, 1.433), (0.29, 0.358, 0.094), slab)
        if i == n:
            continue
        box((x + 0.5 * delta, FRONT, 0.129), (delta, 0.19, 0.254), veneer)
        for z in (0.34, 1.176):
            box((x + 0.5 * delta, FRONT, z), (delta, 0.07, 0.054), dark)
        for j in range(1, 14):
            box((x + 0.091 + (delta - 0.182) * j / 14, FRONT, 0.77), (0.023, 0.026, 1.033), steel)
    for y in (-9.65, -4.42):
        box((HI, y, 1.04), (0.58, 0.57, 2.08), veneer)
        box((HI, y, 2.16), (0.665, 0.662, 0.16), chalk)
        cyl((HI, y, 2.33), Z, 0.09, 0.23, white)
    for i in range(11):
        y = -9.4 + i * 0.307
        box((HI, y, 0.71), (0.084, 0.042, 1.344), silver)
        if i == 10:
            break
        for j in (1, -1):
            rod((HI + 0.045 * j, y, 0.18), (HI + 0.045 * j, y + 0.307, 1.23), 0.024, steel, 6)
            rod((HI + 0.045 * j, y, 1.23), (HI + 0.045 * j, y + 0.307, 0.18), 0.024, steel, 6)
    box((HI, -6.16, 0.69), (0.241, 0.36, 1.41), dark)
    box((HI + 0.128, -6.16, 0.82), (0.019, 0.33, 0.14), red)
    # Flat entrance feature wall with metal inset and satellite dish.
    for x in (17, 26):
        box((x, -9.92, 1.02), (0.38, 0.48, 2.04), veneer)
    box((21.5, -9.91, 0.99), (8.9, 0.262, 1.86), veneer)
    group("Entrance_Plaque", "signGate")
    box((21.5, -10.05, 1.035), (8.38, 0.06, 1.39), dark)
    group("Entrance_Frame")
    box((21.5, -9.92, 1.951), (9.39, 0.545, 0.115), silver)
    # Continuous bowed cap across the entrance, with a stainless drip edge.
    for z0, shift, w, m in [(1.895, 0, 0.493, steel), (None, 0.062, 0.548, silver)]:
        v = []
        faces = [(0, 2, 3, 1)]
        for j in range(41):
            x = 16.695 + j * 0.24
            top = 2.265 + 0.175 * cos(pi * j / 20) + shift
            bottom = z0 if z0 else top - 0.066
            v.extend((x, -9.954 + a * w, h) for h in [bottom, top] for a in [-0.5, 0.5])
            if j:
                k = 4 * j - 4
                for a, b in [(0, 1), (1, 3), (3, 2), (2, 0)]:
                    faces.append((k + a, k + b, k + b + 4, k + a + 4))
        faces.append((160, 161, 163, 162))
        G.put(v, faces, m)
    for x in (15.78, 27.3):
        box((x, -9.98, 0.746), (1.97, 0.17, 1.49), steel)
    cyl((12.4, -12.9, 0.7), Z, 0.099, 1.39, steel)
    dish = Vector((12.4, -12.9, 1.367))
    face = Vector((0.2, -0.63, 0.78)).normalized()
    lathe(
        dish,
        face,
        [
            (-0.08, 0.064),
            (-0.045, 0.28),
            (0.01, 0.44),
            (0.135, 0.68),
            (0.226, 0.77),
            (0.25, 0.77),
            (0.16, 0.68),
            (0.04, 0.44),
            (-0.02, 0.28),
            (-0.06, 0.064),
        ],
        white,
        24,
    )
    rod(dish, dish + face * 0.53, 0.021, steel)
    for key, (_, (x, y), aim) in LAYOUT["posts"].items():
        group("CCTV_" + key)
        d = 1 if aim[0] > x else -1
        arm = LAYOUT["cameraArm"]
        box((x, y, 0.22), (0.49, 0.48, 0.44), conc)
        cyl((x, y, 0.7), Z, 0.137, 1.05, steel, 10)
        cyl((x, y, 2.68), Z, 0.054, 5.26, steel, 10)
        box((x, y, 5.31), (0.61, 0.31, 0.15), silver)
        box((x, y, 5.264), (0.64, 0.34, 0.059), white)
        box((x + d * 0.218, y, 4.56), (0.52, 0.08, 0.064), silver)
        cyl((x + d * arm, y, 4.4), Z, 0.13, 0.208, white, 16)
        lathe(
            (x + d * arm, y, 4.3),
            Z,
            [(-0.144, 0.019), (-0.118, 0.087), (-0.061, 0.119), (0, 0.126)],
            dark,
            12,
        )
        box((x + 0.118, y, 1.42), (0.23, 0.279, 0.38), slab)
    group("LightningProtection")
    for x in (-31.62, -9.78):
        cyl((x, 20.97, 4.85), Z, 0.048, 9.71, steel, 10)
        cyl((x, 20.97, 10.36), Z, 0.014, 1.48, steel, 8)
        for z in (8.81, 9.19, 9.46):
            cyl((x, 20.97, z), Z, 0.173, 0.053, steel, 10)


def buildings():
    group("Office_Wings", "office")
    # The recessed galleries, perimeter parapet, and projecting end bays
    # remain visible from either end of the site.
    pad(10.64, 30.29, -2.95, 5.23, 0.23, 0.34, veneer)
    pad(10.68, 30.25, -1.85, 5.15, 6.05, 5.83, plaster)
    # A deeper finish at the back of the open corridors, with skirting and lintels.
    # The central ground floor bay opens onto a stair flight.
    for x1, x2 in [(13.38, 19.49), (21.41, 27.55)]:
        pad(x1, x2, -1.871, -1.846, 5.726, 5.478, gallery)
        for z in (0.35, 3.075):
            pad(x1, x2, -1.91, -1.845, z, 0.103, reveal)
    pad(19.49, 21.41, -1.874, -1.846, 5.726, 2.76, gallery)
    pad(19.49, 21.41, -1.912, -1.846, 2.816, 2.58, night)
    for i in range(9):
        pad(19.71, 21.19, -2.94 + i * 0.116, -2.818 + i * 0.116, 0.324 + 0.136 * i, 0.16, steel)
        box((20.45, -2.951 + i * 0.116, 0.327 + 0.136 * i), (1.48, 0.026, 0.041), slab)
    for z in (2.818, 5.565):
        pad(13.37, 27.55, -2.994, -1.841, z, 0.095, reveal)
        box((20.46, -2.829, z - 0.074), (14.25, 0.194, 0.191), gallery)
    for x in (10.68, 27.54):
        pad(x, x + 2.71, -2.96, -1.71, 6.08, 5.88, plaster)
        for z in (1.57, 4.43):
            box((x + 1.32, -2.985, z), (1.44, 0.07, 1.19), steel)
            box((x + 1.32, -3.026, z), (1.312, 0.052, 1.08), office_glass)
            box((x + 1.32, -3.064, z), (0.047, 0.061, 1.14), silver)
            box((x + 1.32, -3.195, z + 0.663), (1.82, 0.6, 0.081), white)
    for z in (0.245, 2.974, 5.72):
        pad(10.62, 30.32, -3.06, 5.19, z, 0.152, slab)
        box((20.46, -3.091, z - 0.07), (19.7, 0.074, 0.147), plaster)
    for x in (30.23,):
        side = -1 if x < 20 else 1
        for z in (1.57, 4.43):
            for y in (-0.81, 1.81, 3.86):
                box((x, y, z), (0.071, 1.17, 1.18), veneer)
                box((x + side * 0.042, y, z), (0.056, 1.07, 1.08), glass)
                box((x + side * 0.088, y, z), (0.065, 0.04, 1.12), steel)
                box((x + side * 0.18, y, z + 0.636), (0.46, 1.47, 0.091), chalk)
    # A painted west elevation and a recessed gallery, visible at the opposite angle.
    box((10.623, 1.32, 3.42), (0.04, 6.125, 2.62), chalk)
    for z, l, dy, m in [
        (2.42, 6.12, 1.32, stripe),
        (2.643, 6.12, 1.32, salmon),
        (4.415, 3.056, 1.825, stripe),
    ]:
        box((10.597, dy, z), (0.03, l, 0.214), m)
    for j in range(5):
        box(
            (10.588, -1.18 + 0.31 * j, 2.997),
            (0.054, 0.21, 0.47 + 0.105 * cos(j)),
            [salmon, oc, redpipe, steel, blue][j],
        )
    for j in range(7):
        x = 14.36 + 2.024 * j
        for z in (1.264, 3.995):
            if j == 3 and z < 2:
                continue
            door = j in (1, 3, 5)
            box((x, -1.859, z), (0.86 if door else 1.22, 0.13, 1.98 if door else 1.33), veneer)
            box(
                (x, -1.93, z + 0.015),
                (0.766 if door else 1.13, 0.073, 1.87 if door else 1.24),
                (night if j == 3 else paint) if door else office_glass,
            )
            if door:
                box((x, -1.982, z + 0.253), (0.59, 0.044, 0.885), paint if j != 3 else night)
                if j == 5 and z < 2:
                    box((x, -2.014, z + 0.394), (0.234, 0.024, 0.593), red)
                box((x - 0.27, -2.01, z - 0.045), (0.087, 0.066, 0.06), chalk)
            else:
                box((x, -1.992, z), (0.05, 0.061, 1.24), silver)
            if j in (1, 4):
                box((x + 0.925, -1.887, z + 0.46), (0.33, 0.153, 0.333), louvres)
                for k in range(4):
                    box((x + 0.925, -1.97, z + 0.392 + 0.046 * k), (0.288, 0.025, 0.02), steel)
    for j in range(9):
        for z in (1.57, 4.43):
            x = 11.8 + 2.16 * j
            box((x, 5.16, z), (1.37, 0.062, 1.35), steel)
            box((x, 5.216, z), (1.28, 0.064, 1.25), glass)
            box((x, 5.26, z), (0.044, 0.041, 1.25), silver)
    # Low freestanding columns and a continuous guardrail across the upper walkway.
    for x in [13.48, 17.952, 23.693, 27.414]:
        for z in [1.592, 4.332]:
            box((x, -2.869, z), (0.175, 0.196, 2.643), plaster)
    for j in range(117):
        box((13.37 + 0.122 * j, -2.956, 3.367), (0.026, 0.03, 0.79), silver)
    for z in (3.073, 3.78):
        box((20.406, -2.957, z), (14.19, 0.037, 0.05), silver)
    for j in range(4):
        pad(18.3, 21.54, -3.11 - j * 0.29, -2.91 - j * 0.29, 0.24 - 0.043 * j, 0.25 - 0.043 * j, slab)
    pad(10.52, 30.41, -3.13, 5.31, 6.205, 0.446, plaster)
    pad(10.39, 30.54, -3.24, 5.46, 6.043, 0.198, salmon)
    pad(10.49, 30.44, -3.15, 5.32, 6.352, 0.16, white)
    pad(10.73, 30.2, -2.9, 5.058, 6.399, 0.066, chalk)
    for y in (-3.09, 5.24):
        box((20.47, y, 6.46), (19.97, 0.145, 0.31), chalk)
        box((20.47, y, 6.923), (20.07, 0.033, 0.037), steel)
        for i in range(32):
            box((10.56 + i * 0.64, y, 6.755), (0.023, 0.025, 0.34), steel)
    for x in (10.56, 30.36):
        box((x, 1.088, 6.46), (0.145, 8.31, 0.31), chalk)
        box((x, 1.088, 6.923), (0.032, 8.31, 0.037), steel)
        for i in range(13):
            box((x, -2.99 + i * 0.682, 6.755), (0.023, 0.025, 0.34), steel)
    box((20.559, -3.287, 5.694), (12.415, 0.64, 0.142), stripe)
    box((20.559, -3.604, 5.65), (12.415, 0.04, 0.08), white)
    for x in (14.51, 16.41, 19.57, 22.45, 25.57):
        box((x, -2.66, 7.064), (0.072, 0.073, 1.35), steel)
        rod((x, -2.62, 7.59), (x, -1.52, 6.38), 0.044, steel, 8)
    box((20.606, -2.705, 6.797), (11.57, 0.059, 0.062), steel)
    # Keep the two-tone emblem and name together for replacement.
    group("Roof_Emblem", "signRoof")
    x, y, z = 15.34, -2.806, 7.425
    cyl((x, y, z), Y, 0.69, 0.112, sign_amber, 40)
    for i in range(7):
        a = (i + 1) * pi / 8
        rod(
            (x, y - 0.075, z - 0.185),
            (x + 0.634 * cos(a), y - 0.075, z - 0.112 + 0.607 * sin(a)),
            0.016,
            chalk,
            7,
        )
    box((x, y - 0.095, z - 0.227), (1.19, 0.056, 0.294), red)
    box((x, y - 0.104, z - 0.434), (0.979, 0.06, 0.196), redpipe)
    group("Annex", "annex")
    pad(3.6, 10.08, 12.43, 21.78, 4.19, 4.22, veneer)
    pad(3.6, 10.08, 12.43, 21.78, 4.2, 0.039, conc)
    for x in (3.61, 10.06):
        box((x, 17.102, 4.331), (0.182, 9.608, 0.591), slab)
        box((x, 17.102, 4.564), (0.25, 9.66, 0.149), chalk)
        box((x, 17.102, 4.341), (0.203, 9.623, 0.316), blue)
    for y in (12.463, 21.677):
        box((6.832, y, 4.337), (6.5, 0.19, 0.729), steel)
        box((6.832, y, 4.713), (6.68, 0.251, 0.117), chalk)
    box((6.832, 12.35, 4.353), (6.44, 0.095, 0.57), blue)
    for i in range(11):
        box((3.92 + 0.58 * i, 12.305, 3.947), (0.56, 0.063, 0.196), salmon if i % 3 == 0 else chalk)
    for x in [3.52, 5.56, 8.0, 10.1]:
        box((x, 12.454, 2.0), (0.174, 0.207, 4.08), conc)
    for i in range(4):
        box((10.39 + i * 0.66, 21.55, 2.777 - i * 0.22), (0.69, 0.29, 1.9 - i * 0.34), veneer)
        box((10.39 + i * 0.66, 21.55, 3.755 - i * 0.389), (0.74, 0.37, 0.12), chalk)
    group("MeterKiosk", "east")
    pad(4.39, 5.86, 6.86, 8.32, 1.957, 1.868, plaster)
    pad(4.334, 5.947, 6.79, 8.38, 2.085, 0.168, silver)
    box((5.124, 6.837, 1.623), (1.218, 0.053, 0.353), steel)
    for x in (4.73, 5.12, 5.51):
        box((x, 6.8, 1.625), (0.34, 0.04, 0.274), white)
    box((4.367, 7.586, 0.931), (0.041, 0.736, 1.637), steel)
    for x in (4.57, 5.67):
        box((x, 6.892, 0.866), (0.06, 0.146, 1.516), chalk)


def letters():
    # Outline meshes keep signs legible when reopened without the font.
    options = [
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    ]
    font = os.environ.get("QINGLAN_FONT") or next((p for p in options if Path(p).is_file()), None)
    if not font:
        raise RuntimeError("Set QINGLAN_FONT to a Chinese font.")
    face = bpy.data.fonts.load(font)
    for key, title, width, thick, m in [
        ("Roof", "青岚能源  区域调压站", 10.02, 0.038, redpipe),
        ("Gable", "青岚能源    安全用气", 4.342, 0.009, blue),
        ("Gate", "青 岚 燃 气 站", 5.99, 0.014, white),
        ("Annex", "安全用气     守护万家", 4.36, 0.007, white),
    ]:
        part = "sign" + key
        xyz = LAYOUT["parts"][part][1]
        txt = bpy.data.curves.new("Sign_" + key, "FONT")
        txt.body = title
        txt.font = face
        txt.align_x = txt.align_y = "CENTER"
        txt.resolution_u = 5
        txt.extrude = thick
        txt.offset = 0.014 if key == "Roof" else 0
        obj = bpy.data.objects.new("SM_Sign_" + key, txt)
        cols[part].objects.link(obj)
        txt.materials.append(m)
        bpy.context.view_layer.update()
        txt.size = width * S / obj.dimensions.x
        obj.location = Vector(xyz) * S
        obj.rotation_euler[0] = pi / 2
        if key == "Gable":
            obj.rotation_euler[2] = -pi / 2
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        bpy.ops.object.convert(target="MESH")
        bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=0.000012)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        bm.to_mesh(obj.data)
        bm.free()
        obj.select_set(False)
    bpy.data.fonts.remove(face)


def saddle(x, y, z=0.83, r=0.29):
    box((x, y, 0.172), (r * 2.98, 0.57, 0.158), conc)
    top = z - r * 0.72
    box((x, y, (top + 0.222) * 0.5), (r * 1.7, 0.23, top - 0.222), steel)
    box((x, y, 0.26), (r * 2.2, 0.35, 0.046), dark)
    for s in (-1, 1):
        rod((x + r * 0.38 * s, y, top - 0.12), (x + r * 1.02 * s, y, z + 0.023), 0.032, steel, 8)


def header(x0, x1, y, z=0.83, r=0.247):
    mid = (x0 + x1) * 0.5
    cyl((mid, y, z), X, r, x1 - x0, silver, 24)
    for x in (x0, x1):
        flange((x, y, z), X, r, silver, 6)
        dx = 0.09 if x == x1 else -0.09
        cyl((x + dx, y, z), X, r * 1.12, 0.066, silver, 20)
    for x in (x0 + 0.43, mid, x1 - 0.43):
        pier((x, y, z), r)


def instrument(x, y, z, r=0.078):
    cyl((x, y, z + 0.095), Z, 0.026, 0.236, steel, 8)
    cyl((x, y, z + 0.24), Z, 0.045, 0.086, red, 10)
    wheel((x, y, z + 0.29), Z, r)


def canister(x, start, end, z=0.824, r=0.341, hand=1):
    # Horizontal separator, cap, closure handle, saddle supports and drain.
    cyl((x, (start + end) * 0.5, z), Y, r, end - start, silver, 26)
    flange((x, start, z), Y, r * 0.79, silver, 8)
    cyl((x, start - 0.105, z), Y, r * 0.98, 0.081, steel, 24)
    cyl((x, start - 0.158, z), Y, r * 0.888, 0.033, silver, 24)
    box((x + 0.055, start - 0.19, z + 0.094), (0.177, 0.016, 0.078), oc)
    for dz in (-0.121, 0.121):
        box((x - 0.117, start - 0.244, z + dz), (0.026, 0.14, 0.033), steel)
    box((x - 0.117, start - 0.311, z), (0.031, 0.037, 0.271), steel)
    for y in (start + 0.56, end - 0.56):
        saddle(x, y, z, r)
    flange((x, end - 0.068, z), Y, r * 0.762, gold, 8)
    pipe(
        [
            (x, start + 0.17, z - 0.16),
            (x, start + 0.17, 0.287),
            (x - hand * 0.41, start + 0.17, 0.287),
            (x - hand * 0.41, start - 1.05, 0.287),
            (x - hand * 0.41, start - 1.05, -0.12),
        ],
        0.066,
        primer,
        0.16,
        10,
        5,
    )
    cyl((x - hand * 0.41, start - 0.48, 0.287), Y, 0.102, 0.241, primer, 12)
    instrument(x - hand * 0.41, start - 0.48, 0.33, 0.114)
    pad(x - hand * 0.41 - 0.267, x - hand * 0.41 + 0.267, start - 1.264, start - 0.887, 0.118, 0.036, conc)


def regulators():
    for i, unit in enumerate(separators):
        part = "west" if unit is west1 else "east"
        group(f"Trap_{i + 1}", part)
        x, y, y2, sx, h = unit.x, unit.front, unit.rear, unit.side, unit.top
        z = 0.824
        if unit is west1:
            # The monitored inlet lies in front of the rear crossover.
            # Leave its saddle and the adjacent vessel out of the highlighted mesh.
            _, inlet_y, _ = LAYOUT["parts"]["branch"][1]
            canister(x, y - unit.lead, inlet_y - 0.71, r=0.282, hand=unit.hand)
            saddle(x, inlet_y, z, 0.372)
            group("PT103", "branch")
            lathe(
                (x, inlet_y, z),
                Y,
                [
                    (-0.78, 0.26),
                    (-0.64, 0.271),
                    (-0.51, 0.366),
                    (-0.434, 0.387),
                    (0.47, 0.387),
                    (0.586, 0.347),
                    (0.74, 0.214),
                ],
                gold,
                24,
            )
            pipe(
                [(x, inlet_y + 0.726, z), (x, y2 + 1.62, z), (x, y2 + 1.62, -0.27)], 0.207, gold, 0.409, 20, 8
            )
            for at in (-0.638, 0.644):
                flange((x, inlet_y + at, z), Y, 0.236, gold, 8)
            cyl((x, inlet_y, 1.297), Z, 0.102, 0.212, gold)
            cyl((x, inlet_y, 1.412), Z, 0.176, 0.062, steel)
            box((x, inlet_y, 1.531), (0.276, 0.201, 0.182), blue)
            group("Trap_3_valves", part)
        else:
            canister(x, y - unit.lead, y2 + 0.31, r=0.30, hand=unit.hand)
            pipe([(x, y2 + 0.23, z), (x, y2 + 1.62, z), (x, y2 + 1.62, -0.27)], 0.207, gold, 0.409, 20, 8)
            gate((x, y2 + 0.78, z), Y, 0.189, True, 6)
        # The west bypass faces the opposite way across the aisle.
        for sy, d in ((y, 1), (y2, -1)):
            cyl((x, sy, 1.086), Z, 0.18, 0.524, silver, 20)
            flange((x, sy, 1.322), Z, 0.182, gold, 10)
            pipe([(x, sy, 1.325), (x, sy, h), (sx, sy, h), (sx, sy, 1.09)], 0.172, gold, 0.352, 20, 9)
            flange((sx, sy, 1.106), Z, 0.167, gold, 6)
            pipe(
                [(sx, sy, 1.123), (sx, sy, 0.648), (sx, sy + d * 2.595, 0.648), (sx, sy + d * 2.595, -0.32)],
                0.165,
                gold,
                0.327,
                18,
                7,
            )
            gate((sx, sy + d * 1.049, 0.648), Y, 0.169, True, 6 if i < 2 else 0)
            saddle(sx, sy + d * 1.83, 0.648, 0.17)
            cyl((sx, sy + d * 2.595, 0.116), Z, 0.223, 0.033, steel)
            # Thinner secondary pipe and manual wheel.
            pipe(
                [
                    (x, sy + 0.53 * d, 1.029),
                    (x, sy + 0.53 * d, 1.449),
                    (x + unit.hand * 0.72, sy + 0.53 * d, 1.449),
                    (x + unit.hand * 0.72, sy + 0.53 * d, 0.456),
                    (sx, sy + 0.53 * d, 0.456),
                    (sx, sy + 0.53 * d, 0.656),
                ],
                0.029,
                gold,
                0.079,
                9,
                4,
            )
            cyl((x + unit.hand * 0.72, sy + 0.53 * d, 0.754), Z, 0.066, 0.28, gold, 9)
            cyl((x + unit.hand * 0.617, sy + 0.53 * d, 0.754), X, 0.021, 0.164, steel, 8)
            wheel((x + unit.hand * 0.542, sy + 0.53 * d, 0.754), X, 0.094)
            dial((sx, sy + 1.7 * d, 1.081), 0.113)
        cyl((x, y + unit.span * 0.5, 1.246), Z, 0.071, 0.338, gold, 10)
        dial((x, y + unit.span * 0.5, 1.58), 0.141)


def counter_bank(part, xs, front_y, walk_y, tail_y):
    group(part + "_Collectors", part + "Bank")
    a = xs[0] - 1.29
    b = xs[-1] + (1.98 if part == "east" else 0.78)
    header(a, b, front_y, r=0.208)
    header(a + 0.21, b, tail_y, r=0.2)
    # Slim terminal bypass on one side of the meter bank.
    if part == "east":
        x = xs[-1] + 1.21
        cyl((x, (front_y + tail_y) / 2, 0.83), Y, 0.058, tail_y - front_y, gold, 10)
        gate((x, front_y + 1.25, 0.83), Y, 0.082)
        for y in [walk_y - 0.56, front_y + 1.25, tail_y - 1.92]:
            saddle(x, y, 0.83, 0.138)
    for i, x in enumerate(xs):
        group(f"{part}_Meter_{i + 1:02d}", part + "Bank")
        r = 0.09 if i == 4 and part == "east" else 0.111
        cyl((x, (front_y + tail_y) * 0.5, 0.83), Y, r, tail_y - front_y, gold, 14)
        for y in (front_y + 0.67, walk_y - 0.76, walk_y + 1.14, tail_y - 1.42):
            flange((x, y, 0.83), Y, r, gold, 0)
            saddle(x, y, 0.83, r * 1.35)
        gate((x, front_y + 1.07, 0.83), Y, r, False)
        # Long polished meter run and transmitter with a blue cover.
        cyl((x, walk_y - 0.064, 0.83), Y, r * 1.21, 1.36, silver)
        for y in [walk_y - 0.739, walk_y + 0.622]:
            flange((x, y, 0.83), Y, r * 1.24, silver, 6)
        cyl((x, walk_y - 0.049, 1.117), Z, 0.053, 0.567, steel, 10)
        box((x, walk_y - 0.049, 1.366), (0.204, 0.225, 0.153), blue)
        dial((x, walk_y - 0.234, 1.556), 0.136)
        valve = tail_y - 2.11
        cyl((x, valve, 0.83), Y, 0.175, 1.53, gold, 16)
        for sy in (valve - 0.836, valve + 0.836):
            flange((x, sy, 0.83), Y, r * 1.21, gold, 6 if i % 2 == 0 else 0)
        gate((x, tail_y - 0.762, 0.83), Y, r, True)
        pipe(
            [
                (x, valve - 0.65, 0.87),
                (x, valve - 0.65, 1.676),
                (x, valve + 0.65, 1.676),
                (x, valve + 0.65, 0.87),
            ],
            0.042,
            redpipe,
            0.125,
            9,
            4,
        )
        instrument(x, valve, 1.685, 0.134)
        if part == "west":
            gate((x, walk_y - 2.265, 0.83), Y, 0.114, True)
            cyl((x, walk_y - 1.843, 0.83), Y, 0.128, 2.054, silver)
            for y in (walk_y - 1.45, walk_y - 2.817):
                flange((x, y, 0.83), Y, 0.112, gold, 0)
    group(part + "_SteelWalk", part + "Bank")
    x0, x1 = xs[0] - 0.548, xs[-1] + 0.557
    mid = (x0 + x1) * 0.5
    for sy in (walk_y - 0.445, walk_y + 0.446):
        box((mid, sy, 1.11), (x1 - x0, 0.053, 0.108), steel)
        for x in [x0, *[(x + y) * 0.5 for x, y in pairwise(xs)], x1]:
            box((x, sy, 0.596), (0.043, 0.059, 1.035), dark)
            box((x, sy, 0.14), (0.18, 0.157, 0.088), steel)
            if sy > walk_y and x0 < x < x1:
                box((x, sy, 1.52), (0.029, 0.032, 0.782), silver)
        if sy > walk_y:
            for z in (1.48, 1.93):
                cyl((mid, sy, z), X, 0.021, x1 - x0, silver, 7)
    for i in range(62):
        box((x0 + (x1 - x0) * (i + 0.5) / 62, walk_y, 1.18), (0.094, 0.93, 0.041), silver)
    for x, sgn in [(x0, -1), (x1, 1)]:
        for j in range(6):
            box((x + sgn * (j + 0.5) * 0.143, walk_y, 1.152 - j * 0.182), (0.165, 0.896, 0.052), silver)
        for y in (walk_y - 0.435, walk_y + 0.435):
            rod((x, y, 1.11), (x + 0.889 * sgn, y, 0.115), 0.038, steel, 7)
            rod((x, y, 1.942), (x + 0.889 * sgn, y, 0.938), 0.021, steel, 7)
            cyl((x + 0.889 * sgn, y, 0.525), Z, 0.021, 0.839, steel, 7)
            cyl((x, y, 1.544), Z, 0.021, 0.808, steel, 7)


def filters():
    group("East_Front_Header", "east")
    header(-5.77, 3.49, -14.06, r=0.23)
    for i, x in enumerate((-4.83, -2.045, 0.74)):
        group(f"East_Inlet_{i + 1}", "east")
        # Three longitudinal vessels, individual small crossovers and drains.
        a = -11.67 + 0.134 * i
        b = -8.635 + 0.134 * i
        canister(x, a, b, 0.84, 0.281)
        for y, q in [(a, -14.06), (b, -5.4)]:
            cyl((x, (y + q) * 0.5, 0.837), Y, 0.134, abs(y - q), gold)
            gate((x, y + 0.48 * (q - y), 0.836), Y, 0.135, True)
            pier((x, q + (1 if q < y else -1) * 0.44, 0.834), 0.136)
        pipe(
            [
                (x, a + 0.51, 1.01),
                (x, a + 0.51, 1.84),
                (x + 0.797, a + 0.51, 1.84),
                (x + 0.797, a + 0.51, 0.61),
                (x + 0.797, b - 0.42, 0.61),
                (x + 0.797, b - 0.42, 1.84),
                (x, b - 0.42, 1.84),
                (x, b - 0.42, 1.01),
            ],
            0.097,
            gold,
            0.214,
            13,
            6,
        )
        gate((x + 0.797, (a + b) * 0.5, 0.61), Y, 0.092)
        for sy in (a + 0.51, b - 0.42):
            flange((x, sy, 1.278), Z, 0.097, gold)
            box((x + 0.797, sy + 0.012, 0.296), (0.23, 0.209, 0.38), conc)
    group("East_Ground_Ports", "east")
    for x in (-5.11, 3.05):
        pipe([(x, -14.03, 0.83), (x, -14.943, 0.83), (x, -14.943, -0.285)], 0.173, gold, 0.31, 14, 6)
        flange((x, -14.462, 0.83), Y, 0.167, gold, 6)
    for x in (-4.45, -1.47, 1.51):
        pipe([(x, 8.55, 0.83), (x, 9.64, 0.83), (x, 9.64, -0.27)], 0.148, gold, 0.282, 14)
        wheel((x, 8.55, 1.285), Z, 0.151)
        cyl((x, 8.55, 1.13), Z, 0.056, 0.33, red)
    cyl((3.412, -5.392, 0.279), Z, 0.104, 1.11, gold, 14)
    flange((3.412, -5.392, 0.425), Z, 0.106, gold, 6)
    for x, y in [(4.71, -3.91), (5.12, -3.91)]:
        pipe(
            [
                (x, y, -0.124),
                (x, y, 0.32),
                (x, y - 0.874, 0.32),
                (x, y - 0.874, 0.133),
                (5.41, y - 0.874, 0.133),
            ],
            0.058,
            primer,
            0.094,
            10,
            4,
        )
        instrument(x, y, 0.32, 0.124)
        box((x, y - 0.88, 0.117), (0.235, 0.18, 0.063), slab)
    # Instrument pedestal rising from the header.
    for x, y in ((-5.06, -5.4), (2.977, -5.4), (2.59, -14.06)):
        cyl((x, y, 1.28), Z, 0.047, 0.65, red, 10)
        instrument(x, y, 1.41, 0.151)
    for x, y in ((3.15, -13.3), (3.45, -13.3)):
        box((x, y, 0.728), (0.256, 0.325, 1.27), steel)
        box((x, y - 0.174, 0.868), (0.137, 0.018, 0.096), white)
    for y in [-13.089, -7.43, -2.45]:
        for x in (4.353, 4.892):
            box((x, y, 1.18), (0.068, 0.06, 2.16), steel)
        box((4.63, y, 2.27), (0.725, 0.154, 0.076), dark)
    for x in (4.4, 4.82):
        box((x, -7.75, 2.374), (0.047, 10.8, 0.082), steel)
    for i in range(35):
        box((4.61, -13 + 0.31 * i, 2.331), (0.46, 0.045, 0.049), conc)
    group("West_Intake", "west")
    header(-31.94, -20.57, -14.05, r=0.258)
    cyl((-31.73, 8.52, 0.279), Z, 0.063, 1.118, primer, 12)
    flange((-31.73, 8.52, 0.333), Z, 0.067, primer, 4)
    y = west_intake["vesselY"]
    ty = west_intake["elbowY"]
    cap = west_intake["crown"]
    z_top = west_intake["top"]
    for x in west_intake["lines"]:
        pad(x - 0.592, x + 0.592, y - 0.582, y + 0.582, 0.318, 0.227, conc)
        lathe(
            (x, y, 0),
            Z,
            [
                (0.31, 0.367),
                (0.36, 0.367),
                (0.412, 0.286),
                (0.61, 0.286),
                (0.732, 0.353),
                (cap - 0.252, 0.353),
                (cap - 0.152, 0.336),
                (cap - 0.082, 0.279),
                (cap - 0.028, 0.183),
                (cap, 0.12),
            ],
            silver,
            24,
        )
        for z in (0.64, cap - 0.265):
            cyl((x, y, z), Z, 0.356, 0.017, steel, 24)
        # The feed enters from the south. The crook leaves the top of the tank
        # towards the north collector, so it never crosses its own outlet.
        pipe(
            [(x, -14.05, 0.83), (x, y - 1.243, 0.83), (x, y - 1.243, 1.35), (x, y, 1.35)],
            0.107,
            gold,
            0.239,
            16,
        )
        gate((x, -13.327, 0.83), Y, 0.128, True)
        flange((x, y - 0.391, 1.35), Y, 0.111, gold, 8)
        pipe(
            [(x, y, cap - 0.06), (x, y, z_top), (x, ty, z_top), (x, ty, 0.83), (x, -8.03, 0.83)],
            0.107,
            gold,
            0.236,
            18,
            8,
        )
        gate((x, -9.16, 0.83), Y, 0.132)
        flange((x, y, cap + 0.18), Z, 0.116, gold, 8)
        pipe(
            [
                (x, y, 0.82),
                (x + 0.619, y, 0.82),
                (x + 0.619, y, 0.332),
                (x + 0.619, y - 0.85, 0.332),
                (x + 0.619, y - 0.85, -0.12),
            ],
            0.053,
            primer,
            0.146,
            9,
            5,
        )
        instrument(x + 0.619, y - 0.387, 0.37, 0.099)
    for x in (-31.47, -23.35):
        pipe([(x, -14.03, 0.83), (x, -14.81, 0.83), (x, -14.81, -0.33)], 0.192, gold, 0.304)
    for x in west_feeds:
        pipe([(x, 8.55, 0.83), (x, 9.64, 0.83), (x, 9.64, -0.27)], 0.161, gold, 0.335)
    pipe(
        [
            (-20.75, -14.041, 0.833),
            (-20.75, -12.71, 0.833),
            (-20.75, -12.71, 2.493),
            (-22.457, -12.71, 2.493),
            (-22.457, -12.71, 0.808),
            (-22.457, -9.065, 0.808),
            (-22.457, -9.065, -0.206),
        ],
        0.157,
        gold,
        0.348,
    )
    gate((-22.457, -11.015, 0.81), Y, 0.168, True, 6)
    pier((-22.457, -10.52, 0.81), 0.19)
    # Surface service lines trace the same features that have buried continuations.
    for part, x0, x1, y0 in [("east", -12.46, 5.41, -13.51), ("west", -31.97, -20.29, -13.49)]:
        group(part + "_InstrumentRuns", part)
        div = -6.74 if part == "east" else -23.74
        for path in [
            [(x0, -7.84), (x1, -7.84), (x1, 6.201), (x1 - 1.09, 6.201)],
            [(div, y0), (div, 10.19), (x1 - 0.82, 10.19), (x1 - 0.82, 7.61)],
            [(div + 0.142, 10.77), (div + 0.142, y0 + 0.648), (x1 - 0.391, y0 + 0.648), (x1 - 0.391, -7.84)],
        ]:
            pipe([(x, y, 0.137) for x, y in path], 0.019, primer, 0.051, 7, 3)
        for unit in (east1, east2) if part == "east" else (west1,):
            x, y = unit.x, unit.front
            pipe(
                [
                    (x, y + 3.38, 0.728),
                    (x - 0.54, y + 3.38, 0.728),
                    (x - 0.54, y + 3.38, 0.142),
                    (x - 0.54, y + 2.189, 0.142),
                    (div, y + 2.189, 0.142),
                ],
                0.019,
                primer,
                0.093,
                7,
                3,
            )


def rear_court():
    for k, x in enumerate([-30.7, -25.96, -11.19, -8.16, -5.13]):
        group(f"Vertical_Drum_{k + 1}", "northWest" if x < -20 else "north")
        pad(x - 0.505, x + 0.505, 16.922, 18.03, 0.231, 0.145, slab)
        lathe(
            (x, 17.45, 0),
            Z,
            [
                (0.232, 0.357),
                (0.344, 0.369),
                (0.412, 0.297),
                (1.89, 0.297),
                (1.996, 0.264),
                (2.144, 0.093),
                (2.273, 0.086),
            ],
            blue,
            16,
        )
        for z in (0.732, 1.705):
            cyl((x, 17.45, z), Z, 0.311, 0.05, steel, 14)
        box((x, 17.1, 1.348), (0.29, 0.156, 0.49), blue)
        pipe(
            [
                (x, 17.45, 1.785),
                (x + 1, 17.45, 1.785),
                (x + 1, 17.45, 0.678),
                (x + 1, 15.36, 0.678),
                (x, 15.36, 0.678),
                (x, 15.36, -0.216),
            ],
            0.09,
            gold,
            0.206,
            12,
            5,
        )
        pipe([(x, 17.45, 0.639), (x, 19.366, 0.639), (x, 19.366, 1.32)], 0.109, gold, 0.258, 12)
        instrument(x + 0.696, 17.45, 1.823, 0.135)
        gate((x + 1, 16.121, 0.678), Y, 0.113)
        for j in [-1, 1]:
            box((x + j * 0.67, 16.495, 0.832), (0.049, 0.049, 1.471), steel)
            box((x + j * 0.67, 15.551, 0.832), (0.049, 0.049, 1.471), steel)
            cyl((x + j * 0.67, 16.023, 1.556), Y, 0.027, 0.99, gold, 7)
            cyl((x + j * 0.67, 16.023, 1.012), Y, 0.019, 0.99, gold, 7)
    for a, b in [(-31.47, -25.49), (east1.x, -4.67)]:
        group("West_Supply" if a < -20 else "East_Supply", "northWest" if a < -20 else "north")
        pipe(
            [(a, 19.366, -0.216), (a, 19.366, 1.32), (b, 19.366, 1.32), (b, 19.366, -0.216)],
            0.132,
            gold,
            0.303,
            13,
        )
        for x in [a + 0.66, b - 0.63]:
            gate((x, 19.366, 1.32), X, 0.124)
            saddle(x, 19.366, 1.32, 0.153)
    group("North_Auxiliary", "auxiliary")
    header(-19.32, -14.96, 14.88, 0.622, 0.224)
    header(-19.32, -14.96, 19.961, 0.622, 0.205)
    for x in (-17.69, -16.46):
        cyl((x, 17.42, 0.622), Y, 0.114, 5.076, gold)
        gate((x, 15.713, 0.622), Y, 0.128)
        cyl((x, 17.589, 0.622), Y, 0.168, 1.566, silver)
        for y in (16.766, 18.362):
            flange((x, y, 0.622), Y, 0.139, silver, 6)
            pier((x, y, 0.622), 0.187)
        dial((x, 17.153, 1.164))
        pipe(
            [(x, 16.553, 0.655), (x, 16.553, 1.37), (x, 18.572, 1.37), (x, 18.572, 0.655)],
            0.054,
            gold,
            0.152,
            9,
        )
        instrument(x, 17.494, 1.39, 0.122)
    pipe([(-18.14, 14.88, 0.622), (-18.14, 14.243, 0.622), (-18.14, 14.243, -0.21)], 0.122, gold, 0.232)
    pipe([(-16.202, 19.961, 0.622), (-16.202, 20.587, 0.622), (-16.202, 20.587, -0.213)], 0.122, gold, 0.21)
    for i, x in enumerate([-28.27, -1.47, 1.51]):
        group(f"North_Valve_{i + 1}", "northWest" if x < -20 else "north")
        y = 16.45 + i * 0.27
        pipe(
            [
                (x, 14.57, -0.24),
                (x, 14.57, 0.683),
                (x, y, 0.683),
                (x, y, 1.71),
                (x + 0.894, y, 1.71),
                (x + 0.894, y, 0.709),
                (x + 0.894, 19.704, 0.709),
                (x + 0.894, 19.704, -0.23),
            ],
            0.117,
            gold,
            0.25,
        )
        gate((x, 15.655, 0.683), Y, 0.136, True, 6)
        gate((x + 0.894, 18.689, 0.709), Y, 0.138)
        for py, xx in [(15.173, x), (18.054, x + 0.894)]:
            saddle(xx, py, 0.683, 0.157)
        dial((x + 0.894, 18.054, 1.22), 0.119)
        cyl((x - 0.244, y, 0.842), Z, 0.074, 1.49, redpipe, 10)
        wheel((x - 0.244, y, 1.606), Z, 0.214)
        rod((x - 0.244, y, 0.884), (x, y, 0.884), 0.082, redpipe)


def service(path, r, mat=gold):
    mat = mains if mat == gold else return_pipe if mat == redpipe else mat
    pipe(path, r, mat, max(0.18, r * 1.88), 16 if r > 0.18 else 10, 6)
    for a, b in pairwise(path):
        a, b = Vector(a), Vector(b)
        d = (b - a).length
        if d < 3:
            continue
        n = int(d / 5.4) + 1
        for i in range(n):
            cyl(a.lerp(b, (i + 1) / (n + 1)), (b - a).normalized(), r * 1.118, 0.089, mat, 12)


def buried():
    # Geometric continuity with above-ground port centres only.
    # These traces approximate visible routes and aren't engineering drawings.
    group("Section_Backdrop", "services")
    # Extend the section background above the low camera's horizon. A shallow
    # continuous curve keeps its edge and the sky out of the inspection view.
    profile = [(-145, -4.35), (65, -4.35)]
    for i in range(1, 33):
        a = radians(i * 0.75)
        profile.append((65 + 336 * sin(a), -4.35 + 336 * (1 - cos(a))))
    verts = []
    faces = [(0, 2, 3, 1)]
    for i, (y, z) in enumerate(profile):
        verts.extend((x, y, h) for h in (-5.75, z) for x in (176, -176))
        if i:
            k = (i - 1) * 4
            for a, b in [(0, 1), (1, 3), (3, 2), (2, 0)]:
                faces.append((k + a, k + b, k + b + 4, k + a + 4))
    k = 4 * (len(profile) - 1)
    faces.append((k, k + 1, k + 3, k + 2))
    G.put(verts, faces, buried_sky)
    group("West_Line", "buried")
    service(
        [(-31.47, -14.81, -0.32), (-31.47, -14.81, -1.56), (-31.47, 19.366, -1.56), (-31.47, 19.366, -0.21)],
        0.192,
    )
    service(
        [
            (-23.35, -14.81, -0.32),
            (-23.35, -14.81, -1.56),
            (-21.9, -14.81, -1.56),
            (-21.9, west1.front + 2.595, -1.56),
            (west1.side, west1.front + 2.595, -1.56),
            (west1.side, west1.front + 2.595, -0.302),
        ],
        0.244,
    )
    service([(-22.457, -9.065, -0.19), (-22.457, -9.065, -1.56), (-21.9, -9.065, -1.56)], 0.146)
    service(
        [
            (west1.x, west1.rear + 1.62, -0.26),
            (west1.x, west1.rear + 1.62, -1.78),
            (west1.x, 11.89, -1.78),
            (-25.49, 11.89, -1.78),
            (-25.49, 19.366, -1.78),
            (-25.49, 19.366, -0.21),
        ],
        0.211,
    )
    service(
        [
            (west1.side, west1.rear - 2.595, -0.313),
            (west1.side, west1.rear - 2.595, -1.07),
            (-24.18, west1.rear - 2.595, -1.07),
            (-24.18, 8.989, -1.07),
            (-31.47, 8.989, -1.07),
            (-31.47, 8.989, -1.56),
        ],
        0.129,
    )
    for x, target, dy in zip(west_feeds, (-30.7, -28.27, -25.96), (15.36, 14.57, 15.36)):
        if x == target:
            service([(x, 9.64, -0.25), (x, 9.64, -1.17), (x, dy, -1.17), (x, dy, -0.197)], 0.143)
            continue
        # Parallel mains with a small transverse shift at the rear.
        z = -1.32 if target == -28.27 else -1.17
        service(
            [
                (x, 9.64, -0.25),
                (x, 9.64, z),
                (x, 12.136, z),
                (target, 12.136, z),
                (target, dy, z),
                (target, dy, -0.197),
            ],
            0.149,
        )
    group("East_Line", "outlet")
    service(
        [
            (east1.x, east1.rear + 1.62, -0.26),
            (east1.x, east1.rear + 1.62, -1.33),
            (east1.x, 19.366, -1.33),
            (east1.x, 19.366, -0.205),
        ],
        0.208,
    )
    service(
        [
            (east2.x, east2.rear + 1.62, -0.218),
            (east2.x, east2.rear + 1.62, -1.98),
            (east2.x, 13.026, -1.98),
            (-9.35, 13.026, -1.98),
            (-9.35, 15.36, -1.98),
            (-8.16, 15.36, -1.98),
            (-8.16, 15.36, -0.208),
        ],
        0.206,
    )
    service(
        [
            (east1.side, east1.front + 2.595, -0.31),
            (east1.side, east1.front + 2.595, -1.24),
            (-8.2, east1.front + 2.595, -1.24),
            (-8.2, -14.943, -1.24),
            (-5.11, -14.943, -1.24),
            (-5.11, -14.943, -0.269),
        ],
        0.156,
    )
    service(
        [
            (east2.side, east2.front + 2.595, -0.313),
            (east2.side, east2.front + 2.595, -1.756),
            (-6.65, east2.front + 2.595, -1.756),
            (-6.65, -14.943, -1.756),
            (3.05, -14.943, -1.756),
            (3.05, -14.943, -0.27),
        ],
        0.17,
    )
    service(
        [
            (east1.side, east1.rear - 2.595, -0.26),
            (east1.side, east1.rear - 2.595, -1.39),
            (east1.side, 5.05, -1.39),
            (east2.side, 5.05, -1.39),
            (east2.side, east2.rear - 2.595, -1.39),
            (east2.side, east2.rear - 2.595, -0.3),
        ],
        0.151,
    )
    service(
        [
            (-16.202, 20.587, -0.2),
            (-16.202, 20.587, -2.36),
            (-6.35, 20.587, -2.36),
            (-6.35, -13.06, -2.36),
            (-2.65, -13.06, -2.36),
            (-2.65, -14.943, -2.36),
            (-2.65, -14.943, -1.756),
        ],
        0.202,
    )
    service(
        [
            (-18.14, 14.243, -0.19),
            (-18.14, 14.243, -0.947),
            (-18.14, 6.672, -0.947),
            (3.98, 6.672, -0.947),
            (3.98, -5.392, -0.947),
            (3.412, -5.392, -0.947),
            (3.412, -5.392, -0.252),
        ],
        0.104,
    )
    service(
        [
            (-4.67, 19.366, -0.211),
            (-4.67, 19.366, -1.351),
            (-4.67, 15.36, -1.351),
            (-5.13, 15.36, -1.351),
            (-5.13, 15.36, -0.181),
        ],
        0.13,
    )
    group("Twin_Returns", "services")
    for i, unit in enumerate((east1, east2)):
        drain_x, d = unit.drain
        z = -0.98 - 0.155 * i
        endx = 4.71 + 0.41 * i
        y = -9.16 + 0.49 * i
        service(
            [
                (drain_x, d, -0.072),
                (drain_x, d, z),
                (drain_x, y, z),
                (endx, y, z),
                (endx, -3.91, z),
                (endx, -3.91, -0.106),
            ],
            0.058,
            redpipe,
        )
        for j, tx in enumerate((-4.83, -2.045, 0.74)):
            if j % 2 == i:
                service(
                    [
                        (tx - 0.41, -12.72 + 0.134 * j, -0.066),
                        (tx - 0.41, -12.72 + 0.134 * j, z),
                        (tx - 0.41, y, z),
                    ],
                    0.058,
                    redpipe,
                )
    for x, dx in [(-4.45, -11.19), (-1.47, -1.47), (1.51, 1.51)]:
        level = -1.84 if x == -4.45 else -0.759
        if x == -4.45:
            service(
                [
                    (x, 9.64, -0.215),
                    (x, 9.64, level),
                    (x, 11.26, level),
                    (dx, 11.26, level),
                    (dx, 15.36, level),
                    (dx, 15.36, -0.207),
                ],
                0.117,
                gold,
            )
        else:
            service(
                [(x, 9.64, -0.22), (x, 9.64, level), (x, 14.57, level), (x, 14.57, -0.213)], 0.11, redpipe
            )
    service([(-1.47, 12.55, -0.759), (1.51, 12.55, -0.759)], 0.107, redpipe)
    for a, b in ((-28.27, -26.384), (-1.47, 1.51)):
        end = a + 0.894
        if a < -20:
            service(
                [
                    (end, 19.704, -0.22),
                    (end, 19.704, -0.86),
                    (end, 20.51, -0.86),
                    (-25.49, 20.51, -0.86),
                    (-25.49, 19.366, -0.86),
                ],
                0.092,
                primer,
            )
            continue
        service(
            [
                (end, 19.704, -0.22),
                (end, 19.704, -0.86),
                (end, 20.51, -0.86),
                (b + 0.894, 20.51, -0.86),
                (b + 0.894, 19.704, -0.86),
                (b + 0.894, 19.704, -0.215),
            ],
            0.092,
            primer,
        )
    service(
        [
            (-31.73, 8.52, -0.58),
            (-31.73, -12.883, -0.58),
            (west1.drain[0], -12.883, -0.58),
            (*west1.drain, -0.58),
            (*west1.drain, -0.077),
        ],
        0.063,
        redpipe,
    )
    drain_y = west_intake["vesselY"] - 0.85
    for x in west_intake["lines"]:
        service(
            [(x + 0.619, drain_y, -0.117), (x + 0.619, drain_y, -0.58), (x + 0.619, -12.883, -0.58)],
            0.058,
            redpipe,
        )
    service([(-31.73, 8.52, -0.58), (-31.73, 8.52, -0.245)], 0.063, redpipe)
    service(
        [
            (-31.73, 6.525, -0.58),
            (-23.739, 6.525, -0.58),
            (-23.739, 18.87, -0.58),
            (-28.27, 18.87, -0.58),
            (-28.27, 14.57, -0.58),
            (-28.27, 14.57, -1.32),
        ],
        0.047,
        primer,
    )
    # Both runs outside the south fence are visible at the low inspection angle.
    # Stop at the model boundary since the footage does not establish off-site routes.
    group("South_Perimeter", "services")
    for i, (y, z) in enumerate([(-16.96, -1.46), (-17.86, -1.77)]):
        service([(-34.15, y, z), (6.31, y, z)], 0.214 if not i else 0.182)
        for x in (-34.15, 6.31):
            flange(Vector((x, y, z)), X, 0.201, mains, 8)
    service([(-31.47, -14.81, -1.56), (-31.47, -16.96, -1.56)], 0.139)
    service([(-2.65, -14.943, -1.756), (-2.65, -17.86, -1.756)], 0.139)


def ramp(t):
    t = max(0, min(1, t))
    return t * t * (3 - 2 * t)


def land_z(x, y):
    # A flat valley floor, rising well beyond the two ponds.
    d = math.hypot(x * 0.87, (y - 21) * 0.91)
    ridge = (
        20.5
        + 7.3 * sin(0.045 * x + 0.032 * y)
        + 7.2 * cos(0.029 * x - 0.042 * y)
        + 4 * sin(0.071 * y + 0.017 * x)
    )
    detail = (
        2.38 * cos(0.104 * x + 0.11 * y) + 1.97 * sin(0.13 * y - 0.017 * x) + 0.91 * sin(0.247 * y - 0.18 * x)
    )
    # Keep the skyline below the two foreground arches in the low west views.
    return (
        -0.149
        + ramp((d - 91) / 51) * (0.566 * ridge + detail * 0.62)
        + ramp((d - 136) / 55) * (7.13 + detail * 0.52)
    )


def landscape():
    group("Valley", "green")
    steps = 119
    corners = []
    faces = []
    for i in range(steps + 1):
        y = (i - steps * 0.5) * 4.5 + 18
        for j in range(steps + 1):
            x = (j - steps * 0.5) * 4.5
            k = len(corners)
            corners.append((x, y, land_z(x, y)))
            if i < steps and j < steps:
                faces.append((k, k + 1, k + 2 + steps, k + 1 + steps))
    # Closed underside. Vertical seams are hidden far beyond all saved shots.
    side = steps + 1
    edge = (
        list(range(steps))
        + [steps + j * side for j in range(steps)]
        + [side * side - 1 - j for j in range(steps)]
        + [(steps - j) * side for j in range(steps)]
    )
    base = len(corners)
    for k in edge:
        corners.append((*corners[k][:2], -6.2))
    for i, k in enumerate(edge):
        j = (i + 1) % len(edge)
        faces.append((edge[j], k, i + base, j + base))
    corners.append((0, 0, -6.2))
    for j, k in enumerate(edge):
        faces.append((len(corners) - 1, base + (j + 1) % len(edge), base + j))
    G.put(corners, faces, grass, True)
    group("Irrigation_Basins", "green")
    # Trapezoidal dual reservoirs, concrete embankments and a narrow causeway.
    for polygon in [
        [(-40, 39.3), (-6.3, 43.6), (-6.27, 71.43), (-38.8, 64.54)],
        [(-6.3, 43.6), (31.65, 47.73), (15.26, 83.06), (-6.27, 71.43)],
        [(-77, 58.2), (-64, 53.5), (-63.6, 73.86), (-76.78, 76.9)],
    ]:
        prism(polygon, -0.24, 0.067, pond)
        mid = Vector([sum(p[i] for p in polygon) * 0.25 for i in (0, 1)])

        def inset(m, mid=mid, polygon=polygon):
            return [(x + (mid.x - x) * m, y + (mid.y - y) * m) for x, y in polygon]

        a = inset(-0.019)
        b = inset(0.082)
        for i in range(4):
            j = (i + 1) % 4
            low = [a[i], a[j], b[j], b[i]]
            top = [a[i], a[j], b[j], b[i]]
            pts = [(x, y, -0.18) for x, y in low] + [
                (x, y, z) for (x, y), z in zip(top, (0.98, 0.98, 0.033, 0.033))
            ]
            G.put(
                pts,
                [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)],
                slab,
            )
        strip(polygon + polygon[:1], 0.576, 1.023, conc, 1.21)
        strip(polygon + polygon[:1], 0.441, 1.031, steel, 0.05)
    group("RoadNetwork", "green")

    def asphalt(xy, width):
        strip(xy, width, -0.013, road, 0.29)
        for x, y in xy[1:-1]:
            cyl((x, y, -0.126), Z, width * 0.5, 0.222, road, 26)
        for (x, y), (u, v) in pairwise(xy):
            n = Vector((y - v, u - x)).normalized()
            for sign in [-1, 1]:
                dx, dy = n * (width * 0.5 - 0.176) * sign
                strip([(x + dx, y + dy), (u + dx, v + dy)], 0.074, 0.0002, chalk, 0.015)

    asphalt(
        [
            (-66, 34.3),
            (-42, 35.2),
            (-29, 36.65),
            (7, 40.457),
            (35, 43.095),
            (45, 38.3),
            (51, 23.4),
            (51, -43),
            (28, -52),
            (-24, -52),
            (-66, -39),
            (-66, 34.3),
        ],
        3.41,
    )
    asphalt([(34.22, -7.026), (51, -7.026)], 4.72)
    asphalt([(-54.11, 21), (-54.11, 34.64)], 2.597)
    asphalt([(-55.24, 35.61), (-47.82, 69.51), (-40.18, 72.56), (-6.44, 78.8), (-4.31, 83.9)], 2.92)
    asphalt([(33.74, 43.447), (42.634, 48.784), (47.5, 55.31), (56.1, 55.31), (56.1, 56.92)], 2.47)
    for x in (-46, -33.7, -21.4, -9.1, 3.2, 15.5, 27.8):
        strip([(x, 23.56), (x, 34.225 + 0.089 * (x + 46))], 0.34, -0.091, grassbed, 0.067)
    strip([(-46, 23.56), (27.8, 23.56)], 0.32, -0.091, grassbed, 0.067)
    group("BeyondSite", "green")
    # Field strips, narrow berms and uneven plots west of the basins.
    for i in range(6):
        x = -63.41 + i * 3.38
        a = [(x, 37.227), (x + 3.18, 37.227), (x + 5.826, 51.115), (x + 2.646, 51.115)]
        prism(a, -0.231, -0.071, grassbed if i % 3 == 1 else grass)
        strip([a[0], a[-1]], 0.13, -0.041, grassbed, 0.117)
    strip([(-83.793, 50.75), (-68.729, 51.32), (-44.12, 51.51), (-40.81, 52.66)], 1.22, -0.061, road, 0.232)
    strip(
        [(-75.66, 49.98), (-68.729, 50.61), (-44.12, 50.8), (-40.81, 51.95)], 0.334, -0.062, grassbed, 0.173
    )
    for i in range(4):
        x = -117.5 + i * 8.32
        a = [(x, 39), (x + 8.16, 39.05), (x + 25, 92.22), (x + 16.84, 92.22)]
        prism(a, -0.25, -0.083, grass)
        strip([a[0], a[3]], 0.341, -0.066, grassbed, 0.196)
    asphalt(
        [
            (-53.91, 34.7),
            (-68.888, 43.934),
            (-81.02, 53.779),
            (-96.71, 83.116),
            (-74.29, 88.26),
            (-54.11, 88.16),
            (-47.82, 69.51),
        ],
        2.195,
    )
    # Low buildings look across the ponds.
    for j, (x, y, w, l, h) in enumerate(
        [
            (5.25, 88.22, 21.1, 9.79, 4.64),
            (-16.57, 86.83, 10.81, 13.83, 3.375),
            (-47.64, 81.29, 9.86, 4.43, 2.98),
            (-57.89, 83.8, 6.76, 5.97, 2.612),
            (63.27, 59.16, 15.79, 7.66, 3.22),
            (54.22, 13.14, 9.53, 8.48, 3.13),
            (62.32, -18.99, 8.812, 5.96, 3.753),
            (-72.63, -18.23, 15, 7.65, 5.09),
            (-6.88, 84.27, 3.91, 6.807, 2.026),
            (-52.51, 94.16, 11.883, 5.26, 2.283),
        ]
    ):
        a, b = x - w * 0.5, x + w * 0.5
        r, t = y - l * 0.5, y + l * 0.5
        pad(a, b, r, t, h, h + 0.18, veneer)
        pad(a - 0.42, b + 0.42, r - 0.34, t + 0.34, h + 0.27, 0.303, roof if j != 1 else white)
        count = 3 if j == 0 else int(w / 3)
        for k in range(count):
            px = a + (k + 0.5) * w / count
            for sy in (r, t):
                box((px, sy, 0.52 * h), (3.3 if j == 0 else 1.849, 0.104, 0.46 * h), night)
                box((px, sy, 0.53 * h), (3.33 if j == 0 else 1.89, 0.129, 0.068), slab)
                box((px, sy, 0.52 * h), (0.078, 0.142, 0.46 * h), silver)
        for px in (a, b):
            for dy in (-1.43, 1.43):
                box((px, y + dy, 0.53 * h), (0.13, 1.86, 0.54 * h), glass)
    group("Remote_Tower", "tower")
    x, y = -53.87, 18.426
    pad(x - 4.5, x + 4.5, y - 3.95, y + 3.95, 0.066, 0.266, conc)
    for q in (-1, 1):
        box((x + q * 4.425, y, 0.53), (0.161, 7.95, 1.1), plaster)
        box((x, y + q * 3.916, 0.53), (8.875, 0.161, 1.1), plaster)
    cyl((x, y, 5.708), Z, 0.18, 11.42, redpipe, 14)
    cyl((x, y, 6.569), Z, 0.134, 13.08, red, 14)
    cyl((x, y, 13.3), Z, 0.285, 0.494, oc, 14)
    for i in range(4):
        a = i * pi / 2 + pi / 4
        p = Vector((x + 2.59 * cos(a), y + 2.59 * sin(a), 0.096))
        rod(p, (x + 0.33 * cos(a), y + 0.33 * sin(a), 10.25), 0.031, steel, 6)
        rod(
            (x + 0.716 * cos(a), y + 0.716 * sin(a), 0.11),
            (x + 0.23 * cos(a), y + 0.23 * sin(a), 9.4),
            0.048,
            steel,
            6,
        )
    for i in range(7):
        z = 1.21 + i * 1.17
        cyl((x, y, z), Z, 0.62 - 0.033 * i, 0.068, steel, 14)


def make_reference():
    # Height reference kept out of all render and export collections.
    group("Scale_1m80", "Reference")
    cyl((0, 0, 1.707 / S), Z, 0.085 / S, 0.186 / S, steel, 12)
    lathe((0, 0, 0), Z, [(0.87 / S, 0.125 / S), (1.52 / S, 0.193 / S), (1.62 / S, 0.08 / S)], oc)
    for d in (-1, 1):
        rod((d * 0.097 / S, 0, 0.016 / S), (d * 0.097 / S, 0, 0.914 / S), 0.078 / S, steel, 9)
        rod((d * 0.176 / S, 0, 1.478 / S), (d * 0.317 / S, 0, 0.922 / S), 0.056 / S, steel, 9)
    cols["Reference"].hide_render = True
    cols["Reference"].hide_viewport = True


def assemble():
    import grounds

    civil()
    buildings()
    regulators()
    counter_bank("east", LAYOUT["eastLines"], -5.4, 1.47, 8.55)
    counter_bank("west", LAYOUT["westLines"], -8.03, LAYOUT["parts"]["westBank"][1][1], 8.55)
    filters()
    rear_court()
    buried()
    landscape()
    make_reference()
    letters()
    scratch = grounds.ground_maps(ROOT, road, gravel, grass, grassbed, paving, veneer, pond)
    for b in groups.values():
        ob = b.finish()
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        assert all(v.link_edges for v in bm.verts), b.name
        assert all(e.is_manifold and e.is_contiguous for e in bm.edges), b.name
        assert all(f.calc_area() > 1e-9 for f in bm.faces), b.name
        assert bm.calc_volume(signed=True) > 0, b.name
        bm.free()
        assert list(ob.scale) == [1, 1, 1] and ob.data.uv_layers.active
    grounds.plants(ROOT, cols["canopy"], land_z, S, scratch)
    bpy.context.view_layer.update()
    return scratch


def export():
    counts = {}
    for key in LAYOUT["parts"]:
        objs = list(cols[key].objects)
        assert objs
        meshes = {o.data for o in objs}
        for me in meshes:
            me.calc_loop_triangles()
            assert len(me.vertices) and len(me.loop_triangles) and all(m for m in me.materials)
        counts[key] = [
            len(objs),
            sum(len(m.loop_triangles) for m in meshes),
            sum(len(o.data.loop_triangles) for o in objs),
        ]
        print("CHECK", key, counts[key])
    total = sum(v[1] for v in counts.values())
    assert total < 650000, total
    assert sum(v[2] for v in counts.values()) < 2800000
    for key, (name, pivot) in LAYOUT["parts"].items():
        bpy.ops.object.select_all(action="DESELECT")
        anchor = S * Vector(pivot)
        objs = list(cols[key].objects)
        for obj in objs:
            obj.location -= anchor
            obj.select_set(True)
        bpy.context.view_layer.objects.active = objs[0]
        bpy.context.view_layer.update()
        path = OUTPUT / LAYOUT.get("partFiles", {}).get(key, key + ".glb")
        try:
            status = bpy.ops.export_scene.gltf(
                filepath=str(path),
                export_format="GLB",
                use_selection=True,
                export_texcoords=True,
                export_normals=True,
                export_yup=True,
                export_materials="EXPORT",
                export_animations=False,
                export_extras=False,
                export_cameras=False,
                export_lights=False,
            )
            assert "FINISHED" in status
        finally:
            for obj in objs:
                obj.location += anchor
        counts[key].append(path.stat().st_size)
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = None
    (DOCS / "meshes.json").write_text(json.dumps(counts, indent=2))


def save():
    for name in ("buried", "outlet", "services"):
        cols[name].hide_render = True
        cols[name].hide_viewport = True
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == "VIEW_3D":
                space = area.spaces.active
                space.region_3d.view_distance = 76
                space.region_3d.view_perspective = "CAMERA"
                space.overlay.show_overlays = False
                space.shading.color_type = "MATERIAL"
                space.clip_end = 1200
    scene.render.filepath = "//renders/"
    scene.camera = cams["home"]
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=str(DOCS / "Qinglan-V2.blend"), compress=True)


if __name__ == "__main__" and not BLOCK:
    scratch = assemble()
    export()
    save()
    if os.environ.get("PASSES"):
        shots(os.environ["PASSES"].split(","))
    shutil.rmtree(scratch)
