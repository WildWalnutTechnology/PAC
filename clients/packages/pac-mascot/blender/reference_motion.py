"""Forward warp of the original artwork, shared by the atlas baker and Blender rig.

Landmarks use the 160 px portrait canvas. The alpha > 70 bounds of each source
are fitted inside a centred 144 px square without changing its aspect ratio.
Screen y grows downwards. Work portraits have their own landmarks because the
photographs of the seated characters use different framing from the idle views.
"""

from dataclasses import dataclass
import math

from reference_accessories import accessory_displacement


@dataclass(frozen=True)
class Portrait:
    # Eyes share y and radii within one reference. The diver's rigid mask keeps
    # its shape; only the iris inside the lens is included in the eye envelope.
    eyes: tuple
    mouth: tuple
    paws: tuple
    desk: float = 160


def portrait(eye_x, eye_y, eye_width, eye_height, mouth, paws, desk=160):
    return Portrait(tuple((x, eye_y, eye_width, eye_height) for x in eye_x), mouth, paws, desk)


FRONT = {
    "lavender": portrait((62, 97), 66, 11, 11, (80, 87), ((20, 76), (141, 76))),
    "coral": portrait((79,), 77, 22, 23, (80, 107), ((26, 85), (134, 85))),
    "ivory": portrait((59, 101), 65, 16, 4, (81, 77.6), ((19, 81), (141, 81))),
    "tomato": portrait((80,), 50, 19, 19, (80, 85), ((20, 79), (141, 79))),
    "onyx": portrait((62, 101), 70, 11, 11, (80, 89), ((21, 92), (140, 92))),
    "aviator": portrait((65, 95), 81, 9, 10, (80, 101), ((20, 88), (140, 88))),
    "mint": portrait((80,), 71, 19, 20, (80, 98), ((20, 91), (140, 91))),
    "moss": portrait((67, 95), 67, 9, 9, (80, 86), ((20, 87), (140, 87))),
    "diver": portrait((79,), 65, 13, 13, (80, 101.5), ((20, 88), (140, 88))),
    "matcha": portrait((80,), 76, 17, 8, (80, 96), ((20, 89), (140, 89))),
    "lemon": portrait((80,), 71, 17, 17, (80, 97), ((23, 89), (138, 89))),
    "berry": portrait((80,), 73, 13.5, 13.5, (82, 97.3), ((21, 73), (140, 73))),
    "beret": portrait((65, 96), 78, 9, 10, (80, 92), ((21, 88), (139, 88))),
    "bucket": portrait((65, 96), 82, 9, 9, (80, 97), ((20, 90), (140, 90))),
}


WORK = {
    "lavender": portrait((64, 95), 56, 9, 9, (79, 72.5), ((33, 89), (124, 89)), 92),
    "coral": portrait((79,), 69, 18, 18, (80, 93), ((37, 95), (123, 95)), 101),
    "ivory": portrait((60, 102), 56, 14, 3, (80, 68), ((31, 92), (125, 92)), 102),
    "tomato": portrait((80,), 39, 19, 19, (80, 70), ((30, 84), (129, 84)), 96),
    "onyx": portrait((63, 97), 65, 10, 10, (81, 79.5), ((35, 89), (124, 89)), 97),
    "aviator": portrait((65, 95), 62, 9, 9, (80, 81), ((32, 87), (125, 87)), 92),
    "mint": portrait((80,), 62, 17, 17, (80, 85), ((32, 88), (124, 88)), 93),
    "moss": portrait((67, 93), 55, 8, 8, (80, 73), ((34, 90), (125, 90)), 96),
    "diver": portrait((79,), 47, 12, 12, (80, 81.8), ((35, 86), (123, 86)), 95),
    "matcha": portrait((80,), 68, 15, 8, (80, 85), ((34, 90), (124, 90)), 97),
    "lemon": portrait((80,), 63, 15, 15, (80, 85), ((36, 89), (122, 89)), 97),
    "berry": portrait((80,), 59, 12, 12, (81, 79.3), ((33, 91), (125, 91)), 97),
    "beret": portrait((65, 95), 74, 8, 9, (80, 87), ((34, 90), (125, 90)), 96),
    "bucket": portrait((67, 94), 66, 8, 8, (80, 80), ((36, 88), (123, 88)), 95),
}


WORK_STATES = ("running", "computerRunning", "controllingComputer")


