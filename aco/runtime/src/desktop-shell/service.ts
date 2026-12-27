// oxlint-disable effecttsgo/global-timers -- Desktop event streams own their heartbeat timers outside Effect.
/**
 * 06 桌面状态: icons (installed apps + native apps + Agent 电脑), order,
 * wallpaper, widgets, multi-desktop Spaces, agent control telemetry, and open windows,
 * kept on the cloud computer so every device sees the same desktop. Changes push over SSE.
 */

import {
  DEFAULT_DESKTOP_SPACE_ID,
  appDisplayTitle,
  botIdFromComputerDesktopId,
  canonicalDesktopAppId,
  spaceIdFromComputerDesktopId,
  type ComputerControlState,
  type DesktopEvent,
  type DesktopHandback,
  type DesktopIcon,
  type DesktopSpace,
  type DesktopState,
  type DesktopWindow,
  type InstalledApp,
  isExternalDesktopOwner,
  type SpaceAgentState,
  type SpaceControlRequest,
  type SpaceLiveContext,
} from "@t3tools/pac-contracts";

import { BUILTIN_APPS, installedAppsRevision } from "../apps/builtin.ts";
import { checkAgentScreenDispatch, isAgentScreenApp } from "../computer-link/computerUse.ts";
import { botDesktopTools } from "../computer/mcpTools.ts";
import type { PacCaller } from "../module.ts";
import { openPacDb, type PacDb } from "../store/sqlite.ts";
import { nowIso, PacHttpError, randomId } from "../util.ts";

const MIGRATIONS = [
  `
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE windows (
    window_id TEXT PRIMARY KEY, app_id TEXT NOT NULL, title TEXT NOT NULL, target TEXT,
    opened_by TEXT NOT NULL, opened_at TEXT NOT NULL
  );
  `,
  `CREATE TABLE app_opens(day TEXT NOT NULL, app TEXT NOT NULL, title TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(day,app));`,
  `
  CREATE TABLE spaces (
    space_id TEXT PRIMARY KEY,
    number INTEGER NOT NULL,
    title TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL DEFAULT 'user',
    bound_thread_id TEXT,
    bound_bot_id TEXT,
    wallpaper TEXT,
    updated_at TEXT NOT NULL
  );
  ALTER TABLE windows ADD COLUMN space_id TEXT NOT NULL DEFAULT 'space-1';
  `,
  `ALTER TABLE spaces ADD COLUMN task_id TEXT;
   CREATE INDEX space_task ON spaces(bound_thread_id, task_id);`,
  `ALTER TABLE spaces ADD COLUMN task_result TEXT;`,
  `
  DELETE FROM windows AS old WHERE app_id = 'pac.egress' AND EXISTS (
    SELECT 1 FROM windows AS current WHERE current.app_id = 'pac.network'
      AND current.space_id = old.space_id AND COALESCE(current.target, '') = COALESCE(old.target, '')
  );
  UPDATE windows SET app_id = 'pac.network' WHERE app_id = 'pac.egress';
  UPDATE windows SET title = '网络管理' WHERE app_id = 'pac.network'
    AND title IN ('公网出口', '直连网络', 'Public egress', 'Direct network');
  INSERT INTO app_opens(day,app,title,count)
    SELECT day,'pac.network','网络管理',count FROM app_opens WHERE app = 'pac.egress'
    ON CONFLICT(day,app) DO UPDATE SET count = count + excluded.count;
  DELETE FROM app_opens WHERE app = 'pac.egress';
  `,
];

const GENERIC_SPACE_TITLE = /^Space\s+\d+$/i;

export interface OpenWindowInput {
  appId: string;
  target?: string;
  title?: string;
  spaceId?: string;
  openedBy: "user" | "agent";
  activate?: boolean;
  /** Discard asynchronous opens if the originating task lost control. */
  generation?: number;
  /** Set when a bot's run opens it; the event carries it so the bot's chat shows the window. */
  botId?: string;
  /** The originating conversation is only sent on the open event. */
  threadId?: string;
}

export interface CreateSpaceInput {
  spaceId?: string;
  title?: string;
  pinned?: boolean;
  createdBy?: "user" | "agent";
  boundThreadId?: string;
  taskId?: string;
  boundBotId?: string;
  wallpaper?: string;
  activate?: boolean;
}

export interface UpdateSpaceInput {
  title?: string;
  pinned?: boolean;
  wallpaper?: string | null;
  boundThreadId?: string | null;
  taskId?: string | null;
  boundBotId?: string | null;
}

export interface ClaimSpaceInput {
  caller: PacCaller;
  taskId?: string;
  appId?: string;
  target?: string;
  spaceId?: string;
  mode?: "reuse" | "create" | "current";
  title?: string;
  taskTitle?: string;
  actionLabel?: string;
  activate?: boolean;
}

interface SpaceRow {
  space_id: string;
  number: number;
  title: string;
  pinned: number;
  created_by: string;
  bound_thread_id: string | null;
  task_id: string | null;
  task_result: NonNullable<DesktopSpace["taskResult"]> | null;
  bound_bot_id: string | null;
  wallpaper: string | null;
  updated_at: string;
}

interface WindowRow {
  window_id: string;
  app_id: string;
  title: string;
  target: string | null;
  opened_by: string;
  opened_at: string;
  space_id: string | null;
}

interface PreviewEntry {
  bytes: Uint8Array;
  contentType: string;
  rev: number;
}

interface HeldSpace {
  agent: SpaceAgentState;
  draft?: DesktopHandback;
  initialVersion?: { appId: string; target: string; revision: number | string };
}

export type DesktopListener = (event: DesktopEvent) => void;

function callerAgentLabel(caller: PacCaller): string {
  if (caller.agent?.name) return caller.agent.name;
  if (caller.agent?.driver === "claudeAgent") return "Claude Code";
  if (caller.agent?.driver === "codex") return "Codex";
  if (caller.agent?.driver) return caller.agent.driver;
  if (caller.label) return caller.label;
  if (caller.botId) return caller.botId;
  return "Agent";
}

export function ownsTaskSpace(caller: PacCaller, space: DesktopSpace): boolean {
  return (
    space.createdBy === "agent" &&
    !!(caller.threadId || caller.botId) &&
    space.boundThreadId === caller.threadId &&
    space.boundBotId === caller.botId
  );
}

export class DesktopShellService {
  private readonly db: PacDb;
  private readonly listeners = new Set<DesktopListener>();
  private readonly apps: () => Promise<InstalledApp[]>;
  private readonly agents = new Map<string, SpaceAgentState>();
  private readonly handoffGenerations = new Map<string, number>();
  private readonly liveContexts = new Map<string, SpaceLiveContext>();
  private readonly previews = new Map<string, PreviewEntry>();
  private readonly computerUnlockedSpaces = new Set<string>();
  private readonly threadTitles = new Map<string, string>();
  // A selection is a temporary default for unqualified calls, never a persistent assignment.
  private readonly selectedByThread = new Map<string, string>();
  private readonly activeRuns = new Map<string, string>();
  private readonly stopped = new Map<string, { threadId: string; runId?: string }>();
  private previewSeq = 0;

