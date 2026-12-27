/** Pure path, history, column, and sidebar logic for the macOS-style remote folder browser. */

import { fileNameCollator } from "../files/fileNameCollator";

export type MacBrowserViewMode = "grid" | "list" | "columns";

export interface MacBrowserEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: "directory" | "file";
}

export interface MacBrowserCrumb {
  readonly label: string;
  readonly path: string;
  readonly isHome?: boolean;
  readonly isRoot?: boolean;
}

export interface MacBrowserHistory {
  readonly entries: ReadonlyArray<string>;
  readonly index: number;
}

export interface MacBrowserSidebarItem {
  readonly id: string;
  readonly icon: "home" | "desktop" | "documents" | "downloads" | "projects" | "root" | "folder";
  readonly path: string;
  readonly label?: string;
}

const WINDOWS_DRIVE_ROOT = /^[a-zA-Z]:[\\/]?$/u;
const WINDOWS_ABS = /^[a-zA-Z]:[\\/]/u;

export function normalizeBrowserPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "~" || trimmed === "~/" || trimmed === "~\\") return "~";
  if (trimmed === "/") return "/";
  if (WINDOWS_DRIVE_ROOT.test(trimmed)) return `${trimmed.slice(0, 2)}/`;
  const normalized = WINDOWS_ABS.test(trimmed) ? trimmed.replace(/\\/gu, "/") : trimmed;
  return normalized.replace(/\/+$/u, "") || "/";
}

export function isSameBrowserPath(left: string, right: string): boolean {
  return normalizeBrowserPath(left) === normalizeBrowserPath(right);
}

export function parentBrowserPath(raw: string): string | null {
  const normalized = normalizeBrowserPath(raw);
  if (normalized === "~" || normalized === "/" || WINDOWS_DRIVE_ROOT.test(normalized)) {
    return null;
  }
  const slash = normalized.lastIndexOf("/");
  if (slash < 0) return null;
  if (slash === 0) return "/";
  const parent = normalized.slice(0, slash);
  if (WINDOWS_DRIVE_ROOT.test(parent)) return `${parent}/`;
  return parent;
}

