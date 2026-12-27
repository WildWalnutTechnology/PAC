// oxlint-disable effecttsgo/node-builtin-import -- Loads the native terminal adapter on first use.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { hostArch, hostPlatform } from "./util.ts";

const requireForNodePty = NodeModule.createRequire(import.meta.url);
let helperChecked = false;

/** node-pty, loaded the way T3's terminal loads it (apps/server/src/terminal/NodePtyAdapter.ts). */
export function nodePtySpawn(
  file: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; cols: number; rows: number },
) {
  const pty = requireForNodePty("node-pty") as typeof import("node-pty");
  if (!helperChecked && hostPlatform() !== "win32") {
    helperChecked = true;
    // Unpacked releases can lose the spawn helper's exec bit.
    try {
      const dir = NodePath.dirname(requireForNodePty.resolve("node-pty/package.json"));
      for (const helper of [
        NodePath.join(dir, "build", "Release", "spawn-helper"),
        NodePath.join(dir, "prebuilds", `${hostPlatform()}-${hostArch()}`, "spawn-helper"),
      ]) {
        if (NodeFS.existsSync(helper)) NodeFS.chmodSync(helper, 0o755);
      }
    } catch {
      // T3's terminal does the same; a missing helper fails the spawn below with its own error.
    }
  }
  return pty.spawn(file, [...args], { name: "xterm-256color", ...options });
}
