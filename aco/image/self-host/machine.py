"""The host owns the service. ACO runs with a dynamic UID and writes only its own state."""
import contextlib
import grp
import http.client
import json
import os
import platform
import pwd
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

from bundle import SERVICE
from release import Refused

NAME = "aco-host"
# The fixed SSH device forwarding destination is NODE_CHANNEL_PORT in pac-contracts.
CHANNEL = 3774
DEFAULT_PORT = 13773
ROOT = Path("/opt/aco-host")
RUNTIME = ROOT / "runtime"
HOLD = ROOT / "dispatch-hold"
VAULT = Path("/var/lib/aco-host-admin")
HOME = Path("/var/lib/aco-host")
PRIVATE = Path("/var/lib/private/aco-host")
UNIT = Path("/etc/systemd/system/aco-host.service")


def ctl(*args):
    return subprocess.check_output(["systemctl", *args], text=True, timeout=120).strip()


def prop(name):
    return ctl("show", NAME + ".service", "-p", name, "--value")


def platform_check():
    if sys.version_info < (3, 11):
        raise Refused("This installer requires Python 3.11 or newer")
    if platform.system() != "Linux" or platform.machine() != "x86_64":
        raise Refused("This ACO archive requires Linux x86_64")
    os_release = platform.freedesktop_os_release()
    if (os_release["ID"], os_release.get("VERSION_ID")) not in {
        ("debian", "12"), ("debian", "13"), ("ubuntu", "24.04")
    }:
        raise Refused("Expected Debian 12/13 or Ubuntu 24.04 with systemd")
    if not Path("/run/systemd/system").is_dir() or not Path("/sys/fs/cgroup/cgroup.controllers").is_file():
        raise Refused("Systemd and cgroup v2 must be running")
    missing = [name for name in ("bash", "openssl", "curl", "cp", "du", "sync", "sha256sum", "zstd",
                                 "systemctl", "systemd-run") if not shutil.which(name)]
    if missing:
        raise Refused("Missing tools: " + ", ".join(missing))
    if any(os.path.lexists(p) for p in ("/etc/pac/agent.env", "/opt/pac/runtime", "/etc/pac/enrollment.json")):
        raise Refused("Managed ACO installation detected. Use the existing ACO updater")
    for parent in (ROOT.parent, VAULT.parent, PRIVATE.parent, UNIT.parent, Path("/run")):
        if parent == PRIVATE.parent and not os.path.lexists(parent):
            continue  # systemd creates this on the first DynamicUser start
        if parent.is_symlink() or not parent.is_dir() or parent.stat().st_uid or parent.stat().st_mode & 0o022:
            raise Refused(f"Expected a root-owned system directory at {parent}")


def check_port(port):
    if type(port) is not int or not 1024 <= port <= 65535:
        raise Refused("Port must be between 1024 and 65535")
    try:
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind(("127.0.0.1", port))
            probe.listen()
    except OSError as exc:
        raise Refused(f"Port {port} is unavailable. Choose another --port") from exc
    if any(listeners(port)):
        raise Refused(f"Another interface is using port {port}. Choose another --port")


def check_data():
    if (not HOME.is_symlink() or HOME.readlink() not in (PRIVATE, Path("private/aco-host"))
            or not PRIVATE.is_dir() or PRIVATE.is_symlink() or os.path.ismount(PRIVATE)):
        raise Refused("Unexpected systemd state directory. Preserving it for review")


def check_new(port, reuse):
    if port == CHANNEL:
        raise Refused(f"Port {CHANNEL} is reserved for the device channel")
    for path in (ROOT, UNIT, UNIT.parent / "multi-user.target.wants" / UNIT.name,
                 UNIT.with_suffix(".service.d")):
        if os.path.lexists(path):
            raise Refused(f"Will not replace existing path {path}")
    if prop("LoadState") != "not-found" or prop("DropInPaths"):
        raise Refused("A systemd unit or override with this name already exists")
    for lookup in (pwd.getpwnam, grp.getgrnam):
        try:
            lookup(NAME)
        except KeyError:
            continue
        raise Refused("A user or group named aco-host already exists")
    if reuse:
        check_data()
    elif os.path.lexists(HOME) or os.path.lexists(PRIVATE) or os.path.lexists(VAULT):
        raise Refused("Existing data found. Review it before using --reuse-data")
    check_port(port)
    try:
        check_port(CHANNEL)
    except Refused as exc:
        raise Refused(f"The fixed ACO device port {CHANNEL} must also be free") from exc


