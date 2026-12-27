import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { DesktopWindow } from "@t3tools/pac-contracts";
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

/** pac_link_screen_show: the device the Agent wants the user to see, in this thread's panel. */
function showAgentScreen(ref: ScopedThreadRef, host: EnvironmentId, show: AgentScreenShow) {
  const devices = readPacComputerLinkState(host)?.devices ?? [];
  const device = linkedDeviceByTarget(devices, show.device);
  useRightPanelStore.getState().openPacApp(ref, {
    appId: DEVICE_CONTROL_SURFACE,
    target: encodeDeviceRemoteTarget(host, device?.id ?? show.device, show.window),
    title: device?.name ?? show.device,
  });
}

function showAgentPanel(ref: ScopedThreadRef, key: EnvironmentId, window: DesktopWindow) {
  const panel = useRightPanelStore.getState();
  const current = selectThreadRightPanelState(panel.byThreadKey, ref);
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
  /** Screen-show calls already handled; null until the first live snapshot marks history. */
  const shownScreens = useRef<Set<string> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal the external panel store once per live agent operation
  useEffect(() => {
    if (!liveItems || !syncDesktop) {
      lastOrdinal.current = null;
      shownScreens.current = null;
      return;
    }
    const shows = agentScreenShows(liveItems);
    if (shownScreens.current === null) {
      shownScreens.current = new Set(shows.map((show) => show.id));
    } else if (key !== null) {
      for (const show of shows) {
        if (shownScreens.current.has(show.id)) continue;
        shownScreens.current.add(show.id);
        showAgentScreen(threadRef, key, show);
      }
    }
    const previous = lastOrdinal.current;
    const last = liveItems.at(-1);
    lastOrdinal.current = Math.max(
      lastOrdinal.current ?? -1,
      last?.deferredWork?.lastOrdinal ?? last?.ordinal ?? -1,
    );
    if (key === null) return;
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
