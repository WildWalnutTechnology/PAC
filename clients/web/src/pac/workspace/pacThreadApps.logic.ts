import { appWindowTitle } from "../appNames";
import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/shell";
import {
  spaceComputerDesktopId,
  type DesktopEvent,
  type DesktopState,
  type DesktopWindow,
  type InstalledApp,
} from "@t3tools/pac-contracts";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import type { RightPanelSurface } from "~/rightPanelStore";
import { entryKindOf, hasDesktopWindow, PAC_APP_IDS } from "../desktop/desktop.logic";
import {
  APP_DESKTOP_SURFACE,
  DEVICE_CONTROL_SURFACE,
  PROJECT_TASKS_SURFACE,
} from "./panelSurfaces";

export type PanelWindow = {
  appId: string;
  title: string;
  target?: string;
  agentWindowId?: string;
  /** One-shot, in-memory request. Never encode this in the saved panel target. */
  unlockUntil?: number;
};
type PanelApp = Extract<RightPanelSurface, { kind: "pac-app" }>;

export type AgentActivity = Pick<
  ThreadStructureTurnItem,
  "ordinal" | "type" | "status" | "toolNonExecutionKind" | "deferredWork"
> & {
  readonly completedAt?: ThreadStructureTurnItem["completedAt"];
  readonly id?: string;
  readonly toolName?: string | null;
  readonly input?: unknown;
  readonly output?: unknown;
};

/** The first live snapshot can contain history. Later snapshots may include a whole
 * tool call between renders, or expand older work below the previous ordinal. */
export function latestAgentWindow(
  items: readonly AgentActivity[],
  previous: number | null,
  threadId: string,
  state: DesktopState | undefined,
) {
  if (!state?.windows.length) return;
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (previous !== null && item.ordinal <= previous) break;
    if (item.type !== "dynamic_tool" || item.toolNonExecutionKind) continue;
    if (previous === null && item.status !== "running") continue;
    const window = windowForAgentAction(item, threadId, state);
    if (window) return window;
  }
}

/** Repeated app calls don't emit another window-opened event. Only raise an existing
 * window owned by this thread, leaving launches and document changes to the runtime. */
function windowForAgentAction(item: AgentActivity, threadId: string, state: DesktopState) {
  const name = item.toolName?.split(/__|\./).at(-1);
  const record = (value: unknown): Record<string, unknown> =>
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const input = record(item.input);
  const tool = name === "pac_call" ? input.name : name;
  if (typeof tool !== "string" || !tool.startsWith("pac_") || tool === "pac_computer_status")
    return;
  const args = name === "pac_call" ? record(input.arguments) : input;
  const target =
    args.docId ??
    args.documentId ??
    args.boardId ??
    args.fileId ??
    args.sheetId ??
    args.presentationId ??
    args.target ??
    (tool.startsWith("pac_paper_") ? args.id : undefined);
  const matches = state.windows.filter((win) => {
    const kind = entryKindOf(win.appId);
    if (kind !== "app" && kind !== "computer" && kind !== "browser") return false;
    if (typeof target === "string" && win.target !== target) return false;
    const prefix = win.appId.replace(/^(pac|custom)\./, "").replace(/[^a-z0-9]+/g, "_");
    if (!tool.startsWith(`pac_${prefix}_`)) return false;
    const space = state.spaces?.find((candidate) => candidate.spaceId === win.spaceId);
    if (space?.createdBy === "user" || win.openedBy !== "agent") return false;
    if (space?.agent && space.agent.status !== "running") return false;
    // A finished task retains its thread binding. An untargeted call may be starting a new task.
    if (space && !space.agent && !target) return false;
    const owner = space?.agent ? space.agent.threadId : (space?.boundThreadId ?? win.threadId);
    return owner === threadId;
  });
  if (matches.length === 1) return matches[0];
  const live = matches.filter((win) =>
    state.spaces?.some(
      (space) => space.spaceId === win.spaceId && space.agent?.threadId === threadId,
    ),
  );
  return live.length === 1 ? live[0] : undefined;
}

const SCREEN_SHOW_TOOL = "pac_link_screen_show";
// A third-party tool with a matching suffix must never consume a chat approval.
// Match the direct PAC tool and its T3 MCP wrappers, without display-label parsing.
const PAC_UNLOCK_TOOL =
  /^(?:(?:mcp__)?(?:t3(?:[-_]?code(?:[-_]direct)?)?|editor_t3_?code_[0-9a-f]{8})(?:__|\.))?(?:pac_call|pac_link_screen_show)$/u;
/** Only recent calls can still need a panel; older history was already shown or dismissed. */
const SCREEN_SHOW_SCAN = 40;

/** A finished pac_link_screen_show call: the device (and window) to show beside the chat. */
export interface AgentScreenShow {
  readonly id: string;
  /** The device id from the tool result, or the alias the Agent passed. */
  readonly device: string;
  readonly window?: string;
  readonly unlockRequested?: true;
}

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

function toolResult(output: unknown): Record<string, unknown> {
  if (typeof output === "string") {
    try {
      return recordOf(JSON.parse(output));
    } catch {
      return {};
    }
  }
  const record = recordOf(output);
  const content = Array.isArray(record.content) ? record.content : null;
  const text = content?.map(recordOf).find((part) => typeof part.text === "string")?.text;
  if (typeof text === "string") return toolResult(text);
  return typeof record.structuredContent === "object" && record.structuredContent !== null
    ? recordOf(record.structuredContent)
    : record;
}