def _falloff(x, y, rx, ry):
    radius = 1 - (x / rx) ** 2 - (y / ry) ** 2
    return radius * radius if radius > 0 else 0.0


def _clamp01(x):
    return min(1.0, max(0.0, x))


def _squeeze_eyes(x, y, eyes, closure):
    """Compress the iris and draw adjacent fur into the lid, keeping its rim continuous."""
    for cx, cy, rx, ry in eyes:
        dx = (x - cx) / rx
        if abs(dx) >= 1.26:
            continue
        dy = y - cy
        radius = math.hypot(dx, dy / ry)
        if radius >= 1.26:
            continue
        fade = _clamp01((1.26 - radius) / .33)
        fade = fade * fade * (3 - 2 * fade)
        y -= closure * fade * dy
    return y


def lid_weight(state, frame, controls=None):
    """Mix in the original-textured closed lid as the eyelids meet."""
    if state == "offline":
        return 1.0
    if state in WORK_STATES:
        return 0.0
    blink = max(0.0, 1 - abs(frame % 24 - 15) / 1.85)
    strength = max(0., min(1.5, (controls or {}).get("blink", 1.)))
    blend = _clamp01((blink * strength - .28) / .66)
    return blend * blend * (3 - 2 * blend)


# Half-width, half-height of the painted lips, followed by their seated sizes.
# The two portraits are independent paintings. Tomato's teeth sit in a wide
# mouth; Diver instead breathes through the small port below its optical mask.
LIP_SIZE = {
    "lavender": (9.1, 3.1, 8.2, 2.8),
    "coral": (10.4, 5.7, 8.9, 4.7),
    "ivory": (7.0, 1.4, 6.7, 1.3),
    "tomato": (27.4, 13.5, 27.1, 12.0),
    "onyx": (9.0, 3.0, 8.5, 2.6),
    "aviator": (13.4, 8.8, 13.3, 8.6),
    "mint": (9.6, 3.4, 9.1, 3.0),
    "moss": (16.8, 5.7, 15.3, 5.0),
    "diver": (5.3, 5.4, 5.1, 5.3),
    "matcha": (7.7, 1.4, 7.2, 1.3),
    "lemon": (8.1, 2.6, 7.2, 2.2),
    "berry": (9.0, 4.0, 7.6, 3.5),
    "beret": (7.8, 2.2, 7.2, 2.0),
    "bucket": (7.5, 2.2, 6.7, 2.0),
}


def _ease(t):
    t = _clamp01(t)
    return t * t * (3 - 2 * t)


