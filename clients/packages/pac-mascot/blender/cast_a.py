"""Seven members of the PAC plush cast. All lengths are in Blender units."""

import math
import bpy
from studio import ball, box, tube, torus, mat, plush_arms

PI = math.pi
TAU = math.tau
GOLD = "#E7AD42"
CREAM = "#FFF0D6"
INK = "#30202D"


def mesh(name, vertices, faces, color, center):
    # Keep each feature's origin on the feature for pose animation.
    data = bpy.data.meshes.new(name)
    data.from_pydata([tuple(v[i] - center[i] for i in range(3)) for v in vertices], [], faces)
    data.materials.append(mat(color))
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    obj.location = center
    for face in data.polygons:
        face.use_smooth = True
    return obj


def hull(name, rings, color, depth=.76, exponent=1., segments=40):
    """Closed soft shell. Each ring gives height, radius and optional lateral offset."""
    verts, faces = [], []
    for z, radius, *offset in rings:
        for k in range(segments):
            a = TAU * k / segments
            cx, sy = math.cos(a), math.sin(a)
            verts.append((
                radius * math.copysign(abs(cx) ** exponent, cx) + (offset[0] if offset else 0),
                radius * depth * math.copysign(abs(sy) ** exponent, sy), z,
            ))
    faces.append(tuple(reversed(range(segments))))
    for j in range(len(rings)-1):
        for k in range(segments):
            n = (k+1) % segments
            a, b = j*segments, (j+1)*segments
            faces.append((a+k, a+n, b+n, b+k))
    faces.append(tuple(range(len(verts)-segments, len(verts))))
    return mesh(name, verts, faces, color, (0, 0, (rings[0][0]+rings[-1][0])/2))


def ring_points(rx, ry, z, count=48, wave=0):
    return [(rx*math.sin(a), -ry*math.cos(a), z - wave*math.cos(a))
            for a in (TAU*i/count for i in range(count+1))]


def star(name, x, y, z, radius, color):
    points = []
    for i in range(10):
        a = math.pi/2 + i*math.pi/5
        r = radius*(.45 if i % 2 else 1)
        points.append((x + r*math.cos(a), y, z + r*math.sin(a)))
    return mesh(name, [(x, y-.018, z), *points],
                [(0, i+1, (i+1)%10+1) for i in range(10)], color, (x, y, z))


def eye(side, x, y, z, radius, iris, pupil="#22191F", sclera=CREAM, star_eye=False):
    prefix = 'Eye'+side
    ball(prefix+' socket', (x, y+.021, z), (radius*1.06, radius*.48, radius*1.10), "#6E5151" if not star_eye else "#273535")
    ball(prefix+' white', (x, y, z), (radius, radius*.51, radius*1.04), sclera)
    ball(prefix+' iris', (x, y-radius*.413, z-.004), (radius*.68, radius*.22, radius*.73), iris)
    ball(prefix+' pupil', (x, y-radius*.56, z+.006), (radius*.48, radius*.14, radius*.54), pupil)
    if star_eye:
        star(prefix+' emerald star', x, y-radius*.73, z, radius*.76, '#35F6CE')
    ball(prefix+' glint', (x-radius*.20, y-radius*.70, z+radius*.28), (radius*.145, radius*.044, radius*.155), "#FFF9E8")


def curl_mouth(y, z, color, size=.115):
    pts = [(-1,.22),(-.84,-.10),(-.61,-.27),(-.37,-.25),(0,.13),(.34,-.25),(.59,-.27),(.85,-.11),(1,.22)]
    return tube('Mouth embroidered smile', [(x*size,y-.01*(1-abs(x)),z+v*size) for x,v in pts], size*.16, color)


