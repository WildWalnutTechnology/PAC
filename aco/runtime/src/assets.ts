// oxlint-disable effecttsgo/node-builtin-import -- Resolves folders on disk at module start, outside Effect.
/**
 * Resolves non-code folders shipped beside the runtime (pac-skills from aco/skills, pac-proto):
 * env override, beside the executable, or checkout ancestor. pac-apps (aco/apps) is a development
 * catalog only: ACO releases no longer carry it, cloud computers read the published App Center.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export type PacAssetFolder =
  | "pac-cli"
  | "pac-desktop"
  | "pac-apps"
  | "pac-skills"
  | "pac-proto"
  | "pac-app-sdk"
  | "pac-openmausbot";

/** The environment variable that overrides each folder (written by aco/image/bootstrap.sh). */
const PAC_ASSET_ENV: Record<PacAssetFolder, string> = {
  "pac-cli": "PAC_CLI_DIR",
  "pac-desktop": "PAC_DESKTOP_ASSETS_DIR",
  "pac-apps": "PAC_APPS_CATALOG_DIR",
  "pac-skills": "PAC_SKILLS_DIR",
  "pac-proto": "PAC_PROTO_DIR",
  "pac-app-sdk": "PAC_APP_SDK_DIR",
  "pac-openmausbot": "PAC_OPENMAUSBOT_DIR",
};

/** Candidate relative paths when resolving from a repository checkout. */
const PAC_ASSET_CHECKOUT_PATHS: Record<PacAssetFolder, readonly string[]> = {
  "pac-cli": ["aco/runtime/src/toolkit/cli"],
  "pac-desktop": ["shared/pac-artwork", "pac-desktop"],
  "pac-apps": ["aco/apps"],
  "pac-skills": ["aco/skills", "pac-skills"],
  "pac-proto": ["shared/pac-proto", "pac-proto"],
  "pac-app-sdk": ["aco/app-sdk", "pac-app-sdk"],
  "pac-openmausbot": ["node_modules/.pac-openmausbot"],
};

const RELEASE_TREE = /\/opt\/pac\/runtime\//;

export interface LocateOptions {
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  /** Where to start walking up for a checkout (dev, tests, the bundled dist/ layout). */
  from?: string;
  exists?: (path: string) => boolean;
}

const here = (): string | undefined => {
  try {
    return NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
  } catch {
    // A single-executable bundle may have no file URL for its modules.
    return undefined;
  }
};

/**
 * The folder, or undefined when none exists. Order: the env override, next to the executable
 * (packaged runtime), then the nearest ancestor of this file holding it (repository checkout).
 */
export function locatePacAssetDir(
  folder: PacAssetFolder,
  options: LocateOptions = {},
): string | undefined {
  const env = options.env ?? process.env;
  const exists = options.exists ?? ((path: string) => NodeFS.existsSync(path));
  const override = env[PAC_ASSET_ENV[folder]]?.trim();
  // A pac-apps override into an installed release is left from releases that shipped the catalog.
  if (override && !(folder === "pac-apps" && RELEASE_TREE.test(override)))
    return NodePath.resolve(override);
  if (folder !== "pac-apps") {
    const besideExecutable = NodePath.join(
      NodePath.dirname(options.execPath ?? process.execPath),
      folder,
    );
    if (exists(besideExecutable)) return besideExecutable;
  }
  let dir = options.from ?? here();
  const candidates = PAC_ASSET_CHECKOUT_PATHS[folder];
  for (let depth = 0; dir !== undefined && depth < 8; depth++) {
    for (const rel of candidates) {
      const candidate = NodePath.join(dir, rel);
      if (exists(candidate)) return candidate;
    }
    const parent = NodePath.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}
