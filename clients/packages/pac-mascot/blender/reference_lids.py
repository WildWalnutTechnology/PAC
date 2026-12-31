"""Paint closed eyelids from the plush and glass pixels of each original portrait."""

from dataclasses import dataclass
import math

from PIL import Image


@dataclass(frozen=True)
class Lids:
    # Coordinates in the 160-pixel normalized artwork (not the input photograph).
    x: tuple[float, ...]
    y: float
    rx: float
    ry: float
    fabric: tuple[float, float]
    ink: tuple[int, int, int]
    shape: str = "round"


LIDS = {
    "lavender": Lids((62.6, 97.2), 66.7, 13.6, 13.6, (80, 46), (77, 46, 92)),
    "coral": Lids((79.8,), 76.8, 24.6, 24.5, (48, 77), (112, 50, 38)),
    "ivory": Lids((58.1, 101.9), 65.5, 17.0, 4.8, (80, 59), (114, 94, 82), "narrow"),
    "tomato": Lids((79.6,), 51.2, 20.7, 20.6, (52, 57), (100, 25, 29)),
    "onyx": Lids((62.0, 97.7), 71.2, 12.5, 12.5, (79, 54), (95, 95, 94)),
    "aviator": Lids((64.8, 95.7), 81.9, 10.2, 10.2, (80, 75), (96, 63, 26)),
    "mint": Lids((79.9,), 71.0, 20.9, 21.0, (50, 75), (53, 98, 51)),
    "moss": Lids((65.0, 94.9), 67.1, 10.4, 10.6, (80, 60), (56, 66, 27)),
    "diver": Lids((79.7,), 65.8, 21.4, 21.2, (64, 105), (23, 40, 55), "glass"),
    "matcha": Lids((80.1,), 72.4, 20.0, 17.8, (53, 77), (73, 86, 37), "half"),
    "lemon": Lids((80.0,), 71.9, 19.7, 18.8, (52, 76), (120, 104, 44)),
    "berry": Lids((78.3,), 73.3, 17.3, 16.2, (50, 71), (70, 31, 49), "glass"),
    "beret": Lids((64.6, 95.5), 78.0, 10.0, 10.7, (80, 67), (77, 75, 86)),
    "bucket": Lids((63.9, 95.9), 82.5, 10.2, 10.0, (80, 74), (111, 79, 32)),
}


def _smooth(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def _fabric(width, height, source, scale, center):
    """Quilt small overlapping samples without reflecting the direction of the nap."""
    import random
    swatch = max(9, round(10 * scale))
    patch = max(5, round(5 * scale))
    overlap = max(2, patch // 4)
    stride = patch - overlap
    x0 = round(center[0] * scale) - swatch // 2
    y0 = round(center[1] * scale) - swatch // 2
    rng = random.Random(4603)
    texture = Image.new("RGB", (width, height))
    edge = Image.new("L", (patch, patch))
    edge.putdata([round(255 * _smooth(min(x, y) / overlap))
                  for y in range(patch) for x in range(patch)])
    for y in range(-overlap, height, stride):
        for x in range(-overlap, width, stride):
            left = x0 + rng.randrange(swatch - patch + 1)
            top = y0 + rng.randrange(swatch - patch + 1)
            sample = source.crop((left, top, left + patch, top + patch)).convert("RGB")
            texture.paste(sample, (x, y), edge)
    return texture


def closed_art(actor, idle_image):
    """Return an opaque-lid version of the RGBA art. The source alpha is unchanged."""
    original = idle_image.convert("RGBA")
    width, height = original.size
    if width != height:
        raise ValueError("The eyelid artwork requires a square normalized portrait")
    s = width / 160
    out = original.copy()
    src, dst = original.load(), out.load()
    lid = LIDS[actor]
    pad = math.ceil((max(lid.rx, lid.ry) + 3) * s)
    texture = _fabric(2 * pad + 3, 2 * pad + 3, original, s, lid.fabric).load()
    for cx in lid.x:
        cy = lid.y
        pad_x, pad_y = lid.rx + 2, lid.ry + 2
        for iy in range(max(0, int((cy - pad_y) * s)), min(height, math.ceil((cy + pad_y) * s))):
            v = (iy + .5) / s - cy
            for ix in range(max(0, int((cx - pad_x) * s)), min(width, math.ceil((cx + pad_x) * s))):
                u = (ix + .5) / s - cx
                dx, dy = u / lid.rx, v / lid.ry
                radius = math.hypot(dx, dy)
                feather = .044 if lid.shape == "glass" else .081
                coverage = _smooth((1 + feather - radius) / feather)
                if lid.shape == "half":
                    # Keep the sculpted upper eyelid directly under the cap.
                    coverage *= _smooth(v + 1)
                if not coverage:
                    continue

                fabric = texture[ix - round(cx*s) + pad, iy - round(cy*s) + pad]
                if lid.shape == "half":
                    seam_y = (.32 + .14 * (1 - dx * dx)) * lid.ry
                else:
                    seam_y = (.06 + .16 * (1 - dx * dx)) * lid.ry
                distance = v - seam_y
                gain = 1.015 - .058 * max(0, dy) - .022 * dx
                # Soft eyelid fold. The tapered seam has a narrower warm highlight
                # beneath it so the resting lid still reads at a 24 px avatar size.
                half_length = .78 if lid.shape == "glass" else .86
                taper = _smooth((half_length - abs(dx)) / .14)
                thickness = (.62 + .020 * lid.rx) * taper
                crease = taper * _smooth((thickness + .32 - abs(distance)) / .62)
                gain += .045 * math.exp(-((distance - 1.35) / .75) ** 2) * taper
                if lid.shape == "glass":
                    # Apply an interior edge shade and carry the original lens
                    # glints onto the closed eye without painting its metal rim.
                    gain *= 1 - .17 * radius ** 5
                color = [ch * gain * (1 - crease) + ink * crease
                         for ch, ink in zip(fabric[:3], lid.ink)]
                if lid.shape == "glass":
                    # The curved glass keeps its cool veil and directional glint.
                    # Localize the reflection to the original highlight inside the
                    # ring; the white sclera surrounding that highlight is covered.
                    gx, gy = dx + .53, dy + .65
                    along = .82 * gx - .57 * gy
                    across = .57 * gx + .82 * gy
                    radius_glint = math.hypot(along / .44, across / .13)
                    glint = _smooth((1 - radius_glint) / .40) * .73
                    haze = .075 + .16 * math.exp(-2.6 * (along*along + 3*across*across))
                    color = [c*(1-haze) + tint*haze for c,tint in zip(color, (144,160,181))]
                    color = [c*(1-glint) + highlight*glint
                             for c,highlight in zip(color, (231,238,244))]
                base = src[ix, iy]
                dst[ix, iy] = tuple(max(0, min(255, round(orig + coverage * (new-orig))))
                                    for orig, new in zip(base[:3], color)) + (base[3],)
    return out
