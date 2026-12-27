/**
 * 桌面个性化 per computer, kept on this device: the settings in localStorage, the user's own
 * wallpaper images in IndexedDB (they are too big for localStorage).
 */
import { useEffect, useState } from "react";
import { create } from "zustand";
import { randomUUID } from "~/lib/utils";

import {
  addUpload,
  DEFAULT_APPEARANCE,
  fitWithin,
  nextFavorite,
  normalizeAppearance,
  removeUpload,
  toneOfLuminance,
  type DesktopAppearance,
  type DesktopGridCell,
  type DesktopPosition,
} from "./appearance.logic";

const STORAGE_KEY = "pac:desktop:appearance:v1";

function readStored(): Record<string, DesktopAppearance> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (typeof parsed !== "object" || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed).map(([key, value]) => [key, normalizeAppearance(value)]),
    );
  } catch {
    return {};
  }
}

const useAppearanceStore = create<{ readonly byComputer: Record<string, DesktopAppearance> }>(
  () => ({ byComputer: typeof window === "undefined" ? {} : readStored() }),
);

function persist() {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(useAppearanceStore.getState().byComputer),
    );
  } catch {
    // Kept in memory for this session.
  }
}

export function readDesktopAppearance(key: string | null): DesktopAppearance {
  return key === null
    ? DEFAULT_APPEARANCE
    : (useAppearanceStore.getState().byComputer[key] ?? DEFAULT_APPEARANCE);
}

export function useDesktopAppearance(key: string | null): DesktopAppearance {
  return useAppearanceStore((store) =>
    key === null ? DEFAULT_APPEARANCE : (store.byComputer[key] ?? DEFAULT_APPEARANCE),
  );
}

export function updateAppearance(
  key: string,
  change: (appearance: DesktopAppearance) => DesktopAppearance,
): void {
  useAppearanceStore.setState((store) => ({
    byComputer: {
      ...store.byComputer,
      [key]: change(store.byComputer[key] ?? DEFAULT_APPEARANCE),
    },
  }));
  persist();
}

export function hideDesktopWidget(
  key: string,
  id: string,
  cells?: Readonly<Record<string, DesktopGridCell>>,
) {
  updateAppearance(key, (current) => {
    // Remember automatic widget slots too, so removing the first copy doesn't
    // pull its siblings into its place. Keep explicitly dragged positions.
    const gridPositions = { ...current.gridPositions };
    let changed = false;
    for (const widget of current.widgetIds) {
      const cell = cells?.[widget];
      if (cell && !gridPositions[widget]) {
        gridPositions[widget] = cell;
        changed = true;
      }
    }
    return {
      ...current,
      gridPositions: changed ? gridPositions : current.gridPositions,
      hiddenWidgets: [...new Set([...current.hiddenWidgets, id])],
    };
  });
}

export function addDesktopWidget(key: string, kind: string) {
  updateAppearance(key, (current) => {
    const id = "widget:" + kind;
    // Restoring the original instance also restores its saved position.
    const hidden = current.hiddenWidgets.find((item) => item === id || item.startsWith(id + ":"));
    if (hidden) {
      return {
        ...current,
        showWidgets: true,
        hiddenWidgets: current.hiddenWidgets.filter((item) => item !== hidden),
      };
    }
    const widgetId = current.widgetIds.includes(id) ? id + ":" + randomUUID() : id;
    return { ...current, showWidgets: true, widgetIds: [...current.widgetIds, widgetId] };
  });
}

// The same computer may be open in more than one desktop view.
const rotations = new Map<string, { views: number; dispose: () => void }>();

function startRotation(key: string) {
  let current = readDesktopAppearance(key);
  let remaining = current.rotationMinutes * 60_000;
  let started = 0;
  let timer: number | undefined;

  function resume() {
    if (
      document.hidden ||
      timer !== undefined ||
      !current.rotationMinutes ||
      current.favorites.length < 2
    ) {
      return;
    }
    started = performance.now();
    timer = window.setTimeout(() => {
      timer = undefined;
      if (document.hidden) {
        remaining = 0;
        return;
      }
      updateAppearance(key, nextFavorite);
    }, remaining);
  }

  function onVisibilityChange() {
    if (!document.hidden) {
      resume();
    } else if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
      remaining = Math.max(0, remaining - (performance.now() - started));
    }
  }

  const unsubscribe = useAppearanceStore.subscribe(() => {
    const next = readDesktopAppearance(key);
    if (next.wallpaper === current.wallpaper && next.rotationMinutes === current.rotationMinutes) {
      return;
    }
    window.clearTimeout(timer);
    timer = undefined;
    current = next;
    remaining = current.rotationMinutes * 60_000;
    resume();
  });
  document.addEventListener("visibilitychange", onVisibilityChange);
  resume();
  return () => {
    unsubscribe();
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}

