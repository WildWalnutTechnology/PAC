"""The expedition crew and the five hat / knit characters in the PAC-BOT references."""
import math
import bpy
from studio import ball, box, mat, torus, tube, plush_arms

TAU = math.tau
PI = math.pi
INK = "#392626"
CREAM = "#FFF3D6"
GOLD = "#D5A348"
LEATHER = "#895132"

# Profiles are bottom-to-top rows of (height, half-width, half-depth).
def shell(name, rows, color, *, ribs=0, rib_depth=0, brim=0, center=(0, 0, 0)):
    steps = max(48, ribs * 6)
    vertices = []
    for height, width, depth in rows:
        for i in range(steps):
            a = TAU * i / steps
            flute = 1 + rib_depth * math.cos(ribs * a)
            z = height + brim * (width ** 3) * math.sin(3 * a + .65)
            vertices.append((width * flute * math.cos(a), depth * flute * math.sin(a), z))
    faces = [tuple(reversed(range(steps)))]
    for row in range(len(rows) - 1):
        for i in range(steps):
            j = (i + 1) % steps
            k = row * steps
            faces.append((k+i, k+j, k+j+steps, k+i+steps))
    last = (len(rows) - 1) * steps
    faces.append(tuple(last+i for i in range(steps)))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    mesh.materials.append(mat(color))
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = center
    for p in mesh.polygons:
        p.use_smooth = True
    return obj


def body(color, width, height, depth, arm_z, tip=None):
    profile = [
        (0,.32), (.024,.52), (.07,.72), (.15,.87), (.28,.97), (.45,1),
        (.61,.97), (.75,.89), (.86,.76), (.94,.56), (.985,.30), (1,.075),
    ]
    torso = shell("Plush", [(height*z,width*r,depth*r) for z,r in profile], color)
    soft = torso.modifiers.new("Soft silhouette", "SUBSURF")
    soft.levels = soft.render_levels = 1
    plush_arms(width, arm_z, color, tip=tip)


def eye(side, x, y, z, rad, iris, rim=CREAM):
    p = "Eye"+side
    ball(p+" socket", (x,y+.035,z), (rad*1.06,rad*.30,rad*1.08), rim)
    ball(p+" pearl", (x,y,z), (rad,rad*.35,rad), "#FFF8E7")
    ball(p+" iris rim", (x,y-rad*.24,z), (rad*.76,rad*.18,rad*.79), iris)
    ball(p+" iris", (x,y-rad*.32,z+.009), (rad*.66,rad*.16,rad*.69), iris)
    ball(p+" pupil", (x,y-rad*.43,z+.018), (rad*.49,rad*.14,rad*.53), "#1B151B")
    ball(p+" glint", (x-rad*.20,y-rad*.55,z+rad*.31), (rad*.16,rad*.055,rad*.16), "#FFFEF7")
    ball(p+" glint small", (x+rad*.19,y-rad*.55,z-rad*.17), (rad*.057,rad*.04,rad*.057), CREAM)


def smile(y,z,w,depth,color=INK):
    tube("Mouth smile", [(-w,y+.018,z+.018),(-w*.63,y+.005,z-depth*.54),
                         (0,y,z-depth),(w*.63,y+.005,z-depth*.54),(w,y+.018,z+.018)], .017, color)


def brows(x,y,z,color):
    for sign in [-1,1]:
        tube("Brow", [(sign*(x-.081),y-.005,z+.008),(sign*x,y,z+.033),
                     (sign*(x+.088),y+.021,z-.007)],.021,color)


def buckle(x,y,z,scale=.1):
    pts = [(-.82,-.55),(-1,-.33),(-1,.44),(-.83,.59),(.82,.59),(1,.41),(1,-.39),(.82,-.55),(-.82,-.55)]
    tube("Brass buckle",[(x+dx*scale,y,z+dz*scale) for dx,dz in pts],.018,GOLD)


