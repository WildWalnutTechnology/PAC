#!/usr/bin/env python3
"""Incremental offline snapshots for selected ACO data directories. Python 3.10+."""
import argparse
import gzip
import hashlib
import json
import os
import re
import shutil
import sqlite3
import stat
import subprocess
import tempfile
import time
import zlib
from contextlib import closing
from pathlib import Path

CHUNK = 4 * 1024 * 1024
DIGEST = re.compile("[0-9a-f]{64}")
REVIEW = ".aco-recovery.json"
CORE_DBS = {"statev2.sqlite", "state.sqlite", "bots.sqlite", "devices.sqlite"}
SIDECARS = ("-shm", "-wal", "-journal")
UPDATE_RAW_LIMIT = 4 * 1024**3


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_file(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        os.close(fd)
        raise ValueError(f"Not a regular file: {path}")
    return os.fdopen(fd, "rb")


def store_object(repo, data):
    key = sha(data)
    target = repo / key
    if not target.exists():
        with tempfile.NamedTemporaryFile(dir=repo, delete=False) as tmp:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
        try:
            os.link(tmp.name, target)
        except FileExistsError:
            pass
        finally:
            os.unlink(tmp.name)
    with read_file(target) as stream:
        if stream.read(len(data) + 1) != data:
            raise ValueError(f"Corrupt object {key}")
    return key


def load_object(repo, key, limit=CHUNK):
    if not isinstance(key, str) or not DIGEST.fullmatch(key):
        raise ValueError("Invalid object ID")
    with read_file(repo / key) as stream:
        data = stream.read(limit + 1)
    if len(data) > limit or sha(data) != key:
        raise ValueError(f"Invalid content for {key}")
    return data


def sqlite_file(path):
    with read_file(path) as src:
        return src.read(16) == b"SQLite format 3\x00"


# Debian 12's SQLite 3.40 rejects even the server's indexes on built-in json_extract when
# trusted_schema is off. Use ACO's pinned Node SQLite for just that compatibility case.
# Both engines run the same locally defined statements, never SQL from a manifest.
NODE_SQLITE = """
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1], { readOnly: process.argv[2] === "ro" });
try {
  db.exec("PRAGMA trusted_schema=OFF");
  if (process.argv[2] === "rw" && db.prepare("PRAGMA journal_mode=DELETE").get().journal_mode !== "delete")
    throw new Error("Could not prepare an offline database");
  db.exec("BEGIN");
  const statements = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  const results = statements.map(([sql, args]) => db.prepare(sql).all(...args).map(Object.values));
  db.exec("COMMIT");
  process.stdout.write(JSON.stringify(results));
} finally {
  db.close();
}
"""


def staged_sql(path, statements, *, write=False):
    """Run a batch on a private copy with a single transaction, even on old system SQLite."""
    uri = path.as_uri() + ("?mode=rw" if write else "?mode=ro&immutable=1")
    try:
        with closing(sqlite3.connect(uri, uri=True)) as db, db:
            db.execute("PRAGMA trusted_schema=OFF")
            # Even a mode=ro inspection of a WAL database can create -shm and -wal. Only
            # normalize the isolated copies. The runtime enables WAL again on startup.
            if write and db.execute("PRAGMA journal_mode=DELETE").fetchone() != ("delete",):
                raise ValueError("Could not prepare an offline database")
            db.execute("BEGIN")
            return [db.execute(sql, args).fetchall() for sql, args in statements]
    except sqlite3.DatabaseError as exc:
        if not re.search(r"unsafe use of json_[a-z_]+\(\)", str(exc)):
            raise
    node = Path("/opt/pac/node/bin/node")
    if not node.is_file():
        node = shutil.which("node")
    if not node:
        raise ValueError("Indexed JSON needs newer SQLite or Node.js with node:sqlite")
    result = subprocess.run(
        [node, "--no-warnings", "-e", NODE_SQLITE, uri, "rw" if write else "ro"],
        input=json.dumps(statements), text=True, stdout=subprocess.PIPE, check=True,
        env={"PATH": os.defpath},
    )
    return [[tuple(row) for row in rows] for rows in json.loads(result.stdout)]


def check_db(path, *, allow_queued=False, quick=False):
    check = "PRAGMA quick_check" if quick else "PRAGMA integrity_check"
    integrity, jobs = staged_sql(path, [
        (check, ()),
        ("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='device_job'", ()),
    ])
    if integrity != [("ok",)]:
        raise ValueError("SQLite integrity check failed")
    # Restoring an old queue after the original host delivered it could repeat a command.
    if not allow_queued and jobs and staged_sql(path, [
            ("SELECT 1 FROM device_job WHERE request_enc IS NOT NULL LIMIT 1", ()),
    ])[0]:
        raise ValueError("Drain or cancel queued device jobs before taking a snapshot")


def file_digest(path):
    digest = hashlib.sha256()
    with read_file(path) as db:
        while block := db.read(CHUNK):
            digest.update(block)
    return digest.hexdigest()


def unpack_update_copy(stream, entry, out=None, deadline=None):
    """Bound expansion before writing anything to a recovery stage. Also used for read-back."""
    size, expected = entry.get("uncompressedBytes"), entry.get("sha256")
    if (type(size) is not int or not 0 < size <= UPDATE_RAW_LIMIT
            or not isinstance(expected, str) or not DIGEST.fullmatch(expected)):
        raise ValueError("Invalid compressed update snapshot metadata")
    if out is not None:
        space = os.statvfs(out.name)
        if size + 256 * 1024**2 > space.f_bavail * space.f_frsize:
            raise ValueError("Not enough space for update snapshot recovery")
    digest = hashlib.sha256()
    remaining = size
    with gzip.GzipFile(fileobj=stream, mode="rb") as archive:
        while remaining:
            if deadline is not None and time.monotonic() > deadline:
                raise TimeoutError("Update snapshot verification")
            block = archive.read(min(CHUNK, remaining))
            if not block:
                raise ValueError("Truncated update snapshot")
            if out is not None:
                out.write(block)
            digest.update(block)
            remaining -= len(block)
        if archive.read(1) or digest.hexdigest() != expected:
            raise ValueError("Update snapshot size or checksum mismatch")


def pack_update_copy(path, room, deadline):
    """Compress only a closed, checked SQLite copy. Retain the plain copy until verified."""
    with read_file(path) as source:
        size = os.fstat(source.fileno()).st_size
        if size < 64 * 1024**2 or size > UPDATE_RAW_LIMIT or room <= 0:
            return None
        # Never exceed the space left for both the new archive and the staging copy.
        limit = min(room, size - size // 10)
        digest = hashlib.sha256()
        compressor = zlib.compressobj(1, wbits=31)
        with tempfile.NamedTemporaryFile(dir=path.parent) as tmp:
            while True:
                if time.monotonic() > deadline:
                    raise TimeoutError("Update snapshot compression")
                block = source.read(CHUNK)
                digest.update(block)
                data = compressor.compress(block) if block else compressor.flush()
                if tmp.tell() + len(data) > limit:
                    return None
                tmp.write(data)
                if not block:
                    break
            entry = {"uncompressedBytes": size, "sha256": digest.hexdigest()}
            tmp.flush()
            os.fsync(tmp.fileno())
            tmp.seek(0)
            unpack_update_copy(tmp, entry, deadline=deadline)
            os.link(tmp.name, path.with_suffix(".sqlite.gz"))
            return entry


def has_sidecar(path):
    for suffix in SIDECARS:
        try:
            path.with_name(path.name + suffix).lstat()
        except FileNotFoundError:
            continue
        return True
    return False


def isolate(path, name):
    """In a private staging directory only. Never change the original or the snapshot objects."""
    if has_sidecar(path):
        raise ValueError(f"Unexpected SQLite sidecar for {name}")
    names, columns = staged_sql(path, [
        ("SELECT name FROM sqlite_schema WHERE type='table'", ()),
        ("PRAGMA table_info([trigger])", ()),
    ])
    tables = {row[0] for row in names}
    if Path(name).name not in CORE_DBS and not tables.intersection(
            {"im_outbox", "device_operation", "im_connection"}):
        return None

    reads, updates, checks = {}, [], []

    def hold(table, key, column, states, replacement):
        if table not in tables:
            return
        match = f"{column} IN ({','.join('?' for _ in states)})"
        unknown = " OR " + column + "='uncertain'" if replacement == "uncertain" else ""
        reads[table] = (f"SELECT {key}, {column} FROM [{table}] "
                        f"WHERE {match}{unknown} ORDER BY {key}", states)
        updates.append((f"UPDATE [{table}] SET {column}=? WHERE {match}", (replacement, *states)))
        checks.append((f"SELECT 1 FROM [{table}] WHERE {match} LIMIT 1", states))

    hold("im_outbox", "message_id", "status", ("pending", "sending", "failed"), "uncertain")
    hold("device_operation", "call_id", "state", ("queued", "sent"), "uncertain")
    hold("im_connection", "connection_id", "enabled", (1,), 0)
    if "bot" in tables:
        # Disabling a Bot cancels unconsumed edit notifications. Record the IDs first.
        if "bot_edit" in tables:
            reads["bot_edit"] = ("SELECT DISTINCT edit_id,'pending' FROM bot_edit ORDER BY edit_id", ())
        if "bot_event" in tables:
            reads["bot_event"] = ("SELECT seq,'pending' FROM bot_event WHERE revision IS NOT NULL ORDER BY seq", ())
        hold("bot", "bot_id", "paused", (0,), 1)
        if "trigger" in tables and "enabled" not in {row[1] for row in columns}:
            staged_sql(path, [("ALTER TABLE [trigger] ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1", ())], write=True)
        hold("trigger", "trigger_id", "enabled", (1,), 0)
        hold("delivery", "delivery_id", "status",
             ("queued", "starting", "running"), "interrupted")
    if Path(name).name in {"statev2.sqlite", "state.sqlite"}:
        hold("scheduled_tasks", "task_id", "enabled", (1,), 0)
        hold("scheduled_task_webhook_pending", "delivery_id", "state",
             ("pending", "dispatching", "running"), "failed")
    # Check all tables after all triggers ran, including those of later updates.
    results = staged_sql(path, [*reads.values(), *updates, *checks], write=True)
    if any(results[len(reads) + len(updates):]):
        raise ValueError("Failed to isolate restored actions")
    actions = [{"kind": table, "id": item, "before": previous}
               for table, rows in zip(reads, results) for item, previous in rows]
    check_db(path)
    return {"path": name, "digest": file_digest(path), "actions": actions}


def write_review(root, snapshot, protected):
    if not protected:
        return
    with (root / REVIEW).open("x", encoding="utf-8") as stream:
        json.dump({"snapshot": snapshot, "databases": protected}, stream, sort_keys=True)
        stream.flush()
        os.fsync(stream.fileno())


def review(destination):
    root = destination.resolve(strict=True)
    with read_file(root / REVIEW) as stream:
        raw = stream.read()
    record = json.loads(raw)
    for item in record["databases"]:
        path = root / item["path"]
        if not path.resolve(strict=True).is_relative_to(root) or path.resolve() != path:
            raise ValueError("Review requires a physical database below the recovery directory")
        if file_digest(path) != item["digest"] or has_sidecar(path):
            raise ValueError("Recovered database changed. Restore to a fresh directory and review again.")
    return {**record, "review": sha(raw)}


def activate(destination, confirmation, source_stopped):
    if not source_stopped or review(destination)["review"] != confirmation:
        raise ValueError("Confirm the source is stopped and supply the current review digest")
    # Only release the startup interlock. Each external connection and trigger remains disabled.
    (destination / REVIEW).unlink()


def recover_update(base, snapshot, release):
    """Finish an interrupted restore from a legacy updater, with the service already stopped."""
    base, snapshot = base.resolve(strict=True), snapshot.resolve(strict=True)
    with read_file(snapshot / "index.json") as stream:
        raw = stream.read()
    index = json.loads(raw)
    if index["release"] != release or any(Path(p).name in CORE_DBS for p in index["skipped"]):
        raise ValueError("Wrong release or incomplete action database backup")
    dirs = {base / "pac", base / "userdata"}
    required = {folder / name for folder in dirs for name in CORE_DBS
                if (folder / name).exists() or (folder / name).is_symlink()}
    staged, protected = {}, []
    with tempfile.TemporaryDirectory(dir=base) as folder:
        stage = Path(folder)
        for item in index["saved"]:
            target, file = Path(item["path"]), item["file"]
            if (target.parent not in dirs or target.resolve() != target or
                    target.name == "server-owner.sqlite" or target.suffix not in (".db", ".sqlite")
                    or target in staged or not re.fullmatch(r"[0-9]+\.sqlite(?:\.gz)?", file)):
                raise ValueError("Unsafe update snapshot entry")
            path = stage / file.removesuffix(".gz")
            with read_file(snapshot / file) as source, path.open("xb") as out:
                if file.endswith(".gz"):
                    unpack_update_copy(source, item, out)
                else:
                    shutil.copyfileobj(source, out)
            if not sqlite_file(path):
                raise ValueError("Invalid update snapshot database")
            check_db(path, allow_queued=True)
            entry = isolate(path, target.relative_to(base).as_posix())
            if entry:
                protected.append(entry)
            staged[target] = path
        if not required.issubset(staged):
            raise ValueError("Missing a required database in update snapshot")
        # Place the interlock before touching any live database. On an interrupted replacement
        # a retry may republish only this exact set, never an unrelated recovery.
        write_review(stage, sha(raw), protected)
        marker = base / REVIEW
        if marker.exists() and (not protected or file_digest(marker) != file_digest(stage / REVIEW)):
            raise ValueError("Another recovery is already pending review")
        if protected:
            (stage / REVIEW).replace(marker)
        for target, path in staged.items():
            for suffix in SIDECARS:
                target.with_name(target.name + suffix).unlink(missing_ok=True)
            path.replace(target)


def encode(source, repo):
    blocks = []
    with read_file(source) as stream:
        before = os.fstat(stream.fileno())
        while block := stream.read(CHUNK):
            blocks.append(store_object(repo, block))
        after = os.fstat(stream.fileno())
        if before.st_mtime_ns != after.st_mtime_ns or before.st_size != after.st_size:
            raise ValueError(f"File changed during snapshot: {source}")
    return blocks


def walk(directory):
    # Unlike glob, propagate permission and IO errors instead of omitting a subtree.
    for path in sorted(directory.iterdir()):
        yield path
        if stat.S_ISDIR(path.lstat().st_mode):
            yield from walk(path)


def backup(source, repo):
    if source.is_symlink() or repo.is_symlink():
        raise ValueError("Use physical directories")
    source, repo = source.resolve(strict=True), repo.resolve()
    if not source.is_dir() or source.is_relative_to(repo) or repo.is_relative_to(source):
        raise ValueError("Source and repository must be separate directories")
    repo.mkdir(mode=0o700, parents=True, exist_ok=True)
    if repo.stat().st_mode & 0o077 or repo.stat().st_uid != os.geteuid():
        raise ValueError("Repository must be private and owned by this account")
    entries = []
    for path in walk(source):
        if path.name == REVIEW:
            raise ValueError("Cannot back up a recovery pending review")
        mode = path.lstat().st_mode
        if not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
            raise ValueError(f"Unsupported file or symbolic link: {path}")
        entry = {"path": path.relative_to(source).as_posix(), "mode": mode & 0o777}
        if stat.S_ISDIR(mode):
            entry["type"] = "dir"
        elif any(path.name.endswith(s) and path.with_name(path.name[:-len(s)]).is_file()
                 and sqlite_file(path.with_name(path.name[:-len(s)]))
                 for s in SIDECARS if len(path.name) > len(s)):
            continue
        elif sqlite_file(path):
            # SQLite backup captures committed WAL pages and excludes unfinished transactions.
            entry["type"] = "sqlite"
            with tempfile.TemporaryDirectory(dir=repo) as work:
                copy = Path(work) / "copy.db"
                with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db, \
                        closing(sqlite3.connect(copy)) as dest:
                    db.execute("PRAGMA trusted_schema=OFF")
                    db.backup(dest)
                check_db(copy)
                entry["blocks"] = encode(copy, repo)
        else:
            entry.update(type="file", blocks=encode(path, repo))
        entries.append(entry)
    manifest = json.dumps({"format": 1, "entries": entries}, sort_keys=True).encode()
    if len(manifest) > 64 * 1024 * 1024:
        raise ValueError("Snapshot manifest is too large")
    return store_object(repo, manifest)


def restore(repo, key, output):
    repo = repo.resolve(strict=True)
    if output.is_symlink() or output.exists():
        raise FileExistsError("Restore requires a new directory")
    output = output.resolve()
    if output.is_relative_to(repo):
        raise ValueError("Restore outside the repository")
    manifest = json.loads(load_object(repo, key, 64 * 1024 * 1024))
    if manifest.get("format") != 1 or not isinstance(manifest.get("entries"), list):
        raise ValueError("Unknown snapshot format")
    with tempfile.TemporaryDirectory(dir=output.parent) as stage:
        root = Path(stage)
        permissions = []
        databases = []
        for entry in manifest["entries"]:
            name, mode, kind = entry["path"], entry["mode"], entry["type"]
            if not isinstance(name, str) or any(part in ("", ".", "..", REVIEW) for part in name.split("/")):
                raise ValueError("Unsafe path")
            if type(mode) is not int or not 0 <= mode <= 0o777 or kind not in ("file", "sqlite", "dir"):
                raise ValueError("Invalid file metadata")
            path = root / name
            if kind == "dir":
                path.mkdir(mode=0o700)
            else:
                with path.open("xb") as stream:
                    for block in entry["blocks"]:
                        stream.write(load_object(repo, block))
                if kind == "sqlite" or sqlite_file(path):
                    check_db(path)
                    databases.append((path, name))
            permissions.append((path, mode))
        protected = [entry for path, name in databases if (entry := isolate(path, name))]
        write_review(root, key, protected)
        for path, mode in reversed(permissions):
            path.chmod(mode)
        # Claim a new path exclusively. Never merge into a running installation.
        output.mkdir(mode=0o700)
        try:
            root.rename(output)
        except OSError:
            output.rmdir()
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    save = commands.add_parser("backup")
    save.add_argument("source", type=Path)
    load = commands.add_parser("restore")
    commands.add_parser("review").add_argument("destination", type=Path)
    enable = commands.add_parser("activate")
    enable.add_argument("destination", type=Path)
    enable.add_argument("--review", required=True)
    enable.add_argument("--source-stopped", action="store_true", required=True)
    legacy = commands.add_parser("recover-update", help="for the ACO updater, with the service stopped")
    legacy.add_argument("base", type=Path)
    legacy.add_argument("snapshot", type=Path)
    legacy.add_argument("release")
    legacy.add_argument("--service-stopped", action="store_true", required=True)
    for command in (save, commands.add_parser("verify"), load):
        command.add_argument("repository", type=Path)
        if command is not save:
            command.add_argument("snapshot")
            if command is load:
                command.add_argument("destination", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    if args.command == "backup":
        print(backup(args.source, args.repository))
    elif args.command == "restore":
        restore(args.repository, args.snapshot, args.destination)
        if (args.destination / REVIEW).exists():
            print("ACO recovery isolated. Use 'review' to inspect held actions before activation.")
    elif args.command == "review":
        print(json.dumps(review(args.destination), indent=2))
    elif args.command == "activate":
        activate(args.destination, args.review, args.source_stopped)
        print("Startup unlocked. Review each paused connection, schedule, and uncertain receipt.")
    elif args.command == "recover-update":
        recover_update(args.base, args.snapshot, args.release)
    else:
        with tempfile.TemporaryDirectory() as directory:
            restore(args.repository, args.snapshot, Path(directory) / "verify")
        print("OK")


if __name__ == "__main__":
    main()
