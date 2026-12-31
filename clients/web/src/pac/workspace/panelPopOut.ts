import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type { PacAppWindowBounds } from "@t3tools/pac-bridge";
import { COMPUTER, DEFAULT_COMPUTER_DESKTOP_ID, type ComputerStatus } from "@t3tools/pac-contracts";
import { msg } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";

import { remoteScreenBridge } from "../connection/remoteScreenAccess";
import { appWindowBridge, popOutDesktopWindow } from "../desktop/appWindows";
import { canPopOutDesktopApp, tearOffWindowBounds } from "../desktop/appWindows.logic";
import { PAC_APP_IDS } from "../desktop/desktop.logic";
import { desktopCacheOf } from "../desktop/desktopStore";
import { openRemoteWindow } from "../remote/openRemoteScreen";
import { pacApiFor } from "../usePacApi";
import {
  APP_DESKTOP_SURFACE,
  DEVICE_CONTROL_SURFACE,
  PROJECT_TASKS_SURFACE,
} from "./panelSurfaces";
import {
  linkedDeviceByTarget,
  parseRemoteControlSurfaceTarget,
} from "./remoteControlTargets.logic";
import { computerDesktopForThread } from "./threadComputer";
import { readPacComputerLinkState } from "./useComputerLink";

function resolveDeviceControlWindowTarget(
  hostEnvironmentId: EnvironmentId,
  deviceId: string,
  fallbackTitle?: string,
) {
  const devices = readPacComputerLinkState(hostEnvironmentId)?.devices ?? [];
  const matched = linkedDeviceByTarget(devices, deviceId);
  if (!matched) return null;
  return {
    environmentId: hostEnvironmentId,
    deviceId: matched.id,
    slug: matched.slug,
    name: matched.name || fallbackTitle || matched.slug,
  };
}

export function canPopOutPacAppSurface(
  environmentId: EnvironmentId | null,
  appId: string,
  target?: string | undefined,
): boolean {
  if (environmentId === null || appId === APP_DESKTOP_SURFACE || appId === PROJECT_TASKS_SURFACE) {
    return false;
  }
  if (appId === DEVICE_CONTROL_SURFACE) {
    const parsed = parseRemoteControlSurfaceTarget(target, environmentId);
    if (parsed === null) return false;
    if (parsed.kind === "cloud") {
      return (
        appWindowBridge() !== null &&
        canPopOutDesktopApp(PAC_APP_IDS.computer, desktopCacheOf(parsed.environmentId).apps)
      );
    }
    return (
      remoteScreenBridge() !== null &&
      resolveDeviceControlWindowTarget(parsed.hostEnvironmentId, parsed.deviceId) !== null
    );
  }
  if (appWindowBridge() === null) return false;
  return canPopOutDesktopApp(appId, desktopCacheOf(environmentId).apps);
}

