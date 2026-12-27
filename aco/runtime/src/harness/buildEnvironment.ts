// oxlint-disable effecttsgo/node-builtin-import -- Verify the packaged launchers once at task host startup.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { locatePacAssetDir } from "../assets.ts";
import { hostPlatform } from "../util.ts";

function executable(file: string) {
  try {
    NodeFS.accessSync(file, NodeFS.constants.X_OK);
    return NodeFS.statSync(file).isFile();
  } catch {
    return false;
  }
}

function scheduler(cli: string | undefined, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  if (
    !cli ||
    platform !== "linux" ||
    env.PAC_BUILD_SCHEDULER === "0" ||
    !executable("/usr/bin/python3")
  )
    return;
  const script = NodePath.join(cli, "build.py");
  return NodeFS.existsSync(script) ? script : undefined;
}

/** Internal builds join the task queue too. Keep the real executable and argv intact, with no shell. */
export function buildCommand(binary: string, args: string[]) {
  const script = scheduler(locatePacAssetDir("pac-cli"), process.env, hostPlatform());
  return script
    ? { binary: "/usr/bin/python3", args: ["-IS", script, "--", "--", binary, ...args] }
    : { binary, args };
}

/** Interactive ACO terminals only need PATH. Never inject a task's credentials or shell init file. */
export function terminalBuildEnvironment(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  execPath = process.execPath,
) {
  if (!env.PATH || platform !== "linux") return env;
  // Self-hosted releases put pac-cli beside t3. Never search a terminal's working tree.
  const cli = env.PAC_CLI_DIR ?? NodePath.join(NodePath.dirname(execPath), "pac-cli");
  const { PATH } = buildEnvironment(cli, env, platform);
  return PATH ? { ...env, PATH } : env;
}

/** Only advertise tools already present on this machine. Do not modify system or login profiles. */
export function buildEnvironment(
  cli = locatePacAssetDir("pac-cli"),
  env: NodeJS.ProcessEnv = process.env,
  platform = hostPlatform(),
): Record<string, string> {
  if (!cli || cli.includes(":") || !scheduler(cli, env, platform)) return {};
  const root = NodePath.join(cli, "build-tools");
  const path = env.PATH ?? "/usr/local/bin:/usr/bin:/bin";
  const dirs = path
    .split(":")
    .filter((dir) => NodePath.isAbsolute(dir) && !dir.startsWith(root + "/"));
  const tools: string[] = [];
  try {
    for (const name of NodeFS.readdirSync(root)) {
      if (!/^[a-z]+$/.test(name) || !executable(NodePath.join(root, name, name))) continue;
      if (dirs.some((dir) => executable(NodePath.join(dir, name))))
        tools.push(NodePath.join(root, name));
    }
  } catch {
    return {};
  }
  if (!tools.length) return {};
  const login = NodePath.join(cli, "task.bash");
  return {
    PATH: [...tools, path].join(":"),
    PAC_BUILD_PATH: tools.join(":"),
    ...(!env.BASH_ENV && NodeFS.existsSync(login) ? { BASH_ENV: login } : {}),
  };
}
