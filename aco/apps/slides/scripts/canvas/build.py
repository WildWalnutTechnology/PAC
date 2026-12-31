"""Build PAC's localized web canvas from the pinned DeckCraft release."""

import base64
import hashlib
import json
import os
import platform
import shutil
import subprocess
import tarfile
import tempfile
import time
import urllib.request
from pathlib import Path

from localize import HERE, localize, read_json, replace

SOURCES = read_json("sources.json")
TARGET = "wasm32-unknown-unknown"
HOSTS = {
    ("Linux", "x86_64"): ("x86_64-unknown-linux-musl", "x86_64-linux"),
    ("Linux", "aarch64"): ("aarch64-unknown-linux-gnu", "aarch64-linux"),
    ("Darwin", "arm64"): ("aarch64-apple-darwin", "arm64-macos"),
    ("Darwin", "x86_64"): ("x86_64-apple-darwin", "x86_64-macos"),
}


def sha(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def fetch(work, name, url, checksum):
    # Optional read-only mirror for offline builds. Verify before unpacking
    # or executing anything, including files from the mirror.
    mirror = os.environ.get("PAC_SLIDES_CANVAS_CACHE")
    if mirror:
        path = Path(mirror).resolve() / name
    else:
        path = work / "downloads" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        for attempt in range(3):
            try:
                with urllib.request.urlopen(url, timeout=120) as response, path.open("wb") as out:
                    shutil.copyfileobj(response, out)
                break
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(2 ** attempt)
    if sha(path) != checksum:
        raise ValueError(f"Checksum mismatch for {name}")
    return path


def unpack(work, name, url, checksum):
    path = fetch(work, name, url, checksum)
    with tarfile.open(path, "r:gz") as archive:
        archive.extractall(work, filter="data")


def tool(work, repo, arch, suffix):
    key = repo.split("/")[1]
    info = SOURCES[key]
    version = info["version"]
    folder = f"{key}-{version}"
    name = f"{folder}-{arch}.tar.gz"
    url = f"https://github.com/{repo}/releases/download/{version}/{name}"
    unpack(work, name, url, info["sha256"][arch])
    return work / (folder if key == "binaryen" else f"{folder}-{arch}") / suffix


def sources(work):
    version = SOURCES["deckcraft"]["version"]
    name = f"deckcraft-{version}"
    url = f"https://codeload.github.com/storytold/deckcraft/tar.gz/refs/tags/v{version}"
    unpack(work, name + ".tar.gz", url, SOURCES["deckcraft"]["sha256"])
    fonts = work / "craft-fonts"
    revision = SOURCES["fonts"]["revision"]
    for file, checksum in SOURCES["fonts"]["sha256"].items():
        url = f"https://raw.githubusercontent.com/storytold/craft-fonts/{revision}/{file}"
        path = fetch(work, file, url, checksum)
        (fonts / file).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(path, fonts / file)
    return work / name, fonts


def compile_canvas(work, src):
    bind_arch, opt_arch = HOSTS[platform.system(), platform.machine()]
    bindgen = tool(work, "wasm-bindgen/wasm-bindgen", bind_arch, "wasm-bindgen")
    optimize = tool(work, "WebAssembly/binaryen", opt_arch, "bin/wasm-opt")
    build = Path(os.environ.get("CARGO_TARGET_DIR", work / "target")).resolve()
    env = dict(os.environ, CARGO_TARGET_DIR=str(build), CARGO_PROFILE_RELEASE_OPT_LEVEL="z",
               CRAFT_FONTS_DIR=str(work / "craft-fonts"), CRAFT_FONTS_REQUIRED="1")
    env.setdefault("BINARYEN_CORES", "4")
    env.setdefault("CARGO_BUILD_JOBS", "4")
    subprocess.run(["cargo", "build", "--locked", "--release", "--target", TARGET,
                    "-p", "deckcraft-web"], cwd=src, env=env, check=True)
    output = work / "bindgen"
    wasm = build / TARGET / "release/deckcraft-web.wasm"
    subprocess.run([bindgen, "--target", "web", "--no-typescript", "--out-dir", output,
                    "--out-name", "deckcraft-web", wasm], check=True)
    # Match the WebAssembly features emitted by wasm-bindgen. Enabling every
    # Binaryen feature can produce modules which browsers cannot instantiate.
    subprocess.run([optimize, output / "deckcraft-web_bg.wasm", "--enable-bulk-memory",
                    "--enable-nontrapping-float-to-int", "--enable-sign-ext",
                    "--enable-reference-types", "--enable-multivalue", "--enable-mutable-globals",
                    "-Oz", "--strip-debug", "--strip-producers", "-o", output / "canvas.wasm"],
                   env=env, check=True)
    return output


def assemble(src, fonts, bindings, out):
    out.mkdir(mode=0o755)
    js = (bindings / "deckcraft-web.js").read_bytes()
    wasm = bindings / "canvas.wasm"
    name = "deckcraft-web-" + hashlib.sha256(js + wasm.read_bytes()).hexdigest()[:16]
    (out / f"{name}.js").write_bytes(js)
    shutil.copyfile(wasm, out / f"{name}_bg.wasm")
    shutil.copytree(bindings / "snippets", out / "snippets")
    icon = src / "assets/app-icon/deckcraft.ico"
    icon_name = f"deckcraft-{sha(icon)[:16]}.ico"
    shutil.copyfile(icon, out / icon_name)

    # Keep the same relative entry points as Trunk. prepare-transfer.js adds
    # the chunked loader used through ACO, including its integrity checks.
    integrity = base64.b64encode(hashlib.sha384(js).digest()).decode()
    module = f"""<link rel="modulepreload" href="./{name}.js" crossorigin="anonymous" integrity="sha384-{integrity}">
  <script type="module">
    import init, * as bindings from './{name}.js';
    const wasm = await init({{ module_or_path: './{name}_bg.wasm' }});
    window.wasmBindings = bindings;
    dispatchEvent(new CustomEvent("TrunkApplicationStarted", {{detail: {{wasm}}}}));
  </script>"""
    html = (src / "apps/deckcraft-web/index.html").read_text()
    html = replace(html, '<link data-trunk rel="rust" data-bin="deckcraft-web" data-wasm-opt="z" data-weak-refs />', module)
    html = replace(html, '<link data-trunk rel="icon" href="../../assets/app-icon/deckcraft.ico" />',
                   f'<link rel="icon" href="./{icon_name}">')
    html = replace(html, 'Loading DeckCraft&hellip;', '')
    (out / ".upstream-index").write_text(html)
    for file in ("NOTICE", "LICENSE-APACHE", "LICENSE-MIT", "README.md", "ATTRIBUTION.md"):
        shutil.copyfile(src / file, out / file)
    for file in ("README.md", ".htaccess", "_headers"):
        shutil.copyfile(src / "packaging/web" / file, out / ("HOSTING.md" if file == "README.md" else file))
    (out / "fonts").mkdir()
    # Match the actual typefaces selected by src/templates.js when the server
    # renders a generated presentation using LibreOffice.
    for file in ("biz-ud-pgothic/BIZUDPGothic-Regular.ttf", "nanum-gothic/NanumGothic-Regular.ttf"):
        shutil.copyfile(fonts / "fonts" / file, out / "fonts" / Path(file).name)
    for file in fonts.glob("fonts/*/OFL.txt"):
        shutil.copyfile(file, out / "fonts" / f"{file.parent.name}-OFL.txt")


def fingerprint():
    files = sorted(p for p in HERE.rglob("*") if p.suffix in {".rs", ".json", ".py"})
    return hashlib.sha256("".join(f"{p.relative_to(HERE)} {sha(p)}\n" for p in files).encode()).hexdigest()


def cached(destination, stamp):
    try:
        stored = json.loads((destination / ".release").read_text())
        return (stored["build"] == stamp and ".upstream-index" in stored["files"]
                and {p.name for p in destination.glob("*.wasm")} == {stored["wasm"]}
                and all(sha(destination / file) == h for file, h in stored["files"].items()))
    except (OSError, ValueError, TypeError, KeyError):
        return False


def build():
    destination = HERE.parents[1] / "public/engine"
    stamp = fingerprint()
    if cached(destination, stamp):
        return
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=HERE.parents[1], prefix=".engine-") as tmp:
        work = Path(tmp)
        src, fonts = sources(work)
        localize(src, fonts)
        bindings = compile_canvas(work, src)
        out = work / "engine"
        assemble(src, fonts, bindings, out)
        manifest = {"build": stamp, "wasm": next(out.glob("*.wasm")).name,
                    "files": {str(p.relative_to(out)): sha(p) for p in out.rglob("*") if p.is_file()}}
        (out / ".release").write_text(json.dumps(manifest, sort_keys=True))
        out.chmod(0o755)
        previous = work / "previous"
        if destination.exists():
            destination.rename(previous)
        try:
            out.rename(destination)
        except OSError:
            if previous.exists() and not destination.exists():
                previous.rename(destination)
            raise


if __name__ == "__main__":
    build()
