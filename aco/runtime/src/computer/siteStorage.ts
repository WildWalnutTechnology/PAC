// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Bounded loopback CDP exchanges and one private state file, outside the Effect runtime.
/**
 * Logins that sites keep outside cookies: tokens in Local Storage and Firebase's sign-in record in
 * IndexedDB (sharedLogin.ts does the cookies). Only entries that look like a login travel. Other
 * IndexedDB data can hold keys tied to one browser, where a copy would break both sides.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { PacLogger } from "../module.ts";
import { isRecord } from "../util.ts";

/** `ls:<key>` is a Local Storage item, `fb:<key>` a Firebase sign-in record (as JSON). */
export type SiteEntries = Record<string, string>;

export interface SiteWrite {
  origin: string;
  set: SiteEntries;
  remove: string[];
  /** Nobody has looked at this site here yet: write only if it holds no login, else report it. */
  unseen?: boolean;
}

/** A desktop and its Chrome. A Bot's logins give way to the person's. */
export interface SiteDesktop {
  id: string;
  endpoint: string;
  bot?: boolean;
}

export interface SiteStorageIo {
  /** Login entries of every site open in a tab, by origin. */
  read(endpoint: string): Promise<Map<string, SiteEntries>>;
  /** Applies the writes. Returns per origin what an unseen site already held, else nothing in it. */
  write(endpoint: string, writes: readonly SiteWrite[]): Promise<Map<string, SiteEntries>>;
}

const MAX_ORIGINS = 200;
/** A site with more login data than this is left alone: half a copy would read as a sign-out. */
const MAX_ORIGIN_BYTES = 256 * 1024;
/** A site open this long with a copied login has accepted it. */
const ACCEPTED_MS = 60_000;
/** Refreshed values reach a desktop where the site is closed at most this often. */
const QUIET_WRITE_MS = 60_000;

/** An https site on the public web. PAC's own apps and local servers keep their state per desktop. */
export function sharesSiteStorage(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  const host = url.hostname;
  return (
    url.protocol === "https:" &&
    host.includes(".") &&
    !host.endsWith(".localhost") &&
    !host.startsWith("[") &&
    !/^\d+(\.\d+){3}$/.test(host)
  );
}

const signature = (value: string) =>
  NodeCrypto.createHash("sha256").update(value).digest("base64url").slice(0, 22);

interface DesktopSite {
  /** What this desktop last held, by entry. */
  known: Record<string, string>;
  /** Entries copied here that the site has not yet kept for ACCEPTED_MS while open. */
  trial?: { keys: string[]; openedAt?: number };
  /** Its first login here was another one; the shared login still has to replace it. */
  joining?: true;
  /** Entries the shared login put here, whatever their value is by now: they go when it leaves. */
  given?: string[];
  /** The shared login came from this desktop. */
  own?: true;
  /** The login the shared one replaced here, put back when the desktop leaves. */
  before?: SiteEntries;
  /** The site threw a copied login away. This desktop keeps its own from then on. */
  refused?: true;
  writtenAt?: number;
}

interface SharedSite {
  entries: SiteEntries;
  /** Signed out: the last value of each entry that went. */
  removed: Record<string, string>;
  usedAt: number;
  /** Only a Bot has signed in to this site. */
  bot?: true;
}

interface State {
  sites: Record<string, SharedSite>;
  desktops: Record<string, Record<string, DesktopSite>>;
}

/** Folds what changed in each desktop since its last read into one copy, then writes it back out. */
export class SharedSiteStorage {
  private readonly file: string;
  private readonly io: SiteStorageIo;
  private readonly log: PacLogger | undefined;
  private readonly now: () => number;
  private state: State | undefined;
  private saved = "";
  /** Sites that could not be read or written, by desktop and origin, left alone for a while. */
  private readonly retryAt = new Map<string, number>();

  constructor(dir: string, io: SiteStorageIo, log?: PacLogger, now: () => number = Date.now) {
    this.file = NodePath.join(dir, "Site Storage.json");
    this.io = io;
    this.log = log;
    this.now = now;
  }