  constructor(options: { dataDir: string; apps?: () => Promise<InstalledApp[]> }) {
    this.db = openPacDb(options.dataDir, "desktop.sqlite", "desktop", MIGRATIONS);
    this.apps = options.apps ?? (async () => BUILTIN_APPS);
    this.ensureDefaultSpace();
    // A handoff outlives an individual model turn. Never restore running telemetry.
    for (const { key } of this.db.all<{ key: string }>(
      "SELECT key FROM kv WHERE key GLOB 'control:*'",
    )) {
      const held = this.kv<HeldSpace>(key);
      if (held?.agent?.status === "takeover" || held?.agent?.status === "waiting-input") {
        const spaceId = key.slice("control:".length);
        // Older versions allowed a task on the viewer's desktop. Never restore that binding.
        if (this.space(spaceId)?.createdBy !== "agent") continue;
        const { cursor: _legacyCursor, ...agent } = held.agent;
        this.agents.set(spaceId, agent);
        if (held.agent.threadId) {
          this.handoffGenerations.set(held.agent.threadId, held.agent.generation);
          this.selectedByThread.set(held.agent.threadId, spaceId);
        }
      }
    }
  }

  close() {
    this.listeners.clear();
    this.agents.clear();
    this.handoffGenerations.clear();
    this.liveContexts.clear();
    this.previews.clear();
    this.computerUnlockedSpaces.clear();
    this.threadTitles.clear();
    this.selectedByThread.clear();
    this.activeRuns.clear();
    this.stopped.clear();
    this.db.close();
  }

  private ensureDefaultSpace() {
    const existing = this.db.get<{ count: number }>("SELECT COUNT(*) AS count FROM spaces");
    if (!existing || existing.count === 0) {
      const now = nowIso();
      this.db.run(
        `INSERT INTO spaces (space_id, number, title, pinned, created_by, updated_at)
         VALUES (?, 1, 'Space 1', 0, 'user', ?)`,
        DEFAULT_DESKTOP_SPACE_ID,
        now,
      );
      this.setKv("activeSpaceId", DEFAULT_DESKTOP_SPACE_ID);
    }
  }

