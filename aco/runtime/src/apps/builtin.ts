import { PAC_DEV_BROWSER_APP, type InstalledApp } from "@t3tools/pac-contracts";

import { PacHttpError, sha256 } from "../util.ts";

/** Covers all installed apps, including tools without a desktop icon. */
export const installedAppsRevision = (apps: readonly InstalledApp[]): string =>
  sha256(JSON.stringify(apps));

/**
 * Apps that are not containers: native App UI (文件, 设置, 远程浏览器, 终端, 网络管理, AIOS,
 * 邮箱, 应用中心) and the Agent 电脑 (VNC).
 */
export const BUILTIN_APPS: InstalledApp[] = [
  {
    id: "pac.files",
    title: "文件",
    icon: "files",
    version: "builtin",
    kind: "native",
    state: "running",
    source: "pac",
  },
  {
    id: "pac.settings",
    title: "设置",
    icon: "settings",
    version: "builtin",
    kind: "native",
    state: "running",
    source: "pac",
  },
  {
    id: "pac.computer",
    title: "Agent 电脑",
    icon: "computer",
    version: "builtin",
    kind: "computer",
    state: "running",
    source: "pac",
  },
  {
    id: "pac.browser",
    title: "远程浏览器",
    icon: "browser",
    version: "builtin",
    kind: "native",
    state: "running",
    source: "pac",
  },
  {
    id: PAC_DEV_BROWSER_APP,
    title: "开发浏览器",
    icon: "browser",
    version: "builtin",
    kind: "native",
    state: "running",
    source: "pac",
  },
  {
    id: "pac.terminal",
    title: "终端",
    icon: "terminal",
    version: "builtin",
    kind: "native",
    state: "running",
    source: "pac",
  },
  {
    id: "pac.network",
    title: "网络管理",
    icon: "network",
    version: "builtin",
    kind: "native",
    state: "running",
    source: "pac",
  },
  {
    id: "pac.memory",
    title: "AIOS",
    icon: "memory",
    version: "builtin",
    kind: "native",
    state: "running",
    source: "pac",
  },
  {
    id: "pac.mail",
    title: "PAC 邮箱",
    icon: "mail",
    version: "builtin",
    kind: "native",
    state: "running",
    source: "pac",
  },
  {
    id: "pac.app-center",
    title: "应用中心",
    icon: "app-center",
    version: "builtin",
    kind: "native",
    state: "running",
    source: "pac",
  },
  {
    id: "pac.create-app",
    title: "创造应用",
    icon: "create-app",
    version: "builtin",
    kind: "native",
    state: "running",
    source: "pac",
  },
  {
    id: "pac.system",
    title: "工作电脑",
    icon: "system",
    version: "builtin",
    kind: "native",
    state: "running",
    source: "pac",
  },
  {
    id: "pac.activity",
    title: "活动管理器",
    icon: "activity",
    version: "builtin",
    kind: "native",
    state: "running",
    source: "pac",
  },
];

export const isBuiltinApp = (id: string) => BUILTIN_APPS.some((app) => app.id === id);

/** The user's dev browser and an agent's thread have separate tabs. */
export const devBrowserIsForUser = () =>
  new PacHttpError(
    400,
    "invalid_argument",
    'The dev browser app is the user’s own. For local pages, call preview_open with browser="dev" and open=true in this thread. Use pac.browser for other websites.',
  );
