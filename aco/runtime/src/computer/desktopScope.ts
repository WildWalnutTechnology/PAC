// oxlint-disable effecttsgo/node-builtin-import -- Linux user-manager and cgroup v2 integration outside Effect.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";

import { memoryCeilingBytes } from "../system/container.ts";
import { hostPlatform } from "../util.ts";

const MiB = 1024 ** 2;
const TASKS = 512;

export function defaultMaxActiveDesktops(bytes = memoryCeilingBytes()): number {
  const fromEnv = Number(process.env.PAC_COMPUTER_MAX_ACTIVE);
  if (Number.isInteger(fromEnv) && fromEnv >= 1) return fromEnv;
  const gib = bytes / 1024 ** 3;
  if (gib <= 4.5) return 2;
  if (gib <= 8.5) return 3;
  return 4;
}

/** Leave room for ACO, the Agent and file cache. Very small machines still need a working Chrome. */
export function desktopMemoryMiB(slots: number, bytes = memoryCeilingBytes()) {
  return Math.max(512, Math.min(6144, Math.floor((bytes * 0.7) / (Math.max(slots, 1) * MiB))));
}

/** A dedicated child slice keeps concurrent desktop bursts inside the original total. */
export function desktopPool(slice: string, slots: number, bytes = memoryCeilingBytes()) {
  const total = Math.floor((bytes * 0.7) / MiB);
  const share = desktopMemoryMiB(slots, bytes);
  const burst = Math.min(6144, Math.floor(total / 2));
  if (!slice.endsWith(".slice") || slice === "-.slice" || burst <= share) return undefined;
  return { slice: slice.slice(0, -6) + "-acodesktops.slice", total, burst };
}

async function setMemory(unit: string, max: number, high: number) {
  return new Promise<boolean>((resolve) => {
    NodeChildProcess.execFile(
      "systemctl",
      ["--user", "set-property", "--runtime", unit, `MemoryMax=${max}M`, `MemoryHigh=${high}M`],
      { timeout: 1500 },
      (error) => resolve(!error),
    );
  });
}

export interface DesktopScope {
  /** Name of the systemd unit, which is also the last part of its control group. */
  unit?: string;
  memoryMiB: number;
  tasks: number;
  active(): boolean;
  onlyDesktopProcesses?(supervised: readonly number[], chrome?: number): boolean;
  /** Join before exec, including on supervised restarts. Never retry an expired scope unbounded. */
  wrap(command: string, args: readonly string[]): [string, string[]];
  displayStarted(): void;
  close(): void;
}

export function scopedCommand(
  procs: string,
  command: string,
  args: readonly string[],
): [string, string[]] {
  // Only the fixed script is shell text. exec preserves the PID checked by Chrome CDP and X11.
  return [
    "/bin/sh",
    [
      "-c",
      'echo "$$" > "$1" || exit 125; shift; exec "$@"',
      "aco-desktop",
      procs,
      command,
      ...args,
    ],
  ];
}

