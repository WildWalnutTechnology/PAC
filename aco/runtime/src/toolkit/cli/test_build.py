"""Exercise the shipped stdlib-only launcher without installing any build tools."""
import fcntl
import importlib.util
import os
from pathlib import Path
from unittest.mock import patch
import select
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("build.py")
spec = importlib.util.spec_from_file_location("build", SCRIPT)
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)


class BuildTests(unittest.TestCase):
    def test_finite_commands(self):
        for command in (
            "pnpm -w build", "pnpm --workspace-root run typecheck", "npm -w site run build",
            "npm --prefix app run build", "pnpm --filter site build", "pnpm -C sub run compile",
            "npm run typecheck", "npm run-script build", "yarn build", "bun run build",
            "pnpm --filter app run build:client", "npm run build:prod", "yarn typecheck:backend",
            "pnpm exec tsc -p .", "npx --yes vite build", "tsc --noEmit", "cargo check",
            "go build ./...", "make all", "ninja -C out", "cmake --build build",
            "docker compose build", "docker buildx build .",
        ):
            tool, *args = command.split()
            self.assertTrue(build.is_build(tool, args), command)
        for command in (
            "tsc -v", "tsc -watch", "make -v", "pnpm run build --dry-run",
            "npm --version", "npm install", "pnpm dev", "npm run build -- --watch=true",
            "npm run dev -- build", "bun run start", "npx tsc --watch", "vite build -w",
            "npm run build:watch", "pnpm build:dev", "yarn build:site:serve", "ninja -t rules",
            "make --dry-run", "ninja -n", "npm run build:preview",
            "tsc -w", "make dev", "docker compose up --build", "docker inspect image", "go run main.go",
        ):
            tool, *args = command.split()
            self.assertFalse(build.is_build(tool, args), command)

    def test_recursive_pnpm_shares_workers_and_keeps_explicit_limits(self):
        args = ["-r", "run", "build"]
        old = os.getcwd()
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            manifest = root / "pnpm-workspace.yaml"
            manifest.write_text("packages: ['apps/*']\n")
            (root / "apps").mkdir()
            os.chdir(root / "apps")
            try:
                self.assertTrue(build.recursive_workspace(args, {}))
                self.assertFalse(build.recursive_workspace(["build"], {}))
                self.assertFalse(build.recursive_workspace(args, {"PNPM_CONFIG_WORKSPACE_CONCURRENCY": "1"}))
                self.assertFalse(build.recursive_workspace(["--dir", "elsewhere", *args], {}))
                explicit = ["--workspace-concurrency=5", *args]
                self.assertTrue(build.is_build("pnpm", explicit))
                self.assertFalse(build.recursive_workspace(explicit, {}))
                with patch.dict(os.environ, {"HOME": d}, clear=True), patch.object(os, "nice"), \
                        patch.object(build, "read", return_value=""):
                    build.tune("pnpm", 2, args)
                    self.assertEqual(os.environ["pnpm_config_workspace_concurrency"], "2")
                    self.assertEqual(os.environ["GOMAXPROCS"], "1")
                manifest.write_text("workspaceConcurrency: 1\n")
                self.assertFalse(build.recursive_workspace(args, {}))
            finally:
                os.chdir(old)

    def test_ancestors_and_working_set(self):
        mib = build.MIB
        values = {
            "/proc/self/cgroup": "0::/a/leaf",
            "/proc/meminfo": "MemTotal: 8388608 kB\nMemAvailable: 4194304 kB",
            "/sys/fs/cgroup/a/leaf/cpu.max": "max 100000",
            "/sys/fs/cgroup/a/cpu.max": "250000 100000",
            "/sys/fs/cgroup/a/memory.max": str(3500 * mib),
            "/sys/fs/cgroup/a/memory.high": str(3200 * mib),
            "/sys/fs/cgroup/a/memory.current": str(2000 * mib),
            "/sys/fs/cgroup/a/memory.stat": "inactive_file " + str(300 * mib),
        }
        read = lambda p: values.get(p, "")
        self.assertEqual(build.resources(read, 12), (2, 3200, 1500, 0))
        self.assertEqual(build.resources(read, 1), (1, 3200, 1500, 0))
        values["/sys/fs/cgroup/cpu.max"] = "50000 100000"
        values["/sys/fs/cgroup/a/memory.current"] = str(3900 * mib)
        self.assertEqual(build.resources(read, 12), (1, 3200, 0, 0))
        values["/proc/self/cgroup"] = "0::/../outside"
        self.assertEqual(build.resources(read, 4), (4, 8192, 4096, 0))

    def test_memory_stalls_with_available_ram_and_recovery(self):
        values = {
            "/proc/self/cgroup": "0::/agents/task",
            "/proc/meminfo": "MemTotal: 8388608 kB\nMemAvailable: 4194304 kB",
            "/proc/pressure/memory": "some avg10=12.5\nfull avg10=2.00 avg60=0.5 total=320000",
            "/sys/fs/cgroup/agents/task/memory.pressure": "full avg10=0.10",
            "/sys/fs/cgroup/agents/memory.pressure": "full avg10=10.21",
        }
        def limits():
            machine = build.resources(lambda path: values.get(path, ""), 4)
            return machine, build.budget(*machine), build.burst_limit(*machine)
        self.assertEqual(limits(), ((4, 8192, 4096, 10.21), (1, 1), 0))
        values["/sys/fs/cgroup/agents/memory.pressure"] = "full avg10=0.08"
        self.assertEqual(limits(), ((4, 8192, 4096, 2), (2, 2), 0))
        for unsupported in ("", "some avg10=99.00", "full avg10=nan", "full avg10=bad"):
            values["/proc/pressure/memory"] = unsupported
            self.assertEqual(limits(), ((4, 8192, 4096, 0.1), (2, 2), 4))
        self.assertEqual(build.budget(4, 8192, 200, 10.21), (0, 1))

    def test_adaptive_limits(self):
        self.assertEqual(build.budget(1, 1500, 1300), (1, 1))
        self.assertEqual(build.budget(4, 3900, 3700), (2, 2))
        self.assertEqual(build.budget(4, 3900, 700), (1, 1))
        self.assertEqual(build.budget(4, 3900, 300), (0, 1))
        self.assertEqual(build.budget(16, 32768, 30000), (8, 2))
        self.assertLessEqual(build.budget(64, 2048, 1800)[1], 3)
        self.assertEqual(build.burst_limit(4, 3920, 3800), 4)
        self.assertEqual(build.burst_limit(4, 3920, 1900), 0)
        self.assertEqual(build.burst_limit(16, 2048, 2000), 0)
        self.assertEqual(build.burst_limit(32, 65536, 4096), 4)

    def test_extra_workers_require_actual_cpu_slack_within_ancestor_quota(self):
        values = {
            "/proc/self/cgroup": "0::/slice/job",
            "/sys/fs/cgroup/slice/cpu.max": "200000 100000",
        }
        def sample(time, idle, used):
            values["/proc/stat"] = (
                f"cpu0 {time * 100 - idle} 0 0 {idle} 0 0 0 0\n"
                f"cpu1 0 0 0 {time * 100} 0 0 0 0\n"
                f"cpu2 {time * 100 - idle} 0 0 {idle} 0 0 0 0\n"
            )
            values["/sys/fs/cgroup/slice/cpu.stat"] = f"usage_usec {used}"
            with patch.object(build.time, "monotonic", return_value=time):
                return build.cpu_sample(lambda p: values.get(p, ""), {0, 2})
        first = sample(1, 20, 0)
        self.assertTrue(build.spare_cpu(first, sample(2, 75, 900_000)))
        self.assertFalse(build.spare_cpu(first, sample(2, 35, 900_000)))
        self.assertFalse(build.spare_cpu(first, sample(2, 95, 1_900_000)))
        self.assertFalse(build.spare_cpu(first, first))
        values["/sys/fs/cgroup/slice/cpu.max"] = "100000 100000"
        self.assertFalse(build.spare_cpu(first, sample(2, 90, 100_000)))

    def test_io_wait_and_short_memory_stalls_do_not_look_like_idle_cpu(self):
        def sample(t, io, memory, avg=0):
            files = {
                "/proc/self/cgroup": "0::/agents/task",
                "/proc/stat": f"cpu0 0 0 0 {t*100} 0 0 0 0",
                "/proc/pressure/io": f"some avg10=22.1 total=888888\nfull avg10={avg} total={io}",
                "/sys/fs/cgroup/agents/memory.pressure": f"full avg10=0.0 total={memory}",
            }
            with patch.object(build.time, "monotonic", return_value=t):
                return build.cpu_sample(lambda path: files.get(path, ""), {0})
        start = sample(1, 0, 0)
        self.assertTrue(build.spare_cpu(start, sample(2, 49_999, 9_999)))
        self.assertFalse(build.spare_cpu(start, sample(2, 50_000, 0)))
        self.assertFalse(build.spare_cpu(start, sample(2, 0, 10_000)))
        self.assertFalse(build.spare_cpu(start, sample(2, 0, 0, 5.0)))
        # A quiet interval after sustained pressure restores the opportunity.
        self.assertTrue(build.spare_cpu(sample(2, 50_000, 0, 5.0), sample(4, 122_000, 10_001, 3)))

    def test_shrinking_queue_counts_high_slots_and_releases_on_kill(self):
        with tempfile.NamedTemporaryFile() as lock:
            child = subprocess.Popen([
                sys.executable, "-IS", "-c",
                "import sys,fcntl; f=open(sys.argv[1],'r+');"
                "fcntl.lockf(f,fcntl.LOCK_EX,1,4); print('ready',flush=True); input()",
                lock.name,
            ], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            with child:
                try:
                    self.assertEqual(child.stdout.readline(), b"ready\n")
                    self.assertFalse(build.reserve(lock.fileno(), 1))
                    self.assertTrue(build.reserve(lock.fileno(), 2))
                    fcntl.lockf(lock, fcntl.LOCK_UN)
                finally:
                    child.kill()
            self.assertTrue(build.reserve(lock.fileno(), 1))

    def test_lock_safety(self):
        with tempfile.TemporaryDirectory() as d:
            real = Path(d) / "real"
            alias = Path(d) / "alias"
            real.write_text("untouched")
            alias.symlink_to(real)
            with self.assertRaises(OSError):
                build.private_lock(alias)
            real.chmod(0o644)
            with self.assertRaises(PermissionError):
                build.private_lock(real)
            real.chmod(0o600)
            os.link(real, Path(d) / "other-name")
            with self.assertRaises(PermissionError):
                build.private_lock(real, sharing=True)
            self.assertEqual(real.read_text(), "untouched")

    def test_only_continuous_memory_pressure_times_out_the_head_of_the_queue(self):
        enough = (4, 4096, 3600)
        low = (4, 4096, 120)
        clock = 0

        def elapsed(_seconds):
            nonlocal clock
            clock += 31

        with tempfile.NamedTemporaryFile() as lock, \
                patch.object(build.time, "monotonic", lambda: clock), \
                patch.object(build.time, "sleep", elapsed):
            fd = os.dup(lock.fileno())
            with patch.object(build, "private_lock", return_value=fd), \
                    patch.object(build, "resources", side_effect=[enough] * 3 + [low, enough, low, enough]), \
                    patch.object(build, "reserve", side_effect=[False] * 4 + [True]):
                self.assertEqual(build.admit(False), 2)
                os.close(fd)
            with patch.object(build, "private_lock", return_value=os.dup(lock.fileno())), \
                    patch.object(build, "resources", return_value=low):
                with self.assertRaisesRegex(SystemExit, "insufficient memory"):
                    build.admit(False)

    def test_lease_survives_exec_and_preserves_job_overrides(self):
        # Use a private queue for this test, even on a developer's running ACO.
        with tempfile.NamedTemporaryFile() as lock:
            script = """
import sys
sys.path.insert(0, sys.argv[1])
import build
acquire = build.private_lock
build.private_lock = lambda path: acquire(sys.argv[2])
build.resources = lambda: (4, 4096, 3600)
build.main(["--", "--", sys.executable, "-IS", "-c", sys.argv[3]])
"""
            report = """
import os
print(os.environ['PAC_BUILD_ACTIVE'], os.environ['GOMAXPROCS'],
      os.environ['RAYON_NUM_THREADS'], flush=True)
input()
"""
            child = subprocess.Popen(
                [sys.executable, "-BIS", "-c", script, str(SCRIPT.parent.resolve()), lock.name, report],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, env={"GOMAXPROCS": "7", "PATH": os.defpath})
            with child:
                try:
                    self.assertTrue(select.select([child.stdout], [], [], 5)[0])
                    self.assertEqual(child.stdout.readline(), b"1 7 2\n")
                    self.assertFalse(build.reserve(lock.fileno(), 1))
                finally:
                    child.terminate()
            self.assertTrue(build.reserve(lock.fileno(), 1))

    def test_opt_in_share_only_overlaps_and_preserves_exit_code(self):
        with tempfile.TemporaryDirectory() as d:
            env = {"HOME": d, "PATH": os.defpath, "PAC_BUILD_SCHEDULER": "0"}
            cmd = [sys.executable, "-IS", str(SCRIPT), "--", "--share", "immutable1",
                   "--", sys.executable, "-IS", "-c",
                   "open('runs','a').write('x'); print('ready',flush=True); input(); raise SystemExit(7)"]
            def start():
                return subprocess.Popen(cmd, cwd=d, env=env, stdin=subprocess.PIPE,
                                        stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            with start() as leader:
                try:
                    self.assertTrue(select.select([leader.stdout], [], [], 5)[0])
                    self.assertEqual(leader.stdout.readline(), b"ready\n")
                    with start() as follower:
                        try:
                            self.assertTrue(select.select([follower.stderr], [], [], 5)[0])
                            self.assertIn(b"waiting", follower.stderr.readline())
                            leader.communicate(b"\n", timeout=5)
                            self.assertEqual(follower.wait(timeout=5), 7)
                        finally:
                            follower.terminate()
                    self.assertEqual(leader.returncode, 7)
                finally:
                    leader.terminate()
            self.assertEqual((Path(d) / "runs").read_text(), "x")
            with start() as later:
                later.communicate(b"\n", timeout=5)
                self.assertEqual(later.returncode, 7)
            self.assertEqual((Path(d) / "runs").read_text(), "xx")


if __name__ == "__main__":
    unittest.main()
