import type * as NodeOS from "node:os";

export interface CpuTimes {
  busy: number;
  total: number;
}

export function readCpuTimes(cpus: ReadonlyArray<Pick<NodeOS.CpuInfo, "times">>): CpuTimes {
  let busy = 0;
  let total = 0;
  for (const { times } of cpus) {
    const sum = times.user + times.nice + times.sys + times.idle + times.irq;
    total += sum;
    busy += sum - times.idle;
  }
  return { busy, total };
}

/** Busy share between two samples, 0–100 with one decimal. */
export function cpuPercent(previous: CpuTimes, current: CpuTimes): number {
  const total = current.total - previous.total;
  if (total <= 0) return 0;
  const percent = ((current.busy - previous.busy) / total) * 100;
  return Math.round(Math.min(100, Math.max(0, percent)) * 10) / 10;
}