def open_mouth(y, z, width, height, teeth=False):
    # Embroidered curved lip surrounds the inset mouth and tongue.
    contour = [(-.99,.40),(-.91,.53),(-.52,.53),(0,.48),(.52,.53),(.91,.53),
               (.99,.39),(.97,.02),(.85,-.32),(.61,-.60),(.31,-.73),(0,-.77),
               (-.31,-.73),(-.61,-.60),(-.85,-.32),(-.97,.02)]
    pts = [(x*width, y+abs(x)*.042, z+v*height) for x,v in contour]
    mesh('Mouth velvet interior', [(0,y-.008,z),*pts], [(0,(i+1)%len(pts)+1,i+1) for i in range(len(pts))], "#661F32", (0,y,z))
    tube('Mouth piping', pts + [pts[0]], .012, "#953C42")
    ball('Mouth tongue', (0,y-.012,z-height*.41), (width*.63,.033,height*.29), "#F18A92")
    if teeth:
        for i in [-1,1]:
            box('Mouth small tooth', (i*width*.52,y-.018,z+height*.34), (width*.30,.054,height*.32), CREAM,.030)


def lavender():
    c = '#C296ED'
    hull('Lavender plush', [(0.05,.24),(.09,.46),(.17,.62),(.31,.74),(.55,.82),(.86,.85),(1.12,.83),(1.36,.77),(1.60,.65),(1.79,.48),(1.94,.27),(1.99,.07)], c)
    plush_arms(.855, 1.07, c, lavender=True)
    for s,x in [('L',-.239),('R',.239)]:
        eye(s,x,-.601,1.23,.178,'#9164B0','#4D2A64')
    curl_mouth(-.651,.984,'#64396F')
    # Three strands spiral through each other around the entire soft knitted scarf.
    for row in range(3):
        zz=.580+row*.073
        tube('Scarf base', ring_points(.827,.643,zz,wave=.024),.052,'#E0C799')
        for j in range(2):
            pts=[]
            for i in range(201):
                a=TAU*i/200
                twist=a*25+j*PI
                r=.028*math.cos(twist)
                pts.append(((.839+r)*math.sin(a),-(.660+r)*math.cos(a),zz+.024*math.sin(twist)-.024*math.cos(a)))
            tube('Scarf plait',pts,.023, '#F2DBAE' if j else '#EBD2A1')
    tail=box('Scarf loose end',(.47,-.58,.52),(.28,.115,.41),'#EDDBB6',.055)
    tail.rotation_euler.y=-.14
    for i in range(5):
        x=.396+.04*i
        tube('Scarf fringe',[(x,-.59,.39),(x+.017,-.603,.26)],.015,'#EBD2A1')
    for row in range(5):
        for col in range(4):
            x=.366+col*.057+(row-2)*.009
            z=.385+row*.064
            tube('Scarf tail knit',[(x-.029,-.647,z+.037),(x,-.656,z),(x+.028,-.647,z+.037)],.013,'#F5E0BA')
    torus('Gold hoop',(.884,-.273,.967),.071,.017,GOLD,(PI/2,.15,-.43))


def coral():
    c='#FF804F'
    hull('Coral plush',[(.05,.20),(.10,.38),(.20,.49),(.37,.58),(.63,.63),(.90,.65),(1.17,.63),(1.41,.61),(1.58,.51),(1.68,.30)],c,.87)
    plush_arms(.695,.93,c)
    eye('L',0,-.524,1.12,.303,'#A65F27','#482916')
    open_mouth(-.583,.715,.144,.113)
    cap=[(1.49,.53),(1.55,.55),(1.66,.49,.005),(1.78,.417,.035),(1.88,.315,.080),(1.97,.177,.133),(1.99,.072,.185)]
    hull('Mustard knit cap',cap,'#DA971F',.92)
    fold=[(.16,0,1.958),(.26,0,1.97),(.38,-.005,1.914),(.46,-.018,1.802),(.48,-.03,1.70)]
    tube('Beanie folded tip',fold,.083,'#E7A42D')
    for offset in (-.045,0,.045):
        tube('Beanie folded rib',[(x+offset,-.068+y,z+.016) for x,y,z in fold],.012,'#F1B23C')
    for i in range(32):
        a=TAU*i/32
        pts=[(r*math.sin(a)+(off[0] if off else 0),-r*.92*math.cos(a),z) for z,r,*off in cap]
        tube('Knit rib',pts,.013,'#F1B23C')
    tube('Hat folded brim',ring_points(.52,.483,1.52),.068,'#E2A12B')
    for i in range(50):
        a=TAU*i/50
        tube('Brim rib',[(r*math.sin(a),-r*.928*math.cos(a),z) for r,z in [(.548,1.468),(.578,1.51),(.55,1.57)]],.013,'#F3B640')
    for i in range(8):
        torus('Eye chain',(.324+.006*math.sin(i),-.487,1.13-.032*i),.020,.006,GOLD,(PI/2,0,0 if i%2 else .65))
    tube('Crescent charm',[(.357,-.504,.914),(.321,-.513,.885),(.319,-.518,.842),(.345,-.52,.810),(.385,-.515,.811),(.406,-.507,.834)],.024,GOLD)


