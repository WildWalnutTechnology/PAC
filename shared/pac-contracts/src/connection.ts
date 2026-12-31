/**
 * 01 连接: routes the App uses on the runtime it is connected to.
 * Kept in its own file; re-exported from index.ts.
 */
export const CONNECTION = {
  /** GET -> { ok: true, at } — a cheap round trip for the 「直连 · 18 ms」 status (01 · 1.10). */
  ping: "/pac/connection/ping",
  /**
   * POST -> { triggered: boolean, message? } — asks pac-agent for an immediate heartbeat so a
   * mode switch is applied now instead of at the next timer tick (01 · 1.9 step 3).
   */
  heartbeat: "/pac/connection/heartbeat",
} as const;

export interface PacConnectionHeartbeatResult {
  triggered: boolean;
  message?: string;
}

/**
 * 设置 · 设备协同 · 网络连接: who signed in to this computer over ssh today. The App's own
 * connection (gateway hop or pac-node forward) is one of them, so the list shows the way in too.
 */
export const CONNECTION_LOGINS = {
  /**
   * GET ?since=<ISO, start of the viewer's day>&lang=<zh-CN|en|…> -> PacTodayLogins.
   * Read from the sshd journal; regions come from an IP lookup made by this computer.
   */
  today: "/pac/connection/logins",
} as const;

/** Where a sign-in came from, as far as this computer can tell. */
export type PacLoginSource =
  /** A legacy relay hop matching the address in /etc/pac/ssh-allow-from. */
  | "gateway"
  /** Loopback forwarding. The address alone cannot distinguish a direct path from a relay. */
  | "private-network"
  /** Another private or local address (LAN, container network, tailnet). */
  | "private"
  | "public";

export interface PacLoginAddress {
  ip: string;
  source: PacLoginSource;
  /** "美国 · 加利福尼亚州 · 洛杉矶"; null for private addresses or when the lookup failed. */
  region: string | null;
  /** Accounts signed in as (accepted logins) or tried (failures). */
  users: string[];
  /** "publickey", "password", … (accepted logins only). */
  methods: string[];
  count: number;
  firstAt: string;
  lastAt: string;
}

export interface PacTodayLogins {
  since: string;
  /** False when the runtime cannot read the sshd journal (see `reason`). */
  available: boolean;
  reason?: "no-permission" | "no-journal";
  /** Successful sign-ins, newest first. */
  logins: PacLoginAddress[];
  /** Rejected attempts (wrong key, unknown user), newest first; at most 20 addresses. */
  failed: PacLoginAddress[];
  failedTotal: number;
}

/** Same-origin endpoints served by the computer, never by the account website. */
export const WEB_ACCESS = {
  status: "/pac/web-login/status",
  logout: "/pac/web-logout",
  signedOut: "/pac/web-login/signed-out",
} as const;

export interface WebAccessStatus {
  /** Only present for a request served through this computer's HTTPS proxy. */
  origin: string | null;
}

export interface WebLogoutResult {
  /** One-time website sign-out link, or the local signed-out page when running standalone. */
  destination: string;
}

const webPagePath =
  /^\/(?:(?:chat|files|bots|apps|tasks)\/?|pac\/(?:bots|files|desktop|settings|onboarding|space|memory|computers|create)(?:\/[^?#]*)?)?$/;
const webId = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const webThreadPath = new RegExp("^/(?:draft|(?:threads/)?" + webId + ")/" + webId + "$", "i");

export const PAC_APP_ORIGIN = "pac://app";

/** Only a copied thread may reach the router through this OS link. Keep both IDs encoded. */
export function pacThreadAppPath(value: string): string | null {
  const match = /^pac(?:-dev)?:\/\/app\/threads\/([a-zA-Z0-9_%-]+)\/([a-zA-Z0-9_%-]+)$/u.exec(
    value,
  );
  if (!match || value.length > 4096) return null;
  try {
    for (const part of match.slice(1)) {
      const id = decodeURIComponent(part);
      if (id === "." || id === ".." || /[\x00-\x1f\x7f]/u.test(id)) return null;
    }
    return "/threads/" + match[1] + "/" + match[2];
  } catch {
    return null;
  }
}
const webPageQuery =
  /^(?:q|view|path|tab|name|title|target|space(?:Project|Review|Card|View|Collection|Search|Folder|Invite|Issue|Pull))$/;

/** The PAC sign-in handoff may restore a page, never a pairing, an app session or an API call. */
export function safeWebReturn(value: string | null): string {
  if (!value || value.length > 4096) return "/";
  const path = value.split("?", 1)[0] ?? "";
  if (!webPagePath.test(path) && !webThreadPath.test(path)) return "/";
  try {
    // Reject embedded separators, nested escapes and traversal before URL normalizes the path.
    if (/[\x00-\x1f\x7f\\#]|%[0-9a-f]{2}/i.test(decodeURIComponent(value))) return "/";
    if (/%(?:2f|3f)/i.test(path) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(decodeURIComponent(path))) {
      return "/";
    }
    const url = new URL(value, "https://pac.invalid");
    for (const key of url.searchParams.keys()) {
      if (!webPageQuery.test(key)) return "/";
    }
    return url.pathname + url.search;
  } catch {
    return "/";
  }
}
