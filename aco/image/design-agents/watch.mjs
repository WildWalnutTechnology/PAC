// Both services must subscribe before inspecting. Compose can start a container
// before ACO joins its network or finishes writing its catalog files.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeTimersPromises from "node:timers/promises";
import { env } from "./harness.mjs";

export const docker = NodeFS.existsSync("/usr/bin/docker")
  ? "/usr/bin/docker"
  : "/usr/local/bin/docker";

export function inspect(type, name, engine = docker) {
  const result = NodeChildProcess.spawnSync(engine, ["inspect", "--type", type, name], {
    env,
    timeout: 5000,
    encoding: "utf8",
  });
  return result.status === 0 ? JSON.parse(result.stdout)[0] : null;
}

export async function watchApp(label, name, identify, connect, engine = docker) {
  let backoff = 500;
  for (;;) {
    const events = NodeChildProcess.spawn(
      engine,
      [
        "events",
        "--since",
        String(Math.floor(Date.now() / 1000)),
        "--filter",
        "type=container",
        "--filter",
        "event=start",
        "--filter",
        "label=pac.app=" + label,
        "--format",
        "{{.Actor.ID}}",
      ],
      { env, stdio: ["ignore", "pipe", "ignore"] },
    );
    const wake = new Promise((resolve) => {
      events.stdout.once("data", resolve);
      events.once("close", resolve);
      events.once("error", resolve);
    });
    let peer;
    try {
      const info = inspect("container", name, engine);
      if (info?.State?.Running) peer = identify(info);
      if (!peer) {
        // Do not miss a late join, and do not busy-poll an unrelated computer.
        const timeout = info?.State?.Running ? backoff : 60000;
        const timer = new AbortController();
        await Promise.race([
          wake,
          NodeTimersPromises.setTimeout(timeout, null, { signal: timer.signal }),
        ]);
        timer.abort();
        backoff = info?.State?.Running ? Math.min(backoff * 2, 30000) : 500;
      }
    } finally {
      events.kill();
    }
    if (peer) {
      backoff = 500;
      await connect(peer);
    }
    await NodeTimersPromises.setTimeout(500);
  }
}
