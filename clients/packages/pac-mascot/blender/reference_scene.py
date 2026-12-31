"""Add a self-contained, animated frontal artwork scene to an editable cast model.

blender -b volume.blend --python-exit-code 1 -P reference_scene.py -- ACTOR ART_ROOT OUTPUT.blend
"""
import math
from pathlib import Path
import sys
import types

import bpy
import numpy as np

PREFIX = "PAC.Art."
SCENE = "原画正面"
CLIPS = {
    "idle": 3.2, "thinking": 2.0, "running": .9, "computerRunning": .9,
    "controllingComputer": .9, "needYou": 1.65, "done": 1.8, "error": 1.2, "offline": 1.0,
}
WORKING = {"running", "computerRunning", "controllingComputer"}
SIGNALS = {"thinking", "needYou", "done", "error", "offline"}
RESOLUTION = 64
CONTROLS = ("breath", "blink", "typing", "gesture", "mouth", "accessories")
MOTION_MODULES = ("reference_accessories", "reference_motion")


def packed_texture(name, path):
    image = bpy.data.images.load(str(path), check_existing=False)
    image.name = PREFIX + name
    # Bypass both OCIO conversions so the printed sRGB byte values survive the
    # emission and PNG round trip. The paired output transform is Raw.
    image.colorspace_settings.name = "Non-Color"
    image.alpha_mode = "STRAIGHT"
    image.pack()
    return image


def image_material(name, path):
    image = packed_texture(name, path)
    material = bpy.data.materials.new(PREFIX + name)
    material.use_nodes = True
    material.surface_render_method = "BLENDED"
    tree = material.node_tree
    tree.nodes.clear()
    tex = tree.nodes.new("ShaderNodeTexImage")
    tex.image = image
    tex.interpolation = "Closest"
    tex.extension = "CLIP"
    tex.select = True
    tree.nodes.active = tex
    color_socket, alpha_socket = tex.outputs["Color"], tex.outputs["Alpha"]
    if name == "idle":
        closed = tree.nodes.new("ShaderNodeTexImage")
        closed.image = packed_texture("closed", path.with_name("closed.png"))
        closed.interpolation, closed.extension = tex.interpolation, tex.extension
        weight = tree.nodes.new("ShaderNodeValue")
        weight.name = "Lid closure"
        weight.outputs[0].default_value = 0.
        def mix_paint(channel):
            mix = tree.nodes.new("ShaderNodeMixRGB")
            tree.links.new(weight.outputs[0], mix.inputs[0])
            tree.links.new(tex.outputs[channel], mix.inputs[1])
            tree.links.new(closed.outputs[channel], mix.inputs[2])
            return mix.outputs[0]
        color_socket = mix_paint("Color")
        alpha_socket = mix_paint("Alpha")
    color = tree.nodes.new("ShaderNodeEmission")
    tree.links.new(color_socket, color.inputs["Color"])
    transparent = tree.nodes.new("ShaderNodeBsdfTransparent")
    mix = tree.nodes.new("ShaderNodeMixShader")
    tree.links.new(alpha_socket, mix.inputs[0])
    tree.links.new(transparent.outputs[0], mix.inputs[1])
    tree.links.new(color.outputs[0], mix.inputs[2])
    output = tree.nodes.new("ShaderNodeOutputMaterial")
    tree.links.new(mix.outputs[0], output.inputs["Surface"])
    return image, material


def relief(alpha):
    # Orthographic projection preserves the painted contour. Distance to the
    # actual alpha boundary gives the front surface depth without relighting it.
    occupied = alpha > .42
    distance = np.zeros(occupied.shape, dtype=np.float32)
    while np.any(occupied):
        distance += occupied
        interior = np.zeros_like(occupied)
        interior[1:-1, 1:-1] = (occupied[1:-1, 1:-1] & occupied[2:, 1:-1]
                                & occupied[:-2, 1:-1] & occupied[1:-1, 2:]
                                & occupied[1:-1, :-2])
        occupied = interior
    return .31 * np.sin(np.minimum(1., distance / (.26 * alpha.shape[0])) * math.pi/2)