def hiking():
    body("#78871D",.79,1.74,.56,.86)
    box("Canvas pack",(0,.33,1.18),(1.32,.60,1.51),LEATHER,.15)
    box("Foldover flap",(0,.02,1.79),(1.19,.47,.28),"#9B623C",.11)
    box("Flap closure",(0,-.225,1.80),(.19,.07,.26),"#704222",.03)
    ball("Brass stud",(0,-.273,1.84),(.035,.018,.035),GOLD)
    buckle(0,-.268,1.72,.095)
    for sign in [-1,1]:
        strap=[(sign*x,y,z) for x,y,z in [
            (.48,.34,1.69),(.49,.03,1.69),(.50,-.25,1.54),(.51,-.40,1.27),
            (.55,-.43,1.05),(.60,-.41,.76),(.69,-.27,.40),(.62,.03,.23),(.56,.34,.28)]]
        tube("Leather shoulder strap",strap,.071,LEATHER)
        tube("Shoulder piping",[(x+sign*.042,y-.037,z) for x,y,z in strap[2:7]],.008,"#CF9966")
        buckle(sign*.54,-.499,1.14,.096)
    for s,x in [("L",-.194),("R",.194)]:
        eye(s,x,-.515,1.16,.133,"#89571F", "#B4AD65")
    brows(.20,-.462,1.37,"#455A19")
    smile(-.556,.93,.19,.071,"#34440C")
    torus("Compass cord",(.52,-.475,.91),.051,.014,GOLD,(PI/2,0,0))
    ball("Compass dial",(.51,-.481,.76),(.13,.037,.13),"#F6D493")
    torus("Compass brass case",(.51,-.508,.76),.12,.021,GOLD,(PI/2,0,0))
    tube("Compass red needle",[(.45,-.535,.691),(.51,-.543,.76),(.57,-.535,.829)],.012,"#B74D33")


def diver():
    body("#034087",.81,1.61,.55,.70)
    shell("Leather mask band",[(1.012,.793,.544),(1.03,.801,.551),(1.17,.773,.526),(1.185,.758,.521)],"#775441")
    eye("L",0,-.554,1.075,.31,"#777776", "#3E454D")
    torus("Porthole gasket",(0,-.55,1.075),.327,.043,"#4F392E",(PI/2,0,0))
    torus("Porthole brass",(0,-.591,1.075),.356,.043,GOLD,(PI/2,0,0))
    torus("Porthole lip",(0,-.601,1.075),.330,.013,"#FFCF76",(PI/2,0,0))
    for s in [-1,1]:
        ball("Hinge bolt",(s*.38,-.56,1.075),(.035,.025,.041),"#AA7439")
    torus("Fish charm ring",(.59,-.386,.98),.044,.012,GOLD,(PI/2,0,0))
    ball("Brass fish",(.59,-.393,.90),(.069,.027,.048),"#F2B452")
    tail=box("Tail fin",(.667,-.393,.90),(.061,.035,.06),GOLD,.012)
    tail.rotation_euler.y=PI/4
    torus("Mouth valve",(0,-.554,.61),.049,.02,"#81ABCE",(PI/2,0,0))
    ball("Mouth opening",(0,-.548,.61),(.047,.017,.047),"#1A304C")


def baseball():
    body("#AEC45D",.76,1.59,.55,.78)
    eye("L",0,-.52,1.06,.237,"#926027")
    ball("Upper eyelid",(0,-.587,1.178),(.273,.094,.127),"#A9C660")
    tube("Mouth dash",[(-.092,-.554,.774),(.092,-.554,.774)],.016,"#526525")
    shell("Canvas cap",[(1.34,.731,.533),(1.38,.743,.54),(1.48,.727,.533),(1.62,.677,.499),
                        (1.75,.586,.441),(1.84,.43,.334),(1.90,.25,.196),(1.92,.05,.06)],"#EBDDC6")
    peak=ball("Canvas visor",(0,-.381,1.376),(.754,.407,.053),"#EAD9BB")
    peak.rotation_euler.x=.085
    for angle in (-.95,-.6,.6,.95):
        pts=[]
        for z,r,ry in [(1.41,.736,.539),(1.49,.725,.53),(1.56,.70,.513),(1.64,.658,.487),(1.72,.608,.452)]:
            a=angle+.12*math.sin((z-1.4)*11)
            pts.append((r*math.sin(a),-ry*math.cos(a),z))
        tube("Soft cap tuck",pts,.018,"#E8D9BF")
    for s in [-1,1]:
        tube("Cap panel seam",[(0,-.041,1.917),(s*.33,-.17,1.855),(s*.53,-.271,1.708),(s*.625,-.278,1.459)],.008,"#D8C8AF")
    tube("Visor topstitch",[(-.69,-.522,1.377),(-.47,-.672,1.391),(0,-.754,1.402),(.47,-.672,1.391),(.69,-.522,1.377)],.007,"#F9EBD3")


