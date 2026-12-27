import { useSyncExternalStore } from "react";

// Many rows can reference a single asset. Share its load and let the last
// subscriber release the image (including blobs owned by an uninstalled theme).
interface PendingImage {
  readonly image: HTMLImageElement;
  readonly listeners: Set<() => void>;
  ready: boolean;
}

const sources = new Map<string, PendingImage>();

/** A CSS mask fetches cross-origin images anonymously. Probe with the same policy. */
export function useReadyThemeImage(src: string | undefined, mask = false): boolean {
  const anonymous = mask && !!src && /^https:/i.test(src);
  const key = anonymous ? `mask:${src}` : src;
  const subscribe = (notify: () => void) => {
    if (!key || !src) return () => {};
    let entry = sources.get(key);
    if (!entry) {
      const image = new Image();
      const pending: PendingImage = { image, ready: false, listeners: new Set() };
      sources.set(key, pending);
      entry = pending;
      image.onload = () => {
        pending.ready = true;
        for (const listener of pending.listeners) listener();
      };
      if (anonymous) image.crossOrigin = "anonymous";
      image.src = src;
    }
    const { listeners, image } = entry;
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
      if (listeners.size) return;
      // React can resubscribe during a commit. Keep the decoded image through that hand-off.
      queueMicrotask(() => {
        if (listeners.size || sources.get(key) !== entry) return;
        image.onload = null;
        sources.delete(key);
      });
    };
  };
  return useSyncExternalStore(
    subscribe,
    () => !!key && sources.get(key)?.ready === true,
    () => false,
  );
}

/** Keep a validated theme URL inside a single, quoted CSS url() token. */
export function themeImageCssUrl(src: string): string {
  return `url(${JSON.stringify(src)})`;
}
