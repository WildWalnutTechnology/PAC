import {
  DESKTOP,
  FILE_ROUTES,
  SYSTEM,
  type DesktopAgenda,
  type DesktopWeather,
  type FileUsage,
  type PacMemoryReport,
  type PacSystemInfo,
} from "@t3tools/pac-contracts";

import type { PacApi } from "../api";
import { pacApiScope, pacCache, pacCacheKey } from "../cache/pacCache";

function widgetKey(computerKey: string, path: string): string {
  return pacCacheKey(computerKey, `desktop-widget:${path}`);
}

export function rememberDesktopWidget(api: PacApi, path: string, data: unknown): void {
  const key = pacApiScope(api);
  if (key !== null) pacCache.write(widgetKey(key, path), data, { persist: false });
}

export function readDesktopWidgets(key: string | null) {
  const read = <T>(path: string): T | null =>
    key === null ? null : ((pacCache.read(widgetKey(key, path))?.data as T | undefined) ?? null);
  return {
    weather: read<DesktopWeather>(DESKTOP.weather),
    agenda: read<DesktopAgenda>(DESKTOP.agenda),
    system: read<PacSystemInfo>(SYSTEM.info),
    usage: read<FileUsage>(FILE_ROUTES.usage),
    memory: read<PacMemoryReport>(SYSTEM.memory),
  };
}

export type DesktopWidgetSnapshot = ReturnType<typeof readDesktopWidgets>;
