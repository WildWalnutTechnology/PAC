"""Local build admission for ACO task shells. No daemon, privilege or network access."""
import fcntl
import os
import stat
import sys
import time

MIB = 1024**2
SLOTS = 32
NODE_TOOLS = {"node", "npm", "pnpm", "npx", "yarn", "bun", "tsc", "vite"}
SCRIPTS = {"build", "compile", "typecheck", "type-check"}


def script_args(args, tool=None):
    # Recognize only unambiguous package manager options. Never parse shell strings.
    while args and args[0].startswith("-"):
        option, sep, _ = args[0].partition("=")
        if tool == "pnpm" and option in ("-w", "--workspace-root"):
            args = args[1:]
        elif option in ("--filter", "-C", "--dir", "--prefix", "--workspace", "--cwd", "-w",
                        "--workspace-concurrency"):
            args = args[1 if sep else 2:]
        elif option in ("--silent", "-s", "--recursive", "-r", "--workspaces", "--if-present", "--offline", "--yes", "-y"):
            args = args[1:]
        else:
            return []
    return args


def is_build(tool, args):
    if tool in ("make", "tsc") and "-v" in args:
        return False
    if any(a.split("=", 1)[0] in ("-h", "--help", "--version", "-watch", "--watch", "--watchAll",
                                "--serve", "--dry-run", "--dryRun") for a in args):
        return False
    if tool in ("npm", "pnpm", "bun", "yarn"):
        # Only finite scripts. In particular, never occupy a slot for a dev server.
        rest = script_args(args, tool)
        if rest and rest[0] in ("run", "run-script"):
            rest = script_args(rest[1:], tool)
        elif rest and rest[0] in ("exec", "x"):
            return is_build("npx", rest[1:])
        if not rest or "-w" in rest[1:]:
            return False
        script, *parts = rest[0].split(":")
        return script in SCRIPTS and not any(
            p in ("dev", "watch", "start", "serve", "preview") for p in parts)
    if tool == "npx":
        rest = script_args(args)
        return bool(rest) and rest[0] in ("vite", "tsc") and is_build(rest[0], rest[1:])
    if tool == "vite":
        return args[:1] == ["build"] and "-w" not in args
    if tool == "tsc":
        return "-w" not in args
    if tool == "cargo":
        return args[:1] in (["build"], ["check"], ["test"], ["clippy"])
    if tool == "go":
        return args[:1] in (["build"], ["test"], ["install"])
    if tool == "cmake":
        return args[:1] == ["--build"]
    if tool == "docker":
        return args[:1] == ["build"] or args[:2] in (["buildx", "build"], ["compose", "build"])
    if tool == "ninja" and "-t" in args:
        return False
    return tool in ("make", "ninja") and not any(
        a in ("dev", "watch", "serve", "start", "-n", "--dry-run") for a in args)


def read(path):
    try:
        with open(path, encoding="ascii") as f:
            return f.read().strip()
    except (OSError, UnicodeError):
        return ""


def fields(text):
    return {p[0].rstrip(":"): int(p[1]) for line in text.splitlines()
            if len(p := line.split()) >= 2 and p[1].isdigit()}


def groups(load):
    path = next((s[3:] for s in load("/proc/self/cgroup").splitlines() if s.startswith("0::/")), "")
    if not path or ".." in path.split("/"):
        return
    path = "/" + path.lstrip("/")
    while True:
        base = "/sys/fs/cgroup" + path.rstrip("/") + "/"
        cpu = load(base + "cpu.max").split()
        limited = len(cpu) == 2 and all(p.isdigit() and int(p) for p in cpu)
        yield base, int(cpu[0]) / int(cpu[1]) if limited else None
        if path == "/":
            break
        path = os.path.dirname(path)


def full_pressure(text):
    # "full" counts stalls affecting every non-idle task. "some" includes a
    # single waiting task on an otherwise busy host. Older kernels may lack PSI.
    for line in text.splitlines():
        if line.startswith("full "):
            data = dict(item.split("=", 1) for item in line.split()[1:] if "=" in item)
            try:
                value = float(data.get("avg10", "0"))
            except ValueError:
                value = 0
            total = data.get("total", "")
            return (value if 0 <= value <= 100 else 0, int(total) if total.isdigit() else None)
    return 0, None


