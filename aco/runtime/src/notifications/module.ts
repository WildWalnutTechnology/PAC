// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-timers, effecttsgo/global-date -- plain TypeScript PAC module outside the Effect runtime.
/**
 * 设置 · 通知 on the computer: the account's preferences (one file for every connected App), plus
 * mail and phone pushes (system-notification switches) for finished, failed and approval events,
 * sent through the control plane. Desktop notifications are the App's (ThreadNotificationCoordinator).
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  NOTIFICATIONS,
  normalizeNotificationPrefs,
  notificationAllowed,
  validTimeZone,
  type PacNotificationEvent,
  type PacNotificationPrefs,
  type PacNotificationPrefsInfo,
} from "@t3tools/pac-contracts";

import { json, type PacModule, type PacPendingRequest, type PacThreadEvents } from "../module.ts";
import { PacHttpError, readJson } from "../util.ts";

export interface MailEvent {
  kind: "task-finished" | "task-failed" | "approval";
  title: string;
  detail?: string;
}

/** ctx.getService("notifications"): other modules' events, under the same switches and quiet hours. */
export interface NotificationsService {
  announce(event: MailEvent): void;
}

export type MailSender = (events: MailEvent[]) => Promise<void>;

/** A phone push: the thread lets the App open the conversation the push is about. */
export interface PushEvent extends MailEvent {
  threadId?: string;
}

export type PushSender = (events: PushEvent[]) => Promise<void>;

export class NotificationPrefsStore {
  private readonly file: string;
  private cached: { prefs: PacNotificationPrefs; updatedAt: string | null } | undefined;

  constructor(dataDir: string) {
    this.file = NodePath.join(dataDir, "notifications.json");
  }

  read(): { prefs: PacNotificationPrefs; updatedAt: string | null } {
    if (this.cached) return this.cached;
    try {
      const raw = JSON.parse(NodeFS.readFileSync(this.file, "utf8")) as {
        prefs?: unknown;
        updatedAt?: unknown;
      };
      this.cached = {
        prefs: normalizeNotificationPrefs(raw.prefs),
        updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
      };
    } catch {
      this.cached = { prefs: normalizeNotificationPrefs(undefined), updatedAt: null };
    }
    return this.cached;
  }

