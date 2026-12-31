"""Run a one-shot CLI with Linux Landlock. Fail closed without filesystem isolation."""
import ctypes
import os
from pathlib import Path
import resource
import sys

resource.setrlimit(resource.RLIMIT_CORE, (0, 0))

home = Path.home()
agent, *args = sys.argv[1:]
# Only grant the selected CLI its own state, never the entire home directory.
state = {
    "grok": [".grok/auth.json"],
    "kiro-cli": [],
    # The bundled model list can lag the list cached by the installed CLI.
    # Share only the read-only catalog, not its cache directory or plugins.
    "opencode": [".cache/opencode/models.json"],
    "cursor-agent": [".cursor/cli-config.json", ".config/cursor"],
    "muse": [".config/muse/auth.json", ".local/share/muse/auth.json"],
    "devin": [".local/share/devin/credentials.toml", ".config/devin"],
    "gemini": [".gemini/trustedFolders.json", ".gemini/gemini-credentials.json", ".gemini/oauth_creds.json", ".gemini/google_accounts.json", ".gemini/settings.json"],
    "agy": [".config/antigravity/credential-user-scope", ".gemini/antigravity-cli/antigravity-oauth-token"],
    "fx": [".config/fx/auth.json", ".local/share/fx/auth.json", ".fx/auth.json"],
}[agent]
# The older-kernel branch below re-enters here inside the read-only mount
# namespace. Only the host constructs this invocation and the reviewed flags.
mounted = __file__ == "/pac-restrict.py"
if mounted:
    binary = Path(args.pop(0))
else:
    # Resolve vendor launchers before entering the sandbox. Do not grant shell execution.
    binary = Path(args.pop(0)).resolve(strict=True)
    if agent == "cursor-agent":
        args = [str(binary.with_name("index.js")), *args]
        binary = binary.with_name("node")
    elif agent == "muse":
        version = binary.with_name(".muse-version").read_text().strip()
        binary = binary.with_name("muse-bin-" + version)
    elif agent == "gemini":
        args = [str(binary), *args]
        binary = Path("/opt/pac/node/bin/node")
    elif agent in ("opencode", "kiro-cli"):
        sys.dont_write_bytecode = True
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from cli_auth import prepare_kiro, prepare_opencode
        if agent == "opencode":
            prepare_opencode(home, Path.cwd() / "home", args)
        elif not os.environ.get("KIRO_API_KEY"):
            prepare_kiro(home, Path.cwd())

libc = ctypes.CDLL(None, use_errno=True)


def check(result):
    if result < 0:
        raise OSError(ctypes.get_errno(), "Landlock")
    return result


# Linux x86_64 and arm64: landlock_create_ruleset, add_rule, restrict_self.
abi = check(libc.syscall(444, 0, 0, 1))
read_dirs = [Path(p) for p in ("/usr/lib", "/usr/share", "/etc/ssl", "/sys/devices/system/cpu")]
read_files = [Path(p) for p in ("/etc/hosts", "/etc/resolv.conf", "/etc/nsswitch.conf",
                                "/etc/passwd", "/etc/ld.so.cache", "/etc/localtime")]
if agent == "cursor-agent":
    read_dirs.append(binary.parent)
if agent == "gemini":
    script = Path(args[0])
    package = next((p for p in script.parents if p.parts[-2:] == ("@google", "gemini-cli")), None)
    if not package:
        raise RuntimeError("Unknown Gemini installation")
    read_dirs.append(package)
for name in state:
    path = home / name
    if agent == "opencode" and not path.is_file():
        continue
    if path.exists() and path.resolve() == path:
        (read_dirs if path.is_dir() else read_files).append(path)

# Landlock gained TRUNCATE in ABI 3. Earlier kernels need an independent
# read-only mount boundary as well as Landlock. Never fall back to an
# unsandboxed process if user namespaces, bwrap or Landlock are unavailable.
if abi < 1:
    raise RuntimeError("Landlock unavailable")
