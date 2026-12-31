"""Bakeable short-pile plush. Rigid surface fibers follow their authored body part."""
from bisect import bisect_left
from itertools import accumulate
import math
import random

import bpy
from mathutils import Vector


def fleece_material(source):
    name = source.name + ".Fleece"
    existing = bpy.data.materials.get(name)
    if existing:
        return existing
    mat = source.copy()
    mat.name = name
    tree = mat.node_tree
    shader = tree.nodes.get("Principled BSDF")
    shader.inputs["Roughness"].default_value = .89
    shader.inputs["Sheen Weight"].default_value = .042
    shader.inputs["Sheen Roughness"].default_value = .78
    shader.inputs["Specular IOR Level"].default_value = .045
    noise = tree.nodes.new("ShaderNodeTexNoise")
    noise.name = "Short pile"
    noise.inputs["Scale"].default_value = 130
    noise.inputs["Detail"].default_value = 2.5
    coordinates = tree.nodes.new("ShaderNodeTexCoord")
    tree.links.new(coordinates.outputs["Object"], noise.inputs["Vector"])
    bump = tree.nodes.new("ShaderNodeBump")
    bump.inputs["Distance"].default_value = .003
    bump.inputs["Strength"].default_value = .18
    tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
    tree.links.new(bump.outputs[0], shader.inputs["Normal"])
    color = tree.nodes.new("ShaderNodeValToRGB")
    for stop, scale in zip(color.color_ramp.elements, (.72,1.19)):
        stop.color = (*[min(1., v*scale) for v in mat.diffuse_color[:3]],1)
    tree.links.new(noise.outputs["Fac"], color.inputs[0])
    tree.links.new(color.outputs[0],shader.inputs["Base Color"])
    # Diffuse fill through the soft pile keeps its local dye color visible in shadow.
    tree.links.new(color.outputs[0],shader.inputs["Emission Color"])
    shader.inputs["Emission Strength"].default_value = .32
    return mat


def fleece(obj, depsgraph):
    materials = [fleece_material(m) for m in obj.data.materials]
    for i, material in enumerate(materials):
        obj.data.materials[i] = material
    # Sample evaluated surface area so fibers remain even on hats, bellies and mitten tips.
    model = obj.evaluated_get(depsgraph)
    surface = model.to_mesh()
    try:
        surface.calc_loop_triangles()
        tris = list(surface.loop_triangles)
        areas = list(accumulate(t.area for t in tris))
        rng = random.Random("PAC pile " + obj.name)
        vertices, faces, normals, colors = [], [], [], []
        for _ in range(round(areas[-1]*850)):
            tri = tris[bisect_left(areas, rng.random()*areas[-1])]
            p,q,r = (surface.vertices[i] for i in tri.vertices)
            a = math.sqrt(rng.random())
            b = rng.random()
            weights = (1-a, a*(1-b), a*b)
            root = sum((v.co*w for v,w in zip((p,q,r),weights)),Vector())
            normal = sum((v.normal*w for v,w in zip((p,q,r),weights)),Vector()).normalized()
            side = normal.orthogonal().normalized()
            tangent = normal.cross(side)
            angle = rng.random()*math.tau
            side = side*math.cos(angle) + tangent*math.sin(angle)
            length = rng.uniform(.006,.020)
            root -= normal*.0015
            tip = root + normal*length + normal.cross(side)*length*.5 + Vector((0,0,-length*.38))
            width = length*rng.uniform(.12,.22)
            n = len(vertices)
            vertices.extend((root+side*width, root-side*width, tip))
            faces.append((n,n+1,n+2))
            normals.extend([tuple(normal)] * 3)
            colors.append(tri.material_index)
    finally:
        model.to_mesh_clear()
    mesh = bpy.data.meshes.new(obj.name+" short pile")
    mesh.from_pydata(vertices, [], faces)
    for poly in mesh.polygons:
        poly.use_smooth = True
    mesh.normals_split_custom_set_from_vertices(normals)
    for material in materials:
        mesh.materials.append(material)
    for poly, color in zip(mesh.polygons, colors):
        poly.material_index = color
    fibers = bpy.data.objects.new(mesh.name,mesh)
    bpy.context.collection.objects.link(fibers)
    fibers.parent = obj
    fibers.visible_shadow = False


def eye_finish(obj):
    source = obj.data.materials[0]
    iris = "iris" in obj.name.lower()
    name = source.name + (".Iris" if iris else ".Pupil")
    finish = bpy.data.materials.get(name)
    if finish is None:
        finish = source.copy()
        finish.name = name
        tree = finish.node_tree
        shader = tree.nodes.get("Principled BSDF")
        shader.inputs["Roughness"].default_value = .30 if iris else .20
        shader.inputs["Coat Weight"].default_value = .22
        shader.inputs["Coat Roughness"].default_value = .21
        if iris:
            # Radial striae run from the pupil to the iris edge in the local XZ plane.
            tex = tree.nodes.new("ShaderNodeTexCoord")
            center = tree.nodes.new("ShaderNodeVectorMath")
            center.operation = "SUBTRACT"
            center.inputs[1].default_value = (.5,.5,.5)
            tree.links.new(tex.outputs["Generated"], center.inputs[0])
            axes = tree.nodes.new("ShaderNodeSeparateXYZ")
            tree.links.new(center.outputs[0],axes.inputs[0])
            angle = tree.nodes.new("ShaderNodeMath")
            angle.operation = "ARCTAN2"
            tree.links.new(axes.outputs["Z"],angle.inputs[0])
            tree.links.new(axes.outputs["X"],angle.inputs[1])
            noise = tree.nodes.new("ShaderNodeTexNoise")
            noise.noise_dimensions = "1D"
            noise.inputs["Scale"].default_value = 37
            noise.inputs["Detail"].default_value = 2
            tree.links.new(angle.outputs[0],noise.inputs["W"])
            ramp = tree.nodes.new("ShaderNodeValToRGB")
            for stop,brightness in zip(ramp.color_ramp.elements,(.46,1.65)):
                stop.color = (*[min(1.,brightness*c) for c in source.diffuse_color[:3]],1)
            tree.links.new(noise.outputs["Fac"],ramp.inputs[0])
            tree.links.new(ramp.outputs[0],shader.inputs["Base Color"])
    obj.data.materials[0] = finish


def apply():
    """Apply only to the skin and mittens. Call once between cast.build and studio.rig."""
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH" and obj.name.startswith("Eye") and any(
                part in obj.name.lower() for part in (" iris"," pupil")):
            eye_finish(obj)
    parts = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH' and (
        obj.name.lower().endswith("plush") or obj.get("pile")
    )]
    for obj in parts:
        if obj.name.lower().endswith("plush") and not obj.modifiers:
            smoothing = obj.modifiers.new("Soft silhouette","SUBSURF")
            smoothing.levels = smoothing.render_levels = 1
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for obj in parts:
        fleece(obj, depsgraph)
