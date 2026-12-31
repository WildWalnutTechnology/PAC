import { isRemoteApp } from "../community";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { DesktopWindow } from "@t3tools/pac-contracts";
import * as DateTime from "effect/DateTime";
import { useEffect, useRef } from "react";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";

import { desktopCacheOf, desktopTabsOf, useDesktopSync } from "../desktop/desktopStore";
import { usePacApiFor } from "../usePacApi";
import { PacRemoteControlPicker } from "./PacRemoteControlPicker";
import { PAC_APP_IDS } from "../desktop/desktop.logic";
import {
  type AgentActivity,
  type AgentScreenShow,
  agentOpenedAppForThread,
  agentScreenShows,
  dedicatedPanelWindow,
  isPanelAppTab,
  latestAgentWindow,
  panelAppSurface,
} from "./pacThreadApps.logic";
import { appWindowTitle } from "../appNames";
import { usePacWorkspaceId } from "../workspaceScope";
import { pacThreadAppComputer } from "./computers.logic";
import { usePacComputers } from "./useComputers";
import { DEVICE_CONTROL_SURFACE } from "./panelSurfaces";
import { encodeDeviceRemoteTarget, linkedDeviceByTarget } from "./remoteControlTargets.logic";
import { readPacComputerLinkState } from "./useComputerLink";

// Keep one-shot requests consumed across route remounts, even if the user closed the panel.
const recentScreens = new Map<string, number>();
const screenLifetime = 120_000;

/** pac_link_screen_show: the device the Agent wants the user to see, in this thread's panel. */
function showAgentScreen(
  ref: ScopedThreadRef,
  host: EnvironmentId,
  show: AgentScreenShow,
  completedAt: number,
) {
  const devices = readPacComputerLinkState(host)?.devices ?? [];
  const device = linkedDeviceByTarget(devices, show.device);
  useRightPanelStore.getState().openPacApp(ref, {
    appId: DEVICE_CONTROL_SURFACE,
    target: encodeDeviceRemoteTarget(
      host,
      show.unlockRequested ? show.device : (device?.id ?? show.device),
      show.window,
    ),
    ...(show.unlockRequested ? { unlockUntil: completedAt + 45_000 } : {}),
    title: device?.name ?? show.device,
  });
}

function showAgentPanel(ref: ScopedThreadRef, key: EnvironmentId, window: DesktopWindow) {
  const panel = useRightPanelStore.getState();
  const current = selectThreadRightPanelState(panel.byThreadKey, ref);
  if (isRemoteApp(window.appId)) return;
  const dedicated = window.appId === PAC_APP_IDS.browser || window.appId === PAC_APP_IDS.computer;
  if (!dedicated) {
    if (!isPanelAppTab(window.appId)) return;
    const cache = desktopCacheOf(key);
    if (
      cache.state?.spaces?.some(
        (space) => space.spaceId === window.spaceId && space.createdBy === "user",
      )
    )
      return;
    if (
      !desktopTabsOf(cache).some(
        (tab) =>
          tab.id === window.windowId && tab.appId === window.appId && tab.target === window.target,
      )
    )
      return;
  }
  const request = dedicated
    ? dedicatedPanelWindow(window)
    : {
        appId: window.appId,
        agentWindowId: window.windowId,
        title: appWindowTitle(window.appId, window.title),
        ...(window.target ? { target: window.target } : {}),
      };
  const { id } = panelAppSurface(request);
  const shown = current.surfaces.find((surface) => surface.id === id);
  // An app tab follows the agent to its latest document.
  const sameTarget =
    dedicated ||
    (shown?.kind === "pac-app" &&
      shown.agentWindowId === window.windowId &&
      shown.target === window.target);
  if (current.isOpen && current.activeSurfaceId === id && sameTarget) return;
  if (shown && sameTarget) panel.revealSurface(ref, id);
  else panel.openPacApp(ref, request);
}

/** Follow Agent operations in the visible thread and host the remote-control picker. */
export function PacThreadApps(props: {
  readonly threadRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId | null;
  readonly syncDesktop?: boolean;
  readonly liveItems: readonly AgentActivity[] | null;
}) {
  const computers = usePacComputers();
  const syncDesktop = props.syncDesktop ?? true;
  const computer = pacThreadAppComputer(computers, props.environmentId, usePacWorkspaceId());
  const key = computer?.environmentId ?? null;
  const api = usePacApiFor(key);
  const { liveItems, threadRef } = props;
  const lastOrdinal = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal the external panel store once per live agent operation
  useEffect(() => {
    if (!liveItems || !syncDesktop) {
      lastOrdinal.current = null;
      return;
    }
    if (key === null) return;
    const shows = agentScreenShows(liveItems);
    if (shows.length > 0) {
      const now = Date.now();
      for (const [id, expires] of recentScreens) {
        if (expires <= now) recentScreens.delete(id);
      }
      // Initial sync may already contain the completed request. Only reveal the newest one.
      const show = shows.at(-1)!;
      const id = JSON.stringify([key, threadRef.threadId, show.id]);
      const item = liveItems.findLast((entry) => entry.id === show.id);
      const age = item?.completedAt ? now - DateTime.toEpochMillis(item.completedAt) : null;
      const fresh =
        age === null
          ? lastOrdinal.current !== null &&
            item !== undefined &&
            item.ordinal >= lastOrdinal.current
          : Math.abs(age) < screenLifetime;
      if (fresh && !recentScreens.has(id)) {
        recentScreens.set(id, now + screenLifetime);
        showAgentScreen(threadRef, key, show, now - Math.max(0, age ?? 0));
      }
    }
    const previous = lastOrdinal.current;
    const last = liveItems.at(-1);
    lastOrdinal.current = Math.max(
      lastOrdinal.current ?? -1,
      last?.deferredWork?.lastOrdinal ?? last?.ordinal ?? -1,
    );
    const window = latestAgentWindow(
      liveItems,
      previous,
      threadRef.threadId,
      desktopCacheOf(key).state,
    );
    if (window) showAgentPanel(threadRef, key, window);
  }, [key, liveItems, syncDesktop, threadRef]);

  useDesktopSync(syncDesktop ? api : null, syncDesktop ? key : null, {
    onEvent: (event) => {
      if (key === null) return;
      const opened = agentOpenedAppForThread(
        event,
        props.threadRef.threadId,
        desktopCacheOf(key).apps,
      );
      if (!opened || event.type !== "window-opened") return;
      showAgentPanel(threadRef, key, event.window);
    },
  });

  return <PacRemoteControlPicker threadRef={props.threadRef} />;
}