  /** Drops the record of a desktop that was deleted. */
  forget(desktopId: string) {
    const state = this.load();
    if (!state.desktops[desktopId]) return;
    delete state.desktops[desktopId];
    this.save();
  }

  /** A desktop goes back to its own logins: the ones it was given are taken out of its Chrome. */
  async leave({ id, endpoint }: SiteDesktop): Promise<void> {
    const state = this.load();
    const held = state.desktops[id];
    if (!held) return;
    const writes: SiteWrite[] = [];
    for (const [origin, site] of Object.entries(held)) {
      if (site.own) continue;
      const shared = state.sites[origin]?.entries ?? {};
      // The person's login may have been renewed or ended since this desktop last ran.
      const remove = [
        ...new Set([
          ...(site.given ?? []),
          ...Object.keys(site.known).filter(
            (key) => shared[key] !== undefined && site.known[key] === signature(shared[key]),
          ),
        ]),
      ];
      const set = site.before ?? {};
      if (remove.length > 0 || Object.keys(set).length > 0)
        writes.push({ origin, set, remove: remove.filter((key) => set[key] === undefined) });
    }
    const taken =
      writes.length > 0 ? await this.io.write(endpoint, writes) : new Map<string, SiteEntries>();
    // A site that could not be cleared stays on the list for the next start.
    const left = writes.filter(({ origin }) => !taken.has(origin));
    if (left.length === 0) delete state.desktops[id];
    else {
      state.desktops[id] = Object.fromEntries(
        left.flatMap(({ origin }) => (held[origin] ? [[origin, held[origin]]] : [])),
      );
    }
    this.save();
  }

  async tick(desktops: readonly SiteDesktop[]): Promise<void> {
    const state = this.load();
    const open = new Map<string, Map<string, SiteEntries>>();
    await Promise.all(
      desktops.map(async ({ id, endpoint }) => {
        const sites = await this.io.read(endpoint).catch(() => undefined);
        if (sites) open.set(id, sites);
      }),
    );
    for (const { id, bot = false } of desktops) {
      const held = (state.desktops[id] ??= {});
      for (const [origin, entries] of open.get(id) ?? []) {
        if (sharesSiteStorage(origin)) this.take(state, held, origin, entries, bot);
      }
    }
    this.prune(state);
    await Promise.all(
      desktops.map(async (desktop) => {
        const sites = open.get(desktop.id);
        if (sites) await this.give(state, desktop, sites);
      }),
    );
    this.save();
  }