def _mouth_sampler(actor, state, points, phase, strength):
    """Rig the original mouth corners and jaw. Displacements use source pixels."""
    if strength <= 0:
        return lambda x, y: (0., 0.)
    cx, cy = points.mouth
    working = state in WORK_STATES
    offset = 2 if working else 0
    rx, ry = LIP_SIZE[actor][offset:offset+2]
    angle = phase * math.tau
    pulse = .5 - .5 * math.cos(angle)
    beat = .5 - .5 * math.cos(2 * angle)
    parted = ry > 3.6
    # Width, jaw travel, smile curvature, and sideways pucker are independent.
    # Express travel in pixels so a thin embroidered line also visibly flexes.
    if state == "idle":
        spread = -.15*pulse
        jaw = (-.68*ry if parted else 1.7)*pulse
        smile, aside = 2.2*pulse, .38*math.sin(angle)
    elif state == "thinking":
        spread, jaw = -.19 - .09*pulse, (-.72*ry if parted else .85)*(.6+.4*pulse)
        smile, aside = -.9 - .9*pulse, 1.5 + 1.2*pulse
    elif working:
        tap = .78*pulse + .22*beat if state == "running" else pulse
        if state == "controllingComputer":
            tap = .72*pulse + .28*(.5-.5*math.cos(3*angle))
        spread = -.19*tap
        jaw = (-.84*ry if parted else 1.9)*tap
        smile, aside = -1.8*tap, .80*math.sin(angle)
    elif state == "needYou":
        spread = -.18 - .15*beat
        jaw = (max(1.7, .52*ry) + max(1.7, .52*ry)*beat)
        smile, aside = -1.7 - 1.1*beat, .32*math.sin(angle)
    elif state == "done":
        spread, jaw = .10 + .14*pulse, .65*ry*pulse if parted else .65*pulse
        smile, aside = 2.2 + 2.4*pulse, 0.
    elif state == "error":
        spread, jaw = -.15 - .08*pulse, max(1.9, .64*ry)*(.5 + .5*pulse)
        smile, aside = -2.1 - 1.7*pulse, -.7*math.sin(angle)
    else:
        spread, jaw, smile, aside = -.18, -.9*ry, -.65, 0.

    spread *= strength
    jaw *= strength
    smile *= strength
    aside *= strength
    if actor == "diver":
        # Actuate the central breathing opening independently from the metal mask.
        # Preserve the hard outer rim and the single large optical eye above it.
        aperture = {
            "idle": .46*pulse, "thinking": -.22 - .17*pulse, "running": .49*pulse,
            "computerRunning": .43*pulse, "controllingComputer": .40*pulse,
            "needYou": .26 + .32*beat, "done": .27 + .27*pulse,
            "error": .34+.20*pulse, "offline": -.41,
        }[state] * strength

        gain_at_center = max(-.76, 2.3*aperture)

        def valve(x, y):
            dx, dy = x-cx, y-cy
            r = math.hypot(dx/rx, dy/ry)
            # The rim is fixed with a continuous slope. For the supported
            # aperture range, radius grows strictly from the centre to the rim.
            gain = gain_at_center * max(0., 1 - r / 1.04)**2
            return dx*gain, dy*gain
        return valve

    # Apply two one-dimensional maps in sequence: a corner-to-corner stretch,
    # followed by the jaw in its new horizontal coordinates. The interpolated
    # displacement of each interval falls by at most .52 of its length. Since
    # smoothstep has peak slope 1.5, neither map can collapse a skin interval.
    side = max(rx, 9.)
    upper = 9.
    tail = max(15., 1.7*ry)
    corner_travel = min(4.5, .52*side)
    left = min(corner_travel, max(-corner_travel, aside - spread*rx))
    right = min(corner_travel, max(-corner_travel, aside + spread*rx))
    right = max(left-1.04*rx, right)

    def lips(x, y):
        dx, dy = x-cx, y-cy
        if abs(dx) >= rx+side or dy <= -ry-upper or dy >= ry+tail:
            return 0., 0.
        if dx < -rx:
            shift = left * _ease((dx+rx+side)/side)
        elif dx <= rx:
            shift = left + (right-left)*_ease((dx+rx)/(2*rx))
        else:
            shift = right * (1-_ease((dx-rx)/side))
        if dy < -ry:
            shift *= _ease((dy+ry+upper)/upper)
        elif dy > ry:
            shift *= 1-_ease((dy-ry)/tail)
        lateral = abs(dx+shift)
        corners = min(1., (lateral/rx)**2)
        lip_top = max(-.52*upper, smile*(.38-.86*corners))
        lip_bottom = min(.52*tail, max(lip_top-1.04*ry, lip_top+jaw))
        if dy < -ry:
            travel = lip_top * _ease((dy+ry+upper)/upper)
        elif dy <= ry:
            travel = lip_top + (lip_bottom-lip_top)*_ease((dy+ry)/(2*ry))
        else:
            travel = lip_bottom * (1-_ease((dy-ry)/tail))
        fade = 1-_ease((lateral-rx)/side)
        return shift, travel*fade
    return lips