def ivory():
    c='#E6DACB'
    hull('Ivory plush',[(.08,.49),(.13,.65),(.24,.71),(.45,.74),(1.43,.74),(1.60,.70),(1.73,.60),(1.78,.44)],c,.75,.51)
    plush_arms(.785,.89,c,.155)
    for s,x in [('L',-.28),('R',.28)]:
        ball('Eye'+s+' lash',(x,-.553,1.174),(.210,.052,.064),'#635752')
        ball('Eye'+s+' sclera',(x,-.585,1.17),(.19,.038,.046),'#FFFBEE')
        ball('Eye'+s+' iris',(x,-.614,1.177),(.076,.021,.048),'#322F30')
        ball('Eye'+s+' glint',(x-.024,-.634,1.19),(.012,.009,.012),'#FFFAEF')
        ball('Eye'+s+' heavy lid',(x,-.619,1.226),(.21,.042,.040),c)
    tube('Mouth quiet', [(-.094,-.562,.986),(0,-.573,.983),(.094,-.562,.986)],.014,'#928279')
    for i in [-1,1]:
        vest=box('Wool waistcoat',(i*.46,-.365,.479),(.48,.37,.59),'#CFC3B4',.084)
        vest.rotation_euler.y=i*.19
        tube('Lapel stitching',[(i*.67,-.468,.755),(i*.49,-.565,.61),(i*.345,-.568,.464),(i*.30,-.543,.263)],.014,'#E1D7CD')
        ball('Vest button',(i*.361,-.565,.395),(.040,.019,.042),'#B59165')
        for n in [-1,1]:
            ball('Button hole',(i*.361+n*.012,-.583,.395),(.006,.004,.009),'#655343')
    for i in range(19):
        u=(i-9)/9
        ring=torus('Curb link',(u*.592,-.593+.080*u*u,.69+.177*u*u),.041,.011,GOLD,(PI/2,.1,(-1)**i*.48))
        ring.scale=(1.36,.77,1.)
    ball('Gold medallion',(0,-.615,.566),(.074,.025,.091),GOLD)


def tomato():
    c='#C62D28'
    hull('Tomato plush',[(.04,.29),(.10,.51),(.23,.66),(.42,.73),(.67,.77),(.98,.76),(1.28,.72),(1.52,.61),(1.72,.44),(1.85,.20),(1.87,.07)],c,.84)
    plush_arms(.805,.94,c)
    eye('L',0,-.557,1.345,.269,'#3E3933','#161616','#FFF3DD')
    open_mouth(-.675,.912,.381,.339,True)
    star('Silver star',.46,-.43,1.42,.090,'#C9C8C2')
    for z,r,w,col in [(.412,.74,.081,'#56372B'),(.354,.73,.014,'#987B61'),(.473,.754,.014,'#9B7960')]:
        tube('Leather belt',ring_points(r,r*.85,z),w,col)
    for a in [-.98,-.49,0,.49,.98,1.55,2.16,2.75,3.4,4.0,4.6]:
        ball('Belt stud',(.818*math.sin(a),-.706*math.cos(a),.411),(.046,.040,.047),'#CBC2AE')


def onyx():
    c='#0A090A'
    hull('Onyx plush',[(.045,.22),(.095,.45),(.22,.61),(.41,.70),(.61,.735),(.82,.73),(1.02,.68),(1.21,.605),(1.43,.475),(1.65,.32),(1.84,.18),(1.97,.073),(1.99,.02)],c,.86)
    plush_arms(.769,.84,c)
    for s,x in [('L',-.244),('R',.244)]:
        eye(s,x,-.520,1.11,.15,'#184E48','#102E2E','#142929',True)
    curl_mouth(-.617,.88,'#888585',.111)
    for i in range(56):
        a=TAU*i/56
        r=.722
        x=r*math.sin(a)
        z=.676-x*.42-.10*math.cos(a)
        if z>.85: r-=.045*(z-.85)
        ball('Silver sling bead',(r*math.sin(a),-r*.89*math.cos(a),z),(.029,.029,.029),'#B8B8B4')
    star('Sling charm',-.529,-.463,.94,.061,'#DFDDD5')


