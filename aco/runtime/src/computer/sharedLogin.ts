// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Copies Chrome cookie databases while that Chrome is stopped, outside the Effect runtime.
/**
 * One set of cookies for every desktop that shares logins (siteStorage.ts does the rest; saved
 * passwords stay per desktop). Each Chrome locks its own profile, so the shared copy goes in before
 * Chrome starts and comes back after it exits. SharedCookieSync connects the running ones.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import type { PacLogger } from "../module.ts";

const COOKIES = "Cookies";
/** What the profile last synced with the shared copy, outside `Default` so Chrome leaves it alone. */
const SNAPSHOT = "PAC Shared Cookies";
/** The cookies a Bot had before it first took the shared ones, put back when it leaves. */
const OWN_COOKIES = "PAC Own Cookies";
/** Chrome's cookie time: microseconds since 1601-01-01. */
const CHROME_EPOCH_OFFSET_US = 11_644_473_600_000_000n;
const SCHEME_TO_CODE: Record<string, number> = { Unset: 0, NonSecure: 1, Secure: 2 };
const CODE_TO_SCHEME: Record<number, string> = { 0: "Unset", 1: "NonSecure", 2: "Secure" };

/** Chrome's cookie identity (cookies_unique_index). */
const SAME_COOKIE = (a: string, b: string) =>
  ["host_key", "top_frame_site_key", "has_cross_site_ancestor", "name", "path"]
    .concat(["source_scheme", "source_port"])
    .map((column) => `${a}.${column} = ${b}.${column}`)
    .join(" AND ");

function ensurePrivateDir(dir: string) {
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    NodeFS.chmodSync(dir, 0o700);
  } catch {
    // Filesystem without POSIX modes.
  }
}

function removeSidecars(file: string) {
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    NodeFS.rmSync(`${file}${suffix}`, { force: true });
  }
}

/** Copies a settled cookie database atomically with 0600 mode and clears stale WAL/journal files. */
function copyCookies(from: string, to: string) {
  ensurePrivateDir(NodePath.dirname(to));
  const staged = `${to}.pac-new-${process.pid}`;
  NodeFS.copyFileSync(from, staged);
  try {
    try {
      NodeFS.chmodSync(staged, 0o600);
    } catch {
      // Filesystem without POSIX modes.
    }
    NodeFS.renameSync(staged, to);
  } catch (error) {
    NodeFS.rmSync(staged, { force: true });
    throw error;
  }
  removeSidecars(to);
}

function cookieVersion(db: NodeSqlite.DatabaseSync, schema: string): number {
  try {
    const row = db.prepare(`SELECT value FROM ${schema}.meta WHERE key = 'version'`).get();
    const version = Number(row?.value) || 0;
    if (version <= 0) return 0;
    db.prepare(`SELECT 1 FROM ${schema}.cookies LIMIT 1`).get();
    return version;
  } catch {
    return 0;
  }
}

/** Settles any rollback journal and returns >0 when initialized, 0 when empty, -1 when corrupt. */
function inspectCookieDb(file: string): number {
  let stat: NodeFS.Stats;
  try {
    stat = NodeFS.lstatSync(file);
  } catch {
    return 0;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) return -1;
  if (stat.size === 0) return 0;
  let db: NodeSqlite.DatabaseSync;
  try {
    db = new NodeSqlite.DatabaseSync(file);
  } catch {
    return -1;
  }
  try {
    db.exec("PRAGMA busy_timeout = 2000");
    return cookieVersion(db, "main") || -1;
  } catch {
    return -1;
  } finally {
    db.close();
  }
}

/** Two-part public suffixes such as com.cn and co.uk: a short label before a country code. */
const SHORT_SUFFIX = /^(?:com|net|org|gov|edu|ac|co|ne|or|go|gob|nom|mil)$/;

/** HttpOnly cookies that proxies and bot filters give every visitor. */
const CDN_COOKIE =
  /^(?:__cf|_cfuvid|cf_|awsalb|ak_bmsc|bm_|datadome|incap_|visid_incap|nlbi_|gclb)/i;

