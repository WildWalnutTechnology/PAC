// oxlint-disable effecttsgo/global-timers, effecttsgo/node-builtin-import -- Docker admission uses kernel counters outside Effect.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import { hostPlatform } from "../util.ts";

type Resource = "cpu" | "memory" | "io";

/** Linux PSI reports the percentage of time stalled over the last 10 seconds. */
function pressure(resource: Resource) {
  if (hostPlatform() !== "linux") return 0;
  try {
    const stats = NodeFS.readFileSync("/proc/pressure/" + resource, "utf8");
    const pattern = resource === "cpu" ? /^some avg10=([\d.]+)/m : /^full avg10=([\d.]+)/m;
    return Number(pattern.exec(stats)?.[1]) || 0;
  } catch {
    return 0; // PSI is optional on older kernels and in restricted containers.
  }
}

/** Leave a core for interactive work. Only the launch burst is limited, never running apps. */
export function appStartSlots(
  cores = NodeOS.availableParallelism(),
  free = process.availableMemory(),
  stalled: (resource: Resource) => number = pressure,
) {
  const slots = Math.min(6, cores - 1, Math.floor(free / 1024 ** 3));
  if (slots <= 1) return 1;
  // Reclaim and I/O stalls can be severe even with gigabytes of reclaimable file cache.
  if (stalled("memory") >= 2 || stalled("io") >= 10) return 1;
  return slots > 2 && stalled("cpu") >= 65 ? 2 : slots;
}

export class AppStartQueue {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly slots: () => number;

  constructor(slots = appStartSlots) {
    this.slots = slots;
  }

  private admit() {
    if (!this.waiting.length) return;
    const slots = this.active === 0 && this.waiting.length === 1 ? 1 : this.slots();
    while (this.active < slots && this.waiting.length) {
      this.active++;
      this.waiting.shift()!();
    }
  }

  async run(start: () => Promise<void>) {
    await new Promise<void>((resolve) => {
      this.waiting.push(resolve);
      this.admit();
    });
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.active--;
      this.admit();
    };
    // Recreating a missing container may take minutes. Let the next start proceed after 5 s.
    const timer = setTimeout(release, 5_000);
    timer.unref?.();
    try {
      await start();
    } finally {
      clearTimeout(timer);
      release();
    }
  }
}
