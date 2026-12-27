// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Standalone ACO subprocess check, shared by Space status polls.
import * as NodeChildProcess from "node:child_process";
import { hostPlatform } from "../util.ts";
import type { SupervisorStatus } from "@t3tools/pac-contracts";

type Issue = SupervisorStatus["sandboxError"];

// Exercise the namespaces required by memoryLaunch without opening a provider or a user file.
function probe(): Promise<Issue> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      "/usr/bin/bwrap",
      [
        "--die-with-parent",
        "--unshare-user",
        "--unshare-pid",
        "--cap-drop",
        "ALL",
        "--ro-bind",
        "/",
        "/",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--",
        "/bin/true",
      ],
      { cwd: "/", env: { LC_ALL: "C" }, timeout: 3000, killSignal: "SIGKILL", maxBuffer: 4096 },
      (error, _stdout, stderr) => resolve(error ? sandboxFailure(stderr) : undefined),
    );
  });
}

export function sandboxFailure(stderr: string): Issue {
  return /bwrap: setting up [ug]id map: (Permission denied|Operation not permitted)/i.test(stderr)
    ? "userns"
    : "unavailable";
}

export function createSandboxCheck(platform = hostPlatform(), run = probe) {
  let pending: Promise<Issue> | undefined;
  let validUntil = 0;
  let cached: Issue;
  return async (): Promise<Issue> => {
    if (platform !== "linux") return;
    if (Date.now() < validUntil) return cached;
    return (pending ??= run()
      .catch(() => "unavailable" as const)
      .then((issue) => {
        cached = issue;
        validUntil = Date.now() + (issue ? 1000 : 30000);
        pending = undefined;
        return issue;
      }));
  };
}