  /** One desktop's open site, compared with what it held at the last read. */
  private take(
    state: State,
    held: Record<string, DesktopSite>,
    origin: string,
    entries: SiteEntries,
    bot: boolean,
  ) {
    const now = this.now();
    const site = held[origin];
    if (site?.refused) {
      // What the site has renewed or replaced since is this desktop's own.
      const given = site.given?.filter(
        (key) => entries[key] !== undefined && signature(entries[key]) === site.known[key],
      );
      if (given && given.length > 0) site.given = given;
      else delete site.given;
      return;
    }
    if (!site) {
      this.join(state, held, origin, entries, bot);
      return;
    }
    const { trial } = site;
    if (trial) {
      const lost = (key: string) => {
        const value = entries[key];
        return (
          value === undefined || value.length * 2 < (state.sites[origin]?.entries[key] ?? "").length
        );
      };
      if (trial.keys.some(lost)) {
        // A site that drops a copied login has rejected it. That is not a sign-out elsewhere.
        this.log?.info("Agent 电脑 site kept its own login", { origin });
        const given = (site.given ?? []).filter(
          (key) => entries[key] !== undefined && signature(entries[key]) === site.known[key],
        );
        held[origin] = {
          known: signatures(entries),
          refused: true,
          ...(given.length > 0 ? { given } : {}),
        };
        return;
      }
      trial.openedAt ??= now;
      if (now - trial.openedAt >= ACCEPTED_MS) delete site.trial;
    }
    let shared = (state.sites[origin] ??= { entries: {}, removed: {}, usedAt: now });
    const hasNew = Object.entries(entries).some(
      ([key, value]) => site.known[key] !== signature(value),
    );
    const tookOver = Boolean(shared.bot && !bot && hasNew);
    if (tookOver) {
      // So far only a Bot was signed in. The person's own login takes its place.
      for (const desktop of Object.values(state.desktops)) {
        const other = desktop[origin];
        if (!other?.own) continue;
        delete other.own;
        other.before ??= { ...shared.entries };
      }
      const removed = { ...shared.removed, ...signatures(shared.entries) };
      shared = state.sites[origin] = { entries: {}, removed, usedAt: now };
    }
    shared.usedAt = now;
    const wasEmpty = Object.keys(shared.entries).length === 0;
    const given = site.own ? undefined : new Set(site.given ?? []);
    for (const [key, value] of Object.entries(entries)) {
      const sig = signature(value);
      if (!tookOver && site.known[key] === sig) continue;
      site.known[key] = sig;
      shared.entries[key] = value;
      delete shared.removed[key];
      if (!bot) delete shared.bot;
      if (!wasEmpty && given) given.add(key);
    }
    let ended = false;
    for (const [key, sig] of Object.entries(site.known)) {
      if (entries[key] !== undefined) continue;
      delete site.known[key];
      delete shared.entries[key];
      shared.removed[key] = sig;
      given?.delete(key);
      ended = true;
    }
    if (wasEmpty && Object.keys(shared.entries).length > 0) {
      site.own = true;
      delete site.given;
      delete site.before;
      if (bot) shared.bot = true;
      for (const desktop of Object.values(state.desktops)) {
        if (desktop !== held) delete desktop[origin]?.own;
      }
    } else if (given) {
      if (given.size > 0) site.given = [...given];
      else delete site.given;
    }
    if (!ended || Object.keys(shared.entries).length > 0) return;
    // The login that came from any desktop is over; the next one belongs to whoever signs in.
    delete shared.bot;
    for (const desktop of Object.values(state.desktops)) {
      delete desktop[origin]?.own;
    }
  }

  /** First sight of a site on a desktop: the shared login wins, unless nobody is signed in. */
  private join(
    state: State,
    held: Record<string, DesktopSite>,
    origin: string,
    entries: SiteEntries,
    bot: boolean,
  ) {
    const signedIn = Object.keys(entries).length > 0;
    let shared = state.sites[origin];
    if (!shared && !signedIn) return;
    if (shared?.bot && !bot && signedIn) {
      // So far only a Bot was signed in. The person's own login takes its place.
      for (const desktop of Object.values(state.desktops)) {
        const site = desktop[origin];
        if (!site?.own) continue;
        delete site.own;
        site.before = shared.entries;
      }
      const removed = { ...shared.removed, ...signatures(shared.entries) };
      shared = state.sites[origin] = { entries: {}, removed, usedAt: this.now() };
    }
    shared ??= state.sites[origin] = { entries: {}, removed: {}, usedAt: this.now() };
    const known = signatures(entries);
    const adopt = Object.keys(shared.entries).length === 0;
    for (const [key, value] of Object.entries(entries)) {
      // The very login that was signed out elsewhere goes; any other one is the person's.
      if (shared.entries[key] !== undefined || shared.removed[key] === known[key]) continue;
      delete shared.removed[key];
      if (adopt) shared.entries[key] = value;
    }
    const own = adopt && Object.keys(shared.entries).length > 0;
    if (own && bot) shared.bot = true;
    const joining = Object.entries(shared.entries).some(
      ([key, value]) => known[key] !== undefined && known[key] !== signature(value),
    );
    held[origin] = {
      known,
      ...(own ? { own } : {}),
      ...(joining ? { joining, before: entries } : {}),
    };
  }

