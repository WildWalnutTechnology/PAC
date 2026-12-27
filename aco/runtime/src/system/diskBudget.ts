// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Local Linux filesystem limits, owned by the system module.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { hostPlatform, PacHttpError } from "../util.ts";

const MiB = 1024 ** 2;
export const BULK_FLOOR = 256 * MiB;
export const EMERGENCY_BYTES = 128 * MiB;
const releaseBelow = 48 * MiB;
const refillAbove = 768 * MiB;

function available(path: string) {
  const stat = NodeFS.statfsSync(path);
  // bavail already excludes the system's ext4 recovery blocks.
  return stat.bavail * stat.bsize;
}

const pending = new Map<number, number>();

/** Include other transfers between admission and write completion on the same filesystem. */
export function claimDiskSpace(path: string, bytes: number, delivery = false): () => void {
  if (delivery) protectDatabaseWrite();
  const dev = NodeFS.statSync(path).dev;
  const claimed = pending.get(dev) ?? 0;
  const floor = delivery ? 32 * MiB : BULK_FLOOR;
  if (!Number.isSafeInteger(bytes) || bytes < 0 || available(path) - claimed - floor < bytes)
    throw new PacHttpError(
      507,
      "disk_full",
      "空间不足，已暂停大文件写入以保护会话和任务。请先清理磁盘，再重试。",
    );
  pending.set(dev, claimed + bytes);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const rest = (pending.get(dev) ?? 0) - bytes;
    if (rest > 0) pending.set(dev, rest);
    else pending.delete(dev);
  };
}

export function requireDiskSpace(path: string, bytes: number) {
  const release = claimDiskSpace(path, bytes);
  release();
}

export async function withDiskSpace<T>(
  path: string,
  bytes: number,
  write: () => Promise<T>,
  delivery = false,
) {
  const release = claimDiskSpace(path, bytes, delivery);
  try {
    return await write();
  } finally {
    release();
  }
}

export function budgetStream(path: string) {
  return async function* (source: AsyncIterable<Uint8Array>) {
    for await (const chunk of source) {
      const release = claimDiskSpace(path, chunk.byteLength);
      try {
        yield chunk;
      } finally {
        release();
      }
    }
  };
}

const checks = new Set<() => void>();
/** Check before an SQLite write, not after a possibly partial transaction. */
export function protectDatabaseWrite() {
  for (const check of checks) check();
}

/** Hold real, unlinked blocks on the database volume. Nothing is reclaimed from user
 * files. The kernel also returns the reserve on a crash, before recovery opens a WAL. */
export function startDiskProtection(directory: string, onPressure?: (low: boolean) => void) {
  let fd: number | undefined;
  let held = 0;
  let low: boolean | undefined;
  let retry = 0;
  const close = () => {
    if (fd !== undefined) {
      const file = fd;
      fd = undefined;
      held = 0;
      NodeFS.closeSync(file);
    }
  };
  const refill = () => {
    if (fd === undefined) {
      const path = NodePath.join(directory, ".aco-reserve-" + NodeCrypto.randomUUID());
      fd = NodeFS.openSync(path, "wx+", 0o600);
      NodeFS.unlinkSync(path);
    }
    const result = NodeChildProcess.spawnSync(
      "/usr/bin/fallocate",
      ["--length", String(EMERGENCY_BYTES), "/proc/self/fd/3"],
      { stdio: ["ignore", "ignore", "ignore", fd], timeout: 3000 },
    );
    if (result.status !== 0 || NodeFS.fstatSync(fd).blocks * 512 < EMERGENCY_BYTES)
      throw new Error("reserve unavailable");
    held = EMERGENCY_BYTES;
  };
  function sample(maintenance = false) {
    try {
      const free = available(directory);
      if (free < releaseBelow && fd !== undefined) {
        if (held > EMERGENCY_BYTES / 2) {
          NodeFS.ftruncateSync(fd, EMERGENCY_BYTES / 2);
          held = EMERGENCY_BYTES / 2;
        } else close();
      } else if (maintenance && free >= refillAbove && held < EMERGENCY_BYTES && retry-- <= 0) {
        retry = 60;
        refill();
        retry = 0;
      }
      if (maintenance) {
        const next = free < (low ? BULK_FLOOR + 64 * MiB : BULK_FLOOR);
        if (next !== low) {
          const report = low !== undefined || next;
          low = next;
          if (report) onPressure?.(next);
        }
      }
    } catch {
      // A filesystem without fallocate still gets admission control. Do not block startup.
      close();
    }
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  if (hostPlatform() === "linux") {
    sample(true);
    checks.add(sample);
    timer = setInterval(() => sample(true), 1000);
    timer.unref?.();
  }
  return {
    held: () => held,
    stop() {
      if (timer) clearInterval(timer);
      checks.delete(sample);
      close();
    },
  };
}
