"""Track the official EverOS release, test updates, and stage verified artifacts.

check: fetch the upstream stable version and compare its immutable inputs.
update: refresh both locks only after an isolated real-engine compatibility test.
stage: assemble an ACO component from the committed lock, without floating tags.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import urllib.request
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
REPO = "https://github.com/EverMind-AI/EverOS.git"
LOCK = HERE / "upstream.lock.json"
REQUIREMENTS = HERE / "requirements.lock"
PYPI = "https://pypi.org/pypi/everos/"
FILES = ["bridge.py", "install.sh", LOCK.name, REQUIREMENTS.name]
CACHE = HERE / ".cache"


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def metadata(version=None):
    uri = PYPI + (version + "/" if version else "") + "json"
    with urllib.request.urlopen(uri, timeout=45) as response:
        data = json.load(response)
    actual = data["info"]["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+", actual) or (version and version != actual):
        raise ValueError("expected a stable published release")
    files = {}
    for kind, name in (("wheel", f"everos-{actual}-py3-none-any.whl"),
                       ("sdist", f"everos-{actual}.tar.gz")):
        item, = (item for item in data["urls"] if item["filename"] == name and not item["yanked"])
        url = urlsplit(item["url"])
        if url.scheme != "https" or url.hostname != "files.pythonhosted.org":
            raise ValueError("unexpected artifact origin")
        files[kind] = item
    return actual, files


def github_release(version, files):
    ref = "refs/tags/v" + version
    raw = subprocess.check_output(["git", "ls-remote", REPO, ref, ref + "^{}"], text=True, timeout=60)
    refs = {line.split()[1]: line.split()[0] for line in raw.splitlines()}
    commit = refs.get(ref + "^{}", refs.get(ref, ""))
    if not re.fullmatch("[a-f0-9]{40}", commit):
        raise ValueError("no upstream release tag")
    return dict(repository=REPO, version=version, commit=commit,
                **{kind: file["digests"]["sha256"] for kind, file in files.items()})


def download(directory, item, digest):
    path = directory / item["filename"]
    if path.exists() and sha(path) == digest:
        return path
    with urllib.request.urlopen(item["url"], timeout=90) as response, path.open("wb") as f:
        shutil.copyfileobj(response, f)
    if sha(path) != digest:
        path.unlink()
        raise ValueError("EverOS artifact digest mismatch")
    return path


def verify_update(candidate, files):
    env = dict(os.environ, UV_CACHE_DIR=str(CACHE / "uv"), UV_PYTHON_INSTALL_DIR=str(CACHE / "python"))
    with tempfile.TemporaryDirectory(prefix=".test-release-", dir=HERE) as name:
        staging = Path(name)
        wheel = download(staging, files["wheel"], candidate["wheel"])
        download(staging, files["sdist"], candidate["sdist"])
        deps = staging / REQUIREMENTS.name
        subprocess.run(["uv", "pip", "compile", "-", "--quiet", "--no-header", "--no-annotate",
                        "--generate-hashes", "--python-version", "3.12", "--universal",
                        "--no-emit-package", "everos", "-o", deps],
                       input="everos==" + candidate["version"] + "\n", check=True, text=True, env=env)
        venv = staging / ".venv"
        python = venv / "bin/python"
        subprocess.run(["uv", "venv", "--python", "3.12", venv], env=env, check=True)
        subprocess.run(["uv", "pip", "install", "--python", python, "--no-deps", "--require-hashes",
                        "-r", deps], check=True, env=env)
        subprocess.run(["uv", "pip", "install", "--python", python, "--no-deps", wheel], check=True, env=env)
        subprocess.run(["uv", "pip", "check", "--python", python], check=True, env=env)
        subprocess.run([python, "-I", HERE / "test_bridge.py"], check=True, env=env, timeout=300)
        lock = staging / LOCK.name
        lock.write_text(json.dumps(candidate, indent=2) + "\n")
        os.replace(deps, REQUIREMENTS)
        os.replace(lock, LOCK)


def stage(lock, dest, sources):
    _, files = metadata(lock["version"])
    dest.mkdir(parents=True, exist_ok=True)
    sources.mkdir(parents=True, exist_ok=True)
    for name in FILES:
        shutil.copyfile(HERE / name, dest / name)
    wheel = download(dest, files["wheel"], lock["wheel"])
    download(sources, files["sdist"], lock["sdist"])
    # A fixed, relative manifest works in both QCOW2 and the updater. It
    # changes even if only bridge code or a transitive dependency changed.
    manifest = "".join(f"{sha(dest / f)}  {f}\n" for f in [*FILES, wheel.name])
    (dest / "SHA256SUMS").write_text(manifest)
    print("EverOS", lock["version"], sha(dest / "SHA256SUMS"))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["check", "update", "stage"])
    parser.add_argument("--dest", type=Path)
    parser.add_argument("--sources", type=Path)
    args = parser.parse_args()
    lock = json.loads(LOCK.read_text())
    if lock["repository"] != REPO or not re.fullmatch(r"\d+\.\d+\.\d+", lock["version"]):
        raise ValueError("invalid upstream lock")
    if args.action == "stage":
        if not args.dest or not args.sources:
            parser.error("stage needs --dest and --sources")
        stage(lock, args.dest, args.sources)
        return
    version, files = metadata()
    candidate = github_release(version, files)
    if candidate == lock:
        print("EverOS is current", version, lock["commit"])
        return
    if tuple(map(int, version.split("."))) <= tuple(map(int, lock["version"].split("."))):
        raise ValueError("refusing a downgrade or changed release artifact")
    print("New EverOS release", version, candidate["commit"])
    if args.action == "update":
        CACHE.mkdir(exist_ok=True)
        verify_update(candidate, files)
    else:
        raise SystemExit(3)


if __name__ == "__main__":
    main()
