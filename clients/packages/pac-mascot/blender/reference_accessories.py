"""Secondary motion of the clothes painted in the two original portraits.

Coordinates are in the 160px reference canvas. Each garment swings about a sewn
seam or fastener. Its outer envelope fades into the surrounding fur, so there
are no cut edges when the portrait is rendered on the Blender texture mesh.
"""
from dataclasses import dataclass
import math


@dataclass(frozen=True)
class Swing:
    # Fastener, free end, and size of the moving area (in source pixels).
    pivot: tuple
    end: tuple
    radius: tuple
    angle: float
    lag: float = .35


# The working photographs have separate landmarks and partially hidden clothes.
# In particular, the laptop conceals the large knit cuffs and the lower chains.
FRONT = {
    "lavender": (Swing((107, 97), (111, 125), (17, 27), .13),
                 Swing((141, 82), (143, 89), (8, 11), -.19, .8)),
    "coral": (Swing((104, 76), (106, 104), (18, 25), .14),
              Swing((90, 16), (117, 29), (21, 19), .095, .9)),
    "ivory": (Swing((79, 98), (80, 111), (10, 16), .20),
              Swing((45, 86), (56, 123), (20, 26), -.060, .7)),
    "tomato": (Swing((39, 113), (78, 117), (31, 10), .060),
               Swing((114, 48), (114, 42), (9, 10), -.14, .8)),
    "onyx": (Swing((33, 78), (72, 111), (31, 22), .055),
             Swing((125, 124), (98, 120), (25, 13), -.076, .85)),
    "aviator": (Swing((40, 59), (80, 42), (35, 20), .070),
                Swing((124, 58), (98, 42), (18, 19), -.060, .7)),
    "mint": (Swing((80, 39), (79, 22), (25, 19), .13),),
    "moss": (Swing((116, 84), (114, 105), (14, 22), .15),
             Swing((49, 53), (42, 75), (12, 21), -.075, .8)),
    "diver": (Swing((105, 74), (119, 77), (14, 12), .13),
              Swing((80, 92), (80, 103), (9, 13), -.14, .9)),
    "matcha": (Swing((78, 59), (37, 65), (29, 16), -.067),
               Swing((87, 59), (127, 62), (29, 16), .056, .85)),
    "lemon": (Swing((81, 52), (67, 27), (32, 26), .077),
              Swing((101, 52), (125, 56), (18, 13), .060, .85)),
    "berry": (Swing((78, 110), (47, 118), (22, 17), -.071),
              Swing((80, 118), (108, 128), (26, 19), .072, .85)),
    "beret": (Swing((78, 50), (40, 63), (27, 18), -.084),
              Swing((90, 39), (107, 30), (21, 16), .082, .85)),
    "bucket": (Swing((78, 59), (30, 65), (29, 18), -.067),
               Swing((85, 59), (132, 68), (26, 18), .068, .85)),
}

WORK = {
    "lavender": (Swing((99, 79), (107, 88), (19, 12), .14),
                 Swing((132, 61), (136, 72), (9, 13), -.18, .85)),
    "coral": (Swing((101, 68), (102, 89), (15, 20), .14),
              Swing((88, 15), (115, 27), (19, 17), .100, .9)),
    "ivory": (Swing((53, 80), (79, 91), (25, 11), .068),
              Swing((81, 88), (81, 98), (10, 13), .17, .75)),
    "tomato": (Swing((39, 89), (73, 92), (30, 8), .054),
               Swing((115, 41), (115, 34), (9, 10), -.14, .8)),
    "onyx": (Swing((29, 72), (47, 87), (18, 16), .095),
             Swing((48, 86), (67, 93), (20, 12), .068, .85)),
    "aviator": (Swing((35, 42), (72, 24), (34, 18), .070),
                Swing((122, 42), (96, 25), (18, 17), -.060, .7)),
    "mint": (Swing((79, 32), (79, 16), (23, 17), .130),),
    "moss": (Swing((112, 73), (111, 85), (13, 15), .17),
             Swing((49, 42), (45, 62), (11, 18), -.075, .8)),
    "diver": (Swing((102, 56), (119, 60), (14, 11), .125),
              Swing((78, 71), (78, 82), (9, 13), -.14, .9)),
    "matcha": (Swing((78, 52), (37, 57), (27, 15), -.067),
               Swing((87, 52), (126, 54), (27, 15), .056, .85)),
    "lemon": (Swing((80, 42), (68, 19), (31, 24), .077),
              Swing((102, 42), (125, 46), (18, 13), .060, .85)),
    "berry": (Swing((77, 85), (45, 88), (22, 12), -.068),
              Swing((80, 86), (109, 91), (24, 12), .062, .85)),
    "beret": (Swing((78, 45), (40, 57), (27, 18), -.084),
              Swing((89, 36), (106, 28), (21, 16), .082, .85)),
    "bucket": (Swing((77, 47), (30, 53), (28, 16), -.067),
               Swing((85, 46), (131, 55), (27, 17), .068, .85)),
}

def accessory_displacement(actor, state, frame, controls=None):
    """Return local pixel offsets. The combined sampler pins the laptop rim."""
    t = frame % 24 / 24
    strength = max(0., min(1.5, float((controls or {}).get("accessories", 1.))))
    if not t or not strength or state == "offline":
        return lambda x, y: (0., 0.)

    work = state in ("running", "computerRunning", "controllingComputer")
    phase = t * math.tau
    gain = {"idle": .82, "thinking": .87, "needYou": 1.05,
            "done": 1.14, "error": .87}.get(state, .94)
    joints = []
    for joint in (WORK if work else FRONT)[actor]:
        lag = joint.lag
        # Phase-shifted, zero-start pendulum. Work adds a small, quicker rebound
        # following the taps. Slower fabric motion stays visible at avatar size.
        wave = math.sin(phase-lag) + math.sin(lag)
        if work:
            rate = 3 if state == "running" else 2
            tap = math.sin(rate*phase - lag*.65) + math.sin(lag*.65)
            wave = .75*wave + .33*tap
        theta = joint.angle * strength * gain * wave / (1 + .5*math.sin(lag))
        cx, cy = joint.end
        rx, ry = joint.radius
        ax, ay = joint.pivot
        joints.append((cx,cy,1/rx,1/ry,ax,ay,math.cos(theta)-1,math.sin(theta)))

    def offset(x, y):
        dx = dy = 0.
        for cx,cy,ix,iy,ax,ay,cm,si in joints:
            distance = ((x-cx)*ix)**2 + ((y-cy)*iy)**2
            if distance >= 1:
                continue
            # Ease over the full radius to retain the ordering of neighbouring
            # mesh vertices even at maximum amplitude and during a hand gesture.
            fade = 1-math.sqrt(distance)
            fade = fade*fade*(3-2*fade)
            dx += ((x-ax)*cm - (y-ay)*si)*fade
            dy += ((x-ax)*si + (y-ay)*cm)*fade
        return dx,dy

    return offset