def resources(load=read, cores=None):
    if cores is None:
        cores = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else os.cpu_count() or 1
    mem = fields(load("/proc/meminfo"))
    total = mem.get("MemTotal", 2048 * 1024) * 1024
    free = mem.get("MemAvailable", total // 2048) * 1024
    stalled = full_pressure(load("/proc/pressure/memory"))[0]
    # The task scope usually says "max". The actual limit can be on any parent.
    for base, quota in groups(load):
        if quota:
            cores = min(cores, quota)
        stalled = max(stalled, full_pressure(load(base + "memory.pressure"))[0])
        limits = [load(base + k) for k in ("memory.high", "memory.max")]
        limits = [int(n) for n in limits if n.isdigit() and int(n)]
        if limits:
            limit = min(limits)
            total = min(total, limit)
            current = load(base + "memory.current")
            if current.isdigit():
                inactive = fields(load(base + "memory.stat")).get("inactive_file", 0)
                free = min(free, limit - max(0, int(current) - inactive))
    return max(1, int(cores)), total // MIB, max(0, min(total, free)) // MIB, stalled


def cpu_sample(load=read, affinity=None):
    if affinity is None:
        affinity = os.sched_getaffinity(0) if hasattr(os, "sched_getaffinity") else set()
    ticks = {}
    for line in load("/proc/stat").splitlines():
        if not line.startswith("cpu"):
            break
        key, *values = line.split()
        if key[3:].isdigit() and int(key[3:]) in affinity and len(values) >= 8:
            # Steal and IO wait are not available to a compiler. Guest time is included in user.
            ticks[key] = (sum(map(int, values[:8])), int(values[3]))
    hierarchy = list(groups(load))
    quotas = {(base, q): fields(load(base + "cpu.stat")).get("usage_usec")
              for base, q in hierarchy if q}
    # Only the head of a queue considering an extra job pays for this sample.
    stalls = {}
    for kind in ("io", "memory"):
        paths = ["/proc/pressure/" + kind] + [base + kind + ".pressure" for base, _ in hierarchy]
        for path in paths:
            avg, total = full_pressure(load(path))
            if total is not None or avg:
                stalls[kind, path] = (avg, total)
    return time.monotonic(), ticks, quotas, stalls


def spare_cpu(previous, current):
    start, old, old_limits, old_stalls = previous
    end, new, limits, stalls = current
    if end - start < 1 or old.keys() != new.keys() or old_limits.keys() != limits.keys():
        return False
    # IO can leave several cores idle. The smoothed averages also lag behind
    # new bursts of reclaim, so check PSI microsecond deltas over this exact window.
    if stalls.keys() != old_stalls.keys():
        return False
    for key, (avg, total) in stalls.items():
        io = key[0] == "io"
        if avg >= (5 if io else 2):
            return False
        prior = old_stalls[key][1]
        if total is not None and prior is not None:
            # At most 50 ms of IO stalls or 10 ms of memory stalls per second.
            if not 0 <= total - prior < (50_000 if io else 10_000) * (end - start):
                return False
    spare = 0
    for cpu, (total, idle) in new.items():
        delta = total - old[cpu][0]
        if delta > 0:
            spare += (idle - old[cpu][1]) / delta
    for key, usage in limits.items():
        prior = old_limits[key]
        if usage is None or prior is None or usage < prior:
            return False
        spare = min(spare, key[1] - (usage - prior) / ((end - start) * 1_000_000))
    return spare >= 0.8


def burst_limit(cores, total, free, stalled=0):
    # Extra, single-worker builds only after measuring CPU slack. Keep room for another
    # allocator spike in addition to the system reserve. No speculative starts on tiny hosts.
    reserve = min(2048, max(256, total // 6))
    if stalled >= 2 or free < reserve + 1536 or total < 3072:
        return 0
    # A large host may be almost full before this queue starts. Do not size
    # the burst solely from installed RAM while other workloads are resident.
    return min(SLOTS, cores, (total - reserve) // 768, (free - reserve) // 512)


def budget(cores, total, free, stalled=0):
    # Keep interactive work responsive even when several builds arrive before
    # any of their allocators have charged memory to the cgroup.
    reserve = min(2048, max(256, total // 6))
    parallel = min(SLOTS, max(1, cores // 2), max(1, (total - reserve) // 1280))
    if free < min(512, max(128, total // 8)):
        return 0, 1
    # Reclaim or compaction can stall every task while GiBs are still available.
    # Keep forward progress with one worker, and reevaluate at each admission.
    if stalled >= 5 or free < reserve + 768:
        return 1, 1
    slots = min(parallel, max(1, (free - reserve) // 1024))
    workers = max(1, min(8, cores // parallel, (free - reserve) // slots // 512))
    return slots, workers


def private_lock(path, *, sharing=False):
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    info = os.fstat(fd)
    # A shared build may finish between open and fstat. Its unlinked result is
    # valid for this waiter only. Never accept another name for the same inode.
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
            or info.st_mode & 0o077 or info.st_nlink > 1 or (not info.st_nlink and not sharing)):
        os.close(fd)
        raise PermissionError("not a private lock")
    return fd


def reserve(fd, limit):
    # Byte zero serializes admission. Count *all* leases after resizing, even
    # when a surviving build still holds a slot above today's ceiling.
    taken = 0
    chosen = None
    for slot in range(1, SLOTS + 1):
        try:
            fcntl.lockf(fd, fcntl.LOCK_EX | fcntl.LOCK_NB, 1, slot)
        except BlockingIOError:
            taken += 1
            continue
        if chosen is None:
            chosen = slot
        else:
            fcntl.lockf(fd, fcntl.LOCK_UN, 1, slot)
    if chosen is not None and taken < limit:
        return True
    if chosen is not None:
        fcntl.lockf(fd, fcntl.LOCK_UN, 1, chosen)
    return False


def admit(node):
    fd = private_lock("/tmp/aco-build-" + str(os.geteuid()))
    try:
        fcntl.lockf(fd, fcntl.LOCK_EX, 1, 0)
        low_since = None
        sample = None
        while True:
            machine = resources()
            limit, workers = budget(*machine)
            burst = burst_limit(*machine) if node else 0
            # Only the head of a busy queue samples CPU, never an idle daemon. Every
            # extra admission needs its own observation window to avoid a stampede.
            if burst > limit and sample and time.monotonic() - sample[0] >= 1:
                current = cpu_sample()
                if spare_cpu(sample, current):
                    limit, workers = burst, 1
                sample = current
            if limit and reserve(fd, limit):
                fcntl.lockf(fd, fcntl.LOCK_UN, 1, 0)
                # POSIX record locks survive exec, but never leak to a forked
                # background server. Exit, cancellation and SIGKILL free the slot.
                os.set_inheritable(fd, True)
                return workers
            if burst > limit and sample is None:
                sample = cpu_sample()
            elif not burst:
                sample = None
            # Time spent waiting for other builds is not memory starvation. A brief
            # dip after a long queue must not cancel the next healthy build.
            if limit:
                low_since = None
            elif low_since is None:
                low_since = time.monotonic()
            elif time.monotonic() - low_since >= 60:
                sys.exit("ACO: insufficient memory to start a build. Try again after another task finishes.")
            time.sleep(0.25)
    except BaseException:
        os.close(fd)
        raise


def shared(key, argv):
    """One concurrent build for an explicitly immutable input. Never reuse prior results."""
    import hashlib
    import json
    import signal
    import subprocess

    # Include even per-thread credentials in equality, without writing them or argv to disk.
    identity = (os.getcwd(), key, argv, sorted(os.environ.items()))
    digest = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
    directory = "/tmp/aco-build-share-" + str(os.geteuid())
    try:
        os.mkdir(directory, 0o700)
    except FileExistsError:
        pass
    info = os.lstat(directory)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        sys.exit("ACO: unsafe shared build directory")
    path = os.path.join(directory, digest)
    fd = private_lock(path, sharing=True)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("ACO: waiting for the same build", file=sys.stderr, flush=True)
            fcntl.flock(fd, fcntl.LOCK_SH)
            return shared_result(fd)
        if not os.fstat(fd).st_nlink:
            return shared_result(fd)
        # Keep the lock in the scheduled child too if the waiting parent dies.
        child = subprocess.Popen([sys.executable, "-IS", __file__, "--", "--", *argv],
                                 pass_fds=(fd,))
        for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, lambda number, _frame: child.send_signal(number))
        status = child.wait()
        if status < 0:
            status = 128 - status
        os.ftruncate(fd, 0)
        os.write(fd, bytes([status]))
        # Only waiters that already hold this inode can see a result, even on failure.
        os.unlink(path)
        return status
    finally:
        os.close(fd)


def shared_result(fd):
    result = os.read(fd, 2)
    if os.fstat(fd).st_nlink or len(result) != 1:
        sys.exit("ACO: shared build was interrupted")
    return result[0]


def recursive_workspace(args, env):
    # A single recursive pnpm job can itself start several compilers. Only
    # change the default inside a known workspace, never an explicit policy.
    options = {arg.split("=", 1)[0] for arg in args}
    if not options.intersection(("-r", "--recursive")) or options.intersection(
            ("--workspace-concurrency", "--parallel", "-C", "--dir", "--cwd", "--prefix")):
        return False
    if any(k.lower() in ("pnpm_config_workspace_concurrency", "npm_config_workspace_concurrency")
           for k in env):
        return False
    try:
        directory = os.getcwd()
        while True:
            try:
                fd = os.open(os.path.join(directory, "pnpm-workspace.yaml"),
                             os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            except FileNotFoundError:
                if directory == "/":
                    return False
                directory = os.path.dirname(directory)
                continue
            try:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_size > 512 * 1024:
                    return False
                contents = os.read(fd, info.st_size)
                return len(contents) == info.st_size and b"concurrency" not in contents.lower()
            finally:
                os.close(fd)
    except OSError:
        return False


def tune(tool, workers, args=()):
    env = os.environ
    env["PAC_BUILD_ACTIVE"] = "1"
    if tool == "pnpm" and recursive_workspace(args, env):
        packages = min(4, workers)
        env["pnpm_config_workspace_concurrency"] = str(packages)
        workers = max(1, workers // packages)
    for key in ("GOMAXPROCS", "RAYON_NUM_THREADS", "CARGO_BUILD_JOBS", "CMAKE_BUILD_PARALLEL_LEVEL"):
        env.setdefault(key, str(workers))
    if tool in NODE_TOOLS:
        # Short-lived JS heaps can stall in direct compaction even with GiBs
        # available. Respect madvise/never and leave all other processes alone.
        if "[always]" in read("/sys/kernel/mm/transparent_hugepage/enabled"):
            try:
                import ctypes
                ctypes.CDLL(None).prctl(41, 1, 0, 0, 0)  # PR_SET_THP_DISABLE
            except (AttributeError, ImportError, OSError):
                pass
        if "NODE_OPTIONS" not in env:
            env["NODE_OPTIONS"] = "--v8-pool-size=" + str(min(4, workers))
        if "NODE_COMPILE_CACHE" not in env and not env.get("NODE_V8_COVERAGE"):
            cache = os.path.expanduser("~/.cache/aco-node")
            try:
                disk = os.statvfs(os.path.expanduser("~"))
                if disk.f_bavail * disk.f_frsize > 2048 * MIB:
                    env["NODE_COMPILE_CACHE"] = cache
            except OSError:
                pass
    try:
        os.nice(4)
    except OSError:
        pass


def main(argv):
    explicit = argv[:1] == ["--"]
    key = None
    if explicit:
        argv = argv[1:]
        if argv == ["--status"]:
            import json

            cores, total, free, stalled = resources()
            slots, workers = budget(cores, total, free, stalled)
            burst = burst_limit(cores, total, free, stalled)
            print(json.dumps(dict(cores=cores, memoryMiB=total, availableMiB=free,
                                  memoryFullAvg10=stalled,
                                  maxBuilds=slots, workersPerBuild=workers,
                                  nodeBuildsIfIdle=max(slots, burst))))
            return 0
        if argv[:1] == ["--share"]:
            if len(argv) < 4 or not argv[1] or argv[2] != "--":
                sys.exit("Usage: pac build --share IMMUTABLE_INPUT_KEY -- COMMAND [ARGS...]")
            key = argv[1]
            argv = argv[2:]
        if argv[:1] == ["--"]:
            argv = argv[1:]
    if not argv or argv == ["--help"]:
        print("Usage: pac build [--share IMMUTABLE_INPUT_KEY] -- COMMAND [ARGS...] | pac build --status")
        return 0 if argv else 2
    tool = os.path.basename(argv[0])
    # Resolve through the original PATH, including project / toolchain overrides.
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "build-tools") + "/"
    os.environ["PATH"] = ":".join(p for p in os.get_exec_path() if not p.startswith(root))
    os.environ.pop("PAC_BUILD_PATH", None)
    if key and not os.environ.get("PAC_BUILD_ACTIVE"):
        try:
            return shared(key, argv)
        except OSError as error:
            sys.exit("ACO: shared build unavailable: " + error.strerror)
    if (not os.environ.get("PAC_BUILD_ACTIVE") and os.environ.get("PAC_BUILD_SCHEDULER") != "0"
            and (explicit or is_build(tool, argv[1:]))):
        try:
            workers = admit(tool in NODE_TOOLS)
        except OSError:
            # A read-only sandbox may not permit shared locks. Do not widen it.
            workers = 1
        tune(tool, workers, argv[1:])
        if (tool == "ninja" and "MAKEFLAGS" not in os.environ
                and not any(a.startswith("-j") for a in argv[1:])):
            argv.insert(1, "-j" + str(workers))
    # Keep signal handlers and JSON out of the resident set of ordinary waiters.
    import signal

    signal.signal(signal.SIGPIPE, signal.SIG_DFL)
    try:
        os.execvp(argv[0], argv)
    except OSError as error:
        print(f"{argv[0]}: {error.strerror}", file=sys.stderr)
        return 127 if isinstance(error, FileNotFoundError) else 126


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
