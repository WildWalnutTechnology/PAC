// oxlint-disable effecttsgo/node-builtin-import -- Linux cgroup v2 counters are kernel files.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { hostPlatform, sleep } from "../util.ts";
import { cpuPercent } from "./cpu.ts";

// The service can report "max" while its enclosing slice or cloud computer has a hard limit.
function hierarchyLimit(self: string, readLimit: (dir: string) => number) {
  const path = self.trim();
  if (!/^0::\/[^\n]*$/.test(path) || path.split("/").includes("..")) return Infinity;
  let group = path.slice(3);
  let limit = Infinity;
  for (;;) {
    const max = readLimit(NodePath.posix.join("/sys/fs/cgroup", group));
    if (max > 0) limit = Math.min(limit, max);
    if (group === "/") return limit;
    group = NodePath.posix.dirname(group);
  }
}

export function cgroupMemoryLimit(self: string, readMax: (file: string) => string) {
  return hierarchyLimit(self, (dir) => Number(readMax(NodePath.posix.join(dir, "memory.max"))));
}

export function cpuCeiling(
  self = readControl("/proc/self/cgroup"),
  readMax = readControl,
  affinity = NodeOS.availableParallelism(),
) {
  const limit = hierarchyLimit(self, (dir) =>
    cpuCapacity(readMax(NodePath.posix.join(dir, "cpu.max")), "", affinity),
  );
  return Math.min(affinity, limit);
}

function readControl(file: string) {
  try {
    return NodeFS.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** Local kernel counters only. No shell, network, or user files on the model turn path. */
export function memoryCeilingBytes() {
  const limit = process.constrainedMemory?.();
  const hierarchy =
    hostPlatform() === "linux"
      ? cgroupMemoryLimit(readControl("/proc/self/cgroup"), readControl)
      : Infinity;
  return Math.min(NodeOS.totalmem(), limit || Infinity, hierarchy);
}

const read = (path: string) => NodeFSP.readFile(path, "utf8").catch(() => "");

// PID 1 and the ACO service live in different systemd slices. Measure their common
// computer, including Agent children, never the parent host or only t3code.service.
export function computerGroup(init: string, self: string, privateNamespace: boolean) {
  const root =
    /^0::(\/(?:system\.slice\/docker-[a-f0-9]{64}\.scope|docker\/[a-f0-9]{64}))?(?:\/init\.scope|\/)?$/.exec(
      init.trim(),
    );
  if (!root || (!root[1] && !privateNamespace)) return undefined;
  const group = root[1] ?? "";
  const path = self.trim().slice(3);
  if (!self.startsWith("0::/") || (path !== group && !path.startsWith(group + "/")))
    return undefined;
  if (/docker[-/]|containerd|libpod|\/kubepods|\.\./.test(path.slice(group.length)))
    return undefined;
  return group;
}

export interface ComputerCgroup {
  group: string;
  file: (name: string) => Promise<string>;
}

async function detect(): Promise<ComputerCgroup | undefined> {
  if (hostPlatform() !== "linux") return undefined;
  const [init, self, docker] = await Promise.all([
    read("/proc/1/cgroup"),
    read("/proc/self/cgroup"),
    NodeFSP.access("/.dockerenv").then(
      () => true,
      () => false,
    ),
  ]);
  const group = computerGroup(init, self, docker);
  if (group === undefined) return undefined;
  const file = (name: string) => read(NodePath.join("/sys/fs/cgroup", group, name));
  // cpu.max doesn't exist on the physical host's root cgroup.
  return (await file("cpu.max")).trim() ? { group, file } : undefined;
}

let detected: ReturnType<typeof detect> | undefined;
export const computerCgroup = () => (detected ??= detect());

export function cpuCapacity(limit: string, cpuset: string, cores: number) {
  const [quota, period] = limit.trim().split(/\s+/);
  const ratio = Number(quota) / Number(period);
  let allowed = 0;
  for (const range of cpuset.trim().split(",")) {
    if (!/^\d+(-\d+)?$/.test(range)) continue;
    const [first, last = first] = range.split("-");
    allowed += Math.max(0, Number(last) - Number(first) + 1);
  }
  return Math.min(cores, allowed || cores, ratio > 0 ? ratio : cores);
}

export function containerCpuReader() {
  type Sample = { busy: number; at: number; capacity: number };
  type Reading = { cores: number; percent: number };
  let last: Sample | undefined;
  let value: Reading | undefined;
  let pending: Promise<Reading | undefined> | undefined;
  const sample = async ({ file }: ComputerCgroup, cores: number) => {
    const [stat, limit, cpuset] = await Promise.all([
      file("cpu.stat"),
      file("cpu.max"),
      file("cpuset.cpus.effective"),
    ]);
    const busy = Number(/^usage_usec (\d+)$/m.exec(stat)?.[1]);
    const capacity = cpuCapacity(limit, cpuset, cores);
    if (!Number.isFinite(busy) || !limit.trim() || capacity <= 0) return undefined;
    return { busy, at: performance.now(), capacity };
  };
  const measure = async (group: ComputerCgroup, cores: number) => {
    // Coalesce refreshes from multiple windows. A first or stale read needs two samples.
    if (last && performance.now() - last.at < 500) return value;
    let current = await sample(group, cores);
    if (!current) return undefined;
    let previous = last;
    if (
      !previous ||
      current.at - previous.at > 15000 ||
      current.capacity !== previous.capacity ||
      current.busy < previous.busy
    ) {
      previous = current;
      await sleep(250);
      current = await sample(group, cores);
      if (!current || current.busy < previous.busy || current.capacity !== previous.capacity)
        return undefined;
    }
    last = current;
    const elapsed = (current.at - previous.at) * 1000;
    value = {
      cores: Math.ceil(current.capacity),
      percent: cpuPercent(
        { busy: previous.busy, total: 0 },
        { busy: current.busy, total: elapsed * current.capacity },
      ),
    };
    return value;
  };
  return (group: ComputerCgroup, cores: number) =>
    (pending ??= measure(group, cores).finally(() => {
      pending = undefined;
    }));
}

function bytes(raw: string) {
  return /^\d+$/.test(raw.trim()) ? Number(raw) : undefined;
}

export async function containerMemory({ file }: ComputerCgroup) {
  const [limit, current, stat, swapLimit, swapCurrent] = await Promise.all([
    file("memory.max"),
    file("memory.current"),
    file("memory.stat"),
    file("memory.swap.max"),
    file("memory.swap.current"),
  ]);
  const totalBytes = bytes(limit);
  const charge = bytes(current);
  const inactive = Number(/^inactive_file (\d+)$/m.exec(stat)?.[1]);
  if (!totalBytes || charge === undefined || !Number.isFinite(inactive)) return undefined;
  // Like Docker stats, discount reclaimable inactive file pages from the working set.
  const cacheBytes = Math.min(charge, inactive);
  const availableBytes = Math.max(0, totalBytes - (charge - cacheBytes));
  const swapTotal = bytes(swapLimit);
  const swapUsed = bytes(swapCurrent);
  return {
    totalBytes,
    availableBytes,
    cacheBytes,
    swap:
      swapTotal && swapUsed !== undefined ? { totalBytes: swapTotal, usedBytes: swapUsed } : null,
  };
}