/** The site a cookie host belongs to: accounts.example.com and .example.com are one login. */
export function cookieSite(host: string): string {
  const labels = host.toLowerCase().replace(/^\./, "").split(".");
  if (labels.every((label) => /^\d*$/.test(label))) return labels.join(".");
  const suffix = labels.at(-1)?.length === 2 && SHORT_SUFFIX.test(labels.at(-2) ?? "") ? 3 : 2;
  return labels.slice(-suffix).join(".");
}

/**
 * Leaves each site with one account's cookies before a profile joins: mixing two breaks both. The
 * shared copy wins, unless it cannot be signed in: it has no HttpOnly cookie there and the profile
 * does.
 */
function settleSites(profileFile: string, masterFile: string) {
  const db = new NodeSqlite.DatabaseSync(profileFile);
  try {
    db.exec("PRAGMA busy_timeout = 2000");
    db.prepare("ATTACH DATABASE ? AS m").run(masterFile);
    const sites = (schema: string) => {
      const found = new Map<string, { hosts: Set<string>; login: boolean }>();
      const rows = db.prepare(`SELECT host_key, name, is_httponly FROM ${schema}.cookies`).all();
      for (const row of rows) {
        const host = String(row.host_key);
        const site = cookieSite(host);
        let entry = found.get(site);
        if (!entry) found.set(site, (entry = { hosts: new Set(), login: false }));
        entry.hosts.add(host);
        if (row.is_httponly && !CDN_COOKIE.test(String(row.name))) entry.login = true;
      }
      return found;
    };
    const shared = sites("m");
    db.exec("BEGIN");
    try {
      for (const [site, mine] of sites("main")) {
        const theirs = shared.get(site);
        if (!theirs) continue;
        const onlyVisited = mine.login && !theirs.login;
        const [schema, hosts] = onlyVisited ? ["m", theirs.hosts] : ["main", mine.hosts];
        const remove = db.prepare(`DELETE FROM ${schema}.cookies WHERE host_key = ?`);
        for (const host of hosts) remove.run(host);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  } finally {
    db.close();
  }
}

function nowChromeUs(): bigint {
  return BigInt(Date.now()) * 1000n + CHROME_EPOCH_OFFSET_US;
}

function pruneExpiredCookies(file: string) {
  const db = new NodeSqlite.DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout = 2000");
    db.prepare("DELETE FROM main.cookies WHERE has_expires = 1 AND expires_utc <= :now").run({
      now: nowChromeUs(),
    });
  } finally {
    db.close();
  }
}

/**
 * Merges a stopped profile's cookies: rows it changed since its snapshot win unless newer in the
 * shared copy; rows from the snapshot it no longer has are logouts. A newer Chrome's database
 * replaces the shared one. Copies decrypt elsewhere only because of `--password-store=basic`.
 */
export function mergeCookies(
  masterFile: string,
  profileFile: string,
  snapshotFile?: string,
  healCorruptMaster = false,
): "merged" | "replaced" | "older" | "empty" {
  const profileState = inspectCookieDb(profileFile);
  if (profileState < 0) throw new Error("Profile cookie database is unusable");
  const masterExists = NodeFS.existsSync(masterFile);
  const masterState = masterExists ? inspectCookieDb(masterFile) : 0;
  if (masterState < 0 && (!healCorruptMaster || profileState === 0)) {
    throw new Error("Shared cookie database is unusable");
  }
  if (profileState === 0) return "empty";
  if (!masterExists || masterState <= 0) {
    if (masterExists) {
      NodeFS.rmSync(masterFile, { force: true });
      removeSidecars(masterFile);
    }
    copyCookies(profileFile, masterFile);
    pruneExpiredCookies(masterFile);
    return "replaced";
  }
  const db = new NodeSqlite.DatabaseSync(masterFile);
  let replace = false;
  try {
    db.exec("PRAGMA busy_timeout = 2000");
    db.prepare("ATTACH DATABASE ? AS p").run(profileFile);
    const master = cookieVersion(db, "main");
    const profile = cookieVersion(db, "p");
    if (profile <= 0) return "empty";
    if (profile < master) return "older";
    if (profile > master) {
      replace = true;
      return "replaced";
    }
    let snapshot = false;
    if (snapshotFile && inspectCookieDb(snapshotFile) > 0) {
      db.prepare("ATTACH DATABASE ? AS s").run(snapshotFile);
      snapshot = cookieVersion(db, "s") === master;
    }
    const now = nowChromeUs();
    db.exec("BEGIN");
    try {
      if (snapshot) {
        db.exec(
          `DELETE FROM main.cookies AS m
           WHERE EXISTS (SELECT 1 FROM s.cookies AS o
                         WHERE ${SAME_COOKIE("o", "m")} AND o.last_update_utc = m.last_update_utc)
             AND NOT EXISTS (SELECT 1 FROM p.cookies AS c WHERE ${SAME_COOKIE("c", "m")})`,
        );
      }
      // Only what the profile set since its last snapshot: a copy it merely kept is no news.
      const unchanged = snapshot
        ? `AND NOT EXISTS (SELECT 1 FROM s.cookies AS o
                           WHERE ${SAME_COOKIE("o", "c")} AND o.last_update_utc = c.last_update_utc)`
        : "";
      db.prepare(
        `INSERT OR REPLACE INTO main.cookies SELECT * FROM p.cookies AS c
         WHERE (c.has_expires = 0 OR c.expires_utc > :now) ${unchanged}
           AND NOT EXISTS (SELECT 1 FROM main.cookies AS m
                           WHERE ${SAME_COOKIE("m", "c")} AND m.last_update_utc >= c.last_update_utc)`,
      ).run({ now });
      db.prepare("DELETE FROM main.cookies WHERE has_expires = 1 AND expires_utc <= :now").run({
        now,
      });
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return "merged";
  } finally {
    db.close();
    if (replace) {
      copyCookies(profileFile, masterFile);
      pruneExpiredCookies(masterFile);
    }
  }
}

type Cookie = Record<string, unknown>;

function partitionFields(cookie: Cookie): { site: string; ancestor: number | null } {
  const raw = cookie.partitionKey;
  if (typeof raw === "string") return { site: raw, ancestor: null };
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    return {
      site: typeof record.topLevelSite === "string" ? record.topLevelSite : "",
      ancestor:
        typeof record.hasCrossSiteAncestor === "boolean"
          ? Number(record.hasCrossSiteAncestor)
          : null,
    };
  }
  return { site: "", ancestor: null };
}

function normalizedPartitionKey(cookie: Cookie): string | [string, boolean] | null {
  const { site, ancestor } = partitionFields(cookie);
  if (!site) return null;
  return ancestor === null ? site : [site, Boolean(ancestor)];
}

function cookieKey(cookie: Cookie): string {
  return JSON.stringify([
    cookie.name,
    cookie.domain,
    typeof cookie.path === "string" ? cookie.path : "/",
    normalizedPartitionKey(cookie),
    cookie.sourceScheme ?? null,
    typeof cookie.sourcePort === "number" ? cookie.sourcePort : null,
  ]);
}

/** Keys of every cookie remaining in a stopped profile's database, or undefined if unread. */
export function readProfileCookieKeys(profileDir: string): Set<string> | undefined {
  const file = NodePath.join(profileDir, "Default", COOKIES);
  if (inspectCookieDb(file) <= 0) return undefined;
  const db = new NodeSqlite.DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout = 2000");
    const rows = db
      .prepare(
        `SELECT name, host_key, path, top_frame_site_key, has_cross_site_ancestor,
                source_scheme, source_port
         FROM main.cookies`,
      )
      .all();
    const keys = new Set<string>();
    for (const row of rows) {
      const site = String(row.top_frame_site_key ?? "");
      keys.add(
        cookieKey({
          name: String(row.name ?? ""),
          domain: String(row.host_key ?? ""),
          path: String(row.path ?? "/"),
          ...(site
            ? {
                partitionKey: {
                  topLevelSite: site,
                  hasCrossSiteAncestor: Boolean(row.has_cross_site_ancestor),
                },
              }
            : {}),
          sourceScheme: CODE_TO_SCHEME[Number(row.source_scheme)] ?? null,
          sourcePort:
            typeof row.source_port === "number" ? row.source_port : Number(row.source_port),
        }),
      );
    }
    return keys;
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}

/** The shared cookies in `masterDir`. Call `seed`/`publish` only while that profile's Chrome is stopped. */
export class SharedLoginStore {
  private readonly master: string;
  private readonly log: PacLogger | undefined;

  constructor(masterDir: string, log?: PacLogger) {
    this.master = NodePath.join(masterDir, COOKIES);
    this.log = log;
  }

  /**
   * Before Chrome starts: keep what this profile changed since its last save, then take the shared
   * copy. `adopt`: a profile that had logins of its own takes the shared ones wherever both exist.
   */
  seed(profileDir: string, adopt = false) {
    this.guard("seed", () => {
      if (adopt && !NodeFS.existsSync(NodePath.join(profileDir, SNAPSHOT))) {
        const cookies = NodePath.join(profileDir, "Default", COOKIES);
        if (inspectCookieDb(cookies) > 0) {
          copyCookies(cookies, NodePath.join(profileDir, OWN_COOKIES));
          if (inspectCookieDb(this.master) > 0) settleSites(cookies, this.master);
        }
      }
      this.save(profileDir, false);
      if (!NodeFS.existsSync(this.master)) return;
      copyCookies(this.master, NodePath.join(profileDir, "Default", COOKIES));
      copyCookies(this.master, NodePath.join(profileDir, SNAPSHOT));
    });
  }

  /** After Chrome exits: merge its cookies into the shared copy and advance its snapshot. */
  publish(profileDir: string) {
    this.guard("publish", () => this.save(profileDir, true));
  }

  /** Before a Chrome that keeps its own logins starts: undo an earlier `seed` with `adopt`. */
  leave(profileDir: string) {
    const snapshot = NodePath.join(profileDir, SNAPSHOT);
    if (!NodeFS.existsSync(snapshot)) return;
    this.guard("leave", () => {
      const own = NodePath.join(profileDir, OWN_COOKIES);
      const cookies = NodePath.join(profileDir, "Default", COOKIES);
      const ownState = inspectCookieDb(own);
      if (ownState > 0) copyCookies(own, cookies);
      else {
        // It never had logins of its own, and the shared ones are no longer its to use.
        NodeFS.rmSync(cookies, { force: true });
        removeSidecars(cookies);
      }
      // A copy that cannot be read is all that is left of its own logins.
      if (ownState < 0)
        this.log?.warn("Agent 电脑 own logins of a Bot are unreadable", { file: own });
      else NodeFS.rmSync(own, { force: true });
      NodeFS.rmSync(snapshot, { force: true });
    });
  }

  /** Drops cookies that a running desktop explicitly logged out of. */
  remove(cookies: readonly Cookie[]) {
    if (cookies.length === 0 || !NodeFS.existsSync(this.master)) return;
    this.guard("remove", () => {
      if (inspectCookieDb(this.master) <= 0) return;
      const db = new NodeSqlite.DatabaseSync(this.master);
      try {
        db.exec("PRAGMA busy_timeout = 2000");
        const del = db.prepare(
          `DELETE FROM main.cookies
           WHERE host_key = :host
             AND name = :name
             AND path = :path
             AND top_frame_site_key = :site
             AND (:ancestor IS NULL OR has_cross_site_ancestor = :ancestor)
             AND (:scheme IS NULL OR source_scheme = :scheme)
             AND (:port IS NULL OR source_port = :port)`,
        );
        db.exec("BEGIN");
        try {
          for (const cookie of cookies) {
            const { site, ancestor } = partitionFields(cookie);
            const scheme =
              typeof cookie.sourceScheme === "string"
                ? (SCHEME_TO_CODE[cookie.sourceScheme] ?? null)
                : null;
            const port = typeof cookie.sourcePort === "number" ? cookie.sourcePort : null;
            del.run({
              host: String(cookie.domain ?? ""),
              name: String(cookie.name ?? ""),
              path: typeof cookie.path === "string" ? cookie.path : "/",
              site,
              ancestor,
              scheme,
              port,
            });
          }
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      } finally {
        db.close();
      }
    });
  }

  private save(profileDir: string, healCorruptMaster: boolean) {
    const profileFile = NodePath.join(profileDir, "Default", COOKIES);
    const snapshotFile = NodePath.join(profileDir, SNAPSHOT);
    const result = mergeCookies(this.master, profileFile, snapshotFile, healCorruptMaster);
    if (result === "older") {
      this.log?.warn("Agent 电脑 cookies not shared: this profile is from an older Chrome", {
        profileDir,
      });
    } else if (result === "merged" || result === "replaced") {
      copyCookies(profileFile, snapshotFile);
    }
  }

  private guard(step: string, run: () => void) {
    try {
      run();
    } catch (error) {
      // A desktop still starts with its own cookies.
      this.log?.warn(`Agent 电脑 shared login ${step} failed`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

export interface CookieIo {
  read(endpoint: string): Promise<Cookie[]>;
  write(endpoint: string, cookies: Cookie[]): Promise<void>;
}

function cookieSignature(cookie: Cookie): string {
  const expires =
    cookie.session === true || typeof cookie.expires !== "number" || cookie.expires <= 0
      ? -1
      : Math.round(cookie.expires);
  return JSON.stringify([
    cookie.value,
    expires,
    cookie.httpOnly === true,
    cookie.secure === true,
    cookie.sameSite ?? null,
  ]);
}

function expiresAt(cookie: Cookie): number {
  return cookie.session === true || typeof cookie.expires !== "number" || cookie.expires <= 0
    ? Number.POSITIVE_INFINITY
    : cookie.expires;
}

function expired(cookie: Cookie, nowSeconds: number) {
  return (
    cookie.session !== true &&
    typeof cookie.expires === "number" &&
    cookie.expires > 0 &&
    cookie.expires <= nowSeconds
  );
}

/** A CDP CookieParam for this cookie; `remove` sets an expiry in the past. */
export function cookieParam(cookie: Cookie, remove = false): Cookie {
  const domain = String(cookie.domain ?? "");
  const path = typeof cookie.path === "string" ? cookie.path : "/";
  const secure = cookie.secure === true;
  const param: Cookie = {
    name: cookie.name,
    value: remove ? "" : cookie.value,
    path,
    secure,
    httpOnly: cookie.httpOnly === true,
    // A domain without a leading dot is a host-only cookie: a `domain` field would widen it.
    ...(domain.startsWith(".")
      ? { domain }
      : { url: `${secure ? "https" : "http"}://${domain}${path}` }),
  };
  if (cookie.sameSite !== undefined) param.sameSite = cookie.sameSite;
  if (cookie.priority !== undefined) param.priority = cookie.priority;
  if (cookie.partitionKey !== undefined) param.partitionKey = cookie.partitionKey;
  if (typeof cookie.sourceScheme === "string") param.sourceScheme = cookie.sourceScheme;
  if (typeof cookie.sourcePort === "number") param.sourcePort = cookie.sourcePort;
  if (remove) param.expires = 1;
  else if (cookie.session !== true && typeof cookie.expires === "number" && cookie.expires > 0) {
    param.expires = cookie.expires;
  }
  return param;
}

/**
 * Passes cookie changes between running desktops. Each tick reads every desktop's cookies, folds
 * what changed since the last tick into one jar, and writes the jar's differences back to each.
 */
export class SharedCookieSync {
  private readonly jar = new Map<string, Cookie>();
  /** Cookies removed in one desktop, so a desktop seeded with them doesn't bring them back. */
  private readonly removed = new Map<string, string>();
  /** Per desktop: the Chrome it last read (a restarted Chrome has a new endpoint) and its cookies. */
  private readonly known = new Map<string, { endpoint: string; cookies: Map<string, Cookie> }>();
  /** endpoint, key and signature Chrome didn't take as written: not offered again to that browser. */
  private readonly refused = new Set<string>();

  private readonly io: CookieIo;
  private readonly now: () => number;
  private readonly onRemove: ((cookies: Cookie[]) => void) | undefined;

  constructor(io: CookieIo, now: () => number = Date.now, onRemove?: (cookies: Cookie[]) => void) {
    this.io = io;
    this.now = now;
    this.onRemove = onRemove;
  }

  hasLiveState(): boolean {
    return this.jar.size > 0 || this.removed.size > 0 || this.known.size > 0;
  }

  /** Reconciles persistent cookies deleted right before a browser closed cleanly on its own. */
  noteCleanExit(id: string, survivingKeys: ReadonlySet<string> | undefined): boolean {
    const entry = this.known.get(id);
    if (!entry) return false;
    this.known.delete(id);
    this.pruneRefusedForEndpoint(entry.endpoint);
    if (!survivingKeys) return false;
    const deleted: Cookie[] = [];
    for (const [key, prev] of entry.cookies) {
      if (prev.session === true || survivingKeys.has(key)) continue;
      this.jar.delete(key);
      this.removed.set(key, cookieSignature(prev));
      deleted.push(prev);
    }
    if (deleted.length > 0) this.onRemove?.(deleted);
    return deleted.length > 0;
  }

  async tick(desktops: readonly { id: string; endpoint: string }[]): Promise<void> {
    const activeEndpoints = new Set(desktops.map((desktop) => desktop.endpoint));
    for (const [id, { endpoint }] of this.known) {
      if (!desktops.some((desktop) => desktop.id === id && desktop.endpoint === endpoint)) {
        this.known.delete(id);
      }
    }
    for (const item of this.refused) {
      const endpoint = item.slice(0, item.indexOf("\0"));
      if (!activeEndpoints.has(endpoint)) this.refused.delete(item);
    }
    if (desktops.length === 0) {
      this.jar.clear();
      this.removed.clear();
      this.refused.clear();
      return;
    }
    const reads = await Promise.all(
      desktops.map(async (desktop) => {
        try {
          const cookies = new Map<string, Cookie>();
          for (const cookie of await this.io.read(desktop.endpoint)) {
            cookies.set(cookieKey(cookie), cookie);
          }
          return { ...desktop, cookies };
        } catch {
          return undefined;
        }
      }),
    );
    const current = reads.filter((read) => read !== undefined);
    // Desktops seen before go first: their changes are newer than a freshly seeded profile.
    current.sort((a, b) => Number(this.known.has(b.id)) - Number(this.known.has(a.id)));
    /** Keys first taken this tick from a desktop not seen before. */
    const unseen = new Set<string>();
    const deleted: Cookie[] = [];
    for (const { id, cookies } of current) {
      const before = this.known.get(id)?.cookies;
      if (!before) {
        for (const [key, cookie] of cookies) {
          if (this.removed.get(key) === cookieSignature(cookie)) continue;
          const held = this.jar.get(key);
          // Two new desktops disagree: the later expiry is usually the fresher login.
          if (!held || (unseen.has(key) && expiresAt(cookie) > expiresAt(held))) {
            this.jar.set(key, cookie);
            unseen.add(key);
          }
        }
        continue;
      }
      for (const [key, cookie] of cookies) {
        const prev = before.get(key);
        if (!prev || cookieSignature(prev) !== cookieSignature(cookie)) {
          this.jar.set(key, cookie);
          this.removed.delete(key);
        }
      }
      for (const [key, prev] of before) {
        if (cookies.has(key)) continue;
        this.jar.delete(key);
        this.removed.set(key, cookieSignature(prev));
        deleted.push(prev);
      }
    }
    if (deleted.length > 0) this.onRemove?.(deleted);
    const nowSeconds = this.now() / 1000;
    for (const [key, cookie] of this.jar) {
      if (expired(cookie, nowSeconds)) this.jar.delete(key);
    }
    await Promise.all(current.map((desktop) => this.push(desktop)));
  }

  private pruneRefusedForEndpoint(endpoint: string) {
    const prefix = `${endpoint}\0`;
    for (const item of this.refused) {
      if (item.startsWith(prefix)) this.refused.delete(item);
    }
  }

  private async push({
    id,
    endpoint,
    cookies,
  }: {
    id: string;
    endpoint: string;
    cookies: Map<string, Cookie>;
  }) {
    const read = async () =>
      new Map((await this.io.read(endpoint)).map((cookie) => [cookieKey(cookie), cookie] as const));
    // What this tick read, then the writes Chrome took. A cookie the page sets meanwhile keeps its
    // old value here, so the next tick sees it as a change.
    const next = new Map(cookies);
    const sigOf = (cookie: Cookie | undefined) => (cookie ? cookieSignature(cookie) : undefined);
    /** Key, CookieParam, expected signature afterwards ("" = removed), and written value. */
    let writes: {
      key: string;
      param: Cookie;
      signature: string;
      value: unknown;
    }[] = [];
    for (const [key, cookie] of this.jar) {
      const signature = cookieSignature(cookie);
      if (
        sigOf(next.get(key)) === signature ||
        this.refused.has(`${endpoint}\0${key}\0${signature}`)
      ) {
        continue;
      }
      writes.push({ key, param: cookieParam(cookie), signature, value: cookie.value });
    }
    for (const [key, cookie] of cookies) {
      if (this.jar.has(key) || this.refused.has(`${endpoint}\0${key}\0`)) continue;
      writes.push({ key, param: cookieParam(cookie, true), signature: "", value: undefined });
    }
    if (writes.length > 0) {
      try {
        // Leave a cookie the page changed since this tick's read to the next tick.
        const latest = await read();
        writes = writes.filter(({ key }) => sigOf(latest.get(key)) === sigOf(next.get(key)));
      } catch {
        this.known.delete(id);
        return;
      }
    }
    if (writes.length > 0) {
      const rejected = new Set<string>();
      try {
        await this.io.write(
          endpoint,
          writes.map(({ param }) => param),
        );
      } catch {
        // One cookie Chrome refuses fails the batch; the rest still go in one by one.
        for (const write of writes) {
          await this.io.write(endpoint, [write.param]).catch(() => {
            rejected.add(write.key);
          });
        }
      }
      let after: Map<string, Cookie>;
      try {
        after = await read();
      } catch {
        this.known.delete(id);
        return;
      }
      for (const { key, signature, value } of writes) {
        if (rejected.has(key)) {
          this.refused.add(`${endpoint}\0${key}\0${signature}`);
          continue;
        }
        const got = after.get(key);
        const gotSig = sigOf(got) ?? "";
        if (gotSig === signature) {
          if (got === undefined) next.delete(key);
          else next.set(key, got);
          continue;
        }
        const previousValue = cookies.get(key)?.value;
        const pageChangedMeanwhile =
          got !== undefined && got.value !== value && got.value !== previousValue;
        if (!pageChangedMeanwhile) {
          if (got === undefined) next.delete(key);
          else next.set(key, got);
          this.refused.add(`${endpoint}\0${key}\0${signature}`);
        }
      }
    }
    this.known.set(id, { endpoint, cookies: next });
  }
}