export function leafFolderName(raw: string): string {
  const normalized = normalizeBrowserPath(raw);
  if (normalized === "~" || normalized === "/") return normalized;
  if (WINDOWS_DRIVE_ROOT.test(normalized)) return normalized.slice(0, 2);
  const slash = normalized.lastIndexOf("/");
  return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

export function joinBrowserPath(base: string, child: string): string {
  const cleanBase = normalizeBrowserPath(base);
  const cleanChild = child.replace(/^\/+/u, "");
  if (cleanBase === "/") return `/${cleanChild}`;
  if (WINDOWS_DRIVE_ROOT.test(cleanBase)) return `${cleanBase}${cleanChild}`;
  return `${cleanBase}/${cleanChild}`;
}

/**
 * Splits a folder path into clickable Finder path-bar crumbs.
 * Collapses the user's home prefix into a single home crumb when known.
 */
export function buildBrowserBreadcrumbs(
  rawPath: string,
  homePath: string | null = null,
): MacBrowserCrumb[] {
  const path = normalizeBrowserPath(rawPath);
  const home = homePath ? normalizeBrowserPath(homePath) : null;

  if (path === "~") {
    return [{ label: "~", path: "~", isHome: true }];
  }
  if (path.startsWith("~/")) {
    const rest = path.slice(2).split("/").filter(Boolean);
    const crumbs: MacBrowserCrumb[] = [{ label: "~", path: "~", isHome: true }];
    let acc = "~";
    for (const part of rest) {
      acc = `${acc}/${part}`;
      crumbs.push({ label: part, path: acc });
    }
    return crumbs;
  }
  if (home && home !== "/" && home !== "~" && (path === home || path.startsWith(`${home}/`))) {
    const rest =
      path === home
        ? []
        : path
            .slice(home.length + 1)
            .split("/")
            .filter(Boolean);
    const crumbs: MacBrowserCrumb[] = [{ label: leafFolderName(home), path: home, isHome: true }];
    let acc = home;
    for (const part of rest) {
      acc = `${acc}/${part}`;
      crumbs.push({ label: part, path: acc });
    }
    return crumbs;
  }
  if (WINDOWS_ABS.test(path)) {
    const drive = `${path.slice(0, 2)}/`;
    const rest = path.slice(3).split("/").filter(Boolean);
    const crumbs: MacBrowserCrumb[] = [{ label: path.slice(0, 2), path: drive, isRoot: true }];
    let acc = drive;
    for (const part of rest) {
      acc = acc.endsWith("/") ? `${acc}${part}` : `${acc}/${part}`;
      crumbs.push({ label: part, path: acc });
    }
    return crumbs;
  }
  if (path.startsWith("/")) {
    const rest = path.slice(1).split("/").filter(Boolean);
    const crumbs: MacBrowserCrumb[] = [{ label: "/", path: "/", isRoot: true }];
    let acc = "";
    for (const part of rest) {
      acc = `${acc}/${part}`;
      crumbs.push({ label: part, path: acc });
    }
    return crumbs;
  }
  return [{ label: path, path }];
}

/**
 * Column paths shown in Finder Miller-column view: from the anchor crumb down to `currentPath`,
 * capped at the deepest 4 ancestors so columns stay fast and readable.
 */
export function buildColumnChain(
  currentPath: string,
  homePath: string | null = null,
  maxDepth = 4,
): ReadonlyArray<string> {
  const crumbs = buildBrowserBreadcrumbs(currentPath, homePath);
  return crumbs.slice(-maxDepth).map((crumb) => crumb.path);
}

export function createBrowserHistory(initialPath: string): MacBrowserHistory {
  return { entries: [normalizeBrowserPath(initialPath)], index: 0 };
}

export function visitBrowserHistory(
  history: MacBrowserHistory,
  nextPath: string,
): MacBrowserHistory {
  const normalized = normalizeBrowserPath(nextPath);
  if (history.entries[history.index] === normalized) return history;
  const entries = [...history.entries.slice(0, history.index + 1), normalized].slice(-60);
  return { entries, index: entries.length - 1 };
}

export function stepBrowserHistory(history: MacBrowserHistory, delta: -1 | 1): MacBrowserHistory {
  const nextIndex = history.index + delta;
  if (nextIndex < 0 || nextIndex >= history.entries.length) return history;
  return { ...history, index: nextIndex };
}

export const canStepBack = (history: MacBrowserHistory) => history.index > 0;
export const canStepForward = (history: MacBrowserHistory) =>
  history.index < history.entries.length - 1;

export function filterAndSortBrowserEntries(
  entries: ReadonlyArray<MacBrowserEntry>,
  options: {
    readonly query: string;
    readonly showHidden: boolean;
    readonly sortDescending?: boolean;
  },
): MacBrowserEntry[] {
  const nameCollator = fileNameCollator();
  const needle = options.query.trim().toLowerCase();
  const direction = options.sortDescending ? -1 : 1;
  return entries
    .filter((entry) => {
      if (!options.showHidden && entry.name.startsWith(".")) return false;
      if (needle !== "" && !entry.name.toLowerCase().includes(needle)) return false;
      return true;
    })
    .toSorted((left, right) => {
      const kindDiff = Number(right.kind === "directory") - Number(left.kind === "directory");
      if (kindDiff !== 0) return kindDiff;
      return nameCollator.compare(left.name, right.name) * direction;
    });
}

export function buildSidebarFavorites(input: {
  readonly baseDirectory?: string | null;
  readonly homePath?: string | null;
}): MacBrowserSidebarItem[] {
  const home = input.homePath ? normalizeBrowserPath(input.homePath) : "~";
  const items: MacBrowserSidebarItem[] = [
    { id: "home", icon: "home", path: home },
    { id: "desktop", icon: "desktop", path: joinBrowserPath(home, "Desktop") },
    { id: "documents", icon: "documents", path: joinBrowserPath(home, "Documents") },
    { id: "downloads", icon: "downloads", path: joinBrowserPath(home, "Downloads") },
  ];
  const base = input.baseDirectory ? normalizeBrowserPath(input.baseDirectory) : null;
  if (base && !items.some((item) => isSameBrowserPath(item.path, base))) {
    items.push({
      id: "projects",
      icon: "projects",
      path: base,
      label: leafFolderName(base),
    });
  }
  return items;
}
