import type { HudAgent } from "@t3tools/pac-bridge";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import type { Live } from "./NotchPresenter";

interface Signals {
  live: Live;
  agents: ReadonlyMap<string, HudAgent>;
  completed: ReadonlyMap<string, string | undefined>;
}

// Only announce transitions. Restoring an account or losing its connection must
// never mark old jobs complete or produce a batch of warnings at startup.
export function notchNotice(previous: Signals | undefined, current: Signals) {
  if (!previous || previous.live.scope !== current.live.scope) return;
  const { live, agents, completed } = current;
  for (const device of live.devices) {
    if (!device.online && previous.live.devices.some((d) => d.id === device.id && d.online))
      return m(msg`${{ name: device.name }} offline`);
  }
  for (const [key, agent] of agents) {
    for (const w of agent.windows) {
      const before = previous.agents.get(key)?.windows.find((item) => item.id === w.id);
      if (before && before.used < 80 && w.used >= 80)
        return m(
          msg`${{ name: agent.name }} · ${{ window: w.label }} ${{ percent: Math.round(100 - w.used) }}% left`,
        );
    }
  }
  const memory = live.telemetry?.memory.at(-1);
  const last = previous.live.telemetry?.memory.at(-1);
  if (memory !== undefined && memory >= 90 && last !== undefined && last < 90)
    return m(msg`Cloud memory ${{ percent: Math.round(memory) }}%`);
  for (const run of previous.live.runs) {
    const at = completed.get(run.id);
    if (at && at !== previous.completed.get(run.id) && !live.runs.some((r) => r.id === run.id))
      return m(msg`Completed · ${{ title: run.title }}`);
  }
}
