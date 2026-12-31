// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- The desktop supervisor's profile checks read the host file system and /proc.
/**
 * One Chrome per profile directory. A second Chrome on the same directory hands its command line to
 * the first and exits with code 0, so its desktop would restart it forever and never show a browser.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { sleep } from "../util.ts";

const inside = (parent: string, child: string) => {
  const relative = NodePath.relative(parent, child);
  return relative !== "" && !relative.startsWith("..") && !NodePath.isAbsolute(relative);
};

/**
 * Creates the profile directory. A link to another desktop's profile under `computerDir` is replaced
 * by a directory of its own; that other profile is not touched. A link elsewhere (a larger disk) stays.
 * Returns the profile it was linked to, when it was.
 */
export function ensureOwnProfile(profileDir: string, computerDir: string): string | undefined {
  let sharedWith: string | undefined;
  try {
    if (NodeFS.lstatSync(profileDir).isSymbolicLink()) {
      const target = NodeFS.realpathSync(profileDir);
      if (inside(NodeFS.realpathSync(computerDir), target)) {
        NodeFS.unlinkSync(profileDir);
        sharedWith = target;
      }
    }
  } catch {
    // Not created yet, or a dangling link that mkdir reports.
  }
  NodeFS.mkdirSync(profileDir, { recursive: true });
  return sharedWith;
}

/** A download can outlive its tab. Read only the state, and keep the browser on any uncertainty. */
export function chromeDownloadsIdle(profileDir: string, downloadDir: string | undefined): boolean {
  try {
    if (downloadDir) {
      try {
        if (NodeFS.readdirSync(downloadDir).some((name) => name.endsWith(".crdownload")))
          return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
      }
    }
    const db = new NodeSqlite.DatabaseSync(NodePath.join(profileDir, "Default", "History"), {
      readOnly: true,
    });
    try {
      // Chrome's History database uses 0 for in-progress (including paused) downloads.
      return !db.prepare("SELECT 1 FROM downloads WHERE state = 0 LIMIT 1").get();
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/** The browser process that holds this profile, per the lock Chrome keeps in it (Linux). */
export function chromeHolding(profileDir: string): number | undefined {
  try {
    const lock = NodeFS.readlinkSync(NodePath.join(profileDir, "SingletonLock"));
    const pid = Number(/-(\d+)$/.exec(lock)?.[1]);
    if (!Number.isSafeInteger(pid) || pid <= 1) return undefined;
    // The pid may have been reused since: it must be a browser on this very directory.
    const args = NodeFS.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    if (args.some((arg) => arg.startsWith("--type="))) return undefined;
    const prefix = "--user-data-dir=";
    const dir = args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
    if (!dir) return undefined;
    return NodeFS.realpathSync(dir) === NodeFS.realpathSync(profileDir) ? pid : undefined;
  } catch {
    return undefined;
  }
}

/** Only clear a lock left on this computer after a rename when its PID is confirmed gone. */
export function dropRenamedHostLock(
  profileDir: string,
  hostname = NodeOS.hostname(),
): string | undefined {
  const lock = NodePath.join(profileDir, "SingletonLock");
  try {
    const target = NodeFS.readlinkSync(lock);
    const match = /^(.+)-(\d+)$/.exec(target);
    const host = match?.[1];
    const pid = Number(match?.[2]);
    if (!host || host === hostname || !Number.isSafeInteger(pid) || pid <= 1 || pid > 0x7fffffff)
      return undefined;
    // A failed /proc lookup can mean permission denied. Signal zero only checks existence.
    try {
      process.kill(pid, 0);
      return undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") return undefined;
    }
    if (NodeFS.readlinkSync(lock) !== target) return undefined;
    NodeFS.unlinkSync(lock);
    return host;
  } catch {
    return undefined;
  }
}

/** A process that is exiting loses its command line first and its open files last. */
const running = (pid: number) => {
  try {
    const status = NodeFS.readFileSync(`/proc/${pid}/status`, "utf8");
    return !(/^State:\s+[ZX]/m.test(status) && /^Threads:\s+1$/m.test(status));
  } catch {
    return false;
  }
};

/** Closes a leftover Chrome so it saves its session, and waits until it has exited. */
export async function closeChrome(
  pid: number,
  kill: (pid: number, signal: NodeJS.Signals) => void = (id, signal) => process.kill(id, signal),
): Promise<void> {
  for (const [signal, waitMs] of [
    ["SIGTERM", 5_000],
    ["SIGKILL", 2_000],
  ] as const) {
    try {
      kill(pid, signal);
    } catch {
      return; // already gone
    }
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      // The lock goes before the databases are closed; only the exit frees the profile.
      if (!running(pid)) return;
      await sleep(50);
    }
  }
}
