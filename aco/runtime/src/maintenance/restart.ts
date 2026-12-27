// oxlint-disable effecttsgo/node-builtin-import -- Reads /proc and the environment outside Effect.
/**
 * How this runtime can ask its own service manager for a restart: T3 installs it as the systemd
 * user unit t3code.service (Linux) or the launchd job com.t3tools.t3code.service (macOS). A system
 * unit or a dev server cannot restart itself from here.
 */
import * as NodeFS from "node:fs";

export interface RestartPlan {
  manager: "systemd-user" | "launchd";
  command: string;
  args: string[];
}

const LAUNCHD_LABEL = "com.t3tools.t3code.service";

/** The unit from /proc/self/cgroup when it runs under a systemd user manager. */
export function userUnitFromCgroup(cgroup: string): string | undefined {
  for (const line of cgroup.split("\n")) {
    const path = line.split(":").slice(2).join(":");
    if (!/\/user@\d+\.service\//.test(path)) continue;
    const unit = path.split("/").findLast((part) => part.endsWith(".service"));
    if (unit && !/^user@\d+\.service$/.test(unit)) return unit;
  }
  return undefined;
}

export function restartPlan(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env,
  readCgroup: () => string = () => NodeFS.readFileSync("/proc/self/cgroup", "utf8"),
): RestartPlan | undefined {
  if (platform === "linux") {
    let unit: string | undefined;
    try {
      unit = userUnitFromCgroup(readCgroup());
    } catch {
      unit = undefined;
    }
    if (!unit) return undefined;
    return {
      manager: "systemd-user",
      command: "systemctl",
      args: ["--user", "restart", "--no-block", unit],
    };
  }
  if (platform === "darwin" && env.XPC_SERVICE_NAME === LAUNCHD_LABEL) {
    const uid = process.getuid?.() ?? 0;
    return {
      manager: "launchd",
      command: "launchctl",
      args: ["kickstart", "-k", `gui/${uid}/${LAUNCHD_LABEL}`],
    };
  }
  return undefined;
}
