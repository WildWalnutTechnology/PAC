"""Shared Blender geometry and pose controls for the PAC cast.

Characters face -Y. Frames 1..24 form one cycle, with frame 25 repeating frame 1.
Edit the custom properties on PAC.Body and call animate(state) to rebake a pose.
"""

import math
import bpy
from mathutils import Vector


def mat(hexcolor):
    color = hexcolor.lstrip("#").lower()
    if len(color) == 3:
        color = "".join(c * 2 for c in color)
    name = "PAC.Color." + color
    material = bpy.data.materials.get(name)
    if material:
        return material
    material = bpy.data.materials.new(name)
    srgb = [int(color[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    linear = [v / 12.92 if v < .04045 else ((v + .055) / 1.055) ** 2.4 for v in srgb]
    material.diffuse_color = (*linear, 1)
    material.use_nodes = True
    shader = material.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = material.diffuse_color
    shader.inputs["Roughness"].default_value = .54
    return material


def _mesh(name, location, verts, faces, color, smooth):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = location
    obj.data.materials.append(mat(color))
    if smooth:
        for face in mesh.polygons:
            face.use_smooth = True
    return obj


def ball(name, location, scale, hexcolor):
    segments, rings = 28, 16
    verts = [(0, 0, scale[2])]
    faces = []
    for i in range(1, rings):
        lat = math.pi * i / rings
        for j in range(segments):
            lon = math.tau * j / segments
            verts.append((
                scale[0] * math.sin(lat) * math.cos(lon),
                scale[1] * math.sin(lat) * math.sin(lon),
                scale[2] * math.cos(lat),
            ))
    verts.append((0, 0, -scale[2]))
    for j in range(segments):
        k = (j + 1) % segments
        faces.append((0, 1 + j, 1 + k))
        for i in range(rings - 2):
            base = i * segments + 1
            faces.append((base+j, base+segments+j, base+segments+k, base+k))
        base = (rings - 2) * segments + 1
        faces.append((base+k, base+j, len(verts)-1))
    return _mesh(name, location, verts, faces, hexcolor, True)


def plush_arms(width, z, color, radius=.18, tip=None, lavender=False):
    """Continuous short sleeves, from an embedded shoulder to a flattened palm."""
    # Lofts have fullness at the shoulder and broad, softly rounded fingertips.
    rows = [(0,.45),(.12,.85),(.30,1),(.50,.97),(.68,.90),(.81,.77),
            (.90,.63),(.96,.43),(1,.07)]
    if tip:
        # More longitudinal rings trace the curved edge of Berry's charcoal pad.
        rows = [(t+(u-t)*j/5,r+(s-r)*j/5) for (t,r),(u,s) in zip(rows,rows[1:])
                for j in range(5)] + [rows[-1]]
    for side, label in [(-1,"L"),(1,"R")]:
        def sleeve(name, shoulder, pad, length):
            verts, faces = [], []
            n = 32
            for t, r in rows:
                for j in range(n):
                    a = math.tau*j/n
                    x = math.copysign(abs(math.cos(a))**.86, math.cos(a))
                    h = math.copysign(abs(math.sin(a))**.90, math.sin(a))
                    bow = side*pad*.31*math.sin(math.pi*t)
                    verts.append((bow + pad*.86*r*x, -length*t,
                                  -.035*t*t + pad*r*h*(1-.20*t)))
            faces.append(tuple(reversed(range(n))))
            for i in range(len(rows)-1):
                for j in range(n):
                    k=(j+1)%n
                    faces.append((i*n+j,i*n+k,(i+1)*n+k,(i+1)*n+j))
            faces.append(tuple(range(len(verts)-n, len(verts))))
            obj = _mesh(name, shoulder, verts, faces, color, True)
            obj["pile"] = True
            if tip:
                obj.data.materials.append(mat(tip))
                for row in range(len(rows)-1):
                    t = (rows[row][0]+rows[row+1][0])*.5
                    for j in range(n):
                        crown = max(0.,math.sin(math.tau*(j+.5)/n))
                        if t > .81-.36*crown**.80:
                            obj.data.polygons[1+row*n+j].material_index = 1
                obj.data.polygons[-1].material_index = 1
            return obj

        if lavender:
            # Her earring hangs from a fixed side lobe; separate, smaller paws type
            # under the scarf in the workstation reference.
            lobe = sleeve("Lavender side lobe "+label, (side*.64,-.08,z), .177, .36)
            lobe.rotation_euler = (.08,0,side*.91)
            shoulder = (side*.57,-.15,.65)
        else:
            shoulder = (side*width*.76,-.085,z+.045)
        obj = sleeve("Arm"+label+" mitten", shoulder, radius, .42)
        obj["arm_width"] = width
        obj["low_paw"] = lavender


def box(name, location, dimensions, hexcolor, bevel=.08):
    x, y, z = [v / 2 for v in dimensions]
    verts = [(-x,-y,-z), (x,-y,-z), (x,y,-z), (-x,y,-z),
             (-x,-y,z), (x,-y,z), (x,y,z), (-x,y,z)]
    obj = _mesh(name, location, verts, [(3,2,1,0),(4,5,6,7),(0,1,5,4),
                                       (1,2,6,5),(2,3,7,6),(3,0,4,7)], hexcolor, False)
    if bevel:
        rounded = obj.modifiers.new("Machined corners", "BEVEL")
        rounded.width = min(bevel, x, y, z) * .995
        rounded.segments = 5
        normals = obj.modifiers.new("Planar normals", "WEIGHTED_NORMAL")
        normals.keep_sharp = True
    return obj


def tube(name, points, radius, hexcolor):
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions = "3D"
    curve.resolution_u = 5
    curve.bevel_resolution = 3
    curve.bevel_depth = radius
    curve.use_fill_caps = True
    path = curve.splines.new("BEZIER")
    path.bezier_points.add(len(points) - 1)
    # Use a local origin so accessories can rotate around their own center.
    origin = sum((Vector(p) for p in points), Vector()) / len(points)
    for b, pos in zip(path.bezier_points, points):
        b.co = Vector(pos) - origin
        b.handle_left_type = b.handle_right_type = "AUTO"
    obj = bpy.data.objects.new(name, curve)
    bpy.context.collection.objects.link(obj)
    obj.location = origin
    curve.materials.append(mat(hexcolor))
    return obj


def torus(name, location, major, minor, hexcolor, rotation=(0, 0, 0)):
    sides, rings = 32, 10
    verts = []
    faces = []
    for i in range(sides):
        a = math.tau * i / sides
        for j in range(rings):
            b = math.tau * j / rings
            r = major + minor * math.cos(b)
            verts.append((r*math.cos(a), r*math.sin(a), minor*math.sin(b)))
            nxt = (i + 1) % sides
            k = (j + 1) % rings
            faces.append((i*rings+j, nxt*rings+j, nxt*rings+k, i*rings+k))
    obj = _mesh(name, location, verts, faces, hexcolor, True)
    obj.rotation_euler = rotation
    return obj


def _pivot(name, location):
    obj = bpy.data.objects.new("PAC." + name, None)
    bpy.context.collection.objects.link(obj)
    obj.empty_display_type = "PLAIN_AXES"
    obj.empty_display_size = .09
    obj.location = location
    return obj


def _bounds(objects):
    corners = [obj.matrix_world @ Vector(corner) for obj in objects for corner in obj.bound_box]
    low = Vector(tuple(min(c[i] for c in corners) for i in range(3)))
    high = Vector(tuple(max(c[i] for c in corners) for i in range(3)))
    return low, high


def _attach(children, parent):
    # New pivots have identity rotation and scale in the rest pose.
    for child in children:
        position = child.matrix_world.copy()
        child.parent = parent
        child.matrix_world = position


def _laptop():
    box("Laptop.Deck", (0,-.72,.385), (1.49,.69,.066), "#9ba4ab", .032)
    box("Laptop.Trackpad", (0,-.49,.423), (.40,.13,.008), "#79858c", .003)
    box("Laptop.KeyboardWell", (0,-.79,.424), (1.28,.32,.012), "#39454d", .005)
    for row in range(3):
        for col in range(10):
            box("Laptop.Key", ((col-4.5)*.123,-.69-row*.09,.434),
                (.108,.069,.013), "#656e79", .005)
    # Open hinge at the viewer's edge. Screen faces the operator.
    lid = box("Laptop.Display", (0,-1.064,.704), (1.50,.070,.646), "#bdc6cc", .034)
    angle = .13
    lid.rotation_euler.x = angle
    panel = box("Laptop.Screen", (0,-1.022,.703), (1.395,.010,.554), "#9ae7ec", .004)
    panel.rotation_euler.x = angle
    for x in (-.55,.55):
        box("Laptop.Hinge", (x,-1.026,.399), (.20,.095,.069), "#727e88", .025)
    # The exterior lip and split hinges read at avatar size from the front.
    box("Laptop.Edge", (0,-1.062,.383), (1.48,.088,.052), "#89939c", .023)
    for color, metallic, roughness in [("#bdc6cc",.58,.36),("#9ba4ab",.54,.39),
                                       ("#89939c",.63,.34),("#727e88",.58,.34)]:
        shader = mat(color).node_tree.nodes.get("Principled BSDF")
        shader.inputs["Metallic"].default_value = metallic
        shader.inputs["Roughness"].default_value = roughness
    return panel


def _badge(kind):
    colors = {"needYou":("#ffe3a0","#50391f"), "done":("#b5f1ce","#245740"),
              "error":("#ffc3b6","#783938"), "offline":("#d2d6e7","#515975")}
    made = []
    if kind == "thinking":
        for i,(x,z,r) in enumerate([(-.22,-.22,.049),(-.105,-.105,.078),(.035,.035,.146)]):
            made.append(ball("Thought.%d" % i, (x,0,z), (r,.060,r), "#e9eafa"))
        for x in (-.035,.033,.10):
            made.append(ball("Thought.Dot", (x,-.059,.04), (.017,.011,.017), "#596177"))
        return made
    bg, ink = colors[kind]
    made.append(ball("Signal." + kind, (0,0,0), (.208,.077,.208), bg))
    def stroke(points):
        made.append(tube(kind + ".Ink", [(x,-.081,z) for x,z in points], .022, ink))
    if kind == "needYou":
        stroke([(-.068,.056),(-.036,.10),(.032,.103),(.068,.060),(.049,.010),(0,-.028)])
        made.append(ball("Question.Stop", (0,-.084,-.088), (.024,.018,.024), ink))
    elif kind == "done":
        stroke([(-.106,.003),(-.041,-.061),(.108,.079)])
    elif kind == "error":
        stroke([(-.060,-.064),(.060,.064)])
        stroke([(-.060,.064),(.060,-.064)])
    else:
        # Three joined strokes keep the sleep marker angular when miniaturized.
        for a,b in [((-.078,.067),(.075,.067)),((.075,.067),(-.075,-.067)),
                    ((-.075,-.067),(.078,-.067))]:
            stroke([a,b])
    return made


_GROUPS = ("EyeL","EyeR","Mouth","ArmL","ArmR","Foot")
_SIGNALS = ("thinking","needYou","done","error","offline")
_WORK = ("running","computerRunning","controllingComputer")
_TYPING_CUFF = {
    "lavender":-.078,"coral":-.046,"ivory":.015,"tomato":.075,
    "onyx":0.,"aviator":-.073,"mint":-.056,"moss":-.025,
    "diver":-.036,"matcha":-.030,"lemon":-.024,"berry":-.078,
    "beret":-.034,"bucket":-.055,
}
_STATES = ("idle", *_SIGNALS, *_WORK)
# Width relative to height measured on the alpha silhouettes of the supplied front views.
_FRONT_WIDTH = dict(lavender=1.087, coral=1.10, ivory=1.16, tomato=1.16,
                    onyx=1.10, aviator=1.25, mint=1.15, moss=1.19, diver=1.18,
                    matcha=1.14, lemon=1.11, berry=1.14, beret=1.19, bucket=1.18)


# Each garment moves as a sewn or fastened assembly. Anchor heights describe the
# stitched seam (fabric), top link (pendant), or lower edge (headwear).
_WARDROBE = {
    "lavender": ("scarf", ("Scarf loose end","Scarf fringe","Scarf tail knit")),
    "coral": ("pendant", ("Eye chain","Crescent charm")),
    "ivory": ("necklace", ("Curb link","Gold medallion")),
    "tomato": ("belt", ("Leather belt","Belt stud")),
    "onyx": ("necklace", ("Silver sling bead","Sling charm")),
    "aviator": ("headwear", ("Goggle leather strap","Flight goggle","Amber lens","Brass bezel",
                             "Reflected sky","Strap buckle","Buckle opening","Goggle bridge")),
    "mint": ("headwear", ("Little crown","Crown band")),
    "moss": ("pendant", ("Compass cord","Compass dial","Compass brass case","Compass red needle")),
    "diver": ("pendant", ("Fish charm ring","Brass fish","Tail fin")),
    "matcha": ("headwear", ("Canvas cap","Canvas visor","Cap panel seam","Soft cap tuck","Visor topstitch")),
    "lemon": ("knit", ("Rib knit crown","Folded rib knit cuff")),
    "berry": ("knit", ("Roll neck","Corded jumper")),
    "beret": ("headwear", ("Slanted felt beret","Beret stalk")),
    "bucket": ("headwear", ("Safari canvas","Safari brim","Hat ribbon","Canvas fold")),
}


def _shape_smile(objects, low, high):
    # Use a shared world-space lip curve so the lip, tongue and stitching meet
    # even when those meshes have different origins or object scales.
    center = .5*(low.x+high.x)
    radius = max(.04,.5*(high.x-low.x))
    for obj in objects:
        if obj.name.startswith("Mouth valve") or obj.name.startswith("Mouth opening"):
            continue
        obj.shape_key_add(name="Rest")
        key = obj.shape_key_add(name="Smile corners")
        key.slider_min = -1
        key.slider_max = 2
        matrix = obj.matrix_world
        inverse = matrix.inverted().to_3x3()
        for point in key.data:
            lateral = min(1.,abs(((matrix @ point.co).x-center)/radius))
            lift = .044*lateral**1.6 - .025*(1-lateral)
            offset = inverse @ Vector((0.,-.005*lateral,lift))
            if hasattr(point,"handle_left"):
                point.handle_left += offset
                point.handle_right += offset
            point.co += offset


def _dress_rig(shell, root):
    material, prefixes = _WARDROBE[root["character"]]
    pieces = [obj for obj in shell if obj.name.startswith(prefixes)]
    low, high = _bounds(pieces)
    seam = (low+high)*.5
    if material in ("necklace","scarf","pendant"):
        seam.z = high.z
    else:
        seam.z = low.z
    anchor = _pivot("Accessory", seam)
    bpy.context.view_layer.update()
    _attach(pieces, anchor)
    _attach([anchor], root)
    anchor["rest"] = tuple(anchor.location)
    anchor["material_motion"] = material


def _accessory_keys(obj, frame, theta, state, strength):
    force = {"idle":.54,"thinking":.73,"needYou":1.08,"done":1.30,"error":.83,
             "running":.95,"computerRunning":.87,"controllingComputer":.69,"offline":0.}[state]
    strength *= force
    rate = 2 if state in _WORK else 1
    wave = strength*(.73*math.sin(rate*theta)+.27*math.sin((rate+1)*theta))
    rise = strength*.5*(1-math.cos(rate*theta))
    kind = obj["material_motion"]
    offset = Vector((0,0,0))
    scale = (1,1,1)
    if kind in ("scarf","pendant"):
        # Longer loose fabric swings farther than the small brass charm.
        swing = .25 if kind=="scarf" else .34
        rot = (.085*rise,swing*wave,.028*wave)
    elif kind=="necklace":
        rot = (.022*rise,.031*wave,.017*wave)
        offset.y, offset.z = -.011*rise,-.018*rise
    elif kind=="belt":
        rot = (.025*wave,.016*wave,0)
        scale = (1+.018*rise,1+.014*rise,1-.022*rise)
    elif kind=="knit":
        rot = (.018*wave,.023*wave,0)
        scale = (1+.018*rise,1+.012*rise,1-.058*rise)
    else:
        rot = (.041*rise,.073*wave,.012*wave)
        offset.z = .012*rise
    _key(obj,"location",Vector(obj["rest"])+offset,frame)
    _key(obj,"rotation_euler",rot,frame)
    _key(obj,"scale",scale,frame)


def _fold_wrist(obj):
    # Bend the tip and its short fibers together. The proximal sleeve retains its
    # volume as the fingertips curl down to the keys behind the display.
    for surface in (obj,*obj.children):
        if surface.type != "MESH":
            continue
        surface.shape_key_add(name="Rest")
        curl = surface.shape_key_add(name="Press keys")
        curl.slider_max = 2
        side = -1 if obj.name.startswith("ArmL") else 1
        for point in curl.data:
            t = min(1.,max(0.,(-point.co.y/.42-.27)/.73))
            u = min(1.,max(0., -point.co.y/.42))
            forearm = math.sin(math.pi*u)**2
            point.co.x += side*.068*forearm
            point.co.z += .14*forearm - .60*t*t*(3-2*t)


def rig():
    """Call once after constructing a character in a fresh scene."""
    scene = bpy.context.scene
    bpy.context.view_layer.update()
    models = [o for o in scene.objects if o.type in {"MESH","CURVE","FONT","SURFACE"} and not o.parent]
    if not models:
        raise ValueError("Build a character before calling rig()")
    root = _pivot("Body", (0,0,.18))
    root["character"] = scene.get("character", "")
    root["breath"] = 1.0
    root["gesture"] = 1.0
    root["typing"] = 1.0
    root["blink"] = 1.0
    root["mouth"] = 1.0
    root["accessories"] = 1.0
    for name in ("breath","gesture","typing","blink","mouth","accessories"):
        root.id_properties_ui(name).update(min=0.,max=2.,soft_max=1.5)
    groups = {name: [] for name in _GROUPS}
    shell = []
    for obj in models:
        group = next((name for name in _GROUPS if obj.name.startswith(name)), None)
        (groups[group] if group else shell).append(obj)
    bpy.context.view_layer.update()
    _attach(shell, root)
    bpy.context.view_layer.update()
    _dress_rig(shell, root)
    for name, parts in groups.items():
        if not parts:
            continue
        low, high = _bounds(parts)
        arm = next((p for p in parts if "arm_width" in p), None)
        center = arm.location.copy() if arm else (low + high) / 2
        pivot = _pivot(name, center)
        bpy.context.view_layer.update()
        _attach(parts, pivot)
        if name != "Foot":
            _attach([pivot], root)
        pivot["rest"] = tuple(pivot.location)
        pivot["span"] = tuple(high-low)
        if name == "Mouth":
            _shape_smile(parts,low,high)
        if arm:
            _fold_wrist(arm)
            pivot["arm_width"] = arm["arm_width"]
            pivot["low_paw"] = arm["low_paw"]

    before = set(scene.objects)
    panel = _laptop()
    computer = _pivot("Computer", (0,-.70,.37))
    bpy.context.view_layer.update()
    _attach([o for o in scene.objects if o not in before and o != computer], computer)
    computer.location.z -= .235
    computer["width_scale"] = max(.96, groups["ArmL"][0].get("arm_width", .76)*1.55)
    lamp = mat("#9ae7ec").node_tree.nodes.get("Principled BSDF")
    lamp.inputs["Emission Color"].default_value = (.18,.78,.88,1)
    lamp.inputs["Emission Strength"].default_value = .5
    panel["role"] = "screen"
    for kind in _SIGNALS:
        objects = _badge(kind)
        group = _pivot("Signal." + kind, (0,0,0))
        bpy.context.view_layer.update()
        _attach(objects, group)
        group.location = (.86,-.40,1.88)
    root["state"] = "idle"
    scene.frame_start, scene.frame_end = 1,24
    animate("idle")


def _key(obj, prop, value, frame):
    setattr(obj, prop, value)
    obj.keyframe_insert(data_path=prop, frame=frame, group=obj.name)


def animate(state):
    """Replace the pose clip in the current scene. Angles and amplitudes are editable."""
    if state not in _STATES:
        raise ValueError("Unknown PAC cast state: " + state)
    get = lambda name: bpy.data.objects.get("PAC." + name)
    root = get("Body")
    if root is None:
        raise ValueError("Call rig() before animate()")
    parts = {name:get(name) for name in _GROUPS}
    accessory = get("Accessory")
    computer = get("Computer")
    signals = {s:get("Signal." + s) for s in _SIGNALS}
    screen_shader = mat("#9ae7ec").node_tree
    for obj in [root, *parts.values(), accessory, computer, *signals.values(),screen_shader]:
        if obj and obj.animation_data:
            action = obj.animation_data.action
            obj.animation_data_clear()
            if action and action.users == 0:
                bpy.data.actions.remove(action)
    smile_channels = []
    for obj in parts["Mouth"].children:
        keys = obj.data.shape_keys
        if keys and keys.key_blocks.get("Smile corners"):
            old = keys.animation_data.action if keys.animation_data else None
            keys.animation_data_clear()
            if old and old.users == 0:
                bpy.data.actions.remove(old)
            smile_channels.append(keys.key_blocks["Smile corners"])
    working = state in _WORK
    wrists = {}
    for name in ("ArmL","ArmR"):
        arm = bpy.data.objects[name+" mitten"]
        channels = []
        for surface in (arm,*arm.children):
            keys = surface.data.shape_keys
            if keys:
                old = keys.animation_data.action if keys.animation_data else None
                keys.animation_data_clear()
                if old and old.users == 0:
                    bpy.data.actions.remove(old)
                channel = keys.key_blocks["Press keys"]
                channel.value = 0
                channels.append(channel)
        # Bake identical deformation into the plush and its surface pile. Solve
        # contact on the actual pad mesh so short and tall bodies use the same keys.
        rest = arm.data.shape_keys.key_blocks["Rest"]
        bent = channels[0]
        probes = [(v.co.copy(), bent.data[i].co-v.co) for i,v in enumerate(rest.data)
                  if v.co.y < -.25 and bent.data[i].co.z < v.co.z]
        wrists[name] = channels,probes
    still = state == "offline"
    cast_width = _FRONT_WIDTH[root["character"]]
    computer.scale = (computer["width_scale"]*cast_width,1,1) if working else (0,0,0)
    for name, obj in signals.items():
        obj.scale = (1,1,1) if name == state else (0,0,0)
    root["state"] = state
    range_frames = (1,) if still else (*range(1,25),25)
    for f in range_frames:
        t = (f-1) / 24
        theta = math.tau * t
        pulse = .5 - .5*math.cos(theta)
        breath = root["breath"] * pulse if not still else 0
        gesture, typing = root["gesture"], root["typing"]
        blink = root["blink"] * max(0, 1 - abs(f-16)/1.65)
        if still:
            blink = .97
        elif state == "done":
            blink = max(.29 + .22*pulse, blink)
        elif state == "error":
            blink = max(.16, blink)
        roll = {"thinking":-.092,"needYou":.043,"done":-.035,"error":.060,"offline":.109}.get(state,0.)
        roll += gesture * math.sin(theta) * (.024 if state in ("thinking","needYou","done") else .010)
        nod = .080 if working else .045 if still or state == "error" else -.018*pulse
        hop = (.125 * pulse**2 * gesture) if state == "done" else 0
        shrink = (.036 * gesture * pulse) if state == "error" else .055 if still else 0
        _key(root,"location",(0,0,.18+hop),f)
        _key(root,"scale",(cast_width*(1-.010*breath),1+.006*breath,1+.026*breath-shrink),f)
        _key(root,"rotation_euler",(nod,roll,0),f)

        _accessory_keys(accessory,f,theta,state,root["accessories"])
        for name, part in parts.items():
            if not part or name == "Foot":
                continue
            pos = Vector(part["rest"])
            trans = Vector((0.,0.,0.))
            rot = (0.,0.,0.)
            scale = (1.,1.,1.)
            if name.startswith("Eye"):
                scale = ((1+.025*blink)/cast_width,1,max(.025,1-.975*blink))
            elif name == "Mouth":
                # Rest at sample zero. Lip corners, mouth opening and wordless
                # syllables follow the task rather than the scale of the torso.
                amount = root["mouth"]
                beat = .5-.5*math.cos(theta*(2 if working or state=="needYou" else 1))
                open_by, smile_by = {
                    "idle":(.17,.63), "thinking":(-.18,-.42), "running":(.24,.38),
                    "computerRunning":(.16,.30),"controllingComputer":(.13,.26),
                    "needYou":(.66,-.21),"done":(.39,1.23),"error":(.27,-.91),
                    "offline":(-.22,0.),
                }[state]
                motion = 1 if still else beat
                opening = amount*motion*open_by
                smile = amount*motion*smile_by
                scale = (1+.14*smile-.16*opening,1,1+opening)
                trans.z = -.024*opening + .010*smile
                if state == "thinking":
                    trans.x = .032*amount*beat
                    rot = (0.,-.065*amount*beat,0.)
                for channel in smile_channels:
                    channel.value = min(2.,max(-1.,smile))
                    channel.keyframe_insert(data_path="value",frame=f)
            elif name.startswith("Arm"):
                side = -1 if pos.x < 0 else 1
                width = part["arm_width"]
                low = part["low_paw"]
                # The shoulder stays inside the torso, including at the extremes of
                # the breathing cycle. Aim and bend the sleeve about that shoulder.
                reach = Vector((side*(.095 if low else width*.30),
                                -.225 if low else -.265, -.105))
                if working:
                    taps = .5+.5*math.cos(theta*(3 if state=="running" else 2)
                                           +(0 if side>0 else math.pi))
                    moving = .25 if state == "controllingComputer" and side<0 else 1
                    # Match the line of paws just behind the lid. Ivory's sleeves and
                    # lavender's smaller paws barely clear its edge in the references.
                    top = .695 if low else .73 if root["character"]=="ivory" else .815
                    # Reference-specific cuff height above the lid. A low typing
                    # shoulder keeps the length of the sleeve tucked into the torso.
                    cuff_offset = _TYPING_CUFF[root["character"]]
                    shoulder = Vector((side*width*.64,-.19,.46+cuff_offset))
                    trans = shoulder-pos
                    end = Vector((side*width*.86, -.81,
                                  top-.18 + cuff_offset + .065*taps*moving*typing))
                    reach = end-shoulder
                elif side>0 and state in ("thinking","needYou"):
                    end = Vector((width*.88,-.56,pos.z+.075)) if state=="thinking" else Vector(
                        (width*1.10,-.36,pos.z+.17+.07*math.sin(theta)))
                    reach = reach.lerp(end-pos,min(gesture,1.5))
                elif state=="done":
                    reach.z += (.13+.09*pulse)*gesture
                    reach.y -= .07*gesture
                elif state=="error":
                    reach.z -= .055*pulse*gesture
                else:
                    reach.z += .019*breath
                pitch = -math.atan2(reach.z,math.hypot(reach.x,reach.y))
                yaw = math.atan2(reach.x,-reach.y)
                rot = (pitch,0,yaw)
                scale = (1,reach.length/.42,1)
            _key(part,"location",pos+trans,f)
            _key(part,"scale",scale,f)
            _key(part,"rotation_euler",rot,f)

            if working and name in wrists:
                channels, probes = wrists[name]
                transform = root.matrix_basis @ part.matrix_basis
                plane = .214 + .070*taps*moving*typing
                height = transform[2].to_3d()
                floor = plane-transform.translation.z
                curl = min((height.dot(v)-floor)/-height.dot(d)
                           for v,d in probes if height.dot(d)<-.02)
                for channel in channels:
                    channel.value = min(2,max(0,curl))
                    channel.keyframe_insert(data_path="value",frame=f)

        if state in signals:
            obj = signals[state]
            bounce = 0 if still else pulse*.046
            _key(obj,"location",(.86,-.40,1.88+bounce),f)
            size = 1 if still else .95+.07*pulse
            _key(obj,"scale",(size,)*3,f)
        if working:
            emission = screen_shader.nodes.get("Principled BSDF").inputs["Emission Strength"]
            emission.default_value = .55 + 2.1*pulse
            emission.keyframe_insert(data_path="default_value",frame=f)
    bpy.context.scene.frame_set(1)