def sampler(actor, state, frame, controls=None):
    """Build a point sampler once for a frame, suitable for a grid or texture mesh."""
    knobs = controls or {}
    def amount(key):
        return max(0.0, min(1.5, float(knobs.get(key, 1.0))))

    phase = (frame % 24) / 24
    working = state in WORK_STATES
    points = (WORK if working else FRONT)[actor]
    if phase == 0 and (working or state == "idle"):
        return lambda u, v: (u, v)

    angle = phase * math.tau
    wave = math.sin(angle)
    lift = .5 - .5 * math.cos(angle)
    breath = amount("breath") * lift
    gesture = amount("gesture")
    mouth = _mouth_sampler(actor, state, points, phase, amount("mouth"))
    accessory = accessory_displacement(actor, state, frame, knobs)
    # One nearly closed sample in a 3.2 s idle loop, with adjacent half lids.
    blink = max(0.0, 1 - abs(phase * 24 - 15) / 1.85)
    closure = min(.955, blink * amount("blink") * .955)
    if working:
        left, right = points.paws
        rate = 3 if state == "running" else 2
        press = math.sin(rate * angle) * amount("typing")
        if state == "controllingComputer":
            left_tap, right_tap = .38 * press, -2.8 * press
        else:
            left_tap, right_tap = 2.65 * press, -2.65 * press
        gaze = .42 * math.sin(2 * angle)

        def desk_pose(u, v):
            x, y = u * 160, v * 160
            margin = points.desk - 2 - y
            if margin <= 0:
                return u, v
            # Pin the hand where it meets the lid. Each wrist moves through the
            # fur on its own side, while a soft head nod follows the keystrokes.
            mx, my = mouth(x, y)
            ax, ay = accessory(x, y)
            arm = (left_tap * _falloff(x-left[0], y-left[1], 17, 16)
                   + right_tap * _falloff(x-right[0], y-right[1], 17, 16))
            weight = _clamp01(margin / 7)
            head = _clamp01(margin / 31)
            return ((x + (mx+ax)*weight + .30 * wave * head) / 160,
                    (y + (my+ay+arm) * weight + (gaze - .75 * breath) * head) / 160)
        return desk_pose

    if state == "offline":
        closure, breath = .955, 0
    elif state == "done":
        closure = max(closure, .22 + .15 * lift)
    elif state == "error":
        closure = max(closure, .15)
    elif state == "thinking":
        closure = max(closure, .12)

    closure *= 1 - lid_weight(state, frame, knobs)
    if actor == "berry":
        # The painted monocle rim and the reflection on the upper left remain
        # fixed. Only the iris and sclera visible through the glass can squint.
        closure *= .78
    roll = {"thinking": -.065, "needYou": .035, "done": -.022, "error": .055,
            "offline": .075}.get(state, 0) * gesture
    roll += gesture * wave * (.017 if state in ("thinking", "needYou", "done") else .006)
    cosine, sine = math.cos(roll), math.sin(roll)
    hop = 3.6 * lift * gesture if state == "done" else 0
    right_x, right_y = points.paws[1]
    ask = state == "needYou"
    think = state == "thinking"
    smile = state == "done"
    worry = state == "error"
    hand_up = ((7.0 + 2.8 * wave) if ask else (5.0 + lift) if think else 0) * gesture
    hand_in = (-6.2 if think else 1.5 if ask else 0) * gesture
    sx = 1 - .009 * breath
    sy = 1 + .016 * breath - (.034 if state == "offline" else .020 * lift if worry else 0)

    def free_pose(u, v):
        x, y = u * 160, v * 160
        ax, ay = accessory(x, y)
        x, y = x+ax, y+ay
        if closure:
            if actor == "diver":
                # This character has a glass camera lens. Its aperture contracts
                # radially within the inner silver ring instead of folding the ring.
                dx, dy = x - 79.5, y - 65.3
                weight = _falloff(dx, dy, 13, 13) * closure * .76
                x -= dx * weight
                y -= dy * weight
            elif actor == "matcha":
                # The upper lid rests against the baseball cap. Slide the visible
                # half-eye up to this fixed seam, drawing green fleece from below.
                span = abs(x-80) / 19.5
                if span < 1 and y > 72:
                    depth = y - 72
                    reach = 18 * math.sqrt(1 - span*span)
                    if depth < reach + 6:
                        pull = min(depth, reach * _clamp01((reach + 6 - depth) / 6))
                        y -= closure * _clamp01((1-span)/.15) * pull
            else:
                y = _squeeze_eyes(x, y, points.eyes, closure)
        mx, my = mouth(x, y)
        x, y = x+mx, y+my
        if hand_up:
            paw = _falloff(x-right_x, y-right_y, 28, 29)
            x += hand_in * paw
            y -= hand_up * paw
        if smile:
            lp, rp = points.paws
            left = _falloff(x-lp[0], y-lp[1], 26, 24)
            right = _falloff(x-rp[0], y-rp[1], 26, 24)
            y -= (2.5 + 3.0 * lift) * (left + right) * gesture
        x = (x-80) * sx
        y = (y-144) * sy + 60
        return ((80 + cosine*x - sine*y) / 160, (84 + sine*x + cosine*y - hop) / 160)
    return free_pose


def pose(actor, state, frame, u, v, controls=None):
    return sampler(actor, state, frame, controls)(u, v)