  private async give(
    state: State,
    { id, endpoint, bot = false }: SiteDesktop,
    open: ReadonlyMap<string, SiteEntries>,
  ) {
    const held = (state.desktops[id] ??= {});
    const now = this.now();
    const writes: SiteWrite[] = [];
    for (const [origin, shared] of Object.entries(state.sites)) {
      const site = held[origin];
      if (site?.refused) continue;
      const known = site?.known ?? {};
      const set: SiteEntries = {};
      for (const [key, value] of Object.entries(shared.entries)) {
        if (known[key] !== signature(value)) set[key] = value;
      }
      const remove = Object.keys(known).filter(
        (key) => shared.entries[key] === undefined && shared.removed[key] !== undefined,
      );
      if (Object.keys(set).length === 0 && remove.length === 0) continue;
      const refreshOnly = remove.length === 0 && Object.keys(set).every((key) => known[key]);
      if (refreshOnly && !open.has(origin) && now - (site?.writtenAt ?? 0) < QUIET_WRITE_MS)
        continue;
      if (now < (this.retryAt.get(`${id} ${origin}`) ?? 0)) continue;
      writes.push({ origin, set, remove, ...(site ? {} : { unseen: true }) });
    }
    if (writes.length === 0) return;
    const taken = await this.io.write(endpoint, writes).catch(() => new Map<string, SiteEntries>());
    for (const { origin, set, remove } of writes) {
      const found = taken.get(origin);
      if (!found) {
        this.retryAt.set(`${id} ${origin}`, now + QUIET_WRITE_MS);
        continue;
      }
      this.retryAt.delete(`${id} ${origin}`);
      if (Object.keys(found).length > 0) {
        // Not written: the next pass gives it the shared login, or shares this one.
        this.join(state, held, origin, found, bot);
        continue;
      }
      const site = (held[origin] ??= { known: {} });
      const wasSiteEmpty = Object.keys(site.known).length === 0;
      const added = Object.keys(set).filter((key) => site.joining || site.known[key] === undefined);
      if (wasSiteEmpty && Object.keys(set).length > 0) delete site.own;
      delete site.joining;
      Object.assign(site.known, signatures(set));
      for (const key of remove) delete site.known[key];
      const given = new Set([...(site.given ?? []), ...Object.keys(set)]);
      for (const key of remove) given.delete(key);
      if (given.size > 0) site.given = [...given];
      else delete site.given;
      site.writtenAt = now;
      if (added.length > 0) {
        site.trial = { keys: [...new Set([...(site.trial?.keys ?? []), ...added])] };
      }
      if (site.trial) {
        site.trial.keys = site.trial.keys.filter((key) => !remove.includes(key));
        if (site.trial.keys.length === 0) delete site.trial;
      }
    }
  }

  private prune(state: State) {
    const origins = Object.entries(state.sites);
    if (origins.length <= MAX_ORIGINS) return;
    origins.sort(([, a], [, b]) => b.usedAt - a.usedAt);
    for (const [origin] of origins.slice(MAX_ORIGINS)) {
      delete state.sites[origin];
      for (const held of Object.values(state.desktops)) delete held[origin];
    }
  }

  private load(): State {
    if (this.state) return this.state;
    this.state = { sites: {}, desktops: {} };
    try {
      const raw: unknown = JSON.parse(NodeFS.readFileSync(this.file, "utf8"));
      if (isRecord(raw) && isRecord(raw.sites) && isRecord(raw.desktops)) {
        this.state = raw as unknown as State;
      }
    } catch {
      // Nothing shared yet, or an unreadable copy: the open sites fill it again.
    }
    return this.state;
  }

  private save() {
    const text = JSON.stringify(this.load());
    if (text === this.saved) return;
    const staged = `${this.file}.pac-new-${process.pid}`;
    try {
      NodeFS.mkdirSync(NodePath.dirname(this.file), { recursive: true, mode: 0o700 });
      NodeFS.writeFileSync(staged, text, { mode: 0o600 });
      NodeFS.renameSync(staged, this.file);
      this.saved = text;
    } catch (error) {
      NodeFS.rmSync(staged, { force: true });
      this.log?.warn("Agent 电脑 site logins not saved", { error: String(error) });
    }
  }
}