export function useWallpaperRotation(key: string | null, appearance: DesktopAppearance) {
  const enabled = appearance.rotationMinutes > 0 && appearance.favorites.length >= 2;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- own a shared timer only while a rotating desktop is mounted.
  useEffect(() => {
    if (key === null || !enabled) return;
    const rotation = rotations.get(key) ?? { views: 0, dispose: startRotation(key) };
    rotations.set(key, rotation);
    rotation.views++;
    return () => {
      if (--rotation.views > 0) return;
      rotation.dispose();
      rotations.delete(key);
    };
  }, [enabled, key]);
}

export interface ArrangementSnapshot {
  readonly positions: Readonly<Record<string, DesktopPosition>>;
  readonly gridPositions: Readonly<Record<string, DesktopGridCell>>;
}

// Keyed by the resulting `gridPositions` reference (or `positions` reference when `gridPositions` is
// untouched). Subsequent manual moves create new references and naturally invalidate stale undo state.
const undoByComputer = new Map<
  string,
  {
    readonly currentPositions: DesktopAppearance["positions"];
    readonly currentGridPositions: DesktopAppearance["gridPositions"];
    readonly snapshot: ArrangementSnapshot;
  }
>();

export function canUndoArrangement(appearance: DesktopAppearance, key?: string): boolean {
  if (key !== undefined) {
    const entry = undoByComputer.get(key);
    return (
      entry !== undefined &&
      entry.currentPositions === appearance.positions &&
      entry.currentGridPositions === appearance.gridPositions
    );
  }
  for (const entry of undoByComputer.values()) {
    if (
      entry.currentPositions === appearance.positions &&
      entry.currentGridPositions === appearance.gridPositions
    ) {
      return true;
    }
  }
  return false;
}

export function commitDesktopArrangement(
  key: string,
  compute: (current: ArrangementSnapshot) => ArrangementSnapshot,
): void {
  updateAppearance(key, (current) => {
    const before: ArrangementSnapshot = {
      positions: current.positions,
      gridPositions: current.gridPositions,
    };
    const next = compute(before);
    if (next.positions === current.positions && next.gridPositions === current.gridPositions) {
      return current;
    }
    const positions = next.positions === current.positions ? { ...next.positions } : next.positions;
    const gridPositions =
      next.gridPositions === current.gridPositions ? { ...next.gridPositions } : next.gridPositions;
    undoByComputer.set(key, {
      currentPositions: positions,
      currentGridPositions: gridPositions,
      snapshot: before,
    });
    return { ...current, positions, gridPositions };
  });
}

export function arrangeDesktop(
  key: string,
  align?: (positions: DesktopAppearance["positions"]) => DesktopAppearance["positions"],
): void {
  commitDesktopArrangement(key, (before) => {
    if (align) {
      const positions = align(before.positions);
      return { positions, gridPositions: before.gridPositions };
    }
    if (
      Object.keys(before.positions).length === 0 &&
      Object.keys(before.gridPositions).length === 0
    ) {
      return before;
    }
    return { positions: {}, gridPositions: {} };
  });
}

export function undoDesktopArrangement(key: string): void {
  updateAppearance(key, (current) => {
    const entry = undoByComputer.get(key);
    if (
      !entry ||
      entry.currentPositions !== current.positions ||
      entry.currentGridPositions !== current.gridPositions
    ) {
      return current;
    }
    undoByComputer.delete(key);
    return {
      ...current,
      positions: entry.snapshot.positions,
      gridPositions: entry.snapshot.gridPositions,
    };
  });
}

