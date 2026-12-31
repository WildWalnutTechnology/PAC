import { isCommunity, isRemoteApp } from "../community";
/**
 * `pac-app:<appId>[?target=…]` links an agent puts in its reply (6.4): clicking one opens the app
 * in the thread’s desktop or the current desktop outside a thread.
 */
import { appName } from "../appNames";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { createContext } from "react";

import { useRightPanelStore } from "~/rightPanelStore";

import { PAC_APP_IDS } from "../desktop/desktop.logic";
import { desktopCacheOf, openDesktopWindow } from "../desktop/desktopStore";
import { isPacProduct } from "../product";
import { pacApiFor } from "../usePacApi";

export { parsePacAppHref } from "./pacAppHref";

export const BotComputerLinkContext = createContext<(() => void) | null>(null);

/**
 * What a `pac-app:` link's label can call it: the installed app's title when the computer's app
 * list knows it, else the id.
 */
export function appLinkTitle(environmentId: EnvironmentId | null, appId: string): string {
  const installed =
    environmentId === null
      ? undefined
      : desktopCacheOf(environmentId).apps?.find((a) => a.id === appId);
  return appName(appId, installed?.title);
}

/**
 * A `pac-app:` link's click: inside a PAC thread the desktop handles the target; elsewhere (or not PAC) it opens the desktop window like pac_app_open does.
 */
export function openPacAppFromLink(input: {
  readonly threadRef: ScopedThreadRef | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly openBotComputer?: (() => void) | null;
  readonly appId: string;
  readonly target?: string;
}): void {
  if (isRemoteApp(input.appId)) return;
  const computerLink = !isCommunity && (input.appId === PAC_APP_IDS.computer || input.appId === PAC_APP_IDS.browser);
  if (input.openBotComputer && computerLink) {
    input.openBotComputer();
    return;
  }
  if (isPacProduct() && input.threadRef !== undefined) {
    const appId = computerLink ? PAC_APP_IDS.computer : input.appId;
    useRightPanelStore.getState().openPacApp(input.threadRef, {
      appId,
      title: appLinkTitle(input.environmentId, appId),
      ...(computerLink || input.target === undefined ? {} : { target: input.target }),
    });
    return;
  }
  if (input.environmentId === null) return;
  void openDesktopWindow({
    api: pacApiFor(input.environmentId),
    key: input.environmentId,
    appId: input.appId,
    title: appLinkTitle(input.environmentId, input.appId),
    ...(input.target === undefined ? {} : { target: input.target }),
  });
}
