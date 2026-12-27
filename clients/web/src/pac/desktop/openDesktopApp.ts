import { appUsage } from "../analytics";
import type { EnvironmentId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import {
  APPS,
  PAC_CREATE_APP_ID,
  appDisplayTitle,
  canonicalDesktopAppId,
  type FileEntry,
  type InstalledApp,
} from "@t3tools/pac-contracts";
import { ensureLocalApi } from "~/localApi";
import type { PacApi } from "../api";
import { readAppShortcut } from "../files/appShortcut";
import { pacPagePath } from "../pages.logic";
import { selectPacComputer } from "../workspaceScope";
import { fileDisplayName } from "../files/files.logic";
import { focusPoppedOutWindowIfOpen } from "./appWindows";
import { buildDesktopIcons, PAC_APP_IDS } from "./desktop.logic";
import {
  desktopCacheOf,
  desktopWindowIdentity,
  openDesktopWindow,
  placeDesktopWindow,
  updateDesktop,
} from "./desktopStore";

/** The Dock, the desktop and installed-app details share the same computer and page. */
export function openAppCenter(
  router: AnyRouter,
  { computerKey, environmentId }: { computerKey: string; environmentId: EnvironmentId | null },
  appId: string | null = null,
) {
  updateDesktop(computerKey, (cache) => ({
    ...cache,
    appCenterRequested: false,
    appCenterSection: "discover",
    appCenterSelectedId: appId,
  }));
  if (environmentId) selectPacComputer(environmentId);
  void router.navigate({ to: pacPagePath("create") });
}

interface LaunchContext {
  api: PacApi | null;
  key: string;
  onCreateApp: () => Promise<void>;
  onOpenMemory: () => void;
  onShowDesktop?: () => void;
  preferMaximized?: boolean;
}

export async function launchDesktopApp(
  context: LaunchContext,
  appId: string,
  title: string,
  apps: readonly InstalledApp[] | undefined,
  target?: string,
) {
  if (appId === PAC_CREATE_APP_ID) {
    await context.onCreateApp();
    return "external";
  }
  if (appId === PAC_APP_IDS.memory) {
    context.onOpenMemory();
    return "external";
  }
  const url = apps?.find((app) => app.id === appId && app.kind === "link")?.manifest?.link?.url;
  if (url) {
    appUsage(context.key, appId).action("app_link_requested");
    await ensureLocalApi().shell.openExternal(url);
    return "external";
  }
  const input = { api: context.api, environmentId: context.key, appId, title, target, apps };
  if (await focusPoppedOutWindowIfOpen(input)) return "popout";
  context.onShowDesktop?.();
  const opening = openDesktopWindow({
    api: context.api,
    key: context.key,
    appId,
    title,
    ...(target === undefined ? {} : { target }),
  });
  const browser = appId === PAC_APP_IDS.browser && !target;
  const id = desktopWindowIdentity(input);
  // The tablet launcher opens a document at reading size. Keep an explicit
  // split intact and leave saved floating bounds available via Restore.
  if (
    browser ||
    (context.preferMaximized && !Object.values(desktopCacheOf(context.key).tiles).includes(id))
  ) {
    placeDesktopWindow(context.key, id, "maximized");
  }
  if (browser) {
    updateDesktop(context.key, (cache) => {
      const windowKey = cache.mountKeys?.get(cache.active);
      if (!windowKey) return cache;
      return {
        ...cache,
        browserLaunch: {
          windowKey,
          sequence: (cache.browserLaunch?.sequence ?? 0) + 1,
          pending: true,
        },
      };
    });
  }
  await opening;
  return "desktop";
}

export async function openAppShortcut(context: LaunchContext, file: FileEntry) {
  if (!context.api) return;
  const shortcut = await readAppShortcut(context.api, file);
  if (!shortcut) return;
  const id = canonicalDesktopAppId(shortcut);
  const apps =
    desktopCacheOf(context.key).apps ??
    (await context.api.get<{ apps: InstalledApp[] }>(APPS.list)).apps;
  if (!buildDesktopIcons({ apps, icons: undefined }).some((entry) => entry.id === id)) return;
  return launchDesktopApp(context, id, appDisplayTitle(id, fileDisplayName(file)), apps);
}