export function restoreAppearanceDefaults(key: string): void {
  undoByComputer.delete(key);
  updateAppearance(key, ({ uploads, favorites }) => ({
    ...DEFAULT_APPEARANCE,
    uploads,
    favorites,
  }));
}

/** Back to the default look; the uploaded images are deleted too. */
export function resetAppearance(key: string): void {
  const uploads = useAppearanceStore.getState().byComputer[key]?.uploads ?? [];
  for (const upload of uploads) void deleteImage(upload.id);
  undoByComputer.delete(key);
  updateAppearance(key, () => DEFAULT_APPEARANCE);
}

const DB_NAME = "pac-desktop";
const DB_STORE = "wallpapers";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(DB_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB unavailable"));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = run(db.transaction(DB_STORE, mode).objectStore(DB_STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
    });
  } finally {
    db.close();
  }
}

/** Object URLs of loaded images, kept for the session so switching back is instant. */
const urls = new Map<string, string>();

async function deleteImage(id: string): Promise<void> {
  const url = urls.get(id);
  if (url) URL.revokeObjectURL(url);
  urls.delete(id);
  await withStore("readwrite", (store) => store.delete(id)).catch(() => undefined);
}

/** An object URL for an uploaded wallpaper, or null while it loads or when it is gone. */
export function useWallpaperImage(id: string | null): string | null {
  const [loaded, setLoaded] = useState<{ id: string; url: string | null } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the image from IndexedDB
  useEffect(() => {
    if (id === null || urls.has(id)) return;
    let live = true;
    void withStore<Blob | undefined>("readonly", (store) => store.get(id)).then(
      (blob) => {
        if (blob instanceof Blob && !urls.has(id)) urls.set(id, URL.createObjectURL(blob));
        if (live) setLoaded({ id, url: urls.get(id) ?? null });
      },
      () => {
        if (live) setLoaded({ id, url: null });
      },
    );
    return () => {
      live = false;
    };
  }, [id]);
  if (id === null) return null;
  return urls.get(id) ?? (loaded?.id === id ? loaded.url : null);
}

const MAX_EDGE = 3840;
const MAX_FILE_BYTES = 40 * 1024 * 1024;

/** Why a picture could not become the wallpaper. */
export type WallpaperUploadFailure = "not-image" | "too-large" | "unreadable" | "storage";

/**
 * Scales the image to at most 3840 px on its long side, stores it and makes it this computer's
 * wallpaper.
 */
export async function uploadWallpaper(
  key: string,
  file: File,
): Promise<WallpaperUploadFailure | null> {
  if (!file.type.startsWith("image/")) return "not-image";
  if (file.size > MAX_FILE_BYTES) return "too-large";
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return "unreadable";
  }
  const size = fitWithin(bitmap.width, bitmap.height, MAX_EDGE);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) return "unreadable";
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close();

  // Average luminance from a 16×16 thumbnail decides light or dark text on it.
  const probe = document.createElement("canvas");
  probe.width = 16;
  probe.height = 16;
  const probeContext = probe.getContext("2d");
  let average = 0;
  if (probeContext) {
    probeContext.drawImage(canvas, 0, 0, 16, 16);
    const data = probeContext.getImageData(0, 0, 16, 16).data;
    for (let index = 0; index < data.length; index += 4) {
      average +=
        (0.2126 * data[index]! + 0.7152 * data[index + 1]! + 0.0722 * data[index + 2]!) / 255;
    }
    average /= data.length / 4;
  }

  const keepPng = file.type === "image/png" || file.type === "image/webp";
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, keepPng ? "image/png" : "image/jpeg", 0.92),
  );
  if (!blob) return "unreadable";
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await withStore("readwrite", (store) => store.put(blob, id));
  } catch {
    return "storage";
  }
  urls.set(id, URL.createObjectURL(blob));
  let dropped: ReadonlyArray<string> = [];
  updateAppearance(key, (appearance) => {
    const result = addUpload(appearance, { id, tone: toneOfLuminance(average) });
    dropped = result.dropped;
    return result.appearance;
  });
  for (const old of dropped) void deleteImage(old);
  return null;
}

export function deleteWallpaper(key: string, id: string): void {
  updateAppearance(key, (appearance) => removeUpload(appearance, id));
  void deleteImage(id);
}
