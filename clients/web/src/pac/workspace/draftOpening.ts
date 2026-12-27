import { create } from "zustand";
import { isPacProduct } from "../product";
import { subscribePacWorkspaceChange } from "../workspaceScope";

type DraftOpening = { readonly from: string };
const useOpening = create<{ opening: DraftOpening | null }>(() => ({ opening: null }));

/** Cover the wait for a cloud scratch folder as well as navigation into a project draft. */
export function trackDraftOpening<T>(open: () => Promise<T>): Promise<T> {
  if (!isPacProduct() || typeof window === "undefined") return open();
  const opening = { from: window.location.href };
  const finish = () => {
    unsubscribe();
    if (useOpening.getState().opening === opening) useOpening.setState({ opening: null });
  };
  const unsubscribe = subscribePacWorkspaceChange(finish);
  useOpening.setState({ opening });
  try {
    return open().finally(finish);
  } catch (error) {
    finish();
    throw error;
  }
}

export function useOpeningDraftHere() {
  return useOpening((state) => state.opening?.from === window.location.href);
}

export const onDraftOpening = (capture: () => void) =>
  useOpening.subscribe((state) => {
    if (state.opening) capture();
  });
