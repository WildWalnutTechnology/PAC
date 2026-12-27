import type { EnvironmentId, ProviderInstanceId, ScopedThreadRef } from "@t3tools/contracts";
import { useLayoutEffect } from "react";
import { create } from "zustand";

import { composerTargetKey, type DraftId } from "~/composerDraftStore";

interface Selection {
  readonly environmentId: EnvironmentId;
  readonly providerId: ProviderInstanceId;
  readonly model: string;
}

// A side chat can have its own composer mounted alongside the current thread.
const useSelections = create<ReadonlyMap<string, Selection>>(() => new Map());

export function usePublishComposerQuota(
  target: ScopedThreadRef | DraftId | null,
  environmentId: EnvironmentId,
  providerId: ProviderInstanceId | undefined,
  model: string,
) {
  const key = target === null ? null : composerTargetKey(target);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publish the picker's committed selection to the persistent PAC rail before paint.
  useLayoutEffect(() => {
    if (key === null || !providerId) return;
    const selection = { environmentId, providerId, model };
    useSelections.setState((prev) => new Map(prev).set(key, selection), true);
    return () => {
      useSelections.setState((prev) => {
        if (prev.get(key) !== selection) return prev;
        const next = new Map(prev);
        next.delete(key);
        return next;
      }, true);
    };
  }, [key, environmentId, providerId, model]);
}

export function useComposerQuota(key: string | null) {
  return useSelections((state) => (key === null ? undefined : state.get(key)));
}
