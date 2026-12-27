// oxlint-disable effecttsgo/node-builtin-import -- Standalone module staged into the OpenMausBot Node process.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Where ACO's launcher may be, best first. The image and updater keep the system link on the
 * current release. The one in the home folder is from earlier installs and may point nowhere.
 */
export const pacliLaunchers = (home: string, system = "/usr/local/bin/pacli") => [
  system,
  NodePath.join(home, ".local", "bin", "pacli"),
];

export function findPacliLauncher(paths: readonly string[]) {
  return paths.find((path) => {
    try {
      NodeFS.accessSync(path, NodeFS.constants.X_OK);
      return NodeFS.statSync(path).isFile();
    } catch {
      return false;
    }
  });
}

// Pacli is ACO's own CLI built on Pi, with its own account. Only enable the known workspace
// executable, never a display-name match or a fallback to the system Pi.
export function pacliExecutable(
  home: string,
  state: string | undefined,
  launchers = pacliLaunchers(home),
) {
  if (!state) return undefined;
  try {
    const settings = object(
      JSON.parse(NodeFS.readFileSync(NodePath.join(state, "settings.json"), "utf8")),
    );
    const entry = object(object(settings.providerInstances).pacli);
    if (entry.driver !== "pi" || entry.enabled !== true) return undefined;
    const binaryPath = object(entry.config).binaryPath;
    return findPacliLauncher(launchers.filter((path) => path === binaryPath));
  } catch {
    return undefined;
  }
}

// Reserve the ID in memory only. A user-defined engine with this name could
// point at a different account, even when its driver is also piAgent.
export function pacliRegistry(instances: Record<string, unknown>, cli: string | undefined) {
  if (Object.hasOwn(instances, "pacli")) {
    const { pacli: _conflict, ...rest } = instances;
    return rest;
  }
  if (!cli) return instances;
  return { ...instances, pacli: { driver: "piAgent", displayName: "Pacli", config: { cli } } };
}
