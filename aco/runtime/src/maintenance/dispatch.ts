// oxlint-disable effecttsgo/node-builtin-import -- The updater owns its hold outside the databases being switched.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const reviewFile = ".aco-recovery.json";
const idleCounts = { bot: 0, im: 0, device: 0, apps: 0 };
const inFlight = new Map<string, typeof idleCounts>();

export function hasActiveDispatch(counts: typeof idleCounts): boolean {
  return counts.bot + counts.im + counts.device + counts.apps > 0;
}

function marked(dir: string, name: string): boolean {
  try {
    return NodeFS.lstatSync(NodePath.join(dir, name), { throwIfNoEntry: false }) !== undefined;
  } catch {
    return true;
  }
}

export function assertRecoveryReviewed(ctx: {
  dataDir: string;
  t3BaseDir: string;
  homeDir: string;
}) {
  for (const dir of [
    ctx.dataDir,
    ctx.t3BaseDir,
    NodePath.join(ctx.t3BaseDir, "userdata"),
    ctx.homeDir,
  ]) {
    if (marked(dir, reviewFile)) {
      throw new Error(
        `ACO recovery is isolated. Review the stopped source and external receipts with data_snapshot.py review ${dir} before activation.`,
      );
    }
  }
}

export function dispatchPaused(dataDir: string): boolean {
  return (
    marked(process.env.PAC_AGENT_STATE ?? "/var/lib/pac-agent", "dispatch-hold") ||
    marked(dataDir, ".aco-dispatch-paused") ||
    marked(dataDir, reviewFile)
  );
}

/** Call synchronously with admission. The updater waits for a paused probe with no live work. */
export function trackDispatch(dataDir: string, kind: keyof typeof idleCounts): () => void {
  const counts = inFlight.get(dataDir) ?? { ...idleCounts };
  inFlight.set(dataDir, counts);
  counts[kind]++;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    counts[kind]--;
    if (!hasActiveDispatch(counts)) inFlight.delete(dataDir);
  };
}

export function dispatchStatus(dataDir: string) {
  return { paused: dispatchPaused(dataDir), ...(inFlight.get(dataDir) ?? idleCounts) };
}