/** Resolves false, after telling the person, when the separate window could not open. */
export async function popOutPacAppSurface(
  environmentId: EnvironmentId,
  surface: {
    readonly appId: string;
    readonly title: string;
    readonly target?: string | undefined;
    readonly desktopWindow?: boolean | undefined;
    readonly clickedAt?: number;
  },
  bounds?: PacAppWindowBounds,
  threadOrScope?: ScopedThreadRef | string | null | undefined,
): Promise<boolean> {
  const threadRef =
    typeof threadOrScope === "string"
      ? parseScopedThreadKey(threadOrScope)
      : (threadOrScope ?? null);
  const fail = (error: unknown) => {
    toastManager.add({
      type: "error",
      title: m(msg("Couldn't open a separate window")),
      ...(error instanceof Error && error.message ? { description: error.message } : {}),
    });
    return false;
  };
  if (surface.appId === DEVICE_CONTROL_SURFACE) {
    const parsed = parseRemoteControlSurfaceTarget(surface.target, environmentId);
    if (parsed === null) return false;
    if (parsed.kind === "cloud") {
      const targetApi = pacApiFor(parsed.environmentId);
      let resolvedDesktopId: string | undefined;
      if (threadRef && threadRef.environmentId === parsed.environmentId && targetApi !== null) {
        const status = await targetApi
          .get<ComputerStatus>(COMPUTER.status, { query: { threadId: threadRef.threadId } })
          .catch(() => null);
        if (status) {
          const desktopId = computerDesktopForThread(status, threadRef);
          if (desktopId !== DEFAULT_COMPUTER_DESKTOP_ID) resolvedDesktopId = desktopId;
        }
      }
      return popOutDesktopWindow({
        api: targetApi,
        environmentId: parsed.environmentId,
        appId: PAC_APP_IDS.computer,
        title: surface.title,
        target: resolvedDesktopId,
        apps: desktopCacheOf(parsed.environmentId).apps,
        bounds,
      }).catch(fail);
    }
    const bridge = remoteScreenBridge();
    const target = resolveDeviceControlWindowTarget(
      parsed.hostEnvironmentId,
      parsed.deviceId,
      surface.title,
    );
    if (bridge === null || target === null) return false;
    const probeApi = readPacComputerLinkState(parsed.hostEnvironmentId)?.canPrepareScreen
      ? pacApiFor(parsed.hostEnvironmentId)
      : null;
    return openRemoteWindow(
      bridge,
      surface.clickedAt === undefined ? target : { ...target, clickedAt: surface.clickedAt },
      probeApi,
    ).then(() => true, fail);
  }
  const api = pacApiFor(environmentId);
  let resolvedTarget = surface.target;
  if (
    resolvedTarget === undefined &&
    !surface.desktopWindow &&
    surface.appId === PAC_APP_IDS.computer &&
    threadRef &&
    api !== null
  ) {
    const status = await api
      .get<ComputerStatus>(COMPUTER.status, { query: { threadId: threadRef.threadId } })
      .catch(() => null);
    if (status) {
      const desktopId = computerDesktopForThread(status, threadRef);
      if (desktopId !== DEFAULT_COMPUTER_DESKTOP_ID) resolvedTarget = desktopId;
    }
  }
  return popOutDesktopWindow({
    api,
    environmentId,
    appId: surface.appId,
    title: surface.title,
    target: resolvedTarget,
    apps: desktopCacheOf(environmentId).apps,
    bounds,
  }).catch(fail);
}

/**
 * Tracks a pointer drag of a pop-out-capable PAC right-panel tab: pulling the pointer away from
 * the tab strip (or outside the window) tears the tab off into a standalone window on release.
 */
export function watchPacTabTearOff(input: {
  readonly strip: HTMLElement | null;
  readonly onTearOff: (bounds: PacAppWindowBounds) => void;
}): { readonly finish: () => boolean; readonly cancel: () => void } {
  const { strip, onTearOff } = input;
  let tornOff = false;
  let lastBounds: PacAppWindowBounds | null = null;
  let cleaned = false;

  const isTornOff = (clientX: number, clientY: number): boolean => {
    if (
      clientX < -16 ||
      clientX > window.innerWidth + 16 ||
      clientY < -16 ||
      clientY > window.innerHeight + 16
    ) {
      return true;
    }
    if (!strip) return false;
    const rect = strip.getBoundingClientRect();
    return clientY > rect.bottom + 36 || clientY < rect.top - 36;
  };

  const onMove = (event: PointerEvent) => {
    tornOff = isTornOff(event.clientX, event.clientY);
    strip?.toggleAttribute("data-pac-tab-tearing-off", tornOff);
    const hasScreenCoords = event.screenX !== 0 || event.screenY !== 0;
    lastBounds = tornOff
      ? tearOffWindowBounds({
          screenX: hasScreenCoords ? event.screenX : window.screenX + event.clientX,
          screenY: hasScreenCoords ? event.screenY : window.screenY + event.clientY,
        })
      : null;
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") cleanup();
  };

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    tornOff = false;
    lastBounds = null;
    strip?.removeAttribute("data-pac-tab-tearing-off");
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("keydown", onKeyDown, true);
  };

  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("keydown", onKeyDown, true);

  return {
    finish: () => {
      const committed = !cleaned && tornOff ? lastBounds : null;
      cleanup();
      if (committed === null) return false;
      onTearOff(committed);
      return true;
    },
    cancel: cleanup,
  };
}
