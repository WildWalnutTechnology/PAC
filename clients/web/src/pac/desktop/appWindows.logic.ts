import type { PacAppWindowBounds, PacAppWindowInput, PacOpenAppWindow } from "@t3tools/pac-bridge";
import { canonicalDesktopAppId, type InstalledApp } from "@t3tools/pac-contracts";

import { pacPageOfPath } from "../pages.logic";
import { isEmbeddedCapabilityApp, isSingleWindowApp, PAC_APP_IDS } from "./desktop.logic";

export function canPopOutDesktopApp(
  appId: string,
  apps?: ReadonlyArray<InstalledApp> | undefined,
): boolean {
  if (
    appId === "" ||
    appId === PAC_APP_IDS.appCenter ||
    appId === PAC_APP_IDS.memory ||
    isEmbeddedCapabilityApp(appId)
  ) {
    return false;
  }
  return apps?.find((app) => app.id === appId)?.kind !== "link";
}

export function standaloneAppRouteTarget(
  subpath: string,
  search: Readonly<Record<string, unknown>>,
  selectedEnvironmentId: string | null,
): {
  readonly appId: string;
  readonly environmentId: string | null;
  readonly title: string | null;
  readonly target?: string;
} {
  const [first = ""] = subpath.split("/");
  let appId = first;
  try {
    appId = decodeURIComponent(first);
  } catch {
    // Malformed escapes keep the raw segment so unknown apps fail cleanly.
  }
  const environmentId =
    typeof search.environmentId === "string" && search.environmentId !== ""
      ? search.environmentId
      : selectedEnvironmentId;
  const title =
    typeof search.title === "string" && search.title.trim() !== "" ? search.title.trim() : null;
  const target =
    typeof search.target === "string" && search.target !== "" ? search.target : undefined;
  return {
    appId: canonicalDesktopAppId(appId),
    environmentId,
    title,
    ...(target !== undefined ? { target } : {}),
  };
}

export function findPoppedOutAppWindow(
  windows: ReadonlyArray<PacOpenAppWindow>,
  environmentId: string,
  appId: string,
  target: string | undefined,
  apps?: ReadonlyArray<InstalledApp> | undefined,
): PacOpenAppWindow | undefined {
  const exact = windows.find(
    (window) =>
      window.environmentId === environmentId &&
      window.appId === appId &&
      (window.target ?? "") === (target ?? ""),
  );
  if (exact !== undefined) return exact;
  if (!isSingleWindowApp(apps, appId)) return undefined;
  return windows.find((window) => window.environmentId === environmentId && window.appId === appId);
}

export function isStandaloneAppLocation(pathname: string, hash: string): boolean {
  if (pacPageOfPath(pathname)?.id === "app") return true;
  if (!hash.startsWith("#")) return false;
  const hashPath = hash.slice(1).split("?")[0] ?? "";
  return pacPageOfPath(hashPath)?.id === "app";
}

export function browserStandaloneAppUrl(origin: string, input: PacAppWindowInput): string {
  const url = new URL(`/pac/app/${encodeURIComponent(input.appId)}`, origin);
  url.searchParams.set("environmentId", input.environmentId);
  url.searchParams.set("title", input.title);
  if (input.target !== undefined && input.target !== "") {
    url.searchParams.set("target", input.target);
  }
  return url.toString();
}

/**
 * Whether a window drag pointer has been pulled past the desktop and snap zones to tear off into
 * a standalone OS window — either outside the outer app viewport or into the outer shell chrome
 * when the app itself is maximized/fullscreen on a single display.
 */
export function isDesktopWindowTearOffPoint(input: {
  readonly clientX: number;
  readonly clientY: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly areaRect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly altKey: boolean;
}): boolean {
  const outerMargin = input.altKey ? 36 : 20;
  if (
    input.clientX < -outerMargin ||
    input.clientX > input.viewportWidth + outerMargin ||
    input.clientY < -outerMargin ||
    input.clientY > input.viewportHeight + outerMargin
  ) {
    return true;
  }
  if (input.altKey) return false;
  if (input.areaRect.top >= 24 && input.clientY < input.areaRect.top - 14) {
    return true;
  }
  const leftTearMargin = input.areaRect.left > 160 ? 64 : 44;
  if (input.areaRect.left >= 64 && input.clientX < input.areaRect.left - leftTearMargin) {
    return true;
  }
  return false;
}

export function tearOffWindowBounds(input: {
  readonly screenX: number;
  readonly screenY: number;
  readonly grabRatioX?: number | undefined;
  readonly grabOffsetY?: number | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}): PacAppWindowBounds {
  const width = Math.max(480, Math.round(input.width ?? 1200));
  const height = Math.max(360, Math.round(input.height ?? 800));
  const ratioX = Math.max(0, Math.min(1, input.grabRatioX ?? 0.5));
  const offsetY = Math.max(8, Math.min(44, input.grabOffsetY ?? 22));
  return {
    x: Math.round(input.screenX - width * ratioX),
    y: Math.round(input.screenY - offsetY),
    width,
    height,
    cursorX: Math.round(input.screenX),
    cursorY: Math.round(input.screenY),
  };
}
