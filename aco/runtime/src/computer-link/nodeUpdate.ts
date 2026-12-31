// oxlint-disable effecttsgo/node-builtin-import -- Signature check with node:crypto; plain JSON from the release and the device.
/**
 * computer-link, 更新设备上的 pac-node: what the runtime sends to a device and how it reads the
 * answer. No I/O here. The device decides: its pac-node only installs a release signed with the
 * Pac release key, checks the program against the signed manifest, and goes back to the previous
 * version by itself when the new one does not stay up (pac-node/internal/update).
 */
import * as NodeCrypto from "node:crypto";

import type { PacLinkedDevice, PacLinkedDeviceNode } from "@t3tools/pac-contracts";

import { isRecord } from "../util.ts";

/**
 * Public halves of the release keys (Ed25519, base64), the same list as
 * `ReleaseKeys` in pac-node/internal/update/update.go. The runtime checks the manifest too, so
 * that a device whose pac-node is too old to check for itself never gets an unsigned program.
 */
export const NODE_RELEASE_KEYS: readonly string[] = [
  "8BNRcVypZVAqremZLIg3kHyQ2acflDUXPQn3J+LemoE=",
];

export interface NodeManifest {
  version: string;
  /** Program name (pac-node-<os>-<arch>[.exe]) to its SHA-256 in hex. */
  files: Record<string, string>;
}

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

/** The program of a platform in the manifest and in the download folder. */
export function nodeAssetName(platform: string): string {
  const [os, arch] = platform.split("/");
  return `pac-node-${os}-${arch}${os === "windows" ? ".exe" : ""}`;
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

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

/** `pac-node update` reading the program from stdin; manifest and signature travel as base64 words. */
export function nodeUpdateCommandLine(
  os: PacLinkedDevice["os"],
  manifest: Uint8Array,
  signature: string,
): string {
  return nodeCommandLine(os, [
    "update",
    "--json",
    "--stdin",
    "--manifest",
    base64(manifest),
    "--sig",
    signature.trim(),
  ]);
}

/**
 * The same steps in /bin/sh for a Linux pac-node from before `pac-node update`: check
 * the SHA-256, run the new program once, keep the old one as `.prev`, write the update record,
 * stop the node so its service starts the new program. `$PPID` is the node: it started this shell.
 */
export function legacyUpdateCommandLine(input: {
  sha256: string;
  version: string;
  previous: string;
  at: string;
}): string {
  const record = JSON.stringify({
    version: input.version,
    previous: input.previous,
    at: input.at,
    state: "pending",
  });
  const script = [
    "set -e",
    'b="$PAC_NODE_BIN"',
    'test -x "$b"',
    'cat > "$b.new"',
    'got=$( (sha256sum "$b.new" 2>/dev/null || shasum -a 256 "$b.new") | cut -d" " -f1)',
    `if [ "$got" != "${input.sha256}" ]; then rm -f "$b.new"; echo "pac-node update: checksum mismatch" >&2; exit 3; fi`,
    'chmod 755 "$b.new"',
    `if ! "$b.new" version | grep -q "pac-node ${input.version} "; then rm -f "$b.new"; echo "pac-node update: the new program does not run here" >&2; exit 4; fi`,
    'rm -f "$b.prev"',
    'cp -p "$b" "$b.prev"',
    `printf "%s\\n" "${record.replaceAll('"', '\\"')}" > "$(dirname "$b")/update.json"`,
    'mv -f "$b.new" "$b"',
    'nohup sh -c "sleep 2; kill $PPID" >/dev/null 2>&1 &',
    "echo pac-node-updated",
  ].join("\n");
  // One single-quoted word that contains no single quote: the same in sh, bash, zsh and fish.
  return `exec sh -c '${script}'`;
}

export function verifyNodeManifest(
  raw: Uint8Array,
  signature: string,
  keys: readonly string[] = NODE_RELEASE_KEYS,
): NodeManifest | null {
  const sig = Buffer.from(signature.trim(), "base64");
  if (sig.length !== 64) return null;
  const signed = keys.some((key) => {
    const publicKey = Buffer.from(key, "base64");
    if (publicKey.length !== 32) return false;
    try {
      return NodeCrypto.verify(
        null,
        raw,
        NodeCrypto.createPublicKey({
          key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), publicKey]),
          format: "der",
          type: "spki",
        }),
        sig,
      );
    } catch {
      return false;
    }
  });
  if (!signed) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(raw).toString("utf8"));
    if (!isRecord(value) || !isNodeVersion(value.version) || !isRecord(value.files)) return null;
    const files: Record<string, string> = {};
    for (const [name, sum] of Object.entries(value.files)) {
      if (typeof sum === "string" && /^[a-f0-9]{64}$/u.test(sum)) files[name] = sum;
    }
    return { version: value.version, files };
  } catch {
    return null;
  }
}

export interface NodeUpdateReply {
  ok: boolean;
  code: string | null;
  error: string | null;
  from: string | null;
  to: string | null;
}

/** The one JSON line `pac-node update --json` prints; null when the device printed something else. */
export function parseNodeUpdateReply(stdout: string): NodeUpdateReply | null {
  const line = stdout
    .trim()
    .split(/\r?\n/u)
    .findLast((candidate) => candidate.startsWith("{"));
  if (!line) return null;
  try {
    const value: unknown = JSON.parse(line);
    if (!isRecord(value) || typeof value.ok !== "boolean") return null;
    const text = (field: unknown) => (typeof field === "string" && field ? field : null);
    return {
      ok: value.ok,
      code: text(value.code),
      error: text(value.error),
      from: text(value.from),
      to: text(value.to),
    };
  } catch {
    return null;
  }
}

/** What a refusal of the device means, for the person and the Agent. */
export function nodeUpdateRefusal(slug: string, reply: NodeUpdateReply): string {
  switch (reply.code) {
    case "not_updatable":
      return `设备 ${slug} 上的 pac-node 由 PAC 提供，会随 PAC 一起更新：用 pac_link_app_update 叫那台设备上的 App 更新。`;
    case "bad_signature":
    case "bad_manifest":
    case "checksum":
      return `设备 ${slug} 拒绝了这个版本：它核对不上 PAC 的发布签名（${reply.error ?? reply.code}）。什么都没有装。`;
    case "no_build":
      return `这个版本没有给设备 ${slug} 的系统准备程序（${reply.error ?? ""}）。`;
    case "self_check":
      return `新程序在设备 ${slug} 上跑不起来，没有换上去（${reply.error ?? ""}）。`;
    default:
      return `设备 ${slug} 没有更新：${reply.error ?? reply.code ?? "原因不明"}`;
  }
}
