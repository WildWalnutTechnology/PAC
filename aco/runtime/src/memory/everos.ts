/* oxlint-disable effecttsgo/node-builtin-import -- This host adapter owns the Python process, its pipes and signed credentials. */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

import type {
  MemoryKind,
  MemoryProfile,
  MemoryProfileEdit,
  MemoryQuota,
  MemoryRecord,
  MemorySearchMethod,
  PacUiLocale,
} from "@t3tools/pac-contracts";

import type { NativePersonal } from "./personal.ts";
import { inferenceEndpoint, type Endpoint } from "../ingress/inferenceEndpoint.ts";
import { isRecord, PacHttpError } from "../util.ts";

// Stripe Checkout runs on its own host or on PAC's custom domain set in the Stripe dashboard.
const STRIPE_CHECKOUT_ORIGINS = new Set([
  "https://checkout.stripe.com",
  "https://pay.pac.computer",
]);

// oxlint-disable-next-line effecttsgo/global-date -- The child process compares IPC deadlines with the host Unix clock.
const hostTimeMs = () => Date.now();

/** One message of a conversation, in the shape EverOS ingests. */
export interface EverOSMessage {
  sender_id: string;
  sender_name: string;
  role: "user" | "assistant" | "tool";
  /** Epoch milliseconds. Order and identity both come from it. */
  timestamp: number;
  content: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}
export interface EverOSLike extends Partial<NativePersonal> {
  /** Changes on erasure or opt-out so a pending recall cannot reintroduce stale context. */
  readonly recallEpoch?: symbol;
  /** Changes only when memories of the given scopes are forgotten, edited or cleared. */
  recallToken?(peers: readonly string[]): string;
  health(): Promise<{ healthy: boolean; version?: string }>;
  searchReady(): boolean;
  quota(): Promise<MemoryQuota>;
  checkout?(locale?: PacUiLocale): Promise<string>;
  add(
    input: {
      peer: string;
      session: string;
      messages: EverOSMessage[];
      final: boolean;
    },
    ownerThread?: string,
  ): Promise<void>;
  note(
    peer: string,
    content: string,
    senderName?: string,
    ownerThread?: string,
  ): Promise<MemoryRecord>;
  /** Cancel all queued automatic writes, or all writes from a thread that just opted out. */
  cancelWrites?(threadId?: string): void;
  cancelPersonal?(): void;
  recall(input: {
    peer: string;
    query: string;
    limit: number;
    method?: MemorySearchMethod;
    agent?: boolean;
    deadlineMs?: number;
    /** Cross-check ambiguous automatic matches within the remaining turn budget. */
    autoFloor?: number;
  }): Promise<MemoryRecord[]>;
  list(input: {
    peer: string;
    kind: MemoryKind;
    page?: number;
    pageSize?: number;
    session?: string;
  }): Promise<{ total: number; items: MemoryRecord[] }>;
  profile(peer: string): Promise<MemoryProfile | null>;
  setProfile(peer: string, edit: MemoryProfileEdit): Promise<MemoryProfile>;
  forgetEpisodes(peer: string, ids: string[]): Promise<number>;
  forgetSession(peer: string, session: string): Promise<number>;
  clear(peer: string | null): Promise<void>;
  repair(): Promise<number>;
  reflect(): Promise<string>;
  trimIdle?(): void;
  suspend?(): Promise<void>;
  close(): Promise<void>;
}

export class ProfileConflict extends PacHttpError {
  constructor() {
    super(409, "profile_changed", "画像已更新，请刷新后重新编辑。");
  }
}

export function everosSession(id: string) {
  return /^[a-zA-Z0-9_.@+-]{1,128}$/.test(id) && id !== "." && id !== ".."
    ? id
    : "thread_" + NodeCrypto.createHash("sha256").update(id).digest("hex");
}