function signatures(entries: SiteEntries): Record<string, string> {
  return Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, signature(value)]));
}

const LOGIN_KEY =
  "/auth|token|jwt|session|login|logged|credential|oidc|oauth|msal|cognito|passport|current_?user|user_?info|account|firebase:|supabase|(^|[^a-z])(sid|uid|sb)([^a-z]|$)/i";
const LOGIN_VALUE =
  '/"(access|refresh|id|auth|session|bearer)?[_-]?token\\\\*"\\s*:\\s*\\\\*"|\\beyJ[\\w-]{10,}\\.[\\w-]{10,}\\.|xox[a-z]-/i';
const NOISE_KEY =
  "/last[_-]?(active|seen|visit|refresh)|timestamp|heartbeat|analytics|telemetry|amplitude|mixpanel|optimizely|sentry|datadog|^_g|^_dd/i";

const FIREBASE = `
  const firebase = async (mode, create, run) => {
    const name = "firebaseLocalStorageDb";
    if (!create && !(await indexedDB.databases()).some((db) => db.name === name)) return;
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("firebaseLocalStorage", { keyPath: "fbase_key" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = request.onblocked = () => reject(request.error);
    });
    try {
      if (!db.objectStoreNames.contains("firebaseLocalStorage")) return;
      const transaction = db.transaction("firebaseLocalStorage", mode);
      const result = run(transaction.objectStore("firebaseLocalStorage"));
      await new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = transaction.onabort = () => reject(transaction.error);
      });
      return result;
    } finally {
      db.close();
    }
  };`;

const COLLECT = `
  const entries = {};
  let size = 0;
  let unread = false;
  const add = (key, value) => {
    size += key.length + value.length;
    if (size <= ${MAX_ORIGIN_BYTES}) entries[key] = value;
  };
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    const value = localStorage.getItem(key);
    if (value !== null && !${NOISE_KEY}.test(key) && (${LOGIN_KEY}.test(key) || ${LOGIN_VALUE}.test(value)))
      add("ls:" + key, value);
  }
  const records = await firebase("readonly", false, (store) => store.getAll()).catch(() => {
    unread = true;
  });
  for (const record of records?.result ?? [])
    if (typeof record?.fbase_key === "string") add("fb:" + record.fbase_key, JSON.stringify(record));`;

const READ = `(async () => {
  ${FIREBASE}
  ${COLLECT}
  return JSON.stringify({ origin: location.origin, entries, complete: !unread && size <= ${MAX_ORIGIN_BYTES} });
})()`;

/**
 * Returns what an unseen site held as JSON ("{}" once written), or nothing on another site or
 * where its logins could not all be read.
 */
const writeExpression = ({ origin, set, remove, unseen }: SiteWrite) => `(async () => {
  if (location.origin !== ${JSON.stringify(origin)}) return;
  ${FIREBASE}
  if (${unseen === true}) {
    ${COLLECT}
    if (unread || size > ${MAX_ORIGIN_BYTES}) return;
    if (size > 0) return JSON.stringify(entries);
  }
  const set = ${JSON.stringify(set)}, remove = ${JSON.stringify(remove)};
  const records = Object.entries(set).filter(([key]) => key.startsWith("fb:"));
  const gone = remove.filter((key) => key.startsWith("fb:"));
  if (records.length + gone.length > 0)
    await firebase("readwrite", records.length > 0, (store) => {
      for (const [, value] of records) store.put(JSON.parse(value));
      for (const key of gone) store.delete(key.slice(3));
    });
  for (const [key, value] of Object.entries(set))
    if (key.startsWith("ls:")) localStorage.setItem(key.slice(3), value);
  for (const key of remove) if (key.startsWith("ls:")) localStorage.removeItem(key.slice(3));
  return "{}";
})()`;

