"""Build a self-contained operator tool from this checkout, without secrets."""
import io
import re
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent


def package():
    bootstrap = (HERE.parent / "bootstrap.sh").read_text()
    keys = re.findall(r'^ACO_RELEASE_KEYS="([^"]+)"$', bootstrap, re.MULTILINE)
    if len(keys) != 2 or not keys[0].strip() or keys[0] != keys[1]:
        raise ValueError("The installer and updater must have the same release keys")
    signer = (HERE.parents[1] / "release/release-signing.sh").read_text()
    service = (HERE / "aco-host.service").read_text()
    files = {
        "__main__.py": (HERE / "host.py").read_text(),
        "machine.py": (HERE / "machine.py").read_text(),
        "release.py": (HERE / "release.py").read_text(),
        "bundle.py": f"KEYS = {keys[0].split()!r}\nSIGNER = {signer!r}\nSERVICE = {service!r}\n",
    }
    output = io.BytesIO()
    output.write(b"#!/usr/bin/python3 -I\n")
    with zipfile.ZipFile(output, "w") as archive:
        for name, source in files.items():
            compile(source, name, "exec")
            archive.writestr(zipfile.ZipInfo(name), source)
    return output.getvalue()


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: python3 aco/image/self-host/build.py OUTPUT")
    data = package()
    target = Path(sys.argv[1])
    with target.open("xb") as file:
        file.write(data)
    target.chmod(0o755)
