import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import manifest from "../package.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const server = join(root, "aco/server/dist/bin.mjs");
const pair = process.argv[2] === "pair";
if (process.argv.length !== (pair ? 3 : 2)) throw new Error("Use pnpm start or pnpm pair");
if (!existsSync(server)) throw new Error("Build PAC first with pnpm build");
if (process.getuid?.() === 0) throw new Error("Run PAC as a dedicated, unprivileged user");
function port(value) {
  if (!/^[1-9]\d{0,4}$/.test(value) || Number(value) < 1024 || Number(value) > 65535) {
    throw new Error("Expected a port between 1024 and 65535");
  }
  return value;
}
const webPort = port(process.env.PAC_PORT ?? "13773");
const localPort = port(process.env.PAC_LOCAL_PORT ?? webPort);
const data = resolve(process.env.PAC_DATA_DIR || join(homedir(), ".pac-community"));
const workspace = join(data, "workspace");
const base = join(data, "state");
process.umask(0o077);
for (const dir of [workspace, base]) mkdirSync(dir, { recursive: true, mode: 0o700 });
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(T3CODE_|PAC_|VITE_)/.test(key)) delete env[key];
}
Object.assign(env, {
  PAC_COMMUNITY: "1",
  PAC_COMMUNITY_ACO_VERSION: manifest.acoVersion,
  PAC_AGENT_ENV_FILE: "",
  PAC_HOME_DIR: workspace,
  PAC_AGENT_STATE: join(data, "system"),
  PAC_APPS_CATALOG_DIR: join(root, "aco/apps"),
  PAC_APP_SDK_DIR: join(root, "aco/app-sdk"),
  PAC_PROTO_DIR: join(root, "shared/pac-proto"),
  PAC_SKILLS_DIR: join(root, "aco/skills"),
  PAC_OPENMAUSBOT_DIR: join(root, ".pac-build/openmausbot"),
  PAC_CLI_DIR: join(root, "aco/runtime/src/toolkit/cli"),
  PAC_DESKTOP_ASSETS_DIR: join(root, "shared/pac-artwork"),
  PAC_INGRESS: "0",
  T3CODE_HOME: base,
});
const args = pair
  ? ["auth", "pairing", "create", "--base-dir", base, "--base-url", "http://127.0.0.1:" + localPort, "--ttl", "5m"]
  : ["serve", "--host", "127.0.0.1", "--port", webPort, "--base-dir", base, "--no-browser"];
const child = spawn(process.execPath, [server, ...args], { env, cwd: workspace, stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => { process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1); });