function noteWritten(taken: Map<string, SiteEntries>, origin: string, answer: unknown) {
  if (typeof answer !== "string") return;
  const found: unknown = JSON.parse(answer);
  if (isRecord(found)) taken.set(origin, found as SiteEntries);
}

type Reply = Record<string, unknown>;

/** A short CDP exchange with events. Every pending command fails when the deadline passes. */
class CdpExchange {
  private readonly socket: WebSocket;
  private readonly pending = new Map<
    number,
    { resolve(reply: Reply): void; reject(error: Error): void }
  >();
  private nextId = 0;
  private failure: Error | undefined;
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly opened = Promise.withResolvers<void>();
  onEvent: ((method: string, params: Reply, sessionId: string | undefined) => void) | undefined;

  constructor(endpoint: string, timeoutMs: number) {
    this.socket = new WebSocket(endpoint);
    this.timer = setTimeout(() => this.fail(new Error("Chrome did not answer.")), timeoutMs);
    this.opened.promise.catch(() => undefined);
    this.socket.onopen = () => this.opened.resolve();
    this.socket.onerror = this.socket.onclose = () => this.fail(new Error("Chrome went away."));
    this.socket.onmessage = (event) => {
      let message: unknown;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!isRecord(message)) return;
      if (typeof message.id !== "number") {
        if (typeof message.method === "string")
          this.onEvent?.(
            message.method,
            isRecord(message.params) ? message.params : {},
            typeof message.sessionId === "string" ? message.sessionId : undefined,
          );
        return;
      }
      const waiter = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (isRecord(message.result)) waiter?.resolve(message.result);
      else waiter?.reject(new Error("Chrome refused a command."));
    };
  }

  private fail(error: Error) {
    this.failure ??= error;
    this.opened.reject(error);
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }

  async send(method: string, params: Reply = {}, sessionId?: string): Promise<Reply> {
    await this.opened.promise;
    if (this.failure) throw this.failure;
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  async attach(targetId: string): Promise<string> {
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    if (typeof sessionId !== "string") throw new Error("Chrome did not attach.");
    return sessionId;
  }

  /** Runs in an isolated world, where the page cannot replace the functions we call. */
  async evaluate(sessionId: string, expression: string): Promise<unknown> {
    const { frameTree } = await this.send("Page.getFrameTree", {}, sessionId);
    const frame = isRecord(frameTree) && isRecord(frameTree.frame) ? frameTree.frame : {};
    const { executionContextId } = await this.send(
      "Page.createIsolatedWorld",
      { frameId: frame.id, worldName: "pac-shared-login" },
      sessionId,
    );
    const { result, exceptionDetails } = await this.send(
      "Runtime.evaluate",
      { contextId: executionContextId, expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (exceptionDetails || !isRecord(result)) throw new Error("The page did not answer.");
    return result.value;
  }

  close() {
    clearTimeout(this.timer);
    this.fail(new Error("closed"));
    this.socket.close();
  }
}

async function withCdp<T>(
  endpoint: string,
  timeoutMs: number,
  run: (cdp: CdpExchange) => Promise<T>,
): Promise<T> {
  const cdp = new CdpExchange(endpoint, timeoutMs);
  try {
    return await run(cdp);
  } finally {
    cdp.close();
  }
}

/** One tab per site that shares its storage. */
async function openSites(endpoint: string): Promise<Map<string, string>> {
  return withCdp(endpoint, 3000, async (cdp) => {
    const { targetInfos } = await cdp.send("Target.getTargets");
    const sites = new Map<string, string>();
    for (const info of Array.isArray(targetInfos) ? targetInfos.filter(isRecord) : []) {
      if (info.type !== "page" || typeof info.url !== "string") continue;
      if (typeof info.targetId !== "string" || !URL.canParse(info.url)) continue;
      const { origin } = new URL(info.url);
      if (sharesSiteStorage(origin) && !sites.has(origin)) sites.set(origin, info.targetId);
    }
    return sites;
  });
}

const PAGE_MS = 1500;
const UNRESPONSIVE_MS = 60_000;
const EMPTY_PAGE = Buffer.from("<!doctype html><title></title>").toString("base64");

/** Reads and writes site storage through the supervised Chrome's debugging endpoint. */
export function chromeSiteStorage(now: () => number = Date.now): SiteStorageIo {
  /** Tabs that did not answer (suspended, or busy), left alone for a while. */
  const unresponsive = new Map<string, number>();
  const usable = (targetId: string) => {
    const until = unresponsive.get(targetId);
    if (until !== undefined && until <= now()) unresponsive.delete(targetId);
    return !unresponsive.has(targetId);
  };
  const inTab = (endpoint: string, targetId: string, expression: string) =>
    withCdp(endpoint, PAGE_MS, async (cdp) =>
      cdp.evaluate(await cdp.attach(targetId), expression),
    ).catch(() => {
      unresponsive.set(targetId, now() + UNRESPONSIVE_MS);
      return undefined;
    });

  /** A hidden page at each site, answered here: nothing is requested from the site itself. */
  const inHiddenPage = (
    endpoint: string,
    writes: readonly SiteWrite[],
    taken: Map<string, SiteEntries>,
  ) =>
    withCdp(endpoint, 5000 + writes.length * 1000, async (cdp) => {
      const { targetId } = await cdp.send("Target.createTarget", {
        url: "about:blank",
        hidden: true,
        background: true,
      });
      if (typeof targetId !== "string") return;
      try {
        const sessionId = await cdp.attach(targetId);
        cdp.onEvent = (method, params, from) => {
          if (method !== "Fetch.requestPaused" || from !== sessionId) return;
          // Chrome leaves a 404 out of the browsing history.
          void cdp
            .send(
              "Fetch.fulfillRequest",
              {
                requestId: params.requestId,
                responseCode: 404,
                responseHeaders: [{ name: "content-type", value: "text/html" }],
                body: EMPTY_PAGE,
              },
              sessionId,
            )
            .catch(() => undefined);
        };
        await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] }, sessionId);
        // A site's service worker would answer before the interception above.
        await cdp.send("Network.setBypassServiceWorker", { bypass: true }, sessionId);
        for (const write of writes) {
          await cdp.send("Page.navigate", { url: `${write.origin}/` }, sessionId);
          const answer = await cdp
            .evaluate(sessionId, writeExpression(write))
            .catch(() => undefined);
          noteWritten(taken, write.origin, answer);
        }
      } finally {
        await cdp.send("Target.closeTarget", { targetId }).catch(() => undefined);
      }
    });

  return {
    async read(endpoint) {
      const found = new Map<string, SiteEntries>();
      const sites = [...(await openSites(endpoint))].filter(([, targetId]) => usable(targetId));
      await Promise.all(
        sites.map(async ([origin, targetId]) => {
          const text = await inTab(endpoint, targetId, READ);
          if (typeof text !== "string") return;
          const page: unknown = JSON.parse(text);
          // The tab may have moved on. A partial read would look like a sign-out.
          if (!isRecord(page) || page.origin !== origin || page.complete !== true) return;
          if (isRecord(page.entries)) found.set(origin, page.entries as SiteEntries);
        }),
      );
      return found;
    },
    async write(endpoint, writes) {
      const taken = new Map<string, SiteEntries>();
      const sites = await openSites(endpoint);
      const closed: SiteWrite[] = [];
      await Promise.all(
        writes.map(async (write) => {
          const targetId = sites.get(write.origin);
          if (!targetId) closed.push(write);
          else if (usable(targetId)) {
            const answer = await inTab(endpoint, targetId, writeExpression(write));
            noteWritten(taken, write.origin, answer);
          }
        }),
      );
      if (closed.length > 0) {
        await inHiddenPage(endpoint, closed, taken).catch(() => undefined);
      }
      return taken;
    },
  };
}
