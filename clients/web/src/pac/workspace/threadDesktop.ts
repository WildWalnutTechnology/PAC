import { appName } from "../appNames";
import { DEFAULT_DESKTOP_SPACE_ID } from "@t3tools/pac-contracts";
import type { PacApi } from "../api";
import type { DesktopTab } from "../desktop/desktop.logic";
import {
  activateDesktopTab,
  activeSpaceOf,
  desktopCacheOf,
  desktopTabsOf,
  selectDesktopSpace,
  openDesktopWindow,
} from "../desktop/desktopStore";
import { focusPoppedOutWindowIfOpen } from "../desktop/appWindows";
import type { PanelWindow } from "./pacThreadApps.logic";

/** The runtime already opened this window. Raising it must never submit a second open. */
export function revealThreadWindow(api: PacApi | null, key: string, id: string, spaceId?: string) {
  const cache = desktopCacheOf(key);
  if (cache.state?.spaces?.length) {
    const destination = spaceId ?? DEFAULT_DESKTOP_SPACE_ID;
    if (
      destination !== activeSpaceOf(cache)?.spaceId &&
      cache.state.spaces.some((space) => space.spaceId === destination)
    ) {
      void selectDesktopSpace(api, key, destination);
    }
  }
  if (desktopTabsOf(desktopCacheOf(key)).some((tab) => tab.id === id)) activateDesktopTab(key, id);
}

/** A session can have several tasks. Prefer the one the user is looking at, then recent
 * live tasks and finally previous work. Pinned position and desktop numbers are not recency. */
export async function openThreadWindow(
  api: PacApi | null,
  key: string,
  threadId: string,
  request: PanelWindow,
) {
  const { appId, target } = request;
  const apps = desktopCacheOf(key).apps;
  const title = appName(appId, apps?.find((app) => app.id === appId)?.title ?? request.title);
  if (await focusPoppedOutWindowIfOpen({ api, environmentId: key, appId, target, title, apps }))
    return;
  const cache = desktopCacheOf(key);
  const current = activeSpaceOf(cache);
  const tasks = (cache.state?.spaces ?? [])
    .filter((space) => (space.agent ? space.agent.threadId : space.boundThreadId) === threadId)
    .toSorted(
      (a, b) =>
        Number(b === current) - Number(a === current) ||
        Number(!!b.agent) - Number(!!a.agent) ||
        (b.agent?.updatedAt ?? b.updatedAt).localeCompare(a.agent?.updatedAt ?? a.updatedAt) ||
        b.number - a.number,
    );
  const home = tasks[0] ?? current;
  const matches = desktopTabsOf(cache).filter(
    (tab) => tab.appId === appId && (tab.target ?? null) === (target ?? null),
  );
  const onSpace = (spaceId: string | undefined) =>
    matches.find((tab) => (tab.spaceId ?? DEFAULT_DESKTOP_SPACE_ID) === spaceId);
  let existing: DesktopTab | undefined;
  for (const space of tasks) {
    existing = onSpace(space.spaceId);
    if (existing) break;
  }
  // An app launch with no document must not redirect to another session's task.
  existing ??=
    target === undefined ? onSpace(home?.spaceId) : (onSpace(current?.spaceId) ?? matches[0]);
  if (existing) {
    revealThreadWindow(api, key, existing.id, existing.spaceId);
    return;
  }
  if (home && home.spaceId !== current?.spaceId) {
    void selectDesktopSpace(api, key, home.spaceId);
  }
  await openDesktopWindow({ api, key, ...request, title });
}
