import { isRemoteApp } from "../community";
/**
 * The desktop each computer last showed, kept outside React so it stays on screen while the
 * computer is offline (6.13 断网时桌面还在) and the rail's shortcuts can read the open windows.
 */
import { measureAppOperation } from "../analytics";
import {
  APPS,
  canonicalDesktopAppId,
  isFinishedAgentWindow,
  DEFAULT_DESKTOP_SPACE_ID,
  DESKTOP,
  type DesktopEvent,
  type DesktopSpace,
  type DesktopState,
  type DesktopWindow,
  type InstalledApp,
  type SpaceControlRequest,
  type SpaceLiveContext,
} from "@t3tools/pac-contracts";
import { deepEqual } from "@tanstack/react-router";
import { msg } from "gt-react";
import { useEffect, useEffectEvent } from "react";
import { create } from "zustand";

import { m } from "~/i18n/messages";
import { isPacApiError, PacApiError, type PacApi } from "../api";
import { currentPacApi } from "../cache/pacCache";
import { isPacWeb } from "../product";
import type { AppCenterSection } from "./appCenter.logic";
import { discardWarmApp, nativeAppMessage, needsNativeApp } from "./appWarmup";
import {
  hasLoadedPage,
  rememberClosedApp,
  validClosedApps,
  watchClosedApps,
  type ClosedAppWindow,
} from "./closedAppWindows";
import {
  applyDesktopEvent,
  buildDesktopTabs,
  DESKTOP_TAB,
  desktopApps,
  type DesktopTab,
  entryKindOf,
  findWindow,
  isSingleWindowApp,
  parseDesktopEvent,
  PAC_APP_IDS,
  sameDesktopWindow,
  windowMountKey,
} from "./desktop.logic";

import {
  type DesktopWindowPlacement,
  WINDOW_ARRANGEMENTS,
  WINDOW_SLOTS,
  type WindowArrangement,
  type WindowSlot,
} from "./desktopPlacement";
import { prepareVnc } from "./vncAccess";

interface SingleWindowIntent {
  readonly spaceId?: string;
  readonly appId: string;
  readonly windowId: string;
  readonly tab: DesktopTab | null;
  /** Existing sibling windows on an older runtime keep their own identities. */
  readonly siblings: readonly string[];
  readonly background?: boolean;
}

interface ParkedDesktop {
  readonly spaceId?: string;
  readonly maximized: readonly string[];
  readonly windows: readonly string[];
  readonly stack: readonly string[];
  readonly tiles: Readonly<Partial<Record<WindowSlot, string>>>;
  readonly split: number;
}

interface VirtualDesktops {
  readonly lastRemovedNumber?: number;
  readonly labels?: Readonly<Record<number, Pick<DesktopSpace, "title" | "pinned">>>;
  readonly current: number;
  readonly parked: Readonly<Record<number, ParkedDesktop>>;
}

// Never persist the connection that verified a snapshot or retain a closed API.
const leases = new WeakMap<PacApi, symbol>();
export function desktopLease(api: PacApi): symbol {
  const existing = leases.get(api);
  if (existing) return existing;
  const lease = Symbol();
  leases.set(api, lease);
  return lease;
}

export interface DesktopCache {
  readonly appsLease?: symbol;
  readonly stateLease?: symbol;
  /** Stable React keys for the lifetime of each window, including transfers between Spaces. */
  readonly mountKeys?: ReadonlyMap<string, string>;
  /** Local, short-lived render slots only. Never part of the shared desktop or saved layout. */
  readonly closedApps?: readonly ClosedAppWindow[];
  readonly desktops?: VirtualDesktops;
  readonly singleWindowIntents?: readonly SingleWindowIntent[];
  readonly state: DesktopState | undefined;
  readonly apps: ReadonlyArray<InstalledApp> | undefined;
  /** Restoring an open window or reconnecting must not undo a manual stop. */
  readonly stoppedApps?: readonly string[];
  readonly appsRevision?: string | undefined;
  readonly appsError?: string | null;
  readonly stateError?: string | null;
  /** DESKTOP_TAB or a window id. */
  readonly active: string;
  /** Visible windows from back to front, stable across optimistic window IDs. */
  readonly stack: readonly string[];
  readonly tiles: Readonly<Partial<Record<WindowSlot, string>>>;
  readonly split: number;
  readonly maximized: readonly string[];
  /** Windows the runtime refused (it does not know the built-in); shown on this device only. */
  readonly localWindows: ReadonlyArray<DesktopWindow>;
  /** The active section of the application center. */
  readonly appCenterSection: AppCenterSection | null;
  readonly appCenterSelectedId?: string | null;
  readonly appCenterRequested?: boolean;
  /** Local open of the Agent computer or its Chrome. Never saved with the layout. */
  readonly startComputer?: string | null;
  /** A launch belongs to one mounted window, never to the saved layout or another Space. */
  readonly browserLaunch?: {
    readonly windowKey: string;
    readonly sequence: number;
  };
}

export type { AppCenterSection } from "./appCenter.logic";

const EMPTY: DesktopCache = {
  state: undefined,
  apps: undefined,
  active: DESKTOP_TAB,
  stack: [],
  tiles: {},
  split: 50,
  maximized: [],
  localWindows: [],
  appCenterSection: null,
};

const STORAGE_KEY = "pac:desktop:last:v1";

const LAYOUT_PREFIX = "pac:desktop:layout:v1:";
const STOPPED_PREFIX = "pac:desktop:stopped:v1:";

// Saved layouts key windows by the serialized [appId, target] pair.
function restoredIdentity(id: string) {
  return id.replace(/^\["pac\.egress",/, '["pac.network",');
}

function restoredOrder(order: unknown, known: ReadonlyMap<string, DesktopTab>): string[] {
  if (!Array.isArray(order)) return [];
  const ids = order.filter((id): id is string => typeof id === "string").map(restoredIdentity);
  return [...new Set(ids.filter((id) => known.has(id)))];
}

function availableTiles(
  tiles: DesktopCache["tiles"] | undefined,
  known: ReadonlyMap<string, DesktopTab>,
): DesktopCache["tiles"] {
  const available: Partial<Record<WindowSlot, string>> = {};
  const used = new Set<string>();
  for (const slot of WINDOW_SLOTS) {
    const stored = tiles?.[slot];
    if (typeof stored !== "string") continue;
    const id = restoredIdentity(stored);
    if (!known.has(id) || used.has(id)) continue;
    available[slot] = id;
    used.add(id);
  }
  return available;
}

export const clampDesktopSplit = (value: number) => Math.max(25, Math.min(75, value));

const emptyDesk: ParkedDesktop = { maximized: [], windows: [], stack: [], tiles: {}, split: 50 };

export function virtualDesktopNumbers(cache: DesktopCache): number[] {
  if (cache.state?.spaces && cache.state.spaces.length > 0) {
    return cache.state.spaces.map((space) => space.number);
  }
  return [
    cache.desktops?.current ?? 1,
    ...Object.keys(cache.desktops?.parked ?? {}).map(Number),
  ].toSorted((a, b) => a - b);
}

/** Server-authoritative Spaces, or synthesized local desktops while offline / on an older runtime. */
export function desktopSpacesOf(cache: DesktopCache): DesktopSpace[] {
  if (cache.state?.spaces && cache.state.spaces.length > 0) {
    return cache.state.spaces;
  }
  const numbers = virtualDesktopNumbers(cache);
  return numbers
    .map((number): DesktopSpace => ({
      spaceId: number === 1 ? DEFAULT_DESKTOP_SPACE_ID : `space-${number}`,
      number,
      title: `Space ${number}`,
      pinned: false,
      ...cache.desktops?.labels?.[number],
      createdBy: "user",
      updatedAt: cache.state?.updatedAt ?? "",
    }))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned));
}

export function activeSpaceOf(cache: DesktopCache): DesktopSpace | undefined {
  const spaces = desktopSpacesOf(cache);
  if (cache.state?.spaces && cache.state.spaces.length > 0) {
    const activeId = cache.state.activeSpaceId ?? DEFAULT_DESKTOP_SPACE_ID;
    return spaces.find((space) => space.spaceId === activeId) ?? spaces[0];
  }
  const current = cache.desktops?.current ?? 1;
  return spaces.find((space) => space.number === current) ?? spaces[0];
}

/** User-owned virtual desktops shown in the left rail and desktop switcher (excludes agent task spaces). */
export function userDesktopSpacesOf(cache: DesktopCache): DesktopSpace[] {
  const spaces = desktopSpacesOf(cache);
  const userSpaces = spaces.filter((space) => space.createdBy !== "agent");
  return userSpaces.length > 0 ? userSpaces : spaces;
}

/** Active user-owned desktop for left-rail navigation; falls back to the default user desktop when an agent space is active. */
export function userActiveSpaceOf(cache: DesktopCache): DesktopSpace | undefined {
  const spaces = userDesktopSpacesOf(cache);
  if (cache.state?.spaces && cache.state.spaces.length > 0) {
    const activeId = cache.state.activeSpaceId ?? DEFAULT_DESKTOP_SPACE_ID;
    return (
      spaces.find((space) => space.spaceId === activeId) ??
      spaces.find((space) => space.spaceId === DEFAULT_DESKTOP_SPACE_ID) ??
      spaces[0]
    );
  }
  const current = cache.desktops?.current ?? 1;
  return spaces.find((space) => space.number === current) ?? spaces[0];
}

/** User-opened windows on the active user desktop for the left-rail dock (excludes agent-opened apps). */
export function userDesktopTabs(cache: DesktopCache, tabs = desktopTabsOf(cache)): DesktopTab[] {
  const space = userActiveSpaceOf(cache);
  const spaceTabs = space ? tabsForSpace(cache, space, tabs) : currentDesktopTabs(cache, tabs);
  return spaceTabs.filter((tab) => tab.openedBy !== "agent");
}

/** The panel can show a background window while a different task is on the desktop.
 * Never redirect its controls to a different window, even after a move or retarget. */