def aviator():
    c='#EFA638'
    hull('Aviator plush',[(.09,.12),(.135,.34),(.24,.53),(.44,.68),(.66,.752),(.90,.751),(1.12,.695),(1.31,.59),(1.44,.46),(1.49,.24)],c,.81)
    plush_arms(.78,.704,c,.163)
    for s,x in [('L',-.205),('R',.205)]:
        eye(s,x,-.566,.895,.143,'#24A8BC','#17434B')
        tube('Brow',[(x-.093,-.53,1.103),(x-.045,-.544,1.132),(x+.031,-.54,1.143),(x+.077,-.531,1.131)],.018,'#916238')
    open_mouth(-.648,.632,.179,.156)
    for z,r,w,col in [(1.236,.65,.061,'#71442F'),(1.19,.682,.013,'#B77A42'),(1.276,.639,.014,'#B77A42')]:
        tube('Goggle leather strap',ring_points(r,r*.82,z,wave=-.083),w,col)
    for sign in [-1,1]:
        x=sign*.266
        cup=ball('Flight goggle leather cup',(x,-.318,1.444),(.246,.163,.223),'#6F4727')
        cup.rotation_euler.y=sign*.17
        lens=ball('Amber lens',(x,-.425,1.493),(.201,.087,.164),'#C18026')
        lens.rotation_euler.x=-.54
        ring=torus('Brass bezel',(x,-.440,1.503),.190,.022,GOLD,(PI/2-.52,0,sign*.115))
        ring.scale.x=1.12
        shine=ball('Reflected sky',(x-.047,-.472,1.576),(.087,.023,.023),'#F8CE78')
        shine.rotation_euler.y=-.22
        buckle=box('Strap buckle',(sign*.592,-.287,1.239),(.107,.060,.137),GOLD,.018)
        buckle.rotation_euler.y=sign*.30
        box('Buckle opening',(sign*.592,-.32,1.239),(.061,.010,.079),'#6D4530',.011)
    tube('Goggle bridge',[(-.116,-.359,1.442),(0,-.378,1.435),(.116,-.359,1.442)],.024,GOLD)


def mint():
    c='#87DF92'
    hull('Mint plush',[(.055,.28),(.10,.51),(.20,.661),(.36,.727),(.54,.748),(.82,.707),(1.06,.656),(1.30,.543),(1.49,.431),(1.58,.30),(1.625,.14)],c,.84)
    plush_arms(.735,.77,c,.163)
    eye('L',0,-.541,1.078,.261,'#AD751E','#382916')
    curl_mouth(-.606,.737,'#D68138',.122)
    # Enclosed crown wall with softly rounded, scalloped tips.
    n=64
    verts,faces=[],[]
    for j in range(4):
        for i in range(n):
            a=TAU*i/n
            peak=.5+.5*math.cos(5*a)
            rad=[.233,.282+.019*peak,.248+.019*peak,.211][j]
            z=[1.524,1.66+.104*peak,1.656+.104*peak,1.546][j]
            verts.append((rad*math.sin(a),-rad*.87*math.cos(a),z))
    for j in range(4):
        for i in range(n):
            faces.append((j*n+i,j*n+(i+1)%n,((j+1)%4)*n+(i+1)%n,((j+1)%4)*n+i))
    mesh('Little crown',verts,faces,'#E7AA39',(0,0,1.63))
    tube('Crown band',ring_points(.232,.205,1.537),.018,'#F3C057')


BUILDERS = {'lavender':lavender, 'coral':coral, 'ivory':ivory, 'tomato':tomato,
            'onyx':onyx, 'aviator':aviator, 'mint':mint}


def build(id):
    bpy.context.scene["character"] = id
    BUILDERS[id]()
