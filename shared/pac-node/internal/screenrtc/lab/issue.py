"""Issue one pair of short-lived VolcEngine RTC room grants for a local PAC test.

Use a private directory (0700) and set PAC_SCREEN_VOLC_SOCKET to the absolute
socket path on the host. The sender gets no signing key. Never log the grants.
"""

import argparse
import base64
import hmac
import json
import os
from pathlib import Path
import secrets
import socket
import stat
import struct
import subprocess
import time


DEFAULT_KBPS = 6000
PROFILES = ("low", "game-streaming", "default")


def encode_bytes(data):
    return struct.pack("<H", len(data)) + data


def signed_pair(app_id, app_key, ttl=600, *, kbps=DEFAULT_KBPS, profile="low", input_only=False):
    """VolcEngine RTC v001, using the official token example's role mapping."""
    room = "pac_bench_" + secrets.token_hex(12)
    now = int(time.time())
    expires = now + ttl
    result = []
    # The official PrivPublishStream grant expands to 0, 1, 2 and 3.
    for role, uid, peer, privileges in [
        # Neither member may publish media in the input-only comparison.
        ("publish", "source", "viewer", [4] if input_only else [0, 1, 2, 3]),
        ("subscribe", "viewer", "source", [4]),
    ]:
        body = struct.pack("<III", secrets.randbelow(99999999) + 1, now, expires)
        body += encode_bytes(room.encode()) + encode_bytes(uid.encode())
        body += struct.pack("<H", len(privileges))
        body += b"".join(struct.pack("<HI", p, expires) for p in privileges)
        signature = hmac.digest(app_key.encode(), body, "sha256")
        packed = base64.b64encode(encode_bytes(body) + encode_bytes(signature))
        result.append(dict(
            role=role, uid=uid, peer=peer, room=room, profile=profile,
            appId=app_id, token="001" + app_id + packed.decode("ascii"),
            width=2560, height=1440, fps=60, kbps=kbps,
            **({"inputOnly": True} if input_only else {}),
        ))
    return result


def issue_pairs(count, *, kbps=DEFAULT_KBPS, profile="low", input_only=False, input_modes=None):
    """Issue independent 10-minute rooms for one short, sequential A/B run."""
    if profile not in PROFILES:
        raise ValueError("Unknown room profile")
    if type(kbps) is not int or not 250 <= kbps <= 24000:
        raise ValueError("Expected 250 to 24000 kbit/s")
    if type(count) is not int or not 1 <= count <= 4:
        raise ValueError("Expected one to four rooms")
    if input_modes is None:
        input_modes = [input_only] * count
    if len(input_modes) != count or any(type(mode) is not bool for mode in input_modes):
        raise ValueError("Expected one explicit input mode for each room")
    item = subprocess.run(
        ["op", "item", "get", "PAC 火山引擎 RTC APIKEY", "--format", "json"],
        check=True, stdout=subprocess.PIPE, timeout=90,
    )
    fields = {field["label"]: field.get("value") for field in json.loads(item.stdout)["fields"]}
    app_id, key = fields.get("username") or "", fields.get("credential") or ""
    if len(app_id) != 24 or len(key) != 32:
        raise SystemExit("The selected 1Password item is missing RTC credentials.")
    return [signed_pair(app_id, key, kbps=kbps, profile=profile, input_only=mode) for mode in input_modes]


def issue(*, kbps=DEFAULT_KBPS, profile="low", input_only=False):
    return issue_pairs(1, kbps=kbps, profile=profile, input_only=input_only)[0]


def serve(path, kbps, profile, input_only=False):
    os.umask(0o077)
    parent = path.parent.lstat()
    if (not path.is_absolute() or not stat.S_ISDIR(parent.st_mode)
            or parent.st_uid != os.geteuid() or parent.st_mode & 0o077):
        raise SystemExit("Use an absolute socket path inside a private directory.")
    with socket.socket(socket.AF_UNIX) as server:
        server.bind(str(path))
        try:
            pair = issue(kbps=kbps, profile=profile, input_only=input_only)
            server.listen(1)
            server.settimeout(120)
            print("Ready for one local PAC lab session.", flush=True)
            client, _ = server.accept()
            with client:
                client.settimeout(2)
                client.sendall(json.dumps(pair).encode())
        finally:
            path.unlink(missing_ok=True)


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("socket", type=Path)
    args.add_argument("--kbps", type=int, default=DEFAULT_KBPS, choices=range(250, 24001),
                      metavar="250..24000", help="H.264 ceiling in kbit/s (default %(default)s)")
    args.add_argument("--profile", choices=PROFILES, default="low")
    args.add_argument("--input-only", action="store_true", help="RTC input copies only. Video remains on PAC.")
    opts = args.parse_args()
    serve(opts.socket, opts.kbps, opts.profile, opts.input_only)