function read(path: string): string {
  try {
    return NodeFS.readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

/** Closing a scope also stops detached commands, even after their terminal window is gone. */
export function onlyDesktopProcesses(
  directory: string,
  supervised: readonly number[],
  chrome?: number,
  proc = "/proc",
): boolean {
  try {
    if (!/^nr_descendants 0$/m.test(read(directory + "/cgroup.stat"))) return false;
    const members = read(directory + "/cgroup.procs")
      .split("\n")
      .map(Number);
    if (!supervised.length || !members.some((pid) => supervised.includes(pid))) return false;
    const executable = (pid: number) => NodeFS.readlinkSync(proc + "/" + pid + "/exe");
    const browser = chrome && executable(chrome);
    return members.every((pid) => {
      if (supervised.includes(pid)) return true;
      const file = executable(pid);
      if (browser) {
        if (
          file === browser &&
          /(?:^|\0)--type=[\w-]+(?:\0|$)/.test(read(proc + "/" + pid + "/cmdline"))
        )
          return true;
        if (file === browser.slice(0, browser.lastIndexOf("/")) + "/chrome_crashpad_handler")
          return true;
      }
      // D-Bus starts these desktop helpers lazily. Unknown children veto automatic sleep.
      return /^\/usr\/(?:lib(?:\/[^/]+)?|libexec|bin)\/(?:at-spi-bus-launcher|at-spi2-registryd|dbus-daemon|dconf-service|gvfsd|gvfsd-fuse|gvfs-udisks2-volume-monitor|xclip)$/.test(
        file,
      );
    });
  } catch {
    return false;
  }
}

/**
 * systemd owns the hierarchy. A short-lived anchor keeps the scope alive until the display joins.
 * Older hosts and development containers without a user manager retain process supervision.
 */
let poolMode: Promise<boolean> | undefined;

export async function startDesktopScope(
  slots = defaultMaxActiveDesktops(),
): Promise<DesktopScope | undefined> {
  if (hostPlatform() !== "linux") return undefined;
  // Settle the first launch before other callers choose a slice. Mixing
  // independent caps with a running pool can exceed the machine budget.
  if (!poolMode) {
    const first = startScope(slots, true);
    poolMode = first.then((scope) => scope?.pooled === true, () => false);
    const scope = await first;
    if (scope) return scope;
  }
  const pooled = await poolMode;
  const scope = await startScope(slots, pooled);
  if (pooled && !scope?.pooled) {
    scope?.close();
    throw new Error("Agent desktop memory pool unavailable");
  }
  return scope;
}

async function startScope(
  slots: number,
  allowPool: boolean,
): Promise<(DesktopScope & { pooled: boolean }) | undefined> {
  const self = read("/proc/self/cgroup");
  const parent = /^0::(\/[^\n]*?\/user@\d+\.service\/[^\n]*?)([^/]+\.service)$/.exec(self);
  if (!parent || !NodeFS.existsSync("/sys/fs/cgroup/cgroup.controllers")) return undefined;
  // Stay inside the existing user slice, including any machine-wide budget it inherits.
  const slice = parent[1]?.split("/").at(-2);
  const unit = `aco-desktop-${NodeCrypto.randomUUID()}.scope`;
  const bytes = memoryCeilingBytes();
  const pool = allowPool && slice && desktopPool(slice, slots, bytes);
  let memoryMiB = desktopMemoryMiB(slots, bytes);
  const anchor = NodeChildProcess.spawn(
    "systemd-run",
    [
      "--user",
      "--scope",
      "--quiet",
      "--collect",
      ...(slice?.endsWith(".slice") ? [`--slice=${pool ? pool.slice : slice}`] : []),
      `--unit=${unit}`,
      `--property=BindsTo=${parent[2]}`,
      "--property=Delegate=yes",
      "--property=TimeoutStopSec=2s",
      `--property=MemoryMax=${memoryMiB}M`,
      "--property=MemorySwapMax=0",
      `--property=TasksMax=${TASKS}`,
      "--",
      "/bin/sh",
      "-c",
      "echo ready; exec /bin/sleep 60",
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  let directory: string | undefined;
  const close = () => {
    anchor.kill();
    if (!directory) return;
    const dir = directory;
    directory = undefined;
    // SIGTERM has already been sent to supervised processes. This also catches detached descendants.
    try {
      NodeFS.writeFileSync(dir + "/cgroup.kill", "1");
    } catch {
      if (NodeFS.existsSync(dir)) {
        NodeChildProcess.execFile(
          "systemctl",
          ["--user", "stop", unit],
          { timeout: 3500 },
          () => {},
        );
      }
    }
  };
  try {
    const signal = AbortSignal.timeout(2000);
    const ready = await Promise.race([
      NodeEvents.EventEmitter.once(anchor.stdout, "data", { signal }).then(() => true),
      NodeEvents.EventEmitter.once(anchor, "exit", { signal }).then(() => false),
    ]);
    if (!ready || !anchor.pid) throw new Error("scope unavailable");
    const path = read(`/proc/${anchor.pid}/cgroup`).slice(3);
    if (!path.startsWith(parent[1]!) || path.includes("..") || !path.endsWith("/" + unit))
      throw new Error("unexpected scope");
    directory = "/sys/fs/cgroup" + path;
    const procs = directory + "/cgroup.procs";
    if (
      Number(read(directory + "/memory.max")) !== memoryMiB * MiB ||
      read(directory + "/memory.swap.max") !== "0" ||
      read(directory + "/pids.max") !== String(TASKS)
    )
      throw new Error("limits not applied");
    // Start conservatively. A user manager without runtime resource control
    // retains the original per-slot cap. Never raise it before checking the parent.
    if (pool && path === parent[1] + pool.slice + "/" + unit) {
      const parentMax = directory.slice(0, directory.lastIndexOf("/")) + "/memory.max";
      const budget = pool.total * MiB;
      if (
        (Number(read(parentMax)) === budget ||
          (await setMemory(pool.slice, pool.total, Math.floor(pool.total * 0.9)))) &&
        Number(read(parentMax)) === budget &&
        (await setMemory(unit, pool.burst, Math.floor(pool.burst * 0.9))) &&
        Number(read(directory + "/memory.max")) === pool.burst * MiB
      ) {
        memoryMiB = pool.burst;
      }
    }
    // A delegated sibling may still be unreachable from this service. Prove migration first.
    const [file, args] = scopedCommand(procs, "/bin/true", []);
    await new Promise<void>((resolve, reject) => {
      NodeChildProcess.execFile(file, args, { timeout: 1000 }, (error) =>
        error ? reject(error) : resolve(),
      );
    });
    return {
      unit,
      pooled: Boolean(pool),
      memoryMiB,
      tasks: TASKS,
      active: () => directory !== undefined && NodeFS.existsSync(procs),
      onlyDesktopProcesses: (pids, chrome) =>
        directory !== undefined && onlyDesktopProcesses(directory, pids, chrome),
      wrap: (file, argv) => scopedCommand(procs, file, argv),
      displayStarted: () => {
        anchor.kill();
      },
      close,
    };
  } catch {
    close();
    return undefined;
  }
}
