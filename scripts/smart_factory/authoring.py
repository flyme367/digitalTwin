"""Build a self-contained Blender working file alongside the web scene."""

import os

import bpy
import numpy as np
from mathutils import Vector


class BakeParts:
    """Keep individual building origins and the UVs of their shared atlas.

    The exporter and Cycles work with a joined batch. Record a corner ID before
    joining so that even UV seams and reordered faces can be mapped back to the
    individual editable objects in the .blend.
    """

    def __init__(self, collection):
        self.collection = collection
        self.parts = [obj for obj in collection.objects if obj.type == "MESH"]
        self.count = 0
        for part in self.parts:
            batch = part.copy()
            batch.data = part.data.copy()
            ids = batch.data.attributes.new("source_corner", "INT", "CORNER")
            end = self.count + len(batch.data.loops)
            ids.data.foreach_set("value", np.arange(self.count, end, dtype=np.int32))
            self.count = end
            collection.objects.link(batch)
            collection.objects.unlink(part)

    def remember(self, joined):
        self.joined = joined
        mesh = joined.data
        self.materials = list(mesh.materials)
        ids = mesh.attributes["source_corner"]
        indices = np.empty(len(mesh.loops), np.int32)
        ids.data.foreach_get("value", indices)
        mesh.attributes.remove(ids)
        if not np.array_equal(np.sort(indices), np.arange(self.count)):
            raise RuntimeError(f"Cannot restore the parts of {joined.name}")
        packed = np.empty((self.count, 2), np.float32)
        mesh.uv_layers["UVMap_Bake"].data.foreach_get("uv", packed.ravel())
        self.uv = np.empty_like(packed)
        self.uv[indices] = packed

    def restore(self):
        baked = dict(zip(self.materials, self.joined.data.materials, strict=True))
        start = 0
        for part in self.parts:
            mesh = part.data
            end = start + len(mesh.loops)
            atlas = mesh.uv_layers.get("UVMap_Bake") or mesh.uv_layers.new(name="UVMap_Bake")
            atlas.data.foreach_set("uv", self.uv[start:end].ravel())
            mesh.uv_layers["UVMap"].active = True
            mesh.uv_layers["UVMap"].active_render = True
            for index, mat in enumerate(mesh.materials):
                mesh.materials[index] = baked[mat]
            self.collection.objects.link(part)
            start = end
        bpy.data.objects.remove(self.joined, do_unlink=True)


def export_meshes(path, batches=()):
    """Join repeated opaque trim only for the browser, retaining editable sources."""
    bpy.ops.object.select_all(action="DESELECT")
    visible = {obj for obj in bpy.context.scene.objects if obj.type == "MESH"}
    copies = []
    for collection in batches:
        groups = {}
        for obj in collection.objects:
            if obj.type != "MESH" or len(obj.data.materials) != 1:
                continue
            mat = obj.data.materials[0]
            if mat.surface_render_method == "BLENDED":
                continue
            groups.setdefault(mat.name, []).append(obj)
        for key, group in groups.items():
            if len(group) < 6:
                continue
            bpy.ops.object.select_all(action="DESELECT")
            for obj in group:
                obj.select_set(True)
            bpy.context.view_layer.objects.active = group[0]
            bpy.ops.object.duplicate(linked=False)
            bpy.ops.object.join()
            batch = bpy.context.view_layer.objects.active
            batch.name = f"trim_{key}"
            copies.append(batch)
            visible.difference_update(group)
            visible.add(batch)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in visible:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=True,
        export_yup=True, export_texcoords=True, export_normals=True,
        export_materials="EXPORT", export_image_format="AUTO",
    )
    for obj in copies:
        bpy.data.objects.remove(obj, do_unlink=True)
    print(f"  [export] {os.path.basename(path)} ({os.path.getsize(path) // 1024} KB)", flush=True)


def place_asset(path, position, scale=1.0, yaw=0.0):
    """Reassemble separate runtime pieces only after exporting the base GLB."""
    name = os.path.basename(path).removesuffix(".glb")
    group = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(group)
    parent = bpy.data.objects.new(name, None)
    group.objects.link(parent)
    parent.location = Vector(position)
    parent.scale = (scale,) * 3
    parent.rotation_euler.z = yaw
    prior = set(bpy.context.scene.objects)
    bpy.ops.import_scene.gltf(filepath=path, import_pack_images=True)
    for obj in set(bpy.context.scene.objects) - prior:
        if obj.parent is None:
            obj.parent = parent
        for collection in list(obj.users_collection):
            collection.objects.unlink(obj)
        group.objects.link(obj)
    return parent


def save_scene(path, camera, frame=0):
    """Open in camera view, with the lighting and packed textures available offline."""
    scene = bpy.context.scene
    scene.camera = camera
    scene.frame_set(frame)
    scene.render.resolution_x = 1920
    scene.render.resolution_y = 1080
    scene.render.resolution_percentage = 100
    scene.render.filepath = "//renders/"
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = camera
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type != "VIEW_3D":
                continue
            space = area.spaces.active
            space.clip_end = 1500.0
            space.camera = camera
            space.region_3d.view_perspective = "CAMERA"
            space.region_3d.view_camera_zoom = 8.0
            space.overlay.show_overlays = False
            space.shading.type = "MATERIAL"
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=path, compress=True)
    print(f"  [blend] {os.path.basename(path)} ({os.path.getsize(path) // 1024} KB)", flush=True)
