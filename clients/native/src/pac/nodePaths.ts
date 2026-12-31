// oxlint-disable effecttsgo/node-builtin-import -- Resolves the PAC App's native helper before backend startup.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { WINDOWS_RTC_FILES } from "./nodeExecutable.ts";
import { SCREEN_HOST_SOCKET } from "./screenHost.ts";

type NodeEnvironment = Pick<
  DesktopEnvironment.DesktopEnvironment["Service"],
  "platform" | "processArch" | "isPackaged" | "resourcesPath" | "rootDir" | "stateDir"
>;

/** Packaged viewers and publishers must use the same signed subscriber/publisher binary. */
export function resolveScreenVideoHelper(
  environment: NodeEnvironment,
  override: string | undefined,
): string | undefined {
  const windows = environment.platform === "win32" && environment.processArch === "x64";
  const mac = environment.platform === "darwin" && environment.processArch === "arm64";
  if (!windows && !mac) return;
  const helper = !environment.isPackaged
    ? override
    : windows
      ? NodePath.join(environment.resourcesPath, "pac", "rtc", "pac-screen-volc.exe")
      : NodePath.join(environment.resourcesPath, "..", "Helpers", "pac-screen-volc");
  if (!helper || !NodePath.isAbsolute(helper)) return;
  try {
    NodeFS.accessSync(helper, NodeFS.constants.X_OK);
    if (windows) {
      if (NodePath.basename(helper) !== "pac-screen-volc.exe") return;
      for (const lib of WINDOWS_RTC_FILES) {
        if (!NodeFS.lstatSync(NodePath.join(NodePath.dirname(helper), lib)).isFile()) return;
      }
    }
    if (NodeFS.lstatSync(helper).isFile()) return helper;
  } catch {
    // An App built without the optional SDK still supports ordinary screen sessions.
  }
}

export function resolvePacNodePath(
  environment: NodeEnvironment,
  override: string | undefined,
): string {
  if (environment.isPackaged && environment.platform === "darwin") {
    // Only the signed App's helper may install or migrate the system service.
    return NodePath.join(environment.resourcesPath, "pac", "Pac");
  }
  if (override?.trim()) return override.trim();
  const executable = environment.platform === "win32" ? "pac-node.exe" : "pac-node";
  if (environment.isPackaged) return NodePath.join(environment.resourcesPath, "pac", executable);
  const arch = environment.processArch === "x64" ? "amd64" : environment.processArch;
  const suffix = environment.platform === "win32" ? ".exe" : "";
  // Match the desktop build and the native Mac development target in shared/pac-node.
  const name =
    environment.platform === "darwin"
      ? NodePath.join(`darwin-${arch}`, "Pac")
      : `pac-node-${environment.platform}-${arch}${suffix}`;
  const candidates = [
    NodePath.join(environment.rootDir, "shared", "pac-node", "dist", name),
    NodePath.join(environment.rootDir, "..", "pac-node", "dist", name),
    NodePath.join(environment.rootDir, "pac-node", "dist", name),
  ];
  return candidates.find((path) => NodeFS.existsSync(path)) ?? candidates[0]!;
}

/** Only the native PAC backend can run this App's screen helper. No SSH or WSL fallback. */
export function localScreenEnvironment(
  environment: NodeEnvironment,
  env: NodeJS.ProcessEnv,
): Record<string, string | undefined> {
  const skills =
    environment.isPackaged && !env.PAC_SKILLS_DIR?.trim()
      ? { PAC_SKILLS_DIR: NodePath.join(environment.resourcesPath, "pac", "skills") }
      : {};
  if (environment.platform !== "darwin" && environment.platform !== "win32") {
    return skills;
  }
  const directory = NodePath.join(environment.stateDir, "pac", "device");
  return {
    PAC_DESKTOP_SCREEN_NODE: resolvePacNodePath(
      environment,
      environment.isPackaged ? undefined : env.PAC_NODE_PATH,
    ),
    PAC_DESKTOP_DEVICE_DIR: directory,
    ...(environment.platform === "darwin" && environment.isPackaged
      ? { PAC_DESKTOP_SCREEN_HOST: NodePath.join(directory, SCREEN_HOST_SOCKET) }
      : {}),
    ...skills,
  };
}
