/**
 * A stable id for "this machine, this system user", so the account keeps one device record
 * per machine however many App data directories register from it (deviceNode.ts). Only a
 * hash leaves the device: the hardware id itself is never sent.
 */

/** The hardware id in what the system's own tool printed; null when it is not there. */
export function parseHardwareId(platform: NodeJS.Platform, output: string): string | null {
  const match =
    platform === "darwin"
      ? /"IOPlatformUUID"\s*=\s*"([^"]+)"/u.exec(output)
      : platform === "win32"
        ? /MachineGuid\s+REG_SZ\s+(\S+)/u.exec(output)
        : /^\s*([A-Za-z0-9-]{16,})\s*$/u.exec(output);
  const id = match?.[1]?.trim().toLowerCase() ?? "";
  // A cloned image's placeholder would make every such machine one device.
  return id === "" || /^[0-]+$/u.test(id) ? null : id;
}

/** What is hashed: versioned, so a later scheme cannot collide with this one. */
export const machineIdInput = (hardwareId: string, userName: string): string =>
  `pac-device-node:v1\n${hardwareId}\n${userName}`;

export interface MachineIdSources {
  readonly platform: NodeJS.Platform;
  readonly userName: () => string;
  readonly sha256Hex: (text: string) => string;
  readonly readText: (path: string) => Promise<string | null>;
  /** Runs a system tool; resolves its standard output, null when it failed. */
  readonly run: (program: string, args: ReadonlyArray<string>) => Promise<string | null>;
}

/** Null where the system names no hardware id: the install then registers on its own. */
export async function readMachineId(sources: MachineIdSources): Promise<string | null> {
  const { platform } = sources;
  const output =
    platform === "darwin"
      ? await sources.run("/usr/sbin/ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"])
      : platform === "win32"
        ? await sources.run("reg.exe", [
            "query",
            "HKLM\\SOFTWARE\\Microsoft\\Cryptography",
            "/v",
            "MachineGuid",
          ])
        : ((await sources.readText("/etc/machine-id")) ??
          (await sources.readText("/var/lib/dbus/machine-id")));
  const hardwareId = output === null ? null : parseHardwareId(platform, output);
  return hardwareId === null
    ? null
    : sources.sha256Hex(machineIdInput(hardwareId, sources.userName()));
}
