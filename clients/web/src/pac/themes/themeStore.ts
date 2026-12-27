/**
 * 主题商店 on this device: the themes that ship with the App, the ones the user imported (their
 * XML kept in IndexedDB) and the theme in use (localStorage). The theme's icons and Agent looks
 * apply to the whole App; applying it also sets the current computer's accent and widget style.
 */
import { create } from "zustand";

import { normalizeAppearance, type DesktopAppearance } from "../desktop/appearance.logic";
import { readDesktopAppearance, updateAppearance } from "../desktop/appearanceStore";
import {
  themeIconFor,
  THEME_3D_ID,
  type IconTarget,
  type PacTheme,
  type ThemeIcon,
  type ThemeProblem,
} from "./theme.logic";
import { parseThemeXml } from "./themeXml";

export { THEME_3D_ID };
const RETIRED_THEMES = ["paper-ink", "neon-night", "forest-studio"];

export interface InstalledTheme {
  readonly theme: PacTheme;
  /** The file as imported, for export. */
  readonly xml: string;
  readonly installedAt: number;
}

interface ThemeState {
  readonly imported: Readonly<Record<string, InstalledTheme>>;
  readonly activeId: string | null;
  /** IndexedDB has been read (imported themes are known). */
  readonly ready: boolean;
}

const ACTIVE_KEY = "pac:themes:active:v1";

function readActive(): string | null {
  try {
    const id = window.localStorage.getItem(ACTIVE_KEY);
    if (id !== null && RETIRED_THEMES.includes(id)) {
      window.localStorage.removeItem(ACTIVE_KEY);
      return null;
    }
    return id;
  } catch {
    return null;
  }
}

const useThemeStore = create<ThemeState>(() => ({
  imported: {},
  activeId: typeof window === "undefined" ? null : readActive(),
  ready: false,
}));

/**
 * Embedded pictures become blob URLs once, so each icon on screen does not carry its own copy of
 * the image text in the DOM.
 */
function displayUrl(src: string): string {
  if (!src.startsWith("data:") || typeof URL.createObjectURL !== "function") return src;
  const comma = src.indexOf(",");
  const header = src.slice(5, comma);
  const body = src.slice(comma + 1);
  const type = header.split(";")[0] || "application/octet-stream";
  try {
    let blob: Blob;
    if (header.includes(";base64")) {
      const binary = atob(body);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1)
        bytes[index] = binary.charCodeAt(index);
      blob = new Blob([bytes], { type });
    } else {
      blob = new Blob([decodeURIComponent(body)], { type });
    }
    return URL.createObjectURL(blob);
  } catch {
    return src;
  }
}

function materialize(theme: PacTheme): PacTheme {
  const icons: Record<string, ThemeIcon> = {};
  for (const [target, icon] of Object.entries(theme.icons)) {
    icons[target] = { ...icon, src: displayUrl(icon.src) };
  }
  return {
    ...theme,
    preview: theme.preview === null ? null : displayUrl(theme.preview),
    icons,
    agents: theme.agents.map((agent) => ({
      ...agent,
      src: agent.src && displayUrl(agent.src),
      ...(agent.states
        ? {
            states: Object.fromEntries(
              Object.entries(agent.states).map(([state, src]) => [state, displayUrl(src)]),
            ),
          }
        : {}),
    })),
  };
}

function release(theme: PacTheme): void {
  const urls = [
    theme.preview,
    ...Object.values(theme.icons).map((icon) => icon.src),
    ...theme.agents.flatMap((agent) => [agent.src, ...Object.values(agent.states ?? {})]),
  ];
  for (const url of urls) if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
}

const DB_NAME = "pac-themes";
const DB_STORE = "themes";

interface StoredTheme {
  readonly id: string;
  readonly xml: string;
  readonly installedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(DB_STORE, { keyPath: "id" });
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
      const transaction = db.transaction(DB_STORE, mode);
      const request = run(transaction.objectStore(DB_STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB write failed"));
    });
  } finally {
    db.close();
  }
}

let loading: Promise<void> | null = null;

/** Reads the imported themes once; safe to call from anywhere. */
export function loadImportedThemes(): Promise<void> {
  if (loading) return loading;
  if (typeof window === "undefined" || !("indexedDB" in window)) {
    useThemeStore.setState({ ready: true });
    return Promise.resolve();
  }
  loading = withStore<StoredTheme[]>("readonly", (store) => store.getAll())
    .then((rows) => {
      const imported: Record<string, InstalledTheme> = {};
      for (const row of rows) {
        const result = parseThemeXml(row.xml);
        if (!result.ok || result.theme.id !== row.id) continue;
        imported[result.theme.id] = {
          theme: materialize(result.theme),
          xml: row.xml,
          installedAt: row.installedAt,
        };
      }
      const { activeId } = useThemeStore.getState();
      if (activeId !== null && activeId !== THEME_3D_ID && !Object.hasOwn(imported, activeId))
        clearTheme(null);
      useThemeStore.setState({ imported, ready: true });
    })
    .catch(() => useThemeStore.setState({ ready: true }));
  return loading;
}

// One small read at start: the active theme may be an imported one.
if (typeof window !== "undefined") void loadImportedThemes();

function lookup(state: ThemeState, id: string | null): InstalledTheme | null {
  if (id === null || !Object.hasOwn(state.imported, id)) return null;
  return state.imported[id] ?? null;
}

/** Imported XML themes on this device, newest first. */
export function useInstalledThemes(): {
  readonly themes: ReadonlyArray<InstalledTheme>;
  readonly ready: boolean;
} {
  const imported = useThemeStore((state) => state.imported);
  const ready = useThemeStore((state) => state.ready);
  return {
    themes: Object.values(imported).toSorted((left, right) => right.installedAt - left.installedAt),
    ready,
  };
}