# Bun reads the child server's process maps. Muse walks parent directories.
# Only allow those operations inside a private PID and mount namespace.
if (abi < 3 or agent in ("opencode", "muse")) and not mounted:
    cwd = str(Path.cwd())
    command = ["/usr/bin/bwrap", "--unshare-user", "--unshare-pid", "--unshare-ipc",
               "--unshare-uts", "--die-with-parent", "--new-session", "--cap-drop", "ALL",
               "--proc", "/proc", "--dev", "/dev", "--symlink", "usr/lib", "/lib"]
    for path in [*read_dirs, *read_files, Path("/lib64/ld-linux-x86-64.so.2"),
                 Path("/usr/bin/python3"), binary]:
        if path.exists() and not (path == binary and binary.parent in read_dirs):
            command += ["--ro-bind", str(path), str(path)]
    command += ["--ro-bind", __file__, "/pac-restrict.py", "--bind", cwd, cwd, "--chdir", cwd,
                "--", "/usr/bin/python3", "-I", "/pac-restrict.py", agent, str(binary), *args]
    os.execv(command[0], command)

# ABI 1 handles EXECUTE through MAKE_SYM, ABI 2 adds REFER, ABI 3 adds TRUNCATE.
handled = (1 << (12 + min(abi, 3))) - 1
rules = check(libc.syscall(444, ctypes.byref(ctypes.c_uint64(handled)), 8, 0))


def allow(path, access):
    try:
        fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
    except FileNotFoundError:
        return
    try:
        entry = (ctypes.c_uint64 * 2)(access, fd)
        check(libc.syscall(445, rules, 1, ctypes.byref(entry), 0))
    finally:
        os.close(fd)


for path in read_dirs:
    allow(path, 12)  # READ_FILE | READ_DIR
for path in [*read_files, "/dev/urandom", "/proc/meminfo", "/proc/cpuinfo"]:
    allow(path, 4)
for path in ("/lib64/ld-linux-x86-64.so.2", "/lib/ld-linux-aarch64.so.1", binary):
    allow(path, 5)
for name in ("maps", "status", "stat", "cmdline", "mountinfo", "auxv"):
    allow("/proc/self/" + name, 4)
if mounted and agent == "opencode":
    allow("/proc", 12)
if mounted and agent in ("opencode", "muse"):
    allow("/", 8)  # READ_DIR in the sandbox only
allow("/dev/null", 6)
# Isolate CLI caches, databases and logs. Symlinks keep credentials read-only.
work = Path.cwd() / "home"
work.mkdir(mode=0o700, exist_ok=True)
project = Path.cwd() / "project"
project.mkdir(mode=0o700)
if "--prompt-file" in args:
    Path("prompt.txt").rename(project / "prompt.txt")
for name in state:
    path = home / name
    if path in read_files or path in read_dirs:
        target = work / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.symlink_to(path)
os.environ["HOME"] = str(work)
allow(".", handled & ~1)
check(libc.prctl(38, 1, 0, 0, 0))  # PR_SET_NO_NEW_PRIVS
check(libc.syscall(446, rules, 0))
os.close(rules)
if agent == "kiro-cli" and Path("kiro-auth").exists():
    # Run the installed version's own database migrations under the same
    # restrictions as generation, then restore only its authentication rows.
    import json
    import sqlite3
    import subprocess
    rows = json.loads(Path("kiro-auth").read_text())
    Path("kiro-auth").unlink()
    subprocess.run([binary, "whoami", "--format", "json"], cwd=project, timeout=15,
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    db = sqlite3.connect(work / ".local/share/kiro-cli/data.sqlite3")
    db.executemany("INSERT OR REPLACE INTO auth_kv(key,value) VALUES(?,?)", rows)
    db.commit()
    db.close()
os.chdir(project)
if agent == "opencode" and args and args[0] == "run":
    # v2 normally creates a service under the user's home. Keep each turn
    # in-process in the sandbox. v1 does not accept the standalone flag.
    import subprocess
    version = subprocess.run([binary, "--version"], timeout=15, stdin=subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True)
    if version.stdout.strip().lstrip(b"v").startswith(b"2."):
        args.append("--standalone")
os.execv(binary, [str(binary), *args])
