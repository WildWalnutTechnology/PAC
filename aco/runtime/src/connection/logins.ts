// oxlint-disable effecttsgo/global-date, effecttsgo/node-builtin-import -- Read only SSH entries available to the current user.
import * as NodeChildProcess from "node:child_process";
import * as NodeNet from "node:net";

import {
  type PacLoginAddress,
  type PacLoginSource,
  type PacTodayLogins,
} from "@t3tools/pac-contracts";

/** The runtime filters journal entries to the selected day. */
export const JOURNAL_ARGS = [
  "-u",
  "ssh.service",
  "-u",
  "sshd.service",
  "--since",
  "yesterday",
  "-o",
  "json",
  "--no-pager",
  "-q",
] as const;

export interface SshEvent {
  at: number;
  kind: "accepted" | "failed";
  ip: string;
  user: string;
  method?: string;
  pid?: string | undefined;
}

const ACCEPTED = /^Accepted (\S+) for (\S+) from (\S+) port \d+/;
const FAILED = /^Failed (\S+) for (?:invalid user )?(\S+) from (\S+) port \d+/;
const INVALID = /^Invalid user (\S*) from (\S+) port \d+/;

/** One sshd journal entry (journalctl -o json) to a sign-in event, or null. */
export function parseJournalLine(line: string): SshEvent | null {
  let entry: Record<string, unknown>;
  try {
    entry = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  const message = typeof entry.MESSAGE === "string" ? entry.MESSAGE : null;
  const micros = Number(entry._SOURCE_REALTIME_TIMESTAMP ?? entry.__REALTIME_TIMESTAMP);
  if (message === null || !Number.isFinite(micros)) return null;
  const at = Math.floor(micros / 1000);
  const pid = typeof entry._PID === "string" ? entry._PID : undefined;
  const accepted = ACCEPTED.exec(message);
  if (accepted) {
    return {
      at,
      kind: "accepted",
      method: accepted[1]!,
      user: accepted[2]!,
      ip: accepted[3]!,
      pid,
    };
  }
  const failed = FAILED.exec(message);
  if (failed) return { at, kind: "failed", user: failed[2]!, ip: failed[3]!, pid };
  const invalid = INVALID.exec(message);
  if (invalid) return { at, kind: "failed", user: invalid[1] || "?", ip: invalid[2]!, pid };
  return null;
}

/** 10/8, 172.16/12, 192.168/16, 100.64/10 (tailnet), link-local, ULA and loopback. */
export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  if (NodeNet.isIPv4(v4)) {
    const [a = 0, b = 0] = v4.split(".").map(Number);
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254)
    );
  }
  const lower = ip.toLowerCase();
  return lower === "::1" || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower);
}

export function loginSource(ip: string, gatewayIp: string | null): PacLoginSource {
  if (gatewayIp !== null && ip === gatewayIp) return "gateway";
  if (ip === "127.0.0.1" || ip === "::1") return "private-network";
  return isPrivateAddress(ip) ? "private" : "public";
}

/** Groups events by address: accepted sign-ins and failures, newest first. */
export function summarizeLogins(
  events: ReadonlyArray<SshEvent>,
  since: number,
  gatewayIp: string | null,
): Omit<PacTodayLogins, "since" | "available"> {
  const groups = {
    accepted: new Map<string, PacLoginAddress>(),
    failed: new Map<string, PacLoginAddress>(),
  };
  // "Invalid user" and the "Failed …" that follows are one attempt.
  const seenFailure = new Set<string>();
  let failedTotal = 0;
  for (const event of [...events].sort((a, b) => a.at - b.at)) {
    if (event.at < since) continue;
    if (event.kind === "failed") {
      const key = `${event.pid ?? event.at}:${event.ip}`;
      if (seenFailure.has(key)) continue;
      seenFailure.add(key);
      failedTotal += 1;
    }
    const map = groups[event.kind];
    const iso = new Date(event.at).toISOString();
    const current = map.get(event.ip);
    if (current === undefined) {
      map.set(event.ip, {
        ip: event.ip,
        source: loginSource(event.ip, gatewayIp),
        region: null,
        users: [event.user],
        methods: event.method ? [event.method] : [],
        count: 1,
        firstAt: iso,
        lastAt: iso,
      });
      continue;
    }
    current.count += 1;
    current.lastAt = iso;
    if (!current.users.includes(event.user)) current.users.push(event.user);
    if (event.method && !current.methods.includes(event.method)) current.methods.push(event.method);
  }
  const newestFirst = (list: Iterable<PacLoginAddress>) =>
    [...list].sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  return {
    logins: newestFirst(groups.accepted.values()),
    failed: newestFirst(groups.failed.values()).slice(0, 20),
    failedTotal,
  };
}

export type JournalReader = () => Promise<{ text: string; permission: boolean } | null>;

function runJournal(
  command: string,
  args: readonly string[],
): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn(command, [...args], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
    });
    const out: Buffer[] = [];
    let size = 0;
    let err = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      // A busy day is a few MB; more than 32 MB would only be scanners, keep the newest part off.
      if (size < 32 * 1024 * 1024) out.push(chunk);
      size += chunk.length;
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      err = (err + chunk.toString()).slice(-400);
    });
    child.once("error", (error) => resolve({ code: null, out: "", err: error.message }));
    child.once("close", (code) => resolve({ code, out: Buffer.concat(out).toString("utf8"), err }));
  });
}

export const readSshJournal: JournalReader = async () => {
  const plain = await runJournal("journalctl", JOURNAL_ARGS);
  if (plain.code === null) return null;
  // Without systemd-journal membership journalctl prints a hint on stderr and only the user's own entries.
  const permission = !/systemd-journal|adm/.test(plain.err) || plain.out.trim().length > 0;
  return { text: plain.out, permission };
};

/** Start of the viewer's day from `?since=`; the computer's own midnight when missing or bad. */
export function parseSince(value: string | null, now = new Date()): number {
  const parsed = value ? Date.parse(value) : Number.NaN;
  // Never more than ~2 days back: the journal call only reads since yesterday anyway.
  if (Number.isFinite(parsed) && parsed > now.getTime() - 50 * 3600_000) return parsed;
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  return midnight.getTime();
}

export async function todayLogins(options: {
  since: number;
  read: JournalReader;
}): Promise<PacTodayLogins> {
  const since = new Date(options.since).toISOString();
  const journal = await options.read();
  if (journal === null) {
    return {
      since,
      available: false,
      reason: "no-journal",
      logins: [],
      failed: [],
      failedTotal: 0,
    };
  }
  const events = journal.text
    .split("\n")
    .map((line) => (line.trim().length > 0 ? parseJournalLine(line) : null))
    .filter((event): event is SshEvent => event !== null);
  if (!journal.permission && events.length === 0) {
    return {
      since,
      available: false,
      reason: "no-permission",
      logins: [],
      failed: [],
      failedTotal: 0,
    };
  }
  const { logins, failed, failedTotal } = summarizeLogins(events, options.since, null);
  return { since, available: true, logins, failed, failedTotal };
}
