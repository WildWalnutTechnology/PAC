# /// script
# requires-python = ">=3.10"
# dependencies = ["Pillow>=10", "numpy", "opencv-python-headless"]
# ///
"""Build the editable cast and the transparent sprites used by PAC App.

Run with uv run render.py or Python 3 with Pillow, NumPy and OpenCV. Blender 5.2 must be installed. Use --help for options.
"""

import argparse
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from PIL import Image
from reference_assets import PREFIXES, STATES, bake, prepare

HERE = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--blender",
        default=shutil.which("blender")
        or "/Applications/Blender.app/Contents/MacOS/Blender",
    )
    parser.add_argument(
        "--characters", nargs="+", choices=PREFIXES, default=list(PREFIXES)
    )
    parser.add_argument(
        "--states",
        nargs="+",
        choices=STATES,
        default=STATES,
        help="Only redraw these performances",
    )
    parser.add_argument("--assets", type=Path, default=HERE.parent / "src/cast/assets")
    parser.add_argument(
        "--scenes", type=Path, required=True, help="Directory for editable .blend files"
    )
    parser.add_argument(
        "--yaw", type=float, default=7, help="Camera azimuth in degrees from front"
    )
    parser.add_argument(
        "--pitch", type=float, default=8, help="Camera elevation in degrees"
    )
    parser.add_argument("--samples", type=int, default=24)
    parser.add_argument(
        "--volume-only",
        action="store_true",
        help="Render the reconstructed 3D view instead of the original-art front view",
    )
    parser.add_argument(
        "--front-dir", type=Path, default=Path.home() / "Documents/PAC-BOT"
    )
    parser.add_argument(
        "--computer-zip", type=Path, default=Path.home() / "Documents/bot用电脑.zip"
    )
    args = parser.parse_args()
    args.scenes.mkdir(parents=True, exist_ok=True)
    if not args.volume_only:
        with tempfile.TemporaryDirectory() as tmp:
            art = Path(tmp) / "reference"
            prepare(args.characters, args.front_dir, args.computer_zip, art)
            for actor in args.characters:
                # A single still is sufficient to build the editable volume rig.
                subprocess.run(
                    [
                        args.blender,
                        "--factory-startup",
                        "-b",
                        "-t",
                        "6",
                        "--python-exit-code",
                        "1",
                        "-P",
                        str(HERE / "scene.py"),
                        "--",
                        actor,
                        tmp,
                        tmp,
                        str(args.yaw),
                        str(args.pitch),
                        str(args.samples),
                        "offline",
                    ],
                    check=True,
                )
                output = args.scenes.resolve() / f"{actor}.blend"
                subprocess.run(
                    [
                        args.blender,
                        "--factory-startup",
                        "-b",
                        str(Path(tmp) / output.name),
                        "--python-exit-code",
                        "1",
                        "-P",
                        str(HERE / "reference_scene.py"),
                        "--",
                        actor,
                        str(art),
                        str(output),
                    ],
                    check=True,
                )
                bake(actor, args.states, art, args.assets / actor)
        return
    for character in args.characters:
        dest = args.assets / character
        dest.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory() as tmp:
            # The renderer uses no workstation startup file, add-ons or current scene.
            subprocess.run(
                [
                    args.blender,
                    "--factory-startup",
                    "-b",
                    "-t",
                    "6",
                    "--python-exit-code",
                    "1",
                    "-P",
                    str(HERE / "scene.py"),
                    "--",
                    character,
                    tmp,
                    str(args.scenes.resolve()),
                    str(args.yaw),
                    str(args.pitch),
                    str(args.samples),
                    *args.states,
                ],
                check=True,
            )
            for state in args.states:
                columns, rows = (1, 1) if state == "offline" else (6, 4)
                sheet = Image.new("RGBA", (160 * columns, 160 * rows))
                for index in range(columns * rows):
                    with Image.open(Path(tmp) / f"{state}-{index}.png") as im:
                        sheet.paste(
                            im, (160 * (index % columns), 160 * (index // columns))
                        )
                        if state == "idle" and index == 0:
                            im.save(dest / "portrait.webp", quality=88, method=6)
                temp = dest / f".{state}.webp"
                sheet.save(temp, quality=84, method=5)
                os.replace(temp, dest / f"{state}.webp")


if __name__ == "__main__":
    main()
