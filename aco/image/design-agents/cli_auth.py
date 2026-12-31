"""Project login records into a private CLI home. Do not mount session databases."""
import json
import os
import sqlite3
from contextlib import closing
from pathlib import Path


def private_file(path):
    if not path.exists():
        return False
    info = path.stat()
    if path.resolve() != path or not path.is_file() or info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise RuntimeError("Invalid OpenCode account path")
    return True


def read_database(database):
    for suffix in ("-wal", "-shm", "-journal"):
        if Path(str(database) + suffix).is_symlink():
            raise RuntimeError("Unexpected login database journal")
    db = sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=1)
    db.execute("PRAGMA trusted_schema=OFF")
    db.execute("PRAGMA query_only=ON")
    return closing(db)


def integration_auth(home, provider):
    root = home / ".local/share/opencode"
    database = root / "opencode.db"
    legacy = root / "auth.json"
    if private_file(database):
        with read_database(database) as db:
            if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='credential'").fetchone():
                row = db.execute(
                    "SELECT value,active FROM credential WHERE integration_id=? "
                    "ORDER BY (active IS NOT 0) DESC,active DESC,time_created DESC,id DESC LIMIT 1",
                    (provider,),
                ).fetchone()
                if row:
                    if row[1] == 0 or len(row[0]) > 65536:
                        return None
                    stored = json.loads(row[0])
                    # Do not reuse a custom endpoint's key against a public endpoint.
                    server = (stored.get("metadata") or {}).get("server")
                    if server and (provider not in ("opencode", "opencode-go")
                                   or server.rstrip("/") != "https://opencode.ai/console"):
                        return None
                    if stored.get("type") == "key" and stored.get("key"):
                        return {"type": "api", "key": stored["key"]}
                    if stored.get("type") == "oauth":
                        return stored
                    return None
    if private_file(legacy) and legacy.stat().st_size <= 1048576:
        return json.loads(legacy.read_text()).get(provider)
    return None


def prepare_opencode(home, work, args):
    model = args[args.index("--model") + 1] if "--model" in args else ""
    provider = model.split("/", 1)[0] if "/" in model else "opencode"
    account = integration_auth(home, provider)
    if account:
        target = work / ".local/share/opencode/auth.json"
        target.parent.mkdir(parents=True, mode=0o700)
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump({provider: account}, f)


def prepare_kiro(home, work):
    database = home / ".local/share/kiro-cli/data.sqlite3"
    if not private_file(database):
        return
    with read_database(database) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='auth_kv'").fetchone():
            return
        rows = db.execute("SELECT key,value FROM auth_kv LIMIT 129").fetchall()
        if len(rows) > 128:
            raise RuntimeError("Unexpected number of Kiro login records")
        if rows:
            fd = os.open(work / "kiro-auth", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w") as f:
                json.dump(rows, f)
