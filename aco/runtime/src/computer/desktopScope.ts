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

export interface DesktopScope {
  memoryMiB: number;
  tasks: number;
  active(): boolean;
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

/**
 * systemd owns the hierarchy. A short-lived anchor keeps the scope alive until the display joins.
 * Older hosts and development containers without a user manager retain process supervision.
 */
export async function startDesktopScope(
  slots = defaultMaxActiveDesktops(),
): Promise<DesktopScope | undefined> {
  if (hostPlatform() !== "linux") return undefined;
  const self = read("/proc/self/cgroup");
  const parent = /^0::(\/[^\n]*?\/user@\d+\.service\/[^\n]*?)([^/]+\.service)$/.exec(self);
  if (!parent || !NodeFS.existsSync("/sys/fs/cgroup/cgroup.controllers")) return undefined;
  // Stay inside the existing user slice, including any machine-wide budget it inherits.
  const slice = parent[1]?.split("/").at(-2);
  const unit = `aco-desktop-${NodeCrypto.randomUUID()}.scope`;
  const memoryMiB = desktopMemoryMiB(slots);
  const anchor = NodeChildProcess.spawn(
    "systemd-run",
    [
      "--user",
      "--scope",
      "--quiet",
      "--collect",
      ...(slice?.endsWith(".slice") ? [`--slice=${slice}`] : []),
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
    // A delegated sibling may still be unreachable from this service. Prove migration first.
    const [file, args] = scopedCommand(procs, "/bin/true", []);
    await new Promise<void>((resolve, reject) => {
      NodeChildProcess.execFile(file, args, { timeout: 1000 }, (error) =>
        error ? reject(error) : resolve(),
      );
    });
    return {
      memoryMiB,
      tasks: TASKS,
      active: () => directory !== undefined && NodeFS.existsSync(procs),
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
