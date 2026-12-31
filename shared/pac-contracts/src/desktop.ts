/** 06 桌面: desktop state (spaces, icons, windows, wallpaper, widgets) and its events. */

/** The default primary Space every computer starts with. */
export const DEFAULT_DESKTOP_SPACE_ID = "space-1";

/** Stable key for task ownership only. There is no backing chat for an external MCP client. */
const MCP_OWNER_PREFIX = "pac-mcp:";

export function externalDesktopOwner(digest: string): string {
  return MCP_OWNER_PREFIX + digest;
}

export function isExternalDesktopOwner(owner: string | undefined): boolean {
  return (
    !!owner?.startsWith(MCP_OWNER_PREFIX) &&
    /^[a-f0-9]{64}$/.test(owner.slice(MCP_OWNER_PREFIX.length))
  );
}

export function desktopChatThreadId(space: DesktopSpace | undefined): string | undefined {
  const owner = space?.agent?.threadId ?? space?.boundThreadId;
  return isExternalDesktopOwner(owner) ? undefined : owner;
}

export const DESKTOP = {
  state: "/pac/desktop", // GET -> DesktopState ; PUT DesktopState (icons/wallpaper/widgets) -> DesktopState
  popular: "/pac/desktop/popular",
  windows: "/pac/desktop/windows", // POST { appId, target?, spaceId? } ; DELETE ?windowId=
  /** POST { spaceId } -> { state: DesktopState }. Preserve the window's identity. */
  moveWindow: (id: string) => `/pac/desktop/windows/${encodeURIComponent(id)}/move`,
  spaces: "/pac/desktop/spaces", // GET -> { spaces, activeSpaceId } ; POST { title?, pinned? } -> DesktopSpace
  space: (id: string) => `/pac/desktop/spaces/${encodeURIComponent(id)}`, // GET/PATCH/DELETE (empty spaces only)
  /** POST { destinationSpaceId } -> { state: DesktopState }. Move all windows and remove the source atomically. */
  migrateSpace: (id: string) => `/pac/desktop/spaces/${encodeURIComponent(id)}/migrate`,
  spaceControl: (id: string) => `/pac/desktop/spaces/${encodeURIComponent(id)}/control`, // POST SpaceControlRequest
  spaceStop: (id: string) => `/pac/desktop/spaces/${encodeURIComponent(id)}/stop`, // POST -> { ok: true }
  spaceContext: (id: string) => `/pac/desktop/spaces/${encodeURIComponent(id)}/context`, // PUT SpaceLiveContext | null
  spacePreview: (id: string) => `/pac/desktop/spaces/${encodeURIComponent(id)}/preview.jpg`, // GET/PUT JPEG thumbnail
  activeSpace: "/pac/desktop/spaces/active", // PUT { spaceId } -> { activeSpaceId }
  events: "/pac/desktop/events", // GET text/event-stream: DesktopEvent
  /** GET ?refresh=1 -> DesktopEgress: this computer's public IP and where it is (公网出口). */
  egress: "/pac/desktop/egress",
  /** GET -> DesktopWeather; 404 `unavailable` when no city is known or the service failed. */
  weather: "/pac/desktop/weather",
  /** GET ?days=7 -> DesktopAgenda: calendar events and bots' next scheduled runs (接下来). */
  agenda: "/pac/desktop/agenda",
} as const;

/** 公网出口: what a "what is my IP" service sees for this computer. */
export type DesktopEgress =
  | {
      ok: true;
      ip: string;
      city?: string;
      region?: string;
      country?: string;
      /** Network operator, e.g. "AS13335 Cloudflare, Inc.". */
      org?: string;
      timezone?: string;
      latitude?: number;
      longitude?: number;
      /** The service that answered. */
      source: string;
      checkedAt: string;
    }
  | { ok: false; error: string; checkedAt: string };

export interface DesktopWeather {
  city: string;
  temperatureC: number;
  /** WMO weather code (open-meteo). */
  weatherCode: number;
  isDay: boolean;
  /** Where the city came from: the desktop's setting or the computer's egress location. */
  cityFrom: "setting" | "egress";
  checkedAt: string;
}

export interface DesktopAgendaItem {
  id: string;
  kind: "event" | "bot-run";
  title: string;
  /** ISO time; all-day events carry the date ("2026-11-16"). */
  startsAt: string;
  allDay?: boolean;
  botId?: string;
}

export interface DesktopAgenda {
  items: DesktopAgendaItem[];
  /** Whether the 日历 app is installed (the widget offers to open it). */
  calendar: "installed" | "not-installed" | "unavailable";
}
export interface DesktopIcon {
  appId: string;
  title: string;
  icon?: string;
  order: number;
}
export interface SpaceAgentCursor {
  /** Normalized horizontal position (0..1) inside the active window or screen. */
  x: number;
  /** Normalized vertical position (0..1) inside the active window or screen. */
  y: number;
  scope: "screen" | "window";
  windowId?: string;
  visible: boolean;
}