export function panelTaskSpace(
  cache: DesktopCache,
  app: { appId: string; target?: string; agentWindowId?: string },
  threadId: string | undefined,
): DesktopSpace | undefined {
  if (!app.agentWindowId || !threadId) return undefined;
  const win = cache.state?.windows.find((item) => item.windowId === app.agentWindowId);
  if (!win || win.openedBy !== "agent" || desktopWindowIdentity(win) !== desktopWindowIdentity(app))
    return undefined;
  const space = cache.state?.spaces?.find((item) => item.spaceId === win.spaceId);
  return space?.createdBy === "agent" && space.agent?.threadId === threadId ? space : undefined;
}

export function desktopAppearanceKey(computer: string, number = 1): string {
  return number === 1 ? computer : JSON.stringify(["virtual-desktop", computer, number]);
}

export function useDesktopAppearanceKey(computer: string | null) {
  return useDesktopStore((store) => {
    if (computer === null) return null;
    const cache = store.byComputer[computer];
    return desktopAppearanceKey(
      computer,
      cache && (activeSpaceOf(cache)?.number ?? cache.desktops?.current),
    );
  });
}

function parkedOwner(cache: DesktopCache, identity: string) {
  return Object.entries(cache.desktops?.parked ?? {}).find(([, desk]) =>
    desk.windows.includes(identity),
  )?.[0];
}

export function currentDesktopTabs(cache: DesktopCache, tabs = desktopTabsOf(cache)) {
  if (cache.state?.spaces && cache.state.spaces.length > 0) {
    const activeId = cache.state.activeSpaceId ?? DEFAULT_DESKTOP_SPACE_ID;
    return tabs.filter((tab) => (tab.spaceId ?? DEFAULT_DESKTOP_SPACE_ID) === activeId);
  }
  return tabs.filter((tab) => !parkedOwner(cache, desktopWindowIdentity(tab)));
}

export function tabsForSpace(
  cache: DesktopCache,
  space: DesktopSpace,
  tabs = desktopTabsOf(cache),
): DesktopTab[] {
  if (cache.state?.spaces?.length) {
    return tabs.filter((tab) => (tab.spaceId ?? DEFAULT_DESKTOP_SPACE_ID) === space.spaceId);
  }
  if ((cache.desktops?.current ?? 1) === space.number) return currentDesktopTabs(cache, tabs);
  const parked = cache.desktops?.parked[space.number];
  return parked ? tabs.filter((tab) => parked.windows.includes(desktopWindowIdentity(tab))) : [];
}

function currentLayout(cache: DesktopCache, tabs = currentDesktopTabs(cache)): ParkedDesktop {
  return {
    windows: tabs.map(desktopWindowIdentity),
    stack: cache.stack,
    split: cache.split,
    tiles: cache.tiles,
    maximized: cache.maximized,
  };
}

function presentLayout(
  cache: DesktopCache,
  desktops: VirtualDesktops,
  scene: ParkedDesktop,
  tabs: DesktopTab[],
): DesktopCache {
  return {
    ...cache,
    desktops,
    stack: scene.stack,
    tiles: scene.tiles,
    split: scene.split,
    maximized: scene.maximized,
    active:
      tabs.find((tab) => desktopWindowIdentity(tab) === scene.stack.at(-1))?.id ?? DESKTOP_TAB,
    appCenterRequested: false,
  };
}

/** Only the presentation changes. All windows still belong to the same running computer. */
function switchDesk(cache: DesktopCache, number: number, destination: ParkedDesktop): DesktopCache {
  const current = cache.desktops?.current ?? 1;
  const parked = { ...cache.desktops?.parked, [current]: currentLayout(cache) };
  delete parked[number];
  return presentLayout(
    cache,
    { ...cache.desktops, current: number, parked },
    destination,
    desktopTabsOf(cache),
  );
}

/** updateDesktop reconciles both local requests and remote active-space events in one place. */
function focusSpaceWindows(cache: DesktopCache, spaceId: string): DesktopCache {
  if (!cache.state?.spaces?.some((item) => item.spaceId === spaceId)) return cache;
  return { ...cache, state: { ...cache.state, activeSpaceId: spaceId } };
}

// Local desktop numbers also identify per-desktop wallpapers and Dock pins.
function nextDesktopNumber(cache: DesktopCache) {
  return Math.max(virtualDesktopNumbers(cache).at(-1)!, cache.desktops?.lastRemovedNumber ?? 0) + 1;
}

export function createVirtualDesktop(key: string) {
  updateDesktop(key, (cache) => switchDesk(cache, nextDesktopNumber(cache), emptyDesk));
}

export function selectVirtualDesktop(key: string, number: number) {
  updateDesktop(key, (cache) => {
    const serverSpace = cache.state?.spaces?.find((space) => space.number === number);
    if (serverSpace) return focusSpaceWindows(cache, serverSpace.spaceId);
    const destination = cache.desktops?.parked[number];
    return destination ? switchDesk(cache, number, destination) : cache;
  });
}

export async function createDesktopSpace(
  api: PacApi | null,
  key: string,
  input?: { title?: string; pinned?: boolean; activate?: boolean },
): Promise<DesktopSpace | undefined> {
  const cached = desktopCacheOf(key);
  if (!cached.state?.spaces?.length && (!api || cached.state || cached.desktops)) {
    const number = nextDesktopNumber(cached);
    updateDesktop(key, (cache) => {
      const current = cache.desktops?.current ?? 1;
      const labels = {
        ...cache.desktops?.labels,
        [number]: {
          title: input?.title?.trim() || `Space ${number}`,
          pinned: input?.pinned ?? false,
        },
      };
      const parked = { ...cache.desktops?.parked, [number]: emptyDesk };
      const next = { ...cache, desktops: { ...cache.desktops, current, labels, parked } };
      return input?.activate === false ? next : switchDesk(next, number, emptyDesk);
    });
    return desktopSpacesOf(desktopCacheOf(key)).find((space) => space.number === number);
  }
  if (!api) throw new Error("Desktop offline");
  const created = await api.post<DesktopSpace>(DESKTOP.spaces, {
    ...(input?.title ? { title: input.title } : {}),
    ...(input?.pinned !== undefined ? { pinned: input.pinned } : {}),
    activate: input?.activate ?? true,
  });
  updateDesktop(key, (cache) => {
    const result = applyDesktopEvent(cache.state, { type: "space-upserted", space: created });
    const next: DesktopCache = result ? { ...cache, state: result.state } : cache;
    return input?.activate === false ? next : focusSpaceWindows(next, created.spaceId);
  });
  persist();
  return created;
}

export async function selectDesktopSpace(
  api: PacApi | null,
  key: string,
  spaceId: string,
): Promise<void> {
  const cached = desktopCacheOf(key);
  if (!cached.state?.spaces?.length) {
    const localSpace = desktopSpacesOf(cached).find((space) => space.spaceId === spaceId);
    if (localSpace) selectVirtualDesktop(key, localSpace.number);
    return;
  }
  updateDesktop(key, (cache) => focusSpaceWindows(cache, spaceId));
  persist();
  if (!api) return;
  await api.put(DESKTOP.activeSpace, { spaceId }).catch(() => undefined);
}

export async function updateDesktopSpace(
  api: PacApi | null,
  key: string,
  spaceId: string,
  patch: { title?: string; pinned?: boolean; boundThreadId?: string | null },
): Promise<DesktopSpace | undefined> {
  const cached = desktopCacheOf(key);
  if (!cached.state?.spaces?.length) {
    const space = requireSpace(cached, spaceId);
    const label = {
      title: patch.title?.trim() || space.title,
      pinned: patch.pinned ?? space.pinned,
    };
    updateDesktop(key, (cache) => ({
      ...cache,
      desktops: {
        ...cache.desktops,
        current: cache.desktops?.current ?? 1,
        parked: cache.desktops?.parked ?? {},
        labels: { ...cache.desktops?.labels, [space.number]: label },
      },
    }));
    return { ...space, ...label };
  }
  if (!api) throw new Error("Desktop offline");
  const updated = await api.patch<DesktopSpace>(DESKTOP.space(spaceId), patch);
  updateDesktop(key, (cache) => {
    const result = applyDesktopEvent(cache.state, { type: "space-upserted", space: updated });
    return result ? { ...cache, state: result.state } : cache;
  });
  persist();
  return updated;
}

function requireSpace(cache: DesktopCache, id: string) {
  const space = desktopSpacesOf(cache).find((item) => item.spaceId === id);
  if (!space) throw new Error("Unknown desktop");
  return space;
}

function transferConflicts(
  cache: DesktopCache,
  from: DesktopSpace,
  to: DesktopSpace,
  moving: DesktopTab[],
) {
  if (from.spaceId === to.spaceId) throw new Error("Choose another desktop");
  if (from.agent || to.agent)
    throw Object.assign(new Error("Desktop in use"), { code: "space_busy" });
  if (
    moving.some(
      (tab) =>
        isOpeningWindow(tab.id) ||
        cache.singleWindowIntents?.some((intent) => intent.windowId === tab.id),
    )
  ) {
    throw new Error("Window opening");
  }
  const occupied = new Set(tabsForSpace(cache, to).map(desktopWindowIdentity));
  return moving.filter((tab) => occupied.has(desktopWindowIdentity(tab)));
}

function rejectDuplicates(duplicates: DesktopTab[]) {
  if (duplicates.length) {
    throw Object.assign(new Error("Window already open on destination desktop"), {
      code: "window_conflict",
    });
  }
}

