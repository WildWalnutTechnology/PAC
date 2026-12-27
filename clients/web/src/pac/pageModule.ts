import { createElement, type ComponentType, type ReactNode, useSyncExternalStore } from "react";

import { preloadChunk, trackRequiredChunkLoad } from "~/lib/chunkReloadGuard";

type Page<Props> = { default: ComponentType<Props> };

/**
 * Navigation and pointer intent share the same import. Render a warm page immediately.
 * A cold import updates only its current subscribers as soon as it resolves, without
 * suspending the route or waiting for a second loading boundary to reveal it.
 */
export function pageModule<Props>(load: () => Promise<Page<Props>>) {
  let result: Page<Props> | { error: unknown } | null = null;
  let pending: Promise<void> | null = null;
  let readers = 0;

  function start() {
    pending ??= load()
      .then((page) => {
        result = page;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  }

  return {
    preload() {
      if (result && "default" in result) return Promise.resolve();
      if (pending) return pending.catch(() => {});
      const request = start();
      preloadChunk(() => request);
      // Speculation can fail offline. The next actual visit still gets a chance to load.
      return request.catch(() => {});
    },
    getSnapshot: () => result,
    subscribe(notify: () => void) {
      let active = true;
      readers++;
      if (!result) {
        void trackRequiredChunkLoad(start).then(
          () => {
            if (active) notify();
          },
          (error: unknown) => {
            if (!active) return;
            result = { error };
            notify();
          },
        );
      }
      return () => {
        active = false;
        readers--;
        // A failed visit belongs to its error boundary. Allow navigation back to retry.
        if (readers === 0 && result && "error" in result) result = null;
      };
    },
  };
}

export function PageSlot<Props extends object>({
  page,
  props,
  fallback,
}: {
  readonly page: ReturnType<typeof pageModule<Props>>;
  readonly props: Props;
  readonly fallback: ReactNode;
}) {
  const result = useSyncExternalStore(page.subscribe, page.getSnapshot, page.getSnapshot);
  if (!result) return fallback;
  if ("error" in result) throw result.error;
  return createElement(result.default, props);
}
