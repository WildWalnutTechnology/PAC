import { EMPTY, STORAGE_KEY, readStored } from "./storedBotRoster";
import { useSyncExternalStore } from "react";

/**
 * The Bot app's list, shown in PAC's own sidebar. The app inside the BOTS page reports its list
 * and selection; PAC's sidebar draws it and asks the app to open what is picked. The last list is
 * kept per computer, so the sidebar shows it at once while the app is still loading.
 */
export interface BotRosterItem {
  readonly id: string;
  readonly kind: "bot" | "group";
  readonly name: string;
  /** The heading of this row in the Bot app. Older installations send a flat roster. */
  readonly section?: string;
  readonly sectionId?: string;
  /** Last selected conversation, used only to open its local draft before the frame arrives. */
  readonly threadId?: string;
  readonly preview?: string;
  /** A PAC character id, for Bots drawn as one. */
  readonly character?: string;
  /** Full PAC avatar spec, preferred over the legacy 3D character ID. */
  readonly avatar?: string;
  /** Up to three portraits in group membership order, when supported by ACO. */
  readonly members?: readonly { botId: string; name: string; avatar?: string }[];
  /** Live animation state. Older Bot apps only report busy. */
  readonly pose?: string;
  readonly poseThreadId?: string;
  readonly busy?: boolean;
  readonly unread?: boolean;
  readonly chief?: boolean;
}

export interface BotRoster {
  readonly items: readonly BotRosterItem[];
  readonly selected: string | null;
  readonly menus?: boolean;
  readonly canCreateBot?: boolean;
  /** The departments this person may rename or delete, empty ones included. */
  readonly departments?: readonly string[];
}

type Message = { readonly type: string } & Record<string, unknown>;

let place: string | null = null;
let storageKey: string | null = null;
let roster: BotRoster = EMPTY;
let liveUnread: { readonly place: string; readonly count: number } | null = null;
let send: ((message: Message) => void) | null = null;
// Picked while the app was still loading: sent once it is there.
let pending: Message | null = null;
const listeners = new Set<() => void>();
const unreadListeners = new Set<() => void>();
const staleUnreadListeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function setLiveUnread(next: { readonly place: string; readonly count: number } | null) {
  if (liveUnread?.place === next?.place && liveUnread?.count === next?.count) return;
  liveUnread = next;
  for (const listener of unreadListeners) listener();
}

/** The computer whose list the sidebar shows: the address PAC reaches its ACO at. */
export function showBotRosterOf(key: string | null, scope: string | null = null) {
  // A new SSH tunnel can change the localhost port without changing computers.
  const saved = scope ? "environment:" + scope : key;
  if (key === place && storageKey === saved) return;
  if (saved !== storageKey) {
    pending = null;
    departmentMoves.clear();
  }
  place = key;
  storageKey = saved;
  roster = saved ? readStored(saved) : EMPTY;
  if (liveUnread && liveUnread.place !== key) setLiveUnread(null);
  emit();
}

export function currentBotRoster() {
  return roster;
}

export function highlightBot(id: string | null) {
  if (pending?.type === "open" && typeof pending.id === "string") id = pending.id;
  if (roster.selected === id) return;
  roster = { ...roster, selected: id };
  emit();
}

function saveRoster(key: string, next: BotRoster) {
  try {
    const previous = localStorage.getItem(STORAGE_KEY) ?? "{}";
    const stored = JSON.parse(previous) as Record<string, unknown>;
    // Cache identities only. Message text and menu support belong to the live session.
    const items = next.items.map(
      ({ preview: _preview, pose: _pose, poseThreadId: _thread, ...item }) => item,
    );
    const updated = JSON.stringify({ ...stored, [key]: { items, selected: next.selected } });
    if (updated !== previous) localStorage.setItem(STORAGE_KEY, updated);
  } catch {
    // A private window keeps the list for this visit only.
  }
}

export function setBotRoster(key: string, next: BotRoster) {
  if (key !== place || !storageKey) return;
  saveRoster(storageKey, next);
  const unreadCount = next.items.filter((item) => item.unread === true).length;
  setLiveUnread({ place: key, count: unreadCount });
  roster = next;
  emit();
  for (const move of departmentMoves.values()) confirmDepartment(move);
}