/** On legacy computers ownership is local; never send a destructive close or delete request. */
function transferLocally(
  cache: DesktopCache,
  from: DesktopSpace,
  to: DesktopSpace,
  moving: DesktopTab[],
  remove: boolean,
) {
  const current = cache.desktops?.current ?? 1;
  const parked = { ...cache.desktops?.parked, [current]: currentLayout(cache) };
  const source = parked[from.number]!;
  const target = parked[to.number]!;
  const moved = new Set(moving.map(desktopWindowIdentity));
  const keep = (id: string) => !moved.has(id);
  const labels = { ...cache.desktops?.labels };
  if (remove) {
    delete parked[from.number];
    delete labels[from.number];
  } else {
    parked[from.number] = {
      ...source,
      windows: source.windows.filter(keep),
      stack: source.stack.filter(keep),
      maximized: source.maximized.filter(keep),
      tiles: Object.fromEntries(Object.entries(source.tiles).filter(([, id]) => keep(id))),
    };
  }
  parked[to.number] = {
    ...target,
    windows: [...target.windows, ...moved],
    stack: [...source.stack.filter((id) => moved.has(id)), ...target.stack],
    maximized: [...target.maximized, ...source.maximized.filter((id) => moved.has(id))],
  };
  const number = remove && current === from.number ? to.number : current;
  const visible = parked[number]!;
  delete parked[number];
  const lastRemovedNumber = Math.max(
    cache.desktops?.lastRemovedNumber ?? 0,
    remove ? from.number : 0,
  );
  return presentLayout(
    cache,
    { current: number, parked, labels, lastRemovedNumber },
    visible,
    desktopTabsOf(cache),
  );
}

function unsupportedMigration(error: unknown) {
  return (
    isPacApiError(error) && (error.status === 404 || error.status === 405 || error.status === 501)
  );
}

function migrationError() {
  return Object.assign(new Error("Desktop migration is unavailable"), {
    code: "migration_unsupported",
  });
}

export async function moveDesktopWindowToSpace(
  api: PacApi | null,
  key: string,
  windowId: string,
  toSpaceId: string,
): Promise<void> {
  const cache = desktopCacheOf(key);
  const to = requireSpace(cache, toSpaceId);
  const tabs = desktopTabsOf(cache);
  const tab = tabs.find((item) => item.id === windowId);
  const from = desktopSpacesOf(cache).find((space) =>
    tabsForSpace(cache, space, tabs).some((item) => item.id === windowId),
  );
  if (!tab || !from) throw new Error("Unknown desktop window");
  rejectDuplicates(transferConflicts(cache, from, to, [tab]));
  if (!cache.state?.spaces?.length) {
    updateDesktop(key, (current) => transferLocally(current, from, to, [tab], false));
    return;
  }
  if (tab.local) {
    updateDesktop(key, (current) => ({
      ...current,
      localWindows: current.localWindows.map((window) =>
        window.windowId === windowId ? { ...window, spaceId: toSpaceId } : window,
      ),
    }));
    return;
  }
  if (!api) throw new Error("Desktop offline");
  const result = await api
    .post<{ state: DesktopState }>(DESKTOP.moveWindow(windowId), { spaceId: toSpaceId })
    .catch((error: unknown) => {
      throw unsupportedMigration(error) ? migrationError() : error;
    });
  if (
    !result?.state?.windows?.some(
      (window) =>
        window.windowId === windowId && (window.spaceId ?? DEFAULT_DESKTOP_SPACE_ID) === toSpaceId,
    )
  )
    throw migrationError();
  updateDesktop(key, (current) => {
    // The SSE snapshot can arrive first, followed by newer opens, closes or selections.
    const moved = current.state?.windows.find((window) => window.windowId === windowId);
    if (!moved || (moved.spaceId ?? DEFAULT_DESKTOP_SPACE_ID) !== from.spaceId) return current;
    return { ...current, state: result.state };
  });
  persist();
}

export async function removeDesktopSpace(
  api: PacApi | null,
  key: string,
  spaceId: string,
  destinationId: string,
  approvedDuplicates?: readonly DesktopTab[],
): Promise<void> {
  // Recheck both desktops after each asynchronous close. A new or retargeted
  // window was never part of the user's confirmation.
  if (approvedDuplicates?.length) {
    if (!api) throw new Error("Desktop offline");
    for (const approved of approvedDuplicates) {
      const current = desktopCacheOf(key);
      const source = requireSpace(current, spaceId);
      const destination = requireSpace(current, destinationId);
      const duplicates = transferConflicts(
        current,
        source,
        destination,
        tabsForSpace(current, source),
      );
      if (
        duplicates.some(
          (tab) =>
            tab.id === approved.id &&
            desktopWindowIdentity(tab) === desktopWindowIdentity(approved),
        )
      ) {
        await closeDesktopWindow({ api, key, windowId: approved.id });
      }
    }
  }
  const cache = desktopCacheOf(key);
  const from = requireSpace(cache, spaceId);
  const to = requireSpace(cache, destinationId);
  const moving = tabsForSpace(cache, from);
  rejectDuplicates(transferConflicts(cache, from, to, moving));
  if (!cache.state?.spaces?.length) {
    updateDesktop(key, (current) => transferLocally(current, from, to, moving, true));
    return;
  }
  if (!api) throw new Error("Desktop offline");
  // A fallback DELETE can race a window opening on another client. Never emulate migration.
  const result = await api
    .post<{ state: DesktopState }>(DESKTOP.migrateSpace(spaceId), {
      destinationSpaceId: destinationId,
    })
    .catch((error: unknown) => {
      throw unsupportedMigration(error) ? migrationError() : error;
    });
  const state = result?.state;
  if (
    !state?.spaces?.some((space) => space.spaceId === destinationId) ||
    state.spaces.some((space) => space.spaceId === spaceId) ||
    !Array.isArray(state.windows) ||
    moving.some(
      (tab) =>
        !tab.local &&
        !state.windows.some(
          (w) => w.windowId === tab.id && (w.spaceId ?? DEFAULT_DESKTOP_SPACE_ID) === destinationId,
        ),
    )
  )
    throw migrationError();
  updateDesktop(key, (current) => ({
    ...current,
    state: current.state?.spaces?.some((space) => space.spaceId === spaceId)
      ? state
      : current.state,
    localWindows: current.localWindows.map((window) =>
      (window.spaceId ?? DEFAULT_DESKTOP_SPACE_ID) === spaceId
        ? { ...window, spaceId: destinationId }
        : window,
    ),
  }));
  persist();
}

export async function setSpaceControlAction(
  api: PacApi | null,
  key: string,
  spaceId: string,
  request: SpaceControlRequest,
): Promise<DesktopSpace | undefined> {
  if (!api) return undefined;
  const updated = await api.post<DesktopSpace>(DESKTOP.spaceControl(spaceId), request);
  updateDesktop(key, (cache) => {
    const current = cache.state?.spaces?.find((space) => space.spaceId === spaceId);
    if (
      request.expectedGeneration !== undefined &&
      current?.agent?.generation !== request.expectedGeneration
    ) {
      return cache;
    }
    const result = applyDesktopEvent(cache.state, { type: "space-upserted", space: updated });
    return result ? { ...cache, state: result.state } : cache;
  });
  return updated;
}

export async function stopSpaceTask(
  api: PacApi | null,
  key: string,
  spaceId: string,
  expectedGeneration: number,
): Promise<void> {
  if (!api) return;
  const response = await api.post<{ ok: boolean; space?: DesktopSpace }>(
    DESKTOP.spaceStop(spaceId),
    { expectedGeneration },
  );
  if (response.space) {
    updateDesktop(key, (cache) => {
      const current = cache.state?.spaces?.find((space) => space.spaceId === spaceId);
      if (current?.agent?.generation !== expectedGeneration) return cache;
      const result = applyDesktopEvent(cache.state, {
        type: "space-upserted",
        space: response.space!,
      });
      return result ? { ...cache, state: result.state } : cache;
    });
  }
}

export async function reportSpaceLiveContext(
  api: PacApi | null,
  spaceId: string,
  context: Omit<SpaceLiveContext, "updatedAt">,
): Promise<void> {
  if (!api) return;
  await api.put(DESKTOP.spaceContext(spaceId), context).catch(() => undefined);
}

export async function uploadSpacePreview(
  api: PacApi | null,
  spaceId: string,
  dataUrl: string,
): Promise<void> {
  if (!api || !dataUrl.startsWith("data:image/")) return;
  try {
    const blob = await fetch(dataUrl).then((r) => r.blob());
    await api.request("PUT", DESKTOP.spacePreview(spaceId), {
      headers: { "content-type": blob.type || "image/jpeg" },
      body: blob,
    });
  } catch {
    // preview uploads are best-effort
  }
}

function restoreVirtualDesktops(
  saved: VirtualDesktops | undefined,
  tabs: DesktopTab[],
  spaces?: DesktopSpace[],
) {
  if (!saved || !Number.isSafeInteger(saved.current) || saved.current < 1 || !saved.parked) return;
  const parked: Record<number, ParkedDesktop> = {};
  const assigned = new Set<string>();
  const labels: Record<number, Pick<DesktopSpace, "title" | "pinned">> = {};
  for (const [key, label] of Object.entries(saved.labels ?? {})) {
    if (typeof label?.title === "string" && typeof label.pinned === "boolean")
      labels[Number(key)] = label;
  }
  for (const [key, scene] of Object.entries(saved.parked)) {
    const number = Number(key);
    if (!Number.isSafeInteger(number) || number < 1 || number === saved.current || !scene) continue;
    const space = spaces?.find((item) => item.number === number);
    if (spaces?.length && (!space || (scene.spaceId && scene.spaceId !== space.spaceId))) continue;
    const known = new Map(
      tabs
        .filter((tab) => !space || (tab.spaceId ?? DEFAULT_DESKTOP_SPACE_ID) === space.spaceId)
        .map((tab) => [desktopWindowIdentity(tab), tab]),
    );
    const windows = new Map<string, DesktopTab>();
    for (const id of restoredOrder(scene.windows, known)) {
      const tab = known.get(id);
      if (tab && (space || !assigned.has(id))) {
        windows.set(id, tab);
        assigned.add(id);
      }
    }
    parked[number] = {
      ...(space && { spaceId: space.spaceId }),
      maximized: restoredOrder(scene.maximized, windows),
      windows: [...windows.keys()],
      stack: restoredOrder(scene.stack, windows),
      tiles: availableTiles(scene.tiles, windows),
      split: Number.isFinite(scene.split) ? clampDesktopSplit(scene.split) : 50,
    };
  }
  const lastRemovedNumber = saved.lastRemovedNumber ?? 0;
  return {
    current: saved.current,
    parked,
    labels,
    ...(Number.isSafeInteger(lastRemovedNumber) && lastRemovedNumber > 0 && { lastRemovedNumber }),
  };
}