def beanie():
    body("#FFE68D",.735,1.59,.54,.80)
    eye("L",0,-.518,1.065,.218,"#667453")
    tube("Mouth scallop",[(-.085,-.55,.785),(-.044,-.56,.75),(0,-.56,.773),(.044,-.56,.75),(.085,-.55,.785)],.018,"#B87832")
    shell("Rib knit crown",[(1.35,.704,.519),(1.46,.692,.521),(1.60,.642,.489),(1.73,.558,.428),
                            (1.85,.44,.33),(1.92,.293,.223),(1.957,.162,.134),(1.967,.046,.048)],
          "#8393AA", ribs=34,rib_depth=.016)
    shell("Folded rib knit cuff",[(1.29,.676,.51),(1.307,.708,.537),(1.34,.731,.554),
                                  (1.43,.73,.551),(1.503,.710,.543),(1.528,.679,.514)],
          "#8797AE",ribs=32,rib_depth=.024)


def monocle():
    body("#5D0320",.76,1.79,.55,.90,tip="#524B50")
    shell("Corded jumper",[(.012,.262,.191),(.038,.405,.308),(.103,.554,.403),
                           (.225,.669,.502),(.40,.705,.527)],"#E6D0A4",ribs=35,rib_depth=.018)
    shell("Roll neck",[(.31,.692,.528),(.332,.74,.56),(.407,.762,.576),(.552,.772,.576),(.591,.749,.561)],
          "#EFDCB8",ribs=36,rib_depth=.02)
    eye("L",0,-.544,1.003,.226,"#2371A9")
    torus("Monocle gilding",(0,-.609,1.003),.237,.021,"#F4C649",(PI/2,0,0))
    tube("Monocle handle",[(-.151,-.59,1.193),(-.35,-.423,1.467)],.012,GOLD)
    ball("Monocle pin",(.293,-.548,1.003),(.037,.023,.037),GOLD)
    ball("Mouth plush smile",(0,-.548,.747),(.128,.027,.076),"#571630")
    ball("Mouth tongue",(0,-.574,.710),(.081,.011,.031),"#FA969A")


def french():
    body("#B6CADF",.76,1.62,.55,.80)
    for side,x in [("L",-.192),("R",.192)]:
        eye(side,x,-.514,.995,.13,"#976825")
    brows(.204,-.456,1.205,"#8B7980")
    smile(-.556,.828,.108,.033,"#775956")
    hat=shell("Slanted felt beret",[(-.042,.54,.405),(0,.66,.485),(.072,.69,.506),(.17,.631,.473),
                                    (.25,.511,.391),(.31,.316,.242),(.33,.11,.094)],"#E8D7B9",center=(-.117,.01,1.49))
    hat.rotation_euler.y=-.25
    tuft=ball("Beret stalk",(-.208,.013,1.824),(.048,.047,.073),"#DDCAAA")
    tuft.rotation_euler.y=-.27


def safari():
    body("#FFDE7A",.785,1.54,.559,.74)
    for side,x in [("L",-.197),("R",.197)]:
        eye(side,x,-.521,.931,.126,"#77471D")
    smile(-.565,.725,.094,.035,"#975A2B")
    brows(.202,-.473,1.141,"#99692E")
    shell("Safari canvas",[(1.294,.652,.475),(1.343,.659,.477),(1.48,.612,.453),
                           (1.576,.581,.429),(1.646,.518,.396),(1.677,.389,.301),
                           (1.68,.172,.127),(1.661,.045,.04)],"#C9AD80",brim=.026)
    shell("Safari brim",[(1.278,.636,.467),(1.192,.85,.644),(1.209,.863,.654),
                          (1.255,.817,.624),(1.345,.666,.493),(1.359,.632,.461)],"#D9BB8E",brim=.072)
    for angle in (-1.10,-.63,.65,1.18):
        pts=[]
        for z,r,depth in [(1.427,.64,.472),(1.489,.611,.453),(1.539,.593,.441),(1.587,.56,.417),(1.626,.532,.401)]:
            a=angle+.16*math.sin((z-1.427)*15)
            pts.append((r*math.sin(a),-depth*math.cos(a),z))
        tube("Canvas fold",pts,.012,"#C3A57C")
    shell("Hat ribbon",[(1.343,.663,.486),(1.354,.665,.489),(1.401,.642,.475),(1.407,.636,.471)],
          "#BA9D70",brim=.021)


MODELS = {"moss":hiking, "diver":diver, "matcha":baseball, "lemon":beanie,
          "berry":monocle, "beret":french, "bucket":safari}


def build(id):
    bpy.context.scene["character"] = id
    MODELS[id]()
