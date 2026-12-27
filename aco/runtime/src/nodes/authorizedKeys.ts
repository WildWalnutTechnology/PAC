// oxlint-disable effecttsgo/extends-native-error, effecttsgo/node-builtin-import -- plain TypeScript PAC module outside the Effect runtime.
/**
 * The device's restricted SSH key in the runtime user's ~/.ssh/authorized_keys
 * (ARCHITECTURE 02 · 2.4): no shell, port forwarding to the device channel only.
 * Every line we own ends with the comment `pac-device:<deviceId>`.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const KEY_RE =
  /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)\s+([A-Za-z0-9+/]+={0,3})(?:\s.*)?$/;

export class InvalidSshKeyError extends Error {}

/** "type base64" with any comment and options removed. */
export function normalizeSshPublicKey(key: string): string {
  const match = KEY_RE.exec(key.trim());
  if (!match) throw new InvalidSshKeyError("sshPublicKey must be an OpenSSH public key line.");
  return `${match[1]} ${match[2]}`;
}

export const deviceKeyComment = (deviceId: string) => `pac-device:${deviceId}`;

export function deviceKeyLine(deviceId: string, sshPublicKey: string, channelPort: number): string {
  return `restrict,port-forwarding,permitopen="127.0.0.1:${channelPort}",command="/bin/false" ${normalizeSshPublicKey(sshPublicKey)} ${deviceKeyComment(deviceId)}`;
}

function authorizedKeysPath(homeDir: string) {
  return NodePath.join(homeDir, ".ssh", "authorized_keys");
}

function readLines(file: string): string[] {
  if (!NodeFS.existsSync(file)) return [];
  const text = NodeFS.readFileSync(file, "utf8");
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function writeLines(file: string, lines: string[]) {
  NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.pac-${process.pid}.tmp`;
  NodeFS.writeFileSync(tmp, lines.length === 0 ? "" : `${lines.join("\n")}\n`, { mode: 0o600 });
  NodeFS.chmodSync(tmp, 0o600);
  NodeFS.renameSync(tmp, file);
}

const ownsLine = (line: string, deviceId: string) => {
  const parts = line.trim().split(/\s+/);
  return parts.at(-1) === deviceKeyComment(deviceId);
};

/** Adds (or replaces) the device's line. Idempotent; other lines are kept as they are. */
export function addDeviceKey(
  homeDir: string,
  deviceId: string,
  sshPublicKey: string,
  channelPort: number,
): void {
  const file = authorizedKeysPath(homeDir);
  const line = deviceKeyLine(deviceId, sshPublicKey, channelPort);
  const lines = readLines(file);
  const kept = lines.filter((existing) => !ownsLine(existing, deviceId));
  if (kept.length === lines.length - 1 && lines.includes(line)) {
    // Already present exactly once; still make sure the mode is right.
    NodeFS.chmodSync(file, 0o600);
    return;
  }
  writeLines(file, [...kept, line]);
}

/** Removes every line owned by the device. Returns true when something was removed. */
export function removeDeviceKey(homeDir: string, deviceId: string): boolean {
  const file = authorizedKeysPath(homeDir);
  const lines = readLines(file);
  const kept = lines.filter((existing) => !ownsLine(existing, deviceId));
  if (kept.length === lines.length) return false;
  writeLines(file, kept);
  return true;
}

/** Makes `lines` the only ones whose comment starts with `commentPrefix`; every other line is kept. */
export function replaceManagedKeys(
  homeDir: string,
  commentPrefix: string,
  lines: readonly string[],
): void {
  const file = authorizedKeysPath(homeDir);
  const existing = readLines(file);
  const ours = (line: string) =>
    line.trim().split(/\s+/).at(-1)?.startsWith(commentPrefix) === true;
  const current = existing.filter(ours);
  if (current.length === lines.length && current.every((line, index) => line === lines[index]))
    return;
  writeLines(file, [...existing.filter((line) => !ours(line)), ...lines]);
}