def unit_text(port):
    return SERVICE.replace("@PORT@", str(port))


def check_unit(port):
    if (not UNIT.is_file() or UNIT.is_symlink() or UNIT.read_text() != unit_text(port)
            or prop("FragmentPath") != str(UNIT) or prop("DropInPaths") or prop("NeedDaemonReload") != "no"):
        raise Refused("Unexpected or modified service. Inspect systemctl cat aco-host before continuing")


def probe(port, name):
    with contextlib.closing(http.client.HTTPConnection("127.0.0.1", port, timeout=5)) as client:
        client.request("GET", "/pac/system/update-" + name)
        res = client.getresponse()
        if res.status != 200:
            return {}
        result = json.loads(res.read(65537))
        return result if isinstance(result, dict) else {}


def listeners(port):
    for table in (Path("/proc/net/tcp"), Path("/proc/net/tcp6")):
        if not table.exists():
            continue
        for row in table.read_text().splitlines()[1:]:
            columns = row.split()
            addr, number = columns[1].split(":")
            if columns[3] != "0A" or int(number, 16) != port:
                continue
            yield addr, f"socket:[{columns[9]}]"


def owns_listener(pid, port):
    # A prior process or a different localhost application must not certify a switch.
    sockets = set()
    for fd in Path(f"/proc/{pid}/fd").iterdir():
        with contextlib.suppress(FileNotFoundError):
            sockets.add(os.readlink(fd))
    found = list(listeners(port))
    return bool(found) and all(addr == "0100007F" and fd in sockets for addr, fd in found)


def healthy(port, target, paused):
    try:
        data = probe(port, "health")
        if (data.get("runtime") != target or data.get("dispatchPaused", False) is not paused
                or data.get("failures")):
            return False
        pid = int(prop("MainPID"))
        if pid <= 1:
            return False
        proc = Path(f"/proc/{pid}")
        fields = dict(line.split(":", 1) for line in (proc / "status").read_text().splitlines())
        return (int(fields["Uid"].split()[1]) != 0 and int(fields["CapEff"], 16) == 0
                and fields["NoNewPrivs"].strip() == "1"
                and (proc / "exe").samefile(RUNTIME / target / "t3")
                and owns_listener(pid, port) and owns_listener(pid, CHANNEL)
                and str(pid) == prop("MainPID"))
    except (OSError, ValueError, http.client.HTTPException):
        return False


def ready(state, paused=False, timeout=600):
    # A cold start can include migrations on very slow disks. Bound the wait, and
    # detect a stopped unit or restart loop separately from a healthy slow boot.
    deadline = time.monotonic() + timeout
    while not healthy(state["port"], state["active"], paused):
        if (time.monotonic() >= deadline or prop("ActiveState") in ("failed", "inactive")
                or int(prop("NRestarts") or "0") >= 3):
            raise Refused("ACO did not confirm its binary, loopback listener and expected health")
        time.sleep(1)


def idle(state, paused=False):
    ready(state, paused, timeout=0)
    info = probe(state["port"], "busy")
    dispatch = info.get("dispatch")
    if (info.get("busy") is not False or type(info.get("activeRuns")) is not int or info["activeRuns"] != 0 or
            not isinstance(dispatch, dict) or dispatch.get("paused") is not paused or
            not {"bot", "im", "device", "apps"} <= dispatch.keys() or
            any(type(count) is not int or count != 0 for key, count in dispatch.items() if key != "paused")):
        raise Refused("ACO is busy or could not verify idle dispatch. Retry after the task finishes")


def pairing(state):
    ready(state, timeout=0)
    # The transient command shares the running unit's account, state and restrictions.
    args = ["systemd-run", "--quiet", "--pipe", "--wait", "--collect"]
    for row in SERVICE.split("[Service]\n")[1].split("\n[Install]")[0].splitlines():
        if row and not row.startswith(("#", "Standard", "ExecStart=", "Restart", "Type=")):
            args.extend(["-p", row])
    args.extend([str(ROOT / "current/t3"), "auth", "pairing", "create",
                 "--ttl", "5m", "--json", "--base-dir", str(HOME / ".t3")])
    raw = subprocess.check_output(args, stdin=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=180)
    code = json.loads(raw)["credential"]
    if not isinstance(code, str) or not code:
        raise Refused("Could not issue a one-time pairing credential")
    return code
