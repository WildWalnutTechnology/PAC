"""Manage ACO without provisioning a provider VM or changing the owner's login."""
import argparse
import contextlib
import fcntl
import http.client
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

import machine
from machine import HOLD, HOME, NAME, PRIVATE, ROOT, RUNTIME, UNIT, VAULT, ctl
from release import Refused, space, stage, verify_tree, version

RECEIPT = VAULT / "installation.json"
CURRENT = ROOT / "current"
FORMAT = "aco-host/1"
HISTORY = "runtime-history.jsonl"


def sync_dir(path):
    fd = os.open(path, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w") as tmp:
        try:
            tmp.write(data if isinstance(data, str) else json.dumps(data) + "\n")
            os.fchmod(tmp.fileno(), mode)
            tmp.flush()
            os.fsync(tmp)
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)
    sync_dir(path.parent)


def unlink(path):
    path.unlink()
    sync_dir(path.parent)


def event(phase, target, previous=None, error=None):
    # Same bounded schema as pac-agent's remember_update. Keep the durable copy
    # outside the service, and publish only version transitions for P1 history.
    if phase not in {"installing", "verifying", "backupSaved", "starting", "healthPassed",
                     "rollingBack", "rolledBack", "interrupted", "failed", "done"}:
        raise ValueError("Unknown update phase")
    version(target)
    item = {"kind": "update", "phase": phase, "target": target,
            "at": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")}
    if previous and previous != target:
        version(previous)
        item["previous"] = previous
    if error in {"start_failed", "preparation_failed", "rollback_failed"} and phase == "failed":
        item["error"] = error
    try:
        saved = VAULT / HISTORY
        rows = saved.read_text().splitlines()[-255:] if saved.exists() else []
        rows.append(json.dumps(item, separators=(",", ":")))
        data = "\n".join(rows) + "\n"
        write(saved, data)
        write(ROOT / HISTORY, data, mode=0o644)
    except OSError:
        # A diagnostic write must never interrupt a recovery.
        print("aco-host: update history may be incomplete", file=sys.stderr)


def select(target):
    version(target)
    link = ROOT / ".next"
    link.unlink(missing_ok=True)
    link.symlink_to(RUNTIME / target)
    os.replace(link, CURRENT)
    sync_dir(ROOT)


def private_dir(path):
    if path.is_symlink() or not path.is_dir() or path.stat().st_uid or path.stat().st_mode & 0o022:
        raise Refused(f"Expected an administrator-owned directory at {path}")


def receipt():
    private_dir(VAULT)
    if RECEIPT.is_symlink() or not RECEIPT.is_file():
        raise Refused("Missing installation receipt")
    state = json.loads(RECEIPT.read_bytes())
    if (state["format"] != FORMAT or type(state["port"]) is not int
            or not 1024 <= state["port"] <= 65535 or state["port"] == machine.CHANNEL
            or type(state["installed"]) is not bool or not isinstance(state["indexes"], dict)):
        raise Refused("Invalid installation receipt")
    version(state["active"])
    expected = {state["active"]} if state["installed"] else set()
    if state["previous"] is not None:
        version(state["previous"])
        expected.add(state["previous"])
    if set(state["indexes"]) != expected:
        raise Refused("Unexpected release list in installation receipt")
    if "staged" in state:
        version(state["staged"])
    for key, digest in state["indexes"].items():
        version(key)
        if not re.fullmatch("[a-f0-9]{64}", digest):
            raise Refused("Invalid release digest")
    return state


def require_current(state):
    if CURRENT.readlink() != RUNTIME / state["active"]:
        raise Refused("The selected runtime differs from the installation receipt")


def verify(state, target):
    version(target)
    private_dir(RUNTIME / target)
    verify_tree(RUNTIME / target, state["indexes"][target])


def start(state, paused=False):
    require_current(state)
    if machine.prop("ActiveState") == "failed":
        ctl("reset-failed", UNIT.name)
    ctl("start", UNIT.name)
    machine.ready(state, paused)


def stop():
    ctl("stop", UNIT.name)
    if machine.prop("MainPID") != "0":
        raise Refused("Service did not stop")


def install(args):
    version(args.version)
    previous = receipt() if args.reuse_data else None
    if previous and (previous["installed"] or previous["active"] != args.version):
        raise Refused("Reuse requires the exact version recorded by uninstall")
    port = args.port or (previous["port"] if previous else machine.DEFAULT_PORT)
    machine.check_new(port, args.reuse_data)
    # Stage outside the final paths so a bad archive leaves no machine registration.
    with tempfile.TemporaryDirectory(prefix=".aco-", dir="/opt") as work:
        digest = stage(Path(work), args.source, args.version)
        machine.check_new(port, args.reuse_data)
        if not previous:
            VAULT.mkdir(mode=0o700)
        ROOT.mkdir()
        RUNTIME.mkdir()
        (Path(work) / args.version).rename(RUNTIME / args.version)
    state = {"format": FORMAT, "installed": True, "port": port, "active": args.version,
             "previous": None, "indexes": {args.version: digest}}
    write(RECEIPT, state)
    select(args.version)
    write(UNIT, machine.unit_text(port))
    UNIT.chmod(0o644)
    ctl("daemon-reload")
    machine.check_unit(port)
    event("installing", args.version)
    try:
        start(state)
        machine.check_data()
    except BaseException:
        stop()
        event("failed", args.version, error="start_failed")
        raise
    ctl("enable", UNIT.name)
    event("done", args.version)
    return state


def snapshot():
    machine.check_data()
    size = int(subprocess.check_output(["du", "-sx", "--block-size=1", PRIVATE]).split()[0])
    space(VAULT, size)
    point = Path(tempfile.mkdtemp(prefix="switch-", dir=VAULT))
    subprocess.run(["cp", "-a", "--reflink=auto", "--one-file-system", "--",
                    PRIVATE, point / "before"], check=True)
    subprocess.run(["sync", "-f", point], check=True)
    space(VAULT, 0)
    return point


def restore(point):
    # Roll back only an uncommitted trial. Never replay a past snapshot on operator rollback.
    if not re.fullmatch(r"switch-[a-z0-9_]+", point):
        raise Refused("Unexpected recovery directory")
    parent = VAULT / point
    private_dir(parent)
    saved, failed = parent / "before", parent / "failed"
    if not os.path.lexists(failed):
        machine.check_data()
        if not saved.is_dir() or saved.is_symlink():
            raise Refused("Missing recovery snapshot")
        PRIVATE.rename(failed)
        sync_dir(parent)
    if not os.path.lexists(PRIVATE):
        saved.rename(PRIVATE)
        sync_dir(PRIVATE.parent)
    machine.check_data()


def recover(state, *, interrupted=False):
    record = json.loads(HOLD.read_bytes())
    if record["phase"] not in ("trial", "drain") or state["active"] not in (record["from"], record["to"]):
        raise Refused("Unexpected interrupted upgrade. Check the receipt and the hold")
    if interrupted:
        event("interrupted", record["to"], record["from"])
    abandoned = record["phase"] == "trial" and state["active"] != record["to"]
    if abandoned:
        # P1 displays a rollback as target (abandoned build) → previous (restored build).
        event("rollingBack", record["to"], state["active"])
        stop()
        restore(record["point"])
        select(state["active"])
    start(state, paused=True)
    unlink(HOLD)
    machine.ready(state)
    if abandoned:
        event("rolledBack", record["to"], state["active"])


def remove_release(path):
    if os.path.lexists(path):
        private_dir(path)
        if os.path.ismount(path):
            raise Refused(f"Refusing to remove a mount at {path}")
        shutil.rmtree(path)
        sync_dir(path.parent)


def finish_stage():
    # Only a path recorded before staging or retired at commit may be removed. Never
    # infer ownership from version-shaped directory names left on the machine.
    state = receipt()
    if "staged" in state and not HOLD.exists():
        require_current(state)
        remove_release(ROOT / ".incoming")
        target = state.pop("staged")
        if target not in state["indexes"]:
            remove_release(RUNTIME / target)
        write(RECEIPT, state)
    return state


def switch(state, target, digest, *, rollback=False):
    machine.idle(state)
    old = state["active"]
    next_state = {**state, "active": target, "previous": old,
                  "indexes": {old: state["indexes"][old], target: digest}}
    retired = state["indexes"].keys() - next_state["indexes"].keys()
    if retired:
        next_state["staged"] = next(iter(retired))
    record = {"from": old, "to": target, "phase": "drain"}
    write(HOLD, record)
    try:
        machine.idle(state, paused=True)
    except BaseException:
        unlink(HOLD)
        raise
    failure = "preparation_failed"
    try:
        stop()
        point = snapshot()
        event("backupSaved", target, old)
        write(HOLD, {**record, "phase": "trial", "point": point.name})
        select(target)
        if rollback:
            event("rollingBack", old, target)
        else:
            event("starting", target, old)
        failure = "start_failed"
        start(next_state, paused=True)
        event("healthPassed", target, old)
        write(RECEIPT, next_state)
    except BaseException:
        event("failed", target, old, failure)
        try:
            recover(receipt())
        except BaseException:
            event("failed", old, target, "rollback_failed")
            raise
        raise
    unlink(HOLD)
    machine.ready(next_state)
    if rollback:
        event("rolledBack", old, target)
    else:
        event("done", target, old)
    return {**next_state, "backup": str(point / "before")}


def uninstall(state):
    if ({p.name for p in ROOT.iterdir()} - {HISTORY} != {"runtime", "current"}
            or {p.name for p in RUNTIME.iterdir()} != set(state["indexes"])):
        raise Refused("Unexpected contents of the installation directory. Preserving them for review")
    for target in state["indexes"]:
        private_dir(RUNTIME / target)
        if os.path.ismount(RUNTIME / target):
            raise Refused("The runtime is a mount. Preserving it for review")
    if machine.prop("MainPID") != "0":
        machine.idle(state)
        write(HOLD, {"from": state["active"], "to": state["active"], "phase": "drain"})
        try:
            machine.idle(state, paused=True)
            stop()
        finally:
            unlink(HOLD)
    else:
        stop()
    ctl("disable", UNIT.name)
    unlink(UNIT)
    ctl("daemon-reload")
    unlink(CURRENT)
    if (ROOT / HISTORY).exists():
        unlink(ROOT / HISTORY)
    for target in state["indexes"]:
        remove_release(RUNTIME / target)
    RUNTIME.rmdir()
    ROOT.rmdir()
    retained = {**state, "installed": False, "previous": None, "indexes": {}}
    write(RECEIPT, retained)
    return {**retained, "data": str(HOME), "backups": str(VAULT)}


def execute(args):
    if args.command == "check":
        machine.check_new(args.port, False)
        return {"compatible": True, "port": args.port, "devicePort": machine.CHANNEL,
                "freeBytes": shutil.disk_usage("/opt").free}
    if args.command == "install":
        return install(args)
    state = receipt()
    if not state["installed"]:
        if args.command == "status":
            return {**state, "healthy": False}
        raise Refused("ACO is uninstalled. Use install with --reuse-data to restore it")
    private_dir(ROOT)
    private_dir(RUNTIME)
    machine.check_unit(state["port"])
    if args.command == "status":
        return {**state, "pending": HOLD.exists() or "staged" in state,
                "healthy": not HOLD.exists() and CURRENT.is_symlink()
                and CURRENT.readlink() == RUNTIME / state["active"]
                and machine.healthy(state["port"], state["active"], False)}
    if args.command == "repair":
        verify(state, state["active"])
        if HOLD.exists():
            recover(state, interrupted=True)
        else:
            start(state)
        machine.check_data()
        ctl("enable", UNIT.name)
        return finish_stage()
    if HOLD.exists() or "staged" in state:
        raise Refused("Interrupted switch. Run repair first")
    require_current(state)
    if args.command == "pair":
        if not args.json and not sys.stdout.isatty():
            raise Refused("Use a private terminal or explicitly request --json")
        code = machine.pairing(state)
        if args.json:
            return {"credential": code, "port": state["port"], "expiresInSeconds": 300}
        print(f"http://127.0.0.1:{args.local_port or state['port']}/pair#token={quote(code, safe='')}")
        return None
    if args.command == "uninstall":
        return uninstall(state)
    if args.command == "rollback":
        target = state["previous"]
        if not target:
            raise Refused("No previous version has been retained")
        verify(state, target)
        verify(state, state["active"])
        return switch(state, target, state["indexes"][target], rollback=True)
    target = args.version
    if version(target) <= version(state["active"]):
        raise Refused("An update needs a newer version. Use rollback for the preceding version")
    machine.idle(state)
    verify(state, state["active"])
    incoming = ROOT / ".incoming"
    if os.path.lexists(incoming) or (target not in state["indexes"] and os.path.lexists(RUNTIME / target)):
        raise Refused("Unrecognized staging path. Preserving it for review")
    write(RECEIPT, {**state, "staged": target})
    try:
        incoming.mkdir(mode=0o700)
        event("verifying", target, state["active"])
        try:
            digest = stage(RUNTIME, args.source, target, scratch=incoming)
        except (OSError, Refused, ValueError, KeyError, tarfile.TarError, subprocess.SubprocessError):
            event("failed", target, state["active"], "preparation_failed")
            raise
        incoming.rmdir()
        return switch(state, target, digest)
    finally:
        finish_stage()


def port(text):
    number = int(text)
    if 1024 <= number <= 65535:
        return number
    raise argparse.ArgumentTypeError("Expected 1024-65535")


def main():
    parser = argparse.ArgumentParser(prog=NAME, description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    check = commands.add_parser("check", help="read-only compatibility check for a new host")
    check.add_argument("--port", type=port, default=machine.DEFAULT_PORT)
    for action in ("install", "update"):
        cmd = commands.add_parser(action, help=f"{action} a signed ACO release")
        cmd.add_argument("version")
        cmd.add_argument("--from", dest="source", type=Path, help="offline release directory")
        if action == "install":
            cmd.add_argument("--port", type=port)
            cmd.add_argument("--reuse-data", action="store_true")
    pair = commands.add_parser("pair", help="issue a 5-minute, single-use PAC web link")
    pair.add_argument("--local-port", type=port, help="local port of your SSH tunnel")
    pair.add_argument("--json", action="store_true", help="write the one-time secret to a private pipe")
    commands.add_parser("status", help="check the running process, address and ACO health")
    commands.add_parser("repair", help="recover a pending switch or start the verified service")
    commands.add_parser("rollback", help="return to the previous binary with current data")
    commands.add_parser("uninstall", help="remove the service and binaries, retain data and backups")
    args = parser.parse_args()
    os.umask(0o022)
    os.environ.clear()
    os.environ.update(PATH="/usr/sbin:/usr/bin:/sbin:/bin", LANG="C.UTF-8", SYSTEMD_PAGER="")
    if os.geteuid() != 0:
        raise Refused("Run this operator command as the host administrator")
    machine.platform_check()
    with contextlib.ExitStack() as stack:
        if args.command not in ("check", "status"):
            lock = stack.enter_context(open("/run/aco-host-operator.lock", "a"))
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as exc:
                raise Refused("Another ACO operation is in progress") from exc
        result = execute(args)
        if result is not None:
            print(json.dumps({k: v for k, v in result.items() if k not in ("indexes", "format", "staged")}))


if __name__ == "__main__":
    try:
        main()
    except (Refused, OSError, ValueError, KeyError, tarfile.TarError, subprocess.SubprocessError,
            http.client.HTTPException) as exc:
        sys.exit(f"aco-host: {exc}")
