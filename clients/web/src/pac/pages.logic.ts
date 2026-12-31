import { isCommunity } from "./community.ts";
/** Which PAC page a URL is, without React: used by the route, the rail and the shell. */

import type { RegisteredRouter } from "@tanstack/react-router";

/** The URL moves one commit before the outlet. Read the old page and its search
 * together until the new matches are ready, so the outgoing view needn't rebuild. */
export function shownLocation(state: RegisteredRouter["state"]) {
  return state.isLoading ? (state.resolvedLocation ?? state.location) : state.location;
}

const PAC_PAGE_IDS = [
  "bots",
  "files",
  "create",
  "space",
  "docs",
  "desktop",
  "memory",
  "computers",
  "settings",
  "onboarding",
  "remote",
  "app",
] as const;
export type PacPageId = (typeof PAC_PAGE_IDS)[number];

/** Where a bare `/pac/<page>` lands, for pages whose URL always names a part. */
const PAC_PAGE_DEFAULT_SUBPATH: Partial<Record<PacPageId, string>> = {
  settings: "general",
};

/** Pages drawn without the icon rail. */
export const PAC_FULLSCREEN_PAGES: ReadonlySet<PacPageId> = new Set([
  "onboarding",
  "remote",
  "app",
]);

export interface PacPageLocation {
  readonly id: PacPageId;
  /** The rest of the path after `/pac/<page>/`, without leading or trailing slashes. */
  readonly subpath: string;
}

const isPageId = (value: string): value is PacPageId =>
  (PAC_PAGE_IDS as readonly string[]).includes(value);

/** `files/Documents/a` (the route's splat) to a page and its subpath; null for anything else. */
export function resolvePacPage(splat: string): PacPageLocation | null {
  const [head = "", ...rest] = splat.split("/").filter((part) => part.length > 0);
  if (!isPageId(head)) return null;
  return { id: head, subpath: rest.join("/") };
}

/** The PAC page a pathname shows, or null when it is not one (the workspace, upstream pages). */
export function pacPageOfPath(pathname: string): PacPageLocation | null {
  if (pathname !== "/pac" && !pathname.startsWith("/pac/")) return null;
  return resolvePacPage(pathname.slice("/pac".length));
}

export function pacPagePath(id: PacPageId, subpath = ""): string {
  const rest = subpath.replace(/^\/+|\/+$/g, "");
  return rest.length > 0 ? `/pac/${id}/${rest}` : `/pac/${id}`;
}

/** The splat to redirect to when a page needs a subpath and the URL has none; else null. */
export function pacPageRedirect(location: PacPageLocation): string | null {
  if (isCommunity && (
    location.id === "computers" || location.id === "remote" || location.id === "onboarding" ||
    (location.id === "desktop" && location.subpath === "devices")
  )) return "desktop";
  const fallback = PAC_PAGE_DEFAULT_SUBPATH[location.id];
  return location.subpath === "" && fallback !== undefined ? `${location.id}/${fallback}` : null;
}

export const WORK_TASKS_SUBPATH = "work/tasks";

/** A supervisor can belong to multiple projects on the same host. */
export function workBotSubpath(target: {
  readonly environmentId: string;
  readonly projectId: string;
  readonly botId: string;
}) {
  return [target.botId, "workspace", target.environmentId, target.projectId].join("/");
}

/** Existing Bot and channel links open their conversation. Work selections have a dedicated path. */
export function isBotWorkPath(subpath: string): boolean {
  return subpath === "" || subpath === "work" || subpath.startsWith("work/");
}

/** `workspace` is Explore, `assistants` the Bot conversations and `bots` the Work section. */
export type PacRailDestination =
  | Exclude<PacPageId, "onboarding" | "remote" | "app">
  | "workspace"
  | "assistants";

/** The rail entry to show as current. Everything that is not a PAC page belongs to the workspace. */
export function pacRailDestination(pathname: string): PacRailDestination {
  const page = pacPageOfPath(pathname);
  if (page === null || page.id === "onboarding" || page.id === "remote" || page.id === "app") {
    return "workspace";
  }
  if (page.id === "bots" && !isBotWorkPath(page.subpath)) return "assistants";
  return page.id;
}
