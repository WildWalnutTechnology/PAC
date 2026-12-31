// oxlint-disable effecttsgo/node-builtin-import -- Electron owns the local OpenSSH files and executable.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { LocalSshSetupError, type PacRouteFiles } from "./routes.ts";
import { windowsRouteAccess } from "./windowsRouteAccess.ts";

let sshStyle: Promise<"win32" | "posix"> | undefined;
function windowsSshStyle() {
  return (sshStyle ??= new Promise<"win32" | "posix">((resolve, reject) => {
    NodeChildProcess.execFile(
      "ssh.exe",
      ["-V"],
      { windowsHide: true, timeout: 5000 },
      (error, out, err) => {
        const version = err + out;
        if (!error && /OpenSSH_for_Windows/iu.test(version)) return resolve("win32");
        if (!error && /OpenSSH_/iu.test(version)) return resolve("posix");
        sshStyle = undefined;
        reject(
          new LocalSshSetupError({
            message: "[pac_ssh_client] Cannot start OpenSSH on this device.",
            cause: error,
          }),
        );
      },
    );
  }));
}

async function writeDirectory(
  access: Awaited<ReturnType<typeof windowsRouteAccess>> | null,
  ...[directory, files, { prune }]: Parameters<PacRouteFiles["writeDirectory"]>
) {
  if (access) {
    // Only protect PAC's route store, never the user's profile or other App data.
    const root = NodePath.dirname(directory);
    if (NodePath.basename(root) !== "routes") throw new Error("Invalid PAC route directory.");
    for (const dir of [root, directory]) {
      await NodeFSP.mkdir(dir, { recursive: true });
      if (!(await NodeFSP.lstat(dir)).isDirectory())
        throw new Error("Invalid PAC route directory.");
      access.protect(dir, true);
    }
  } else {
    await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
    await NodeFSP.chmod(directory, 0o700);
  }
  for (const file of files) {
    const path = NodePath.join(directory, file.name);
    // Editors may still be reading the previous identity during a live refresh.
    const temporary = NodePath.join(directory, "." + NodeCrypto.randomUUID());
    const handle = await NodeFSP.open(temporary, "wx", 0o600);
    let created = temporary;
    try {
      try {
        access?.protect(temporary, false);
        await handle.writeFile(file.content);
      } finally {
        await handle.close();
      }
      await NodeFSP.rename(temporary, path);
      created = path;
      access?.verifyFile(path);
    } catch (cause) {
      await NodeFSP.rm(created, { force: true });
      throw cause;
    }
  }
  if (!prune) return;
  for (const name of await NodeFSP.readdir(directory)) {
    if (name !== "route_status.json" && !files.some((file) => file.name === name)) {
      await NodeFSP.rm(NodePath.join(directory, name), { recursive: true, force: true });
    }
  }
}

export function makeRouteFiles(
  platform: NodeJS.Platform,
  loadAccess = windowsRouteAccess,
): PacRouteFiles {
  const windows = platform === "win32";
  return {
    join: (...parts) => NodePath.join(...parts),
    separator: NodePath.sep,
    ...(windows ? { proxyCommandStyle: windowsSshStyle } : {}),
    writeDirectory: async (...args) => {
      if (!windows) return writeDirectory(null, ...args);
      try {
        await writeDirectory(await loadAccess(), ...args);
      } catch (cause) {
        if (cause instanceof Error && "code" in cause) {
          if (cause.code === "EBUSY") throw cause;
          if (cause.code === "ENOSPC" || cause.code === "EDQUOT") {
            throw new LocalSshSetupError({
              message: "[pac_ssh_storage] No space for PAC SSH files.",
              cause,
            });
          }
        }
        throw new LocalSshSetupError({
          message: "[pac_ssh_permissions] Cannot secure PAC SSH files.",
          cause,
        });
      }
    },
    list: async (directory) => {
      const stat = await NodeFSP.lstat(directory).catch(() => null);
      return stat?.isDirectory() ? NodeFSP.readdir(directory) : [];
    },
    remove: (path) => NodeFSP.rm(path, { recursive: true, force: true }),
  };
}
