"""Blender-side authoring and render pass, invoked by render.py."""
import math
from pathlib import Path
import sys

import bpy
from mathutils import Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import cast_a
import cast_b
import studio
import plush

name, frames, scenes, yaw, pitch, samples, *states = sys.argv[sys.argv.index("--") + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
(cast_a if name in {"lavender", "coral", "ivory", "tomato", "onyx", "aviator", "mint"} else cast_b).build(name)
plush.apply()
studio.rig()


def aim(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


target = Vector((0, 0, 1.08))
a, b = math.radians(float(yaw)), math.radians(float(pitch))
bpy.ops.object.camera_add(location=target + 8 * Vector((math.sin(a)*math.cos(b), -math.cos(a)*math.cos(b), math.sin(b))))
camera = bpy.context.object
camera.name = "Portrait camera"
camera.data.type = "ORTHO"
camera.data.ortho_scale = 2.68
aim(camera, target)
scene.camera = camera


def softbox(name, location, power, size, color):
    bpy.ops.object.light_add(type="AREA", location=location)
    light = bpy.context.object
    light.name = name
    light.data.energy = power
    light.data.shape = "DISK"
    light.data.size = size
    light.data.color = color
    aim(light, target)


softbox("Window", (-3, -4.2, 5.6), 330, 4, (1, .92, .82))
softbox("Bounce", (3.5, -3, 2.7), 180, 3.5, (.78, .87, 1))
softbox("Rim", (1, 3, 4.8), 320, 3, (1, .91, .81))
scene.world = bpy.data.worlds.new("Soft ambient")
scene.world.use_nodes = True
scene.world.node_tree.nodes["Background"].inputs[0].default_value = (.52, .55, .62, 1)
scene.world.node_tree.nodes["Background"].inputs[1].default_value = .42
scene.render.engine = "CYCLES"
scene.cycles.samples = int(samples)
scene.cycles.max_bounces = 3
scene.cycles.use_denoising = True
scene.render.use_persistent_data = True
scene.render.film_transparent = True
scene.render.resolution_percentage = 100
scene.render.resolution_x = scene.render.resolution_y = 160
scene.render.image_settings.color_mode = "RGBA"
scene.view_settings.view_transform = "Khronos PBR Neutral"
bpy.context.preferences.filepaths.save_version = 0
for state in states:
    studio.animate(state)
    for i in range(1 if state == "offline" else 24):
        scene.frame_set(1 + i)
        scene.render.filepath = str(Path(frames) / f"{state}-{i}.png")
        bpy.ops.render.render(write_still=True)

# Keep an editable scene and the pose library together. Run the embedded text
# after changing STATE to regenerate keyframes for another performance.
studio.animate("running")
scene.frame_set(7)
scene.render.resolution_x = scene.render.resolution_y = 640
scene.render.filepath = "//preview.png"
for area in bpy.context.screen.areas:
    if area.type == "VIEW_3D":
        area.spaces.active.region_3d.view_perspective = "CAMERA"
        area.spaces.active.overlay.show_overlays = False
        area.spaces.active.shading.color_type = "MATERIAL"
source = Path(studio.__file__).read_text()
text = bpy.data.texts.new("Choose performance.py")
text.write(source + '\n\nSTATE = "running"\nanimate(STATE)\nbpy.context.scene.frame_set(1)\n')
bpy.ops.wm.save_as_mainfile(filepath=str(Path(scenes) / f"{name}.blend"), compress=True)
