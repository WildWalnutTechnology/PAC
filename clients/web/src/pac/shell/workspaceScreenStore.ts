import { create } from "zustand";
import { usePacWorkspaceSidebarStore } from "./workspaceSidebarStore";

/**
 * The screen panel pinned beside the workspace. It lives here rather than in
 * `WorkspaceScreenLayout` so the conversation header's right-panel toggle can
 * close it instead of opening a second panel next to it.
 */
type Pinned<T> = { readonly userKey: string; readonly target: T };

export const useWorkspaceScreenStore = create<{ pinned: Pinned<unknown> | null }>(() => ({
  pinned: null,
}));

export function pinWorkspaceScreen<T>(pinned: Pinned<T> | null) {
  useWorkspaceScreenStore.setState({ pinned });
}

export function closeWorkspaceScreen() {
  useWorkspaceScreenStore.setState({ pinned: null });
}

// Discard the session on an account change, including a sign-out followed by
// a sign-in to the same account. Hiding it would reopen the previous screen.
const unsubscribe = usePacWorkspaceSidebarStore.subscribe((next, previous) => {
  if (next.userKey !== previous.userKey) closeWorkspaceScreen();
});
if (import.meta.hot) import.meta.hot.dispose(unsubscribe);

/** The pinned target for the signed-in user, or null; a previous user's target never shows. */
export function usePinnedWorkspaceScreen<T>(): T | null {
  const userKey = usePacWorkspaceSidebarStore((s) => s.userKey);
  const pinned = useWorkspaceScreenStore((s) => s.pinned);
  return pinned && pinned.userKey === userKey ? (pinned.target as T) : null;
}
