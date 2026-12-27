import type { PacLinkedDevice, PacLinkedDeviceNode } from "@t3tools/pac-contracts";

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/u;

export const isNodeVersion = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 64 && VERSION.test(value);

/** x.y.z[-suffix]: a suffixed (development) build is older than the release of the same number. */
export function compareNodeVersions(a: string, b: string): number {
  const pa = VERSION.exec(a);
  const pb = VERSION.exec(b);
  if (!pa || !pb) return pa ? 1 : pb ? -1 : 0;
  for (let index = 1; index <= 3; index += 1) {
    const diff = Number(pa[index]) - Number(pb[index]);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  const [sa, sb] = [pa[4] ?? "", pb[4] ?? ""];
  if (sa === sb) return 0;
  if (sa === "") return 1;
  if (sb === "") return -1;
  return sa < sb ? -1 : 1;
}

/** `pac-node 0.3.0 (protocol 2, darwin/arm64)` */
export function parseNodeVersionLine(output: string): { version: string; platform: string } | null {
  const match = /pac-node\s+(\S+)\s+\(protocol\s+\d+,\s*([a-z0-9]+\/[a-z0-9]+)\)/u.exec(output);
  return match ? { version: match[1]!, platform: match[2]! } : null;
}

export function nodeSummary(
  answer: { version: string; platform: string },
  latest: string | null,
  appManaged: boolean | undefined,
): PacLinkedDeviceNode {
  return {
    version: answer.version,
    platform: answer.platform,
    // The Pac App's own pac-node carries the App's version and updates with the App.
    updateAvailable:
      appManaged === false &&
      answer.platform.startsWith("linux/") &&
      latest !== null &&
      compareNodeVersions(answer.version, latest) < 0,
  };
}

/**
 * A command line for the device's login shell that runs the device's own pac-node. The device's
 * SSH server puts its path in PAC_NODE_BIN (the login PATH does not contain it); a pac-node from
 * before that leaves it unset and the command prints nothing.
 */
export function nodeCommandLine(os: PacLinkedDevice["os"], words: readonly string[]): string {
  const line = words.join(" ");
  return os === "windows"
    ? `"%PAC_NODE_BIN%" ${line}`
    : `test -x "$PAC_NODE_BIN" && exec "$PAC_NODE_BIN" ${line}`;
}