function restoreLayout(cache: DesktopCache, raw: string): DesktopCache {
  const saved = JSON.parse(raw) as Partial<DesktopCache> | null;
  if (!saved) return cache;
  const localWindows = Array.isArray(saved.localWindows)
    ? saved.localWindows.filter(
        (w) =>
          typeof w?.windowId === "string" &&
          w.windowId.startsWith("local:") &&
          typeof w.appId === "string" &&
          typeof w.title === "string" &&
          (w.target === undefined || typeof w.target === "string"),
      )
    : [];
  const tabs = buildDesktopTabs(cache.state?.windows ?? [], localWindows);
  const desktops = restoreVirtualDesktops(saved.desktops, tabs, cache.state?.spaces);
  const shown = currentDesktopTabs({ ...cache, ...(desktops && { desktops }) }, tabs);
  const visible = new Map(shown.map((tab) => [desktopWindowIdentity(tab), tab]));
  const stack = restoredOrder(saved.stack, visible);
  const front = stack.at(-1);
  return {
    ...cache,
    ...(desktops && { desktops }),
    localWindows,
    stack,
    tiles: availableTiles(saved.tiles, visible),
    maximized: restoredOrder(saved.maximized, visible),
    split:
      typeof saved.split === "number" && Number.isFinite(saved.split)
        ? clampDesktopSplit(saved.split)
        : 50,
    active: visible.get(front ?? "")?.id ?? DESKTOP_TAB,
  };
}

export function readStoredDesktops(): Record<string, DesktopCache> {
  const result: Record<string, DesktopCache> = Object.create(null);
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}");
    for (const [key, value] of Object.entries(parsed ?? {}) as [string, Partial<DesktopCache>][]) {
      if (value)
        result[key] = {
          ...EMPTY,
          state: value.state,
          apps: value.apps && desktopApps(value.apps),
        };
    }
    for (const storageKey of Object.keys(window.localStorage)) {
      if (storageKey.startsWith(STOPPED_PREFIX)) {
        const key = storageKey.slice(STOPPED_PREFIX.length);
        const stoppedApps = readStoppedApps(key);
        if (stoppedApps) result[key] = { ...(result[key] ?? EMPTY), stoppedApps };
        continue;
      }
      if (!storageKey.startsWith(LAYOUT_PREFIX)) continue;
      const key = storageKey.slice(LAYOUT_PREFIX.length);
      try {
        result[key] = restoreLayout(
          result[key] ?? EMPTY,
          window.localStorage.getItem(storageKey) ?? "null",
        );
      } catch {
        // A damaged layout belongs only to this computer.
      }
    }
  } catch {
    // A restricted browser may have no local storage.
  }
  return result;
}

export const useDesktopStore = create<{ readonly byComputer: Record<string, DesktopCache> }>(
  () => ({ byComputer: typeof window === "undefined" ? {} : readStoredDesktops() }),
);

function persist() {
  try {
    const byComputer = useDesktopStore.getState().byComputer;
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(
        Object.fromEntries(
          Object.entries(byComputer).map(([key, value]) => [
            key,
            { state: value.state, apps: value.apps },
          ]),
        ),
      ),
    );
  } catch {
    // The last desktop stays in memory for this session.
  }
}

export function desktopCacheOf(key: string): DesktopCache {
  return useDesktopStore.getState().byComputer[key] ?? EMPTY;
}

/** Show the latest click while keeping shared state authoritative for retry and rollback. */
export function desktopTabsOf(cache: DesktopCache): DesktopTab[] {
  let tabs = buildDesktopTabs(cache.state?.windows ?? [], cache.localWindows);
  for (const intent of cache.singleWindowIntents ?? []) {
    const index = tabs.findIndex((tab) => tab.id === intent.windowId);
    tabs = tabs.filter(
      (tab) =>
        tab.appId !== intent.appId ||
        (tab.spaceId ?? DEFAULT_DESKTOP_SPACE_ID) !==
          (intent.spaceId ?? DEFAULT_DESKTOP_SPACE_ID) ||
        intent.siblings.includes(tab.id),
    );
    if (intent.tab) tabs.splice(index < 0 ? tabs.length : index, 0, intent.tab);
  }
  return tabs;
}

export function finishedTaskWindow(cache: DesktopCache, tab: DesktopTab): boolean {
  return (
    tab.openedBy === "agent" &&
    isFinishedAgentWindow(
      tab,
      cache.state?.spaces?.find((space) => space.spaceId === tab.spaceId),
    )
  );
}

export function discardClosedPages(key: string, appId: string) {
  if (!desktopCacheOf(key).closedApps?.some((page) => page.tab.appId === appId)) return;
  updateDesktop(key, (cache) => ({
    ...cache,
    closedApps: (cache.closedApps ?? []).filter((page) => page.tab.appId !== appId),
  }));
}