/** Completed pac_link_screen_show calls among the latest items, oldest first. */
export function agentScreenShows(items: readonly AgentActivity[]): AgentScreenShow[] {
  const shows: AgentScreenShow[] = [];
  for (
    let index = items.length - 1;
    index >= Math.max(0, items.length - SCREEN_SHOW_SCAN);
    index--
  ) {
    const item = items[index]!;
    if (item.type !== "dynamic_tool" || item.status !== "completed" || !item.id) continue;
    const name = item.toolName?.split(/__|\./).at(-1);
    const input = recordOf(item.input);
    const tool = name === "pac_call" ? input.name : name;
    if (tool !== SCREEN_SHOW_TOOL) continue;
    const args = name === "pac_call" ? recordOf(input.arguments) : input;
    const result = toolResult(item.output);
    const device =
      typeof result.deviceId === "string" && result.deviceId
        ? result.deviceId
        : typeof args.device === "string"
          ? args.device.trim()
          : "";
    if (!device) continue;
    const resultWindow = recordOf(result.window).id;
    const window =
      typeof resultWindow === "number"
        ? String(resultWindow)
        : typeof args.window === "string" && args.window.trim()
          ? args.window.trim()
          : undefined;
    const unlockRequested =
      !item.toolNonExecutionKind &&
      PAC_UNLOCK_TOOL.test(item.toolName ?? "") &&
      recordOf(item.output).isError !== true &&
      result.isError !== true &&
      typeof args.device === "string" &&
      args.device.trim() !== "" &&
      args.window === undefined &&
      result.window === undefined &&
      args.requestUnlock === true &&
      result.shown === true &&
      result.unlockRequested === true &&
      result.deviceId === device;
    shows.unshift({
      id: item.id,
      device,
      ...(window === undefined ? {} : { window }),
      ...(unlockRequested ? { unlockRequested: true } : {}),
    });
  }
  return shows;
}

export function desktopPanelTitle(number?: number): string {
  const label = m(msg({ context: "PAC section name: the app desktop" })`Desktop`);
  return number === undefined ? label : `${label} ${number}`;
}

/** An app (PAC Docs, Sheets, a custom app…) gets its own panel tab that shows just its desktop
 * window, instead of the whole desktop with the window floating on it. */
export function isPanelAppTab(appId: string): boolean {
  return (
    appId !== APP_DESKTOP_SURFACE &&
    appId !== DEVICE_CONTROL_SURFACE &&
    appId !== PROJECT_TASKS_SURFACE &&
    appId !== PAC_APP_IDS.computer &&
    appId !== PAC_APP_IDS.browser
  );
}

/** The desktop, dedicated tools and one tab per app own panel tabs. An app tab retargets to the
 * latest document. Window requests are consumed once by the mounted surface, which knows the
 * cloud host even for a local chat. */
export function panelAppSurface(input: PanelWindow, current?: PanelApp): PanelApp {
  const { appId, title, target } = input;
  // One tab switches between a project's lists; the others open a tab per target.
  const oneTab = appId === PROJECT_TASKS_SURFACE;
  if (
    oneTab ||
    appId === DEVICE_CONTROL_SURFACE ||
    appId === PAC_APP_IDS.computer ||
    appId === PAC_APP_IDS.browser
  ) {
    return {
      kind: "pac-app",
      id: `pac-app:${appId}${oneTab || target === undefined ? "" : `:${encodeURIComponent(target)}`}`,
      appId,
      title,
      ...(target === undefined ? {} : { target }),
      ...(appId === DEVICE_CONTROL_SURFACE && input.unlockUntil !== undefined
        ? { pendingWindows: [input] }
        : {}),
    };
  }
  if (isPanelAppTab(appId)) {
    const request = { appId, title, ...(target === undefined ? {} : { target }) };
    // Agent windows already exist. Replaying them as user launches would switch the desktop.
    return {
      kind: "pac-app",
      id: `pac-app:${appId}`,
      ...request,
      ...(input.agentWindowId
        ? { agentWindowId: input.agentWindowId }
        : { pendingWindows: [request] }),
    };
  }
  const pending = current?.pendingWindows ?? [];
  return {
    kind: "pac-app",
    id: `pac-app:${APP_DESKTOP_SURFACE}`,
    appId: APP_DESKTOP_SURFACE,
    title,
    ...(pending.length ? { pendingWindows: pending } : {}),
  };
}

/**
 * The app a window-opened event opens in this thread's panel. The server only opens windows for
 * desktop apps, so a newly installed app can open before it appears in the client's cache.
 */
export function agentOpenedAppForThread(
  event: DesktopEvent,
  threadId: string,
  apps: ReadonlyArray<InstalledApp> | undefined,
): { appId: string; target?: string; title: string } | null {
  if (event.type !== "window-opened") return null;
  const window = event.window;
  if (window.threadId !== threadId || window.openedBy !== "agent") return null;
  const kind = entryKindOf(window.appId);
  if (kind === "create-app") {
    return { appId: window.appId, title: window.title };
  }
  if (kind === "browser" || kind === "computer") return dedicatedPanelWindow(window);
  if (kind !== "app") return null;
  const app = apps?.find((candidate) => candidate.id === window.appId);
  if (app !== undefined && !hasDesktopWindow(app)) return null;
  return {
    appId: window.appId,
    ...(window.target ? { target: window.target } : {}),
    title: appWindowTitle(window.appId, window.title),
  };
}

export function dedicatedPanelWindow(window: DesktopWindow): PanelWindow {
  const { appId, title, target, spaceId } = window;
  if (appId === PAC_APP_IDS.computer && (!spaceId || target !== spaceComputerDesktopId(spaceId))) {
    return { appId, title };
  }
  return { appId, title, ...(target ? { target } : {}) };
}