function isScore(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function isMemoryRecord(value: unknown): value is MemoryRecord {
  return (
    isRecord(value) &&
    (value.kind === "episode" || value.kind === "agent_case" || value.kind === "agent_skill") &&
    typeof value.id === "string" &&
    !!value.id &&
    (value.session === null || typeof value.session === "string") &&
    (value.timestamp === null || typeof value.timestamp === "string") &&
    typeof value.subject === "string" &&
    typeof value.summary === "string" &&
    typeof value.text === "string" &&
    isScore(value.score) &&
    Array.isArray(value.facts) &&
    value.facts.every(
      (fact: unknown) => isRecord(fact) && typeof fact.text === "string" && isScore(fact.score),
    )
  );
}

function isProfile(value: unknown): value is MemoryProfile {
  const described = (item: unknown) => isRecord(item) && typeof item.description === "string";
  return (
    isRecord(value) &&
    typeof value.etag === "string" &&
    typeof value.timestamp === "number" &&
    (typeof value.primary_language === "string" || value.primary_language === null) &&
    typeof value.summary === "string" &&
    Array.isArray(value.explicit_info) &&
    value.explicit_info.every(described) &&
    Array.isArray(value.implicit_traits) &&
    value.implicit_traits.every(described) &&
    (value.pending === undefined ||
      (Array.isArray(value.pending) && value.pending.every(described))) &&
    Array.isArray(value.do_not_record) &&
    value.do_not_record.every((item: unknown) => isRecord(item) && typeof item.topic === "string")
  );
}

export function memoryEndpoint(env?: NodeJS.ProcessEnv): Endpoint | undefined {
  return inferenceEndpoint("memory", env);
}

export async function readMemoryQuota(
  endpoint: Endpoint | undefined,
  request = fetch,
): Promise<MemoryQuota> {
  if (!endpoint) return { state: "ineligible", limitUsd: 0, spentUsd: 0, remainingUsd: 0 };
  try {
    const response = await request(endpoint.base + "/quota", {
      headers: { Authorization: "Bearer " + endpoint.token },
      signal: AbortSignal.timeout(8000),
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) return { state: "unavailable" };
    const data: unknown = await response.json();
    if (!isRecord(data)) return { state: "unavailable" };
    const { state, limitUsd, spentUsd, remainingUsd } = data;
    if (
      (state === "active" || state === "ineligible" || state === "exhausted") &&
      typeof limitUsd === "number" &&
      typeof spentUsd === "number" &&
      typeof remainingUsd === "number" &&
      [limitUsd, spentUsd, remainingUsd].every((n) => Number.isFinite(n) && n >= 0) &&
      Math.abs(remainingUsd - Math.max(0, limitUsd - spentUsd)) < 1e-8 &&
      (state === "ineligible"
        ? limitUsd === 0 && spentUsd === 0
        : limitUsd > 0 && (state === "active") === remainingUsd > 0)
    ) {
      return { state, limitUsd, spentUsd, remainingUsd };
    }
  } catch {
    /* Keep transport errors and credentials private. */
  }
  return { state: "unavailable" };
}

type Process = NodeChildProcess.ChildProcessByStdio<
  import("node:stream").Writable,
  import("node:stream").Readable,
  null
>;
type Pending = {
  timer: ReturnType<typeof setTimeout>;
  resolve(value: unknown): void;
  reject(error: Error): void;
};
type PendingWrite = {
  peer: string;
  session: string | undefined;
  threadId: string | undefined;
  automatic: boolean;
};
const offline = () => new Error("EverOS is unavailable.");

/**
 * Nothing reached EverOS: the engine is off, missing or restarting, or the computer has no memory
 * credit. Work can wait for it without counting a failure.
 */
// oxlint-disable-next-line effecttsgo/extends-native-error -- Rejects plain Promises like offline(); callers tell it apart with instanceof.
export class MemoryUnavailable extends Error {
  constructor() {
    super("EverOS is unavailable.");
  }
}
const unavailable = () => new MemoryUnavailable();
export const isMemoryUnavailable = (error: unknown) =>
  error instanceof MemoryUnavailable ||
  (error instanceof Error && error.cause instanceof MemoryUnavailable);
// Reading, editing and deleting what is stored needs no model, so it works without credit.
const LOCAL = new Set(["forget", "forget_session", "clear", "profile", "profile_set", "list"]);
const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export class EverOSClient implements EverOSLike {
  private worker: Process | undefined;
  private ready: Promise<unknown> | undefined;
  private generation: string | undefined;
  private localOnly = false;
  private draining: Promise<void> | undefined;
  private retryAt = 0;
  private eligibility: { active: boolean; until: number } | undefined;
  private checking: Promise<MemoryQuota> | undefined;
  private seq = 0;
  private closed = false;
  private readonly pending = new Map<number, Pending>();
  private readonly writes = new Set<PendingWrite>();
  recallEpoch = Symbol();
  private recallGeneration = 0;
  private readonly peerGenerations = new Map<string, number>();
  private probing = false;

  private readonly options: {
    homeDir: string;
    dataDir: string;
    directory?: string;
    endpoint?: () => Endpoint | undefined;
    enabled?: () => boolean;
    request?: typeof fetch;
    /** Called when shared API credit becomes available again, such as after a top-up. */
    onActive?: () => void;
  };

  constructor(options: EverOSClient["options"]) {
    this.options = options;
  }

  private endpoint() {
    return (this.options.endpoint ?? memoryEndpoint)();
  }

  quota() {
    // Collapse concurrent cold-start requests, including a quota panel opening
    // during reindex. Only the control plane and LiteLLM authorize real spend.
    if (!this.checking) {
      this.checking = readMemoryQuota(this.endpoint(), this.options.request)
        .then((quota) => {
          const resumed = this.eligibility?.active === false && quota.state === "active";
          this.eligibility = {
            active: quota.state === "active",
            until: hostTimeMs() + (quota.state === "unavailable" ? 15_000 : 60_000),
          };
          if (resumed) {
            try {
              this.options.onActive?.();
            } catch {
              /* A listener must not fail the quota read. */
            }
          }
          return quota;
        })
        .finally(() => {
          this.checking = undefined;
        });
    }
    return this.checking;
  }

  async checkout(locale?: PacUiLocale) {
    const endpoint = this.endpoint();
    if (!endpoint) throw offline();
    const response = await (this.options.request ?? fetch)(endpoint.base + "/checkout", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + endpoint.token,
        ...(locale && { "Accept-Language": locale }),
      },
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    if (!response.ok) throw offline();
    const data: unknown = await response.json();
    if (
      !isRecord(data) ||
      typeof data.url !== "string" ||
      !STRIPE_CHECKOUT_ORIGINS.has(new URL(data.url).origin)
    )
      throw offline();
    return data.url;
  }

  private enabled() {
    return !this.closed && this.options.enabled?.() !== false;
  }

  searchReady() {
    return (
      this.enabled() &&
      hostTimeMs() >= this.retryAt &&
      (!this.eligibility || this.eligibility.active || this.eligibility.until <= hostTimeMs())
    );
  }

  private async allowInference() {
    if (!this.searchReady()) throw unavailable();
    if (!this.eligibility) await this.quota();
    else if (this.eligibility.until <= hostTimeMs()) {
      // Refresh an active computer off the request path: a turn should not wait for the control
      // plane. The gateway still enforces the budget of every call.
      if (this.eligibility.active) void this.quota().catch(() => undefined);
      else await this.quota();
    }
    // Recheck after the await. The user could have disabled memory.
    if (!this.enabled() || !this.eligibility?.active) throw unavailable();
  }

  recallToken(peers: readonly string[]) {
    return (
      this.recallGeneration +
      ":" +
      peers.map((peer) => this.peerGenerations.get(peer) ?? 0).join(",")
    );
  }

  private invalidate(peer?: string | null) {
    this.recallEpoch = Symbol();
    if (peer == null) this.recallGeneration++;
    else this.peerGenerations.set(peer, (this.peerGenerations.get(peer) ?? 0) + 1);
  }

  private failed(child: Process) {
    if (child !== this.worker) return;
    this.worker = undefined;
    this.ready = undefined;
    this.retryAt = hostTimeMs() + 30_000;
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      item.reject(offline());
    }
    this.pending.clear();
    if (child.exitCode === null && !child.killed) child.kill();
  }

  /**
   * One slow request is not a dead bridge: fail only that request, then ask the bridge for a sign
   * of life. It is restarted only when it no longer answers at all, so a long profile update
   * cannot take every other search and write down with it.
   */
  private timedOut(child: Process, id: number) {
    const item = this.pending.get(id);
    if (!item || child !== this.worker) return;
    this.pending.delete(id);
    item.reject(offline());
    if (id === 0) return this.failed(child);
    if (this.probing) return;
    this.probing = true;
    // Any answer, including an error from an older bridge without "ping", proves it is alive.
    this.send(child, ++this.seq, { op: "ping" }, 60_000, true)
      .catch(() => undefined)
      .finally(() => {
        this.probing = false;
      });
  }

  private send(child: Process, id: number, payload: object, timeout: number, probe = false) {
    return new Promise<unknown>((resolve, reject) => {
      // oxlint-disable-next-line effecttsgo/global-timers -- IPC watchdogs must be unref'd and cleared by the pipe reader.
      const timer = setTimeout(
        () => (probe ? this.failed(child) : this.timedOut(child, id)),
        timeout,
      );
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ ...payload, id }) + "\n", (error) => {
        if (error) this.failed(child);
      });
    });
  }

  private start(): Promise<unknown> {
    if (this.closed || hostTimeMs() < this.retryAt) throw unavailable();
    if (this.draining) return this.draining.then(() => this.start());
    const registered = this.endpoint();
    const localOnly = !this.enabled() || !registered;
    // Do not let scheduled reflection or an embedding probe contact a provider
    // while the computer is opted out or has no enrollment.
    const endpoint = localOnly ? { base: "http://127.0.0.1:1/v1", token: "offline" } : registered;
    const link =
      this.options.directory ??
      process.env.PAC_EVEROS_DIR ??
      NodePath.join(this.options.homeDir, ".local/share/aco-components/everos/current");
    let dir: string;
    try {
      dir = NodeFS.realpathSync(link);
    } catch {
      // A missing or interrupted install must not kill a healthy process.
      if (this.ready) return this.ready;
      this.retryAt = hostTimeMs() + 30_000;
      throw unavailable();
    }
    if (this.ready) {
      // Keep in-flight work pinned to its installation. Once idle, drain the
      // previous writer before a signed update (or rollback) opens the index.
      if (
        (this.generation === dir && this.localOnly === localOnly) ||
        this.pending.size ||
        !this.worker
      )
        return this.ready;
      if (
        !NodeFS.existsSync(NodePath.join(dir, "bridge.py")) ||
        !NodeFS.existsSync(NodePath.join(dir, ".venv/bin/python"))
      )
        return this.ready;
      const child = this.worker;
      this.ready = undefined;
      this.worker = undefined;
      this.draining = this.drain(child).finally(() => {
        this.draining = undefined;
      });
      return this.draining.then(() => this.start());
    }
    const script = NodePath.join(dir, "bridge.py");
    const python = NodePath.join(dir, ".venv/bin/python");
    if (!endpoint || !NodeFS.existsSync(script) || !NodeFS.existsSync(python)) {
      this.retryAt = hostTimeMs() + 30_000;
      throw unavailable();
    }
    // The previous root held search projections of obsolete ledger revisions.
    const root = NodePath.join(this.options.dataDir, "everos-v2");
    NodeFS.mkdirSync(root, { recursive: true, mode: 0o700 });
    const child = NodeChildProcess.spawn(python, ["-I", "-u", script], {
      cwd: root,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
      env: {
        HOME: root,
        EVEROS_ROOT: root,
        TMPDIR: root,
        TIKTOKEN_CACHE_DIR: NodePath.join(root, ".tokens"),
        // EverOS reads the day of a memory file from its own settings loader.
        EVEROS_MEMORY__TIMEZONE: timezone(),
        LANG: "C.UTF-8",
        PATH: "/usr/local/bin:/usr/bin:/bin",
        NO_PROXY: "*",
        RAYON_NUM_THREADS: "2",
        OPENBLAS_NUM_THREADS: "1",
      },
    });
    this.worker = child;
    this.generation = dir;
    this.localOnly = localOnly;
    const failed = () => this.failed(child);
    child.on("error", failed).once("exit", failed);
    child.stdin.on("error", failed);
    child.stdout.on("error", failed);
    const reader = NodeReadline.createInterface({ input: child.stdout });
    reader.on("error", failed);
    reader.on("line", (line) => {
      if (this.worker !== child) return;
      try {
        const message: unknown = JSON.parse(line);
        if (!isRecord(message) || typeof message.id !== "number") return failed();
        const item = this.pending.get(message.id);
        if (!item) return;
        this.pending.delete(message.id);
        clearTimeout(item.timer);
        if ("result" in message) item.resolve(message.result);
        else item.reject(message.error === "ProfileConflict" ? new ProfileConflict() : offline());
      } catch {
        failed();
      }
    });
    // Imports alone can exceed three minutes on a heavily loaded host.
    // A reader timing out must not kill the shared startup attempt.
    this.ready = this.send(child, 0, { ...endpoint, timezone: timezone() }, 300_000).then(
      (info) => {
        if (!isRecord(info) || info.protocol !== 2 || typeof info.version !== "string") {
          this.failed(child);
          throw offline();
        }
        return info;
      },
    );
    return this.ready;
  }

  private async waitForStartup(ready: Promise<unknown>) {
    if (!this.draining && !this.pending.has(0)) return ready;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        ready,
        new Promise<never>((_, reject) => {
          // oxlint-disable-next-line effecttsgo/global-timers -- Bound a host IPC wait independently of the worker watchdog.
          timer = setTimeout(() => reject(unavailable()), 60_000);
          timer.unref();
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async call(
    op: string,
    payload: object,
    timeout = 20_000,
    deadlineMs?: number,
    write?: PendingWrite,
  ) {
    const read = op === "recall" || op === "profile" || op === "list";
    const invalidates =
      op === "forget" ||
      op === "forget_session" ||
      op === "clear" ||
      op === "personal_commit" ||
      op === "profile_set";
    const peer = "peer" in payload && typeof payload.peer === "string" ? payload.peer : null;
    if (invalidates) this.invalidate(peer);
    const token = this.recallToken(peer === null ? [] : [peer]);
    const cancelled = () =>
      (read && token !== this.recallToken(peer === null ? [] : [peer])) ||
      (write && !this.writes.has(write));
    // A local deletion must work even after credit runs out.
    const local =
      LOCAL.has(op) || (op === "recall" && "method" in payload && payload.method === "keyword");
    if (!local) await this.allowInference();
    if (cancelled()) throw offline();
    const ready = this.start();
    // Request 0 is the shared startup handshake. Warm the bridge without
    // queuing searches that will expire before the index opens.
    if (deadlineMs !== undefined && (this.draining || this.pending.has(0))) {
      void ready.catch(() => {});
      throw unavailable();
    }
    const info = await this.waitForStartup(ready);
    // Older protocol-2 bridges lack the message cutoff and evidence checks.
    if (op === "personal_prepare" && (!isRecord(info) || info.dream !== true)) throw unavailable();
    if (op === "personal_patterns" && (!isRecord(info) || info.patterns !== true)) return null;
    if (
      op === "personal_portrait" &&
      (!isRecord(info) || info.portrait !== true || info.localizedPortrait !== true)
    )
      return null;
    if (deadlineMs !== undefined && hostTimeMs() >= deadlineMs) throw unavailable();
    if (!local && (!this.enabled() || this.localOnly)) throw unavailable();
    if (cancelled()) throw offline();
    if (!this.worker || this.closed || this.pending.size >= 48) throw unavailable();
    const result = await this.send(this.worker, ++this.seq, { ...payload, op }, timeout);
    // Also retire reads that began while the native job was still running.
    if (invalidates) this.invalidate(peer);
    if (cancelled()) throw offline();
    return result;
  }

  /** A one-way, optional allocator hint. Never start, drain or arm a watchdog on a memory worker. */
  trimIdle() {
    const child = this.worker;
    if (
      !child ||
      this.closed ||
      this.draining ||
      this.pending.size ||
      this.writes.size ||
      !child.stdin.writable ||
      child.stdin.writableNeedDrain
    )
      return;
    // Non-positive IDs are reserved. Replies from older bridges are harmlessly ignored.
    child.stdin.write('{"id":-1,"op":"trim"}\n');
  }

  async health() {
    try {
      const info = await this.waitForStartup(this.start());
      if (isRecord(info) && typeof info.version === "string")
        return { healthy: true, version: info.version };
    } catch {
      /* The component can be missing during installation. */
    }
    return { healthy: false };
  }

  // A purge in EverOS cannot see writes still waiting here for quota or startup.
  // Track the caller separately from the native session (Bot owners, explicit notes).
  private async write<P extends { peer: string; session?: string }>(
    op:
      | "add"
      | "note"
      | "profile_set"
      | "personal_prepare"
      | "personal_patterns"
      | "personal_portrait"
      | "personal_commit",
    payload: P,
    timeout: number,
    threadId?: string,
  ) {
    const entry = {
      peer: payload.peer,
      session: payload.session,
      threadId,
      automatic: op === "add" || op.startsWith("personal_"),
    };
    this.writes.add(entry);
    try {
      return await this.call(op, payload, timeout, undefined, entry);
    } finally {
      this.writes.delete(entry);
    }
  }

  cancelWrites(threadId?: string) {
    // A thread opting out stops only its own writes; recall checks its switch on every turn.
    if (threadId === undefined) this.invalidate();
    else this.recallEpoch = Symbol();
    for (const entry of this.writes)
      if (threadId === undefined ? entry.automatic : entry.threadId === threadId)
        this.writes.delete(entry);
  }

  cancelPersonal() {
    for (const entry of this.writes)
      if (entry.automatic && entry.peer === "personal") this.writes.delete(entry);
  }

  async add(input: Parameters<EverOSLike["add"]>[0], ownerThread = input.session) {
    const result = await this.write(
      "add",
      { ...input, session: everosSession(input.session) },
      600_000,
      ownerThread,
    );
    if (result !== true) throw offline();
  }

  async note(peer: string, content: string, senderName = "User", ownerThread?: string) {
    const result = await this.write(
      "note",
      {
        peer,
        session: "note_" + NodeCrypto.randomUUID(),
        messages: [
          {
            sender_id: "pac",
            sender_name: senderName,
            role: "user",
            timestamp: hostTimeMs(),
            content,
          },
        ],
      },
      300_000,
      ownerThread,
    );
    if (!isMemoryRecord(result) || result.kind !== "episode") throw offline();
    return result;
  }

  async recall(input: Parameters<EverOSLike["recall"]>[0]) {
    const result = await this.call("recall", input, 180_000, input.deadlineMs);
    if (!Array.isArray(result) || !result.every(isMemoryRecord)) throw offline();
    return result;
  }

  async list(input: Parameters<EverOSLike["list"]>[0]) {
    const result = await this.call("list", {
      ...input,
      ...(input.session ? { session: everosSession(input.session) } : {}),
    });
    if (
      !isRecord(result) ||
      typeof result.total !== "number" ||
      !Number.isSafeInteger(result.total) ||
      result.total < 0 ||
      !Array.isArray(result.items) ||
      !result.items.every(isMemoryRecord) ||
      result.items.some((row) => row.kind !== input.kind)
    )
      throw offline();
    return { total: result.total, items: result.items };
  }

  async preparePersonal(input: Parameters<NativePersonal["preparePersonal"]>[0]) {
    return this.draft("personal_prepare", input);
  }

  async preparePatterns(input: Parameters<NonNullable<NativePersonal["preparePatterns"]>>[0]) {
    return this.draft("personal_patterns", input);
  }

  async preparePortrait(input: Parameters<NonNullable<NativePersonal["preparePortrait"]>>[0]) {
    return this.draft("personal_portrait", input);
  }

  private async draft(
    op: "personal_prepare" | "personal_patterns" | "personal_portrait",
    input: object,
  ) {
    const result = await this.write(op, { ...input, peer: "personal" }, 600_000);
    if (result === null) return null;
    if (!isRecord(result) || typeof result.ticket !== "string" || !isProfile(result.profile))
      throw offline();
    return { ticket: result.ticket, profile: result.profile };
  }
  async commitPersonal(ticket: string) {
    if ((await this.write("personal_commit", { ticket, peer: "personal" }, 20_000)) !== true)
      throw offline();
  }

  async profile(peer: string) {
    const result = await this.call("profile", { peer });
    if (result !== null && !isProfile(result)) throw offline();
    return result;
  }

  async setProfile(peer: string, edit: MemoryProfileEdit) {
    const result = await this.write("profile_set", { ...edit, peer }, 20_000);
    if (!isProfile(result)) throw offline();
    return result;
  }

  async forgetEpisodes(peer: string, ids: string[]) {
    const result = await this.call("forget", { peer, ids }, 120_000);
    if (typeof result !== "number") throw offline();
    return result;
  }

  async forgetSession(peer: string, session: string) {
    const nativeSession = everosSession(session);
    for (const entry of this.writes)
      if (entry.peer === peer && entry.session === nativeSession) this.writes.delete(entry);
    const result = await this.call("forget_session", { peer, session: nativeSession }, 120_000);
    if (typeof result !== "number") throw offline();
    return result;
  }

  async clear(peer: string | null) {
    for (const entry of this.writes)
      if (peer === null || entry.peer === peer) this.writes.delete(entry);
    if ((await this.call("clear", { peer }, 150_000)) !== true) throw offline();
  }

  async reflect() {
    const result = await this.call("reflect", {});
    if (typeof result !== "string") throw offline();
    return result;
  }

  async repair() {
    // An idle computer keeps no bridge. Whatever starts it next is followed by
    // a later pass. Indexing embeds again, so it waits for credit like any inference.
    if (!this.worker || this.pending.has(0)) return 0;
    const queued = await this.call("repair", {});
    if (typeof queued !== "number") throw offline();
    return queued;
  }

  private drain(child: Process): Promise<void> {
    return new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      // oxlint-disable-next-line effecttsgo/global-timers -- Enforce process shutdown even after the calling Effect is interrupted.
      const timer = setTimeout(() => child.kill(), 5000);
      // oxlint-disable-next-line effecttsgo/global-timers -- Escalate only if the child has not emitted close.
      const force = setTimeout(() => child.kill("SIGKILL"), 8000);
      child.once("close", () => {
        clearTimeout(timer);
        clearTimeout(force);
        resolve();
      });
      child.stdin.end();
    });
  }

  async suspend() {
    this.invalidate();
    this.writes.clear();
    if (this.draining) await this.draining;
    const child = this.worker;
    if (!child) return;
    this.worker = undefined;
    this.ready = undefined;
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      item.reject(offline());
    }
    this.pending.clear();
    this.draining = this.drain(child).finally(() => {
      this.draining = undefined;
    });
    await this.draining;
  }

  async close() {
    this.closed = true;
    await this.suspend();
  }
}
