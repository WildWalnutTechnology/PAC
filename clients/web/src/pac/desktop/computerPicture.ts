import { useSyncExternalStore } from "react";

/** A few desktops (default, a bot's, a Space's) cover the usual back and forth. */
const PICTURE_LIMIT = 4;
const PICTURE_MAX_EDGE = 1280;

const pictures = new Map<string, string>();
const encoding = new Map<string, number>();
const listeners = new Set<() => void>();
let sequence = 0;

/** The picture's identity: one cloud computer's desktop. */
export function computerPictureKey(environmentId: string | null, desktopId: string | undefined) {
  return environmentId === null ? null : JSON.stringify([environmentId, desktopId ?? null]);
}

/**
 * Keeps a small JPEG of the last frame for the next window on the same desktop to show while it
 * connects. Only in memory: never stored, and dropped with the page.
 */
export function rememberComputerPicture(key: string | null, source: Element | null): void {
  if (key === null || !(source instanceof HTMLCanvasElement)) return;
  const { width, height } = source;
  if (width === 0 || height === 0) return;
  const scale = Math.min(1, PICTURE_MAX_EDGE / Math.max(width, height));
  const copy = document.createElement("canvas");
  copy.width = Math.round(width * scale);
  copy.height = Math.round(height * scale);
  const context = copy.getContext("2d", { alpha: false });
  if (!context) return;
  // The caller clears or drops its canvas right after this: copy now, encode later.
  context.drawImage(source, 0, 0, copy.width, copy.height);
  const token = ++sequence;
  encoding.set(key, token);
  copy.toBlob(
    (blob) => {
      if (encoding.get(key) !== token) return;
      encoding.delete(key);
      if (!blob) return;
      const previous = pictures.get(key);
      if (previous) URL.revokeObjectURL(previous);
      pictures.delete(key);
      pictures.set(key, URL.createObjectURL(blob));
      for (const [oldest, url] of pictures) {
        if (pictures.size <= PICTURE_LIMIT) break;
        URL.revokeObjectURL(url);
        pictures.delete(oldest);
      }
      for (const listener of listeners) listener();
    },
    "image/jpeg",
    0.8,
  );
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The last frame seen of this desktop as an object URL, or null. */
export function useComputerPicture(key: string | null): string | null {
  const read = () => (key === null ? null : (pictures.get(key) ?? null));
  return useSyncExternalStore(subscribe, read, read);
}