export interface SpaceAgentState {
  threadId?: string;
  botId?: string;
  runId?: string;
  /** Human-readable Harness or Bot label shown on the Space card (e.g. "Codex", "Claude Code", "Eimy"). */
  agentLabel: string;
  taskTitle: string;
  status: "running" | "takeover" | "waiting-input";
  /** Concise live activity shown in the task controls. */
  actionLabel?: string;
  /** Legacy clients only. New pointers are scoped to live computer events. */
  cursor?: SpaceAgentCursor;
  activeWindowId?: string;
  takeoverBy?: { viewerId: string; label?: string };
  /** New clients only offer draft/end when the server can enforce the choice. */
  handbackSupported?: boolean;
  /** Bumped on every takeover/release so stale agent writes are rejected. */
  generation: number;
  /** Incremented whenever the server refreshes the Space's background JPEG thumbnail. */
  previewRev: number;
  startedAt: string;
  updatedAt: string;
}

export interface SpaceLiveContext {
  activeWindowId?: string;
  appId: string;
  target?: string;
  title?: string;
  page?: string;
  url?: string;
  selection?: AppSelection;
  updatedAt: string;
}

export interface AppSelection {
  kind: string;
  ids: string[];
  summary?: string;
  sheetId?: string;
  /** Saved workbook version or SHA-256 of the live document body. */
  revision?: number | string;
}

/** Validate at both iframe and HTTP boundaries. Never hand off a partial range. */
export function parseAppSelection(value: unknown): AppSelection | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { kind, ids, summary, sheetId, revision } = value as Record<string, unknown>;
  if (
    ids !== undefined &&
    (!Array.isArray(ids) ||
      ids.length > 50 ||
      !ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256))
  )
    return undefined;
  if (sheetId !== undefined && (typeof sheetId !== "string" || !sheetId || sheetId.length > 256))
    return undefined;
  if (
    kind === "document-blocks"
      ? !Array.isArray(ids) ||
        !ids.length ||
        sheetId !== undefined ||
        typeof revision !== "string" ||
        !/^[0-9a-f]{64}$/.test(revision)
      : revision !== undefined &&
        (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)
  )
    return undefined;
  return {
    kind: typeof kind === "string" ? kind.slice(0, 64) : "node",
    ids: Array.isArray(ids) ? [...ids] : [],
    ...(typeof summary === "string" ? { summary: summary.slice(0, 400) } : {}),
    ...(sheetId !== undefined ? { sheetId } : {}),
    ...(typeof revision === "number" || typeof revision === "string" ? { revision } : {}),
  };
}

/** A task's saved window is history once its Agent has released the desktop. */
export function isFinishedAgentWindow(
  win: { openedBy?: "user" | "agent"; spaceId?: string },
  space: DesktopSpace | undefined,
): boolean {
  return (
    win.openedBy === "agent" &&
    !!space &&
    win.spaceId === space.spaceId &&
    !space.agent &&
    !!space.taskResult
  );
}

export interface DesktopSpace {
  spaceId: string;
  number: number;
  title: string;
  pinned: boolean;
  createdBy: "user" | "agent";
  /** Last conversation to work here, for navigation and resuming a task. */
  boundThreadId?: string;
  /** Optional task key scoped to the originating conversation. */
  taskId?: string;
  /** Final state of this desktop's own task, independent of later turns in the chat. */
  taskResult?: "completed" | "failed" | "interrupted" | "cancelled";
  boundBotId?: string;
  wallpaper?: string;
  windowIds?: string[];
  previewRev?: number;
  updatedAt: string;
  agent?: SpaceAgentState;
  liveContext?: SpaceLiveContext;
}

export interface DesktopHandback {
  /** Keep a draft stops this run and holds desktop writes until an explicit resume. */
  decision: "continue" | "draft" | "end";
  completedStep?: string;
  note?: string;
}

export type SpaceControlRequest = { expectedGeneration?: number } & (
  | { action: "take"; viewerId: string; label?: string }
  | ({ action: "release"; viewerId?: string; resume?: boolean } & Partial<DesktopHandback>)
);

export interface DesktopWindow {
  windowId: string;
  appId: string;
  title: string;
  target?: string; // object id inside the app, e.g. a document path
  /** The Space this window belongs to (defaults to DEFAULT_DESKTOP_SPACE_ID). */
  spaceId?: string;
  openedBy: "user" | "agent";
  openedAt: string;
  /** The bot whose run opened it: that bot's chat shows the window in its side panel. Not stored. */
  botId?: string;
  /** Event only. A background launch must not move the viewer. */
  activate?: boolean;
  /** The thread whose agent opened it. Not stored. */
  threadId?: string;
}
export interface DesktopState {
  icons: DesktopIcon[];
  windows: DesktopWindow[];
  spaces?: DesktopSpace[];
  activeSpaceId?: string;
  wallpaper?: string;
  widgets?: string[];
  /** City for the weather widget; the computer's egress location when unset. */
  weatherCity?: string;
  updatedAt: string;
}
export type DesktopEvent =
  // A revision is present only when ?apps=watch is supported and the app list is available.
  | { type: "state"; state: DesktopState; appsRevision?: string }
  | { type: "window-opened"; window: DesktopWindow }
  | { type: "window-closed"; windowId: string }
  | { type: "space-upserted"; space: DesktopSpace }
  | { type: "space-removed"; spaceId: string; activeSpaceId: string }
  | { type: "space-agent"; spaceId: string; agent: SpaceAgentState | null }
  | { type: "space-active"; spaceId: string };
