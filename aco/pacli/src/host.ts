// oxlint-disable effecttsgo/node-builtin-import -- Standalone CLI without workspace dependencies or Effect.
/**
 * Where pacli runs and what it may use. Pure helpers, so cli.ts stays a few lines and tests need
 * no Pi session.
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { updateHelp } from "./help.ts";
import { cliMessage } from "./locale.ts";

/**
 * standalone: a terminal or script; pacli brings ACO's tools, memory and skills itself.
 * hosted: PAC or a Bot runs it over RPC and injects those itself, so pacli adds
 * only the model provider and nothing is offered twice.
 */
export type HostMode = "standalone" | "hosted";

export function hostMode(args: readonly string[], env: NodeJS.ProcessEnv): HostMode {
  const forced = env.PACLI_HOST?.trim().toLowerCase();
  if (forced === "standalone") return "standalone";
  if (forced) return "hosted";
  if (env.T3_MCP_URL?.trim()) return "hosted";
  const mode = args.findIndex((arg) => arg === "--mode");
  if (mode >= 0 && args[mode + 1] === "rpc") return "hosted";
  return args.includes("--mode=rpc") ? "hosted" : "standalone";
}

/** Pacli's data folder: settings, sign-ins and sessions. ~/.pacli unless PACLI_HOME names another. */
export function agentDir(env: NodeJS.ProcessEnv, home = NodeOS.homedir()): string {
  const explicit = env.PACLI_HOME?.trim();
  if (!explicit) return NodePath.join(home, ".pacli");
  return explicit.startsWith("~/") ? NodePath.join(home, explicit.slice(2)) : explicit;
}

export const UPDATE_NOTICE = [
  cliMessage("update"),
  cliMessage("extensions") + "  →  pacli update --extensions",
  cliMessage("models") + "  →  pacli update --models",
].join("\n");

/** `pacli update` that would update the CLI itself: ACO owns that, so answer instead of running. */
export function updateNotice(args: readonly string[]): string | undefined {
  if (args[0] !== "update") return undefined;
  const rest = args.slice(1);
  if (rest.includes("--help") || rest.includes("-h")) return updateHelp();
  const self =
    rest.filter((arg) => !arg.startsWith("-")).length === 0 &&
    !rest.includes("--extensions") &&
    !rest.includes("--models") &&
    !rest.some((arg) => arg.startsWith("--extension"));
  const named = rest.some((arg) => ["self", "pi", "pacli", "--self", "--all"].includes(arg));
  return self || named ? UPDATE_NOTICE : undefined;
}

/**
 * Earlier installs kept the router as ~/.pacli/extensions/pac-router, which Pi loads by itself and
 * would register a second time. Move it aside once; nothing else in the folder changes.
 */
export function retireLegacyRouter(dir: string): string | undefined {
  const legacy = NodePath.join(dir, "extensions", "pac-router");
  if (!NodeFS.existsSync(legacy)) return undefined;
  const target = NodePath.join(dir, "retired-extensions", `pac-router-${Date.now()}`);
  try {
    NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true, mode: 0o700 });
    NodeFS.renameSync(legacy, target);
    return target;
  } catch {
    return undefined;
  }
}

export interface CliConfig {
  readonly url: string;
  readonly token: string;
}

/** The runtime's address and token for this computer's command line; undefined when ACO is off. */
export function readCliConfig(
  env: NodeJS.ProcessEnv,
  home = NodeOS.homedir(),
): CliConfig | undefined {
  const file = env.PAC_CLI_CONFIG_FILE ?? NodePath.join(home, ".config", "pac", "cli.json");
  try {
    const parsed = JSON.parse(NodeFS.readFileSync(file, "utf8")) as Partial<CliConfig>;
    if (typeof parsed.url !== "string" || typeof parsed.token !== "string") return undefined;
    const url = new URL(parsed.url);
    // Only this computer's runtime: the token must never leave the machine.
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return undefined;
    return { url: parsed.url.replace(/\/+$/, ""), token: parsed.token };
  } catch {
    return undefined;
  }
}