def artwork(scene, name, path, facial):
    image, material = image_material(name, path)
    width, height = image.size[:]
    pixels = np.empty(width * height * 4, dtype=np.float32)
    image.pixels.foreach_get(pixels)
    alpha = pixels.reshape((height, width, 4))[::-1, :, 3]
    n = RESOLUTION if facial else 1
    sample_rows = np.rint(np.linspace(0, height-1, n+1)).astype(int)
    sample_cols = np.rint(np.linspace(0, width-1, n+1)).astype(int)
    depth = relief(alpha[np.ix_(sample_rows, sample_cols)]) if facial else np.full((2,2), .46)
    verts, uvs, faces = [], [], []
    vertex_ids = {}

    def vertex(row, col):
        key = row, col
        if key not in vertex_ids:
            u, v = col/n, row/n
            vertex_ids[key] = len(verts)
            verts.append((2*u-1, -depth[row,col], 1-2*v))
            uvs.append((u, 1-v))
        return vertex_ids[key]

    for row in range(n):
        for col in range(n):
            # Keep a one-cell border for the soft alpha fringe and linear texture filtering.
            if facial:
                x0, x1 = max(0, int((col-1)*width/n)), min(width, math.ceil((col+2)*width/n))
                y0, y1 = max(0, int((row-1)*height/n)), min(height, math.ceil((row+2)*height/n))
                if not np.any(alpha[y0:y1, x0:x1] > 0):
                    continue
            a,c,d,b = (vertex(r,col_index) for r,col_index in (
                (row,col), (row+1,col), (row+1,col+1), (row,col+1)))
            # Match the diagonal used by the Electron sprite baker even when a
            # brow or lid deforms this cell into a non-planar quadrilateral.
            faces.extend(((a,c,d), (a,d,b)))
    mesh = bpy.data.meshes.new(PREFIX + name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    uv = mesh.uv_layers.new(name="Source painting")
    for loop in mesh.loops:
        uv.uv[loop.index].vector = uvs[loop.vertex_index]
    mesh.materials.append(material)
    obj = bpy.data.objects.new(PREFIX + name, mesh)
    scene.collection.objects.link(obj)
    return obj


def visibility(obj, visible, frame):
    obj.hide_render = obj.hide_viewport = not visible
    for prop in ("hide_viewport", "hide_render"):
        obj.keyframe_insert(data_path=prop, frame=frame)
    obj.animation_data.action.name = PREFIX + "visibility." + obj.name


def bake(scene, motion):
    actor = scene["character"]
    figures = {key:bpy.data.objects[PREFIX + key] for key in ("idle", "running")}
    parameters = {key:float(scene[key]) for key in CONTROLS}
    tree = figures["idle"].data.materials[0].node_tree
    tree.animation_data_clear()
    eyelid = tree.nodes["Lid closure"].outputs[0]
    coords = {}
    for key, obj in figures.items():
        if obj.data.shape_keys:
            obj.shape_key_clear()
        basis = obj.shape_key_add(name="Painted rest")
        obj.data.shape_keys.use_relative = False
        coords[key] = [(p.co.x*.5+.5, .5-p.co.z*.5, p.co.y) for p in basis.data]
    frame = 1
    scene.timeline_markers.clear()
    for state, duration in CLIPS.items():
        start = frame
        length = round(duration * scene.render.fps)
        scene.timeline_markers.new(state, frame=start)
        active = "running" if state in WORKING else "idle"
        for key, obj in figures.items():
            visibility(obj, key == active, start)
        for signal in sorted(SIGNALS):
            visibility(bpy.data.objects[PREFIX+signal], signal == state, start)
        obj = figures[active]
        keys = obj.data.shape_keys
        samples = 1 if state == "offline" else 24
        for index in range(samples):
            sample_frame = start + length*index/samples
            eyelid.default_value = motion.lid_weight(state, index, parameters)
            eyelid.keyframe_insert(data_path="default_value", frame=sample_frame)
            shape = obj.shape_key_add(name=f"{state} {index+1:02}")
            p = []
            sample = motion.sampler(actor, state, index, parameters)
            for u,v,depth in coords[active]:
                x,y = sample(u, v)
                p.extend((2*x-1, depth, 1-2*y))
            shape.data.foreach_set("co", p)
            shape.interpolation = "KEY_LINEAR"
            keys.eval_time = shape.frame
            keys.keyframe_insert(data_path="eval_time", frame=sample_frame)
        # Hold the final sampled pose until the next clip starts (including when
        # the other texture is visible for several clips in between).
        keys.keyframe_insert(data_path="eval_time", frame=start+length-.001)
        eyelid.keyframe_insert(data_path="default_value", frame=start+length-.001)
        frame += length
    for datablock in (tree, *(obj.data.shape_keys for obj in figures.values())):
        anim = datablock.animation_data
        anim.action.name = PREFIX + "frames." + datablock.name
        for layer in anim.action.layers:
            for strip in layer.strips:
                for curve in strip.channelbag(anim.action_slot).fcurves:
                    for point in curve.keyframe_points:
                        point.interpolation = "LINEAR"
    scene.frame_start, scene.frame_end = 1, frame-1
    scene.frame_set(1)


def embedded_motion():
    # The editable .blend can be moved away from the checkout. Import its own
    # text blocks, then restore the interpreter used by the artist's other files.
    previous = {name:sys.modules.get(name) for name in MOTION_MODULES}
    try:
        for name in MOTION_MODULES:
            text = bpy.data.texts[PREFIX + name + ".py"]
            module = types.ModuleType(name)
            sys.modules[name] = module
            exec(compile(text.as_string(), text.name, "exec"), module.__dict__)
        return sys.modules["reference_motion"]
    finally:
        for name, module in previous.items():
            if module is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = module


def clear_previous():
    existing = bpy.data.scenes.get(SCENE)
    if not existing:
        return
    if not existing.get("PAC_reference"):
        raise ValueError("The destination contains a different scene named " + SCENE)
    volume = next(s for s in bpy.data.scenes if s != existing)
    bpy.context.window.scene = volume
    for obj in list(existing.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.scenes.remove(existing)
    for group in (bpy.data.meshes, bpy.data.cameras, bpy.data.materials, bpy.data.images,
                  bpy.data.actions, bpy.data.texts):
        for block in list(group):
            if block.name.startswith(PREFIX) and (not block.users or isinstance(block, bpy.types.Text)):
                group.remove(block)


def build(actor, art, output):
    clear_previous()
    scene = bpy.data.scenes.new(SCENE)
    scene["PAC_reference"] = True
    scene["character"] = actor
    for key in CONTROLS:
        scene[key] = 1.0
        scene.id_properties_ui(key).update(min=0.0, max=1.5)
    bpy.context.window.scene = scene
    scene.world = bpy.data.worlds.new(PREFIX + "transparent")
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 8
    scene.cycles.use_denoising = False
    scene.cycles.pixel_filter_type = "BOX"
    scene.render.film_transparent = True
    scene.render.resolution_percentage = 100
    scene.render.resolution_x = scene.render.resolution_y = 720
    scene.render.fps = 30
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.dither_intensity = 0
    scene.view_settings.view_transform = "Raw"
    camera_data = bpy.data.cameras.new(PREFIX + "Orthographic")
    camera_data.type, camera_data.ortho_scale = "ORTHO", 2
    camera = bpy.data.objects.new(camera_data.name, camera_data)
    scene.collection.objects.link(camera)
    camera.location = (0,-4,0)
    camera.rotation_euler = (math.pi/2,0,0)
    scene.camera = camera
    for name in ("idle","running"):
        artwork(scene, name, art/actor/(name+".png"), True)
    for signal in sorted(SIGNALS):
        artwork(scene, signal, art/"badges"/(signal+".png"), False)

    here = Path(__file__).resolve().parent
    for name in ("reference_scene", *MOTION_MODULES):
        text = bpy.data.texts.new(PREFIX + name + ".py")
        text.write((here/(name+".py")).read_text())
    bake(scene, embedded_motion())
    rebuild = bpy.data.texts.new(PREFIX + "Rebuild motion.py")
    rebuild.write('import bpy\n'
                  'rig = {"__name__": "PAC.Art.reference_scene"}\n'
                  'exec(bpy.data.texts["PAC.Art.reference_scene.py"].as_string(), rig)\n'
                  'rig["bake"](bpy.data.scenes["原画正面"], rig["embedded_motion"]())\n')
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == "VIEW_3D":
                space = area.spaces.active
                space.region_3d.view_perspective = "CAMERA"
                space.shading.type = "MATERIAL"
                space.overlay.show_overlays = False
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output), compress=True)


if __name__ == "__main__":
    actor, art_path, blend_path = sys.argv[sys.argv.index("--") + 1:]
    build(actor, Path(art_path), Path(blend_path))
