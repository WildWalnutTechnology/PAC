import type { EnvironmentId } from "@t3tools/contracts";
import { createContext, useContext, useLayoutEffect } from "react";
import { create } from "zustand";
import type { WorkTaskTarget } from "./workspace/workTask";
import { isPacProduct, isPacWeb } from "./product";
import { pacRemoteWindowEnvironmentId } from "./remote/remoteBoot";

const SELECTED_KEY = "pac:selected-computer:v1";
const ENTERED_KEY = "pac:entered-computer:v1";

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Storage can be blocked; the choice still holds for this session.
  }
}

interface ComputerSelection {
  readonly workTask?: WorkTaskTarget | undefined;
  readonly selectedId: string | null;
  /** The cloud computer chosen on the computer list; see `resolveEnteredComputer`. */
  readonly enteredId: string | null;
  /** Only for an unbound browser. Never overwrite a saved choice while discovery is in flight. */
  readonly browserFallback: {
    readonly selectedId: string | null;
    readonly environmentId: EnvironmentId | null;
  } | null;
}

export const useSelectedComputer = create<ComputerSelection>(() => {
  if (typeof window === "undefined")
    return { selectedId: null, enteredId: null, browserFallback: null };
  const remote = pacRemoteWindowEnvironmentId();
  if (remote !== null) return { selectedId: remote, enteredId: remote, browserFallback: null };
  const selectedId = readStored(SELECTED_KEY);
  // Migrate the desktop's legacy selection only. A browser selection may be localhost,
  // which is a valid page target but can never be an entered account computer.
  const enteredId = readStored(ENTERED_KEY) ?? (window.desktopBridge?.pac ? selectedId : null);
  return { selectedId: enteredId ?? selectedId, enteredId, browserFallback: null };
});

/** Non-React commands must follow the same computer as the page when its saved choice disappears. */
export function useBrowserWorkspace(
  selection: ComputerSelection,
  environmentId: EnvironmentId | null | undefined,
) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish the unbound page's resolved computer to synchronous command and toast handlers before input.
  useLayoutEffect(() => {
    if (
      environmentId === undefined ||
      !isPacProduct() ||
      window.desktopBridge?.pac ||
      isPacWeb() ||
      useSelectedComputer.getState() !== selection
    )
      return;
    const { selectedId, browserFallback } = selection;
    if (selectedId === environmentId) {
      if (browserFallback) useSelectedComputer.setState({ browserFallback: null });
    } else if (
      browserFallback?.selectedId !== selectedId ||
      browserFallback.environmentId !== environmentId
    ) {
      useSelectedComputer.setState({ browserFallback: { selectedId, environmentId } });
    }
  }, [selection, environmentId]);
}

function setComputerSelection(
  selectedId: EnvironmentId | null,
  enteredId: EnvironmentId | null,
  workTask?: WorkTaskTarget,
) {
  useSelectedComputer.setState({ selectedId, enteredId, browserFallback: null, workTask });
  writeStored(SELECTED_KEY, selectedId);
  writeStored(ENTERED_KEY, enteredId);
}

/** Only an explicit choice in the browser picker can leave an entered cloud computer for localhost. */
export function switchToLocalComputer(environmentId: EnvironmentId): void {
  if (typeof window === "undefined" || window.desktopBridge?.pac || isPacWeb()) return;
  setComputerSelection(environmentId, null);
}

/** Only unbound clients can follow a page selection. A stale page must never change the workspace. */
export function selectPacComputer(environmentId: EnvironmentId): void {
  if (useSelectedComputer.getState().enteredId !== null) return;
  useSelectedComputer.setState({
    selectedId: environmentId,
    browserFallback: null,
    workTask: undefined,
  });
  writeStored(SELECTED_KEY, environmentId);
}

/** The person chose this cloud computer on the computer list: the App opens on it from now on. */
export function enterPacComputer(environmentId: EnvironmentId): void {
  setComputerSelection(environmentId, environmentId);
}

/** The gate resolves the destination after leaving the old workspace. Never persist the task. */
export function enterWorkTask(target: WorkTaskTarget, local: boolean) {
  if (isPacWeb() || (local && window.desktopBridge?.pac)) return;
  setComputerSelection(target.environmentId, local ? null : target.environmentId, target);
}

/** "Choose another computer": back to the computer list. */
export function leavePacComputer(): void {
  setComputerSelection(null, null);
}

/** Only the workspace is scoped. Connection management and account pickers need the full catalog. */
export const PacWorkspaceScope = createContext<EnvironmentId | null>(null);

export function usePacWorkspaceId() {
  return useContext(PacWorkspaceScope);
}

export function workspaceItems<T extends { readonly environmentId: EnvironmentId }>(
  items: readonly T[],
  id: string | null,
): readonly T[] {
  return id === null ? items : items.filter((item) => item.environmentId === id);
}

export function usePacWorkspaceItems<T extends { readonly environmentId: EnvironmentId }>(
  items: readonly T[],
): readonly T[] {
  return workspaceItems(items, usePacWorkspaceId());
}

function workspaceChoice(
  { enteredId, selectedId, browserFallback }: ComputerSelection,
  fallback: string | null = null,
) {
  if (typeof window === "undefined" || window.desktopBridge?.pac) return enteredId;
  if (browserFallback?.selectedId === selectedId) return browserFallback.environmentId;
  return enteredId ?? selectedId ?? fallback;
}

/** A scoped view may outlive the active workspace. Unbound pages can use their own computer. */
export function matchesPacWorkspace(
  owner: string,
  selection = useSelectedComputer.getState(),
): boolean {
  return (
    isPacWeb() ||
    (selection === useSelectedComputer.getState() && workspaceChoice(selection, owner) === owner)
  );
}

/** Invalidate pending UI synchronously, even if React batches a round trip to another computer. */
export function subscribePacWorkspaceChange(onChange: () => void): () => void {
  return useSelectedComputer.subscribe((next, previous) => {
    if (!isPacWeb() && workspaceChoice(next) !== workspaceChoice(previous)) onChange();
  });
}

/** Commands outside React read at dispatch time, including after a switch. */
export function readPacWorkspaceId(primary: EnvironmentId | null): string | null {
  if (!isPacProduct()) return null;
  if (isPacWeb()) return primary;
  // The browser development build has no account picker on first load.
  return workspaceChoice(useSelectedComputer.getState(), primary);
}