export function useActiveThemeId(): string | null {
  return useThemeStore((state) => state.activeId);
}

export function useIs3DTheme(): boolean {
  return useThemeStore(
    (state) =>
      state.activeId === THEME_3D_ID || lookup(state, state.activeId)?.theme.base === THEME_3D_ID,
  );
}

/** Only imported themes supply XML artwork and desktop settings. */
export function useActiveTheme(): PacTheme | null {
  return useThemeStore((state) => lookup(state, state.activeId)?.theme ?? null);
}

export function useThemeIcon(target: IconTarget): ThemeIcon | null {
  return useThemeStore((state) =>
    themeIconFor(lookup(state, state.activeId)?.theme ?? null, target),
  );
}

function setActive(id: string | null): void {
  useThemeStore.setState({ activeId: id });
  try {
    if (id === null) window.localStorage.removeItem(ACTIVE_KEY);
    else window.localStorage.setItem(ACTIVE_KEY, id);
  } catch {
    // Kept for this session.
  }
}

// Desktop preferences belong to a computer. Remember only the values a file overrode,
// so switching themes (even after restart) leaves later manual edits in place.
const LOOK_KEY = "pac:themes:desktop:v1";
type DesktopLook = Pick<DesktopAppearance, "accent" | "widgetStyle" | "accent3D" | "widgetStyle3D">;
interface PreviousLook {
  readonly id: string;
  readonly key: string;
  readonly before: DesktopLook;
}

function readPreviousLook(): PreviousLook | null {
  try {
    const entry = JSON.parse(window.localStorage.getItem(LOOK_KEY) ?? "null");
    if (typeof entry?.key === "string" && entry.id === readActive()) {
      return { id: entry.id, key: entry.key, before: normalizeAppearance(entry.before) };
    }
  } catch {
    // The App can run without local storage.
  }
  return null;
}
let previousLook = readPreviousLook();

function rememberLook(value: PreviousLook | null) {
  previousLook = value;
  try {
    if (value) window.localStorage.setItem(LOOK_KEY, JSON.stringify(value));
    else window.localStorage.removeItem(LOOK_KEY);
  } catch {
    // Kept for this session.
  }
}

function restoreLook() {
  if (!previousLook) return;
  const { id, key, before } = previousLook;
  const theme = lookup(useThemeStore.getState(), id)?.theme;
  if (theme) {
    const [accent, widget] = lookFields(theme);
    updateAppearance(key, (current) => ({
      ...current,
      [accent]: current[accent] === theme.accent ? before[accent] : current[accent],
      [widget]: current[widget] === theme.widgetStyle ? before[widget] : current[widget],
    }));
  }
  rememberLook(null);
}

function lookFields(theme: PacTheme) {
  return theme.base === THEME_3D_ID
    ? (["accent3D", "widgetStyle3D"] as const)
    : (["accent", "widgetStyle"] as const);
}

export function applyTheme(id: string, computerKey: string | null): void {
  const theme = lookup(useThemeStore.getState(), id)?.theme;
  if (!theme && id !== THEME_3D_ID) return;
  restoreLook();
  setActive(id);
  if (!theme || !computerKey || (!theme.accent && !theme.widgetStyle)) return;
  const { accent, widgetStyle, accent3D, widgetStyle3D } = readDesktopAppearance(computerKey);
  rememberLook({ id, key: computerKey, before: { accent, widgetStyle, accent3D, widgetStyle3D } });
  const [color, widget] = lookFields(theme);
  updateAppearance(computerKey, (current) => ({
    ...current,
    [color]: theme.accent ?? current[color],
    [widget]: theme.widgetStyle ?? current[widget],
  }));
}

export function clearTheme(_computerKey: string | null): void {
  restoreLook();
  setActive(null);
}

export type ImportResult =
  | { readonly ok: true; readonly theme: PacTheme; readonly replaced: boolean }
  | {
      readonly ok: false;
      readonly problem: ThemeProblem | { readonly code: "builtin-id" | "storage" };
    };

/** Installs a theme file; one with the same id as an imported theme replaces it. */
export async function importThemeXml(xml: string): Promise<ImportResult> {
  const result = parseThemeXml(xml);
  if (!result.ok) return result;
  const { theme } = result;
  if (theme.id === THEME_3D_ID || theme.id === "pac-default" || RETIRED_THEMES.includes(theme.id)) {
    return { ok: false, problem: { code: "builtin-id" } };
  }
  await loadImportedThemes();
  const installedAt = Date.now();
  try {
    await withStore("readwrite", (store) =>
      store.put({ id: theme.id, xml, installedAt } satisfies StoredTheme),
    );
  } catch {
    return { ok: false, problem: { code: "storage" } };
  }
  const previous = lookup(useThemeStore.getState(), theme.id);
  if (previous && useThemeStore.getState().activeId === theme.id) restoreLook();
  useThemeStore.setState((state) => ({
    imported: {
      ...state.imported,
      [theme.id]: { theme: materialize(theme), xml, installedAt },
    },
  }));
  if (previous) release(previous.theme);
  return { ok: true, theme, replaced: previous !== null };
}

/** Deletes an imported theme; when it was in use PAC's own look comes back. */
export async function removeTheme(id: string, computerKey: string | null): Promise<void> {
  const installed = lookup(useThemeStore.getState(), id);
  if (!installed) return;
  await withStore("readwrite", (store) => store.delete(id));
  if (useThemeStore.getState().activeId === id) clearTheme(computerKey);
  useThemeStore.setState((state) => {
    const { [id]: _removed, ...rest } = state.imported;
    return { imported: rest };
  });
  release(installed.theme);
}