  private kv<T>(key: string): T | undefined {
    const row = this.db.get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key);
    if (!row) return undefined;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return undefined;
    }
  }

  private setKv(key: string, value: unknown) {
    this.db.run("INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, JSON.stringify(value));
  }

  private nextGeneration(): number {
    const generation = (this.kv<number>("controlGeneration") ?? 0) + 1;
    this.setKv("controlGeneration", generation);
    return generation;
  }

  private async installed(): Promise<InstalledApp[] | undefined> {
    try {
      return await this.apps();
    } catch {
      return undefined;
    }
  }

  private iconApps(apps = BUILTIN_APPS): InstalledApp[] {
    // Tool-only apps (no ui section) have no icon.
    return apps.filter(
      (app) => app.kind !== "docker" || app.manifest === undefined || app.manifest.ui !== undefined,
    );
  }

  private rowToWindow(row: WindowRow): DesktopWindow {
    return {
      windowId: row.window_id,
      appId: row.app_id,
      title: row.title,
      ...(row.target ? { target: row.target } : {}),
      spaceId: row.space_id || DEFAULT_DESKTOP_SPACE_ID,
      openedBy: row.opened_by === "agent" ? "agent" : "user",
      openedAt: row.opened_at,
    };
  }

  private rowToSpace(row: SpaceRow, windowsBySpace?: Map<string, string[]>): DesktopSpace {
    const agent = this.agents.get(row.space_id);
    const liveContext = this.liveContexts.get(row.space_id);
    const preview = this.previews.get(row.space_id);
    const windowIds =
      windowsBySpace?.get(row.space_id) ??
      this.db
        .all<{ window_id: string }>(
          "SELECT window_id FROM windows WHERE space_id = ? ORDER BY opened_at",
          row.space_id,
        )
        .map((item) => item.window_id);
    return {
      spaceId: row.space_id,
      number: row.number,
      title: row.title,
      pinned: row.pinned === 1,
      createdBy: row.created_by === "agent" ? "agent" : "user",
      ...(row.bound_thread_id ? { boundThreadId: row.bound_thread_id } : {}),
      ...(row.task_id ? { taskId: row.task_id } : {}),
      ...(!agent && row.task_result ? { taskResult: row.task_result } : {}),
      ...(row.bound_bot_id ? { boundBotId: row.bound_bot_id } : {}),
      ...(row.wallpaper ? { wallpaper: row.wallpaper } : {}),
      ...(agent ? { agent: { ...agent } } : {}),
      ...(liveContext ? { liveContext: { ...liveContext } } : {}),
      ...(preview ? { previewRev: preview.rev } : {}),
      windowIds,
      updatedAt: row.updated_at,
    };
  }

  private requireSpaceRow(spaceId: string): SpaceRow {
    const row = this.db.get<SpaceRow>("SELECT * FROM spaces WHERE space_id = ?", spaceId);
    if (!row)
      throw new PacHttpError(404, "not_found", PacHttpError.text`No desktop space ${spaceId}.`);
    return row;
  }

  windows(spaceId?: string): DesktopWindow[] {
    const rows = spaceId
      ? this.db.all<WindowRow>(
          "SELECT * FROM windows WHERE space_id = ? ORDER BY opened_at",
          spaceId,
        )
      : this.db.all<WindowRow>("SELECT * FROM windows ORDER BY opened_at");
    return rows.map((row) => this.rowToWindow(row));
  }

  spaces(): DesktopSpace[] {
    this.ensureDefaultSpace();
    const allWindows = this.db.all<{ window_id: string; space_id: string | null }>(
      "SELECT window_id, space_id FROM windows ORDER BY opened_at",
    );
    const bySpace = new Map<string, string[]>();
    for (const row of allWindows) {
      const sid = row.space_id || DEFAULT_DESKTOP_SPACE_ID;
      let list = bySpace.get(sid);
      if (!list) {
        list = [];
        bySpace.set(sid, list);
      }
      list.push(row.window_id);
    }
    return this.db
      .all<SpaceRow>("SELECT * FROM spaces ORDER BY pinned DESC, number ASC")
      .map((row) => this.rowToSpace(row, bySpace));
  }

  space(spaceId: string): DesktopSpace | undefined {
    const row = this.db.get<SpaceRow>("SELECT * FROM spaces WHERE space_id = ?", spaceId);
    return row ? this.rowToSpace(row) : undefined;
  }

  activeSpaceId(): string {
    this.ensureDefaultSpace();
    const saved = this.kv<string>("activeSpaceId");
    if (saved && this.space(saved)) return saved;
    const first = this.spaces()[0]?.spaceId ?? DEFAULT_DESKTOP_SPACE_ID;
    this.setKv("activeSpaceId", first);
    return first;
  }

  setActiveSpace(spaceId: string): string {
    this.requireSpaceRow(spaceId);
    this.setKv("activeSpaceId", spaceId);
    this.emit({ type: "space-active", spaceId });
    return spaceId;
  }

  createSpace(input: CreateSpaceInput = {}): DesktopSpace {
    this.ensureDefaultSpace();
    const maxRow = this.db.get<{ max_num: number | null }>(
      "SELECT MAX(number) AS max_num FROM spaces",
    );
    const number =
      Math.max(maxRow?.max_num ?? 0, this.kv<number>("lastRemovedSpaceNumber") ?? 0) + 1;
    const spaceId = input.spaceId?.trim() || `space-${randomId(6)}`;
    if (!/^[\w.-]{1,64}$/.test(spaceId)) {
      throw new PacHttpError(400, "invalid_argument", "Invalid spaceId.");
    }
    const existing = this.space(spaceId);
    if (existing) return existing;
    const title = input.title?.trim() || `Space ${number}`;
    const now = nowIso();
    this.db.run(
      `INSERT INTO spaces (space_id, number, title, pinned, created_by, bound_thread_id, bound_bot_id, wallpaper, updated_at, task_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      spaceId,
      number,
      title,
      input.pinned ? 1 : 0,
      input.createdBy === "agent" ? "agent" : "user",
      input.boundThreadId ?? null,
      input.boundBotId ?? null,
      input.wallpaper ?? null,
      now,
      input.taskId ?? null,
    );
    const created = this.rowToSpace(this.requireSpaceRow(spaceId));
    this.emit({ type: "space-upserted", space: created });
    if (input.activate) this.setActiveSpace(spaceId);
    return created;
  }

  updateSpace(spaceId: string, input: UpdateSpaceInput): DesktopSpace {
    const current = this.requireSpaceRow(spaceId);
    const title =
      input.title !== undefined ? input.title.trim() || `Space ${current.number}` : current.title;
    const pinned = input.pinned !== undefined ? (input.pinned ? 1 : 0) : current.pinned;
    const wallpaper =
      input.wallpaper === null
        ? null
        : input.wallpaper !== undefined
          ? input.wallpaper
          : current.wallpaper;
    const boundThreadId =
      input.boundThreadId === null
        ? null
        : input.boundThreadId !== undefined
          ? input.boundThreadId
          : current.bound_thread_id;
    const boundBotId =
      input.boundBotId === null
        ? null
        : input.boundBotId !== undefined
          ? input.boundBotId
          : current.bound_bot_id;
    const taskId =
      input.taskId !== undefined
        ? input.taskId
        : boundThreadId === current.bound_thread_id
          ? current.task_id
          : null;
    const now = nowIso();
    this.db.run(
      `UPDATE spaces
       SET title = ?, pinned = ?, wallpaper = ?, bound_thread_id = ?, bound_bot_id = ?, task_id = ?, task_result = ?, updated_at = ?
       WHERE space_id = ?`,
      title,
      pinned,
      wallpaper,
      boundThreadId,
      boundBotId,
      taskId,
      input.boundThreadId !== undefined ? null : current.task_result,
      now,
      spaceId,
    );
    const updated = this.rowToSpace(this.requireSpaceRow(spaceId));
    this.emit({ type: "space-upserted", space: updated });
    return updated;
  }

  private requireIdleSpace(spaceId: string) {
    this.requireSpaceRow(spaceId);
    if (this.agents.has(spaceId)) {
      throw new PacHttpError(409, "space_busy", "A task is using this desktop.", { spaceId });
    }
  }

  /** PAC App stores wallpaper and layout by number. A new desktop must not inherit a deleted one. */
  private deleteSpaceRow(spaceId: string) {
    const number = this.requireSpaceRow(spaceId).number;
    if (number > (this.kv<number>("lastRemovedSpaceNumber") ?? 0)) {
      this.setKv("lastRemovedSpaceNumber", number);
    }
    this.db.run("DELETE FROM spaces WHERE space_id = ?", spaceId);
  }

  private forgetSpace(spaceId: string) {
    this.forgetClaim(spaceId);
    this.stopped.delete(spaceId);
    this.liveContexts.delete(spaceId);
    this.previews.delete(spaceId);
    this.computerUnlockedSpaces.delete(spaceId);
  }

  /** Legacy DELETE is safe only for empty desktops. Never close a window to remove its space. */
  removeSpace(spaceId: string): boolean {
    const removed = this.db.transaction(() => {
      if (!this.space(spaceId)) return false;
      this.requireIdleSpace(spaceId);
      if (!this.db.get("SELECT 1 FROM spaces WHERE space_id != ? LIMIT 1", spaceId)) {
        throw new PacHttpError(400, "invalid_argument", "Cannot remove the last desktop space.");
      }
      if (this.db.get("SELECT 1 FROM windows WHERE space_id = ? LIMIT 1", spaceId)) {
        throw new PacHttpError(
          409,
          "space_not_empty",
          "Move the windows to another desktop first.",
        );
      }
      this.deleteSpaceRow(spaceId);
      return true;
    });
    if (!removed) return false;
    this.forgetSpace(spaceId);
    const previous = this.kv<string>("activeSpaceId");
    const activeSpaceId = this.activeSpaceId();
    if (previous !== activeSpaceId) this.emit({ type: "space-active", spaceId: activeSpaceId });
    this.emit({ type: "space-removed", spaceId, activeSpaceId });
    return true;
  }

  moveWindow(windowId: string, spaceId: string): Promise<DesktopState> {
    return this.transferWindows({ windowId }, spaceId);
  }

  migrateSpace(spaceId: string, destinationSpaceId: string): Promise<DesktopState> {
    return this.transferWindows({ spaceId }, destinationSpaceId);
  }

  /** Move in place. Reopening would merge matching documents and change IDs, age and ownership. */
  private async transferWindows(
    source: { windowId: string } | { spaceId: string },
    destination: string,
  ): Promise<DesktopState> {
    const from = this.db.transaction(() => {
      const windowId = "windowId" in source ? source.windowId : null;
      const spaceId =
        "spaceId" in source
          ? source.spaceId
          : this.db.get<WindowRow>("SELECT * FROM windows WHERE window_id = ?", source.windowId)
              ?.space_id;
      if (!spaceId) throw new PacHttpError(404, "not_found", "No such desktop window.");
      if (!destination.trim() || destination === spaceId) {
        throw new PacHttpError(400, "invalid_argument", "Choose a different destination desktop.");
      }
      this.requireIdleSpace(spaceId);
      this.requireIdleSpace(destination);
      // The Dock identifies a window by its app and target, including an empty target.
      const conflict = this.db.get(
        `SELECT 1 FROM windows src JOIN windows dst
           ON src.app_id = dst.app_id AND COALESCE(src.target, '') = COALESCE(dst.target, '')
         WHERE src.space_id = ? AND dst.space_id = ? AND (? IS NULL OR src.window_id = ?) LIMIT 1`,
        spaceId,
        destination,
        windowId,
        windowId,
      );
      if (conflict) {
        throw new PacHttpError(409, "window_conflict", "The destination already has this window.");
      }
      this.db.run(
        "UPDATE windows SET space_id = ? WHERE space_id = ? AND (? IS NULL OR window_id = ?)",
        destination,
        spaceId,
        windowId,
        windowId,
      );
      if (windowId === null) {
        // A distinct, existing destination also guarantees this is not the last desktop.
        this.deleteSpaceRow(spaceId);
        if (this.kv<string>("activeSpaceId") === spaceId) this.setKv("activeSpaceId", destination);
      }
      const now = nowIso();
      this.db.run(
        "UPDATE spaces SET updated_at = ? WHERE space_id IN (?, ?)",
        now,
        spaceId,
        destination,
      );
      this.setKv("updatedAt", now);
      return spaceId;
    });
    // Nothing in memory or on the event stream should change before the transaction commits.
    if ("spaceId" in source) {
      this.forgetSpace(from);
    } else {
      if (this.liveContexts.get(from)?.activeWindowId === source.windowId)
        this.liveContexts.delete(from);
      this.previews.delete(from);
    }
    this.previews.delete(destination);
    const state = await this.state();
    this.emit({ type: "state", state });
    return state;
  }

  private forgetClaim(spaceId: string) {
    const thread = this.agents.get(spaceId)?.threadId;
    if (thread && this.selectedByThread.get(thread) === spaceId)
      this.selectedByThread.delete(thread);
    this.agents.delete(spaceId);
    this.db.run("DELETE FROM kv WHERE key = ?", `control:${spaceId}`);
  }

  spaceForThread(threadId: string | undefined): DesktopSpace | undefined {
    if (!threadId) return undefined;
    const id = this.selectedByThread.get(threadId);
    if (!id) return undefined;
    const agent = this.agents.get(id);
    if (agent?.threadId !== threadId) return undefined;
    // A takeover or a kept draft stays selected until the user hands it back or ends it.
    if (agent.status === "running" && agent.runId !== this.activeRuns.get(threadId))
      return undefined;
    return this.space(id);
  }

  private selectedSpace(caller: PacCaller) {
    if (caller.threadId) return this.spaceForThread(caller.threadId);
    if (caller.botId) {
      for (const [id, agent] of this.agents) {
        if (!agent.threadId && agent.botId === caller.botId) return this.space(id);
      }
    }
    return undefined;
  }

  /** A named task is stable across turns. A concrete app document can also resume its
   * previous workspace, without treating a generic app launch as a continuation. */
  private resolveTask(input: ClaimSpaceInput): DesktopSpace | undefined {
    const { caller, appId, target } = input;
    const taskId = input.taskId?.trim();
    if (taskId) {
      if (!caller.threadId)
        throw new PacHttpError(400, "invalid_argument", "taskId requires a thread.");
      const row = this.db.get<SpaceRow>(
        `SELECT * FROM spaces WHERE created_by = 'agent' AND bound_thread_id = ?
         AND bound_bot_id IS ? AND task_id = ? ORDER BY updated_at DESC, number DESC LIMIT 1`,
        caller.threadId,
        caller.botId ?? null,
        taskId,
      );
      return row ? this.rowToSpace(row) : undefined;
    }
    const current = this.selectedSpace(caller);
    if (
      !appId ||
      !target ||
      !caller.threadId ||
      appId === "pac.browser" ||
      appId === "pac.computer"
    )
      return current;
    const matches = this.db.all<SpaceRow>(
      `SELECT s.* FROM spaces s JOIN windows w ON s.space_id = w.space_id
       WHERE s.created_by = 'agent' AND s.bound_thread_id = ? AND s.bound_bot_id IS ?
       AND w.app_id = ? AND w.target = ?
       ORDER BY w.opened_at DESC`,
      caller.threadId,
      caller.botId ?? null,
      appId,
      target,
    );
    if (current && matches.some((row) => row.space_id === current.spaceId)) return current;
    const live = matches.find((row) => this.agents.get(row.space_id)?.threadId === caller.threadId);
    if (live) return this.rowToSpace(live);
    return matches.length === 1 ? this.rowToSpace(matches[0]!) : current;
  }

  spaceForBot(botId: string | undefined): DesktopSpace | undefined {
    if (!botId) return undefined;
    for (const [spaceId, agent] of this.agents.entries()) {
      if (agent.botId === botId) {
        const found = this.space(spaceId);
        if (found) return found;
      }
    }
    const row = this.db.get<SpaceRow>(
      "SELECT * FROM spaces WHERE bound_bot_id = ? ORDER BY updated_at DESC LIMIT 1",
      botId,
    );
    return row ? this.rowToSpace(row) : undefined;
  }

  spaceForComputer(desktopId: string): DesktopSpace | undefined {
    const spaceId = spaceIdFromComputerDesktopId(desktopId);
    const botId = botIdFromComputerDesktopId(desktopId);
    const space = spaceId ? this.space(spaceId) : botId ? this.spaceForBot(botId) : undefined;
    if (!space?.agent) return undefined;
    const owner = space.agent.botId ?? space.boundBotId;
    return (botId ? owner === botId : !owner) ? space : undefined;
  }

  syncComputerControl(desktopId: string, state: ComputerControlState) {
    const space = this.spaceForComputer(desktopId);
    if (!space?.agent) return;
    if (state.controller) {
      if (space.agent.takeoverBy?.viewerId === state.controller) return;
      this.setSpaceControl(space.spaceId, {
        action: "take",
        viewerId: state.controller,
        ...(state.controllerLabel ? { label: state.controllerLabel } : {}),
      });
    } else if (space.agent.status === "takeover" && space.agent.takeoverBy) {
      const draft = this.draft(space.spaceId);
      this.setSpaceControl(space.spaceId, {
        action: "release",
        viewerId: space.agent.takeoverBy.viewerId,
        resume: false,
        ...draft,
      });
    }
  }

  private recordTaskOrigin(
    threadId: string,
    spaceId: string,
    meta?: { botId?: string; taskTitle?: string; taskId?: string },
  ): DesktopSpace {
    const row = this.requireSpaceRow(spaceId);
    const shouldRename = Boolean(meta?.taskTitle?.trim()) && GENERIC_SPACE_TITLE.test(row.title);
    return this.updateSpace(spaceId, {
      boundThreadId: threadId,
      boundBotId: meta?.botId ?? null,
      ...(meta?.taskId ? { taskId: meta.taskId } : {}),
      ...(shouldRename && meta?.taskTitle ? { title: meta.taskTitle.trim().slice(0, 60) } : {}),
    });
  }

  claimSpace(input: ClaimSpaceInput): DesktopSpace {
    const { caller } = input;
    if (caller.kind !== "user" && isAgentScreenApp(input.appId)) checkAgentScreenDispatch();
    const mode = input.mode ?? "reuse";
    if (
      caller.kind === "user" ||
      input.activate ||
      mode === "current" ||
      !(caller.threadId || caller.botId)
    ) {
      throw new PacHttpError(403, "forbidden", "Only the viewer can select the PAC desktop.");
    }
    const taskId = input.taskId?.trim();
    const runId = caller.threadId ? this.activeRuns.get(caller.threadId) : undefined;
    const threadTitle = caller.threadId ? this.threadTitles.get(caller.threadId) : undefined;
    const taskTitle = input.title?.trim() || input.taskTitle?.trim();
    const desiredTitle = taskTitle || taskId || threadTitle;
    if (taskId && !caller.threadId)
      throw new PacHttpError(400, "invalid_argument", "taskId requires a thread.");

    let target: DesktopSpace | undefined;
    if (input.spaceId) {
      target = this.space(input.spaceId);
      if (!target) {
        throw new PacHttpError(
          404,
          "not_found",
          PacHttpError.text`No desktop space ${input.spaceId}.`,
        );
      }
    } else if (mode === "reuse") {
      target = this.resolveTask(input);
      // Reuse the last unassigned Agent workspace across turns, never a user's
      // desktop, another conversation's computer, or a named parallel task.
      if (!target && !taskId) {
        const previous = this.db
          .all<SpaceRow>(
            `SELECT * FROM spaces WHERE created_by = 'agent' AND task_id IS NULL
           AND bound_thread_id IS ? AND bound_bot_id IS ?
           ORDER BY updated_at DESC, number DESC`,
            caller.threadId ?? null,
            caller.botId ?? null,
          )
          .find((row) => !this.agents.has(row.space_id));
        if (previous) target = this.rowToSpace(previous);
      }
    }

    if (taskId && (input.spaceId || mode !== "reuse")) {
      const prior = this.resolveTask({ caller, taskId });
      if (prior && prior.spaceId !== target?.spaceId) {
        throw new PacHttpError(
          409,
          "task_exists",
          "Use the existing task desktop or choose a new taskId.",
          { spaceId: prior.spaceId },
        );
      }
    }
    if (target) {
      this.assertAgentWriteAllowed(caller, target.spaceId);
      if (caller.threadId) {
        target = this.recordTaskOrigin(caller.threadId, target.spaceId, {
          ...(taskId ? { taskId } : {}),
          ...(caller.botId ? { botId: caller.botId } : {}),
          ...(desiredTitle ? { taskTitle: desiredTitle } : {}),
        });
      }
    } else {
      target = this.createSpace({
        ...(taskId ? { taskId } : {}),
        ...(desiredTitle ? { title: desiredTitle.slice(0, 60) } : {}),
        createdBy: "agent",
        ...(caller.threadId ? { boundThreadId: caller.threadId } : {}),
        ...(caller.botId ? { boundBotId: caller.botId } : {}),
      });
    }

    const now = nowIso();
    const existing = this.agents.get(target.spaceId);
    const previewRev = this.previews.get(target.spaceId)?.rev ?? existing?.previewRev ?? 0;
    const nextActionLabel =
      existing?.status === "takeover"
        ? existing.actionLabel
        : input.actionLabel?.trim() || existing?.actionLabel || "正在准备桌面空间";
    const nextAgent: SpaceAgentState = {
      ...(runId ? { runId } : {}),
      status: existing?.status === "takeover" ? "takeover" : "running",
      handbackSupported: Boolean(caller.threadId ?? existing?.threadId),
      ...(caller.threadId
        ? { threadId: caller.threadId }
        : existing?.threadId
          ? { threadId: existing.threadId }
          : {}),
      ...(caller.botId
        ? { botId: caller.botId }
        : existing?.botId
          ? { botId: existing.botId }
          : {}),
      agentLabel: callerAgentLabel(caller),
      taskTitle: taskTitle || existing?.taskTitle || target.title,
      ...(nextActionLabel ? { actionLabel: nextActionLabel } : {}),
      ...(existing?.takeoverBy ? { takeoverBy: existing.takeoverBy } : {}),
      generation: existing?.generation ?? this.nextGeneration(),
      previewRev,
      startedAt: existing?.startedAt ?? now,
      updatedAt: now,
    };
    this.agents.set(target.spaceId, nextAgent);
    if (caller.threadId) this.selectedByThread.set(caller.threadId, target.spaceId);
    const updated = this.rowToSpace(this.requireSpaceRow(target.spaceId));
    this.emit({ type: "space-agent", spaceId: target.spaceId, agent: { ...nextAgent } });
    this.emit({ type: "space-upserted", space: updated });
    return updated;
  }

  releaseSpace(target: {
    spaceId?: string;
    threadId?: string;
    stop?: boolean;
    caller?: PacCaller;
    result?: DesktopSpace["taskResult"];
  }): DesktopSpace | undefined {
    const spaceId =
      target.spaceId ??
      (target.caller
        ? this.selectedSpace(target.caller)?.spaceId
        : this.spaceForThread(target.threadId)?.spaceId);
    if (!spaceId) return undefined;
    if (target.caller) this.assertAgentWriteAllowed(target.caller, spaceId);
    const row = this.db.get<SpaceRow>("SELECT * FROM spaces WHERE space_id = ?", spaceId);
    if (!row) return undefined;
    const agent = this.agents.get(spaceId);
    // A takeover or a kept draft outlives the run that started it.
    if (!agent || (!target.stop && agent.status !== "running")) return this.rowToSpace(row);
    if (target.threadId && agent.threadId !== target.threadId) {
      throw new PacHttpError(409, "space_busy", "Another task controls this Space.");
    }
    this.forgetClaim(spaceId);
    this.db.run(
      "UPDATE spaces SET task_result = ?, updated_at = ? WHERE space_id = ?",
      target.result ?? (target.stop ? "interrupted" : "completed"),
      nowIso(),
      spaceId,
    );
    const updated = this.rowToSpace(this.requireSpaceRow(spaceId));
    this.emit({ type: "space-agent", spaceId, agent: null });
    this.emit({ type: "space-upserted", space: updated });
    return updated;
  }

  noteAgentAction(
    caller: PacCaller,
    input: {
      actionLabel: string;
      spaceId?: string;
      autoClaim?: boolean;
      appId?: string;
      target?: string;
      taskTitle?: string;
    },
  ): DesktopSpace | undefined {
    let space = input.spaceId ? this.space(input.spaceId) : this.resolveTask({ caller, ...input });
    if (input.spaceId && !space) return undefined;
    if (!space?.agent) {
      if (!input.autoClaim) return undefined;
      space = this.claimSpace({ caller, ...input, ...(space ? { spaceId: space.spaceId } : {}) });
    }
    const existing = this.agents.get(space.spaceId);
    if (!existing || existing.threadId !== caller.threadId || existing.botId !== caller.botId) {
      throw new PacHttpError(409, "space_busy", "Space is controlled by another task.");
    }
    // Reads during a takeover must not replace the task that receives the handback.
    if (existing.status !== "running") return space;
    const nextAgent: SpaceAgentState = {
      ...existing,
      actionLabel: input.actionLabel,
      taskTitle: input.taskTitle?.trim() || existing.taskTitle,
      previewRev: this.previews.get(space.spaceId)?.rev ?? existing.previewRev,
      updatedAt: nowIso(),
    };
    this.agents.set(space.spaceId, nextAgent);
    this.emit({ type: "space-agent", spaceId: space.spaceId, agent: { ...nextAgent } });
    return this.space(space.spaceId);
  }

  stopSpace(spaceId: string): DesktopSpace | undefined {
    const agent = this.agents.get(spaceId);
    if (agent?.threadId) {
      this.stopped.set(spaceId, {
        threadId: agent.threadId,
        ...(agent.runId ? { runId: agent.runId } : {}),
      });
    }
    return this.releaseSpace({ spaceId, stop: true, result: "interrupted" });
  }

  assertAgentWriteAllowed(caller: PacCaller, spaceId?: string): void {
    if (caller.kind === "user") return;
    const space = spaceId ? this.space(spaceId) : this.selectedSpace(caller);
    if (!space) return;
    const stopped = this.stopped.get(space.spaceId);
    if (
      stopped &&
      stopped.threadId === caller.threadId &&
      stopped.runId === this.activeRuns.get(stopped.threadId)
    ) {
      throw new PacHttpError(
        409,
        "task_stopped",
        "The user stopped this desktop task. Do not resume it in this run.",
      );
    }
    const agent = this.agents.get(space.spaceId);
    const foreign = agent && (agent.threadId !== caller.threadId || agent.botId !== caller.botId);
    const busy = () =>
      new PacHttpError(
        409,
        "space_busy",
        PacHttpError.text`Space "${space.title}" is currently controlled by another task.`,
      );
    // A takeover or a kept draft outlives its run and blocks every agent, so report it first.
    if (agent && agent.status !== "running") {
      throw new PacHttpError(
        409,
        agent.status === "takeover" ? "human_takeover" : "draft_paused",
        agent.status === "takeover"
          ? "用户正在接管当前桌面空间，请等待归还，再重新观察后操作。"
          : "用户选择仅保留草稿。请等待用户明确要求继续。",
        { spaceId: space.spaceId, generation: agent.generation, nextAction: "wait_for_user" },
      );
    }
    if (foreign) throw busy();
    if (!ownsTaskSpace(caller, space)) {
      throw new PacHttpError(
        403,
        "forbidden",
        "Only this conversation's task workspace is available.",
      );
    }
    if (agent?.runId && caller.threadId && this.activeRuns.get(caller.threadId) !== agent.runId) {
      throw busy();
    }
  }

  // Browser-only Spaces share the workspace process. Invalidate just the handed-back task's view.
  handoffGeneration(threadId: string): number {
    return this.handoffGenerations.get(threadId) ?? 0;
  }

  assertControlGeneration(spaceId: string, generation?: number): SpaceAgentState {
    this.requireSpaceRow(spaceId);
    const existing = this.agents.get(spaceId);
    if (!existing || (generation !== undefined && existing.generation !== generation)) {
      throw new PacHttpError(409, "control_changed", "桌面任务或控制权已变更，请刷新后重试。");
    }
    return existing;
  }

  draft(spaceId: string): DesktopHandback | undefined {
    return this.kv<HeldSpace>(`control:${spaceId}`)?.draft;
  }

  private viewVersion(spaceId: string): HeldSpace["initialVersion"] {
    const context = this.liveContexts.get(spaceId);
    const revision = context?.selection?.revision;
    if (
      revision === undefined ||
      !context?.target ||
      context.target.length > 256 ||
      context.appId.length > 128
    )
      return;
    if (
      typeof revision === "number"
        ? !Number.isSafeInteger(revision) || revision < 0
        : typeof revision !== "string" || !/^[0-9a-f]{64}$/.test(revision)
    )
      return;
    return { appId: context.appId, target: context.target, revision };
  }

  changedVersion(spaceId: string) {
    const before = this.kv<HeldSpace>(`control:${spaceId}`)?.initialVersion;
    const after = this.viewVersion(spaceId);
    if (
      before &&
      after &&
      before.appId === after.appId &&
      before.target === after.target &&
      before.revision !== after.revision
    ) {
      return { from: before.revision, to: after.revision };
    }
    return undefined;
  }

  setSpaceControl(spaceId: string, req: SpaceControlRequest): DesktopSpace {
    const existing = this.assertControlGeneration(spaceId, req.expectedGeneration);
    const held = this.kv<HeldSpace>(`control:${spaceId}`);
    const now = nowIso();
    let next: SpaceAgentState;
    if (req.action === "take") {
      next = {
        ...existing,
        status: "takeover",
        takeoverBy: {
          viewerId: req.viewerId,
          ...(req.label?.trim() ? { label: req.label.trim() } : {}),
        },
        actionLabel: "等待你归还控制权",
        generation: this.nextGeneration(),
        updatedAt: now,
      };
      this.setKv(`control:${spaceId}`, {
        agent: next,
        draft: held?.draft,
        initialVersion: held?.initialVersion ?? this.viewVersion(spaceId),
      });
    } else if (req.action === "release") {
      if (
        existing.status === "running" ||
        (existing.status === "takeover" && existing.takeoverBy?.viewerId !== req.viewerId) ||
        (existing.status === "waiting-input" &&
          (!req.decision || req.expectedGeneration === undefined))
      ) {
        throw new PacHttpError(409, "control_changed", "当前设备未接管这个桌面。");
      }
      if (req.decision === "end") {
        if (isExternalDesktopOwner(existing.threadId)) return this.stopSpace(spaceId)!;
        return this.releaseSpace({ spaceId, stop: true })!;
      }
      const { takeoverBy: _takeoverBy, cursor: _cursor, runId: _runId, ...rest } = existing;
      const pause = req.decision === "draft";
      // The run that started the task may have ended during the takeover. The next run adopts it.
      const runId = rest.threadId ? this.activeRuns.get(rest.threadId) : undefined;
      next = {
        ...rest,
        ...(runId ? { runId } : {}),
        status: pause ? "waiting-input" : "running",
        actionLabel: pause ? "已保留草稿，等待你继续" : "已交还控制权，等待 Agent 重新观察",
        generation: this.nextGeneration(),
        updatedAt: now,
      };
      if (pause) {
        this.setKv(`control:${spaceId}`, {
          agent: next,
          initialVersion: held?.initialVersion,
          draft: { decision: "draft", completedStep: req.completedStep, note: req.note },
        });
      } else {
        this.db.run("DELETE FROM kv WHERE key = ?", `control:${spaceId}`);
      }
    } else {
      throw new PacHttpError(400, "invalid_argument", "action must be take or release.");
    }
    if (next.threadId) this.handoffGenerations.set(next.threadId, next.generation);
    this.agents.set(spaceId, next);
    this.emit({ type: "space-agent", spaceId, agent: { ...next } });
    const updated = this.rowToSpace(this.requireSpaceRow(spaceId));
    this.emit({ type: "space-upserted", space: updated });
    return updated;
  }

  setLiveContext(spaceId: string, input: Omit<SpaceLiveContext, "updatedAt">): DesktopSpace {
    this.requireSpaceRow(spaceId);
    const next: SpaceLiveContext = {
      ...input,
      updatedAt: nowIso(),
    };
    this.liveContexts.set(spaceId, next);
    const updated = this.rowToSpace(this.requireSpaceRow(spaceId));
    this.emit({ type: "space-upserted", space: updated });
    return updated;
  }

  setPreviewImage(spaceId: string, bytes: Uint8Array, contentType = "image/jpeg"): number {
    this.requireSpaceRow(spaceId);
    const rev = ++this.previewSeq;
    this.previews.set(spaceId, { bytes, contentType, rev });
    const agent = this.agents.get(spaceId);
    if (agent) {
      const next: SpaceAgentState = { ...agent, previewRev: rev, updatedAt: nowIso() };
      this.agents.set(spaceId, next);
    }
    const updated = this.rowToSpace(this.requireSpaceRow(spaceId));
    this.emit({ type: "space-upserted", space: updated });
    return rev;
  }

  private invalidateWindowPreview(spaceId: string) {
    if (!this.previews.delete(spaceId)) return;
    const agent = this.agents.get(spaceId);
    if (agent) this.agents.set(spaceId, { ...agent, previewRev: 0 });
  }

  getPreviewImage(spaceId: string): PreviewEntry | undefined {
    return this.previews.get(spaceId);
  }

  markComputerOpened(spaceId: string) {
    this.computerUnlockedSpaces.add(spaceId);
  }

  hasComputerOpened(threadId: string | undefined): boolean {
    if (!threadId) return false;
    const space = this.spaceForThread(threadId);
    return !!space && this.computerOpenedInSpace(space.spaceId);
  }

  computerOpenedInSpace(spaceId: string): boolean {
    return (
      this.computerUnlockedSpaces.has(spaceId) ||
      this.windows(spaceId).some((win) => win.appId === "pac.computer")
    );
  }

  eagerToolsForThread(threadId: string): string[] {
    return this.hasComputerOpened(threadId) ? [...botDesktopTools] : [];
  }

  recordThreadTitle(threadId: string, title: string) {
    const clean = title.trim();
    if (!clean) return;
    this.threadTitles.set(threadId, clean);
    for (const [spaceId, agent] of this.agents.entries()) {
      if (agent.threadId !== threadId) continue;
      if (GENERIC_SPACE_TITLE.test(agent.taskTitle) || agent.taskTitle === "Space 1") {
        const next: SpaceAgentState = {
          ...agent,
          taskTitle: clean.slice(0, 60),
          updatedAt: nowIso(),
        };
        this.agents.set(spaceId, next);
        const row = this.db.get<SpaceRow>("SELECT * FROM spaces WHERE space_id = ?", spaceId);
        if (row && GENERIC_SPACE_TITLE.test(row.title)) {
          this.updateSpace(spaceId, { title: clean.slice(0, 60) });
        }
        this.emit({ type: "space-agent", spaceId, agent: { ...next } });
      }
    }
  }

  onThreadRunActive(threadId: string, runId: string) {
    if (this.activeRuns.get(threadId) === runId) return;
    this.activeRuns.set(threadId, runId);
    // A first tool call can arrive before the runtime receives the initial run event.
    for (const [id, agent] of this.agents) {
      if (agent.threadId === threadId && !agent.runId) this.agents.set(id, { ...agent, runId });
    }
  }

  onThreadRunFinished(threadId: string, runId?: string, status?: string) {
    const result =
      status === "failed" || status === "interrupted" || status === "cancelled"
        ? status
        : "completed";
    if (!runId || this.activeRuns.get(threadId) === runId) this.activeRuns.delete(threadId);
    for (const [spaceId, stopped] of this.stopped) {
      if (stopped.threadId === threadId && (!runId || !stopped.runId || stopped.runId === runId))
        this.stopped.delete(spaceId);
    }
    for (const [spaceId, agent] of Array.from(this.agents.entries())) {
      if (agent.threadId === threadId && (!runId || !agent.runId || agent.runId === runId)) {
        this.releaseSpace({ spaceId, result });
      }
    }
  }

  async state(): Promise<DesktopState> {
    return (await this.stateEvent(false)).state;
  }

  private async stateEvent(withRevision = true): Promise<Extract<DesktopEvent, { type: "state" }>> {
    this.ensureDefaultSpace();
    const installed = await this.installed();
    const apps = this.iconApps(installed);
    const order = this.kv<string[]>("iconOrder") ?? [];
    const rank = new Map(order.map((appId, index) => [canonicalDesktopAppId(appId), index]));
    const sorted = [...apps].sort((left, right) => {
      const leftRank = rank.get(left.id) ?? Number.MAX_SAFE_INTEGER;
      const rightRank = rank.get(right.id) ?? Number.MAX_SAFE_INTEGER;
      return leftRank - rightRank;
    });
    const icons: DesktopIcon[] = sorted.map((app, index) => ({
      appId: app.id,
      title: app.title,
      ...(app.icon ? { icon: app.icon } : {}),
      order: index,
    }));
    const wallpaper = this.kv<string>("wallpaper");
    const widgets = this.kv<string[]>("widgets");
    const weatherCity = this.weatherCity();
    const state: DesktopState = {
      icons,
      windows: this.windows(),
      spaces: this.spaces(),
      activeSpaceId: this.activeSpaceId(),
      ...(wallpaper ? { wallpaper } : {}),
      ...(widgets ? { widgets } : {}),
      ...(weatherCity ? { weatherCity } : {}),
      updatedAt: this.kv<string>("updatedAt") ?? nowIso(),
    };
    // Never advertise a fallback snapshot as the current list.
    return withRevision && installed
      ? { type: "state", state, appsRevision: installedAppsRevision(installed) }
      : { type: "state", state };
  }

  /** The weather widget's city; undefined means the computer's egress location. */
  weatherCity(): string | undefined {
    return this.kv<string>("weatherCity") || undefined;
  }

  /** PUT /pac/desktop: icon order, wallpaper, widgets. Windows change through open/close. */
  async update(input: Partial<DesktopState>): Promise<DesktopState> {
    if (input.icons !== undefined) {
      if (!Array.isArray(input.icons))
        throw new PacHttpError(400, "invalid_argument", "icons must be an array.");
      const order = [...input.icons]
        .filter((icon) => icon && typeof icon.appId === "string")
        .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
        .map((icon) => icon.appId);
      this.setKv("iconOrder", order);
    }
    if (input.wallpaper !== undefined) {
      if (typeof input.wallpaper !== "string")
        throw new PacHttpError(400, "invalid_argument", "wallpaper must be a string.");
      this.setKv("wallpaper", input.wallpaper);
    }
    if (input.widgets !== undefined) {
      if (
        !Array.isArray(input.widgets) ||
        input.widgets.some((widget) => typeof widget !== "string")
      ) {
        throw new PacHttpError(400, "invalid_argument", "widgets must be an array of strings.");
      }
      this.setKv("widgets", input.widgets);
    }
    if (input.weatherCity !== undefined) {
      if (typeof input.weatherCity !== "string" || input.weatherCity.length > 80)
        throw new PacHttpError(400, "invalid_argument", "weatherCity must be a short string.");
      this.setKv("weatherCity", input.weatherCity.trim());
    }
    this.setKv("updatedAt", nowIso());
    const event = await this.stateEvent();
    this.emit(event);
    return event.state;
  }

  popular() {
    const rows = this.db.all<{ id: string; name: string; count: number }>(
      "SELECT app AS id, title AS name, SUM(count) AS count FROM app_opens WHERE day >= date('now','-29 days') GROUP BY app ORDER BY count DESC, name",
    );
    return rows.map((row) => ({ ...row, name: appDisplayTitle(row.id, row.name) }));
  }

  async openWindow(input: OpenWindowInput): Promise<DesktopWindow> {
    this.ensureDefaultSpace();
    const appId = canonicalDesktopAppId(input.appId);
    const caller: PacCaller = {
      kind: input.openedBy === "user" ? "user" : input.botId ? "bot" : "thread",
      ...(input.threadId ? { threadId: input.threadId } : {}),
      ...(input.botId ? { botId: input.botId } : {}),
    };
    if (input.openedBy === "agent" && input.activate) {
      throw new PacHttpError(403, "forbidden", "Only the viewer can focus a PAC window.");
    }
    const resolvedSpaceId =
      input.spaceId ??
      (input.openedBy === "agent"
        ? this.claimSpace({
            caller,
            appId,
            ...(input.target ? { target: input.target } : {}),
          }).spaceId
        : this.activeSpaceId());
    const generation =
      input.openedBy === "agent"
        ? (input.generation ?? this.agents.get(resolvedSpaceId)?.generation)
        : undefined;
    const apps = this.iconApps(await this.installed());
    const app = apps.find((candidate) => candidate.id === appId);
    if (!app)
      throw new PacHttpError(
        404,
        "not_found",
        PacHttpError.text`No app ${input.appId} on the desktop.`,
      );
    if (input.openedBy === "agent" && isAgentScreenApp(app.id)) checkAgentScreenDispatch();
    this.requireSpaceRow(resolvedSpaceId);
    if (generation !== undefined && this.agents.get(resolvedSpaceId)?.generation !== generation) {
      throw new PacHttpError(
        409,
        "control_changed",
        "This desktop task no longer controls the window.",
      );
    }
    this.assertAgentWriteAllowed(caller, resolvedSpaceId);
    // Deduplicate within the same Space so independent Spaces can hold their own instances.
    const sameApp = this.windows(resolvedSpaceId).filter((candidate) => candidate.appId === app.id);
    const existing =
      sameApp.find((candidate) => (candidate.target ?? null) === (input.target ?? null)) ??
      (app.manifest?.ui?.singleWindow === true ? sameApp.at(-1) : undefined);
    const window: DesktopWindow = {
      windowId: existing?.windowId ?? randomId(9),
      appId: app.id,
      title:
        appId === "pac.network" ? appDisplayTitle(appId, input.title) : (input.title ?? app.title),
      ...(input.target ? { target: input.target } : {}),
      spaceId: resolvedSpaceId,
      openedBy: input.openedBy,
      openedAt: nowIso(),
    };
    this.db.run(
      "INSERT OR REPLACE INTO windows (window_id, app_id, title, target, opened_by, opened_at, space_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      window.windowId,
      window.appId,
      window.title,
      window.target ?? null,
      window.openedBy,
      window.openedAt,
      resolvedSpaceId,
    );
    if (app.id === "pac.computer") {
      this.markComputerOpened(resolvedSpaceId);
    }
    if (input.openedBy === "user") {
      this.db.run(
        "INSERT INTO app_opens VALUES(date('now'),?,?,1) ON CONFLICT(day,app) DO UPDATE SET count=count+1,title=excluded.title",
        app.id,
        app.title,
      );
      this.db.run("DELETE FROM app_opens WHERE day < date('now','-29 days')");
    }
    // Opening windows on one task must not evict windows on unrelated desktops.
    this.db.run(
      "DELETE FROM windows WHERE space_id = ? AND window_id NOT IN (SELECT window_id FROM windows WHERE space_id = ? ORDER BY opened_at DESC LIMIT 80)",
      resolvedSpaceId,
      resolvedSpaceId,
    );
    if (!existing || existing.target !== window.target)
      this.invalidateWindowPreview(resolvedSpaceId);
    const space = this.space(resolvedSpaceId);
    if (space) this.emit({ type: "space-upserted", space });
    this.emit({
      type: "window-opened",
      window: {
        ...window,
        ...(input.openedBy === "agent" ? { activate: false } : {}),
        ...(input.botId ? { botId: input.botId } : {}),
        ...(input.threadId ? { threadId: input.threadId } : {}),
      },
    });
    return window;
  }

  closeWindow(windowId: string): boolean {
    const existing = this.db.get<{ space_id: string | null }>(
      "SELECT space_id FROM windows WHERE window_id = ?",
      windowId,
    );
    const result = this.db.run("DELETE FROM windows WHERE window_id = ?", windowId);
    if (Number(result.changes) === 0) return false;
    if (existing?.space_id) this.invalidateWindowPreview(existing.space_id);
    const space = existing?.space_id ? this.space(existing.space_id) : undefined;
    if (space) this.emit({ type: "space-upserted", space });
    this.emit({ type: "window-closed", windowId });
    return true;
  }

  subscribe(listener: DesktopListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event: DesktopEvent) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // a broken subscriber must not stop the others
      }
    }
  }

  /** Re-sends the state, e.g. after an app was installed or removed. */
  async refresh() {
    this.emit(await this.stateEvent());
  }

  /** text/event-stream of DesktopEvent; first event is the full state. */
  eventStream(signal?: AbortSignal, watchApps = false): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    let unsubscribe: (() => void) | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let sequence = 0;
    let onAbort: (() => void) | undefined;
    const cleanup = () => {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      unsubscribe?.();
      unsubscribe = undefined;
      if (heartbeat) clearInterval(heartbeat);
      heartbeat = undefined;
    };
    return new ReadableStream<Uint8Array>({
      start: async (controller) => {
        const send = (event: DesktopEvent) => {
          const data =
            !watchApps && event.type === "state" ? { type: "state", state: event.state } : event;
          try {
            controller.enqueue(
              encoder.encode(`id: ${++sequence}\ndata: ${JSON.stringify(data)}\n\n`),
            );
          } catch {
            cleanup();
          }
        };
        controller.enqueue(encoder.encode("retry: 3000\n\n"));
        onAbort = () => {
          cleanup();
          controller.close();
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        // A window opened during the snapshot carries routing information only in its event.
        let pending: DesktopEvent[] | null = [];
        unsubscribe = this.subscribe((event) => {
          if (pending === null) send(event);
          else pending.push(event);
        });
        try {
          const initial = await this.stateEvent(watchApps);
          if (unsubscribe === undefined) return;
          send(initial);
          for (const event of pending) send(event);
          pending = null;
          if (unsubscribe === undefined) return;
          heartbeat = setInterval(() => {
            try {
              controller.enqueue(encoder.encode(": ping\n\n"));
            } catch {
              cleanup();
            }
          }, 20_000);
          heartbeat.unref?.();
        } catch (error) {
          cleanup();
          throw error;
        }
      },
      cancel: () => cleanup(),
    });
  }
}
