import { create } from "zustand";

import { readPacAccount, subscribePacAccount } from "./accountBridge";
import { toggleComputerSelection, type PacGrouping } from "./workspaceSidebar.logic";

/**
 * What the user chose in the workspace sidebar: computer filter,
 * grouping, and what is folded. Saved per signed-in account, so two people on one machine
 * do not inherit each other's view.
 */
export interface PacWorkspaceSidebarPrefs {
  readonly grouping: PacGrouping;
  /** `null` shows every computer. */
  readonly selectedComputerIds: readonly string[] | null;
  readonly collapsedProjectKeys: Readonly<Record<string, boolean>>;
  readonly collapsedSections: Readonly<Record<string, boolean>>;
}

const DEFAULT_PREFS: PacWorkspaceSidebarPrefs = {
  grouping: "project",
  selectedComputerIds: null,
  collapsedProjectKeys: {},
  collapsedSections: {},
};

const STORAGE_PREFIX = "pac:workspace-sidebar:v1:";

function storageKey(userKey: string): string {
  return `${STORAGE_PREFIX}${userKey}`;
}

function currentUserKey(): string {
  return readPacAccount()?.id ?? "local";
}

function booleanRecord(value: unknown): Record<string, boolean> {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(Object.entries(value).filter(([, flag]) => flag === true));
}

export function parsePacWorkspaceSidebarPrefs(raw: string | null): PacWorkspaceSidebarPrefs {
  if (raw === null) return DEFAULT_PREFS;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return DEFAULT_PREFS;
    const record = value as Record<string, unknown>;
    const selected = record.selectedComputerIds;
    return {
      grouping: record.grouping === "computer" ? "computer" : "project",
      selectedComputerIds: Array.isArray(selected)
        ? selected.filter((id): id is string => typeof id === "string")
        : null,
      collapsedProjectKeys: booleanRecord(record.collapsedProjectKeys),
      collapsedSections: booleanRecord(record.collapsedSections),
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function load(userKey: string): PacWorkspaceSidebarPrefs {
  if (typeof window === "undefined") return DEFAULT_PREFS;
  try {
    return parsePacWorkspaceSidebarPrefs(window.localStorage.getItem(storageKey(userKey)));
  } catch {
    return DEFAULT_PREFS;
  }
}

function save(userKey: string, prefs: PacWorkspaceSidebarPrefs): void {
  try {
    window.localStorage.setItem(storageKey(userKey), JSON.stringify(prefs));
  } catch {
    // Storage can be full or blocked; the choice still holds for this session.
  }
}

interface PacWorkspaceSidebarStore extends PacWorkspaceSidebarPrefs {
  readonly userKey: string;
  setGrouping(grouping: PacGrouping): void;
  toggleComputer(id: string, knownIds: readonly string[]): void;
  selectSingleComputer(id: string): void;
  resetComputers(): void;
  setProjectCollapsed(key: string, collapsed: boolean): void;
  setSectionCollapsed(key: string, collapsed: boolean): void;
}

function withFlag(
  record: Readonly<Record<string, boolean>>,
  key: string,
  on: boolean,
): Record<string, boolean> {
  const next = { ...record };
  if (on) next[key] = true;
  else delete next[key];
  return next;
}

export const usePacWorkspaceSidebarStore = create<PacWorkspaceSidebarStore>((set, get) => {
  const update = (patch: Partial<PacWorkspaceSidebarPrefs>) => {
    set(patch);
    const { grouping, selectedComputerIds, collapsedProjectKeys, collapsedSections, userKey } =
      get();
    save(userKey, {
      grouping,
      selectedComputerIds,
      collapsedProjectKeys,
      collapsedSections,
    });
  };
  const userKey = currentUserKey();
  return {
    ...load(userKey),
    userKey,
    setGrouping: (grouping) => update({ grouping }),
    toggleComputer: (id, knownIds) =>
      update({
        selectedComputerIds: toggleComputerSelection(get().selectedComputerIds, id, knownIds),
      }),
    selectSingleComputer: (id) => update({ selectedComputerIds: [id] }),
    resetComputers: () => update({ selectedComputerIds: null }),
    setProjectCollapsed: (key, collapsed) =>
      update({ collapsedProjectKeys: withFlag(get().collapsedProjectKeys, key, collapsed) }),
    setSectionCollapsed: (key, collapsed) =>
      update({ collapsedSections: withFlag(get().collapsedSections, key, collapsed) }),
  };
});

// A different account signing in swaps in that account's saved view.
subscribePacAccount(() => {
  const userKey = currentUserKey();
  if (userKey !== usePacWorkspaceSidebarStore.getState().userKey) {
    usePacWorkspaceSidebarStore.setState({ ...load(userKey), userKey });
  }
});
