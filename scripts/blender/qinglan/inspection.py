"""Render the virtual inspection camera from the finished model in Blender."""

import math
import os
from pathlib import Path

import bpy
from mathutils import Vector

source = Path(__file__).resolve().parent
repo = source.parents[2]
root = Path(os.environ.get("DOCS", repo / "test-results" / "qinglan-v2"))
kit = Path(os.environ.get("OUTPUT", repo / "backend\u200c" / "kits" / "gas-station-demo" / "v2"))
if not bpy.app.background:
    raise RuntimeError("Use a separate background process.")
test = Path(os.environ.get("TMPCHK", root)) / "camera"
test.mkdir(exist_ok=True, parents=True)
scene = bpy.context.scene
mode = os.environ.get("SHOT", "proof")
preview = mode == "proof"
cameras = bpy.data.collections["COL_Cameras"]
for old in ["CAM_01_NE", "EMPTY_CamTarget_01"]:
    if old in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects[old], do_unlink=True)
data = bpy.data.cameras.new("NE_24mm")
data.lens = 24
cam = bpy.data.objects.new("CAM_01_NE", data)
cameras.objects.link(cam)
cam.location = bpy.data.objects["CAM_cam01"].location.copy()
data.clip_start = 0.18
target = bpy.data.objects.new("EMPTY_CamTarget_01", None)
target.empty_display_type = "PLAIN_AXES"
target.empty_display_size = 0.23
cameras.objects.link(target)
con = cam.constraints.new("TRACK_TO")
con.target = target
con.track_axis = "TRACK_NEGATIVE_Z"
con.up_axis = "UP_Y"
scene.camera = cam
# Six seconds per sweep. The loop never holds a duplicate of either endpoint.
fps = 20
half = 6 * fps
scene.render.fps = fps
scene.frame_start = 1
scene.frame_end = half * 2


def aim(u):
    a = math.radians(199 + 43 * u)
    elev = math.radians(-10 - 6 * u)
    return Vector(cam.location) + Vector((math.cos(a) * 12, math.sin(a) * 12, 12 * math.tan(elev)))


for f, u in [(1, 0), (half + 1, 1), (2 * half + 1, 0)]:
    target.location = aim(u)
    target.keyframe_insert(data_path="location", frame=f)
target.animation_data.action.name = "AN_CAM01_Patrol"
scene.frame_set(1)
orig = cam.matrix_world.copy()
scene.frame_set(2 * half + 1)
assert (cam.matrix_world.to_quaternion().rotation_difference(orig.to_quaternion()).angle) < 1e-5
scene.render.resolution_x, scene.render.resolution_y = 1280, 720
scene.render.resolution_percentage = 100
scene.render.use_persistent_data = True
scene.render.engine = "BLENDER_EEVEE"
scene.eevee.taa_render_samples = 12
scene.render.threads_mode = "FIXED"
scene.render.threads = 5
scene.view_settings.view_transform = "AgX"
scene.view_settings.look = "AgX - Medium High Contrast"
scene.view_settings.exposure = 0.15
if mode in ("rig", "movie"):
    bpy.context.preferences.filepaths.save_version = 0
    scene.frame_set(1)
    scene.camera = bpy.data.objects["CAM_home"]
    scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
    scene.render.filepath = "//renders/"
    scene.render.threads_mode = "AUTO"
    scene.render.use_persistent_data = False
    bpy.ops.wm.save_as_mainfile(filepath=str(root / "Qinglan-V2.blend"), compress=True)
    scene.camera = cam
    scene.render.resolution_x, scene.render.resolution_y = 1280, 720
    scene.render.threads_mode = "FIXED"
    scene.render.use_persistent_data = True
if mode == "rig":
    print("Saved all camera presets and the editable inspection rig.")
elif preview:
    for f in [1, half // 2 + 1, half + 1]:
        scene.frame_set(f)
        scene.render.filepath = str(test / f"new-{f:03d}.png")
        bpy.ops.render.render(write_still=True)
else:
    scene.frame_set(1)
    # Render only one sweep. Play the identical return path in reverse, skipping
    # duplicate endpoints so the motion and speed stay continuous at loop time.
    frames = test / "sweep"
    frames.mkdir(exist_ok=True, parents=True)
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.image_settings.compression = 16
    scene.render.filepath = str(frames / "sweep-####")
    if mode != "encode":
        scene.frame_end = half + 1
        scene.render.use_overwrite = True
        bpy.ops.render.render(animation=True)
    files = [f"sweep-{i:04d}.png" for i in (list(range(1, half + 2)) + list(range(half, 1, -1)))]
    assert len(files) == 2 * half and all((frames / f).is_file() for f in files)
    # Use the sequencer only to combine original frames and encode VP9.
    edit = bpy.data.scenes.new("CAM01_encode")
    bpy.context.window.scene = edit
    edit.frame_start = 1
    edit.frame_end = 2 * half
    edit.render.fps = fps
    edit.render.resolution_x = 1280
    edit.render.resolution_y = 720
    edit.render.resolution_percentage = 100
    edit.view_settings.view_transform = "Standard"
    editor = edit.sequence_editor_create()
    strip = editor.strips.new_image("CAM01", str(frames / files[0]), 1, 1)
    for item in files[1:]:
        strip.elements.append(item)
    strip.frame_final_duration = len(files)
    edit.render.image_settings.media_type = "VIDEO"
    edit.render.image_settings.file_format = "FFMPEG"
    edit.render.ffmpeg.format = "WEBM"
    edit.render.ffmpeg.codec = "WEBM"
    edit.render.ffmpeg.constant_rate_factor = "HIGH"
    edit.render.ffmpeg.audio_codec = "NONE"
    edit.render.filepath = str(test / "inspection.webm")
    bpy.ops.render.render(animation=True, scene=edit.name)
    import shutil

    movie = max(test.glob("inspection*.webm"), key=lambda f: f.stat().st_mtime)
    assert movie.stat().st_size > 50000
    shutil.copyfile(movie, kit / "inspection.webm")
    print("Saved", str(kit / "inspection.webm"), movie.stat().st_size)