export function useDesktopWindowSlots(
  key: string,
  api: PacApi | null,
  cache: DesktopCache,
  tabs: readonly DesktopTab[],
  snapshot: boolean,
) {
  const closedApps = !snapshot && api ? cache.closedApps : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expire hidden documents and respond to changes in local memory while the desktop is idle
  useEffect(() => {
    if (!closedApps) return;
    return watchClosedApps(closedApps, (keep) => {
      updateDesktop(key, (current) =>
        current.closedApps === closedApps ? { ...current, closedApps: keep } : current,
      );
    });
  }, [closedApps, key]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a closed document belongs to this renderer and connection only
  useEffect(() => {
    if (snapshot || !api) return;
    return () => {
      if (desktopCacheOf(key).closedApps?.length)
        updateDesktop(key, (current) => ({ ...current, closedApps: [] }));
    };
  }, [api, snapshot, key]);

  const slots = tabs.map((tab, index) => ({
    tab,
    index,
    windowKey: cache.mountKeys?.get(tab.id) ?? windowMountKey(tab, tabs, cache.apps),
    parked: undefined,
  }));
  const parked = (closedApps ?? []).flatMap((entry) => {
    if (!api || !hasLoadedPage(api, entry)) return [];
    const discard = () =>
      updateDesktop(key, (current) => ({
        ...current,
        closedApps: (current.closedApps ?? []).filter((item) => item !== entry),
      }));
    return [{ tab: entry.tab, windowKey: entry.windowKey, index: 0, parked: { discard } }];
  });
  // Moving an iframe in the DOM reloads its document even with stable React keys.
  // Keep DOM order independent of the runtime's window list and use z-index for focus.
  return [...slots, ...parked].toSorted((a, b) =>
    a.windowKey < b.windowKey ? -1 : a.windowKey > b.windowKey ? 1 : 0,
  );
}

/**
 * A window that switched targets (a single-window app) keeps its place: stack, tiles, maximized
 * and page tabs follow it from its old identity to its new one.
 */
function followRetargetedWindows(
  previous: DesktopTab[],
  tabs: DesktopTab[],
  next: DesktopCache,
): DesktopCache {
  // Legacy desktops partition a single set of window identities.
  const before = new Map(previous.map((tab) => [tab.id, desktopWindowIdentity(tab)]));
  const moved = new Map<string, string>();
  for (const tab of tabs) {
    const old = before.get(tab.id);
    const now = desktopWindowIdentity(tab);
    if (old !== undefined && old !== now) moved.set(old, now);
  }
  if (moved.size === 0) return next;
  const follow = (id: string) => moved.get(id) ?? id;
  return {
    ...next,
    ...(next.desktops && {
      desktops: {
        ...next.desktops,
        parked: Object.fromEntries(
          Object.entries(next.desktops.parked).map(([number, scene]) => [
            number,
            {
              ...scene,
              windows: scene.windows.map(follow),
              maximized: scene.maximized.map(follow),
              stack: scene.stack.map(follow),
              tiles: Object.fromEntries(
                Object.entries(scene.tiles).map(([slot, id]) => [slot, follow(id)]),
              ),
            },
          ]),
        ),
      },
    }),
    stack: next.stack.map(follow),
    maximized: next.maximized.map(follow),
    tiles: Object.fromEntries(
      Object.entries(next.tiles).map(([slot, id]) => [slot, id === undefined ? id : follow(id)]),
    ),
  };
}

/** Layouts are per Space: two desktops may have the same document open independently.
 * Match windows by runtime id for transfers/retargets and by identity for opening acknowledgements. */
function syncSpaceLayouts(
  previous: DesktopCache,
  next: DesktopCache,
  tabs: DesktopTab[],
  before: DesktopTab[],
): DesktopCache {
  const active = activeSpaceOf(next)!;
  const oldActive = activeSpaceOf(previous)!;
  const switched = oldActive.spaceId !== active.spaceId || (!previous.state && !!active.agent);
  const oldLayouts = new Map<string, ParkedDesktop>();
  for (const scene of Object.values(previous.desktops?.parked ?? {})) {
    if (scene.spaceId) oldLayouts.set(scene.spaceId, scene);
  }
  oldLayouts.set(oldActive.spaceId, currentLayout(previous, currentDesktopTabs(previous, before)));
  const previousById = new Map(before.map((tab) => [tab.id, tab]));
  const parked: Record<number, ParkedDesktop> = {};
  let result = next;
  for (const space of next.state!.spaces!) {
    const members = tabsForSpace(next, space, tabs);
    const shown = active.spaceId === space.spaceId;
    const previousScene = oldLayouts.get(space.spaceId);
    const scene = shown && !switched ? currentLayout(next, members) : (previousScene ?? emptyDesk);
    const moved = new Map<string, string>();
    const windows = members.map(desktopWindowIdentity);
    const incoming: string[] = [];
    const maximized: string[] = [];
    for (const member of members) {
      const old = previousById.get(member.id);
      const id = desktopWindowIdentity(member);
      const owner = old && (old.spaceId ?? DEFAULT_DESKTOP_SPACE_ID);
      if (old && owner && owner !== space.spaceId) {
        const source = oldLayouts.get(owner);
        if (!source || source.stack.includes(desktopWindowIdentity(old))) incoming.push(id);
        if (source?.maximized.includes(desktopWindowIdentity(old))) maximized.push(id);
      } else if (old && previousScene) {
        moved.set(desktopWindowIdentity(old), id);
      } else if ((!shown || switched) && !previousScene?.windows.includes(id)) {
        incoming.push(id);
      }
    }
    const follow = (id: string) => moved.get(id) ?? id;
    const valid = (id: string) => windows.includes(id);
    const stack = [...new Set([...incoming, ...scene.stack.map(follow).filter(valid)])];
    const layout: ParkedDesktop = {
      spaceId: space.spaceId,
      windows,
      split: scene.split,
      stack,
      maximized: [...new Set([...maximized, ...scene.maximized.map(follow).filter(valid)])],
      tiles: Object.fromEntries(
        Object.entries(scene.tiles)
          .map(([slot, id]) => [slot, follow(id)] as const)
          .filter(([, id]) => valid(id)),
      ),
    };
    if (!shown) {
      parked[space.number] = layout;
      continue;
    }
    const front = members.find((tab) => desktopWindowIdentity(tab) === stack.at(-1));
    const agent =
      space.agent?.status === "takeover"
        ? undefined
        : members.find(
            (tab) =>
              tab.id === space.agent?.activeWindowId && stack.includes(desktopWindowIdentity(tab)),
          );
    const requested =
      next.active !== previous.active && members.find((tab) => tab.id === next.active);
    const focus = switched
      ? ((requested || agent || front)?.id ?? DESKTOP_TAB)
      : next.active === DESKTOP_TAB && incoming.length
        ? (front?.id ?? DESKTOP_TAB)
        : next.active;
    result = {
      ...next,
      stack,
      maximized: layout.maximized,
      tiles: layout.tiles,
      split: layout.split,
      active: focus,
      ...(switched && { appCenterRequested: false }),
    };
  }
  return { ...result, desktops: { current: active.number, parked } };
}

function uniqueWindowKey(base: string, used: ReadonlySet<string>) {
  let key = base;
  while (used.has(key)) key += ":new";
  return key;
}

/** A moved window retains its original React key. New copies on the source desktop
 * and optimistic acknowledgements must not reuse that mounted tree. */
function retainMountKeys(
  previous: DesktopCache,
  before: DesktopTab[],
  tabs: DesktopTab[],
  reusable: readonly ClosedAppWindow[] | undefined,
) {
  const old = new Map<string, string>();
  const opening = new Map<string, string>();
  for (const tab of before) {
    const base = windowMountKey(tab, before, previous.apps);
    const mounted = previous.mountKeys?.get(tab.id) ?? base;
    old.set(tab.id, mounted);
    if (isOpeningWindow(tab.id)) opening.set(base, mounted);
  }
  const retained = new Map<string, string>();
  for (const tab of tabs) {
    const key = old.get(tab.id) ?? opening.get(windowMountKey(tab, tabs, previous.apps));
    if (key) retained.set(tab.id, key);
  }
  // Reserve even expired slots until React has removed their documents. A window
  // moved between Spaces can still have a key from the desktop it came from.
  const used = new Set(retained.values());
  for (const closed of previous.closedApps ?? []) used.add(closed.windowKey);
  for (const tab of tabs) {
    if (retained.has(tab.id)) continue;
    const base = windowMountKey(tab, tabs, previous.apps);
    const page = reusable?.find(
      ({ tab: closed }) => windowMountKey(closed, [closed], previous.apps) === base,
    );
    const key = page?.windowKey ?? uniqueWindowKey(base, used);
    used.add(key);
    retained.set(tab.id, key);
  }
  return retained;
}

export function updateDesktop(key: string, change: (cache: DesktopCache) => DesktopCache): void {
  const initial = desktopCacheOf(key);
  useDesktopStore.setState((store) => {
    const previous = store.byComputer[key] ?? EMPTY;
    const changed = change(previous);
    if (changed === previous) return store;
    let next = settleOpeningWindows(changed);
    const before = desktopTabsOf(previous);
    const all = desktopTabsOf(next);
    if (next.state?.spaces?.length) {
      next = syncSpaceLayouts(previous, next, all, before);
    } else {
      next = followRetargetedWindows(before, all, next);
      const desktops = restoreVirtualDesktops(next.desktops, all);
      if (desktops) next = { ...next, desktops };
    }
    const tabs = currentDesktopTabs(next, all);
    const byIdentity = new Map(tabs.map((tab) => [desktopWindowIdentity(tab), tab]));
    const stack = next.stack.filter((id) => byIdentity.has(id));
    const selected = tabs.find((tab) => tab.id === next.active);
    if (next.startComputer && (!selected || next.startComputer !== desktopWindowIdentity(selected)))
      next = { ...next, startComputer: null };
    if (selected) {
      const id = desktopWindowIdentity(selected);
      next = { ...next, stack: [...stack.filter((item) => item !== id), id] };
    } else {
      const remaining = next.active === DESKTOP_TAB ? [] : stack;
      next = {
        ...next,
        stack: remaining,
        active: byIdentity.get(remaining.at(-1) ?? "")?.id ?? DESKTOP_TAB,
      };
    }
    let closedApps = next.closedApps;
    if (closedApps?.length) {
      const sameSpace = activeSpaceOf(next)?.spaceId === activeSpaceOf(previous)?.spaceId;
      closedApps = sameSpace ? validClosedApps(closedApps, next.apps) : [];
    }
    const mountKeys = retainMountKeys(previous, before, all, closedApps);
    // The Dock, search and the window switcher all use the same one-use Chrome launch.
    // A reconnect or layout change must keep the current connection's passive behavior.
    const browserKey =
      selected?.kind === "browser" &&
      next.startComputer &&
      next.startComputer !== previous.startComputer
        ? mountKeys.get(selected.id)
        : undefined;
    if (closedApps?.length) {
      const mounted = new Set(mountKeys.values());
      const remaining = closedApps.filter(({ windowKey }) => !mounted.has(windowKey));
      if (remaining.length !== closedApps.length) closedApps = remaining;
    }
    next = {
      ...next,
      mountKeys,
      ...(browserKey && {
        browserLaunch: {
          windowKey: browserKey,
          sequence: (previous.browserLaunch?.sequence ?? 0) + 1,
        },
      }),
      ...(closedApps && { closedApps }),
      tiles: availableTiles(next.tiles, byIdentity),
      maximized: next.maximized.filter((id) => byIdentity.has(id)),
    };
    return { byComputer: { ...store.byComputer, [key]: next } };
  });
  if (typeof window !== "undefined" && desktopCacheOf(key) !== initial) {
    const { stack, localWindows, split, tiles, maximized, desktops } = desktopCacheOf(key);
    try {
      const storageKey = LAYOUT_PREFIX + key;
      const layout = JSON.stringify({
        desktops,
        split,
        maximized,
        tiles,
        stack,
        localWindows: localWindows.filter((w) => !isOpeningWindow(w.windowId)),
      });
      if (localStorage.getItem(storageKey) !== layout) localStorage.setItem(storageKey, layout);
    } catch {
      // Quota and private-mode limits leave the current session usable.
    }
  }
}

/** Window ids of windows shown at once on click, before the runtime has answered. */
export const OPENING_WINDOW_PREFIX = "opening:";

export const isOpeningWindow = (windowId: string) => windowId.startsWith(OPENING_WINDOW_PREFIX);

/** Opening windows closed before the runtime answered (computer key + window id). */
const closedWhileOpening = new Set<string>();

/**
 * A window shown at once on click is replaced by the runtime's window for the same app and target
 * as soon as that lands (from the open's answer or the event stream), keeping the front.
 */
function settleOpeningWindows(cache: DesktopCache): DesktopCache {
  const opening = cache.localWindows.filter((window) => isOpeningWindow(window.windowId));
  if (opening.length === 0) return cache;
  const shared = cache.state?.windows ?? [];
  let active = cache.active;
  const settled = new Set<string>();
  for (const window of opening) {
    const landed = shared.find((candidate) => sameDesktopWindow(candidate, window));
    if (!landed) continue;
    settled.add(window.windowId);
    if (active === window.windowId) active = landed.windowId;
  }
  if (settled.size === 0) return cache;
  return {
    ...cache,
    active,
    localWindows: cache.localWindows.filter((window) => !settled.has(window.windowId)),
  };
}

export function useDesktopCache(key: string | null): DesktopCache {
  return useDesktopStore((store) => (key === null ? EMPTY : (store.byComputer[key] ?? EMPTY)));
}

export function desktopWindowIdentity(tab: { appId: string; target?: string | undefined }): string {
  return JSON.stringify([canonicalDesktopAppId(tab.appId), tab.target ?? ""]);
}

export function placeDesktopWindow(key: string, id: string, placement: DesktopWindowPlacement) {
  const side = placement === "maximized" ? null : placement;
  updateDesktop(key, (cache) => {
    const tiles = { ...cache.tiles };
    const previous = WINDOW_SLOTS.find((slot) => tiles[slot] === id) ?? null;
    const maximize = placement === "maximized";
    if (previous === side && cache.maximized.includes(id) === maximize) return cache;
    if (previous) {
      const displaced = side && tiles[side];
      if (displaced) tiles[previous] = displaced;
      else delete tiles[previous];
    }
    if (side) tiles[side] = id;
    const maximized = cache.maximized.filter((item) => item !== id);
    if (maximize) maximized.push(id);
    return { ...cache, tiles, maximized };
  });
}

export function arrangeDesktopWindows(key: string, id: string, arrangement: WindowArrangement) {
  const slots = WINDOW_ARRANGEMENTS[arrangement];
  updateDesktop(key, (cache) => {
    const ordered = [id, ...cache.stack.toReversed().filter((other) => other !== id)];
    if (ordered.length < slots.length) return cache;
    const group = new Set(ordered.slice(0, slots.length));
    const tiles = { ...cache.tiles };
    for (const slot of WINDOW_SLOTS) {
      const occupant = tiles[slot];
      if (occupant && group.has(occupant)) delete tiles[slot];
    }
    slots.forEach((slot, index) => {
      const window = ordered[index];
      if (window) tiles[slot] = window;
    });
    return {
      ...cache,
      tiles,
      split: 50,
      maximized: cache.maximized.filter((window) => !group.has(window)),
    };
  });
}

export function minimizeDesktopWindow(key: string, windowId: string): void {
  updateDesktop(key, (cache) => {
    const tabs = currentDesktopTabs(cache);
    const tab = tabs.find((item) => item.id === windowId);
    if (!tab) return cache;
    const stack = cache.stack.filter((id) => id !== desktopWindowIdentity(tab));
    const front = tabs.find((item) => desktopWindowIdentity(item) === stack.at(-1));
    return { ...cache, stack, active: front?.id ?? DESKTOP_TAB };
  });
}

function computerLaunch(tab: { appId: string; target?: string | undefined }) {
  const appId = canonicalDesktopAppId(tab.appId);
  return appId === PAC_APP_IDS.computer || (appId === PAC_APP_IDS.browser && !tab.target)
    ? desktopWindowIdentity(tab)
    : null;
}

export function activateDesktopTab(key: string, tabId: string, open = true): void {
  updateDesktop(key, (cache) => {
    const tab = desktopTabsOf(cache).find((candidate) => candidate.id === tabId);
    const startComputer = open && tab ? computerLaunch(tab) : (cache.startComputer ?? null);
    if (cache.state?.spaces && cache.state.spaces.length > 0 && tab) {
      const spaceId = tab.spaceId ?? DEFAULT_DESKTOP_SPACE_ID;
      const switched =
        spaceId !== (cache.state.activeSpaceId ?? DEFAULT_DESKTOP_SPACE_ID)
          ? focusSpaceWindows(cache, spaceId)
          : cache;
      return { ...switched, active: tabId, startComputer };
    }
    const owner = tab && parkedOwner(cache, desktopWindowIdentity(tab));
    const destination = owner && cache.desktops?.parked[Number(owner)];
    return {
      ...(destination ? switchDesk(cache, Number(owner), destination) : cache),
      active: tabId,
      startComputer,
    };
  });
}

/** macOS Show Desktop: every window steps aside; Dock or a second press brings them back. */
export function showDesktop(key: string): void {
  updateDesktop(key, (cache) =>
    cache.stack.length === 0 ? cache : { ...cache, stack: [], active: DESKTOP_TAB },
  );
}

export function collapseDesktopWindow(key: string, windowId: string): void {
  updateDesktop(key, (cache) => {
    const tabs = currentDesktopTabs(cache);
    const tab = tabs.find((item) => item.id === windowId);
    if (!tab) return cache;
    const id = desktopWindowIdentity(tab);
    const stack = cache.stack.filter((entry) => entry !== id);
    const front = tabs.find((item) => desktopWindowIdentity(item) === stack.at(-1));
    return {
      ...cache,
      stack,
      active: front?.id ?? DESKTOP_TAB,
    };
  });
}

const DESKTOP_READ_TIMEOUT_MS = 12_000;
const DESKTOP_STATE_FALLBACK_MS = 1_200;
const APPS_REFRESH_MS = 15_000;
const APPS_WATCH_REFRESH_MS = 120_000;
let nextAppsReadId = 0;
// Order overlapping reads independently of the rendered list. An identical answer
// must invalidate older requests without waking every subscriber to the desktop.
const appReads = new Map<string, { pending: number; accepted: number }>();

// A detached window can stop the same app as the desktop. Keep these markers separate from
// periodic desktop snapshots so another renderer cannot overwrite a stop with an older list.
function readStoppedApps(key: string): string[] | undefined {
  try {
    const ids: unknown = JSON.parse(window.localStorage.getItem(STOPPED_PREFIX + key) ?? "[]");
    if (Array.isArray(ids) && ids.every((id) => typeof id === "string")) return ids;
  } catch {
    // Storage can be disabled.
  }
  return undefined;
}

/** Drop old tickets and parked pages. Keep the shared windows and their document targets. */
function applyAppStops(api: PacApi | null, key: string, stoppedApps: readonly string[]): void {
  if (api) {
    for (const id of stoppedApps) discardWarmApp(api, id);
  }
  const previous = desktopCacheOf(key).stoppedApps ?? [];
  const added = stoppedApps.filter((id) => !previous.includes(id));
  if (!added.length && previous.length === stoppedApps.length) return;
  if (added.length) appReads.delete(key);
  updateDesktop(key, (cache) => ({
    ...cache,
    ...(added.length && {
      apps: cache.apps?.map((app) => (added.includes(app.id) ? { ...app, state: "stopped" } : app)),
    }),
    stoppedApps,
  }));
}

export function setAppStopped(api: PacApi, key: string, appId: string, stopped: boolean): void {
  const current = desktopCacheOf(key).stoppedApps;
  if (!stopped && !current?.includes(appId)) return;
  const ids = new Set(readStoppedApps(key) ?? current);
  if (stopped) ids.add(appId);
  else ids.delete(appId);
  const next = [...ids];
  applyAppStops(api, key, next);
  try {
    window.localStorage.setItem(STOPPED_PREFIX + key, JSON.stringify(next));
  } catch {
    // Keep this session usable even without storage.
  }
}

// Release the next polling slot even if a host transport ignores cancellation.
async function readDesktop<T>(
  signal: AbortSignal | undefined,
  read: (request: AbortSignal) => Promise<T>,
  valid: (result: T) => boolean,
): Promise<T> {
  signal?.throwIfAborted();
  const timeout = new AbortController();
  const request = signal ? AbortSignal.any([timeout.signal, signal]) : timeout.signal;
  const stopped = Promise.withResolvers<never>();
  const abort = () =>
    stopped.reject(
      new PacApiError({
        kind: "network",
        message: m(msg("The computer did not answer.")),
      }),
    );
  request.addEventListener("abort", abort, { once: true });
  const timer = window.setTimeout(() => timeout.abort(), DESKTOP_READ_TIMEOUT_MS);
  try {
    const result = await Promise.race([read(request), stopped.promise]);
    if (!valid(result)) {
      throw new PacApiError({
        kind: "invalid-response",
        message: m(msg("The computer did not answer.")),
      });
    }
    return result;
  } finally {
    window.clearTimeout(timer);
    request.removeEventListener("abort", abort);
  }
}

export function ensureDesktopApps(api: PacApi, key: string, signal: AbortSignal): void {
  if (!desktopCacheOf(key).apps && !appReads.has(key)) void reloadDesktopApps(api, key, signal);
}

/** Fetches the computer's installed apps once, for a view that needs the list current now. */
export function reloadDesktopApps(
  api: PacApi,
  key: string,
  signal?: AbortSignal,
  revisionSinceRead?: () => string | undefined,
): Promise<void> {
  // Polls and picker reads can finish after a newer install or uninstall event.
  const appsReadId = ++nextAppsReadId;
  const reads = appReads.get(key) ?? { pending: 0, accepted: 0 };
  appReads.set(key, reads);
  reads.pending++;
  const stale = () =>
    signal?.aborted ||
    currentPacApi(api) !== api ||
    appReads.get(key) !== reads ||
    reads.accepted > appsReadId;
  return readDesktop(
    signal,
    (request) =>
      api.get<{ apps: InstalledApp[]; revision?: string }>(APPS.list, {
        query: { revision: 1 },
        signal: request,
      }),
    (result) => Array.isArray(result?.apps),
  )
    .then(
      (result) => {
        if (stale()) return;
        const expected = revisionSinceRead?.();
        if (expected && result.revision && result.revision !== expected) return;
        reads.accepted = appsReadId;
        const previous = desktopCacheOf(key);
        const apps = desktopApps(result.apps);
        const sameList = deepEqual(previous.apps, apps);
        const appsLease = desktopLease(api);
        if (
          sameList &&
          !previous.appsError &&
          previous.appsRevision === result.revision &&
          previous.appsLease === appsLease
        )
          return;
        updateDesktop(key, (cache) => ({
          ...cache,
          apps: sameList ? previous.apps : apps,
          appsLease,
          appsRevision: result.revision,
          appsError: null,
        }));
        if (!sameList) persist();
      },
      (error: unknown) => {
        if (stale()) return;
        reads.accepted = appsReadId;
        const appsError = error instanceof Error ? error.message : String(error);
        updateDesktop(key, (cache) =>
          cache.appsError === appsError ? cache : { ...cache, appsError },
        );
      },
    )
    .finally(() => {
      if (--reads.pending === 0 && appReads.get(key) === reads) appReads.delete(key);
    });
}

/** Back to the bare desktop: every window minimized, no page tab (the phone's Desktop tab). */
export function showDesktopHome(key: string): void {
  updateDesktop(key, (cache) => ({
    ...cache,
    stack: [],
    active: DESKTOP_TAB,
    selectedPageTab: null,
  }));
}

function loadDesktopState(api: PacApi, key: string, signal?: AbortSignal) {
  const previous = desktopCacheOf(key).state;
  return readDesktop(
    signal,
    (request) => api.get<DesktopState>(DESKTOP.state, { signal: request }),
    (state) => Array.isArray(state?.icons) && Array.isArray(state?.windows),
  ).then(
    (state) => {
      // An event or mutation may already have installed a newer desktop.
      if (signal?.aborted || desktopCacheOf(key).state !== previous) return;
      const sameState = deepEqual(previous, state);
      const stateLease = desktopLease(api);
      if (
        sameState &&
        !desktopCacheOf(key).stateError &&
        desktopCacheOf(key).stateLease === stateLease
      )
        return;
      updateDesktop(key, (cache) => ({
        ...cache,
        stateLease,
        state: sameState ? previous : state,
        stateError: null,
      }));
      if (!sameState) persist();
    },
    (error: unknown) => {
      if (!signal?.aborted && desktopCacheOf(key).state === previous)
        updateDesktop(key, (cache) => ({
          ...cache,
          stateError: error instanceof Error ? error.message : String(error),
        }));
    },
  );
}

/** Add background work to a watched task desktop without replacing its front window.
 * Takeover and windows on other desktops only update the desktop model. */
export function applyDesktopFeedEvent(cache: DesktopCache, event: DesktopEvent): DesktopCache {
  const result = applyDesktopEvent(cache.state, event);
  if (!result || deepEqual(result.state, cache.state)) return cache;
  const next = { ...cache, state: result.state };
  if (event.type !== "window-opened" || event.window.openedBy !== "agent") return next;
  const current = activeSpaceOf(next);
  if (
    current?.createdBy !== "agent" ||
    !current.agent ||
    current.agent.status === "takeover" ||
    (event.window.spaceId ?? DEFAULT_DESKTOP_SPACE_ID) !== current.spaceId
  )
    return next;
  if (cache.active === DESKTOP_TAB) {
    return currentDesktopTabs(cache).length === 0
      ? { ...next, active: event.window.windowId }
      : next;
  }
  const id = desktopWindowIdentity(event.window);
  return cache.stack.includes(id) ? next : { ...next, stack: [...cache.stack, id] };
}

// The Dock stays mounted across pages. Share one stream with the desktop and chat panels.
type DesktopListener = (event: DesktopEvent) => void;
type DesktopFeed = (listener: DesktopListener, pollApps: (() => boolean) | null) => () => void;
const desktopFeeds = new WeakMap<PacApi, Map<string, DesktopFeed>>();

function desktopFeed(api: PacApi, key: string): DesktopFeed {
  const feeds = desktopFeeds.get(api) ?? new Map<string, DesktopFeed>();
  const current = feeds.get(key);
  if (current) return current;

  const listeners = new Set<DesktopListener>();
  const visit = new AbortController();
  const appViews = new Set<() => boolean>();
  let timer: number | undefined;

  // A warm desktop is visible immediately. Its stream starts with the same
  // snapshot as the GET, so only race them on a cold visit or a slow stream.
  let stateFallback: number | undefined;
  const fetchState = () => {
    window.clearTimeout(stateFallback);
    stateFallback = undefined;
    void loadDesktopState(api, key, visit.signal);
  };
  const initial = desktopCacheOf(key);
  if (initial.state && !initial.stateError) {
    stateFallback = window.setTimeout(fetchState, DESKTOP_STATE_FALLBACK_MS);
  } else fetchState();

  // Only slow polling while this stream confirms the exact installed list we have.
  let revision: string | undefined;
  const matches = () => {
    const cache = desktopCacheOf(key);
    return (
      revision &&
      !cache.appsError &&
      cache.appsLease === desktopLease(api) &&
      cache.appsRevision === revision
    );
  };
  // A single list can cover many events. If another revision arrived during
  // the read, discard an outdated response and check the latest state once.
  let reading = false;
  let notified = false;
  const refresh = () => {
    if (reading) {
      notified = true;
      return;
    }
    reading = true;
    void reloadDesktopApps(api, key, visit.signal, () => (notified ? revision : undefined)).then(
      () => {
        reading = false;
        const retry = notified && !matches();
        notified = false;
        if (!visit.signal.aborted && appViews.size > 0 && retry) refresh();
      },
    );
  };
  const unsubscribe = api.subscribe(
    DESKTOP.events,
    {
      onDisconnect: () => {
        revision = undefined;
        if (stateFallback !== undefined) fetchState();
      },
      onEvent: (message) => {
        const event = parseDesktopEvent(message.data);
        if (event === null) return;
        const previous = desktopCacheOf(key).state;
        updateDesktop(key, (cache) => {
          const next = applyDesktopFeedEvent(cache, event);
          if (event.type === "state" && next.stateLease !== desktopLease(api)) {
            return { ...next, stateLease: desktopLease(api), stateError: null };
          }
          return !next.stateError || (next === cache && event.type !== "state")
            ? next
            : { ...next, stateError: null };
        });
        if (event.type === "state") {
          window.clearTimeout(stateFallback);
          stateFallback = undefined;
          revision = event.appsRevision;
          if (appViews.size > 0 && (reading || !matches())) refresh();
        } else if (
          appViews.size > 0 &&
          event.type === "window-opened" &&
          !desktopCacheOf(key).apps?.some(
            (app) => app.id === canonicalDesktopAppId(event.window.appId),
          )
        ) {
          refresh();
        }
        if (desktopCacheOf(key).state !== previous) persist();
        for (const listener of listeners) listener(event);
      },
    },
    { query: { apps: "watch" }, idleTimeoutMs: 60_000 },
  ); // Three 20-second desktop heartbeats.
  let lastCheck = performance.now();
  let ticks = 0;
  const poll = () => {
    // Keep receiving real changes for retained windows, but skip the fallback
    // list read when every consumer is parked or the document is hidden.
    if (![...appViews].some((active) => active())) return;
    // Count intervals to tolerate sub-millisecond timer drift, and elapsed
    // time to catch up when a suspended tab missed entire intervals.
    const now = performance.now();
    ticks += 1;
    const elapsed = Math.max(ticks * APPS_REFRESH_MS, now - lastCheck);
    if (matches() && elapsed < APPS_WATCH_REFRESH_MS) return;
    ticks = 0;
    lastCheck = now;
    if (!reading) refresh();
  };

  const attach: DesktopFeed = (listener, pollApps) => {
    listeners.add(listener);
    if (pollApps) {
      appViews.add(pollApps);
      if (appViews.size === 1) {
        // The rail can keep confirming this list between visits. Don't restart the
        // fallback interval on each return or frequent switches can postpone it forever.
        const now = performance.now();
        if (!matches() || now - lastCheck >= APPS_WATCH_REFRESH_MS) {
          refresh();
          lastCheck = now;
          ticks = 0;
        }
        timer = window.setInterval(poll, APPS_REFRESH_MS);
      }
    }
    return () => {
      listeners.delete(listener);
      if (pollApps) {
        appViews.delete(pollApps);
        if (appViews.size === 0) window.clearInterval(timer);
      }
      if (listeners.size === 0) {
        window.clearTimeout(stateFallback);
        visit.abort();
        unsubscribe();
        feeds.delete(key);
      }
    };
  };
  desktopFeeds.set(api, feeds);
  feeds.set(key, attach);
  return attach;
}

/** Loads the desktop state and apps. The Dock only needs live state, without app polling. */
export function useDesktopSync(
  api: PacApi | null,
  key: string | null,
  options?: {
    onEvent?: (event: DesktopEvent) => void;
    snapshot?: boolean;
    stateOnly?: boolean;
    pausePolling?: boolean;
  },
): { reloadApps: () => void; retry: () => void } {
  const snapshot = options?.snapshot ?? false;
  const watchApps = !options?.stateOnly;
  const pollApps = useEffectEvent(() => !options?.pausePolling);
  const emitEvent = useEffectEvent((event: DesktopEvent) => options?.onEvent?.(event));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors manual stops across detached windows on this computer
  useEffect(() => {
    if (!key || !watchApps) return;
    const sync = (event?: StorageEvent) => {
      if (event && event.key !== STOPPED_PREFIX + key) return;
      const stopped = readStoppedApps(key);
      if (stopped) applyAppStops(api, key, stopped);
    };
    sync();
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [api, key, watchApps]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the computer's desktop: its state, event stream and app list
  useEffect(() => {
    if (api === null || key === null) return;
    if (!snapshot)
      return desktopFeed(api, key)(
        (event) => emitEvent(event),
        watchApps ? () => pollApps() : null,
      );
    const visit = new AbortController();
    void loadDesktopState(api, key, visit.signal);
    if (watchApps) void reloadDesktopApps(api, key, visit.signal);
    return () => visit.abort();
  }, [api, key, snapshot, watchApps]);

  const reloadApps = () => {
    if (api && key) void reloadDesktopApps(api, key);
  };
  return {
    reloadApps,
    retry: () => {
      reloadApps();
      if (api && key) void loadDesktopState(api, key);
    },
  };
}

/**
 * Opens `appId` (optionally at `target`) in a window: brings an open one to the front, else asks
 * the runtime, which shares the window with every device. A built-in the runtime does not know
 * opens on this device only.
 */
export async function openDesktopWindow(input: {
  readonly api: PacApi | null;
  readonly key: string;
  readonly appId: string;
  readonly title: string;
  readonly target?: string;
  readonly background?: boolean;
}): Promise<void> {
  if (isRemoteApp(canonicalDesktopAppId(input.appId))) return;
  if (input.background) return openWindow(input);
  const finish = measureAppOperation(input.key, "app_launch", canonicalDesktopAppId(input.appId));
  try {
    await openWindow(input, finish);
    finish("success");
  } catch (error) {
    finish("failure");
    throw error;
  }
}

async function openWindow(
  input: Parameters<typeof openDesktopWindow>[0],
  finish?: ReturnType<typeof measureAppOperation>,
): Promise<void> {
  const { api, key, background = false } = input;
  const appId = canonicalDesktopAppId(input.appId);
  if (appId === PAC_APP_IDS.appCenter) {
    updateDesktop(key, (cache) => ({ ...cache, appCenterRequested: true }));
    return;
  }
  // The runtime shares windows with other clients. Do not create one that this browser cannot open.
  if (api && isPacWeb() && entryKindOf(appId) === "app") {
    const app =
      desktopCacheOf(key).apps?.find((item) => item.id === appId) ??
      (await api.get<InstalledApp>(APPS.status(appId)));
    if (needsNativeApp(app)) {
      throw new PacApiError({
        kind: "unsupported",
        code: "native_app_required",
        message: nativeAppMessage(),
      });
    }
  }
  if (api && !background && currentPacApi(api) === api) setAppStopped(api, key, appId, false);
  const cache = desktopCacheOf(key);
  const spaceId = cache.state?.spaces?.length ? activeSpaceOf(cache)?.spaceId : undefined;
  const space = spaceId ? { spaceId } : {};
  const tabs = spaceId ? currentDesktopTabs(cache) : desktopTabsOf(cache);
  const openingPrefix = spaceId ? `${OPENING_WINDOW_PREFIX}${spaceId}:` : OPENING_WINDOW_PREFIX;
  const existing = findWindow(tabs, appId, input.target);
  if (existing) {
    if (!background) activateDesktopTab(key, existing.id);
    return;
  }
  if (api && isSingleWindowApp(cache.apps, appId)) {
    const tab = tabs.findLast((candidate) => candidate.appId === appId);
    if (tab && !background) activateDesktopTab(key, tab.id);
    const windowId = tab?.id ?? `${openingPrefix}${appId}`;
    await changeSingleWindow(api, key, {
      ...space,
      appId,
      windowId,
      ...(background ? { background: true } : {}),
      tab: {
        ...space,
        id: windowId,
        appId,
        kind: entryKindOf(appId),
        title: input.title,
        local: isOpeningWindow(windowId),
        ...(input.target === undefined ? {} : { target: input.target }),
      },
      siblings: tabs
        .filter((candidate) => candidate.appId === appId && candidate.id !== windowId)
        .map((candidate) => candidate.id),
    });
    return;
  }
  const launch = background ? {} : { startComputer: computerLaunch(input) };
  const openLocally = (replaceId?: string) =>
    updateDesktop(key, (current) => {
      const window: DesktopWindow = {
        ...space,
        windowId: uniqueWindowKey(
          `local:${spaceId ? spaceId + ":" : ""}${appId}${input.target ? `:${input.target}` : ""}`,
          new Set(current.localWindows.map((w) => w.windowId)),
        ),
        appId,
        title: input.title,
        openedBy: "user",
        openedAt: new Date().toISOString(),
        ...(input.target === undefined ? {} : { target: input.target }),
      };
      return {
        ...current,
        ...(!replaceId && launch),
        localWindows: [
          ...current.localWindows.filter((item) => item.windowId !== replaceId),
          window,
        ],
        active: background
          ? current.active
          : !replaceId || current.active === replaceId
            ? window.windowId
            : current.active,
      };
    });
  if (api === null) {
    if (entryKindOf(appId) !== "app") openLocally();
    else finish?.("failure");
    return;
  }
  // Shortcuts can skip the icon's warm-up. Bot desktops must check their identity first.
  if (appId === PAC_APP_IDS.computer && !background && input.target === undefined) {
    prepareVnc(api);
  }
  // Shown at once: the window (and its launch screen) appears on click, while the runtime is
  // asked to open it for every device; its answer replaces this window without remounting it.
  const openingId = `${openingPrefix}${appId}${input.target ? `:${input.target}` : ""}`;
  closedWhileOpening.delete(`${key}\n${openingId}`);
  updateDesktop(key, (current) => ({
    ...current,
    ...launch,
    localWindows: [
      ...current.localWindows.filter((window) => window.windowId !== openingId),
      {
        ...space,
        windowId: openingId,
        appId,
        title: input.title,
        openedBy: "user",
        openedAt: new Date().toISOString(),
        ...(input.target === undefined ? {} : { target: input.target }),
      },
    ],
    active: background ? current.active : openingId,
  }));
  const dropOpening = () =>
    updateDesktop(key, (current) => ({
      ...current,
      localWindows: current.localWindows.filter((window) => window.windowId !== openingId),
    }));
  try {
    const opened = await api.post<Partial<DesktopWindow> | undefined>(DESKTOP.windows, {
      appId,
      ...(spaceId ? { spaceId } : {}),
      ...(input.target === undefined ? {} : { target: input.target, title: input.title }),
    });
    if (opened && typeof opened.windowId === "string" && typeof opened.appId === "string") {
      const window = opened as DesktopWindow;
      if (closedWhileOpening.delete(`${key}\n${openingId}`)) {
        // Closed again before the runtime answered: close it everywhere too.
        finish?.("cancelled");
        await api.delete(DESKTOP.windows, { query: { windowId: window.windowId } });
        return;
      }
      updateDesktop(key, (current) => {
        const result = applyDesktopEvent(current.state, { type: "window-opened", window });
        return result === null ? current : { ...current, state: result.state };
      });
      persist();
    }
    // Without a window in the answer, the event stream brings it and settles the opening one.
  } catch (error) {
    if (isPacApiError(error) && error.kind === "http" && entryKindOf(appId) !== "app") {
      // An older runtime that does not know the built-in: the window stays on this device.
      if (!closedWhileOpening.delete(`${key}\n${openingId}`)) openLocally(openingId);
      else finish?.("cancelled");
      return;
    }
    dropOpening();
    throw error;
  }
}

// Serialize mutations for one app on one computer. The newest intent stays visible while
// earlier requests and SSE events update the confirmed state underneath it.
const singleWindowQueues = new Map<string, { tail?: Promise<void>; confirmedId?: string }>();

async function changeSingleWindow(
  api: PacApi,
  key: string,
  intent: SingleWindowIntent,
  closedApps?: readonly ClosedAppWindow[],
) {
  const { appId, windowId, tab } = intent;
  const queueKey = JSON.stringify([key, intent.spaceId ?? DEFAULT_DESKTOP_SPACE_ID, appId]);
  const sameApp = (entry: SingleWindowIntent) =>
    entry.appId === appId &&
    (entry.spaceId ?? DEFAULT_DESKTOP_SPACE_ID) === (intent.spaceId ?? DEFAULT_DESKTOP_SPACE_ID);
  const queue = singleWindowQueues.get(queueKey) ?? {};
  singleWindowQueues.set(queueKey, queue);
  const previousIntent = desktopCacheOf(key).singleWindowIntents?.find(sameApp);
  const followPending = previousIntent?.windowId === windowId || isOpeningWindow(windowId);
  if (!queue.tail && !isOpeningWindow(windowId)) queue.confirmedId = windowId;
  const others = (cache: DesktopCache) =>
    (cache.singleWindowIntents ?? []).filter((entry) => !sameApp(entry));
  updateDesktop(key, (cache) => ({
    ...cache,
    singleWindowIntents: [...others(cache), intent],
    ...(closedApps && { closedApps }),
    ...(tab && !intent.background ? { active: windowId } : {}),
  }));
  const apply = async () => {
    if (tab) {
      const opened = await api.post<DesktopWindow | undefined>(DESKTOP.windows, {
        appId,
        ...(intent.spaceId ? { spaceId: intent.spaceId } : {}),
        ...(tab.target === undefined ? {} : { target: tab.target, title: tab.title }),
      });
      if (opened?.appId === appId && opened.windowId && desktopCacheOf(key).state) {
        queue.confirmedId = opened.windowId;
        updateDesktop(key, (cache) => ({
          ...cache,
          state: applyDesktopEvent(cache.state, { type: "window-opened", window: opened })?.state,
        }));
      } else {
        const state = await api.get<DesktopState>(DESKTOP.state);
        const confirmed = state.windows.find(
          (window) =>
            window.appId === appId &&
            window.target === tab.target &&
            (!intent.spaceId || window.spaceId === intent.spaceId),
        );
        if (confirmed) queue.confirmedId = confirmed.windowId;
        updateDesktop(key, (cache) => ({ ...cache, state }));
      }
    } else {
      const id = followPending ? queue.confirmedId : windowId;
      if (!id) return;
      await api.delete(DESKTOP.windows, { query: { windowId: id } });
      delete queue.confirmedId;
      updateDesktop(key, (cache) => ({
        ...cache,
        state: applyDesktopEvent(cache.state, { type: "window-closed", windowId: id })?.state,
      }));
    }
  };
  const operation = queue.tail ? queue.tail.then(apply, apply) : apply();
  queue.tail = operation;
  try {
    await operation;
  } finally {
    if (queue.tail === operation) {
      singleWindowQueues.delete(queueKey);
      updateDesktop(key, (cache) => ({
        ...cache,
        singleWindowIntents: others(cache),
        active:
          tab && !intent.background && cache.active === windowId
            ? (queue.confirmedId ?? windowId)
            : cache.active,
      }));
      persist();
    }
  }
}

/** Closes a window everywhere (or only here, for a local one). */
export async function closeDesktopWindow(input: {
  readonly api: PacApi | null;
  readonly key: string;
  readonly windowId: string;
}): Promise<void> {
  const { api, key, windowId } = input;
  const cache = desktopCacheOf(key);
  const tabs = desktopTabsOf(cache);
  const tab = tabs.find((candidate) => candidate.id === windowId);
  const closedApps =
    api && tab?.kind === "app"
      ? rememberClosedApp(
          api,
          tab,
          cache.mountKeys?.get(tab.id) ?? windowMountKey(tab, tabs, cache.apps),
          cache.apps?.find((app) => app.id === tab.appId),
          cache.closedApps,
        )
      : undefined;
  if (api && tab && isSingleWindowApp(cache.apps, tab.appId)) {
    await changeSingleWindow(
      api,
      key,
      {
        ...(tab.spaceId ? { spaceId: tab.spaceId } : {}),
        appId: tab.appId,
        windowId,
        tab: null,
        siblings: tabs
          .filter((candidate) => candidate.appId === tab.appId && candidate.id !== windowId)
          .map((candidate) => candidate.id),
      },
      closedApps,
    );
    return;
  }
  // An older ACO can still have one shared window for each of the two merged network apps.
  const matches = (window: DesktopWindow) =>
    window.windowId === windowId ||
    (tab?.appId === PAC_APP_IDS.network && sameDesktopWindow(window, tab));
  const local = cache.localWindows.some((window) => window.windowId === windowId);
  if (isOpeningWindow(windowId)) closedWhileOpening.add(`${key}\n${windowId}`);
  updateDesktop(key, (cache) => ({
    ...cache,
    ...(closedApps && { closedApps }),
    localWindows: cache.localWindows.filter((window) => !matches(window)),
    state: cache.state && {
      ...cache.state,
      windows: cache.state.windows.filter((window) => !matches(window)),
    },
  }));
  persist();
  if (local || api === null) return;
  const shared =
    tab?.appId === PAC_APP_IDS.network && cache.state
      ? cache.state.windows.filter(matches).map((window) => window.windowId)
      : [windowId];
  await Promise.all(shared.map((id) => api.delete(DESKTOP.windows, { query: { windowId: id } })));
}