/** Updates the live unread badge when the embedded Bot app runs without a desktop roster (e.g. phone). */
export function setLiveBotUnreadCount(key: string, count: number) {
  if (key !== place || !Number.isFinite(count) || count < 0) return;
  setLiveUnread({ place: key, count: Math.floor(count) });
}

/** Tells mounted Bot unread summaries to re-read immediately (e.g. after returning from a Bot chat). */
export function notifyBotUnreadStale() {
  for (const listener of staleUnreadListeners) listener();
}

export function subscribeBotUnreadStale(listener: () => void) {
  staleUnreadListeners.add(listener);
  return () => {
    staleUnreadListeners.delete(listener);
  };
}

/** The BOTS page registers its app while it is on screen. */
export function connectBotApp(post: (message: Message) => void): () => void {
  send = post;
  departmentMoves.clear();
  if (pending) post(pending);
  pending = null;
  emit();
  return () => {
    if (send === post) {
      send = null;
      if (roster.canCreateBot) roster = { ...roster, canCreateBot: false };
      setLiveUnread(null);
    }
    emit();
  };
}

/** Asks the app to open a Bot or room, or its New chat panel; it waits for an app still loading. */
export function tellBotApp(message: Message) {
  // Never replay a direct creation click on a later connection.
  if (!send && message.type !== "sidebar-new-bot") pending = message;
  if (message.type === "open" && typeof message.id === "string") {
    // A reload can happen before the embedded app's next roster report.
    highlightBot(message.id);
    if (storageKey && roster.items.some((item) => item.id === message.id)) {
      saveRoster(storageKey, roster);
    }
  }
  send?.(message);
}

/** An entry of the Bot app's menu that continues in PAC's list. */
export type BotMenuPick =
  | { readonly pick: "rename"; readonly id: string }
  | { readonly pick: "new-department"; readonly id: string }
  | {
      readonly pick: "department";
      readonly id: string;
      readonly name: string;
      readonly created?: boolean;
    }
  | { readonly pick: "department-renamed"; readonly from: string; readonly to: string };
const pickListeners = new Set<(pick: BotMenuPick) => void>();

type DepartmentMove = Extract<BotMenuPick, { pick: "department" }>;
const departmentMoves = new Map<string, DepartmentMove>();

// A remote move can be refused. Keep the current group until the Bot app reports the new one.
function confirmDepartment(move: DepartmentMove) {
  const bot = roster.items.find((item) => item.id === move.id && item.kind === "bot");
  if (bot && (bot.section !== move.name || bot.sectionId !== "section:" + move.name)) return;
  departmentMoves.delete(move.id);
  if (bot) for (const listener of pickListeners) listener(move);
}

export function pickInBotMenu(pick: BotMenuPick) {
  if (pick.pick === "department") {
    departmentMoves.set(pick.id, pick);
    confirmDepartment(pick);
    return;
  }
  for (const listener of pickListeners) listener(pick);
}

export function onBotMenuPick(listener: (pick: BotMenuPick) => void) {
  pickListeners.add(listener);
  return () => {
    pickListeners.delete(listener);
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Never infer a thread from a Bot's name, a different computer, or a different selection. */
export function useOpeningBotDraft(environmentId: string | null) {
  const item = useSyncExternalStore(subscribe, () =>
    environmentId && storageKey === "environment:" + environmentId
      ? roster.items.find((row) => row.kind === "bot" && row.id === roster.selected)
      : undefined,
  );
  if (!item || typeof item.threadId !== "string" || !item.threadId) return null;
  return { id: "bot:" + item.id + ":" + item.threadId, title: item.name };
}

export function useBotRoster(): BotRoster {
  return useSyncExternalStore(subscribe, () => roster);
}

/** Only the connected frame can supply actions. The cached list can outlive a connection. */
export function useLiveBotRoster(forPlace: string | null) {
  return useSyncExternalStore(subscribe, () =>
    send && forPlace === liveUnread?.place ? roster.items : EMPTY.items,
  );
}

function subscribeUnread(listener: () => void) {
  unreadListeners.add(listener);
  return () => unreadListeners.delete(listener);
}

/** Live unread count reported by the connected Bot app for `forPlace`, or null when offline. */
export function useLiveBotUnread(forPlace: string | null): number | null {
  return useSyncExternalStore(subscribeUnread, () =>
    forPlace !== null && liveUnread?.place === forPlace ? liveUnread.count : null,
  );
}

export function useBotAppConnected(): boolean {
  return useSyncExternalStore(subscribe, () => send !== null);
}