  write(input: unknown): { prefs: PacNotificationPrefs; updatedAt: string } {
    const body =
      typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
    if (body.timeZone !== undefined && validTimeZone(body.timeZone) === null) {
      throw new PacHttpError(400, "invalid_argument", "timeZone is not a known time zone.");
    }
    const next = { prefs: normalizeNotificationPrefs(input), updatedAt: new Date().toISOString() };
    NodeFS.mkdirSync(NodePath.dirname(this.file), { recursive: true });
    NodeFS.writeFileSync(this.file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    this.cached = next;
    return next;
  }
}

export interface NotificationDispatcherOptions {
  prefs: () => PacNotificationPrefs;
  send: MailSender;
  /** Phone pushes; omitted when this computer has no route to the control plane. */
  push?: PushSender | undefined;
  threadEvents: PacThreadEvents;
  pendingRequests?: ((threadId: string) => Promise<PacPendingRequest[]>) | undefined;
  now?: () => Date;
  /** How long events gather before one mail goes out (default 15 s). */
  batchMs?: number;
  /** How long pushes gather before they go out (default 2 s). */
  pushBatchMs?: number;
  /** How often running threads are checked for approvals (default 30 s). */
  pollMs?: number;
}

const FINISHED: Record<string, MailEvent["kind"] | undefined> = {
  completed: "task-finished",
  failed: "task-failed",
};
const MAX_RUNNING = 20;

/** Turns thread activity into mail, honouring the per-event switches and quiet hours. */
export class NotificationDispatcher {
  private readonly options: NotificationDispatcherOptions;
  private readonly titles = new Map<string, string>();
  private readonly running = new Set<string>();
  private readonly announced = new Set<string>();
  private queue: MailEvent[] = [];
  private pushQueue: PushEvent[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private pushTimer: ReturnType<typeof setTimeout> | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  private readonly unsubscribe: () => void;

  constructor(options: NotificationDispatcherOptions) {
    this.options = options;
    this.unsubscribe = options.threadEvents.subscribe((event) => {
      if (event.type === "thread") {
        if (event.deleted) {
          this.titles.delete(event.threadId);
          this.running.delete(event.threadId);
        } else this.titles.set(event.threadId, event.title);
      } else if (event.type === "message" && event.role === "user") {
        if (this.running.size < MAX_RUNNING) this.running.add(event.threadId);
      } else if (event.type === "run-finished") {
        this.running.delete(event.threadId);
        const kind = FINISHED[event.status];
        if (kind) this.enqueue(kind, event.threadId);
      }
    });
    if (options.pendingRequests) {
      this.pollTimer = setInterval(() => void this.pollApprovals(), options.pollMs ?? 30_000);
      this.pollTimer.unref?.();
    }
  }

  close() {
    this.unsubscribe();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.pushTimer) clearTimeout(this.pushTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
  }

  /** Checks each running thread once for approvals nobody was told about yet. */
  async pollApprovals(): Promise<void> {
    const pending = this.options.pendingRequests;
    if (!pending) return;
    for (const threadId of this.running) {
      const requests = await pending(threadId).catch(() => []);
      for (const request of requests) {
        const key = `${threadId}:${request.requestId}`;
        if (this.announced.has(key)) continue;
        this.announced.add(key);
        this.enqueue("approval", threadId, request.title ?? request.prompt);
      }
    }
    if (this.announced.size > 1000) this.announced.clear();
  }

  private enqueue(kind: MailEvent["kind"], threadId: string, detail?: string) {
    this.announce({
      kind,
      title: this.titles.get(threadId) || "会话",
      ...(detail ? { detail } : {}),
      threadId,
    });
  }

  /** Mail and push for something, also when it is not a thread's (e.g. a connector's tools waiting for a yes). */
  announce({ kind, title, detail, threadId }: PushEvent) {
    const event: PacNotificationEvent = kind;
    const prefs = this.options.prefs();
    const at = this.now();
    const base = { kind, title, ...(detail ? { detail: detail.slice(0, 300) } : {}) };
    if (this.options.push && notificationAllowed(prefs, event, "system", at)) {
      this.pushQueue.push({ ...base, ...(threadId ? { threadId } : {}) });
      if (!this.pushTimer) {
        this.pushTimer = setTimeout(() => void this.flushPush(), this.options.pushBatchMs ?? 2_000);
        this.pushTimer.unref?.();
      }
    }
    if (!notificationAllowed(prefs, event, "email", at)) return;
    this.queue.push(base);
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => void this.flush(), this.options.batchMs ?? 15_000);
    this.flushTimer.unref?.();
  }

  async flush(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const events = this.queue.splice(0, 20);
    this.queue = [];
    await Promise.all([
      events.length > 0 ? this.options.send(events).catch(() => undefined) : undefined,
      this.flushPush(),
    ]);
  }

  async flushPush(): Promise<void> {
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.pushTimer = undefined;
    const events = this.pushQueue.splice(0, 10);
    this.pushQueue = [];
    if (events.length > 0) await this.options.push?.(events).catch(() => undefined);
  }

  private now() {
    return this.options.now?.() ?? new Date();
  }
}

export function createNotificationsModule(
  options: {
    mailer?: MailSender | null;
    pusher?: PushSender | null;
  } = {},
): PacModule {
  let store: NotificationPrefsStore | undefined;
  let dispatcher: NotificationDispatcher | undefined;
  let canSendEmail = false;
  const info = (): PacNotificationPrefsInfo => {
    const saved = store!.read();
    return { ...saved.prefs, updatedAt: saved.updatedAt, canSendEmail };
  };
  return {
    name: "notifications",
    async start(ctx) {
      store = new NotificationPrefsStore(ctx.dataDir);
      const mailer = options.mailer ?? undefined;
      const pusher = options.pusher ?? undefined;
      canSendEmail = mailer !== undefined;
      if (mailer && ctx.threadEvents) {
        dispatcher = new NotificationDispatcher({
          prefs: () => store!.read().prefs,
          send: mailer,
          push: pusher,
          threadEvents: ctx.threadEvents,
          pendingRequests: ctx.t3?.pendingRequests.bind(ctx.t3),
        });
      }
    },
    async stop() {
      await dispatcher?.flush();
      dispatcher?.close();
      dispatcher = undefined;
      store = undefined;
    },
    service: (): NotificationsService => ({ announce: (event) => dispatcher?.announce(event) }),
    routes: () => [
      { method: "GET", path: NOTIFICATIONS.preferences, handle: async () => json(info()) },
      {
        method: "PUT",
        path: NOTIFICATIONS.preferences,
        handle: async (request) => {
          store!.write(await readJson(request));
          return json(info());
        },
      },
    ],
  };
}

export const notificationsModule = createNotificationsModule();
