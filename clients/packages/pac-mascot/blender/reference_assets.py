"""Build the original-art front view used by the Electron avatars and Blender."""

import argparse
from pathlib import Path
from zipfile import ZipFile

from PIL import Image, ImageDraw

PREFIXES = {
    "lavender": "薰衣草",
    "coral": "珊瑚橙",
    "ivory": "奶油白",
    "tomato": "番茄红",
    "onyx": "墨黑",
    "aviator": "姜黄",
    "mint": "薄荷",
    "moss": "苔绿",
    "diver": "海蓝",
    "matcha": "抹茶",
    "lemon": "淡柠",
    "berry": "莓红",
    "beret": "雾蓝",
    "bucket": "鹅黄",
}
WORKING = {"running", "computerRunning", "controllingComputer"}
BADGES = ("thinking", "needYou", "done", "error", "offline")
STATES = (
    "idle",
    "thinking",
    "running",
    "computerRunning",
    "controllingComputer",
    "needYou",
    "done",
    "error",
    "offline",
)
SIZE = 160


def normalize(image, size):
    """Preserve the reference RGB and alpha, including the translucent fleece tips."""
    image = image.convert("RGBA")
    bounds = image.getchannel("A").point(lambda a: 255 if a > 70 else 0).getbbox()
    if bounds is None:
        raise ValueError("The reference image has no visible pixels")
    crop = image.crop(bounds)
    factor = size * 0.9 / max(crop.size)
    resized = crop.resize(
        (round(crop.width * factor), round(crop.height * factor)),
        Image.Resampling.LANCZOS,
    )
    canvas = Image.new("RGBA", (size, size))
    canvas.paste(resized, ((size - resized.width) // 2, (size - resized.height) // 2))
    return canvas


def badge(state, size):
    """Small, separate status props leave the character's original marks intact."""
    layer = Image.new("RGBA", (size, size))
    draw = ImageDraw.Draw(layer)
    scale = size / SIZE

    def oval(bounds, fill):
        draw.ellipse(tuple(round(p * scale) for p in bounds), fill=fill)

    def stroke(points, fill, width=1.8):
        draw.line(
            [(round(x * scale), round(y * scale)) for x, y in points],
            fill=fill,
            width=max(1, round(width * scale)),
            joint="curve",
        )

    if state == "thinking":
        for bounds in ((130, 37, 133, 40), (133, 31, 139, 37), (133, 12, 154, 32)):
            oval(bounds, "#e4e7f8")
        for x in (138, 143, 148):
            oval((x, 21, x + 1.9, 23), "#575575")
        return layer
    bg, ink = {
        "done": ("#b5f1ce", "#245740"),
        "needYou": ("#ffe3a0", "#50391f"),
        "error": ("#ffc3b6", "#783938"),
        "offline": ("#d2d6e7", "#515975"),
    }[state]
    oval((130, 12, 153, 35), bg)
    if state == "done":
        stroke([(135, 23), (140, 28), (148, 19)], ink)
    elif state == "error":
        stroke([(137, 19), (146, 28)], ink)
        stroke([(146, 19), (137, 28)], ink)
    elif state == "offline":
        stroke([(137, 20), (146, 20), (137, 27), (146, 27)], ink)
    else:
        stroke(
            [
                (137, 20),
                (139, 18),
                (143, 18),
                (146, 20),
                (146, 22),
                (142, 25),
                (142, 26),
            ],
            ink,
        )
        oval((140.8, 28, 143, 30), ink)
    return layer


def prepare(characters, front_dir, computer_zip, art):
    from reference_lids import closed_art

    badges = art / "badges"
    badges.mkdir(parents=True, exist_ok=True)
    for state in BADGES:
        badge(state, 720).save(badges / f"{state}.png")
    with ZipFile(computer_zip) as archive:
        for actor in characters:
            prefix = PREFIXES[actor]
            front_files = list(front_dir.glob(f"*{prefix}*.png"))
            work_files = [
                n for n in archive.namelist() if prefix in n and n.endswith(".png")
            ]
            if len(front_files) != 1 or len(work_files) != 1:
                raise ValueError(
                    f"{actor} needs one matching portrait and one matching laptop picture"
                )
            front, work = front_files[0], work_files[0]
            dest = art / actor
            dest.mkdir(parents=True, exist_ok=True)
            with (
                Image.open(front) as portrait,
                archive.open(work) as stream,
                Image.open(stream) as laptop,
            ):
                for state, source in (("idle", portrait), ("running", laptop)):
                    for size, suffix in ((720, ""), (SIZE, "-160")):
                        prepared = normalize(source, size)
                        prepared.save(dest / f"{state}{suffix}.png")
                        if state == "idle" and size == 720:
                            closed_art(actor, prepared).save(dest / "closed.png")


def bake(actor, states, art, dest):
    import cv2
    import numpy as np
    from reference_motion import WORK, lid_weight, sampler

    # Project one regular texture grid. Each output pixel receives the barycentric
    # UV of the triangle covering it, even when a nearly closed eye is subpixel.
    cv2.setNumThreads(1)
    segments = 64
    grid = np.linspace(0, 1, segments + 1)
    cols, rows = np.meshgrid(grid, grid)
    uv_grid = np.stack((cols, rows), axis=-1).reshape(-1, 2).astype(np.float32)
    faces = np.arange(uv_grid.shape[0]).reshape(cols.shape)
    a, b = faces[:-1, :-1].ravel(), faces[:-1, 1:].ravel()
    c, d = faces[1:, :-1].ravel(), faces[1:, 1:].ravel()
    indices = np.concatenate((np.stack((a, c, d), axis=1), np.stack((a, d, b), axis=1)))
    uv0, uv1, uv2 = uv_grid[indices].transpose(1, 0, 2)
    src_step1, src_step2 = uv1 - uv0, uv2 - uv0
    resolution = SIZE * 2

    def render(frame_source, sample):
        vertices = np.array(
            [sample(float(u), float(v)) for u, v in uv_grid], dtype=np.float32
        )
        triangle = vertices[indices] * resolution - 0.5
        p, q, r = triangle.transpose(1, 0, 2)
        e1, e2 = q - p, r - p
        det = e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]
        if np.any(det >= 0):
            raise ValueError(f"Folded face in {actor}'s pose")
        lower = np.maximum(np.ceil(triangle.min(axis=1)).astype(int), 0)
        upper = np.minimum(np.floor(triangle.max(axis=1)).astype(int), resolution - 1)
        span = upper - lower + 1
        mapping = np.full((resolution, resolution, 2), -2, dtype=np.float32)
        for dy in range(span[:, 1].max()):
            for dx in range(span[:, 0].max()):
                tx = lower[:, 0] + dx
                ty = lower[:, 1] + dy
                x, y = tx - p[:, 0], ty - p[:, 1]
                u = (x * e2[:, 1] - y * e2[:, 0]) / det
                v = (e1[:, 0] * y - e1[:, 1] * x) / det
                inside = (
                    (tx <= upper[:, 0])
                    & (ty <= upper[:, 1])
                    & (u >= -1e-5)
                    & (v >= -1e-5)
                    & (u + v <= 1.00001)
                )
                mapping[ty[inside], tx[inside]] = (
                    uv0[inside]
                    + u[inside, None] * src_step1[inside]
                    + v[inside, None] * src_step2[inside]
                )
        warped = cv2.remap(
            frame_source,
            mapping * frame_source.shape[0] - 0.5,
            None,
            cv2.INTER_LANCZOS4,
            borderMode=cv2.BORDER_CONSTANT,
        )
        rgba = cv2.resize(warped, (SIZE, SIZE), interpolation=cv2.INTER_AREA)
        alpha = rgba[:, :, 3:4]
        rgba[:, :, :3] = np.where(
            alpha > 0.5, rgba[:, :, :3] * 255 / np.maximum(0.5, alpha), 0
        )
        return Image.fromarray(np.rint(rgba).clip(0, 255).astype("uint8"))

    dest.mkdir(parents=True, exist_ok=True)
    for state in states:
        main_pose = "running" if state in WORKING else "idle"
        source = Image.open(art / actor / f"{main_pose}-160.png").convert("RGBA")
        rgba = np.array(
            Image.open(art / actor / f"{main_pose}.png").convert("RGBA"),
            dtype=np.float32,
        )
        rgba[:, :, :3] *= rgba[:, :, 3:4] / 255
        closed = None
        if main_pose == "idle":
            closed = np.array(
                Image.open(art / actor / "closed.png").convert("RGBA"), dtype=np.float32
            )
            closed[:, :, :3] *= closed[:, :, 3:4] / 255
        signal = None
        if state in BADGES:
            signal = Image.open(art / "badges" / f"{state}.png").resize(
                (SIZE, SIZE), Image.Resampling.LANCZOS
            )
        columns, rows = (1, 1) if state == "offline" else (6, 4)
        sheet = Image.new("RGBA", (SIZE * columns, SIZE * rows))
        for frame in range(columns * rows):
            if frame == 0 and (state == "idle" or state in WORKING):
                image = source
            else:
                weight = lid_weight(state, frame)
                texture = rgba
                if weight:
                    texture = cv2.addWeighted(rgba, 1 - weight, closed, weight, 0)
                image = render(texture, sampler(actor, state, frame))
                if state in WORKING:
                    # Keep the cover, its original glow and all pixels below the hinge stable.
                    bounds = (0, WORK[actor].desk, SIZE, SIZE)
                    image.paste(source.crop(bounds), bounds)
            if signal:
                image = Image.alpha_composite(image, signal)
            sheet.paste(image, (SIZE * (frame % columns), SIZE * (frame // columns)))
        outputs = [(state, sheet)]
        if state == "idle":
            outputs.append(("portrait", source))
        for name, bitmap in outputs:
            path = dest / (name + ".webp")
            temporary = path.with_suffix(".tmp")
            bitmap.save(temporary, format="WEBP", lossless=True, exact=True, method=4)
            if state == "idle" or state in WORKING:
                with Image.open(temporary) as decoded:
                    anchor = decoded.convert("RGBA").crop((0, 0, SIZE, SIZE))
                    if anchor.tobytes() != source.tobytes():
                        raise ValueError(f"{actor}/{name}: exported first frame differs from the original artwork")
            temporary.replace(path)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--front-dir", type=Path, required=True)
    parser.add_argument("--computer-zip", type=Path, required=True)
    parser.add_argument("--art", type=Path, required=True)
    args = parser.parse_args()
    prepare(PREFIXES, args.front_dir, args.computer_zip, args.art)
